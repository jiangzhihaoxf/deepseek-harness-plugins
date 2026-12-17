import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { checkTransition, actionLabel, statusCapabilities, type StatusAction, type ExecutionStatus } from './status-machine.js'
import type { Context } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { Config } from './config.js'
import { ticketDomain } from './store.js'
import type {
  AttachmentCache, AttachmentView, AuditEvent, CredentialsLike, Dispatch, Environment, FocusItem, FocusPlan, HoursDay, HoursEntry,
  Plan, PlanSubmission, Priority, ReportPayload, ResultSubmission, Scene, SceneRule, ScheduleLike, SessionControllerLike, SyncRun, Task, TaskCorrectionResult,
  TaskContextInput, TaskDecision, TaskResult, Ticket, TicketRole,
} from './types.js'
import { XingtuAdapter, XingtuError, localDate, localDateTime, type RawItem } from './xingtu.js'
import { Orchestrator, type OrchestratorStore, type RuntimeSnapshot } from './orchestrator.js'
import {
  archiveViewOf, buildContextPack, legacyPlanFromTask, legacyResultFromTask, normalizeEvidence, normalizeSteps, normalizeStringList, outcomeToTaskStatus, planFingerprint, projectContextView, renderPlanMarkdown,
} from './task-artifacts.js'
import { loadMemory } from './memory-loader.js'
import { docxToBlocks, type DocBlock } from './docx.js'
import { xlsxToSheets, type XlsxSheet } from './xlsx.js'

const NOW = () => new Date().toISOString()
const PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3']
const STATUS_CN: Record<string, string> = {
  toBeStart: '待开始', toBeConfirmed: '待确认', progress: '处理中', suspend: '暂停处理', communicate: '沟通中',
  submitTest: '已提交测试', untested: '未测试', tested: '已测试', complete: '完成', cancel: '取消', notHandled: '未处理',
}
const TYPE_CN: Record<string, string> = {
  demand: '需求', bug: '缺陷', task: '任务', improve: '优化', test: '测试', deploy: '部署', job: '日常',
  maintenance: '维护', meeting: '会议', doc: '文档', dev: '开发', devops: 'DevOps',
}

/** 附件：下载响应头里的 MIME 与扩展名互推，用来给「没有文件名」的附件补一个可打开的扩展名。 */
const EXT_OF_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/zip': '.zip',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
}
const MIME_OF_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(EXT_OF_MIME).map(([mime, ext]) => [ext.replace(/^\./, ''), mime]),
)

