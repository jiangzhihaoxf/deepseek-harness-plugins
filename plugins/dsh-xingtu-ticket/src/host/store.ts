import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

const iso = z.string()
const str = z.string()

const attachmentSchema = z.object({
  annexId: str,
  fileId: str.default(''),
  name: str.default(''),
  size: z.number().default(0),
  md5: str.default(''),
  path: str.default(''),
  remoteTime: str.default(''),
  syncedAt: str.default(''),
  changedAt: str.default(''),
})

export const ticketSchema = z.object({
  ticketId: str,
  environmentId: str,
  itemId: str,
  identifier: str,
  projectId: str,
  projectName: str,
  moduleName: str.default(''),
  versionName: str.default(''),
  type: str.default(''),
  title: str.default(''),
  detail: str.default(''),
  creator: str.default(''),
  head: str.default(''),
  headName: str.default(''),
  testHead: str.default(''),
  members: z.array(str).default([]),
  remotePriority: str.default(''),
  localPriority: z.enum(['P0', 'P1', 'P2', 'P3']).default('P2'),
  severity: str.default(''),
  processStatus: str.default(''),
  closeStatus: z.number().default(0),
  completeRate: z.number().default(0),
  remoteClosed: z.boolean().default(false),
  sceneId: str.default(''),
  executionStatus: z.enum(['待派单', '执行中', '待授权', '待验收', '异常', '已完成']).default('待派单'),
  plannedStartAt: str.default(''),
  plannedEndAt: str.default(''),
  createTime: str.default(''),
  remoteHours: z.number().default(0),
  localHours: z.number().default(0),
  responseDraft: str.default(''),
  responses: z.array(str).default([]),
  result: z.unknown().optional(),
  myRole: z.enum(['head', 'testHead', 'member', 'none']).default('none'),
  source: z.enum(['sync', 'manual']).default('sync'),
  syncState: z.enum(['new', 'changed', 'synced', 'read']).default('synced'),
  remoteVersion: str.default(''),
  localRevision: z.number().default(0),
  createdAt: iso,
  updatedAt: iso,
  lastSyncAt: iso.default(''),
  lastRefreshAt: str.default(''),
  hoursDate: str.default(''),
  attachments: z.array(attachmentSchema).default([]),
  remoteUpdateTime: str.default(''),
})

export const dispatchSchema = z.object({
  dispatchId: str,
  ticketId: str,
  attemptNo: z.number(),
  idempotencyKey: str,
  sceneId: str,
  sceneName: str.default(''),
  workspaceId: str.default(''),
  cwd: str.default(''),
  sessionId: str.default(''),
  agentPreset: str.default(''),
  execProvider: str.default(''),
  execModel: str.default(''),
  status: z.enum(['pending', 'accepted', 'running', 'blocked', 'awaiting_review', 'failed', 'cancelled']),
  note: str.default(''),
  prompt: str.default(''),
  requestId: str.default(''),
  createdAt: iso,
  acceptedAt: str.default(''),
  startedAt: str.default(''),
  heartbeatAt: str.default(''),
  endedAt: str.default(''),
  lastEventSeq: z.number().default(0),
  result: z.unknown().optional(),
  failure: str.default(''),
  watchdogLevel: z.enum(['ok', 'unaccepted', 'stall', 'timeout', 'interrupted']).default('ok'),
  watchdogMessage: str.default(''),
})

export const sceneSchema = z.object({
  sceneId: str,
  name: str,
  workspaceId: str.default(''),
  cwd: str.default(''),
  defaultPreset: str.default(''),
  // 场景级自动执行开关：默认关闭，只同步不派单；需要人工在配置台打开。
  autoDispatch: z.boolean().default(false),
  createdAt: iso,
  updatedAt: iso,
})

export const ruleSchema = z.object({
  ruleId: str,
  kind: z.enum(['item', 'module', 'version', 'project']),
  match: str,
  sceneId: str,
  position: z.number().default(0),
})

export const environmentSchema = z.object({
  environmentId: str,
  name: str,
  baseUrl: str,
  account: str,
  credentialRef: str,
  enabled: z.boolean().default(true),
  createdAt: iso,
  updatedAt: iso,
})

export const syncRunSchema = z.object({
  runId: str,
  environmentId: str,
  kind: z.enum(['daily', 'manual', 'full']),
  status: z.enum(['running', 'ok', 'partial', 'failed']),
  startedAt: iso,
  finishedAt: str.default(''),
  added: z.number().default(0),
  changed: z.number().default(0),
  closed: z.number().default(0),
  removed: z.number().default(0),
  failed: z.number().default(0),
  errors: z.array(str).default([]),
  memberCheck: z.enum(['ok', 'unavailable']).default('ok'),
})

export const auditSchema = z.object({
  seq: z.number(),
  time: iso,
  actor: str,
  action: str,
  ticketId: str.default(''),
  detail: str.default(''),
  requestId: str.default(''),
})

export const hoursDaySchema = z.object({
  date: str,
  fetchedAt: str,
  total: z.number().default(0),
  entries: z.array(z.object({
    jobId: str,
    jobName: str.default(''),
    projectId: str.default(''),
    projectVersionId: str.default(''),
    times: z.number().default(0),
  })).default([]),
})

export const focusItemSchema = z.object({
  ticketId: str,
  identifier: str.default(''),
  title: str.default(''),
  rank: z.number().default(0),
  reason: str.default(''),
  nextAction: z.enum(['dispatch', 'accept', 'publish', 'hours', 'watch', 'auth']).default('watch'),
  estimateMinutes: z.number().default(30),
})

export const focusPlanSchema = z.object({
  planId: str,
  createdAt: iso,
  model: str.default('rules'),
  items: z.array(focusItemSchema).default([]),
})