/** 目标文件已存在时加 (1)(2) 后缀，绝不覆盖用户已有文件。 */
async function uniquePath(target: string): Promise<string> {
  if (!existsSync(target)) return target
  const dir = path.dirname(target)
  const ext = path.extname(target)
  const base = path.basename(target, ext)
  for (let index = 1; index < 1000; index += 1) {
    const candidate = path.join(dir, `${base} (${index})${ext}`)
    if (!existsSync(candidate)) return candidate
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`)
}

/**
 * 星图返回的内部编码 -> 中文展示名。
 * 页面不该直接显示 `tested` / `meeting` 这类编码：既不可读，也和工单列表的中文状态不一致。
 * 未知编码原样保留，避免把信息吞掉。
 */
export type TicketView = Ticket & {
  sceneName: string
  processStatusName: string
  typeName: string
  executionStatusName: string
  capabilities: Record<string, { enabled: boolean; reason: string }>
  /** 单条刷新时发现星图已不再收录该事项，本地刚移除；调用方据此提示并刷新列表。 */
  removed?: boolean
}

export function decorateTicket(ticket: Ticket, sceneName = ''): TicketView {
  const processStatus = String(ticket.processStatus ?? '')
  const type = String(ticket.type ?? '')
  return {
    ...ticket,
    sceneName,
    processStatusName: STATUS_CN[processStatus] ?? (processStatus || '—'),
    typeName: TYPE_CN[type] ?? (type || '—'),
    // 本地状态本身就是中文，保留同名字段便于页面统一取值。
    executionStatusName: String(ticket.executionStatus ?? ''),
    // 页面据此决定按钮可用性，与服务端规则同源。
    capabilities: statusCapabilities(ticket.executionStatus as ExecutionStatus),
  }
}

/**
 * 状态变更的统一入口：所有写 executionStatus 的地方都必须先过这里。
 * 不满足规范时抛 ticket/status-conflict，由 Remote 层转成页面可读提示。
 */
function assertTransition(ticket: Ticket, action: StatusAction): ExecutionStatus {
  const result = checkTransition(action, ticket.executionStatus as ExecutionStatus)
  if (!result.ok) {
    throw new TicketError('ticket/status-conflict', `[${actionLabel(action)}] ${result.reason}`)
  }
  return result.to
}

export class TicketError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'TicketError'
  }
}

export interface TicketFilter {
  environmentId?: string
  executionStatus?: string
  sceneId?: string
  projectId?: string
  priority?: string
  query?: string
  onlyOverdue?: boolean
  includeClosed?: boolean
  limit?: number
  offset?: number
  /** 负责人：'me' 表示我是负责人，其余按 headName / head 精确匹配。 */
  owner?: string
  /** 角色过滤：head / testHead / member / none / assist（testHead+member）。 */
  role?: string
  /** 负责人范围过滤：mine=我负责，others=负责人非我；省略/other 表示全部。 */
  ownerScope?: 'mine' | 'others' | 'all'
  /** 快捷视图：all / today / mine / assist / hours / changed / overdue。 */
  view?: string
  /** 排序：priority（默认）/ planned / updated / created。 */
  sort?: string
  /** 超过 N 天没更新（结构化搜索的 >7d）。 */
  staleDays?: number
}

/** 我在这条事项里的角色优先级：负责人 > 测试负责人 > 工作成员。 */
export const ROLE_RANK: Record<TicketRole, number> = { head: 3, testHead: 2, member: 1, none: 0 }

const RESULT_TERMINAL_PROCESS = new Set([
  'complete', 'tested', 'pass', 'passed', 'closed', 'finish', 'finished',
  'cancel', 'canceled', 'cancelled', 'nothandled',
])

function isResultTerminalTicket(t: Pick<Ticket, 'processStatus' | 'executionStatus' | 'remoteClosed'>): boolean {
  const process = String(t.processStatus || '').trim().toLowerCase()
  return t.remoteClosed === true || t.executionStatus === '已完成' || RESULT_TERMINAL_PROCESS.has(process)
}

const ACTIVE_DISPATCH_STATUSES = new Set<string>(['pending', 'accepted', 'running', 'blocked', 'awaiting_review', 'awaitingReview'])
const ACTIVE_TASK_STATUSES = new Set<string>(['AUTO_RUNNING', 'PLANNING', 'IMPLEMENTING'])

/**
 * 来源会话绑定（含人工绑定现有会话）不归插件调度生命周期所有。
 * 旧记录可能没有 origin 字段，只能依据历史绑定 note 且无 requestId / 起始指令来识别；
 * 显式标成 dispatch 的记录永不按旧 note 推断，避免误把插件派单当成用户会话。
 */
function isAttachedDispatch(d: Pick<Dispatch, 'origin' | 'note' | 'requestId' | 'prompt'>): boolean {
  if (d.origin === 'attached') return true
  if (d.origin === 'dispatch') return false
  const note = String(d.note ?? '').trim()
  return !String(d.requestId ?? '').trim() && !String(d.prompt ?? '').trim()
    && /^(?:来源会话(?:自动)?绑定|人工切换并绑定现有会话)（/.test(note)
}

/** 默认排序桶：执行中/待授权优先，其次待派单，结果终态与已完成放最后。 */
function ticketSortBucket(t: Ticket): number {
  if (isResultTerminalTicket(t)) return 4
  if (t.executionStatus === '执行中' || t.executionStatus === '待授权') return 0
  if (t.executionStatus === '待派单') return 1
  if (t.executionStatus === '异常') return 2
  return 3
}

export function isOverdue(t: Pick<Ticket, 'plannedEndAt' | 'executionStatus' | 'remoteClosed'>, now: string): boolean {
  if (t.remoteClosed || t.executionStatus === '已完成') return false
  if (!t.plannedEndAt) return false
  const end = Date.parse(t.plannedEndAt.replace(' ', 'T'))
  if (Number.isFinite(end)) return end < Date.parse(now)
  return t.plannedEndAt < now
}

export function isUnread(t: Pick<Ticket, 'syncState'>): boolean {
  return t.syncState === 'new' || t.syncState === 'changed'
}

/** 「今日要我处理」：等我推进、且满足紧急/逾期/临近/有变更之一。 */
export function isTodayFocus(t: Ticket, now: string): boolean {
  if (t.myRole !== 'head' && t.myRole !== 'testHead') return false
  if (t.remoteClosed || t.executionStatus === '已完成') return false
  if (t.executionStatus === '待验收' || t.executionStatus === '待授权') return true
  if (isOverdue(t, now)) return true
  if (isUnread(t)) return true
  if (t.localPriority === 'P0' || t.localPriority === 'P1') return true
  const end = Date.parse(String(t.plannedEndAt || '').replace(' ', 'T'))
  return Number.isFinite(end) && end - Date.parse(now) <= 3 * 86_400_000
}

export function matchesView(t: Ticket, view: string, now: string): boolean {
  switch (view) {
    case 'today': return isTodayFocus(t, now)
    case 'mine': return t.myRole === 'head'
    case 'assist': return t.myRole === 'member' || t.myRole === 'testHead'
    case 'hours': return t.myRole !== 'head'
    case 'changed': return isUnread(t)
    case 'overdue': return isOverdue(t, now)
    default: return true
  }
}

function matchesRole(t: Ticket, role: string): boolean {
  if (role === 'assist') return t.myRole === 'member' || t.myRole === 'testHead'
  return t.myRole === role
}

export interface DispatchRequest {
  ticketId: string
  sceneId: string
  note?: string
  workspaceId?: string
  agentPreset?: string
}

export interface PublishPlan {
  operations: string[]
  steps: Array<{ operation: string; endpoint: string; payload: unknown }>
  warnings: string[]
}

export interface PublishOperations {
  reply?: string
  processStatus?: string
  completeRate?: number
  hours?: number
}

/** 通过工单插件新建星图事项的入参。 */
export interface CreateXingtuItemRequest {
  environmentId?: string
  projectId?: string
  projectName?: string
  type: string
  title: string
  detail?: string
  priority?: number
  difficulty?: number
  severity?: number
  times?: number
  projectVersionId?: string
  projectModuleId?: string
  startTime?: string
  endTime?: string
  head?: string
  sceneId?: string
  localPriority?: Priority
}

export interface CreateXingtuItemPreview {
  supported: true
  environmentId: string
  project: { id: string; name: string }
  request: Record<string, unknown>
  typeName: string
  warnings: string[]
  note: string
}

export interface CreateXingtuItemResult {
  created: true
  item: { id: string; identifier: string; title: string; processStatus: string; [key: string]: unknown }
  ticket: TicketView
  task: Task | null
  note: string
}

/** 可在配置中心调整、并立即作用于后续新会话的运行参数。 */
export interface RuntimeExecutionSettings {
  execProvider: string
  execModel: string
  execAgentPreset: string
  defaultAgentPreset: string
  maxConcurrent: number
  acceptTimeoutMinutes: number
  stallMinutes: number
  timeoutMinutes: number
}

export type RuntimeExecutionInput = Partial<RuntimeExecutionSettings>
export interface RuntimeSettingsRecord extends RuntimeExecutionSettings { settingsId: string; updatedAt: string }

export interface ExecutionSettingsView extends RuntimeExecutionSettings {
  source: 'host' | 'saved'
  updatedAt: string
  host: RuntimeExecutionSettings
  providers: Array<{ id: string; name: string; models: Array<{ id: string; name: string; description: string }>; error?: string }>
  presets: Array<{ id: string; name: string; description?: string; isDefault?: boolean; broken?: string }>
  catalogAvailable: boolean
  catalogError: string
  presetsAvailable: boolean
  presetsError: string
  limits: { maxConcurrent: [number, number]; acceptTimeoutMinutes: [number, number]; stallMinutes: [number, number]; timeoutMinutes: [number, number] }
}

const RUNTIME_DEFAULTS: RuntimeExecutionSettings = {
  execProvider: 'xdpool-gateway-company',
  execModel: 'deepseek-v4.1-flash',
  execAgentPreset: '',
  defaultAgentPreset: '',
  maxConcurrent: 3,
  acceptTimeoutMinutes: 2,
  stallMinutes: 10,
  timeoutMinutes: 120,
}

const RUNTIME_LIMITS: ExecutionSettingsView['limits'] = {
  maxConcurrent: [1, 8],
  acceptTimeoutMinutes: [1, 1440],
  stallMinutes: [1, 1440],
  timeoutMinutes: [5, 10080],
}

const RUNTIME_TEXT_LIMITS: Record<'execProvider' | 'execModel' | 'execAgentPreset' | 'defaultAgentPreset', number> = {
  execProvider: 160,
  execModel: 200,
  execAgentPreset: 160,
  defaultAgentPreset: 160,
}

function runtimeSettingsOf(source: Config): RuntimeExecutionSettings {
  return {
    execProvider: String(source.execProvider ?? RUNTIME_DEFAULTS.execProvider),
    execModel: String(source.execModel ?? RUNTIME_DEFAULTS.execModel),
    execAgentPreset: String(source.execAgentPreset ?? ''),
    defaultAgentPreset: String(source.defaultAgentPreset ?? ''),
    maxConcurrent: Number(source.maxConcurrent ?? RUNTIME_DEFAULTS.maxConcurrent),
    acceptTimeoutMinutes: Number(source.acceptTimeoutMinutes ?? RUNTIME_DEFAULTS.acceptTimeoutMinutes),
    stallMinutes: Number(source.stallMinutes ?? RUNTIME_DEFAULTS.stallMinutes),
    timeoutMinutes: Number(source.timeoutMinutes ?? RUNTIME_DEFAULTS.timeoutMinutes),
  }
}

type OpenedDomain = Domain<typeof ticketDomain>

function str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v)
}

/** storage-domain 在同名 domain 已打开时抛出的错误。 */
function isAlreadyOpen(error: unknown): boolean {
  return error instanceof Error && /already open/i.test(error.message)
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function canonical(value: unknown): unknown {
  const text = JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v))
  return text === undefined ? null : JSON.parse(text)
}

/**
 * 把星图单条详情投影为本工单的远端字段。只返回详情实际给出的字段：
 * 旧桩或局部回包缺少某个可选字段时保留本地已有值，不让「未返回」冒充「被清空」；
 * 明确返回的空字符串、null、空数组则按远端值写入。只含远端事实，不碰任何本地字段。
 */
function normalizeRemoteTicket(detail: Record<string, unknown>): { patch: Partial<Ticket>; version: string } {
  const patch: Record<string, unknown> = {}
  const valueOf = (...keys: string[]): unknown => {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(detail, key) && detail[key] !== undefined) return detail[key]
    }
    return undefined
  }
  const setText = (field: string, ...keys: string[]) => {
    const value = valueOf(...keys)
    if (value !== undefined) patch[field] = str(value)
  }
  const setNumber = (field: string, ...keys: string[]) => {
    const value = valueOf(...keys)
    if (value !== undefined) patch[field] = num(value)
  }
  setText('identifier', 'identifier')
  setText('title', 'title')
  setText('detail', 'content', 'detail')
  setText('type', 'type', 'itemType')
  setText('remotePriority', 'priority')
  setText('severity', 'severity')
  setText('processStatus', 'processStatus')
  setNumber('completeRate', 'completeRate')
  setText('plannedStartAt', 'startTime')
  setText('plannedEndAt', 'endTime')
  setText('head', 'head')
  setText('headName', 'headName')
  setText('testHead', 'testHead')
  setText('testHeadName', 'testHeadName')
  setText('creator', 'createName', 'creatorName')
  setText('createTime', 'createTime')
  setText('moduleName', 'projectModuleName', 'moduleName', 'module')
  setText('versionName', 'projectVersionName', 'versionName', 'version')
  setText('remoteUpdateTime', 'updateTime', 'lastUpdateTime')
  const projectId = valueOf('projectId')
  if (projectId !== undefined && str(projectId).trim()) patch.projectId = str(projectId).trim()
  const projectName = valueOf('projectName')
  if (projectName !== undefined && str(projectName).trim()) patch.projectName = str(projectName).trim()
  const closeStatus = valueOf('closeStatus')
  if (closeStatus !== undefined) {
    patch.closeStatus = num(closeStatus)
    patch.remoteClosed = !(closeStatus === 0 || closeStatus === null)
  }
  const members = valueOf('members')
  if (Array.isArray(members)) {
    patch.members = members.map(member => (typeof member === 'string' ? member : str((member as Record<string, unknown> | null)?.id))).filter(Boolean)
  } else if (members === null) {
    patch.members = []
  }
  const memberNames = valueOf('memberNames')
  if (memberNames && typeof memberNames === 'object' && !Array.isArray(memberNames)) {
    patch.memberNames = Object.fromEntries(Object.entries(memberNames as Record<string, unknown>).map(([id, name]) => [id, str(name)]))
  }
  // 这些是事项接口直接给出、但旧 Ticket 模型未建模的只读事实；有就保留原始值，不编造也不换算。
  for (const field of [
    'projectModuleId', 'projectVersionId', 'difficulty', 'times', 'bizProjectId', 'bizProjectName',
    'parentId', 'disassemble', 'lastProcessStatus', 'annexCount', 'projectTypeId', 'projectTypeName',
  ]) {
    if (Object.prototype.hasOwnProperty.call(detail, field) && detail[field] !== undefined) {
      ;(patch as Record<string, unknown>)[field] = detail[field]
    }
  }
  // 原始详情的任何字段（包括尚未展示的远端字段）变化都让版本变化，避免「改了却仍报未变化」。
  // 同时保留一份清洗后的只读快照，页面可展示尚未单独建模的远端字段；用哈希做廉价比较。
    const snapshot = canonical(detail) as Record<string, unknown>
  ;(patch as Record<string, unknown>).remoteDetail = snapshot
  // 版本只在远端字段归一后计算，不把 getById 与成员接口返回的拼接顺序或辅助字段混入内容版本。
  // 否则仅刷新一次成员名单就会误报正文 changed，或同一个远端状态在两次刷新中反复抖动。
  const version = createHash('sha256').update(JSON.stringify(canonical(patch))).digest('hex')
  return { patch: patch as Partial<Ticket>, version }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let index = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++
      out[current] = await fn(items[current])
    }
  })
  await Promise.all(workers)
  return out
}

const XINGTU_ITEM_TYPES = [
  'bug', 'demand', 'demand_bug', 'optimize', 'change', 'dev', 'test', 'ui', 'doc', 'devops', 'deploy', 'meeting', 'training', 'job',
] as const

/** 与脚本 xt_add.py 保持一致的别名映射；不合法类型在发请求前直接拒绝。 */
const XINGTU_TYPE_ALIASES: Record<string, string> = {
  task: 'job',
  improve: 'optimize',
  optimization: 'optimize',
  maintenance: 'devops',
  requirement: 'demand',
  bugfix: 'bug',
}

const XINGTU_TYPE_CN: Record<string, string> = {
  bug: 'BUG', demand: '需求', demand_bug: '设计缺陷', optimize: '优化', change: '变更', dev: '开发', test: '测试',
  ui: 'UI设计', doc: '文档', devops: '运维', deploy: '发版', meeting: '会议', training: '培训', job: '任务',
}

/** 目标状态属于结束类时，流转前需要补齐结束时间。 */
const XINGTU_FINISH_STATUSES = new Set(['complete', 'cancel', 'notHandled', 'closed', 'finish', 'finished'])

function normalizeXingtuItemType(raw: unknown): string {
  const value = str(raw).trim().toLowerCase()
  if (!value) throw new TicketError('ticket/type-required', `事项类型 type 不能为空；合法值：${XINGTU_ITEM_TYPES.join('、')}`)
  const mapped = XINGTU_TYPE_ALIASES[value] ?? value
  if (!(XINGTU_ITEM_TYPES as readonly string[]).includes(mapped)) {
    throw new TicketError('ticket/type-invalid', `无效事项类型「${str(raw)}」；合法值：${XINGTU_ITEM_TYPES.join('、')}`)
  }
  return mapped
}

function optionalInteger(value: unknown, label: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw new TicketError('ticket/arg-invalid', `${label} 必须是 ${min}–${max} 的整数`)
  return n
}

function optionalDateTime(value: unknown, label: string): string | undefined {
  const raw = str(value).trim()
  if (!raw) return undefined
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(raw)
  if (!m) throw new TicketError('ticket/datetime-invalid', `${label} 格式应为 yyyy-MM-dd HH:mm:ss`)
  return `${m[1]}-${m[2]}-${m[3]} ${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}`
}

/**
 * 构造 `/work/item/add` 请求体（不发请求，离线可测）。
 * 与旧脚本 xt_add.py 的已验证字段一致；额外对类型、优先级、时间格式做前置校验。
 */
function buildCreateItemRequest(input: CreateXingtuItemRequest): { body: Record<string, unknown>; typeName: string; warnings: string[] } {
  const title = str(input.title).trim()
  if (!title) throw new TicketError('ticket/title-required', '新事项标题 title 不能为空')
  const type = normalizeXingtuItemType(input.type)
  const priority = optionalInteger(input.priority, 'priority', 1, 3) ?? 2
  const difficulty = optionalInteger(input.difficulty, 'difficulty', 0, 4) ?? 2
  const severity = optionalInteger(input.severity, 'severity', 0, 3)
  if (severity !== undefined && type !== 'bug' && type !== 'demand_bug') {
    throw new TicketError('ticket/severity-invalid', 'severity 仅 bug / demand_bug 类型支持（0–3）')
  }
  let times: number | undefined
  if (input.times !== undefined && input.times !== null && String(input.times) !== '') {
    times = Number(input.times)
    if (!Number.isFinite(times) || times < 0) throw new TicketError('ticket/arg-invalid', 'times 估算工时必须是非负数')
  }
  const startTime = optionalDateTime(input.startTime, 'startTime')
  const endTime = optionalDateTime(input.endTime, 'endTime')
  if (startTime && endTime && endTime < startTime) throw new TicketError('ticket/datetime-invalid', 'endTime 不能早于 startTime')
  const warnings: string[] = ['新建星图事项不可撤销；接口无服务端 dry-run，确认后调用即真实创建']
  const body: Record<string, unknown> = {
    type, title, priority, difficulty, completeRate: 0, closeStatus: 0,
  }
  const detail = str(input.detail).trim()
  if (detail) body.content = detail
  if (severity !== undefined) body.severity = severity
  if (times !== undefined) body.times = times
  if (startTime) body.startTime = startTime
  if (endTime) body.endTime = endTime
  if (str(input.projectVersionId).trim()) body.projectVersionId = str(input.projectVersionId).trim()
  if (str(input.projectModuleId).trim()) body.projectModuleId = str(input.projectModuleId).trim()
  if (str(input.head).trim()) body.head = str(input.head).trim()
  return { body, typeName: `${XINGTU_TYPE_CN[type] ?? type}(${type})`, warnings }
}

/** 星图工单核心服务：本地工单事实源、同步、派单、回执、看门狗与受控回写。 */
export class TicketService {
  private domain: OpenedDomain | undefined
  private syncing = false
  private adapters = new Map<string, XingtuAdapter>()
  private orchestrator: Orchestrator | undefined
  private readonly hostExecution: RuntimeExecutionSettings
  private readonly effectiveConfig: Config
  private runtimeSettings: RuntimeSettingsRecord | undefined
  private settingsHydrated = false
  /** 同一任务的派单/暂停/纠正串行执行，避免两个并发请求各自创建一份新会话。 */
  private readonly taskMutations = new Map<string, Promise<void>>()
  /** 把已有会话人工改绑到任务时按目标会话串行，避免两个任务同时抢占同一会话。 */
  private readonly sessionTargetMutations = new Map<string, Promise<void>>()

  constructor(private readonly ctx: Context, readonly config: Config) {
    this.effectiveConfig = { ...config }
    this.hostExecution = runtimeSettingsOf(config)
    Object.assign(this.effectiveConfig, this.hostExecution)
  }

  /** 当前生效配置的只读快照；启动值来自宿主，运行覆盖层来自本插件持久化设置。 */
  getRuntimeConfig(): Config {
    return { ...this.effectiveConfig }
  }

  /** 把已保存覆盖层应用到内存；删除覆盖层时恢复宿主启动值，并让下一次编排读取新参数。 */
  private applyRuntimeSettings(record: RuntimeSettingsRecord | undefined): void {
    this.runtimeSettings = record
    const values = record ? runtimeSettingsOf(record as unknown as Config) : this.hostExecution
    Object.assign(this.effectiveConfig, values)
    this.orchestrator = undefined
  }

  private hydrateRuntimeSettings(domain: OpenedDomain): void {
    if (this.settingsHydrated) return
    this.settingsHydrated = true
    const record = domain.table('runtime_settings').get('execution') as RuntimeSettingsRecord | undefined
    this.applyRuntimeSettings(record && record.settingsId === 'execution' ? record : undefined)
  }

  /** 宿主实时模型目录与 preset roster；读取失败只影响对应目录，不让整页崩溃。 */
  private async executionChoices(): Promise<Pick<ExecutionSettingsView, 'providers' | 'presets' | 'catalogAvailable' | 'catalogError' | 'presetsAvailable' | 'presetsError'>> {
    const providers: ExecutionSettingsView['providers'] = []
    let catalogError = ''
    const llm = this.ctx.get('llm') as unknown as {
      listProviders?: () => Array<{ id?: unknown; name?: unknown }>
      listModels?: (provider: string) => Promise<Array<{ id?: unknown; name?: unknown; description?: unknown }>>
    } | undefined
    if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
      catalogError = '当前宿主未提供模型目录，暂时无法切换模型。'
    } else {
      try {
        const seen = new Set<string>()
        for (const provider of llm.listProviders() || []) {
          const id = str(provider?.id).trim()
          if (!id || seen.has(id)) continue
          seen.add(id)
          const name = str(provider?.name).trim() || id
          try {
            const listed = await llm.listModels(id)
            const rows = (Array.isArray(listed) ? listed : []).map(model => ({
              id: str(model?.id).trim(),
              name: str(model?.name).trim(),
              description: str(model?.description).trim(),
            })).filter(model => model.id).map(model => ({ ...model, name: model.name || model.id }))
            const modelIds = new Set<string>()
            const models = rows.filter(model => !modelIds.has(model.id) && modelIds.add(model.id))
            providers.push({ id, name, models, ...(models.length ? {} : { error: '该 Provider 当前没有可路由的模型。' }) })
          } catch (error) {
            // 单个 Provider 的目录失败隔离，其余仍可选。
            providers.push({ id, name, models: [], error: error instanceof Error ? error.message : String(error) })
          }
        }
        if (!providers.length) catalogError = '宿主当前没有已注册的模型 Provider。'
      } catch (error) {
        catalogError = error instanceof Error ? error.message : String(error)
        providers.length = 0
      }
    }

    const presets: ExecutionSettingsView['presets'] = []
    let presetsError = ''
    let presetsAvailable = true
    const registry = this.ctx.get('agentPresets') as unknown as {
      remoteExportList?: () => Promise<{ presets?: Array<{ id?: unknown; name?: unknown; description?: unknown; isDefault?: unknown; broken?: unknown }> }>
      list?: () => Promise<Array<{ id?: unknown; name?: unknown; description?: unknown; isDefault?: unknown; broken?: unknown }>>
    } | undefined
    try {
      let rows: Array<{ id?: unknown; name?: unknown; description?: unknown; isDefault?: unknown; broken?: unknown }> = []
      if (registry && typeof registry.remoteExportList === 'function') rows = (await registry.remoteExportList())?.presets || []
      else if (registry && typeof registry.list === 'function') rows = await registry.list()
      else { presetsAvailable = false; presetsError = '当前宿主未提供 agent preset 目录。' }
      const seen = new Set<string>()
      for (const row of rows || []) {
        const id = str(row?.id).trim()
        if (!id || seen.has(id)) continue
        seen.add(id)
        const name = str(row?.name).trim() || id
        const description = str(row?.description).trim()
        const broken = str(row?.broken).trim()
        presets.push({ id, name, ...(description ? { description } : {}), ...(row?.isDefault === true ? { isDefault: true } : {}), ...(broken ? { broken } : {}) })
      }
    } catch (error) {
      presetsAvailable = false
      presetsError = error instanceof Error ? error.message : String(error)
      presets.length = 0
    }
    return {
      providers,
      presets,
      catalogAvailable: !catalogError,
      catalogError,
      presetsAvailable,
      presetsError,
    }
  }

  /** 配置中心读取：生效值、宿主启动值、可选项与来源。不返回任何凭据。 */
  async getExecutionSettingsView(): Promise<ExecutionSettingsView> {
    await this.ready()
    const choices = await this.executionChoices()
    return {
      ...runtimeSettingsOf(this.effectiveConfig),
      source: this.runtimeSettings ? 'saved' : 'host',
      updatedAt: this.runtimeSettings?.updatedAt || '',
      host: { ...this.hostExecution },
      ...choices,
      limits: RUNTIME_LIMITS,
    }
  }

  /** 校验一个待启用的 preset；空值代表不指定，由宿主的默认策略决定。 */
  private async validateRuntimePreset(id: string, current: string, label: string): Promise<void> {
    if (!id || id === current) return
    const registry = this.ctx.get('agentPresets') as unknown as {
      remoteExportList?: () => Promise<{ presets?: Array<{ id?: unknown; broken?: unknown }> }>
      list?: () => Promise<Array<{ id?: unknown; broken?: unknown }>>
    } | undefined
    if (!registry || (typeof registry.remoteExportList !== 'function' && typeof registry.list !== 'function')) {
      throw new TicketError('ticket/runtime-preset-unavailable', `当前宿主未提供 preset 目录，无法验证${label}`)
    }
    let rows: Array<{ id?: unknown; broken?: unknown }>
    try {
      if (typeof registry.remoteExportList === 'function') rows = (await registry.remoteExportList())?.presets || []
      else if (typeof registry.list === 'function') rows = await registry.list()
      else rows = []
    } catch (error) {
      throw new TicketError('ticket/runtime-preset-unavailable', `读取 preset 目录失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const hit = (rows || []).find(row => str(row?.id) === id)
    if (!hit) throw new TicketError('ticket/runtime-preset-invalid', `${label}「${id}」不在当前宿主的 preset 目录中`)
    if (str(hit.broken).trim()) throw new TicketError('ticket/runtime-preset-broken', `${label}「${id}」当前不可用：${str(hit.broken).trim()}`)
  }

  /** 校验待启用的执行模型。成员资格以宿主实时目录为准；目录读取失败不猜测可用。 */
  private async validateRuntimeModel(provider: string, model: string): Promise<void> {
    const llm = this.ctx.get('llm') as unknown as {
      listProviders?: () => Array<{ id?: unknown }>
      listModels?: (provider: string) => Promise<Array<{ id?: unknown }>>
    } | undefined
    if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
      throw new TicketError('ticket/runtime-model-unavailable', '当前宿主未提供模型目录，无法验证执行模型')
    }
    let providers: Array<{ id?: unknown }>
    try { providers = llm.listProviders() || [] } catch (error) {
      throw new TicketError('ticket/runtime-model-unavailable', `读取模型目录失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!providers.some(item => str(item?.id) === provider)) {
      throw new TicketError('ticket/runtime-model-unavailable', `Provider「${provider}」不在宿主当前可用的模型路由中`)
    }
    let models: Array<{ id?: unknown }>
    try { models = await llm.listModels(provider) } catch (error) {
      throw new TicketError('ticket/runtime-model-unavailable', `读取 Provider「${provider}」的模型目录失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!(models || []).some(item => str(item?.id) === model)) {
      throw new TicketError('ticket/runtime-model-unavailable', `模型「${model}」不在 Provider「${provider}」的当前可用目录中`)
    }
  }

  /**
   * 保存执行子模型设置：先完整校验，再一次写入本地覆盖层并立即应用。
   * 只改本插件的新会话默认参数，不改 DSH 全局默认模型，也不打断已经运行的会话。
   */
  async saveExecutionSettings(input: RuntimeExecutionInput, actor = 'user'): Promise<ExecutionSettingsView> {
    await this.ready()
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new TicketError('ticket/runtime-settings-invalid', '运行配置请求格式不正确')
    }
    const current = runtimeSettingsOf(this.effectiveConfig)
    const next: RuntimeExecutionSettings = { ...current }
    const text = <K extends keyof typeof RUNTIME_TEXT_LIMITS>(key: K, label: string): string => {
      const raw = input[key]
      if (raw === undefined) return current[key]
      if (typeof raw !== 'string') throw new TicketError('ticket/runtime-settings-invalid', `${label}必须是文本`)
      const value = raw.trim()
      if (/[\u0000-\u001f\u007f]/.test(value)) throw new TicketError('ticket/runtime-settings-invalid', `${label}不能包含控制字符`)
      if (value.length > RUNTIME_TEXT_LIMITS[key]) throw new TicketError('ticket/runtime-settings-invalid', `${label}过长（最多 ${RUNTIME_TEXT_LIMITS[key]} 个字符）`)
      return value
    }
    next.execProvider = text('execProvider', 'Provider')
    next.execModel = text('execModel', '执行模型')
    next.execAgentPreset = text('execAgentPreset', '执行 preset')
    next.defaultAgentPreset = text('defaultAgentPreset', '全局默认 preset')
    const integer = (key: 'maxConcurrent' | 'acceptTimeoutMinutes' | 'stallMinutes' | 'timeoutMinutes', label: string, unit: string): number => {
      const raw = input[key]
      if (raw === undefined) return current[key]
      const [min, max] = RUNTIME_LIMITS[key]
      if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
        throw new TicketError('ticket/runtime-settings-invalid', `${label}必须是整数`)
      }
      if (raw < min || raw > max) throw new TicketError('ticket/runtime-settings-invalid', `${label}需在 ${min}–${max} ${unit}之间`)
      return raw
    }
    next.maxConcurrent = integer('maxConcurrent', '并发会话上限', '条')
    next.acceptTimeoutMinutes = integer('acceptTimeoutMinutes', '接单超时', '分钟')
    next.stallMinutes = integer('stallMinutes', '停滞判定', '分钟')
    next.timeoutMinutes = integer('timeoutMinutes', '执行超时', '分钟')

    if (Boolean(next.execProvider) !== Boolean(next.execModel)) {
      throw new TicketError('ticket/runtime-settings-invalid', 'Provider 与执行模型要么同时选择，要么同时留空以跟随宿主默认')
    }
    const routeChanged = next.execProvider !== current.execProvider || next.execModel !== current.execModel
    if (routeChanged && next.execProvider && next.execModel) await this.validateRuntimeModel(next.execProvider, next.execModel)
    if (next.execAgentPreset !== current.execAgentPreset) await this.validateRuntimePreset(next.execAgentPreset, current.execAgentPreset, '执行 preset')
    if (next.defaultAgentPreset !== current.defaultAgentPreset) await this.validateRuntimePreset(next.defaultAgentPreset, current.defaultAgentPreset, '全局默认 preset')

    const domain = await this.ready()
    const now = NOW()
    const record: RuntimeSettingsRecord = { settingsId: 'execution', ...next, updatedAt: now }
    await domain.table('runtime_settings').put('execution', record)
    this.applyRuntimeSettings(record)
    const changed = (Object.keys(next) as Array<keyof RuntimeExecutionSettings>).filter(key => next[key] !== current[key])
    await this.audit(actor, 'execution.settings.updated', '', changed.length
      ? changed.map(key => `${key}: ${String(current[key] || '（空）')} → ${String(next[key] || '（空）')}`).join('；')
      : '保存运行配置（值与之前相同）')
    return await this.getExecutionSettingsView()
  }

  /** 删除本地运行覆盖层，恢复宿主 cordis 配置的启动值。 */
  async resetExecutionSettings(actor = 'user'): Promise<ExecutionSettingsView> {
    const domain = await this.ready()
    const hadSaved = Boolean(this.runtimeSettings)
    if (hadSaved) await domain.table('runtime_settings').delete('execution')
    this.applyRuntimeSettings(undefined)
    if (hadSaved) await this.audit(actor, 'execution.settings.reset', '', '恢复宿主启动配置')
    return await this.getExecutionSettingsView()
  }

  /** 惰性构造编排器（依赖 this 的 domain/场景/LLM 服务面）。 */
  private getOrchestrator(): Orchestrator {
    if (!this.orchestrator) {
      const store: OrchestratorStore = {
        getTicketShape: async ticketId => {
          const t = await this.getTicket(ticketId)
          return { identifier: t.identifier, title: t.title, type: t.type, myRole: t.myRole, projectName: t.projectName, sceneId: t.sceneId }
        },
        getTask: ticketId => this.getTask(ticketId),
        sceneAutoEnabled: sceneId => this.sceneAutoEnabled(sceneId),
        putTask: task => this.putTask(task),
        putPlan: plan => this.putPlan(plan),
        listPlans: taskId => this.listPlans(taskId),
        putDecision: decision => this.putDecision(decision),
        putResult: result => this.putResult(result),
        runtimeSnapshot: () => this.runtimeSnapshot(),
        resolveSceneId: async ticketId => (await this.getTicket(ticketId)).sceneId,
        llmTriage: input => this.llmTriage(input),
        createSession: request => this.createTaskSession(request),
        appendToSession: (dispatchId, text) => this.appendTaskSession(dispatchId, text),
        runningCount: () => this.runningTaskCount(),
        audit: (actor, action, ticketId, detail) => this.audit(actor, action, ticketId, detail),
      }
      this.orchestrator = new Orchestrator(store, {
        autoTrackEnabled: this.effectiveConfig.autoTrackEnabled,
        triageFallbackComplex: this.effectiveConfig.triageFallbackComplex,
        maxConcurrent: this.effectiveConfig.maxConcurrent,
        execAgentPreset: this.effectiveConfig.execAgentPreset,
      })
    }
    return this.orchestrator
  }

  /**
   * 当前会话级模型快照：只记录可由宿主 AgentModel.current() 观察到的路由与推理强度。
   * 不在此处修改全局设置；宿主不提供时字段为空，审批时不会伪造一致性。
   */
  private async runtimeSnapshot(sessionId?: string): Promise<RuntimeSnapshot> {
    const recorded = sessionId ? this.observedAgentRuntime(sessionId) : undefined
    if (recorded && recorded.provider && recorded.model) return recorded
    const target = await this.prepareRuntimeModelTarget().catch(() => undefined)
    const run = runtimeSettingsOf(this.effectiveConfig)
    return {
      provider: target?.provider || run.execProvider || '',
      model: target?.model || run.execModel || '',
      preset: run.execAgentPreset || '',
      reasoningEffort: '',
    }
  }

  /** 读取 agent.model.current()（若宿主提供），供审批/续接时比较是否发生配置漂移。 */
  private observedAgentRuntime(sessionId: string): RuntimeSnapshot | undefined {
    const agents = this.ctx.get('agents') as unknown as {
      get?: (id: string) => {
        model?: {
          current?: () => { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | undefined
        }
      } | undefined
    } | undefined
    try {
      const current = agents?.get?.(sessionId)?.model?.current?.()
      if (!current) return undefined
      return {
        provider: str(current.provider),
        model: str(current.model),
        preset: this.effectiveConfig.execAgentPreset || '',
        reasoningEffort: str(current.reasoningEffort),
      }
    } catch {
      return undefined
    }
  }

  async ready(): Promise<OpenedDomain> {
    if (this.domain) return this.domain
    try {
      this.domain = await this.ctx.storageDomain.open(ticketDomain)
    } catch (error) {
      // 存储域对同名 domain 只允许一个打开句柄。插件重载或上一次加载失败时，
      // 旧纤程可能留下未关闭的句柄；那是上一代的残留（同一进程内不会有两个
      // 活的消费者），回收后再打开一次，避免插件在重载后永久不可用。
      if (!isAlreadyOpen(error)) throw error
      const stale = this.ctx.storageDomain.get(ticketDomain.name)
      if (!stale) throw error
      this.ctx.logger?.warn?.(`xingtu-ticket: 回收上次遗留的 domain 句柄 ${ticketDomain.name}`)
      await stale.close()
      this.domain = await this.ctx.storageDomain.open(ticketDomain)
    }
    this.hydrateRuntimeSettings(this.domain)
    await this.migrateLegacyTaskArtifacts(this.domain)
    return this.domain
  }

  /**
   * v4 只读兼容迁移：旧任务只把方案/结果存在 task 投影里。首次打开时生成稳定的
   * legacy_* 方案/结果资产并写回归档标记，此后纠正/重派/附件更新/重置清理当前投影
   * 也不会丢原文。只补缺失记录；已有记录保持原样，不伪造人工决定。
   */
  private async migrateLegacyTaskArtifacts(domain: OpenedDomain): Promise<void> {
    const now = NOW()
    let migrated = 0
    const planTasks = new Set<string>()
    const resultTasks = new Set<string>()
    for (const [, raw] of domain.table('plans').entries()) {
      const plan = raw as Plan
      if (!plan.version || !plan.contentHash) {
        const computedVersion = Number(plan.version) || 1
        const normalized = this.normalizePlanRows([{ ...plan, version: computedVersion }])[0]
        await domain.table('plans').put(plan.planId, normalized)
        migrated += 1
      }
      planTasks.add(plan.taskId)
    }
    for (const [, raw] of domain.table('task_results').entries()) resultTasks.add((raw as TaskResult).taskId)
    for (const [, raw] of domain.table('tasks').entries()) {
      const task = raw as Task
      let next: Task = { ...task }
      const legacyPlan = legacyPlanFromTask(task, now)
      if (legacyPlan && !planTasks.has(task.taskId)) {
        // 只有表里没有同任务方案且任务确实保留了旧 Markdown 时才补 legacy v1。
        const normalized = this.normalizePlanRows([legacyPlan])[0]
        await domain.table('plans').put(normalized.planId, normalized)
        next = { ...next, planId: normalized.planId, planVersion: normalized.version }
        migrated += 1
      } else {
        if (legacyPlan && !next.planId) {
          // 已有 plans 行（例如纠正/失败前的旧布局）时任务只绑定最新一份；不改写既有方案。
          const rows = [...domain.table('plans').entries()].map(([, p]) => p as Plan).filter(p => p.taskId === task.taskId)
          const latest = rows.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0]
          if (latest) next = { ...next, planId: latest.planId, planVersion: Number(latest.version) || 1 }
        }
      }
      const legacyResult = legacyResultFromTask(task, now)
      if (legacyResult && !resultTasks.has(task.taskId)) {
        await domain.table('task_results').put(legacyResult.resultId, legacyResult)
        next = { ...next, resultId: legacyResult.resultId, resultOutcome: legacyResult.outcome }
        migrated += 1
      }
      if (task.status === 'DONE' && !task.archivedAt) {
        next = { ...next, archivedAt: now, archivedReason: task.archivedReason || '历史完成任务（兼容迁移为只读归档，未记录独立验收决定）' }
        migrated += 1
      }
      if (next !== task && Object.keys(next).some(key => (next as unknown as Record<string, unknown>)[key] !== (task as unknown as Record<string, unknown>)[key])) {
        await domain.table('tasks').put(task.taskId, next)
      }
    }
    if (migrated) {
      await domain.table('audit').put(`a${String(domain.global.get().auditSeq + 1).padStart(8, '0')}`, { seq: domain.global.get().auditSeq + 1, time: now, actor: 'system', action: 'task.artifacts-migrated', ticketId: '', detail: `legacy 资产兼容迁移 ${migrated} 项（只读保留，无人工决定伪造）`, requestId: '' } as AuditEvent)
      await domain.global.set({ ...domain.global.get(), auditSeq: domain.global.get().auditSeq + 1 })
    }
  }

  /** 插件卸载时释放存储域，让下一次加载能重新打开。 */
  async close(): Promise<void> {
    const domain = this.domain
    this.domain = undefined
    this.settingsHydrated = false
    this.adapters.clear()
    if (!domain) return
    await domain.close().catch(error => this.ctx.logger?.warn?.(error))
  }

  // ---------- 审计与通用 ----------

  async audit(actor: string, action: string, ticketId = '', detail = '', requestId = ''): Promise<void> {
    const domain = await this.ready()
    const seq = domain.global.get().auditSeq + 1
    await domain.global.set({ ...domain.global.get(), auditSeq: seq })
    const event: AuditEvent = { seq, time: NOW(), actor, action, ticketId, detail, requestId }
    await domain.table('audit').put(`a${String(seq).padStart(8, '0')}`, event)
  }

  async listAudit(ticketId = '', limit = 200): Promise<AuditEvent[]> {
    const domain = await this.ready()
    const out = [...domain.table('audit').entries()].map(([, v]) => v as AuditEvent)
    const filtered = ticketId ? out.filter(a => a.ticketId === ticketId) : out
    return filtered.sort((a, b) => b.seq - a.seq).slice(0, limit)
  }

  // ---------- 环境 ----------

  async listEnvironments(): Promise<Array<Environment & { passwordConfigured: boolean }>> {
    const domain = await this.ready()
    const credentials = this.credentials()
    const out: Array<Environment & { passwordConfigured: boolean }> = []
    for (const [, env] of domain.table('environments').entries()) {
      const e = env as Environment
      const info = await credentials.describe(e.credentialRef).catch(() => ({ configured: false }))
      out.push({ ...e, passwordConfigured: info.configured })
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async saveEnvironment(input: { environmentId?: string; name: string; baseUrl: string; account: string; password?: string; enabled?: boolean }): Promise<string> {
    const domain = await this.ready()
    const credentials = this.credentials()
    const environmentId = input.environmentId || `env_${randomUUID().slice(0, 8)}`
    const existing = domain.table('environments').get(environmentId) as Environment | undefined
    const credentialRef = existing?.credentialRef || `XINGTU_TICKET_${environmentId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
    const password = input.password?.trim()
    if (existing && !password) {
      const info = await credentials.describe(credentialRef)
      if (!info.configured) throw new TicketError('ticket/password-required', '该环境尚未配置密码，请填写密码后再保存')
    } else if (password) {
      await credentials.set(credentialRef, password)
    } else {
      throw new TicketError('ticket/password-required', '新环境必须填写密码')
    }
    const record: Environment = {
      environmentId,
      name: input.name.trim(),
      baseUrl: input.baseUrl.trim(),
      account: input.account.trim(),
      credentialRef,
      enabled: input.enabled ?? true,
      createdAt: existing?.createdAt ?? NOW(),
      updatedAt: NOW(),
    }
    await domain.table('environments').put(environmentId, record)
    this.adapters.delete(environmentId)
    await this.audit('user', existing ? 'environment.updated' : 'environment.created', '', `${record.name}（${record.account}）`)
    return environmentId
  }

  async deleteEnvironment(environmentId: string): Promise<void> {
    const domain = await this.ready()
    await domain.table('environments').delete(environmentId)
    this.adapters.delete(environmentId)
    await this.audit('user', 'environment.deleted', '', environmentId)
  }

  /**
   * 配置中心「手动同步 / 重新拉取范围」的项目目录（只读）。
   * 与 sync 使用同一个 adapter.myProjects()口径：只列当前账号参与的项目，不写本地表、不触发同步。
   */
  async listSyncProjects(environmentId?: string): Promise<{ environmentId: string; projects: Array<{ id: string; name: string }> }> {
    const environments = await this.listEnvironments()
    const env = environmentId
      ? environments.find(entry => entry.environmentId === environmentId)
      : environments.find(entry => entry.enabled)
    if (!env) throw new TicketError('ticket/no-environment', '尚未配置可用的星图环境，暂时无法读取项目目录；不选项目仍可同步全部')
    if (env.enabled === false) throw new TicketError('ticket/environment-disabled', '该星图环境已停用，无法读取项目目录')
    const adapter = await this.adapter(env.environmentId)
    const list = await adapter.myProjects()
    const seen = new Set<string>()
    const projects: Array<{ id: string; name: string }> = []
    for (const item of Array.isArray(list) ? list : []) {
      const name = str(item?.name).trim()
      if (!name || seen.has(name)) continue
      seen.add(name)
      projects.push({ id: str(item?.id), name })
    }
    projects.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    return { environmentId: env.environmentId, projects }
  }

  async testEnvironment(environmentId: string): Promise<{ ok: boolean; message: string; projects?: number }> {
    try {
      const adapter = await this.adapter(environmentId)
      const result = await adapter.probe()
      return { ok: true, message: `连接成功，读取到 ${result.projects} 个项目`, projects: result.projects }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }

  async adapter(environmentId: string): Promise<XingtuAdapter> {
    const domain = await this.ready()
    const env = domain.table('environments').get(environmentId) as Environment | undefined
    if (!env) throw new TicketError('ticket/environment-not-found', '星图环境不存在')
    if (!env.enabled) throw new TicketError('ticket/environment-disabled', '该星图环境已停用')
    const cached = this.adapters.get(environmentId)
    if (cached) return cached
    const hit = await this.credentials().resolve(env.credentialRef)
    if (!hit?.value) throw new TicketError('ticket/password-missing', '该环境尚未配置密码')
    const adapter = new XingtuAdapter(env.baseUrl, env.account, hit.value, this.effectiveConfig.requestTimeoutMs)
    this.adapters.set(environmentId, adapter)
    return adapter
  }

  /** 连接失败后丢弃缓存的适配器，下一次调用会重新登录。 */
  resetAdapter(environmentId: string): void {
    this.adapters.delete(environmentId)
  }

  private credentials(): CredentialsLike {
    const credentials = this.ctx.get('credentials')
    if (!credentials) throw new TicketError('ticket/credentials-unavailable', '当前 profile 未启用凭据服务，无法保存星图密码')
    return credentials as unknown as CredentialsLike
  }

  // ---------- 场景与规则 ----------

  async listScenes(): Promise<Scene[]> {
    const domain = await this.ready()
    // 老数据没有 autoDispatch 字段：一律按「不自动执行」读出来，避免历史场景被默认开启。
    return [...domain.table('scenes').entries()]
      .map(([, s]) => ({ ...(s as Scene), autoDispatch: (s as Scene).autoDispatch === true }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async saveScene(input: { sceneId?: string; name: string; workspaceId?: string; cwd?: string; defaultPreset?: string; autoDispatch?: boolean }): Promise<string> {
    const domain = await this.ready()
    const sceneId = input.sceneId || `scene_${randomUUID().slice(0, 8)}`
    const existing = domain.table('scenes').get(sceneId) as Scene | undefined
    if (!input.name.trim()) throw new TicketError('ticket/scene-name-required', '场景名称不能为空')
    if (!input.workspaceId && !input.cwd?.trim()) throw new TicketError('ticket/scene-target-required', '场景必须绑定工作区或工作目录')
    const record: Scene = {
      sceneId,
      name: input.name.trim(),
      workspaceId: input.workspaceId ?? '',
      cwd: input.cwd?.trim() ?? '',
      defaultPreset: input.defaultPreset?.trim() ?? '',
      autoDispatch: input.autoDispatch ?? existing?.autoDispatch ?? false,
      createdAt: existing?.createdAt ?? NOW(),
      updatedAt: NOW(),
    }
    await domain.table('scenes').put(sceneId, record)
    return sceneId
  }

  async deleteScene(sceneId: string): Promise<void> {
    const domain = await this.ready()
    await domain.table('scenes').delete(sceneId)
  }

  async listRules(): Promise<SceneRule[]> {
    const domain = await this.ready()
    return [...domain.table('rules').entries()].map(([, r]) => r as SceneRule).sort((a, b) => a.position - b.position)
  }

  async saveRules(rules: Array<Omit<SceneRule, 'ruleId' | 'position'> & { ruleId?: string }>): Promise<SceneRule[]> {
    const domain = await this.ready()
    const ids = new Set<string>()
    const out: SceneRule[] = []
    for (const [index, rule] of rules.entries()) {
      const ruleId = rule.ruleId && ids.has(rule.ruleId) === false ? rule.ruleId : `rule_${randomUUID().slice(0, 8)}`
      ids.add(ruleId)
      const record: SceneRule = { ruleId, kind: rule.kind, match: rule.match.trim(), sceneId: rule.sceneId, position: index }
      await domain.table('rules').put(ruleId, record)
      out.push(record)
    }
    for (const key of domain.table('rules').keys()) if (!ids.has(key)) await domain.table('rules').delete(key)
    return out
  }

  resolveScene(ticket: Pick<Ticket, 'identifier' | 'projectId' | 'moduleName' | 'versionName'>, rules: SceneRule[]): string {
    const ordered = [...rules].sort((a, b) => a.position - b.position)
    const hit = ordered.find(r => (r.kind === 'item' && r.match === ticket.identifier)
      || (r.kind === 'module' && r.match === ticket.moduleName)
      || (r.kind === 'version' && r.match === ticket.versionName)
      || (r.kind === 'project' && r.match === ticket.projectId))
    return hit?.sceneId ?? ''
  }

  /** 场景是否开启「自动执行」：默认 false，只有人工打开过才派会话。 */
  async sceneAutoEnabled(sceneId: string): Promise<boolean> {
    if (!sceneId) return false
    const domain = await this.ready()
    const scene = domain.table('scenes').get(sceneId) as Scene | undefined
    return scene?.autoDispatch === true
  }

  /**
   * 一次性迁移：
   * 1) 老场景补上 autoDispatch=false（只同步、不自动跑）；
   * 2) 把「没有执行会话却停在执行中」的任务改回 QUEUED，
   *    否则并发计数会被这些假执行中的任务永久占满，后面再也派不出去。
   */
  async migrateDispatchDefaults(): Promise<{ scenes: number; tasks: number }> {
    const domain = await this.ready()
    let scenes = 0
    for (const [sceneId, raw] of domain.table('scenes').entries()) {
      const scene = raw as Scene
      if (typeof scene.autoDispatch === 'boolean') continue
      await domain.table('scenes').put(sceneId, { ...scene, autoDispatch: false, updatedAt: NOW() })
      scenes++
    }
    let tasks = 0
    for (const [taskId, raw] of domain.table('tasks').entries()) {
      const task = raw as Task
      if (task.sessionId) continue
      if (task.status === 'PLANNING' || task.status === 'AUTO_RUNNING' || task.status === 'IMPLEMENTING' || task.status === 'TRIAGING') {
        await domain.table('tasks').put(taskId, { ...task, status: 'QUEUED', updatedAt: NOW() })
        tasks++
      }
    }
    if (scenes || tasks) await this.audit('system', 'task.queue-migrated', '', `场景 ${scenes} 置为不自动执行；任务 ${tasks} 改回排队中`)
    return { scenes, tasks }
  }

  // ---------- 工单 ----------

  async listTickets(filter: TicketFilter = {}): Promise<{ items: TicketView[]; total: number; counts: Record<string, number>; owners: string[]; projects: Array<{ id: string; name: string; count: number }> }> {
    const domain = await this.ready()
    const query = filter.query?.trim().toLowerCase() ?? ''
    const now = NOW()
    // 视图计数基于「当前环境 + 是否包含已关闭」的全集，不受搜索/分页影响，
    // 否则页签数字会随筛选变化，看起来像在乱跳。
    const base = [...domain.table('tickets').entries()]
      .map(([, t]) => t as Ticket)
      .filter(t => (!filter.environmentId || t.environmentId === filter.environmentId)
        && (filter.includeClosed || !t.remoteClosed))
    const counts: Record<string, number> = {
      all: base.length,
      today: base.filter(t => matchesView(t, 'today', now)).length,
      mine: base.filter(t => t.myRole === 'head').length,
      assist: base.filter(t => matchesView(t, 'assist', now)).length,
      hours: base.filter(t => matchesView(t, 'hours', now)).length,
      changed: base.filter(t => isUnread(t)).length,
      overdue: base.filter(t => isOverdue(t, now)).length,
      review: base.filter(t => t.executionStatus === '待验收').length,
      pending: base.filter(t => t.executionStatus === '待派单').length,
      running: base.filter(t => t.executionStatus === '执行中' || t.executionStatus === '待授权').length,
    }
    const items = base
      .filter(t => matchesView(t, filter.view ?? 'all', now))
      .filter(t => (!filter.executionStatus || t.executionStatus === filter.executionStatus)
        && (!filter.sceneId || (filter.sceneId === '__unassigned__' ? t.sceneId === '' : t.sceneId === filter.sceneId))
        && (!filter.projectId || t.projectId === filter.projectId)
        && (!filter.priority || t.localPriority === filter.priority)
        && (!filter.role || matchesRole(t, filter.role))
        && (!filter.ownerScope || filter.ownerScope === 'all'
          || (filter.ownerScope === 'mine' ? t.myRole === 'head' : t.myRole !== 'head'))
        && (!filter.owner || (filter.owner === 'me' ? t.myRole === 'head' : t.headName === filter.owner || t.head === filter.owner))
        && (!filter.onlyOverdue || isOverdue(t, now))
        && (!filter.staleDays || Date.parse(t.updatedAt) < Date.parse(now) - filter.staleDays * 86_400_000)
        && (!query || `${t.identifier} ${t.title} ${t.projectName} ${t.moduleName} ${t.headName} ${t.head}`.toLowerCase().includes(query)))

    const order: Record<Priority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 }
    const sorters: Record<string, (a: Ticket, b: Ticket) => number> = {
      priority: (a, b) => ticketSortBucket(a) - ticketSortBucket(b)
        || (a.myRole === 'head' ? 0 : 1) - (b.myRole === 'head' ? 0 : 1)
        || order[a.localPriority] - order[b.localPriority]
        || b.createTime.localeCompare(a.createTime),
      planned: (a, b) => (a.plannedEndAt || '9999').localeCompare(b.plannedEndAt || '9999'),
      updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
      created: (a, b) => b.createTime.localeCompare(a.createTime),
    }
    items.sort(sorters[filter.sort ?? 'priority'] ?? sorters.priority)

    const offset = filter.offset ?? 0
    const limit = filter.limit ?? 50
    // 工单只存 sceneId；卡片要显示场景名称，所以在返回时按场景表补 sceneName，
    // 避免页面拿到内部 id（如 scene_xxx）或 undefined。
    const scenes = new Map(
      [...domain.table('scenes').entries()].map(([, s]) => [(s as Scene).sceneId, (s as Scene).name]),
    )
    const decorated = items.map(t => decorateTicket(t, scenes.get(t.sceneId) ?? ''))
    // 负责人与项目的可选项也从同一份全集推导，页面不必额外发请求，也不会出现「筛完就少选项」。
    const owners = [...new Set(base.map(t => t.headName || t.head).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
    const projectCount = new Map<string, { id: string; name: string; count: number }>()
    for (const t of base) {
      if (!t.projectId) continue
      const hit = projectCount.get(t.projectId)
      if (hit) hit.count += 1
      else projectCount.set(t.projectId, { id: t.projectId, name: t.projectName || t.projectId, count: 1 })
    }
    const projects = [...projectCount.values()].sort((a, b) => b.count - a.count)
    return { items: decorated.slice(offset, offset + limit), total: items.length, counts, owners, projects }
  }

  async getTicket(ticketId: string): Promise<TicketView> {
    const domain = await this.ready()
    const ticket = domain.table('tickets').get(ticketId) as Ticket | undefined
    if (!ticket) throw new TicketError('ticket/not-found', `工单 ${ticketId} 不存在`)
    const scene = ticket.sceneId
      ? (domain.table('scenes').get(ticket.sceneId) as Scene | undefined)
      : undefined
    return decorateTicket(ticket, scene?.name ?? '')
  }

  async updateTicket(ticketId: string, patch: { sceneId?: string; localPriority?: Priority; responseDraft?: string }, actor = 'user'): Promise<Ticket> {
    const domain = await this.ready()
    // 先做存在性检查：表 update 对缺失键抛的是 domain 错误，对调用方不是有效提示。
    await this.getTicket(ticketId)
    if (patch.sceneId) {
      const scene = domain.table('scenes').get(patch.sceneId)
      if (!scene) throw new TicketError('ticket/scene-not-found', `场景 ${patch.sceneId} 不存在，请先配置场景`)
    }
    if (patch.localPriority !== undefined && !PRIORITIES.includes(patch.localPriority)) {
      throw new TicketError('ticket/priority-invalid', '本地紧急度只能是 P0、P1、P2、P3')
    }
    const next = await domain.table('tickets').update(ticketId, raw => {
      const ticket = raw
      return {
        ...ticket,
        ...(patch.sceneId === undefined ? {} : { sceneId: patch.sceneId }),
        ...(patch.localPriority === undefined ? {} : { localPriority: patch.localPriority }),
        ...(patch.responseDraft === undefined ? {} : { responseDraft: patch.responseDraft }),
        localRevision: ticket.localRevision + 1,
        updatedAt: NOW(),
      }
    })
    return next
  }

  async createLocalDraft(input: { title: string; detail: string; projectId: string; projectName: string; type?: string; sceneId?: string; priority?: Priority; environmentId: string }): Promise<Ticket> {
    const domain = await this.ready()
    const now = NOW()
    const ticketId = `local_${randomUUID().slice(0, 8)}`
    const ticket: Ticket = {
      ticketId,
      environmentId: input.environmentId,
      itemId: '',
      identifier: `本地草稿-${ticketId.slice(6)}`,
      projectId: input.projectId,
      projectName: input.projectName,
      moduleName: '',
      versionName: '',
      type: input.type ?? 'task',
      title: input.title.trim(),
      detail: input.detail ?? '',
      creator: '我',
      head: '',
      headName: '',
      testHead: '',
      members: [],
      remotePriority: '',
      localPriority: input.priority ?? 'P2',
      severity: '',
      processStatus: '',
      closeStatus: 0,
      completeRate: 0,
      remoteClosed: false,
      sceneId: input.sceneId ?? '',
      executionStatus: '待派单',
      plannedStartAt: '',
      plannedEndAt: '',
      createTime: now,
      remoteHours: 0,
      localHours: 0,
      responseDraft: '',
      responses: [],
      myRole: 'head',
      source: 'manual',
      syncState: 'new',
      remoteVersion: '',
      localRevision: 0,
      createdAt: now,
      updatedAt: now,
      lastSyncAt: '',
      lastRefreshAt: '',
      hoursDate: '',
      attachments: [],
      remoteUpdateTime: '',
    }
    await domain.table('tickets').put(ticketId, ticket)
    await this.audit('user', 'ticket.draft-created', ticketId, ticket.title)
    return ticket
  }

  // ---------- 同步 ----------

  async listSyncRuns(limit = 20): Promise<SyncRun[]> {
    const domain = await this.ready()
    return [...domain.table('sync_runs').entries()].map(([, r]) => r as SyncRun).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit)
  }

  async lastSyncAt(): Promise<string> {
    const runs = await this.listSyncRuns(20)
    return runs.find(r => r.status === 'ok' || r.status === 'partial')?.finishedAt ?? ''
  }

  async isSyncing(): Promise<boolean> {
    return this.syncing
  }

  async sync(
    kind: SyncRun['kind'],
    environmentId: string,
    actor = 'user',
    scope?: { projectNames?: string[] },
  ): Promise<SyncRun> {
    if (this.syncing) throw new TicketError('ticket/sync-running', '已有同步正在进行，请稍后再试')
    this.syncing = true
    const domain = await this.ready()
    const run: SyncRun = {
      runId: `run_${randomUUID().slice(0, 8)}`,
      environmentId,
      kind,
      status: 'running',
      startedAt: NOW(),
      finishedAt: '',
      added: 0,
      changed: 0,
      closed: 0,
      removed: 0,
      failed: 0,
      errors: [],
      memberCheck: 'ok',
    }
    await domain.table('sync_runs').put(run.runId, run)
    try {
      const adapter = await this.adapter(environmentId)
      const [userId, allProjects, rules] = await Promise.all([adapter.resolveUserId(), adapter.myProjects(), this.listRules()])
      if (!allProjects.length) throw new TicketError('ticket/no-projects', '当前账号没有参与任何星图项目，或项目列表读取失败')
      // 手动同步可以只拉指定项目（例如只拉「福建广电缴费」），自动同步不带 scope 仍然全量。
      // 这是配置中心/工具的整项目同步范围；详情页「同步本工单」只调用 refreshTicket，不走这里。
      const wanted = (scope?.projectNames ?? []).map(name => str(name).trim()).filter(Boolean)
      const projects = wanted.length
        ? allProjects.filter(project => wanted.some(name => project.name.includes(name)))
        : allProjects
      if (!projects.length) {
        const target = wanted.join('、')
        throw new TicketError('ticket/no-projects', `没有匹配「${target}」的星图项目；可拉取的项目：${allProjects.map(p => p.name).join('、')}`)
      }
      for (const project of projects) {
        try {
          const items = await adapter.projectItems(project.id)
          const isOpen = (item: RawItem) => item.closeStatus === 0 || item.closeStatus === null || item.closeStatus === undefined
          // 角色按「命中原因」记录，而不是一个 involved 布尔：head > testHead > member。
          // 页面据此决定默认视图和主操作（负责人派单、其余人只填工时）。
          const roles = new Map<string, TicketRole>()
          const rest: RawItem[] = []
          for (const item of items) {
            const itemId = str(item.id)
            if (userId && str(item.head) === userId) roles.set(itemId, 'head')
            else if (userId && str(item.testHead) === userId) roles.set(itemId, 'testHead')
            else if (isOpen(item)) rest.push(item)
          }
          // 工作成员接口失败时降级为“仅负责人/测试负责人”，并如实标记；降级后不做“失去成员”清理，避免误删。
          let membershipChecked = false
          if (this.effectiveConfig.memberCheckEnabled && userId) {
            membershipChecked = true
            for (const item of rest) {
              try {
                if ((await adapter.memberUserIds(str(item.id))).includes(userId)) roles.set(str(item.id), 'member')
              } catch {
                membershipChecked = false
                run.memberCheck = 'unavailable'
                break
              }
            }
          }
          // pageList 是当前账号在该项目下“能看见的事项”集合。本地同步来的工单一旦从集合中消失，
          // 或仍在列表中但已不在负责人/测试负责人/工作成员范围内，就不再属于我：
          // 重新同步时移除本地工单及其任务/派单/方案，避免已移出成员的事项永远留在待办里。
          // source=manual 的按编号手动拉取保留，不受自动清理影响。
          const itemsById = new Map(items.map(item => [str(item.id), item]))
          const localTickets = [...domain.table('tickets').entries()]
            .map(([, raw]) => raw as Ticket)
            .filter(ticket => ticket.environmentId === environmentId && ticket.projectId === project.id && ticket.itemId)
          const revoked = new Set<string>()
          for (const ticket of localTickets) {
            if (ticket.source === 'manual') continue
            const remoteItem = itemsById.get(ticket.itemId)
            const roleLost = Boolean(remoteItem && membershipChecked && isOpen(remoteItem) && !roles.has(ticket.itemId))
            if (!remoteItem || roleLost) {
              await this.removeSyncedTicket(
                ticket,
                roleLost
                  ? '已不在星图事项成员/负责人范围内，本地移除'
                  : '已不在星图可见事项列表（被移出成员或事项被删除/转移），本地移除',
              )
              revoked.add(ticket.itemId)
              run.removed++
            }
          }
          const stored = new Set(localTickets.map(ticket => ticket.itemId))
          const targets = items.filter(item => roles.has(str(item.id))
            || (!revoked.has(str(item.id)) && stored.has(str(item.id)) && (kind === 'full' || isOpen(item))))
          const outcomes = await mapLimit(targets, this.effectiveConfig.detailConcurrency, async item =>
            this.upsertTicket(environmentId, project.id, project.name, await adapter.itemDetail(str(item.id)), rules, roles.get(str(item.id)) ?? 'none'))
          for (const outcome of outcomes) {
            if (outcome === 'added') run.added++
            else if (outcome === 'changed') run.changed++
            else if (outcome === 'closed') run.closed++
          }
          // 已关闭事项和终态流程（complete/pass/...）都要收尾活跃任务；不能只在 autoTrackEnabled 打开时收尾，
          // 也不能只看 closeStatus=0（星图网页标 complete 时可能还没关单，旧任务却已被对齐成「已完成」）。
          for (const item of targets) {
            const ticketId = `${environmentId}:${str(item.id)}`
            try {
              if (!isOpen(item)) {
                await this.closeTaskOf(ticketId, '同步时发现星图事项已关闭')
                continue
              }
              if (this.isTicketFinished(await this.getTicket(ticketId))) {
                await this.closeTaskOf(ticketId, '同步时发现星图流程已完结')
                continue
              }
              if (!this.effectiveConfig.autoTrackEnabled) continue
              // 拉取任务时顺带把相关文件落到本地；MD5 变了会在这里发现并把任务打回排队。
              await this.syncTicketAttachments(ticketId)
              await this.autoIngestAfterSync(ticketId)
            } catch (error) {
              await this.audit('system', 'task.ingest-failed', ticketId, error instanceof Error ? error.message : String(error))
            }
          }
        } catch (error) {
          run.failed++
          run.errors.push(`${project.name}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      run.status = run.failed === 0 ? 'ok' : (run.errors.length >= projects.length ? 'failed' : 'partial')
      // 兜底：本轮没覆盖到的项目/工单里，已完成或关闭的也不留活跃任务。
      // 只对当前生效环境内的工单做对账；同步其他环境（或有限范围）不触碰其他环境的工单。
      try {
        await this.reconcileFinishedTasks(environmentId)
      } catch (error) {
        run.errors.push(`对账失败：${error instanceof Error ? error.message : String(error)}`)
      }
    } catch (error) {
      run.status = 'failed'
      run.errors.push(error instanceof Error ? error.message : String(error))
      this.resetAdapter(environmentId)
    } finally {
      run.finishedAt = NOW()
      await domain.table('sync_runs').put(run.runId, run)
      this.syncing = false
      await this.audit(actor, `sync.${run.status}`, '', `${run.kind}：新增 ${run.added}，变更 ${run.changed}，关闭 ${run.closed}，移除 ${run.removed}，失败 ${run.failed}`, run.runId)
    }
    return run
  }

  /** 写入或更新一条工单；本地字段（场景、紧急度、执行状态、草稿）绝不被同步覆盖。 */
  private async upsertTicket(environmentId: string, projectId: string, projectName: string, detail: Record<string, unknown>, rules: SceneRule[], role: TicketRole, origin: 'sync' | 'manual' = 'sync'): Promise<'added' | 'changed' | 'unchanged' | 'closed'> {
    const domain = await this.ready()
    const itemId = str(detail.id)
    const identifier = str(detail.identifier)
    if (!itemId || !identifier) return 'unchanged'
    const now = NOW()
    const normalized = normalizeRemoteTicket(detail)
    const version = normalized.version
    const remote = {
      title: str(detail.title),
      detail: str(detail.content),
      type: str(detail.type),
      remotePriority: str(detail.priority),
      severity: str(detail.severity),
      processStatus: str(detail.processStatus),
      closeStatus: num(detail.closeStatus),
      completeRate: num(detail.completeRate),
      // 星图事项主表的更新时间；附件是子表，上送附件是否会刷新它需要用真实数据验证。
      remoteUpdateTime: str(detail.updateTime ?? detail.lastUpdateTime),
      plannedStartAt: str(detail.startTime),
      plannedEndAt: str(detail.endTime),
      head: str(detail.head),
      headName: str(detail.headName),
      testHead: str(detail.testHead),
      creator: str(detail.createName ?? detail.creatorName),
      members: Array.isArray(detail.members) ? detail.members.map(m => (typeof m === 'string' ? m : str((m as Record<string, unknown>)?.id))).filter(Boolean) : [],
      projectId,
      projectName: projectName || str(detail.projectName),
      moduleName: str(detail.projectModuleName ?? detail.moduleName ?? detail.module),
      versionName: str(detail.projectVersionName ?? detail.versionName ?? detail.version),
      remoteVersion: version,
      lastSyncAt: now,
    }
    const ticketId = `${environmentId}:${itemId}`
    const existing = domain.table('tickets').get(ticketId) as Ticket | undefined
    if (existing) {
      const changed = existing.remoteVersion !== version
      const nextRemoteClosed = normalized.patch.remoteClosed ?? existing.remoteClosed
      const nextProcessStatus = normalized.patch.processStatus ?? existing.processStatus
      const justClosed = nextRemoteClosed && !existing.remoteClosed
      // 已存在的工单也要按「当前」规则补场景：规则通常是在首轮同步之后才配好的，
      // 只在新建时解析会导致存量工单永远停在「未分配」。
      const nextProjectId = normalized.patch.projectId ?? projectId
      const nextModuleName = normalized.patch.moduleName ?? existing.moduleName
      const nextVersionName = normalized.patch.versionName ?? existing.versionName
      const resolved = this.resolveScene(
        { identifier, projectId: nextProjectId, moduleName: nextModuleName, versionName: nextVersionName },
        rules,
      )
      const needScene = !existing.sceneId && resolved
      // 星图侧已经走完流程（关闭，或流程状态到了终态）时，本地也应显示「已完成」。
      // 否则会长期出现「本地已完成 / 星图 tested」这种两边不一致的状态。
      const remoteDone = nextRemoteClosed || /^(complete|pass|passed|closed|finish|finished)$/i.test(nextProcessStatus)
      const syncTo = remoteDone ? checkTransition('syncClosed', existing.executionStatus as ExecutionStatus) : null
      const needStatus = remoteDone && existing.executionStatus !== '已完成' && (syncTo?.ok ?? false)
      if (!changed && !needScene && !needStatus) {
        // 内容没变也把「星图更新时间 / 上次同步时间」刷一下，页面的时间列才不会停在旧值。
        if (existing.remoteUpdateTime !== (normalized.patch.remoteUpdateTime ?? existing.remoteUpdateTime) || existing.lastSyncAt !== now) {
          await domain.table('tickets').update(ticketId, t => ({
            ...(t as Ticket),
            remoteUpdateTime: normalized.patch.remoteUpdateTime ?? (t as Ticket).remoteUpdateTime,
            lastSyncAt: now,
          }))
        }
        return 'unchanged'
      }
      await domain.table('tickets').update(ticketId, t => ({
        ...(t as Ticket),
      // 主数据字段只在远端明确返回时覆盖；传入项目目录兜底，避免局部回包把项目名/模块清空。
      ...normalized.patch,
        projectName: normalized.patch.projectName ?? ((t as Ticket).projectName || projectName),
        moduleName: normalized.patch.moduleName ?? (t as Ticket).moduleName,
        versionName: normalized.patch.versionName ?? (t as Ticket).versionName,
        type: normalized.patch.type ?? (t as Ticket).type,
        remoteUpdateTime: normalized.patch.remoteUpdateTime ?? (t as Ticket).remoteUpdateTime,
        remoteVersion: version,
        lastSyncAt: now,
        // 用户手动指定的场景优先，不被规则覆盖。
        sceneId: (t as Ticket).sceneId || resolved,
        // 角色只在这次同步明确命中时更新：已经手动拉取（none）的事项不因为一次全量同步被改成「成员」。
        myRole: role === 'none' ? (t as Ticket).myRole : role,
        source: origin === 'manual' ? 'manual' : (t as Ticket).source,
        // 星图已完结就对齐本地状态；其余情况保留本地状态（可能正在派单执行）。
        executionStatus: remoteDone && syncTo?.ok ? syncTo.to : (t as Ticket).executionStatus,
        syncState: changed ? 'changed' : 'synced',
        updatedAt: now,
      }))
      if (needStatus && !changed) {
        await this.audit('sync', 'ticket.status-aligned', ticketId, `${identifier} 星图已完结，本地状态对齐为「已完成」`)
      }
      if (needScene && !changed) {
        await this.audit('sync', 'ticket.scene-mapped', ticketId, `${identifier} 按项目规则自动分配场景`)
        return 'changed'
      }
      await this.audit('sync', justClosed ? 'ticket.remote-closed' : 'ticket.remote-changed', ticketId, `${identifier} 的星图内容有更新`)
      return justClosed ? 'closed' : 'changed'
    }
    if (role === 'none') return 'unchanged'
    const mapped = this.effectiveConfig.priorityMap[str(detail.priority)] as Priority | undefined
    const draft: Ticket = {
      ticketId,
      environmentId,
      itemId,
      identifier,
      localPriority: mapped ?? 'P2',
      sceneId: this.resolveScene({
        identifier, projectId: normalized.patch.projectId ?? projectId,
        moduleName: normalized.patch.moduleName ?? remote.moduleName,
        versionName: normalized.patch.versionName ?? remote.versionName,
      }, rules),
      executionStatus: '待派单',
      createTime: str(detail.createTime) || now,
      remoteHours: 0,
      localHours: 0,
      responseDraft: '',
      responses: [],
      myRole: role,
      source: origin,
      syncState: 'new',
      localRevision: 0,
      createdAt: now,
      updatedAt: now,
      lastRefreshAt: '',
      hoursDate: '',
      attachments: [],
      ...remote,
      // 星图单条详情里的这些字段比目录参数更权威（包括空值）；其余映射沿用上面的默认值。
      ...normalized.patch,
      remoteClosed: normalized.patch.remoteClosed ?? false,
    }
    await domain.table('tickets').put(ticketId, draft)
    await this.audit('sync', 'ticket.created', ticketId, `${identifier} ${draft.title}`)
    return 'added'
  }

  // ---------- 单条刷新 ----------

  /**
   * 清理已不属于当前账号的本地同步工单。
   * 只删除未归档的本地副本及活跃任务链；已完成/已归档任务及其方案、决定、结果、
   * 历史派单属于验收证据，从同步移除中隔离保留（不可再操作，只读查询）。审计与附件缓存始终保留。
   */
  private async removeSyncedTicket(ticket: Ticket, reason: string, actor = 'sync'): Promise<void> {
    const domain = await this.ready()
    const now = NOW()
    const allTasks = [...domain.table('tasks').entries()].filter(([, raw]) => (raw as Task).ticketId === ticket.ticketId)
    const archivedTaskIds = new Set(allTasks
      .filter(([, raw]) => { const t = raw as Task; return Boolean(t.archivedAt) || t.status === 'DONE' })
      .map(([taskId]) => taskId))
    const taskIds = allTasks.map(([taskId]) => taskId).filter(taskId => !archivedTaskIds.has(taskId))
    if (taskIds.length) {
      const planIds = [...domain.table('plans').entries()]
        .filter(([, raw]) => taskIds.includes((raw as Plan).taskId))
        .map(([planId]) => planId)
      if (planIds.length) await domain.table('plans').deleteMany(planIds)
      for (const table of ['task_decisions', 'task_results'] as const) {
        const removedKeys = [...domain.table(table).entries()]
          .filter(([, raw]) => taskIds.includes((raw as { taskId?: string }).taskId || ''))
          .map(([key]) => key)
        if (removedKeys.length) await domain.table(table).deleteMany(removedKeys)
      }
      await domain.table('tasks').deleteMany(taskIds)
    }
    // 归档任务：补归档标记并终结仍留在等待状态的旧派单（历史派单可只读追溯）。
    for (const taskId of archivedTaskIds) {
      const task = domain.table('tasks').get(taskId) as Task
      await domain.table('tasks').put(taskId, { ...task, archivedAt: task.archivedAt || now, archivedReason: task.archivedReason || `${reason}（本地保留验收证据）`, updatedAt: now })
    }
    // 已归档工单的全部派单记录均属于验收证据；只要该工单有归档任务，就保留所有派单且禁止再审阅续接。
    const archivedDispatches = [...domain.table('dispatches').entries()]
      .filter(([, raw]) => (raw as Dispatch).ticketId === ticket.ticketId)
    if (archivedTaskIds.size > 0) {
      for (const [dispatchId, raw] of archivedDispatches) {
        const d = raw as Dispatch
        if (d.status === 'cancelled' || d.status === 'failed') continue
        await domain.table('dispatches').put(dispatchId, { ...d, status: 'cancelled', endedAt: d.endedAt || now, failure: d.failure || `${reason}（归档任务不再接受续接）`, watchdogLevel: 'ok', watchdogMessage: '' })
      }
    } else {
      const dispatchIds = archivedDispatches.map(([dispatchId]) => dispatchId)
      if (dispatchIds.length) await domain.table('dispatches').deleteMany(dispatchIds)
    }
    await domain.table('tickets').delete(ticket.ticketId)
    await this.audit(actor, 'ticket.removed', ticket.ticketId, `${ticket.identifier} ${reason}${archivedTaskIds.size ? `；归档任务 ${[...archivedTaskIds].join('、')} 及验收证据只读保留` : ''}`)
  }

  /** 单条刷新（兼容/缺 projectId 回退）：只拉这一条事项的详情，不跑全量同步，也不占用全局同步锁。 */
  async refreshTicket(ticketId: string, actor = 'user'): Promise<TicketView> {
    const domain = await this.ready()
    const ticket = domain.table('tickets').get(ticketId) as Ticket | undefined
    if (!ticket) throw new TicketError('ticket/not-found', `工单 ${ticketId} 不存在`)
    if (!ticket.itemId) throw new TicketError('ticket/no-remote-item', '本地草稿没有对应的星图事项，无法刷新')
    const [adapter, rules] = await Promise.all([this.adapter(ticket.environmentId), this.listRules()])
    let detail: Record<string, unknown>
    try {
      detail = await adapter.itemDetail(ticket.itemId)
    } catch (error) {
      if (ticket.source !== 'manual' && error instanceof XingtuError && (error.code === 'xingtu/item-missing' || error.code === 'xingtu/http-404')) {
        await this.removeSyncedTicket(ticket, '星图事项已删除或不可见，单条刷新时本地移除', actor)
        const scene = ticket.sceneId ? (domain.table('scenes').get(ticket.sceneId) as Scene | undefined) : undefined
        return { ...decorateTicket({ ...ticket, myRole: 'none' }, scene?.name ?? ''), removed: true }
      }
      throw error
    }
    // 单条刷新同样核对当前角色：被移出成员后不能因为 getById 仍可读就继续留着这张工单。
    let role: TicketRole = ticket.myRole
    if (ticket.source !== 'manual') {
      const userId = await adapter.resolveUserId()
      if (userId && str(detail.head) === userId) role = 'head'
      else if (userId && str(detail.testHead) === userId) role = 'testHead'
      else if (this.effectiveConfig.memberCheckEnabled && userId) {
        try {
          role = (await adapter.memberUserIds(ticket.itemId)).includes(userId) ? 'member' : 'none'
        } catch {
          role = ticket.myRole
        }
        if (role === 'none') {
          await this.removeSyncedTicket(ticket, '已不在星图事项成员/负责人范围内，单条刷新时本地移除', actor)
          const scene = ticket.sceneId ? (domain.table('scenes').get(ticket.sceneId) as Scene | undefined) : undefined
          return { ...decorateTicket({ ...ticket, myRole: 'none' }, scene?.name ?? ''), removed: true }
        }
      }
    }
    // 成员名单是星图的独立接口：getById 不返回成员。只读本工单的成员 id 与姓名；
    // 读不到时删除这份非权威回包里的 members，让 upsert 保留本地已知名单，不把读取失败当成清空。
    let membersKnown = Array.isArray(detail.members)
    if (typeof adapter.memberUserIds === 'function') {
      try {
        const memberIds = await adapter.memberUserIds(ticket.itemId)
        detail.members = memberIds
        membersKnown = true
        if (typeof adapter.memberUserNames === 'function') {
          try {
            const memberNames = await adapter.memberUserNames(ticket.itemId, memberIds)
            detail.memberNames = memberNames
          } catch (error) {
            await this.audit('system', 'ticket.member-names-failed', ticketId, error instanceof Error ? error.message : String(error))
          }
        }
      } catch (error) {
        membersKnown = false
        await this.audit('system', 'ticket.members-failed', ticketId, error instanceof Error ? error.message : String(error))
      }
    }
    if (!membersKnown) delete detail.members
    // 复用全量同步的写入逻辑：版本比较、场景解析、状态对齐都只有一份实现。
    const outcome = await this.upsertTicket(ticket.environmentId, ticket.projectId, ticket.projectName, detail, rules, role)
    // 单条刷新顺手核对附件：没缓存过的补下来，MD5 变了的就地更新。
    // 附件读取失败不阻断状态刷新，记录审计后仍继续做任务收尾。
    try {
      await this.syncTicketAttachments(ticketId)
    } catch (error) {
      await this.audit('system', 'attachment.sync-failed', ticketId, error instanceof Error ? error.message : String(error))
    }
    // 单条刷新与整批同步共用同一个完结口径：remoteClosed 或流程状态已到终态（upsertTicket 会把 executionStatus 对齐为「已完成」）。
    // 即使内容没变、刚关单标记此前已写入，也要把仍活跃的任务归档，不能只依赖 outcome === 'closed'。放在附件同步之后，避免附件变化重跑把刚归档的任务复活。
    const refreshedTicket = await this.getTicket(ticketId)
    if (this.isTicketFinished(refreshedTicket)) {
      const reason = outcome === 'closed'
        ? '单条刷新发现星图事项已关闭'
        : (refreshedTicket.remoteClosed ? '单条刷新发现星图事项已关闭' : '单条刷新发现星图流程已完结')
      await this.closeTaskOf(ticketId, reason)
    }
    await domain.table('tickets').update(ticketId, t => ({ ...(t as Ticket), lastRefreshAt: NOW() }))
    await this.audit(actor, 'ticket.refreshed', ticketId, `${ticket.identifier} 单条刷新`)
    return this.getTicket(ticketId)
  }

  /** 批量刷新：逐条执行，一条失败不影响其他条，返回逐条结果供页面展示。 */
  async refreshTickets(ticketIds: string[], actor = 'user'): Promise<Array<{ ticketId: string; ok: boolean; error?: string }>> {
    const out: Array<{ ticketId: string; ok: boolean; error?: string }> = []
    for (const ticketId of ticketIds.slice(0, 50)) {
      try {
        await this.refreshTicket(ticketId, actor)
        out.push({ ticketId, ok: true })
      } catch (error) {
        out.push({ ticketId, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return out
  }

  /** 标记已读：把 new/changed 归零，否则「新同步」永远清不掉。 */
  async markRead(ticketIds: string[], actor = 'user'): Promise<number> {
    const domain = await this.ready()
    let count = 0
    for (const ticketId of ticketIds.slice(0, 500)) {
      const ticket = domain.table('tickets').get(ticketId) as Ticket | undefined
      if (!ticket || !isUnread(ticket)) continue
      await domain.table('tickets').update(ticketId, t => ({ ...(t as Ticket), syncState: 'read' }))
      count += 1
    }
    if (count) await this.audit(actor, 'ticket.read', '', `标记 ${count} 条已读`)
    return count
  }

  // ---------- 今日清单（规则候选 + 模型排序） ----------

  /**
   * 规则候选：先把「现在为什么该做」算清楚，再交给模型排序。
   *
   * 不让模型从零挑选——候选集和打分理由都由本地事实推出，
   * 模型只负责在候选里排顺序并给一句人话理由，结果落库可审计。
   */
  async focusCandidates(limit = 15): Promise<FocusItem[]> {
    const domain = await this.ready()
    const now = NOW()
    const scored: Array<{ ticket: Ticket; score: number; reasons: string[] }> = []
    for (const [, raw] of domain.table('tickets').entries()) {
      const ticket = raw as Ticket
      if (ticket.remoteClosed || ticket.executionStatus === '已完成') continue
      const mine = ticket.myRole === 'head' || ticket.myRole === 'testHead'
      const waiting = ticket.executionStatus === '待验收' || ticket.executionStatus === '待授权'
      if (!mine && !waiting) continue
      const reasons: string[] = []
      let score = { P0: 30, P1: 20, P2: 8, P3: 2 }[ticket.localPriority] ?? 0
      if (ticket.localPriority === 'P0' || ticket.localPriority === 'P1') reasons.push(ticket.localPriority)
      if (isOverdue(ticket, now)) {
        const days = Math.max(1, Math.round((Date.parse(now) - Date.parse(String(ticket.plannedEndAt).replace(' ', 'T'))) / 86_400_000))
        score += 40 + Math.min(30, days * 10)
        reasons.push(`已逾期 ${days} 天`)
      } else {
        const end = Date.parse(String(ticket.plannedEndAt || '').replace(' ', 'T'))
        if (Number.isFinite(end) && end - Date.parse(now) <= 3 * 86_400_000) {
          score += 10
          reasons.push('3 天内到期')
        }
      }
      if (ticket.executionStatus === '待授权') { score += 30; reasons.push('等你授权') }
      if (ticket.executionStatus === '待验收') { score += 25; reasons.push('等你验收') }
      if (isUnread(ticket)) { score += 12; reasons.push('星图有变更') }
      if (ticket.myRole === 'head') { score += 10; reasons.push('你负责') }
      else if (ticket.myRole === 'testHead') { score += 5; reasons.push('你是测试负责人') }
      scored.push({ ticket, score, reasons })
    }
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, Math.max(1, limit)).map((entry, index) => {
      const step = this.suggestAction(entry.ticket)
      return {
        ticketId: entry.ticket.ticketId,
        identifier: entry.ticket.identifier,
        title: entry.ticket.title,
        rank: index + 1,
        reason: entry.reasons.join('，') || '待推进',
        nextAction: step.action,
        estimateMinutes: step.minutes,
      }
    })
  }

  /** 单个工单的「下一步」：与页面提示同源，避免两套判断。 */
  private suggestAction(ticket: Ticket): { action: FocusItem['nextAction']; minutes: number } {
    if (ticket.executionStatus === '待授权') return { action: 'auth', minutes: 5 }
    if (ticket.executionStatus === '待验收') return { action: 'accept', minutes: 10 }
    if (ticket.executionStatus === '已完成') return { action: 'publish', minutes: 10 }
    if (ticket.executionStatus === '执行中') return { action: 'watch', minutes: 5 }
    if (ticket.myRole === 'head' || ticket.myRole === 'testHead') return { action: 'dispatch', minutes: 30 }
    return { action: 'hours', minutes: 5 }
  }

  /** 最新清单；没有模型结果时用规则排序兜底（标注 model=rules）。 */
  async focusPlan(): Promise<FocusPlan> {
    const domain = await this.ready()
    const plans = [...domain.table('focus_plans').entries()]
      .map(([, plan]) => plan as FocusPlan)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    if (plans.length) return plans[0]
    const items = await this.focusCandidates()
    return { planId: 'rules', createdAt: NOW(), model: 'rules', items }
  }

  /** 保存模型排序结果：只写本地，不改任何工单状态。 */
  async saveFocusPlan(input: { model?: string; items: Array<Partial<FocusItem> & { ticketId: string }> }, actor = 'agent'): Promise<FocusPlan> {
    const domain = await this.ready()
    const planId = `focus_${randomUUID().slice(0, 8)}`
    const items: FocusItem[] = []
    for (const entry of input.items.slice(0, 20)) {
      const ticket = domain.table('tickets').get(entry.ticketId) as Ticket | undefined
      if (!ticket) continue
      const step = this.suggestAction(ticket)
      items.push({
        ticketId: ticket.ticketId,
        identifier: ticket.identifier,
        title: ticket.title,
        rank: items.length + 1,
        reason: str(entry.reason) || '模型未给理由',
        nextAction: entry.nextAction ?? step.action,
        estimateMinutes: num(entry.estimateMinutes) || step.minutes,
      })
    }
    if (!items.length) throw new TicketError('ticket/focus-empty', '清单为空：没有匹配的工单 id')
    const plan: FocusPlan = { planId, createdAt: NOW(), model: str(input.model) || 'model', items }
    await domain.table('focus_plans').put(planId, plan)
    await this.audit(actor, 'focus.saved', '', `${plan.model} 排序 ${items.length} 条`)
    return plan
  }

  // ---------- 按编号拉取 ----------

  /**
   * 把「不是我负责」的事项按编号拉进本地。
   *
   * 自动同步只收 head / testHead / 工作成员，别人转过来的单本地没有。
   * 这里按编号在参与的项目里定位，标记 source=manual、myRole=none：只能看和填工时，不提供派单。
   */
  async pullTicket(identifier: string, actor = 'user'): Promise<TicketView> {
    const target = identifier.trim()
    if (!target) throw new TicketError('ticket/identifier-required', '请填写星图事项编号')
    const environments = await this.listEnvironments()
    const environment = environments.find(entry => entry.enabled)
    if (!environment) throw new TicketError('ticket/no-environment', '尚未配置星图环境，请先在设置里添加环境')
    const [adapter, rules, projects] = await Promise.all([
      this.adapter(environment.environmentId),
      this.listRules(),
      (async () => (await this.adapter(environment.environmentId)).myProjects())(),
    ])
    for (const project of projects) {
      const items = await adapter.projectItems(project.id)
      const hit = items.find(item => str(item.identifier) === target)
      if (!hit) continue
      const detail = await adapter.itemDetail(str(hit.id))
      const ticketId = `${environment.environmentId}:${str(hit.id)}`
      await this.upsertTicket(environment.environmentId, project.id, project.name, detail, rules, 'none', 'manual')
      await this.audit(actor, 'ticket.pulled', ticketId, `按编号拉取 ${target}`)
      return this.getTicket(ticketId)
    }
    throw new TicketError('ticket/identifier-not-found', `在参与的项目里没有找到编号 ${target} 的事项`)
  }

  // ---------- 工时 ----------

  /** 读取某天（默认今天）在星图登记的工时，并回填到对应工单。 */
  async readHours(date = localDate()): Promise<HoursDay> {
    const domain = await this.ready()
    const environments = await this.listEnvironments()
    const environment = environments.find(entry => entry.enabled)
    if (!environment) throw new TicketError('ticket/no-environment', '尚未配置星图环境，请先在设置里添加环境')
    const adapter = await this.adapter(environment.environmentId)
    const raw = await adapter.hoursByDate(date)
    const entries: HoursEntry[] = (Array.isArray(raw) ? raw : [])
      .map(record => ({
        jobId: str(record.jobId),
        jobName: str(record.jobName),
        projectId: str(record.projectId),
        projectVersionId: str(record.projectVersionId ?? record.versionId),
        times: Math.round(num(record.times) * 10) / 10,
      }))
      .filter(entry => entry.jobId)
    const day: HoursDay = {
      date,
      fetchedAt: NOW(),
      total: Math.round(entries.reduce((sum, entry) => sum + entry.times, 0) * 10) / 10,
      entries,
    }
    await domain.table('hours_days').put(date, day)
    for (const entry of entries) {
      const ticketId = `${environment.environmentId}:${entry.jobId}`
      const ticket = domain.table('tickets').get(ticketId) as Ticket | undefined
      if (!ticket) continue
      if (ticket.remoteHours === entry.times && ticket.hoursDate === date) continue
      await domain.table('tickets').update(ticketId, t => ({ ...(t as Ticket), remoteHours: entry.times, hoursDate: date }))
    }
    return day
  }

  /**
   * 提交当日工时（预览 + 确认两步）。
   *
   * 星图 `addMy` 是「当日整体覆盖」：必须把当日全部条目一起提交，
   * 只发本工单一条会把同一天其他事项的记录冲掉。所以这里先读、再合并、最后一次性写入。
   */
  async submitHours(
    input: { date?: string; items: Array<{ ticketId: string; hours: number }>; confirm?: boolean },
    actor = 'user',
  ): Promise<{ plan: HoursDay; receipts: string[]; written: boolean }> {
    const date = input.date || localDate()
    const domain = await this.ready()
    const environments = await this.listEnvironments()
    const environment = environments.find(entry => entry.enabled)
    if (!environment) throw new TicketError('ticket/no-environment', '尚未配置星图环境，请先在设置里添加环境')
    const adapter = await this.adapter(environment.environmentId)
    // 以「当前星图的实际值」为准合并，不用页面上的旧快照，避免覆盖别人刚填的工时。
    const existing = (await adapter.hoursByDate(date)) as Array<Record<string, unknown>>
    const merged = existing.map(record => ({ ...record }))
    const receipts: string[] = []
    for (const item of input.items) {
      const ticket = domain.table('tickets').get(item.ticketId) as Ticket | undefined
      if (!ticket) throw new TicketError('ticket/not-found', `工单 ${item.ticketId} 不存在`)
      if (!ticket.itemId) throw new TicketError('ticket/no-remote-item', `本地草稿 ${ticket.identifier} 没有对应的星图事项`)
      const hours = Math.round(Math.max(0, Number(item.hours) || 0) * 10) / 10
      const index = merged.findIndex(record => str(record.jobId) === ticket.itemId)
      if (hours <= 0) {
        if (index >= 0) merged.splice(index, 1)
        continue
      }
      if (index >= 0) {
        merged[index] = { ...merged[index], times: hours }
      } else {
        const detail = await adapter.itemDetail(ticket.itemId)
        merged.push({
          type: 1,
          projectId: ticket.projectId,
          projectVersionId: str(detail.projectVersionId ?? detail.versionId) || '-1',
          jobId: ticket.itemId,
          jobName: ticket.title,
          times: hours,
        })
      }
      receipts.push(`${ticket.identifier} ${hours}h`)
    }
    const plan: HoursDay = {
      date,
      fetchedAt: NOW(),
      total: Math.round(merged.reduce((sum, record) => sum + num(record.times), 0) * 10) / 10,
      entries: merged.map(record => ({
        jobId: str(record.jobId),
        jobName: str(record.jobName),
        projectId: str(record.projectId),
        projectVersionId: str(record.projectVersionId),
        times: Math.round(num(record.times) * 10) / 10,
      })),
    }
    if (!input.confirm) return { plan, receipts, written: false }
    await adapter.reportHours(date, merged)
    const day = await this.readHours(date)
    await this.audit(actor, 'hours.submitted', '', `${date} 提交 ${receipts.join('，') || '无变更'}；已回读`)
    return { plan: day, receipts, written: true }
  }

  // ---------- 派单 ----------

  async listDispatches(ticketId = ''): Promise<Dispatch[]> {
    const domain = await this.ready()
    return [...domain.table('dispatches').entries()].map(([, d]) => d as Dispatch)
      .filter(d => !ticketId || d.ticketId === ticketId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async getDispatch(dispatchId: string): Promise<Dispatch> {
    const domain = await this.ready()
    const dispatch = domain.table('dispatches').get(dispatchId) as Dispatch | undefined
    if (!dispatch) throw new TicketError('ticket/dispatch-not-found', '派单记录不存在')
    return dispatch
  }

  buildPrompt(ticket: Ticket, scene: Scene, note: string, dispatchId: string): string {
    const lines = [
      '你正在执行一条由星图工单中心派发的任务。请完成后调用 xingtu_ticket_report 提交回执。',
      '',
      `派单标识 dispatchId：${dispatchId}`,
      `工单编号：${ticket.identifier}`,
      `标题：${ticket.title}`,
      `星图项目：${ticket.projectName}${ticket.moduleName ? ' / ' + ticket.moduleName : ''}`,
      `执行场景：${scene.name}`,
      '',
      '任务详情：',
      ticket.detail || '（星图未填写详情）',
      '',
    ]
    if (note.trim()) {
      lines.push('人工补充说明（由用户在派单时补充，任务描述不清或任务特殊时以此为准）：', note.trim(), '')
    }
    lines.push(
      '执行约束：',
      '1. 只在本场景的工作区内工作，不要访问与任务无关的目录。',
      '2. 过程中按阶段调用 xingtu_ticket_report(kind=heartbeat) 汇报进度；需要用户授权时调用 kind=blocked 并说明需要的人工操作。',
      '3. 完成后调用 xingtu_ticket_report(kind=final)，提供结果摘要、改动文件、验证证据、登记工时和遗留问题。',
      '4. 不要自行修改星图上的事项；星图回写由用户在工单页面确认后执行。',
    )
    return lines.join('\n')
  }

  /**
   * 解析本次新会话应固定的执行子模型。留空=不干预，跟随 DSH 默认；
   * 显式配置时先对照宿主实时目录验证，避免创建出无法调用模型的空会话。
   */
  private async prepareRuntimeModelTarget(): Promise<{ provider: string; model: string } | undefined> {
    const { execProvider: provider, execModel: model } = runtimeSettingsOf(this.effectiveConfig)
    if (!provider && !model) return undefined
    if (!provider || !model) throw new TicketError('ticket/runtime-model-invalid', '执行模型配置不完整：Provider 与模型需要同时配置，或在配置中心恢复宿主默认')
    const agents = this.ctx.get('agents') as unknown as { get?: (sessionId: string) => unknown } | undefined
    if (!agents || typeof agents.get !== 'function') throw new TicketError('ticket/runtime-model-unavailable', '当前宿主未提供 Agent 实例注册表，无法为新会话固定执行模型')
    await this.validateRuntimeModel(provider, model)
    return { provider, model }
  }

  /**
   * 只给刚创建的这一个 Agent 写入会话级选择（agent.model.select 会追加 model/selection 事件）。
   * 不走 sessionController.selectModel：后者还会顺带保存 DSH 的全局默认模型，改变用户其他对话的默认路由。
   */
  private applyRuntimeModelToSession(sessionId: string, target: { provider: string; model: string; reasoningEffort?: string } | undefined): void {
    if (!target) return
    const agents = this.ctx.get('agents') as unknown as {
      get?: (id: string) => { model?: { select?: (selection: { provider: string; model: string; reasoningEffort?: string }) => void; current?: () => { reasoningEffort?: unknown } | undefined }; session?: { id?: string } } | undefined
    } | undefined
    let agent: { model?: { select?: (selection: { provider: string; model: string; reasoningEffort?: string }) => void; current?: () => { reasoningEffort?: unknown } | undefined } } | undefined
    try { agent = agents?.get?.(sessionId) } catch (error) {
      throw new TicketError('ticket/runtime-model-bind-failed', `执行会话已创建，但读取 Agent 以固定模型失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!agent || typeof agent.model?.select !== 'function') {
      throw new TicketError('ticket/runtime-model-bind-failed', `执行会话 ${sessionId} 已创建，但当前宿主不支持会话级模型选择；请刷新后重试或检查 DSH 版本`)
    }
    try {
      // 不主动清除已有推理强度：select 的缺省 reasoningEffort 会让宿主使用 adapter 默认。
      const existingEffort = str(agent.model.current?.()?.reasoningEffort)
      agent.model.select({
        provider: target.provider,
        model: target.model,
        ...(target.reasoningEffort || existingEffort ? { reasoningEffort: target.reasoningEffort || existingEffort } : {}),
      })
    } catch (error) {
      throw new TicketError('ticket/runtime-model-bind-failed', `执行会话已创建，但固定模型 ${target.provider}/${target.model} 失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async dispatch(request: DispatchRequest, actor = 'user'): Promise<Dispatch> {
    const domain = await this.ready()
    const ticket = await this.getTicket(request.ticketId)
    // 已完成的工单不能再派单：必须先「重新打开」，避免状态被悄悄拉回执行中。
    assertTransition(ticket, 'dispatch')
    const scene = domain.table('scenes').get(request.sceneId) as Scene | undefined
    if (!scene) throw new TicketError('ticket/scene-not-found', '执行场景不存在，请先配置场景映射')
    const sessionController = this.ctx.get('sessionController') as unknown as SessionControllerLike | undefined
    if (!sessionController) throw new TicketError('ticket/session-controller-unavailable', '当前 profile 没有会话控制器，无法创建执行会话')
    // 模型可用性在创建会话之前验证；不通过时连空会话都不会产生。
    const modelTarget = await this.prepareRuntimeModelTarget()
    const attempts = await this.listDispatches(ticket.ticketId)
    const attemptNo = attempts.length + 1
    const dispatchId = `dsp_${randomUUID().slice(0, 10)}`
    const prompt = this.buildPrompt(ticket, scene, request.note ?? '', dispatchId)
    const created = await sessionController.create({
      workspaceId: request.workspaceId || scene.workspaceId || undefined,
      cwd: scene.workspaceId ? undefined : scene.cwd || undefined,
      agentPreset: request.agentPreset || scene.defaultPreset || this.effectiveConfig.defaultAgentPreset || undefined,
    })
    // 必须在第一条 prompt 之前固定模型，首个 turn 就使用配置值。
    this.applyRuntimeModelToSession(created.sessionId, modelTarget)
    const requestId = `xt-${dispatchId}`
    await sessionController.prompt({ requestId, sessionId: created.sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] }, new AbortController().signal)
    const now = NOW()
    const record: Dispatch = {
      dispatchId,
      ticketId: ticket.ticketId,
      attemptNo,
      idempotencyKey: `${ticket.ticketId}#${attemptNo}`,
      sceneId: scene.sceneId,
      sceneName: scene.name,
      workspaceId: request.workspaceId || scene.workspaceId,
      cwd: scene.cwd,
      sessionId: created.sessionId,
      agentPreset: created.agentPreset ?? request.agentPreset ?? scene.defaultPreset ?? '',
      execProvider: modelTarget?.provider ?? '',
      execModel: modelTarget?.model ?? '',
      status: 'accepted',
      note: request.note ?? '',
      prompt,
      requestId,
      createdAt: now,
      acceptedAt: now,
      startedAt: '',
      heartbeatAt: '',
      endedAt: '',
      lastEventSeq: 0,
      failure: '',
      watchdogLevel: 'ok',
      watchdogMessage: '',
    }
    await domain.table('dispatches').put(dispatchId, record)
    const to = assertTransition(ticket, 'dispatch')
    await domain.table('tickets').update(ticket.ticketId, t => ({ ...(t as Ticket), executionStatus: to, localRevision: (t as Ticket).localRevision + 1, updatedAt: now }))
    await this.audit(actor, 'dispatch.created', ticket.ticketId, `第 ${attemptNo} 次派单到 ${scene.name}，会话 ${created.sessionId}`, requestId)
    return record
  }

  /**
   * 任务审批/打回的统一热续接：优先复用原会话（缓存前缀最可能仍有效）。
   * 仅当原派单确实不可追加时才回退到冷恢复；回退与否写入决定审计。
   */
  private async appendTaskSession(dispatchId: string, text: string): Promise<'hot_append' | 'cold_recovered'> {
    const dispatch = await this.getDispatch(dispatchId)
    if (dispatch.status !== 'cancelled' && dispatch.status !== 'failed') {
      await this.appendToSession(dispatchId, text)
      return 'hot_append'
    }
    throw new TicketError('ticket/session-retired', '原执行会话已结束，无法热续接；请重新派单走冷恢复')
  }

  async appendToSession(dispatchId: string, text: string): Promise<void> {
    const dispatch = await this.getDispatch(dispatchId)
    if (dispatch.status === 'cancelled' || dispatch.status === 'failed') {
      throw new TicketError('ticket/dispatch-inactive', '该派单已结束，不能再向旧执行会话追加指令，请重新派单')
    }
    const sessionController = this.ctx.get('sessionController') as unknown as SessionControllerLike | undefined
    if (!sessionController || !dispatch.sessionId) throw new TicketError('ticket/session-unavailable', '执行会话不可用')
    await sessionController.prompt({ requestId: `xt-${dispatchId}-${Date.now()}`, sessionId: dispatch.sessionId, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
  }

  /** 执行会话回报：校验会话绑定与序号，重复回执幂等忽略。 */
  async report(dispatchId: string, sessionId: string, seq: number, payload: ReportPayload): Promise<{ accepted: boolean; reason: string }> {
    const domain = await this.ready()
    const dispatch = domain.table('dispatches').get(dispatchId) as Dispatch | undefined
    if (!dispatch) throw new TicketError('ticket/dispatch-not-found', '派单记录不存在')
    if (dispatch.sessionId !== sessionId) throw new TicketError('ticket/session-mismatch', '该会话无权回报此派单')
    if (!Number.isInteger(seq) || seq <= dispatch.lastEventSeq) return { accepted: false, reason: '序号不大于已记录序号，按幂等忽略' }
    if (dispatch.status === 'failed' || dispatch.status === 'cancelled') return { accepted: false, reason: '派单已结束' }
    // 工单已完成时，迟到的回执只做留痕，不再改状态。
    const hostTicket = domain.table('tickets').get(dispatch.ticketId) as Ticket | undefined
    if (hostTicket && hostTicket.executionStatus === '已完成') return { accepted: false, reason: '工单已完成，回执不再变更状态' }
    // 已经提交最终回执的派单只允许追加历史，不允许把状态从「待验收」退回去。
    if (dispatch.status === 'awaiting_review') return { accepted: false, reason: '该派单已提交最终回执，等待验收' }
    const now = NOW()
    const canonicalResult = payload.result === undefined ? undefined : canonical(payload.result)
    const next: Dispatch = { ...dispatch, lastEventSeq: seq, heartbeatAt: now }
    // 状态一律由状态机决定，不在分支里手写。
    const reportAction: StatusAction = payload.kind === 'final' ? 'awaitReview' : 'report'
    let status: Ticket['executionStatus'] = hostTicket
      ? assertTransition(hostTicket, reportAction)
      : '执行中'
    if (payload.kind === 'heartbeat') {
      next.status = 'running'
      next.startedAt = next.startedAt || now
    } else if (payload.kind === 'blocked') {
      next.status = 'blocked'
      next.failure = payload.message ?? ''
      // 阻塞统一走状态机；等待授权是异常的一种细分展示。
      status = payload.permissionWait ? '待授权' : (hostTicket ? assertTransition(hostTicket, 'blocked') : '异常')
    } else if (payload.kind === 'partial') {
      next.status = 'running'
      next.result = canonicalResult
      next.startedAt = next.startedAt || now
    } else {
      next.status = 'awaiting_review'
      next.endedAt = now
      next.result = canonicalResult
      status = '待验收'
    }
    next.watchdogLevel = 'ok'
    next.watchdogMessage = ''
    await domain.table('dispatches').put(dispatchId, next)
    const hours = Number(payload.hours ?? 0)
    const summary = payload.result && typeof payload.result === 'object'
      ? str((payload.result as Record<string, unknown>).summary)
      : payload.message ?? ''
    await domain.table('tickets').update(dispatch.ticketId, raw => {
      const t = raw
      const isFinal = payload.kind === 'final'
      return {
        ...t,
        executionStatus: status,
        localHours: Math.round((t.localHours + (Number.isFinite(hours) && hours > 0 && isFinal ? hours : 0)) * 10) / 10,
        result: isFinal || payload.kind === 'partial' ? canonicalResult : t.result,
        responseDraft: isFinal && summary && !t.responseDraft ? summary : t.responseDraft,
        localRevision: t.localRevision + 1,
        updatedAt: now,
      }
    })
    await this.audit('agent', `report.${payload.kind}`, dispatch.ticketId, `${payload.stage ?? ''} ${payload.message ?? ''}`.trim(), dispatchId)
    return { accepted: true, reason: '' }
  }

  async review(ticketId: string, action: 'accept' | 'reject' | 'fail', actor = 'user'): Promise<Ticket> {
    const domain = await this.ready()
    const ticket = await this.getTicket(ticketId)
    const dispatches = await this.listDispatches(ticketId)
    const active = dispatches.at(-1)
    const now = NOW()
    if (active && (active.status === 'cancelled' || active.status === 'failed')) {
      throw new TicketError('ticket/dispatch-inactive', '最新派单已作废或失败，不能验收/打回，请以纠正后的最新派单为准')
    }
    if (action === 'accept') {
      const to = assertTransition(ticket, 'accept')
      if (active) await domain.table('dispatches').update(active.dispatchId, d => ({ ...(d as Dispatch), endedAt: (d as Dispatch).endedAt || now }))
      const next = await domain.table('tickets').update(ticketId, t => ({ ...(t as Ticket), executionStatus: to, localRevision: (t as Ticket).localRevision + 1, updatedAt: now }))
      await this.audit(actor, 'review.accepted', ticketId, '人工验收通过，本地工单完成；星图收尾需单独确认')
      return next as Ticket
    }
    if (action === 'reject') {
      const to = assertTransition(ticket, 'reject')
      if (!active?.sessionId) throw new TicketError('ticket/no-session', '没有可退回的执行会话')
      await this.appendToSession(active.dispatchId, '用户验收退回：当前结果未通过验收，请继续处理并在完成后重新调用 xingtu_ticket_report(kind=final) 提交回执。')
      await domain.table('dispatches').update(active.dispatchId, d => ({ ...(d as Dispatch), status: 'running', endedAt: '', lastEventSeq: (d as Dispatch).lastEventSeq }))
      const next = await domain.table('tickets').update(ticketId, t => ({ ...(t as Ticket), executionStatus: to, localRevision: (t as Ticket).localRevision + 1, updatedAt: now }))
      await this.audit(actor, 'review.rejected', ticketId, '验收退回，已向执行会话追加继续处理的指令')
      return next as Ticket
    }
    const failTo = assertTransition(ticket, 'fail')
    if (active) await domain.table('dispatches').update(active.dispatchId, d => ({ ...(d as Dispatch), status: 'failed', endedAt: now, failure: '用户标记失败' }))
    const next = await domain.table('tickets').update(ticket.ticketId, t => ({ ...(t as Ticket), executionStatus: failTo, localRevision: (t as Ticket).localRevision + 1, updatedAt: now }))
    await this.audit(actor, 'review.failed', ticketId, '用户标记执行失败，可重新派单')
    return next as Ticket
  }

  /**
   * 人工直接流转工单（不派单）。
   *
   * 会议、沟通、简单确认这类事项没必要开执行会话：用户自己处理完，
   * 直接在页面上把状态推到「已完成」并留一句说明即可。
   * 与 review(accept) 的区别：这里不要求存在派单记录。
   */
  async completeManually(
    ticketId: string,
    input: { executionStatus?: Ticket['executionStatus']; note?: string; reply?: string },
    actor = 'user',
  ): Promise<Ticket> {
    const domain = await this.ready()
    const ticket = await this.getTicket(ticketId)
    const now = NOW()
    const wanted = input.executionStatus ?? '已完成'
    if (wanted !== '已完成' && wanted !== '执行中') {
      throw new TicketError('ticket/status-not-allowed', `人工流转只支持「执行中」与「已完成」，其他状态请走派单流程`)
    }
    // 状态规范由状态机统一裁决（含拒绝已完成后退回处理中）。
    const action: StatusAction = wanted === '已完成' ? 'manualDone' : 'manualStart'
    const next = assertTransition(ticket, action)
    // 有派单在跑时不允许人工跳过验收：那样会让执行会话与本地状态脱节。
    const dispatches = await this.listDispatches(ticketId)
    const active = dispatches.at(-1)
    if (active && (active.status === 'running' || active.status === 'blocked' || active.status === 'awaiting_review')) {
      throw new TicketError('ticket/dispatch-active', '该工单有进行中的派单，请先取消派单或通过验收处理')
    }
    const note = input.note?.trim() ?? ''
    const reply = input.reply?.trim() ?? ''
    const updated = await domain.table('tickets').update(ticketId, t => {
      const current = t as Ticket
      return {
        ...current,
        executionStatus: next,
        // 人工填写的内容进答复草稿，回写星图时仍由用户显式确认。
        responseDraft: reply || current.responseDraft,
        // responses 是纯文本数组；把时间与来源写进文本，保持数据结构不变。
        responses: note ? [...(current.responses ?? []), `${now} ${actor}：${note}`] : current.responses,
        localRevision: current.localRevision + 1,
        updatedAt: now,
      }
    }) as Ticket
    await this.audit(actor, 'ticket.manual', ticketId, note ? `人工流转为「${next}」：${note}` : `人工流转为「${next}」`)
    return updated
  }

  /**
   * 人工完成之后要写回星图的内容。
   *
   * 人工处理后本地已经是「已完成」，但星图那边还停在 tested 之类的中间态，
   * 不同步过去等于白做。这里按星图**当前允许**的后续状态挑目标：
   * 优先「完成/通过」这类终态；没有终态就取第一个可选状态。
   * 返回的仍是 PublishPlan，必须再走 publish(confirm=true) 才真正写入。
   */
  async manualPublishPlan(ticketId: string, note = ''): Promise<PublishPlan & { target?: { code: string; name: string } }> {
    const ticket = await this.getTicket(ticketId)
    if (!ticket.itemId) throw new TicketError('ticket/local-draft', '本地草稿没有对应的星图事项，无法回写')
    const adapter = await this.adapter(ticket.environmentId)
    const allowed = await adapter.subsequentStatuses(ticket.itemId)
    const warnings: string[] = []
    // 终态优先：完成 / 通过 / 关闭 都算走完流程。
    const terminal = allowed.find(s => /^(complete|pass|passed|closed|finish|finished)$/i.test(s.code))
      || allowed.find(s => /完成|通过|关闭/.test(s.name))
    const target = terminal ?? allowed[0]
    const steps: PublishPlan['steps'] = []
    const ops: string[] = []
    if (target) {
      steps.push({ operation: 'processStatus', endpoint: '/work/item/handleProcessStatus', payload: { id: ticket.itemId, processStatus: target.code } })
      ops.push(`状态→${target.name || target.code}`)
    } else {
      warnings.push('星图当前没有允许流转的后续状态，可能已完结或流程被锁定')
    }
    // 完成率一并推到 100%，否则星图上仍是 0%。
    steps.push({ operation: 'completeRate', endpoint: '/work/item/editCompleteRate', payload: { id: ticket.itemId, completeRate: 100 } })
    ops.push('完成率→100%')
    if (note.trim()) {
      const detail = await adapter.itemDetail(ticket.itemId)
      const content = `${str(detail.content)}\n\n【DSH 工单答复 ${localDate()}】\n${note.trim()}`
      steps.push({ operation: 'reply', endpoint: '/work/item/editContent', payload: { id: ticket.itemId, title: str(detail.title), content } })
      ops.push('答复')
    }
    return { operations: ops, steps, warnings, target: target ? { code: target.code, name: target.name } : undefined }
  }

  /**
   * 重新打开已完成的工单。
   *
   * 已完成是终态：派单、标记处理中都会被拒。确实需要重做时走这里，
   * 且必须写明原因（留审计），避免又是「悄悄退回处理中」。
   */
  async reopen(ticketId: string, reason: string, actor = 'user'): Promise<Ticket> {
    const domain = await this.ready()
    const ticket = await this.getTicket(ticketId)
    if (!reason?.trim()) throw new TicketError('ticket/reopen-reason-required', '重新打开必须填写原因')
    const to = assertTransition(ticket, 'reopen')
    const now = NOW()
    const updated = await domain.table('tickets').update(ticketId, t => ({
      ...(t as Ticket),
      executionStatus: to,
      localRevision: (t as Ticket).localRevision + 1,
      updatedAt: now,
    })) as Ticket
    await this.audit(actor, 'ticket.reopened', ticketId, `重新打开：${reason.trim()}`)
    return updated
  }

  async cancelDispatch(dispatchId: string, actor = 'user'): Promise<void> {
    const domain = await this.ready()
    const dispatch = await this.getDispatch(dispatchId)
    const ticket = await this.getTicket(dispatch.ticketId)
    const now = NOW()
    await domain.table('dispatches').update(dispatchId, d => ({ ...(d as Dispatch), status: 'cancelled', endedAt: now, failure: '用户取消' }))
    const cancelTo = assertTransition(ticket, 'cancelDispatch')
    await domain.table('tickets').update(dispatch.ticketId, t => ({ ...(t as Ticket), executionStatus: cancelTo, localRevision: (t as Ticket).localRevision + 1, updatedAt: now }))
    await this.audit(actor, 'dispatch.cancelled', dispatch.ticketId, '', dispatchId)
  }

  /**
   * 纠正派错的单：先真正结束旧派单（取消会话轮次 → 归档旧会话 → 本地派单标 cancelled），
   * 再停止旧任务并允许按修正后的场景重新派发。可同时修正工单的场景归属和任务的 sceneId。
   * targetSceneId 省略时保持工单现有场景；redispatch=false 时仅停止旧派单，任务落回「排队中」，由用户之后手动派发。
   * 旧派单、旧会话一律只作废不删除；历史审计保留，避免把第一轮的错误记录抹掉。
   */
  async correctTaskDispatch(taskId: string, input: { sceneId?: string; expectedDispatchId?: string; expectedSessionId?: string; redispatch?: boolean; reason?: string; mode?: 'correct' | 'switch'; targetSessionId?: string }, actor = 'user'): Promise<TaskCorrectionResult> {
    // 页面人工「切换会话」复用已经存在的 Remote 入口，只增加显式的 mode 分支；
    // 旧客户端、旧 Agent 工具不传 mode，仍保持原有纠正语义。保持当前场景不变，
    // 来源会话只解除插件绑定，插件创建的旧会话才取消并归档；必须在页面由人确认后才调用。
    const run = () => this.withTaskMutation(taskId, () => this.correctTaskDispatchNow(taskId, {
      ...(input || {}),
      switchMode: input?.mode === 'switch',
      redispatch: input?.mode === 'switch' ? true : input?.redispatch,
      reason: input?.mode === 'switch' ? (input?.reason || '用户手动切换会话') : input?.reason,
    }, actor))
    const adoptTarget = input?.mode === 'switch' && typeof input?.targetSessionId === 'string'
      ? input.targetSessionId.trim() : ''
    return adoptTarget ? this.withSessionTargetMutation(adoptTarget, run) : run()
  }

  private async withTaskMutation<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.taskMutations.get(taskId) ?? Promise.resolve()
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const tail = previous.catch(() => undefined).then(() => gate)
    this.taskMutations.set(taskId, tail)
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
      if (this.taskMutations.get(taskId) === tail) this.taskMutations.delete(taskId)
    }
  }

  private async withSessionTargetMutation<T>(targetSessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionTargetMutations.get(targetSessionId) ?? Promise.resolve()
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const tail = previous.catch(() => undefined).then(() => gate)
    this.sessionTargetMutations.set(targetSessionId, tail)
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
      if (this.sessionTargetMutations.get(targetSessionId) === tail) this.sessionTargetMutations.delete(targetSessionId)
    }
  }

  /**
   * 读出可供人工切换选择/绑定的会话摘要（只读，不恢复 Agent、不改模型、不发消息）。
   * 只返回当前账号可见、非子代理、未归档且未被活动派单/未结束任务占用的会话。
   */
  async listSessionCandidates(limit = 300): Promise<{ items: Array<{ sessionId: string; title: string; cwd: string; running: boolean; blank: boolean; updatedAt: number }>; total: number; truncated: boolean }> {
    const sessionController = this.ctx.get('sessionController') as unknown as SessionControllerLike | undefined
    if (!sessionController || typeof sessionController.list !== 'function') {
      throw new TicketError('ticket/session-list-unavailable', '当前宿主不支持读取现有会话列表；仍可在切换时粘贴完整会话 ID（需新版宿主）')
    }
    const registry = this.ctx.get('workspaceRegistry') as unknown as { archivedSessionIds?: readonly string[] } | undefined
    if (!Array.isArray(registry?.archivedSessionIds)) {
      throw new TicketError('ticket/session-list-unavailable', '当前宿主无法确认会话归档状态，暂不能列出或绑定现有会话')
    }
    const archived = new Set(registry.archivedSessionIds.map(String))
    const domain = await this.ready()
    const activeStatuses = new Set(['pending', 'accepted', 'running', 'blocked', 'awaiting_review', 'awaitingReview'])
    const activeDispatchSessions = new Set([...domain.table('dispatches').entries()]
      .map(([, raw]) => raw as Dispatch).filter(d => activeStatuses.has(d.status) && d.sessionId).map(d => d.sessionId))
    const heldTaskSessions = new Set([...domain.table('tasks').entries()]
      .map(([, raw]) => raw as Task).filter(t => !!t.sessionId && !t.archivedAt && t.status !== 'DONE').map(t => t.sessionId))
    let listed: { items?: readonly Record<string, unknown>[] }
    try {
      listed = await sessionController.list({}, AbortSignal.timeout(15_000))
    } catch (error) {
      throw new TicketError('ticket/session-list-failed', `读取现有会话列表失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!listed || !Array.isArray(listed.items)) {
      throw new TicketError('ticket/session-list-failed', '宿主返回的现有会话列表格式无法识别')
    }
    const max = Math.max(1, Math.min(500, Math.trunc(Number(limit)) || 300))
    const all = listed.items.flatMap(item => {
      const sessionId = str(item?.sessionId).trim()
      if (!/^session-[A-Za-z0-9-]+$/.test(sessionId) || item.origin === 'subagent' || item.parentSessionId) return []
      if (archived.has(sessionId) || activeDispatchSessions.has(sessionId) || heldTaskSessions.has(sessionId)) return []
      const projections = item.projections && typeof item.projections === 'object' ? item.projections as { title?: unknown; values?: { title?: unknown } } : {}
      const title = str(projections.title ?? projections.values?.title).trim() || '未命名会话'
      const updatedValue = Number(item.updatedAt)
      return [{
        sessionId,
        title: title.slice(0, 180),
        cwd: str(item.cwd),
        running: item.running === true,
        blank: item.blank === true,
        updatedAt: Number.isFinite(updatedValue) ? updatedValue : 0,
      }]
    }).sort((a, b) => b.updatedAt - a.updatedAt)
    const items = all.slice(0, max)
    return { items, total: all.length, truncated: all.length > items.length }
  }

  /** 绑定现有会话前的完整校验：不存在/归档/子代理/已被其他任务占用都在旧会话清理前拒绝。 */
  private async assertAdoptableSession(task: Task, targetSessionId: string): Promise<void> {
    const domain = await this.ready()
    const registry = this.ctx.get('workspaceRegistry') as unknown as { archivedSessionIds?: readonly string[] } | undefined
    const sessionController = this.ctx.get('sessionController') as unknown as SessionControllerLike | undefined
    if (!sessionController || typeof sessionController.list !== 'function' || !Array.isArray(registry?.archivedSessionIds)) {
      throw new TicketError('ticket/session-check-unavailable', '当前宿主尚不支持安全校验现有会话，无法绑定；请重启 DSH 加载新版插件，任务尚未切换')
    }
    if (registry.archivedSessionIds.includes(targetSessionId)) {
      throw new TicketError('ticket/session-archived', `现有会话 ${targetSessionId} 已归档，不能绑定；请选择未归档会话，任务尚未切换`)
    }
    const activeStatuses = new Set(['pending', 'accepted', 'running', 'blocked', 'awaiting_review'])
    const activeHolder = [...domain.table('dispatches').entries()].map(([, raw]) => raw as Dispatch)
      .find(d => d.sessionId === targetSessionId && activeStatuses.has(d.status))
    if (activeHolder) {
      throw new TicketError('ticket/session-active-elsewhere', `现有会话 ${targetSessionId} 仍关联未结束派单 ${activeHolder.dispatchId}，不能重复绑定；请先处理该派单，任务尚未切换`)
    }
    const otherHolder = [...domain.table('tasks').entries()].map(([, raw]) => raw as Task)
      .find(t => t.taskId !== task.taskId && t.sessionId === targetSessionId && !t.archivedAt && t.status !== 'DONE')
    if (otherHolder) {
      throw new TicketError('ticket/session-active-elsewhere', `现有会话 ${targetSessionId} 仍绑定任务 ${otherHolder.taskId}，不能重复绑定；请先暂停或切换该任务，任务尚未切换`)
    }
    let listed: { items?: readonly Record<string, unknown>[] }
    try {
      listed = await sessionController.list({}, AbortSignal.timeout(15_000))
    } catch (error) {
      throw new TicketError('ticket/session-check-failed', `校验现有会话 ${targetSessionId} 失败，任务尚未切换：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!listed || !Array.isArray(listed.items)) throw new TicketError('ticket/session-check-failed', '宿主返回的会话列表无法识别，任务尚未切换')
    const found = listed.items.find(item => str(item?.sessionId) === targetSessionId)
    if (!found) throw new TicketError('ticket/session-not-found', `现有会话 ${targetSessionId} 不存在或当前不可见，不能绑定；任务尚未切换`)
    if (found.origin === 'subagent' || found.parentSessionId) {
      throw new TicketError('ticket/session-subagent', `会话 ${targetSessionId} 是子代理会话，不能作为任务的执行会话；请选择普通会话，任务尚未切换`)
    }
  }

  private async correctTaskDispatchNow(taskId: string, input: { sceneId?: string; expectedDispatchId?: string; expectedSessionId?: string; redispatch?: boolean; reason?: string; switchMode?: boolean; targetSessionId?: string }, actor = 'user'): Promise<TaskCorrectionResult> {
    const domain = await this.ready()
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    const switchMode = input.switchMode === true
    const actionLabelText = switchMode ? '切换会话' : '纠正派单'
    if (switchMode && (task.archivedAt || task.status === 'DONE')) {
      throw new TicketError('ticket/task-archived', '任务已归档，不能切换会话；请为新的处理尝试创建任务')
    }
    if (switchMode && (task.track === 'MANUAL_ONLY' || task.status === 'MANUAL_ONLY')) {
      throw new TicketError('ticket/task-not-dispatchable', '这条任务为人工跟进轨道，不创建新的执行会话')
    }
    if (switchMode && !task.sessionId) {
      throw new TicketError('ticket/no-session', '任务当前没有绑定可切换的会话，请使用派发入口')
    }
    if (task.archivedAt || task.status === 'DONE') throw new TicketError('ticket/task-archived', '任务已归档，不能纠正或重派；请为新的处理尝试创建任务')
    if (input.expectedDispatchId !== undefined && input.expectedDispatchId !== (task.dispatchId || '')) {
      throw new TicketError('ticket/dispatch-changed', '任务的当前派单已经变化，请刷新后在最新状态下重新确认')
    }
    if (switchMode && input.expectedSessionId !== undefined && String(input.expectedSessionId ?? '') !== (task.sessionId || '')) {
      throw new TicketError('ticket/session-changed', '任务的当前会话已经变化，请刷新后在最新状态下重新确认')
    }
    // 切换可选的「绑定现有会话」：先完整验证目标，之后才允许取消/归档旧会话。
    // 不调用 sessionController.create/prompt/selectModel：只将这枚已有会话挂到任务上。
    const hasAdoptTarget = switchMode && input.targetSessionId !== undefined && input.targetSessionId !== null
    const adoptSessionId = hasAdoptTarget ? String(input.targetSessionId).trim() : ''
    if (hasAdoptTarget && typeof input.targetSessionId !== 'string') {
      throw new TicketError('ticket/session-id-invalid', 'targetSessionId 必须是完整的 session-… 会话 ID 字符串')
    }
    if (!switchMode && input.targetSessionId !== undefined && input.targetSessionId !== null) {
      throw new TicketError('ticket/session-target-mode-required', '绑定现有会话仅支持人工切换会话（mode=switch）；不会在普通纠正中忽略该字段')
    }
    if (hasAdoptTarget && !adoptSessionId) {
      throw new TicketError('ticket/session-id-required', '请提供要绑定的现有会话 ID（session-…）')
    }
    if (adoptSessionId) {
      if (adoptSessionId.length > 160 || !/^session-[A-Za-z0-9-]+$/.test(adoptSessionId)) {
        throw new TicketError('ticket/session-id-invalid', '现有会话 ID 格式不正确，应为完整的 session-…')
      }
      if (adoptSessionId === (task.sessionId || '')) {
        throw new TicketError('ticket/session-same', '目标会话就是当前已绑定的会话，无需切换')
      }
    }
    const ticket = await this.getTicket(task.ticketId)
    if (switchMode && this.isTicketFinished(ticket)) {
      throw new TicketError('ticket/status-conflict', '星图事项已完成/关闭，不能切换会话或重新派单')
    }
    const scenes = [...domain.table('scenes').entries()].map(([, raw]) => raw as Scene)
    const targetSceneId = input.sceneId === undefined || input.sceneId === null ? (task.sceneId || ticket.sceneId || '') : String(input.sceneId).trim()
    if (!targetSceneId) throw new TicketError('ticket/scene-not-found', '请选择修正后的有效执行场景/工作空间')
    const targetScene = scenes.find(s => s.sceneId === targetSceneId)
    if (!targetScene) throw new TicketError('ticket/scene-not-found', '目标执行场景不存在，请刷新场景列表后重试')
    if (!targetScene.cwd && !targetScene.workspaceId) throw new TicketError('ticket/scene-not-found', '目标执行场景既没有工作目录也没有工作空间，无法派单')
    const redispatch = input.redispatch !== false
    if (redispatch && this.isTicketFinished(ticket)) {
      throw new TicketError('ticket/status-conflict', '工单已完成，不能重新派单；如确需重做请先重新打开工单')
    }
    if (adoptSessionId) await this.assertAdoptableSession(task, adoptSessionId)
    const cwd = targetScene.cwd ? path.resolve(targetScene.cwd) : ''
    const now = NOW()
    const dispatches = await this.listDispatches(ticket.ticketId)
    const disposeReason = input.reason === undefined || input.reason === null ? '' : String(input.reason).trim()
    // 待验收仍在等待人工决策，纠正时也要一起作废；failed/cancelled 则已结束，不重复写。
    const open = dispatches.filter(d => d.status === 'pending' || d.status === 'accepted' || d.status === 'running' || d.status === 'blocked' || d.status === 'awaiting_review')
    const sessionController = this.ctx.get('sessionController') as unknown as SessionControllerLike | undefined
    const registry = this.ctx.get('workspaceRegistry') as unknown as {
      archiveSession?: (sessionId: string, options?: { stopActivity?: boolean }) => Promise<void>
      archivedSessionIds?: readonly string[]
    } | undefined
    const previousSessionIds = [...new Set([task.sessionId, ...open.map(d => d.sessionId)].filter(Boolean))]
    const attachedSessionIds = new Set<string>(open.filter(d => isAttachedDispatch(d) && d.sessionId).map(d => d.sessionId))
    if (task.sessionOrigin === 'attached' && task.sessionId) attachedSessionIds.add(task.sessionId)
    const sessionsToDispose = previousSessionIds.filter(sessionId => !attachedSessionIds.has(sessionId))
    const archivedSessionIds: string[] = []
    const warnings: string[] = []
    if (attachedSessionIds.size) warnings.push(`来源会话 ${[...attachedSessionIds].join('、')} 为自动绑定，已保留不取消、不归档`)
    if (sessionsToDispose.length && !registry?.archiveSession) {
      throw new TicketError('ticket/session-archive-unavailable', '当前宿主不支持归档旧执行会话，无法安全纠正派单')
    }
    for (const sessionId of sessionsToDispose) {
      try {
        if (sessionController?.cancel) await sessionController.cancel({ sessionId })
      } catch (error) {
        // 已退出/已闲置的会话 cancel 会返回 session/not-found；继续归档，若归档也失败会在下面明确报错。
        warnings.push(`取消旧会话 ${sessionId} 轮次：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    for (const sessionId of sessionsToDispose) {
      try {
        // DSH 的 archiveSession 对已归档会话是 no-op；前面已单独 cancel 活跃轮次，避免遗漏停止。
        // 对已归档会话重复调用仍能读回 archive 门禁，随后再独立校验确实已归档。
        if (registry!.archivedSessionIds?.includes(sessionId)) {
          warnings.push(`旧会话 ${sessionId} 在纠正前已归档；已另行取消轮次，不重复归档`)
        }
        await registry!.archiveSession!(sessionId, { stopActivity: true })
        if (registry!.archivedSessionIds && !registry!.archivedSessionIds.includes(sessionId)) {
          throw new Error('归档调用返回后仍不在 archivedSessionIds 中')
        }
        archivedSessionIds.push(sessionId)
      } catch (error) {
        // 人工切换时若旧会话已不存在（已删除或未落盘），没有可清理的对象，跳过归档继续换新；
        // 只接受明确的「会话不存在」错误，存储/权限等真实失败仍必须中止且不改任务绑定。
        const missingSession = error instanceof Error && (
          error.name === 'WorkspaceUnknownSessionError'
          || /live sessions and session persistence hold no such session/i.test(error.message)
        )
        if (switchMode && missingSession) {
          warnings.push(`旧会话 ${sessionId} 已不存在，跳过归档`)
          continue
        }
        const partial = archivedSessionIds.length ? `此前已归档 ${archivedSessionIds.join('、')}；` : ''
        throw new TicketError('ticket/session-archive-failed', `旧执行会话 ${sessionId} 归档失败，${partial}任务尚未切换，可重试纠正：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const cancelledDispatchIds: string[] = []
    for (const d of open) {
      await domain.table('dispatches').update(d.dispatchId, raw => ({
        ...(raw as Dispatch),
        status: 'cancelled',
        endedAt: now,
        failure: disposeReason ? `派单纠正：${disposeReason}` : '用户纠正派单',
        watchdogLevel: 'ok',
        watchdogMessage: '',
      }))
      cancelledDispatchIds.push(d.dispatchId)
    }
    if (ticket.sceneId !== targetSceneId) {
      await this.audit(actor, 'ticket.scene-corrected', ticket.ticketId, `纠正场景归属 → ${targetScene.name}（${targetSceneId}）`)
    }
    // 即便旧派单处于 awaiting_review，也把工单拉回「待派单」可重派状态；纠正优先于等待验收。
    let ticketStatus = ticket.executionStatus
    if (ticket.executionStatus !== '待派单' && ticket.executionStatus !== '已完成') {
      try {
        ticketStatus = assertTransition({ ...ticket, sceneId: targetSceneId }, 'correctDispatch')
      } catch {
        ticketStatus = ticket.executionStatus
      }
    }
    const statusChanged = ticketStatus !== ticket.executionStatus
    if (statusChanged || ticket.sceneId !== targetSceneId) {
      // 场景和状态在同一次工单写入里落盘：只增加一次 localRevision，确保 sync 不会把中间状态写回。
      await domain.table('tickets').update(ticket.ticketId, raw => ({
        ...(raw as Ticket),
        sceneId: targetSceneId,
        executionStatus: ticketStatus,
        localRevision: (raw as Ticket).localRevision + 1,
        updatedAt: now,
      }))
    }
    // 作废悬挂的复杂方案，让重新派单从干净状态开始；旧版本不可变内容、决定与结果都留在各自表中。
    const plans = [...domain.table('plans').entries()]
      .map(([, raw]) => raw as Plan)
      .filter(p => p.taskId === task.taskId && (p.status === 'pending' || p.status === 'approved'))
    for (const p of plans) {
      await domain.table('plans').update(p.planId, raw => ({ ...(raw as Plan), status: 'superseded', supersededReason: `${actionLabelText}：${disposeReason || '重派'}`, updatedAt: now }))
    }
    // 纠正前若只有旧 task 投影、尚无 plans/结果记录，先快照保存，再清理当前投影，避免丢证据。
    let existingPlans: Plan[] = []
    try { existingPlans = await this.listPlans(task.taskId) } catch { existingPlans = [] }
    if (!plans.length && task.planMarkdown?.trim() && !existingPlans.length) {
      const legacy = legacyPlanFromTask(task, now)
      if (legacy) {
        await domain.table('plans').put(legacy.planId, { ...this.normalizePlanRows([legacy])[0], status: 'superseded', updatedAt: now })
      }
    }
    if (task.resultSummary?.trim()) {
      const existingResults = await this.listResults(task.taskId)
      const legacyResult = legacyResultFromTask(task, now)
      if (legacyResult && !existingResults.some(r => r.resultId === legacyResult.resultId || r.resultMarkdown === legacyResult.resultMarkdown)) {
        await domain.table('task_results').put(legacyResult.resultId, legacyResult)
      }
    }
    const resetTask: Task = {
      ...task,
      status: 'QUEUED',
      sceneId: targetSceneId,
      sessionId: '',
      dispatchId: '',
      // 旧绑定已作废：即使旧派单已 failed/结束、没有活跃派单可改，也不能残留旧来源标记。
      sessionOrigin: '',
      planMarkdown: '',
      resultSummary: '',
      planId: '',
      resultId: '',
      resultOutcome: 'COMPLETED',
      changedFiles: [],
      verification: [],
      approvalFeedback: '',
      archivedAt: '',
      archivedReason: '',
      acceptedAt: '',
      acceptedBy: '',
      runtimeProvider: '',
      runtimeModel: '',
      runtimePreset: '',
      runtimeReasoningEffort: '',
      updatedAt: now,
    }
    // 绑定现有会话时直接把最终 adoptedTask 一次写入；不先清空旧指针，避免任务写入失败时留下“无会话可重试”。
    if (!adoptSessionId) await domain.table('tasks').put(task.taskId, resetTask)
    const archivedNotice = warnings.some(w => w.includes('跳过归档'))
      ? '归档时发现已不存在，跳过归档'
      : '已取消并归档'
    if (adoptSessionId) {
      const observed = this.observedAgentRuntime(adoptSessionId)
      const adoptedDispatchId = `dsp_${randomUUID().slice(0, 10)}`
      const adoptedDispatch: Dispatch = {
        dispatchId: adoptedDispatchId,
        ticketId: task.ticketId,
        attemptNo: dispatches.length + 1,
        idempotencyKey: `${task.ticketId}#attached-${adoptSessionId}`,
        sceneId: targetSceneId,
        sceneName: targetScene.name,
        workspaceId: targetScene.workspaceId || '',
        cwd: cwd || targetScene.cwd || '',
        sessionId: adoptSessionId,
        agentPreset: '',
        execProvider: observed?.provider || '',
        execModel: observed?.model || '',
        status: 'running',
        note: '人工切换并绑定现有会话（复用原会话，不新建、不发送指令）',
        prompt: '',
        requestId: '',
        createdAt: now,
        acceptedAt: now,
        startedAt: now,
        heartbeatAt: now,
        endedAt: '',
        lastEventSeq: 0,
        failure: '',
        watchdogLevel: 'ok',
        watchdogMessage: '',
        origin: 'attached',
      }
      await domain.table('dispatches').put(adoptedDispatchId, adoptedDispatch)
      if (!domain.table('dispatches').get(adoptedDispatchId)) {
        throw new TicketError('ticket/session-adopt-failed', `写入新派单 ${adoptedDispatchId} 后未能读回；任务仍等待切换，可重试`)
      }
      const adoptedTask: Task = {
        ...resetTask,
        status: task.track === 'SIMPLE_AUTO' ? 'AUTO_RUNNING' : 'IMPLEMENTING',
        sessionId: adoptSessionId,
        dispatchId: adoptedDispatchId,
        sessionOrigin: 'attached',
        workspacePath: resetTask.workspacePath || targetScene.cwd || '',
        runtimeProvider: observed?.provider || '',
        runtimeModel: observed?.model || '',
        updatedAt: now,
      }
      try {
        await domain.table('tasks').put(task.taskId, adoptedTask)
      } catch (error) {
        // 未提交的新派单已撤销；已有历史从不删除，旧绑定仍已释放，需要刷新后核对再操作。
        await domain.table('dispatches').delete(adoptedDispatchId).catch(() => undefined)
        throw new TicketError('ticket/session-adopt-failed', `绑定现有会话时写入任务失败，已撤销未提交的新派单；请刷新任务核对当前绑定后再操作：${error instanceof Error ? error.message : String(error)}`)
      }
      const ticketNow = domain.table('tickets').get(task.ticketId) as Ticket | undefined
      if (ticketNow && ticketNow.executionStatus !== '已完成') {
        const to = checkTransition('start', ticketNow.executionStatus)
        if (to.ok) {
          await domain.table('tickets').update(ticketNow.ticketId, raw => ({
            ...(raw as Ticket),
            executionStatus: to.to,
            localRevision: (raw as Ticket).localRevision + 1,
            updatedAt: now,
          }))
        }
      }
      await this.audit(actor, 'task.session-switched', task.ticketId,
        `${actionLabelText}：旧派单 ${cancelledDispatchIds.join('、') || '（无活跃派单）'} 标记 cancelled；旧会话 ${sessionsToDispose.join('、') || '（无）'} ${archivedNotice}${attachedSessionIds.size ? `；来源会话 ${[...attachedSessionIds].join('、')} 仅解除绑定、保留原会话` : ''}；改为绑定现有会话 ${adoptSessionId}（不新建会话、不发送指令、不修改该会话的模型配置）；目标场景 ${targetScene.name}（${targetSceneId}）${disposeReason ? `；原因：${disposeReason}` : ''}`)
      return {
        task: adoptedTask,
        previousSessionIds,
        cancelledDispatchIds,
        archivedSessionIds,
        targetSceneId,
        targetCwd: cwd,
        redispatched: false,
        redispatchError: '',
        warnings,
        adoptedSessionId: adoptSessionId,
        adoptedExistingSession: true,
      }
    }
    await this.audit(actor, switchMode ? 'task.session-switched' : 'task.dispatch-corrected', task.ticketId,
      `${actionLabelText}：旧派单 ${cancelledDispatchIds.join('、') || '（无活跃派单）'} 标记 cancelled；旧会话 ${sessionsToDispose.join('、') || '（无）'} ${archivedNotice}${attachedSessionIds.size ? `；来源会话 ${[...attachedSessionIds].join('、')} 仅解除绑定、保留原会话` : ''}；目标场景 ${targetScene.name}（${targetSceneId}），${redispatch ? '立即重派' : '仅停止，等待手动派发'}${disposeReason ? `；原因：${disposeReason}` : ''}`)
    let finalTask = resetTask
    let redispatchError = ''
    if (redispatch) {
      // force 仅影响这一条；不走 scheduler，不自动派其他工单。
      try {
        finalTask = await this.dispatchTaskNow(task.taskId, { force: true })
        if (!finalTask.sessionId) {
          redispatchError = '重派未创建会话（并发已满或任务不可派），任务已退回排队中，稍后可手动派发'
        }
      } catch (error) {
        redispatchError = error instanceof Error ? error.message : String(error)
      }
    }
    return {
      task: finalTask,
      previousSessionIds,
      cancelledDispatchIds,
      archivedSessionIds,
      targetSceneId,
      targetCwd: cwd,
      redispatched: Boolean(finalTask.sessionId),
      redispatchError,
      warnings,
    }
  }

  // ---------- 看门狗 ----------

  /**
   * 对账任务的失效会话绑定：当前派单已明确 failed/cancelled 时，任务不能继续挂着旧会话挡手动派发。
   * 退回排队并保留派单、方案与审计；不创建会话、不发送指令、不自动重试。看门狗和启动各调用一次。
   */
  async reconcileEndedTaskBindings(): Promise<Task[]> {
    const domain = await this.ready()
    const released: Task[] = []
    for (const taskId of [...domain.table('tasks').keys()]) {
      // 与派发/暂停/纠正/改绑共用任务锁：释放前重读，绝不覆盖人刚写入的新绑定。
      const next = await this.withTaskMutation(taskId, async () => {
        const task = domain.table('tasks').get(taskId) as Task | undefined
        // 只修正仍以活跃态展示的残留投影；已显式 FAILED/BLOCKED/待验收的任务保留现场供人工处理。
        if (!task || !task.sessionId || !task.dispatchId || task.archivedAt || !ACTIVE_TASK_STATUSES.has(task.status)) return undefined
        const dispatch = domain.table('dispatches').get(task.dispatchId) as Dispatch | undefined
        if (!dispatch || dispatch.ticketId !== task.ticketId || dispatch.sessionId !== task.sessionId) return undefined
        if (dispatch.status !== 'failed' && dispatch.status !== 'cancelled') return undefined
        const now = NOW()
        const queued: Task = {
          ...task,
          status: 'QUEUED',
          sessionId: '',
          dispatchId: '',
          sessionOrigin: '',
          updatedAt: now,
        }
        await domain.table('tasks').put(taskId, queued)
        const ticket = domain.table('tickets').get(task.ticketId) as Ticket | undefined
        if (ticket && ticket.executionStatus !== '待派单' && ticket.executionStatus !== '已完成') {
          const back = checkTransition('cancelDispatch', ticket.executionStatus)
          if (back.ok) {
            await domain.table('tickets').update(ticket.ticketId, current => ({
              ...(current as Ticket),
              executionStatus: back.to,
              localRevision: (current as Ticket).localRevision + 1,
              updatedAt: now,
            }))
          }
        }
        await this.audit('system', 'task.ended-binding-released', task.ticketId,
          `${task.identifier} 当前派单 ${dispatch.dispatchId} 已结束（${dispatch.status}${dispatch.failure ? `：${dispatch.failure}` : ''}），清除失效绑定并退回排队；未自动新建会话或重试，可人工派发或绑定现有会话`)
        return queued
      })
      if (next) released.push(next)
    }
    return released
  }

  /** 只根据本地持久时间戳对账，不轮询会话状态。 */
  async watchdogTick(): Promise<Dispatch[]> {
    const domain = await this.ready()
    await this.reconcileEndedTaskBindings()
    const changed: Dispatch[] = []
    for (const [, raw] of domain.table('dispatches').entries()) {
      const d = raw as Dispatch
      if (d.status === 'awaiting_review' || d.status === 'failed' || d.status === 'cancelled') continue
      // 自动绑定的是用户已有会话，不在插件调度生命周期内，不能按心跳阈值把来源会话判成停滞/异常。
      if (isAttachedDispatch(d)) continue
      const now = Date.now()
      let level: Dispatch['watchdogLevel'] = 'ok'
      let message = ''
      const ageMin = (now - Date.parse(d.createdAt)) / 60_000
      const lastBeat = d.heartbeatAt || d.acceptedAt || d.createdAt
      const stallMin = (now - Date.parse(lastBeat)) / 60_000
      if (ageMin > this.effectiveConfig.timeoutMinutes) {
        level = 'timeout'
        message = `总执行已超过 ${this.effectiveConfig.timeoutMinutes} 分钟`
      } else if (d.status === 'blocked') {
        level = 'ok'
        message = d.failure ? `等待处理：${d.failure}` : '等待用户处理'
      } else if (stallMin > this.effectiveConfig.stallMinutes) {
        level = 'stall'
        message = `已 ${Math.round(stallMin)} 分钟没有心跳`
      }
      if (level !== d.watchdogLevel || message !== d.watchdogMessage) {
        const next = { ...d, watchdogLevel: level, watchdogMessage: message }
        await domain.table('dispatches').put(d.dispatchId, next)
        if (level === 'timeout' || level === 'stall') {
          await domain.table('tickets').update(d.ticketId, t => ((t as Ticket).executionStatus === '执行中'
            ? { ...(t as Ticket), executionStatus: checkTransition('blocked', t.executionStatus as ExecutionStatus).ok ? '异常' : (t as Ticket).executionStatus, updatedAt: NOW() }
            : (t as Ticket)))
        }
        changed.push(next)
      }
    }
    return changed
  }

  async markInterrupted(sessionId: string): Promise<void> {
    const domain = await this.ready()
    for (const [, raw] of domain.table('dispatches').entries()) {
      const d = raw as Dispatch
      if (d.sessionId !== sessionId || d.status === 'awaiting_review' || d.status === 'failed' || d.status === 'cancelled') continue
      if (isAttachedDispatch(d)) continue
      await domain.table('dispatches').put(d.dispatchId, { ...d, status: 'failed', endedAt: NOW(), failure: '执行会话已关闭或消失', watchdogLevel: 'interrupted', watchdogMessage: '执行会话已关闭或消失' })
      await domain.table('tickets').update(d.ticketId, t => ({ ...(t as Ticket), executionStatus: checkTransition('blocked', t.executionStatus as ExecutionStatus).ok ? '异常' : (t as Ticket).executionStatus, updatedAt: NOW() }))
      await this.audit('watchdog', 'dispatch.interrupted', d.ticketId, '', d.dispatchId)
    }
    // 刚标失败的会话不应等到下一轮看门狗才允许人工重派。
    await this.reconcileEndedTaskBindings()
  }

  // ---------- 新建星图事项（由工单插件创建并回读同步） ----------

  private async resolveProjectForCreate(adapter: XingtuAdapter, input: CreateXingtuItemRequest): Promise<{ id: string; name: string }> {
    const projects = await adapter.myProjects()
    if (!projects.length) throw new TicketError('ticket/no-projects', '当前账号没有参与任何星图项目，或项目列表读取失败')
    const projectId = str(input.projectId).trim()
    if (projectId) {
      const hit = projects.find(project => project.id === projectId)
      if (!hit) {
        throw new TicketError('ticket/project-not-found', `项目 ${projectId} 不在当前账号可见项目内；可选：${projects.map(p => `${p.name}(${p.id})`).join('；')}`)
      }
      return hit
    }
    const keyword = str(input.projectName).trim()
    if (!keyword) throw new TicketError('ticket/project-required', '请提供 projectId 或 projectName（项目名称关键字）')
    const exact = projects.filter(project => project.name === keyword)
    if (exact.length === 1) return exact[0]
    const partial = projects.filter(project => project.name.includes(keyword))
    if (partial.length === 1) return partial[0]
    if (partial.length > 1) {
      throw new TicketError('ticket/project-ambiguous', `项目名「${keyword}」匹配到多个项目：${partial.map(p => `${p.name}(${p.id})`).join('；')}；请提供完整名称或 projectId`)
    }
    throw new TicketError('ticket/project-not-found', `未找到名称包含「${keyword}」的项目；可选：${projects.map(p => `${p.name}(${p.id})`).join('；')}`)
  }

  /**
   * 新建事项预览：只读项目列表并校验入参，绝不调用 /work/item/add。
   * 用户/Agent 确认 preview 内容后再调用 createXingtuItem(confirm=true)。
   */
  async previewCreateXingtuItem(input: CreateXingtuItemRequest): Promise<CreateXingtuItemPreview> {
    const environments = await this.listEnvironments()
    const requested = str(input.environmentId).trim()
    const environment = requested
      ? environments.find(entry => entry.environmentId === requested)
      : environments.find(entry => entry.enabled)
    if (!environment) {
      throw new TicketError('ticket/no-environment', requested ? `星图环境 ${requested} 不存在` : '尚未配置星图环境，请先在星图工单设置中添加环境')
    }
    if (input.localPriority !== undefined && !PRIORITIES.includes(input.localPriority)) {
      throw new TicketError('ticket/priority-invalid', '本地紧急度只能是 P0、P1、P2、P3')
    }
    if (input.sceneId) {
      const scene = (await this.ready()).table('scenes').get(input.sceneId)
      if (!scene) throw new TicketError('ticket/scene-not-found', `场景 ${input.sceneId} 不存在，请先配置场景`)
    }
    const adapter = await this.adapter(environment.environmentId)
    const project = await this.resolveProjectForCreate(adapter, input)
    const built = buildCreateItemRequest(input)
    return {
      supported: true,
      environmentId: environment.environmentId,
      project,
      request: { ...built.body, projectId: project.id },
      typeName: built.typeName,
      warnings: built.warnings,
      note: '以上仅为新建预览，尚未写入星图。确认后调用 action="create" 且 confirm=true；创建成功后插件会回读星图详情并写入本地工单/任务。若在会话内调用且你是该事项负责人，会自动把来源会话绑定到新任务，不新建执行会话；负责人非当前账号时不会自动绑定，必须由人工手动发起。',
    }
  }

  /** 新建回读后按真实 head/testHead 判定当前账号角色；确认不了负责人时保守按非负责人处理。 */
  private async createdItemRole(adapter: XingtuAdapter, detail: Record<string, unknown>, requestedHead: unknown): Promise<TicketRole> {
    let role: TicketRole = str(requestedHead).trim() ? 'member' : 'head'
    try {
      const userId = typeof adapter.resolveUserId === 'function' ? await adapter.resolveUserId() : ''
      if (!userId) return role
      if (str(detail.head) === userId) return 'head'
      if (str(detail.testHead) === userId) return 'testHead'
      // 新建的事项至少保留为本地可处理的非负责人角色；绝不会被当成负责人自动绑定会话。
      return 'member'
    } catch {
      return role
    }
  }

  /**
   * 真实新建星图事项：/work/item/add → 回读 itemDetail → 写入本人工单 → 建任务/分诊。
   * 星图侧没有幂等键；创建成功后若本地同步失败，错误里会带上新事项 id 并留审计，禁止调用方盲目重试。
   */
  async createXingtuItem(input: CreateXingtuItemRequest, confirm: boolean, actor = 'agent', originSessionId = ''): Promise<CreateXingtuItemResult> {
    if (!confirm) throw new TicketError('ticket/confirm-required', '新建星图事项前必须先预览并明确确认（confirm=true）')
    const domain = await this.ready()
    const originSession = str(originSessionId).trim()
    const preview = await this.previewCreateXingtuItem(input)
    const adapter = await this.adapter(preview.environmentId)
    let added: { id: string; raw?: Record<string, unknown> }
    try {
      added = await adapter.addItem(preview.request)
    } catch (error) {
      await this.audit(actor, 'item.create-failed', '', `${preview.typeName} ${str(input.title)}：${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
    const ticketId = `${preview.environmentId}:${added.id}`
    const rawIdentifier = str(added.raw?.identifier)
    await this.audit(actor, 'item.created', ticketId, `${rawIdentifier ? `${rawIdentifier} ` : ''}${str(input.title)}（${preview.typeName}）已在星图创建`)
    try {
      const detail = await adapter.itemDetail(added.id)
      const rules = await this.listRules()
      const createdRole = await this.createdItemRole(adapter, detail, input.head)
      const outcome = await this.upsertTicket(preview.environmentId, preview.project.id, preview.project.name, detail, rules, createdRole, 'sync')
      // 显式指定的场景/紧急度覆盖规则解析结果；其余字段以星图回读为准。
      if (input.sceneId) {
        await domain.table('tickets').update(ticketId, raw => ({ ...(raw as Ticket), sceneId: input.sceneId as string, updatedAt: NOW() }))
      }
      if (input.localPriority !== undefined) {
        await domain.table('tickets').update(ticketId, raw => ({ ...(raw as Ticket), localPriority: input.localPriority as Priority, updatedAt: NOW() }))
      }
      let task: Task | null = null
      let taskNote = ''
      const ticketForBind = await this.getTicket(ticketId)
      if (originSession) {
        if (ticketForBind.myRole === 'head') {
          try {
            // 会话在完成任务后创建工单/任务：只分诊并绑定来源会话，绝不调用 dispatch 重新开会话。
            const ingested = await this.ingestTask(ticketId)
            task = await this.bindTaskSession(ingested.taskId, originSession, actor)
          } catch (bindError) {
            const message = bindError instanceof Error ? bindError.message : String(bindError)
            taskNote = `；工单已同步，但自动绑定来源会话失败：${message}`
            await this.audit('system', 'task.session-bind-failed', ticketId, `来源会话 ${originSession} 自动绑定失败：${message}`)
          }
        } else {
          // 负责人非当前账号：只建任务供人工处理，不自动绑定来源会话，也不自动派发新会话。
          try {
            task = await this.ingestTask(ticketId)
            taskNote = `；负责人非当前账号，未自动绑定来源会话 ${originSession}，请人工确认后手动绑定或派发`
            await this.audit('system', 'task.session-bind-skipped', ticketId, `负责人非当前账号（角色 ${ticketForBind.myRole}），未自动绑定来源会话 ${originSession}，需人工发起`)
          } catch (ingestError) {
            const message = ingestError instanceof Error ? ingestError.message : String(ingestError)
            taskNote = `；负责人非当前账号，未自动绑定来源会话；自动建任务/分诊失败：${message}`
            await this.audit('system', 'task.ingest-failed', ticketId, message)
          }
        }
      } else if (this.effectiveConfig.autoTrackEnabled) {
        try {
          task = await this.autoIngestAfterSync(ticketId)
        } catch (ingestError) {
          const message = ingestError instanceof Error ? ingestError.message : String(ingestError)
          taskNote = `；工单已同步，但自动建任务/分诊失败：${message}`
          await this.audit('system', 'task.ingest-failed', ticketId, message)
        }
      }
      const ticket = await this.getTicket(ticketId)
      await this.audit(actor, 'item.synced', ticketId, `已回读星图并写入本地工单（${outcome}）${task ? `，任务 ${task.taskId}（${task.status}）` : ''}${taskNote}`)
      const itemFields: Record<string, unknown> = { ...detail }
      delete itemFields.project
      return {
        created: true,
        item: {
          ...itemFields,
          id: added.id,
          identifier: str(detail.identifier) || rawIdentifier,
          title: str(detail.title) || str(input.title),
          processStatus: str(detail.processStatus),
        },
        ticket,
        task,
        note: `星图事项 ${str(detail.identifier) || rawIdentifier || added.id} 已创建并回读同步到本地工单；负责人默认当前星图账号${originSession && task?.sessionId === originSession ? `；已自动绑定来源会话 ${originSession}，不新建执行会话` : ''}${taskNote}`,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.audit('system', 'item.created-sync-failed', ticketId, `已在星图创建（id=${added.id}${rawIdentifier ? `，编号=${rawIdentifier}` : ''}），但本地同步失败：${message}`)
      throw new TicketError('ticket/create-sync-failed', `星图事项已创建（id=${added.id}${rawIdentifier ? `，编号=${rawIdentifier}` : ''}），但本地同步失败：${message}。请勿重复创建；可稍后执行同步或在工单中心刷新`)
    }
  }

  // ---------- 回写 ----------

  /**
   * 回写向导的选项：当前状态下星图允许流转到的状态 + 建议值。
   * 页面据此填充「状态」下拉，避免用户手填一个会被服务端拒绝的编码。
   */
  async publishOptions(ticketId: string): Promise<{
    statuses: Array<{ code: string; name: string }>
    suggested: { processStatus: string; completeRate: number; reply: string }
    warnings: string[]
  }> {
    const ticket = await this.getTicket(ticketId)
    const warnings: string[] = []
    if (!ticket.itemId) {
      return {
        statuses: [],
        suggested: { processStatus: '', completeRate: Math.max(ticket.completeRate ?? 0, 0), reply: ticket.responseDraft ?? '' },
        warnings: ['本地草稿没有对应的星图事项，无法回写'],
      }
    }
    const adapter = await this.adapter(ticket.environmentId)
    let statuses: Array<{ code: string; name: string }> = []
    try {
      statuses = await adapter.subsequentStatuses(ticket.itemId)
    } catch (error) {
      warnings.push(`读取可流转状态失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const prefer = statuses.find(s => /^(complete|passed|pass)$/i.test(s.code))
      ?? statuses.find(s => /complete|完成/i.test(`${s.code}${s.name}`))
      ?? statuses[statuses.length - 1]
    return {
      statuses,
      suggested: {
        processStatus: prefer?.code ?? '',
        completeRate: ticket.executionStatus === '已完成' ? 100 : Math.max(ticket.completeRate ?? 0, 0),
        reply: ticket.responseDraft ?? '',
      },
      warnings,
    }
  }

  async publishPreview(ticketId: string, operations: PublishOperations): Promise<PublishPlan> {
    const ticket = await this.getTicket(ticketId)
    const adapter = await this.adapter(ticket.environmentId)
    const detail = await adapter.itemDetail(ticket.itemId)
    const steps: PublishPlan['steps'] = []
    const warnings: string[] = []
    const ops: string[] = []
    if (operations.completeRate !== undefined && (!Number.isFinite(Number(operations.completeRate)) || Number(operations.completeRate) < 0 || Number(operations.completeRate) > 100)) {
      throw new TicketError('ticket/arg-invalid', '完成率 completeRate 必须是 0–100 的数字')
    }
    if (operations.reply?.trim()) {
      const content = `${str(detail.content)}\n\n【DSH 工单答复 ${localDate()}】\n${operations.reply.trim()}`
      steps.push({ operation: 'reply', endpoint: '/work/item/editContent', payload: { id: ticket.itemId, title: str(detail.title), content } })
      ops.push('答复')
    }
    if (operations.processStatus) {
      const allowed = await adapter.subsequentStatuses(ticket.itemId)
      if (!allowed.some(s => s.code === operations.processStatus)) {
        warnings.push(`当前状态不允许直接流转到 ${STATUS_CN[operations.processStatus] ?? operations.processStatus}；可选：${allowed.map(s => `${s.name}(${s.code})`).join('、') || '无'}`)
      }
      // 实测星图要求：新建事项 startTime 为空时，progress/complete 等流转返回 code "-2"「请先设置开始时间」。
      // 预览阶段把补齐开始/结束时间也作为显式步骤列出，确认后按顺序执行。
      const now = localDateTime()
      if (operations.processStatus !== 'toBeStart' && !str(detail.startTime)) {
        steps.push({ operation: 'startTime', endpoint: '/work/item/editStartTime', payload: { id: ticket.itemId, startTime: now } })
        ops.push('开始时间')
      }
      if (XINGTU_FINISH_STATUSES.has(operations.processStatus) && !str(detail.endTime)) {
        steps.push({ operation: 'endTime', endpoint: '/work/item/editEndTime', payload: { id: ticket.itemId, endTime: now } })
        ops.push('结束时间')
      }
      steps.push({ operation: 'processStatus', endpoint: '/work/item/handleProcessStatus', payload: { id: ticket.itemId, processStatus: operations.processStatus } })
      ops.push('状态')
    }
    if (operations.completeRate !== undefined) {
      steps.push({ operation: 'completeRate', endpoint: '/work/item/editCompleteRate', payload: { id: ticket.itemId, completeRate: operations.completeRate } })
      ops.push('完成率')
    }
    if (operations.hours !== undefined && operations.hours > 0) {
      const date = localDate()
      const existing = await adapter.hoursByDate(date)
      steps.push({ operation: 'hours', endpoint: '/work/hours/addMy', payload: { reportDate: `${date} 00:00:00`, existingCount: existing.length, items: this.mergeHours(existing, ticket, operations.hours, detail) } })
      ops.push('工时')
    }
    if (!steps.length) throw new TicketError('ticket/publish-empty', '没有可提交的回写内容')
    return { operations: ops, steps, warnings }
  }

  private mergeHours(existing: Array<Record<string, unknown>>, ticket: Ticket, hours: number, detail: Record<string, unknown>): Array<Record<string, unknown>> {
    const items = existing.map(r => ({ ...r }))
    const mine = items.find(r => str(r.jobId) === ticket.itemId)
    const entry = { type: 1, projectId: ticket.projectId, projectVersionId: str(detail.projectVersionId ?? detail.versionId) || '-1', jobId: ticket.itemId, jobName: ticket.title, times: hours }
    if (mine) mine.times = num(mine.times) + hours
    else items.push(entry)
    return items
  }

  async publish(ticketId: string, operations: PublishOperations, confirm: boolean, actor = 'user'): Promise<{ plan: PublishPlan; receipts: string[] }> {
    if (!confirm) throw new TicketError('ticket/confirm-required', '回写星图前必须先预览并明确确认')
    const domain = await this.ready()
    const ticket = await this.getTicket(ticketId)
    const plan = await this.publishPreview(ticketId, operations)
    if (plan.warnings.length) throw new TicketError('ticket/publish-blocked', plan.warnings.join('；'))
    const adapter = await this.adapter(ticket.environmentId)
    const receipts: string[] = []
    const projectDetail = async (): Promise<Record<string, unknown> | undefined> => {
      try { return await adapter.itemDetail(ticket.itemId) } catch { return undefined }
    }
    const persistReadback = async (after: Record<string, unknown>, announce: boolean): Promise<void> => {
      const normalized = normalizeRemoteTicket(after)
      // 成员名单来自独立接口；回写后的 getById 回读不应改动成员。
      const { members: _readbackMembers, memberNames: _readbackMemberNames, ...readbackPatch } = normalized.patch as Record<string, unknown>
      const remoteClosed = normalized.patch.remoteClosed ?? false
      const remoteDone = remoteClosed || /^(complete|pass|passed|closed|finish|finished)$/i.test(str(after.processStatus))
      await domain.table('tickets').update(ticketId, t => {
        const raw = t as Ticket
        const syncTo = remoteDone ? checkTransition('syncClosed', raw.executionStatus as ExecutionStatus) : null
        return {
          ...raw,
          ...readbackPatch,
          responses: announce && operations.reply ? [...raw.responses, `${localDate()} ${operations.reply}`] : raw.responses,
          remoteHours: announce ? Math.round((raw.remoteHours + (operations.hours ?? 0)) * 10) / 10 : raw.remoteHours,
          responseDraft: announce && operations.reply ? '' : raw.responseDraft,
          processStatus: normalized.patch.processStatus ?? raw.processStatus,
          closeStatus: normalized.patch.closeStatus ?? raw.closeStatus,
          remoteClosed,
          completeRate: normalized.patch.completeRate ?? raw.completeRate,
          plannedStartAt: normalized.patch.plannedStartAt ?? raw.plannedStartAt,
          plannedEndAt: normalized.patch.plannedEndAt ?? raw.plannedEndAt,
          detail: normalized.patch.detail ?? raw.detail,
          remoteVersion: normalized.version,
          executionStatus: remoteDone && syncTo?.ok ? syncTo.to : raw.executionStatus,
          updatedAt: NOW(),
        }
      })
    }
    try {
      for (const step of plan.steps) {
        const payload = step.payload as Record<string, unknown>
        if (step.operation === 'reply') await adapter.editContent(ticket.itemId, str(payload.title), str(payload.content))
        else if (step.operation === 'startTime') await adapter.editStartTime(ticket.itemId, str(payload.startTime))
        else if (step.operation === 'endTime') await adapter.editEndTime(ticket.itemId, str(payload.endTime))
        else if (step.operation === 'processStatus') await adapter.setProcessStatus(ticket.itemId, str(payload.processStatus))
        else if (step.operation === 'completeRate') await adapter.setCompleteRate(ticket.itemId, num(payload.completeRate))
        else if (step.operation === 'hours') await adapter.reportHours(localDate(), payload.items as Array<Record<string, unknown>>)
        receipts.push(`${step.operation}: ${step.endpoint}`)
      }
      const after = await adapter.itemDetail(ticket.itemId)
      // 星图写接口可能返回业务失败（HTTP 200 + code "-2"）或静默不生效；
      // 只接受回读结果与请求一致的写入，绝不把「发出了请求」当成「已成功流转」。
      if (operations.processStatus && str(after.processStatus) !== operations.processStatus) {
        await persistReadback(after, false)
        throw new TicketError('ticket/publish-failed', `星图回读状态仍为 ${(STATUS_CN[str(after.processStatus)] ?? str(after.processStatus)) || '未知'}（${str(after.processStatus) || '—'}），未变为目标状态 ${STATUS_CN[operations.processStatus] ?? operations.processStatus}（${operations.processStatus}）`)
      }
      if (operations.completeRate !== undefined && num(after.completeRate) !== Number(operations.completeRate)) {
        await persistReadback(after, false)
        throw new TicketError('ticket/publish-failed', `星图回读完成率为 ${num(after.completeRate)}%，与请求的 ${operations.completeRate}% 不一致`)
      }
      if (operations.processStatus && operations.processStatus !== 'toBeStart' && !str(after.startTime)) {
        await persistReadback(after, false)
        throw new TicketError('ticket/publish-failed', '星图回读开始时间仍为空，状态流转未生效')
      }
      if (operations.processStatus && XINGTU_FINISH_STATUSES.has(operations.processStatus) && !str(after.endTime)) {
        await persistReadback(after, false)
        throw new TicketError('ticket/publish-failed', '星图回读结束时间仍为空，完结流转未生效')
      }
      await persistReadback(after, true)
      const updated = await this.getTicket(ticketId)
      if (updated.executionStatus === '已完成') {
        try { await this.closeTaskOf(ticketId, '星图事项已完结（回写确认）') } catch { /* 收尾任务失败不推翻已回读成功的星图回写 */ }
      }
      await this.audit(actor, 'publish.submitted', ticketId, receipts.join('，') + '；已回读星图确认')
      return { plan, receipts }
    } catch (error) {
      const after = await projectDetail()
      if (after) await persistReadback(after, false).catch(() => undefined)
      const message = error instanceof Error ? error.message : String(error)
      await this.audit(actor, 'publish.failed', ticketId, `${receipts.join('，') || '未写入任何步骤'}；失败：${message}`)
      if (error instanceof TicketError) throw error
      throw new TicketError('ticket/publish-failed', `星图回写失败：${message}`)
    }
  }

  // ---------- 附件：本地缓存 + MD5 变更检测 ----------

  /** 附件缓存目录：放 .dsh 下，重启/换会话都在；临时目录只给一次性下载用。 */
  private attachmentDir(identifier: string): string {
    const safe = identifier.replace(/[^A-Za-z0-9_-]/g, '_') || 'unknown'
    return path.join(homedir(), '.dsh', 'xingtu-ticket', 'attachments', safe)
  }

  /**
   * 把一条工单的附件同步到本地缓存。
   * 每次都重新下载并直接覆盖本地文件（不做“跳过”判断），保证本地永远等于线上最后一份。
   * MD5 只用来回答一个问题：内容到底变没变——变了才把任务打回「排队中」等重跑。
   */
  async syncTicketAttachments(ticketId: string): Promise<{ added: number; changed: number; names: string[] }> {
    const domain = await this.ready()
    const ticket = await this.getTicket(ticketId)
    if (!ticket.itemId) return { added: 0, changed: 0, names: [] }
    const adapter = await this.adapter(ticket.environmentId)
    const remote = await adapter.annexes(ticket.itemId)
    const dir = this.attachmentDir(ticket.identifier)
    const prev = new Map((ticket.attachments ?? []).map(item => [item.annexId, item]))
    const next: AttachmentCache[] = []
    const changedNames: string[] = []
    let added = 0
    for (const annex of remote) {
      const old = prev.get(annex.id)
      try {
        const file = await adapter.downloadAnnex(annex.fileId)
        const buffer = Buffer.from(file.bytes)
        const md5 = createHash('md5').update(buffer).digest('hex')
        const name = file.filename || old?.name || `附件-${annex.id}${EXT_OF_MIME[file.mime] ?? ''}`
        const target = path.join(dir, name.replace(/[\\/:*?"<>|]/g, '_'))
        // 无条件覆盖：线上是什么，本地就写什么。
        await mkdir(dir, { recursive: true })
        await writeFile(target, buffer)
        if (old && old.path && old.path !== target) await rm(old.path, { force: true }).catch(() => undefined)
        const sameContent = Boolean(old && old.md5 === md5)
        if (!old) added += 1
        else if (!sameContent) changedNames.push(name)
        next.push({
          annexId: annex.id,
          fileId: annex.fileId,
          name,
          size: buffer.byteLength,
          md5,
          path: target,
          remoteTime: annex.time,
          syncedAt: NOW(),
          changedAt: old && !sameContent ? NOW() : (old?.changedAt ?? ''),
        })
      } catch (error) {
        // 单个附件失败不影响其它附件和整轮同步；保留上一次的缓存记录。
        if (old) next.push(old)
        await this.audit('system', 'attachment.sync-failed', ticketId, error instanceof Error ? error.message : String(error))
      }
    }
    await domain.table('tickets').update(ticketId, t => ({ ...(t as Ticket), attachments: next }))
    if (changedNames.length) await this.rerunTaskForAttachments(ticketId, changedNames)
    return { added, changed: changedNames.length, names: changedNames }
  }

  /** 附件内容变了：任务需要拿新文件重跑一遍，已出方案/已完成的退回「排队中」。 */
  private async rerunTaskForAttachments(ticketId: string, names: string[]): Promise<void> {
    const domain = await this.ready()
    const task = await this.getTask(ticketId)
    await this.audit('system', 'task.attachment-changed', ticketId, `附件更新：${names.join('、')}`)
    if (!task) return
    if (!['WAIT_PLAN', 'WAIT_REVIEW', 'DONE'].includes(task.status)) return
    const now = NOW()
    // 附件变化触发新一轮尝试：旧方案/结果/决定仍永久可查，只作废当前投影与仍待执行的方案。
    const plans = await this.listPlans(task.taskId)
    for (const p of plans.filter(item => item.status === 'pending' || item.status === 'approved')) {
      await this.putPlan({ ...p, status: 'superseded', supersededReason: `附件更新：${names.join('、')}`, updatedAt: now })
    }
    if (task.planMarkdown?.trim() && !plans.length) {
      const legacy = legacyPlanFromTask(task, now)
      if (legacy) await this.putPlan({ ...this.normalizePlanRows([legacy])[0], status: 'superseded', updatedAt: now })
    }
    const results = await this.listResults(task.taskId)
    if (task.resultSummary?.trim()) {
      const legacyResult = legacyResultFromTask(task, now)
      if (legacyResult && !results.some(r => r.resultId === legacyResult.resultId || r.resultMarkdown === legacyResult.resultMarkdown)) {
        await this.putResult(legacyResult)
      }
    }
    const next: Task = {
      ...task,
      status: 'QUEUED',
      sessionId: '',
      dispatchId: '',
      planMarkdown: task.status === 'WAIT_PLAN' ? '' : task.planMarkdown,
      resultSummary: '',
      planId: '',
      resultId: '',
      resultOutcome: 'COMPLETED',
      changedFiles: [],
      verification: [],
      approvalFeedback: '',
      archivedAt: '',
      archivedReason: '',
      acceptedAt: '',
      acceptedBy: '',
      runtimeProvider: '',
      runtimeModel: '',
      runtimePreset: '',
      runtimeReasoningEffort: '',
      updatedAt: now,
    }
    await domain.table('tasks').update(task.taskId, () => next)
  }

  /** 页面用：远端附件 + 本地缓存状态合并（还没同步下来的显示未缓存）。 */
  async listAttachments(ticketId: string): Promise<AttachmentView[]> {
    const ticket = await this.getTicket(ticketId)
    if (!ticket.itemId) return []
    const cached = new Map((ticket.attachments ?? []).map(item => [item.annexId, item]))
    let remote: Array<{ id: string; fileId: string; time: string }> = []
    try {
      remote = await (await this.adapter(ticket.environmentId)).annexes(ticket.itemId)
    } catch {
      remote = []
    }
    return remote.map(annex => {
      const hit = cached.get(annex.id)
      return hit
        ? {
          id: annex.id, fileId: annex.fileId, name: hit.name, size: hit.size, md5: hit.md5,
          path: hit.path, cached: existsSync(hit.path), syncedAt: hit.syncedAt, remoteTime: hit.remoteTime,
        }
        : { id: annex.id, fileId: annex.fileId, name: '', size: 0, md5: '', path: '', cached: false, syncedAt: '', remoteTime: annex.time }
    })
  }

  /** 确保某个附件已在本地；缓存缺失或文件被删了就补一次。 */
  private async ensureAttachment(ticketId: string, annexId: string): Promise<AttachmentCache & { mime: string }> {
    const ticket = await this.getTicket(ticketId)
    const hit = (ticket.attachments ?? []).find(item => item.annexId === annexId)
    if (hit && existsSync(hit.path)) {
      return { ...hit, mime: MIME_OF_EXT[path.extname(hit.name).replace(/^\./, '').toLowerCase()] ?? '' }
    }
    await this.syncTicketAttachments(ticketId)
    const fresh = await this.getTicket(ticketId)
    const record = (fresh.attachments ?? []).find(item => item.annexId === annexId)
    if (!record || !existsSync(record.path)) throw new TicketError('ticket/annex-not-found', '附件不存在或下载失败')
    return { ...record, mime: MIME_OF_EXT[path.extname(record.name).replace(/^\./, '').toLowerCase()] ?? '' }
  }

  /** 预览：直接从本地缓存读，不再重复下载（>12MB 拒绝，避免把内存顶爆）。 */
  async readAttachment(ticketId: string, annexId: string): Promise<{
    name: string
    mime: string
    size: number
    path: string
    kind: 'image' | 'pdf' | 'text' | 'docx' | 'xlsx' | 'other'
    base64?: string
    blocks?: DocBlock[]
    sheets?: XlsxSheet[]
  }> {
    const record = await this.ensureAttachment(ticketId, annexId)
    if (record.size > 12 * 1024 * 1024) {
      throw new TicketError('ticket/annex-too-large', `附件 ${(record.size / 1048576).toFixed(1)}MB 超过 12MB 预览上限，请用「另存为」或「打开文件」`)
    }
    const bytes = await readFile(record.path)
    const ext = path.extname(record.name).toLowerCase()
    // Word 不交给浏览器渲染：宿主直接解析成结构化块，页面按块排版，效果接近只读文档。
    if (ext === '.docx') {
      try {
        const blocks = docxToBlocks(bytes)
        if (blocks.length) {
          return {
            name: record.name,
            mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            size: record.size,
            path: record.path,
            kind: 'docx',
            blocks,
          }
        }
      } catch {
        // 解析失败就退回「已缓存」面板，别把预览框搞成空白。
      }
      return { name: record.name, mime: '', size: record.size, path: record.path, kind: 'other' }
    }
    // Excel 同理：读 ZIP 解出各工作表的单元格，页面按表格排版，默认只放前 300 行。
    if (ext === '.xlsx') {
      try {
        const sheets = xlsxToSheets(bytes)
        if (sheets.length) {
          return {
            name: record.name,
            mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            size: record.size,
            path: record.path,
            kind: 'xlsx',
            sheets,
          }
        }
      } catch {
        // 解析失败退回「已缓存」面板。
      }
      return { name: record.name, mime: '', size: record.size, path: record.path, kind: 'other' }
    }
    return {
      name: record.name,
      mime: record.mime,
      size: record.size,
      path: record.path,
      kind: (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(ext) ? 'image'
        : ext === '.pdf' ? 'pdf'
          : 'text'),
      base64: bytes.toString('base64'),
    }
  }

  /** 另存为：弹系统目录选择器，把缓存文件复制到目标目录（重名自动加序号，不覆盖）。 */
  async saveAttachmentAs(ticketId: string, annexId: string, targetDir?: string): Promise<{ path: string; name: string } | null> {
    const record = await this.ensureAttachment(ticketId, annexId)
    let dir = (targetDir ?? '').trim()
    if (!dir) {
      const picker = this.ctx.get('directoryPicker') as unknown as { capability?: () => { kind: string; pick?: (signal: AbortSignal) => Promise<string | null> } } | undefined
      const capability = picker?.capability?.()
      if (!capability || capability.kind !== 'native' || !capability.pick) {
        throw new TicketError('ticket/picker-unavailable', '当前环境没有系统目录选择器，请直接在配置里指定保存目录')
      }
      dir = (await capability.pick(new AbortController().signal)) ?? ''
      if (!dir) return null
    }
    await mkdir(dir, { recursive: true })
    const target = await uniquePath(path.join(dir, record.name.replace(/[\\/:*?"<>|]/g, '_')))
    await copyFile(record.path, target)
    await this.audit('user', 'attachment.saved-as', ticketId, `${record.name} → ${target}`)
    return { path: target, name: path.basename(target) }
  }

  /** 用系统默认程序打开本地缓存文件（docx/xlsx 这类浏览器渲染不了的类型）。 */
  async openAttachment(ticketId: string, annexId: string): Promise<{ path: string }> {
    const record = await this.ensureAttachment(ticketId, annexId)
    const [command, args] = process.platform === 'win32'
      ? ['cmd.exe', ['/c', 'start', '', record.path]]
      : process.platform === 'darwin'
        ? ['open', [record.path]]
        : ['xdg-open', [record.path]]
    spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    await this.audit('user', 'attachment.opened', ticketId, record.path)
    return { path: record.path }
  }

  /** 工具/旧入口：附件本来就已经缓存到本地，这里直接把缓存路径给出去。 */
  async saveAttachment(ticketId: string, annexId: string): Promise<{ path: string; bytes: number; name: string }> {
    const record = await this.ensureAttachment(ticketId, annexId)
    await this.audit('user', 'attachment.downloaded', ticketId, record.path)
    return { path: record.path, bytes: record.size, name: record.name }
  }

  // ---------- 统计 ----------

  async stats(projectId = ''): Promise<Record<string, unknown>> {
    const { items } = await this.listTickets({ includeClosed: true, projectId, limit: 100000 })
    const now = NOW()
    const done = items.filter(t => t.executionStatus === '已完成')
    const byStatus: Record<string, number> = {}
    for (const t of items) byStatus[t.executionStatus] = (byStatus[t.executionStatus] ?? 0) + 1
    const projects = [...new Set(items.map(t => t.projectName))].map(name => {
      const list = items.filter(t => t.projectName === name)
      const d = list.filter(t => t.executionStatus === '已完成')
      return { name, total: list.length, done: d.length, rate: list.length ? Math.round((d.length / list.length) * 100) : 0, abnormal: list.filter(t => t.executionStatus === '异常').length, hours: Math.round(list.reduce((s, t) => s + t.localHours, 0) * 10) / 10 }
    })
    const avgDays = done.length ? done.reduce((s, t) => s + (Date.parse(t.updatedAt) - Date.parse(t.createdAt)) / 86_400_000, 0) / done.length : 0
    return {
      total: items.length,
      done: done.length,
      remoteClosed: items.filter(t => t.remoteClosed).length,
      rate: items.length ? Math.round((done.length / items.length) * 100) : 0,
      overdue: items.filter(t => t.plannedEndAt && t.plannedEndAt < now && t.executionStatus !== '已完成').length,
      hours: Math.round(items.reduce((s, t) => s + t.localHours, 0) * 10) / 10,
      avgDays: Math.round(avgDays * 10) / 10,
      byStatus,
      projects,
    }
  }

  async exportJson(): Promise<unknown> {
    const domain = await this.ready()
    const dump = <N extends keyof typeof ticketDomain.tables & string>(table: N) =>
      [...domain.table(table).entries()].map(([, v]) => v)
    // 导出只含工单领域数据；凭据永远留在 ctx.credentials，不进导出。
    return {
      exportedAt: NOW(),
      tickets: dump('tickets'),
      dispatches: dump('dispatches'),
      scenes: dump('scenes'),
      rules: dump('rules'),
      syncRuns: dump('sync_runs'),
      audit: dump('audit'),
      tasks: dump('tasks'),
      plans: dump('plans'),
      decisions: dump('task_decisions'),
      results: dump('task_results'),
    }
  }

  // ---------- 数据重置（保留配置，清空业务数据） ----------

  /** 清空的业务数据表（配置表 environments/scenes/rules 与 global 不动）。 */
  private static readonly RESET_TABLES = ['tickets', 'dispatches', 'sync_runs', 'audit', 'hours_days', 'focus_plans'] as const

  /**
   * 清空全部活跃业务数据，只保留配置（星图连接、场景映射、映射规则、调度）与归档任务。
   * 归档任务及关联的方案版本、人工决定、结果、派单记录与审计属于历史事实，不随重置或重新同步删除。
   */
  async resetData(actor = 'user'): Promise<{ cleared: Record<string, number>; retained: { archivedTasks: number } }> {
    const domain = await this.ready()
    const cleared: Record<string, number> = {}
    // 先识别归档/已完成任务，保留它们关联的派单、方案、决定、结果。
    const archivedTaskIds = new Set([...domain.table('tasks').entries()]
      .filter(([, raw]) => { const t = raw as Task; return Boolean(t.archivedAt) || t.status === 'DONE' })
      .map(([taskId]) => taskId))
    const archivedDispatchIds = new Set([...domain.table('tasks').entries()]
      .filter(([taskId, raw]) => archivedTaskIds.has(taskId) && Boolean((raw as Task).dispatchId))
      .map(([, raw]) => (raw as Task).dispatchId))
    // 同步运行记录不是历史事实，下次重置可清理；审计永久追加保留。
    const clearTables = ['tickets', 'sync_runs', 'hours_days', 'focus_plans'] as const
    for (const table of clearTables) {
      const keys = [...domain.table(table).keys()]
      if (keys.length) await domain.table(table).deleteMany(keys)
      cleared[table] = keys.length
    }
    const removeDispatches = [...domain.table('dispatches').entries()]
      .filter(([dispatchId]) => !archivedDispatchIds.has(dispatchId))
      .map(([dispatchId]) => dispatchId)
    if (removeDispatches.length) await domain.table('dispatches').deleteMany(removeDispatches)
    cleared.dispatches = removeDispatches.length
    for (const [taskId, raw] of [...domain.table('tasks').entries()]) {
      const t = raw as Task
      if (archivedTaskIds.has(taskId) || t.status === 'DONE') {
        archivedTaskIds.add(taskId)
        continue
      }
      await domain.table('tasks').delete(taskId)
      cleared.tasks = (cleared.tasks ?? 0) + 1
    }
    for (const table of ['plans', 'task_decisions', 'task_results'] as const) {
      const removable = [...domain.table(table).entries()]
        .filter(([, raw]) => !archivedTaskIds.has((raw as { taskId?: string }).taskId || ''))
        .map(([key]) => key)
      if (removable.length) await domain.table(table).deleteMany(removable)
      cleared[table] = removable.length
    }
    // 归档任务的派单记录与审计永久保留；重置本身也留痕（不写入随后会被清掉的表）。
    await this.audit(actor, 'data.reset', '', `清空活跃业务数据：${Object.entries(cleared).map(([k, v]) => `${k}=${v}`).join('，')}；只读保留归档任务 ${archivedTaskIds.size} 个及方案/决定/结果`)
    return { cleared, retained: { archivedTasks: archivedTaskIds.size } }
  }

  /** 清空业务数据后立即重新同步（拉取新工单）。 */
  async resetAndSync(
    environmentId: string,
    kind: 'daily' | 'manual' | 'full' = 'manual',
    actor = 'user',
    scope?: { projectNames?: string[] },
  ): Promise<{ reset: { cleared: Record<string, number> }; sync: SyncRun }> {
    const reset = await this.resetData(actor)
    // 清空后重置 syncing 锁（若之前有残留）；adapter 缓存也一并清掉，确保重新登录。
    this.syncing = false
    this.adapters.clear()
    const sync = await this.sync(kind, environmentId, actor, scope)
    return { reset, sync }
  }

  // ---------- 双轨任务（v3） ----------

  /**
   * 取工单当前活跃尝试；同一 ticketId 允许在旧归档只读保留后新建尝试，
   * 活跃任务优先，只有不存在活跃尝试时才回落到最近的归档任务（供兼容读取/调度展示）。
   */
  async getTask(ticketId: string): Promise<Task | undefined> {
    const domain = await this.ready()
    const matches = [...domain.table('tasks').entries()].map(([, t]) => t as Task).filter(t => t.ticketId === ticketId)
    if (!matches.length) return undefined
    const active = matches.filter(t => !t.archivedAt && t.status !== 'DONE')
    const picked = active.length ? active.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0]
      : matches.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0]
    return this.withDerivedSessionOrigin(domain, picked)
  }

  async getTaskById(taskId: string): Promise<Task | undefined> {
    const domain = await this.ready()
    const task = domain.table('tasks').get(taskId) as Task | undefined
    return task ? this.withDerivedSessionOrigin(domain, task) : undefined
  }

  /**
   * 只读补齐旧来源会话绑定的显式标记：旧记录缺 origin / task.sessionOrigin 时，
   * 由它自己指向的派单识别。不改写旧存储行，不把插件派单推断成来源会话。
   */
  private withDerivedSessionOrigin(domain: OpenedDomain, task: Task): Task {
    if (task.sessionOrigin === 'attached' || task.sessionOrigin === 'dispatch') return task
    if (!task.sessionId || !task.dispatchId) return task
    const dispatch = domain.table('dispatches').get(task.dispatchId) as Dispatch | undefined
    if (!dispatch || dispatch.ticketId !== task.ticketId || dispatch.sessionId !== task.sessionId || !isAttachedDispatch(dispatch)) return task
    return { ...task, sessionOrigin: 'attached' }
  }

  async putTask(task: Task): Promise<void> {
    const domain = await this.ready()
    await domain.table('tasks').put(task.taskId, task)
  }

  async putPlan(plan: Plan): Promise<void> {
    const domain = await this.ready()
    await domain.table('plans').put(plan.planId, plan)
  }

  async listPlans(taskId: string): Promise<Plan[]> {
    const domain = await this.ready()
    const rows = [...domain.table('plans').entries()].map(([, raw]) => raw as Plan).filter(p => p.taskId === taskId)
    return this.normalizePlanRows(rows)
  }

  private normalizePlanRows(rows: Plan[]): Plan[] {
    // 显式 version 优先（同一毫秒连续提交 v1/v2 不受时间戳与随机 id 影响）；旧 plans 行无 version 时按 createdAt 递增补齐。
    const sorted = rows.slice().sort((a, b) => {
      const av = Number(a.version) || 0
      const bv = Number(b.version) || 0
      if (av && bv && av !== bv) return av - bv
      return String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.planId).localeCompare(String(b.planId))
    })
    return sorted.map((p, index) => {
      const version = Number(p.version) || index + 1
      const normalized = { ...p, version, xingtuId: p.xingtuId || '', title: p.title || '', workspacePath: p.workspacePath || '', evidence: p.evidence ?? [], verificationSteps: p.verificationSteps ?? [], approvalFeedback: p.approvalFeedback || '', approvedBy: p.approvedBy || '', approvedAt: p.approvedAt || '', supersededReason: p.supersededReason || '' }
      return { ...normalized, contentHash: p.contentHash || planFingerprint(normalized) }
    })
  }

  async getPlan(planId: string): Promise<Plan | undefined> {
    const domain = await this.ready()
    const raw = domain.table('plans').get(planId) as Plan | undefined
    if (!raw) return undefined
    return (await this.listPlans(raw.taskId)).find(p => p.planId === planId)
  }

  private async putDecision(decision: TaskDecision): Promise<void> {
    const domain = await this.ready()
    await domain.table('task_decisions').put(decision.decisionId, decision)
  }

  async listDecisions(taskId: string): Promise<TaskDecision[]> {
    const domain = await this.ready()
    return [...domain.table('task_decisions').entries()].map(([, raw]) => raw as TaskDecision).filter(d => d.taskId === taskId)
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.decisionId).localeCompare(String(b.decisionId)))
  }

  private async putResult(result: TaskResult): Promise<void> {
    const domain = await this.ready()
    await domain.table('task_results').put(result.resultId, result)
  }

  async listResults(taskId: string): Promise<TaskResult[]> {
    const domain = await this.ready()
    return [...domain.table('task_results').entries()].map(([, raw]) => raw as TaskResult).filter(r => r.taskId === taskId)
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.resultId).localeCompare(String(b.resultId)))
  }

  /**
   * 兼容读取：v4 及更早版本把方案/结果正文只写在 task 投影里。
   * 不改写旧表；生成稳定的 legacy 读写投影，使归档详情与上下文工具能读到完整历史。
   */
  private async withLegacyArtifacts(task: Task, plans: Plan[], decisions: TaskDecision[], results: TaskResult[]): Promise<{ plans: Plan[]; results: TaskResult[]; decisions: TaskDecision[] }> {
    const now = NOW()
    const legacyPlan = legacyPlanFromTask(task, now)
    const planRows = plans.slice()
    if (legacyPlan) {
      const legacyHash = createHash('sha256').update(task.planMarkdown, 'utf8').digest('hex')
      const existing = planRows.find(p => p.planId === legacyPlan.planId)
        || planRows.find(p => task.planVersion && p.version === task.planVersion && (task.planMarkdown === p.steps || (p.contentHash || '') === legacyHash))
      if (!existing) planRows.push(this.normalizePlanRows([legacyPlan])[0])
    }
    const resultRows = results.slice()
    const legacyResult = legacyResultFromTask(task, now)
    if (legacyResult && !results.some(r => r.resultId === legacyResult.resultId || r.resultMarkdown === legacyResult.resultMarkdown)) {
      resultRows.push(legacyResult)
    }
    // 旧任务没有人工决定表：保持为空，由 UI/上下文明确说明“历史无独立决定记录”，不合成未发生的人工动作。
    return { plans: planRows, results: resultRows, decisions: decisions.slice() }
  }

  async listTasks(): Promise<Task[]> {
    const domain = await this.ready()
    return [...domain.table('tasks').entries()].map(([, t]) => this.withDerivedSessionOrigin(domain, t as Task))
  }

  /** 统一软归档：只置归档标记与原因，不删除任何历史记录。 */
  private async archiveTaskRecord(task: Task, reason: string, actor = 'system'): Promise<Task> {
    const domain = await this.ready()
    const now = NOW()
    const next: Task = { ...task, archivedAt: task.archivedAt || now, archivedReason: task.archivedReason || reason, updatedAt: now }
    await domain.table('tasks').put(task.taskId, next)
    await this.audit(actor, 'task.archived', task.ticketId, `归档任务 ${task.taskId}（${reason}）；方案/决定/结果只读保留`)
    return next
  }

  /** 归档任务禁止批准、打回、验收、重派、续接；重新做必须新建尝试。 */
  private assertTaskWritable(task: Task, actionLabel: string): void {
    if (task.archivedAt || task.status === 'DONE') {
      throw new TicketError('ticket/task-archived', `任务 ${task.taskId} 已归档，只读不可${actionLabel}；如需重新处理请新建尝试（旧归档仍保留）`)
    }
  }

  /**
   * 读取一个任务的完整只读档案：任务快照 + 方案全部版本 + 人工决定 + 结果历史 + 当前工单视图。
   * 归档后再同步/重置/移除工单，仍可凭 taskId 查到；旧数据通过兼容投影补齐。
   */
  async getTaskArchive(input: { taskId?: string; identifier?: string }): Promise<Record<string, unknown>> {
    const domain = await this.ready()
    const taskId = String(input.taskId ?? '').trim()
    const identifier = String(input.identifier ?? '').trim().toLowerCase()
    const tasks = await this.listTasks()
    const task = taskId ? tasks.find(t => t.taskId === taskId) : identifier ? tasks.find(t => String(t.identifier).toLowerCase() === identifier || String(t.title || '').toLowerCase().includes(identifier)) : undefined
    if (!task) throw new TicketError('ticket/task-not-found', `未找到任务${taskId ? ` ${taskId}` : identifier ? `（编号 ${identifier}）` : ''}`)
    const plans = await this.listPlans(task.taskId)
    const decisions = await this.listDecisions(task.taskId)
    const results = await this.listResults(task.taskId)
    const merged = await this.withLegacyArtifacts(task, plans, decisions, results)
    const rawTicket = domain.table('tickets').get(task.ticketId) as Ticket | undefined
    let ticket: Record<string, unknown> | null = null
    if (rawTicket) {
      try { ticket = (await this.getTicket(task.ticketId)) as unknown as Record<string, unknown> } catch { ticket = rawTicket as unknown as Record<string, unknown> }
    }
    return archiveViewOf({ task, plans: merged.plans, decisions: merged.decisions, results: merged.results, ticket })
  }

  /**
   * 模型只读上下文工具的服务面：越过归档/非归档均可读，但只读且绝不触发会话或远端调用。
   * 会话绑定由 tools.ts 校验；本方法允许 UI 按编号定位历史任务。
   */
  async readTaskContext(input: TaskContextInput): Promise<Record<string, unknown>> {
    const domain = await this.ready()
    const limitRaw = Number(input.limit)
    const limit = Number.isFinite(limitRaw) ? Math.max(200, Math.min(40000, Math.trunc(limitRaw))) : 8000
    const includeBody = input.includeBody !== false
    const view = String(input.view ?? 'overview')
    const taskId = String(input.taskId ?? '').trim()
    const identifier = String(input.identifier ?? '').trim().toLowerCase()
    const tasks = await this.listTasks()
    let task: Task | undefined
    if (taskId) task = tasks.find(t => t.taskId === taskId)
    if (!task && identifier) task = tasks.find(t => String(t.identifier).toLowerCase() === identifier) || tasks.find(t => String(t.title || '').toLowerCase().includes(identifier))
    if (!task) throw new TicketError('ticket/task-not-found', `未找到任务${taskId ? ` ${taskId}` : identifier ? `（编号 ${input.identifier}）` : '；请提供 taskId 或 identifier'}`)
    const plans = await this.listPlans(task.taskId)
    const decisions = await this.listDecisions(task.taskId)
    const results = await this.listResults(task.taskId)
    const merged = await this.withLegacyArtifacts(task, plans, decisions, results)
    const rawTicket = domain.table('tickets').get(task.ticketId) as Ticket | undefined
    let ticket: Record<string, unknown> | null = rawTicket ? rawTicket as unknown as Record<string, unknown> : null
    if (rawTicket && view === 'overview') {
      // 只回必要派生状态，不搬工单正文与附件。
      ticket = { ticketId: rawTicket.ticketId, executionStatus: rawTicket.executionStatus, remoteClosed: rawTicket.remoteClosed === true }
    }
    const planVersion = Number.isFinite(Number(input.planVersion)) && Number(input.planVersion) > 0 ? Math.trunc(Number(input.planVersion)) : undefined
    return projectContextView(view, { task, plans: merged.plans, decisions: merged.decisions, results: merged.results, ticket, includeBody, limit, planVersion })
  }

  async runningTaskCount(): Promise<number> {
    const domain = await this.ready()
    const dispatches = new Map([...domain.table('dispatches').entries()].map(([dispatchId, raw]) => [dispatchId, raw as Dispatch]))
    let running = 0
    for (const [, raw] of domain.table('tasks').entries()) {
      const task = raw as Task
      // 没有会话或任务已不属执行中状态，不占并发名额。
      if (!task.sessionId || !ACTIVE_TASK_STATUSES.has(task.status)) continue
      // 来源会话（含无显式 origin 的旧绑定）是用户已有会话，不是插件派单占用的执行位。
      if (task.sessionOrigin === 'attached') continue
      const current = task.dispatchId ? dispatches.get(task.dispatchId) : undefined
      if (!current || current.ticketId !== task.ticketId || current.sessionId !== task.sessionId) continue
      // 以当前派单的真实状态为准：已 failed / cancelled（例如重启中断）立即释放名额，
      // 不能因为任务投影还停在 PLANNING/IMPLEMENTING 就一直挡住建新会话。
      if (!ACTIVE_DISPATCH_STATUSES.has(current.status) || isAttachedDispatch(current)) continue
      running += 1
    }
    return running
  }

  /** 同步后为一条工单建 Task 并分诊（幂等：已存在则返回已有）。 */
  async ingestTask(ticketId: string): Promise<Task> {
    const ticket = await this.getTicket(ticketId)
    if (this.isTicketFinished(ticket)) {
      const existing = await this.closeTaskOf(ticketId, '星图事项已完成/关闭，跳过建任务')
      if (existing) return existing
      throw new TicketError('ticket/closed', `星图事项「${ticket.identifier}」已完成/关闭，跳过建任务`)
    }
    return this.getOrchestrator().ingest(ticketId)
  }

  /** LLM 兜底分诊：复用星图网关里的模型做一次轻量分类；失败返回 null 交给 fallbackTriage。 */
  private async llmTriage(input: { title: string; type?: string; myRole?: string }): Promise<{ track: import('./types.js').TaskTrack; reason: string } | null> {
    try {
      const llm = this.ctx.get('llm') as unknown as { prompt?: (text: string) => Promise<string> } | undefined
      if (!llm?.prompt) return null
      const prompt = `你是研发任务分诊路由器。判断下面星图工单应进入哪条轨道，只输出 JSON：{"track":"SIMPLE_AUTO"|"COMPLEX_PLAN"|"MANUAL_ONLY","reason":"一句话"}。\n标题：${input.title}\n类型：${input.type ?? ''}\n我的角色：${input.myRole ?? ''}`
      const raw = await llm.prompt(prompt)
      const m = /\{[\s\S]*\}/.exec(raw)
      if (!m) return null
      const parsed = JSON.parse(m[0]) as { track?: string; reason?: string }
      if (parsed.track !== 'SIMPLE_AUTO' && parsed.track !== 'COMPLEX_PLAN' && parsed.track !== 'MANUAL_ONLY') return null
      return { track: parsed.track, reason: parsed.reason ?? 'LLM' }
    } catch {
      return null
    }
  }

  /** 仅用于极端故障留痕：半成品会话无法停用时，作为未交接给任务的 accepted 派单保存，后续纠正会把它归档。 */
  private async recordUncommittedTaskSession(domain: OpenedDomain, _task: Task | undefined, info: { ticketId: string; cwd: string; workspaceId: string; dispatchId: string; requestId: string; sessionId: string; prompt: string; modelTarget: { provider: string; model: string } | undefined; preset: string | undefined }): Promise<void> {
    const now = NOW()
    await domain.table('dispatches').put(info.dispatchId, {
      dispatchId: info.dispatchId, ticketId: info.ticketId, attemptNo: (await this.listDispatches(info.ticketId)).length + 1,
      idempotencyKey: `${info.ticketId}#task-${info.dispatchId}`, sceneId: '', sceneName: '', workspaceId: info.workspaceId, cwd: info.cwd,
      sessionId: info.sessionId, agentPreset: info.preset ?? '', execProvider: info.modelTarget?.provider ?? '', execModel: info.modelTarget?.model ?? '',
      status: 'accepted', note: '半成品会话待清理', prompt: info.prompt, requestId: info.requestId, createdAt: now, acceptedAt: now, startedAt: '', heartbeatAt: '', endedAt: '',
      lastEventSeq: 0, failure: '首次派单失败，半成品会话待纠正清理', watchdogLevel: 'ok', watchdogMessage: '',
    } satisfies Dispatch)
    await this.audit('system', 'task.session-uncommitted', info.ticketId, `半成品会话 ${info.sessionId} 未能自动清理，已保留待纠正`, info.requestId)
  }

  /** 创建并投递一个轨道化执行会话（复用 v1 dispatch 的 sessionController 路径）。 */
  private async createTaskSession(request: { ticketId: string; sceneId?: string; cwd: string; workspaceId?: string; prompt: string; agentPreset?: string }): Promise<{ sessionId: string; dispatchId: string; runtime?: RuntimeSnapshot }> {
    const domain = await this.ready()
    const ticket = await this.getTicket(request.ticketId)
    const task = await this.getTask(request.ticketId)
    const sessionController = this.ctx.get('sessionController') as unknown as SessionControllerLike | undefined
    if (!sessionController) throw new TicketError('ticket/session-controller-unavailable', '当前 profile 没有会话控制器，无法创建执行会话')
    const sceneId = request.sceneId ?? task?.sceneId ?? ticket.sceneId
    const scene = sceneId ? domain.table('scenes').get(sceneId) as Scene | undefined : undefined
    // 必须先确认会话没有挂在别处，再生成模型校验与创建会话；保留运行时设置读取顺序。
    if (task) {
      if (task.archivedAt || task.status === 'DONE') throw new TicketError('ticket/task-archived', '该任务已归档，不能复用其会话；如需重新处理请新建尝试')
      const existing = (await this.listDispatches(ticket.ticketId)).find(d => ['pending', 'accepted', 'running', 'blocked', 'awaiting_review'].includes(d.status))
      if (task.sessionId || existing) {
        throw new TicketError('ticket/session-active', `任务已有未结束的派单 ${existing?.dispatchId || task.dispatchId || '—'}，不能重复创建会话`)
      }
    }
    const modelTarget = await this.prepareRuntimeModelTarget()
    const dispatchId = `dsp_${randomUUID().slice(0, 10)}`
    // 执行会话必须同时落回「工作空间」：只传 cwd 时会话不会挂到工作区树上，
    // 侧边栏里会掉进「未分组」，看起来就像跑错了地方，后续也找不到对应的文档/代码。
    const cwd = request.cwd ? path.resolve(request.cwd) : ''
    const registry = this.ctx.get('workspaceRegistry') as unknown as {
      resolveByPath?: (target: string) => Promise<{ id: string } | undefined>
    } | undefined
    let workspaceId = request.workspaceId || ''
    if (!workspaceId && cwd && registry?.resolveByPath) {
      const found = await registry.resolveByPath(cwd).catch(() => undefined)
      workspaceId = found?.id ?? ''
    }
    // 只能二选一：能解析到工作区就传 workspaceId（会话才会挂到那棵树上），否则退回 cwd。
    const preset = request.agentPreset || this.effectiveConfig.execAgentPreset || undefined
    let created: { sessionId: string; agentPreset?: string }
    try {
      created = await sessionController.create({
        ...(workspaceId ? { workspaceId } : { cwd: cwd || undefined }),
        agentPreset: preset,
      })
    } catch (error) {
      throw error
    }
    const requestId = `xt-${dispatchId}`
    let cleanup: string[] = []
    try {
      // 会话级固定模型，不改 DSH 全局默认；必须在首次投递前完成。
      this.applyRuntimeModelToSession(created.sessionId, modelTarget)
      await sessionController.prompt({ requestId, sessionId: created.sessionId, mode: 'queue', content: [{ type: 'text', text: request.prompt }] }, new AbortController().signal)
    } catch (error) {
      // 首次 prompt 没成功时不能留下一个已在后台跑、却不在任务上的孤儿会话：
      // 尝试取消并归档它；清不掉则作为仍未交接的 accepted 派单留痕，提示用户重试纠正（归档幂等）。
      cleanup.push('会话创建后派单未完成，正在清理半成品会话')
      try {
        const archive = this.ctx.get('workspaceRegistry') as unknown as { archiveSession?: (sessionId: string, options?: { stopActivity?: boolean }) => Promise<void> } | undefined
        if (!archive?.archiveSession) throw new Error('当前宿主不支持归档会话')
        if (sessionController.cancel) await sessionController.cancel({ sessionId: created.sessionId })
        await archive.archiveSession(created.sessionId, { stopActivity: true })
        cleanup.push('半成品会话已取消并归档')
      } catch (cleanupError) {
        cleanup.push(`半成品会话未能自动清理：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`)
        await this.recordUncommittedTaskSession(domain, task, { ticketId: ticket.ticketId, cwd, workspaceId, dispatchId, requestId, sessionId: created.sessionId, prompt: request.prompt, modelTarget, preset })
      }
      throw new TicketError('ticket/dispatch-create-failed', `创建执行会话失败：${error instanceof Error ? error.message : String(error)}${cleanup[cleanup.length - 1] === '半成品会话已取消并归档' ? '（半成品会话已清理）' : `（${cleanup[cleanup.length - 1]}；请稍后纠正派单以清理并重派）`}`)
    }
    const now = NOW()
    const record: Dispatch = {
      dispatchId,
      ticketId: ticket.ticketId,
      attemptNo: (await this.listDispatches(ticket.ticketId)).length + 1,
      idempotencyKey: `${ticket.ticketId}#task-${dispatchId}`,
      sceneId,
      sceneName: scene?.name ?? '',
      workspaceId,
      cwd: cwd || request.cwd,
      sessionId: created.sessionId,
      agentPreset: created.agentPreset ?? request.agentPreset ?? '',
      execProvider: modelTarget?.provider ?? '',
      execModel: modelTarget?.model ?? '',
      status: 'accepted',
      note: '',
      prompt: request.prompt,
      requestId,
      createdAt: now,
      acceptedAt: now,
      startedAt: '',
      heartbeatAt: '',
      endedAt: '',
      lastEventSeq: 0,
      failure: '',
      watchdogLevel: 'ok',
      watchdogMessage: '',
    }
    await domain.table('dispatches').put(dispatchId, record)
    await this.audit('system', 'task.session-created', ticket.ticketId, `轨道化会话 ${created.sessionId}${task ? `（任务 ${task.taskId}）` : ''}`, requestId)
    if (task?.dispatchId) {
      const old = domain.table('dispatches').get(task.dispatchId) as Dispatch | undefined
      if (old && (old.status === 'pending' || old.status === 'accepted' || old.status === 'running' || old.status === 'blocked')) {
        // 任何被新会话替代的旧尝试都作废，不能在重派后仍留着「看起来活跃」的旧派单。
        await domain.table('dispatches').put(old.dispatchId, {
          ...old, status: 'cancelled', endedAt: NOW(), failure: '被重新派发替代', watchdogLevel: 'ok', watchdogMessage: '',
        })
      }
    }
    // 优先记录宿主实际观察到的会话路由/推理强度；不可观察时返回已选路由配置，不伪造空值。
    const observed = this.observedAgentRuntime(created.sessionId)
    const runtime: RuntimeSnapshot = {
      provider: observed?.provider || modelTarget?.provider || runtimeSettingsOf(this.effectiveConfig).execProvider || '',
      model: observed?.model || modelTarget?.model || runtimeSettingsOf(this.effectiveConfig).execModel || '',
      preset: created.agentPreset ?? request.agentPreset ?? '',
      reasoningEffort: observed?.reasoningEffort || '',
    }
    return { sessionId: created.sessionId, dispatchId, runtime }
  }

  /**
   * 把已经在工作的来源会话自动绑定到任务：不新建会话、不发送 Prompt、不参与看门狗停滞判定。
   * 用于「会话先完成任务，再通过插件生成星图工单/任务」的场景。
   */
  async bindTaskSession(taskId: string, sessionId: string, actor = 'user'): Promise<Task> {
    return this.withTaskMutation(taskId, () => this.bindTaskSessionNow(taskId, sessionId, actor))
  }

  private async bindTaskSessionNow(taskId: string, sessionId: string, actor = 'user'): Promise<Task> {
    const sid = str(sessionId).trim()
    if (!sid) throw new TicketError('ticket/session-id-required', 'sessionId 不能为空')
    const domain = await this.ready()
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    if (task.archivedAt || task.status === 'DONE') throw new TicketError('ticket/task-archived', '任务已归档，不能再绑定或改绑会话')
    const ticket = await this.getTicket(task.ticketId)
    const existingDispatches = await this.listDispatches(task.ticketId)
    const activeStatuses = ['pending', 'accepted', 'running', 'blocked', 'awaiting_review']
    const currentDispatch = task.dispatchId ? domain.table('dispatches').get(task.dispatchId) as Dispatch | undefined : undefined
    const currentActive = Boolean(currentDispatch && currentDispatch.sessionId === task.sessionId && activeStatuses.includes(currentDispatch.status))
    if (task.sessionId === sid && currentDispatch && currentDispatch.sessionId === sid && !['cancelled', 'failed'].includes(currentDispatch.status)) {
      return { ...task, sessionOrigin: task.sessionOrigin || currentDispatch.origin || 'dispatch' }
    }
    const staleSessionId = task.sessionId && task.sessionId !== sid && !currentActive ? task.sessionId : ''
    if (task.sessionId && task.sessionId !== sid && currentActive) {
      throw new TicketError('ticket/session-active', `任务已绑定会话 ${task.sessionId}（派单 ${currentDispatch?.dispatchId || task.dispatchId || '—'} 仍在进行中），不能自动改绑到 ${sid}；请先暂停或纠正派单`)
    }
    const active = existingDispatches.find(d => activeStatuses.includes(d.status))
    if (active) {
      if (active.sessionId === sid) {
        if (task.sessionId !== sid || task.dispatchId !== active.dispatchId) {
          const adopted: Task = {
            ...task,
            sessionId: sid,
            dispatchId: active.dispatchId,
            sessionOrigin: task.sessionOrigin || active.origin || 'attached',
            updatedAt: NOW(),
          }
          await domain.table('tasks').update(task.taskId, () => adopted)
          return adopted
        }
        return task
      }
      throw new TicketError('ticket/session-active', `任务已有未结束的派单 ${active.dispatchId}（会话 ${active.sessionId}），不能绑定到 ${sid}；请先暂停或纠正派单`)
    }
    const now = NOW()
    const dispatchId = `dsp_${randomUUID().slice(0, 10)}`
    const scene = task.sceneId ? domain.table('scenes').get(task.sceneId) as Scene | undefined : undefined
    const observed = this.observedAgentRuntime(sid)
    const dispatch: Dispatch = {
      dispatchId,
      ticketId: task.ticketId,
      attemptNo: existingDispatches.length + 1,
      idempotencyKey: `${task.ticketId}#attached-${sid}`,
      sceneId: task.sceneId,
      sceneName: scene?.name ?? '',
      workspaceId: scene?.workspaceId ?? '',
      cwd: scene?.cwd ?? task.workspacePath ?? '',
      sessionId: sid,
      agentPreset: '',
      execProvider: observed?.provider ?? '',
      execModel: observed?.model ?? '',
      status: 'running',
      note: '来源会话绑定（复用原会话，不新建执行会话）',
      prompt: '',
      requestId: '',
      createdAt: now,
      acceptedAt: now,
      startedAt: now,
      heartbeatAt: now,
      endedAt: '',
      lastEventSeq: 0,
      failure: '',
      watchdogLevel: 'ok',
      watchdogMessage: '',
      origin: 'attached',
    }
    await domain.table('dispatches').put(dispatchId, dispatch)
    // 只要还没有进入运行/待验收终态，手动绑定或补绑已有会话后都视为重新进入执行中；
    // 尤其是 FAILED/BLOCKED 任务绑定可用会话后不应继续挂在异常分组。
    const keepStatus = ['AUTO_RUNNING', 'IMPLEMENTING', 'WAIT_REVIEW', 'DONE']
    const nextStatus = keepStatus.includes(task.status)
      ? task.status
      : (task.track === 'SIMPLE_AUTO' ? 'AUTO_RUNNING' : 'IMPLEMENTING')
    const next: Task = {
      ...task,
      status: nextStatus,
      sessionId: sid,
      dispatchId,
      sessionOrigin: 'attached',
      workspacePath: task.workspacePath || scene?.cwd || '',
      runtimeProvider: task.runtimeProvider || observed?.provider || '',
      runtimeModel: task.runtimeModel || observed?.model || '',
      updatedAt: now,
    }
    await domain.table('tasks').update(task.taskId, () => next)
    if (ticket.executionStatus !== '已完成') {
      const to = checkTransition('start', ticket.executionStatus)
      if (to.ok) {
        await domain.table('tickets').update(ticket.ticketId, raw => ({
          ...(raw as Ticket),
          executionStatus: to.to,
          localRevision: (raw as Ticket).localRevision + 1,
          updatedAt: now,
        }))
      }
    }
    await this.audit(actor, 'task.session-bound', task.ticketId, `${staleSessionId ? `原已失效会话 ${staleSessionId} 已释放；` : ''}来源会话 ${sid} 已绑定到任务 ${task.taskId}（${nextStatus}），不新建执行会话；派单记录 ${dispatchId}`)
    return next
  }

  /** 复杂任务 Plan 阶段交卷（submit_modification_plan）。 */
  async submitPlan(taskId: string, submission: PlanSubmission, sessionId?: string): Promise<Task> {
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    this.assertTaskWritable(task, '提交方案')
    await this.assertTaskSession(task)
    if (sessionId !== undefined && sessionId !== task.sessionId) throw new TicketError('ticket/session-mismatch', '旧会话无权提交本任务的方案，请以最新派单为准')
    return this.getOrchestrator().submitPlan(task, submission)
  }

  /** 简单轨/实施完成交卷（submit_task_result）。 */
  async submitResult(taskId: string, result: ResultSubmission | string, sessionId?: string): Promise<Task> {
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    this.assertTaskWritable(task, '提交结果')
    await this.assertTaskSession(task)
    if (sessionId !== undefined && sessionId !== task.sessionId) throw new TicketError('ticket/session-mismatch', '旧会话无权提交本任务的结果，请以最新派单为准')
    return this.getOrchestrator().submitResult(task, result)
  }

  /** 人工批准方案。 */
  async approveTask(taskId: string, feedback = ''): Promise<Task> {
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    this.assertTaskWritable(task, '批准方案')
    await this.assertTaskSession(task)
    return this.getOrchestrator().approve(task, feedback)
  }

  /** 人工打回重新调研。 */
  async reviseTask(taskId: string, feedback: string): Promise<Task> {
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    this.assertTaskWritable(task, '打回方案')
    await this.assertTaskSession(task)
    return this.getOrchestrator().revise(task, feedback)
  }

  /** 人工验收通过。 */
  async acceptTask(taskId: string): Promise<Task> {
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    this.assertTaskWritable(task, '验收')
    await this.assertTaskSession(task)
    return this.getOrchestrator().accept(task)
  }

  /** 确认当前任务的 sessionId 仍对应最新且未作废的派单，防止批准/打回/验收误发给旧会话。 */
  private async assertTaskSession(task: Task): Promise<void> {
    if (!task.sessionId) throw new TicketError('ticket/no-session', '任务没有可用的执行会话，请重新派单')
    const dispatch = task.dispatchId ? await this.getDispatch(task.dispatchId) : undefined
    if (!dispatch || dispatch.sessionId !== task.sessionId || dispatch.status === 'cancelled' || dispatch.status === 'failed') {
      throw new TicketError('ticket/session-retired', '当前任务会话已作废或不属于最新派单，请重新派单后再操作')
    }
  }

  /** 切换工作空间（re-assign）。 */
  async reassignTask(taskId: string, sceneId: string): Promise<Task> {
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    if (task.sessionId || task.dispatchId) {
      // 已派过会话的任务切换空间必须走完整纠正，不能只清空 task 指针把旧会话留在外面继续跑。
      const result = await this.correctTaskDispatch(taskId, { sceneId, redispatch: false, reason: '切换工作空间前先停用旧会话' })
      return result.task
    }
    return this.getOrchestrator().reassign(task, sceneId)
  }

  /** 读取项目记忆（供编排器 Plan 阶段注入）。 */
  async loadProjectMemory(projectRoot: string): Promise<{ index: string; recent: string; agents: string }> {
    return loadMemory(projectRoot)
  }

  /** 触发一条任务派发执行：解析场景 cwd + 项目记忆 + 项目根，交给编排器。 */
  async dispatchTask(taskId: string, opts: { force?: boolean } = {}): Promise<Task> {
    return this.withTaskMutation(taskId, () => this.dispatchTaskNow(taskId, opts || {}))
  }

  private async dispatchTaskNow(taskId: string, opts: { force?: boolean } = {}): Promise<Task> {
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    this.assertTaskWritable(task, '重新派发')
    // 一个任务同一时刻只能有一个执行会话；旧会话未纠正/停用时不允许再叠一个。
    const prior = await this.listDispatches(task.ticketId)
    const blocking = prior.find(d => ['pending', 'accepted', 'running', 'blocked', 'awaiting_review'].includes(d.status))
    if (task.sessionId || blocking) {
      const existing = (task.dispatchId ? prior.find(d => d.dispatchId === task.dispatchId) : undefined) || blocking
      throw new TicketError('ticket/session-active', `任务已有未结束的派单 ${existing?.dispatchId || task.dispatchId || '—'}（${existing?.status ?? '未知'}，会话 ${task.sessionId || existing?.sessionId || '—'}）。请先纠正派单或暂停，停止并归档旧会话后再重派`)
    }
    if (task.status === 'MANUAL_ONLY' || task.track === 'MANUAL_ONLY') {
      throw new TicketError('ticket/task-not-dispatchable', '该任务为人工跟进轨道，不创建执行会话')
    }
    const ticket = await this.getTicket(task.ticketId)
    // 星图侧已结束的工单不派会话（手动派发也一样，避免把关闭的事项重新跑一遍）。
    if (this.isTicketFinished(ticket)) {
      await this.closeTaskOf(task.ticketId, '派单前发现星图事项已完成/关闭')
      throw new TicketError('ticket/closed', `星图事项「${ticket.identifier}」已完成/关闭，不需要再执行`)
    }
    const scene = task.sceneId
      ? (await this.ready()).table('scenes').get(task.sceneId) as Scene | undefined
      : undefined
    // 场景级闸门：没开「自动执行」的场景只同步、只分诊，不派会话。
    // force 只给人工点「手动派发这一条」用，不受开关限制（用于单条验证流程）。
    if (!opts.force && scene?.autoDispatch !== true) return task
    const cwd = scene?.cwd ? path.resolve(scene.cwd) : ''
    if (opts.force && scene && !cwd && !scene.workspaceId) {
      throw new TicketError('ticket/scene-not-found', '目标场景缺少可用的工作目录与工作空间，无法派单')
    }
    // 项目根：优先取场景 cwd 的父级（项目模板根），否则回落到 config 映射，再回落 cwd。
    const mappedRoot = this.effectiveConfig.projectSceneMap[task.projectName] ?? ''
    const projectRoot = mappedRoot || cwd || ''
    const memoryContext = await this.loadProjectMemory(projectRoot)
    const next = await this.getOrchestrator().dispatch(task, {
      title: ticket.title,
      cwd,
      workspaceId: scene?.workspaceId || undefined,
      projectRoot,
      memoryContext,
      detail: ticket.detail,
    })
    if (next.sessionId) {
      const domain = await this.ready()
      const latestTicket = domain.table('tickets').get(ticket.ticketId) as Ticket | undefined
      if (latestTicket && latestTicket.executionStatus === '待派单') {
        const to = assertTransition(latestTicket, 'dispatch')
        await domain.table('tickets').update(ticket.ticketId, raw => ({
          ...(raw as Ticket), executionStatus: to, localRevision: (raw as Ticket).localRevision + 1, updatedAt: NOW(),
        }))
      }
    }
    if (opts.force) {
      await this.audit('user', 'task.dispatched-manually', task.ticketId, next.sessionId ? `手动派发 ${next.sessionId}` : '未派发（并发已满或不可执行）')
    }
    return next
  }

  /**
   * 暂停执行：停掉执行会话里正在跑的轮次，任务退回「排队中」。
   * 用于发现会话跑错工作区 / 跑偏了的时候，先止血再处理，不会留下一个还在后台烧 token 的会话。
   */
  async pauseTask(taskId: string): Promise<Task> {
    return this.withTaskMutation(taskId, () => this.pauseTaskNow(taskId))
  }

  private async pauseTaskNow(taskId: string): Promise<Task> {
    const domain = await this.ready()
    const task = await this.getTaskById(taskId)
    if (!task) throw new TicketError('ticket/task-not-found', '任务不存在')
    this.assertTaskWritable(task, '暂停或重排')
    const oldSessionId = task.sessionId
    const currentDispatch = task.dispatchId ? domain.table('dispatches').get(task.dispatchId) as Dispatch | undefined : undefined
    const attached = task.sessionOrigin === 'attached' || (currentDispatch ? isAttachedDispatch(currentDispatch) : false)
    if (oldSessionId && !attached) {
      const sessionController = this.ctx.get('sessionController') as unknown as {
        cancel?: (request: { sessionId: string }) => unknown
      } | undefined
      try {
        if (sessionController?.cancel) await sessionController.cancel({ sessionId: oldSessionId })
      } catch {
        // 会话可能早就结束了，取消失败不影响状态回退。
      }
    }
    const now = NOW()
    if (task.dispatchId) {
      const dispatch = domain.table('dispatches').get(task.dispatchId) as Dispatch | undefined
      if (dispatch && (dispatch.status === 'pending' || dispatch.status === 'accepted' || dispatch.status === 'running' || dispatch.status === 'blocked' || dispatch.status === 'awaiting_review')) {
        await domain.table('dispatches').put(dispatch.dispatchId, {
          ...dispatch, status: 'cancelled', endedAt: now, failure: attached ? '用户解除来源会话绑定' : '用户暂停任务', watchdogLevel: 'ok', watchdogMessage: '',
        })
      }
    }
    // 取消后摘除旧任务会话引用，避免恢复调度时同时看到旧 sessionId 与新会话。
    const next: Task = { ...task, status: 'QUEUED', sessionId: '', dispatchId: '', sessionOrigin: '', updatedAt: now }
    await domain.table('tasks').update(task.taskId, () => next)
    const ticket = domain.table('tickets').get(task.ticketId) as Ticket | undefined
    if (ticket && ticket.executionStatus !== '待派单' && ticket.executionStatus !== '已完成') {
      const back = checkTransition('cancelDispatch', ticket.executionStatus)
      if (back.ok) {
        await domain.table('tickets').update(ticket.ticketId, raw => ({
          ...(raw as Ticket), executionStatus: back.to, localRevision: (raw as Ticket).localRevision + 1, updatedAt: now,
        }))
      }
    }
    await this.audit('user', 'task.paused', task.ticketId, attached ? `${task.identifier} 已解除来源会话绑定，退回排队中（未取消来源会话）` : `${task.identifier} 暂停执行，退回排队中`)
    return next
  }

  /** 同步后自动建任务 + 分诊（含自动派发，autoTrackEnabled 时）。 */
  async autoIngestAfterSync(ticketId: string): Promise<Task> {
    const ticket = await this.getTicket(ticketId)
    // 星图侧已经完成/关闭的事项不再建任务，也不派会话；已有任务直接收尾。
    if (this.isTicketFinished(ticket)) {
      const finished = await this.closeTaskOf(ticketId, '星图事项已完成/关闭，跳过建任务')
      if (finished) return finished
      throw new TicketError('ticket/closed', '星图事项已完成/关闭，跳过建任务')
    }
    let task = await this.ingestTask(ticketId)
    // 负责人非我的任务不得随同步自动进入执行态或自动派发会话：
    // 没有会话时统一退回「待执行」，把是否发起/绑定会话的决定留给人工。
    if (ticket.myRole !== 'head' && !task.sessionId
      && ['SYNCED', 'TRIAGING', 'PLANNING', 'AUTO_RUNNING', 'IMPLEMENTING'].includes(task.status)) {
      const domain = await this.ready()
      task = { ...task, status: 'QUEUED', updatedAt: NOW() }
      await domain.table('tasks').put(task.taskId, task)
    }
    if (this.effectiveConfig.autoTrackEnabled && ticket.myRole === 'head'
      && task.track !== 'MANUAL_ONLY' && !task.sessionId) {
      try {
        return await this.dispatchTask(task.taskId)
      } catch (error) {
        await this.audit('system', 'task.dispatch-failed', ticketId, error instanceof Error ? error.message : String(error))
        return task
      }
    }
    return task
  }

  /** 星图侧是否已经结束：远程关单，或本地执行状态已是「已完成」。 */
  private isTicketFinished(ticket: Ticket): boolean {
    return ticket.remoteClosed === true || ticket.executionStatus === '已完成'
  }

  /** 把一条工单对应的活跃任务收尾成「已完成」，避免关闭的工单还挂在待办里。 */
  private async closeTaskOf(ticketId: string, reason: string): Promise<Task | undefined> {
    const task = await this.getTask(ticketId)
    if (!task) return undefined
    if (task.status === 'DONE' || task.status === 'MANUAL_ONLY') return task
    const domain = await this.ready()
    const now = NOW()
    // 同步侧关闭属于“远程已关闭”而不是本地验收：保留方案/结果历史，明确原因。
    const existing = [...domain.table('plans').entries()].map(([, raw]) => raw as Plan).filter(p => p.taskId === task.taskId)
    if (task.planMarkdown?.trim() && !existing.length) {
      const legacy = legacyPlanFromTask(task, now)
      if (legacy) await domain.table('plans').put(legacy.planId, this.normalizePlanRows([legacy])[0])
    }
    const existingResults = [...domain.table('task_results').entries()].map(([, raw]) => raw as TaskResult).filter(r => r.taskId === task.taskId)
    if (task.resultSummary?.trim()) {
      const legacyResult = legacyResultFromTask(task, now)
      if (legacyResult && !existingResults.some(r => r.resultId === legacyResult.resultId || r.resultMarkdown === legacyResult.resultMarkdown)) {
        await domain.table('task_results').put(legacyResult.resultId, legacyResult)
      }
    }
    const next: Task = { ...task, status: 'DONE', archivedAt: task.archivedAt || now, archivedReason: task.archivedReason || reason, updatedAt: now }
    await domain.table('tasks').update(task.taskId, () => next)
    await this.audit('system', 'task.closed-by-sync', ticketId, reason)
    return next
  }

  /** 兜底对账：凡是星图已完成/关闭的工单，都不该留着活跃任务；传 environmentId 时只对账该环境。 */
  private async reconcileFinishedTasks(environmentId = ''): Promise<number> {
    const domain = await this.ready()
    let closed = 0
    for (const [ticketId] of domain.table('tickets').entries()) {
      const ticket = domain.table('tickets').get(ticketId) as Ticket | undefined
      if (!ticket || !this.isTicketFinished(ticket)) continue
      if (environmentId && ticket.environmentId !== environmentId) continue
      const task = await this.getTask(ticketId)
      if (!task || task.status === 'DONE' || task.status === 'MANUAL_ONLY') continue
      await this.closeTaskOf(ticketId, '对账：星图事项已完成/关闭')
      closed += 1
    }
    return closed
  }

  // ---------- 定时同步 ----------

  /**
   * 幂等确保只存在一份每日同步任务；关闭开关时撤销已登记的任务。
   * 只在插件启动与设置变更时调用，页面读取状态不会触发写入。
   */
  async ensureSchedule(): Promise<{ scheduleId: string; enabled: boolean }> {
    const domain = await this.ready()
    const schedule = this.ctx.get('schedule') as unknown as ScheduleLike | undefined
    const current = domain.global.get()
    const forget = async () => {
      const latest = domain.global.get()
      if (latest.scheduleId) await domain.global.set({ ...latest, scheduleId: '' })
    }
    if (!this.effectiveConfig.dailySyncEnabled) {
      if (schedule && current.scheduleId) {
        await schedule.edit?.({ id: current.scheduleId, action: 'delete' }).catch(() => undefined)
      }
      await forget()
      return { scheduleId: '', enabled: false }
    }
    if (!schedule) return { scheduleId: current.scheduleId, enabled: true }
    if (current.scheduleId) {
      // view 的未命中分支返回 { id, code: 'schedule_not_found' }，也必须视为已不存在。
      const alive = await schedule.view({ id: current.scheduleId }).catch(() => undefined)
      if (alive && typeof alive === 'object' && !('code' in alive)) return { scheduleId: current.scheduleId, enabled: true }
      await forget()
    }
    const created = await schedule.create({
      title: '星图工单每日同步',
      prompt: '请调用 xingtu_ticket_sync 工具（kind=daily）执行今天的星图工单同步，然后用一句话汇报新增、变更、关闭和失败数量。',
      timing: { kind: 'daily', daily: { time: `${this.effectiveConfig.dailySyncTime}:00`, time_zone: this.effectiveConfig.timeZone } },
      target: { kind: 'new_once' },
    })
    await domain.global.set({ ...domain.global.get(), scheduleId: created.id })
    await this.audit('system', 'schedule.ensured', '', created.id)
    return { scheduleId: created.id, enabled: true }
  }
}

export { PRIORITIES, STATUS_CN, TYPE_CN, XingtuError }