export const taskSchema = z.object({
  taskId: str,
  ticketId: str,
  identifier: str.default(''),
  projectName: str.default(''),
  track: z.enum(['SIMPLE_AUTO', 'COMPLEX_PLAN', 'MANUAL_ONLY']).default('MANUAL_ONLY'),
  status: z.enum(['SYNCED', 'TRIAGING', 'QUEUED', 'AUTO_RUNNING', 'PLANNING', 'WAIT_PLAN', 'IMPLEMENTING', 'WAIT_REVIEW', 'DONE', 'MANUAL_ONLY', 'FAILED', 'BLOCKED']).default('SYNCED'),
  sceneId: str.default(''),
  sessionId: str.default(''),
  dispatchId: str.default(''),
  planMarkdown: str.default(''),
  resultSummary: str.default(''),
  planId: str.default(''),
  planVersion: z.number().default(0),
  approvalFeedback: str.default(''),
  resultId: str.default(''),
  resultOutcome: z.enum(['COMPLETED', 'BLOCKED', 'FAILED']).default('COMPLETED'),
  changedFiles: z.array(str).default([]),
  verification: z.array(str).default([]),
  archivedAt: str.default(''),
  archivedReason: str.default(''),
  acceptedAt: str.default(''),
  acceptedBy: str.default(''),
  runtimeProvider: str.default(''),
  runtimeModel: str.default(''),
  runtimePreset: str.default(''),
  runtimeReasoningEffort: str.default(''),
  triageReason: str.default(''),
  createdAt: iso,
  updatedAt: iso,
})

const evidenceSchema = z.object({
  target: str.default(''),
  location: str.default(''),
  finding: str.default(''),
})

export const planSchema = z.object({
  planId: str,
  taskId: str,
  version: z.number().default(1),
  xingtuId: str.default(''),
  title: str.default(''),
  projectName: str.default(''),
  workspacePath: str.default(''),
  summary: str.default(''),
  evidence: z.array(evidenceSchema).default([]),
  affectedFiles: z.array(str).default([]),
  steps: str.default(''),
  verificationSteps: z.array(str).default([]),
  risks: str.default(''),
  status: z.enum(['pending', 'approved', 'revised', 'superseded']).default('pending'),
  contentHash: str.default(''),
  createdBySessionId: str.default(''),
  approvalFeedback: str.default(''),
  approvedBy: str.default(''),
  approvedAt: str.default(''),
  supersededReason: str.default(''),
  createdAt: iso,
  updatedAt: iso,
})

export const taskDecisionSchema = z.object({
  decisionId: str,
  taskId: str,
  planId: str.default(''),
  planVersion: z.number().default(0),
  planHash: str.default(''),
  action: z.enum(['approved', 'revised', 'accepted', 'rejected']),
  feedback: str.default(''),
  actor: str.default(''),
  sessionId: str.default(''),
  dispatchId: str.default(''),
  cacheStrategy: z.enum(['hot_append', 'cold_recovered']).optional(),
  createdAt: iso,
})

export const taskResultSchema = z.object({
  resultId: str,
  taskId: str,
  planId: str.default(''),
  planVersion: z.number().default(0),
  planHash: str.default(''),
  outcome: z.enum(['COMPLETED', 'BLOCKED', 'FAILED']).default('COMPLETED'),
  resultMarkdown: str.default(''),
  changedFiles: z.array(str).default([]),
  verification: z.array(str).default([]),
  actor: str.default(''),
  sessionId: str.default(''),
  dispatchId: str.default(''),
  createdAt: iso,
})

/**
 * 运行时可调的「执行子模型」参数（单行 settingsId='execution'）。
 * 这是本插件自己的持久化覆盖层，优先于 cordis.patch.yml 的启动值；
 * 不保存凭据，也不包含自动派发/分诊兜底等策略开关。
 */
export const runtimeSettingsSchema = z.object({
  settingsId: str,
  execProvider: str.default(''),
  execModel: str.default(''),
  execAgentPreset: str.default(''),
  defaultAgentPreset: str.default(''),
  maxConcurrent: z.number().int().min(1).max(8),
  acceptTimeoutMinutes: z.number().int().min(1).max(1440),
  stallMinutes: z.number().int().min(1).max(1440),
  timeoutMinutes: z.number().int().min(5).max(10080),
  updatedAt: iso,
})

export const globalSchema = z.object({ auditSeq: z.number(), scheduleId: z.string() })

/**
 * 插件的本地工单域。每张表都是值 schema 表（键为普通字符串），
 * 与 ctx.storageDomain.open() 的 DomainSpec 契约一致。
 */
export const ticketDomain = defineDomain({
  name: 'xingtu_ticket',
  // v4：新增任务决定/结果表与任务归档、方案版本字段；旧 v1–v3 记录靠 schema 默认值与读取投影兼容。
  version: 4,
  compatibleVersions: [1, 2, 3],
  tables: {
    tickets: domainTable(ticketSchema),
    dispatches: domainTable(dispatchSchema),
    scenes: domainTable(sceneSchema),
    rules: domainTable(ruleSchema),
    environments: domainTable(environmentSchema),
    sync_runs: domainTable(syncRunSchema),
    audit: domainTable(auditSchema),
    hours_days: domainTable(hoursDaySchema),
    focus_plans: domainTable(focusPlanSchema),
    tasks: domainTable(taskSchema),
    plans: domainTable(planSchema),
    task_decisions: domainTable(taskDecisionSchema),
    task_results: domainTable(taskResultSchema),
    runtime_settings: domainTable(runtimeSettingsSchema),
  },
  global: { schema: globalSchema, initial: { auditSeq: 0, scheduleId: '' } },
})

export type TicketDomainSpec = typeof ticketDomain
