// 任务产物纯函数：结构化方案/证据/验证的规范化、内容指纹、Markdown 投影与上下文包。
// 无 IO、无宿主依赖，便于冒烟测试与前后端复用。
import { createHash } from 'node:crypto'
import type { Plan, PlanEvidence, ResultOutcome, Task, TaskContextInput, TaskDecision, TaskResult } from './types.js'

export type EvidenceInput = Array<{ target?: unknown; location?: unknown; finding?: unknown }>

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim()
}

/** 允许数组或单个字符串；去除空项与重复项，保留顺序。 */
export function normalizeStringList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : (typeof value === 'string' ? [value] : [])
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const normalized = text(typeof item === 'object' && item !== null ? (item as { path?: unknown; file?: unknown }).path ?? (item as { file?: unknown }).file : item)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
  }
  return out
}

/** evidence 接受结构化数组，或 JSON 字符串（兼容模型偶发把数组序列化为字符串）。 */
export function normalizeEvidence(value: unknown): PlanEvidence[] {
  let raw: unknown = value
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return []
    try {
      raw = JSON.parse(trimmed)
    } catch {
      raw = trimmed.split(/\r?\n/).filter(Boolean).map(line => ({ finding: line }))
    }
  }
  const list: unknown[] = Array.isArray(raw) ? raw : (raw ? [raw] : [])
  const out: PlanEvidence[] = []
  for (const item of list) {
    if (typeof item === 'string') {
      const finding = item.trim()
      if (finding) out.push({ target: '', location: '', finding })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const target = text(obj.target ?? obj.file ?? obj.path)
    const location = text(obj.location ?? obj.lines ?? obj.symbol)
    const finding = text(obj.finding ?? obj.note ?? obj.description)
    if (!target && !location && !finding) continue
    out.push({ target, location, finding })
  }
  return out
}

/** steps/risks 在旧接口里是 Markdown 字符串；统一保留原文并通过列表规范化用于渲染。 */
export function normalizeSteps(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map((item, index) => `${index + 1}. ${text(item)}`).filter(line => !/^\d+\.\s*$/.test(line)).join('\n')
  return text(value)
}

const FINGERPRINT_FIELDS = ['summary', 'evidence', 'affectedFiles', 'steps', 'verificationSteps', 'risks'] as const

/** 仅对方案实质内容取指纹；审批/验收可验证“决定针对的是哪一版内容”。 */
export function planFingerprint(plan: Pick<Plan, 'summary' | 'evidence' | 'affectedFiles' | 'steps' | 'verificationSteps' | 'risks'>): string {
  const material: Record<string, unknown> = {
    summary: plan.summary,
    evidence: plan.evidence ?? [],
    affectedFiles: plan.affectedFiles,
    steps: plan.steps,
    verificationSteps: plan.verificationSteps ?? [],
    risks: plan.risks,
  }
  return sha256Hex(JSON.stringify(material, Object.keys(material).sort()))
}

/** 结构化方案 → 人类可读 Markdown；仅作为投影，原始结构是事实源。 */
export function renderPlanMarkdown(plan: Plan): string {
  const lines: string[] = []
  lines.push('## 改造方案')
  if (plan.version) lines.push(`- 方案版本：v${plan.version}（planId=${plan.planId}；指纹 ${(plan.contentHash || '').slice(0, 12) || '—'}）`)
  lines.push('', `**概述**：${plan.summary}`)
  const evidence = plan.evidence ?? []
  if (evidence.length) {
    lines.push('', '**调研证据**：')
    for (const item of evidence) {
      const where = [item.target, item.location].filter(Boolean).join(' · ')
      lines.push(`- ${where ? `${where}：` : ''}${item.finding}`)
    }
  }
  lines.push('', '**影响文件**：')
  lines.push(...(plan.affectedFiles.length ? plan.affectedFiles.map(file => `- ${file}`) : ['- （未列出）']))
  lines.push('', '**步骤**：', plan.steps)
  if (plan.verificationSteps?.length) {
    lines.push('', '**验证步骤**：')
    lines.push(...plan.verificationSteps.map((step, index) => `${index + 1}. ${step}`))
  }
  lines.push('', '**风险与前置核对**：', plan.risks)
  return lines.join('\n')
}

export function renderResultMarkdown(result: Pick<TaskResult, 'outcome' | 'resultMarkdown' | 'changedFiles' | 'verification' | 'createdAt'>): string {
  const lines = [`## 实施结果（${result.outcome}）`, '', result.resultMarkdown]
  if (result.changedFiles.length) {
    lines.push('', '**改动文件**：')
    lines.push(...result.changedFiles.map(file => `- ${file}`))
  }
  if (result.verification.length) {
    lines.push('', '**验证记录**：')
    lines.push(...result.verification.map((item, index) => `${index + 1}. ${item}`))
  }
  return lines.join('\n')
}

/** 初始化旧数据兼容投影：给没有 planId 的旧任务补一个可查询的 v1 记录。 */
export function legacyPlanFromTask(task: Task, now: string): Plan | undefined {
  if (!task.planMarkdown?.trim()) return undefined
  const plan: Plan = {
    planId: task.planId || `legacy_${task.taskId}`,
    taskId: task.taskId,
    version: task.planVersion || 1,
    xingtuId: task.identifier,
    title: task.title || '',
    projectName: task.projectName,
    workspacePath: task.workspacePath || '',
    summary: '（旧版方案，仅保留 Markdown 原文）',
    evidence: [],
    affectedFiles: [],
    steps: task.planMarkdown,
    verificationSteps: [],
    risks: '',
    status: task.status === 'WAIT_PLAN' ? 'pending' : (['IMPLEMENTING', 'WAIT_REVIEW', 'DONE', 'BLOCKED'].includes(task.status) ? 'approved' : 'revised'),
    contentHash: sha256Hex(task.planMarkdown),
    createdBySessionId: task.sessionId || '',
    approvalFeedback: task.approvalFeedback || '',
    approvedBy: '',
    approvedAt: '',
    supersededReason: '',
    createdAt: task.createdAt || now,
    updatedAt: task.updatedAt || now,
  }
  return plan
}

export function legacyResultFromTask(task: Task, now: string): TaskResult | undefined {
  if (!task.resultSummary?.trim()) return undefined
  return {
    resultId: task.resultId || `legacy_result_${task.taskId}`,
    taskId: task.taskId,
    planId: task.planId || '',
    planVersion: task.planVersion || 0,
    planHash: '',
    outcome: task.resultOutcome || 'COMPLETED',
    resultMarkdown: task.resultSummary,
    changedFiles: task.changedFiles ?? [],
    verification: task.verification ?? [],
    actor: 'agent',
    sessionId: task.sessionId || '',
    dispatchId: task.dispatchId || '',
    createdAt: task.updatedAt || now,
  }
}

/** 冷恢复上下文包：只放批准方案的结构化结论 + 证据 + 当前文件状态，不重放全量历史。 */
export function buildContextPack(input: {
  task: Pick<Task, 'taskId' | 'identifier' | 'title' | 'projectName' | 'workspacePath' | 'status'>
  plan: Plan
  latestDecision?: Pick<TaskDecision, 'action' | 'feedback' | 'actor' | 'createdAt'>
  results?: Array<Pick<TaskResult, 'outcome' | 'resultMarkdown' | 'changedFiles' | 'createdAt'>>
  files?: Array<{ path: string; exists: boolean; bytes?: number; sha256?: string }>
  includeBody?: boolean
}): Record<string, unknown> {
  const { task, plan, latestDecision, results = [], files = [], includeBody = true } = input
  return {
    mode: 'cold_context_pack',
    note: '该包由任务产物重建工作上下文，历史会话仍可在任务时间线追溯；不要假定旧工具输出仍然有效。',
    task: {
      taskId: task.taskId,
      xingtuId: task.identifier,
      title: task.title || '',
      projectName: task.projectName,
      workspacePath: task.workspacePath || '',
    },
    approvedPlan: {
      planId: plan.planId,
      version: plan.version || 1,
      status: plan.status,
      contentHash: plan.contentHash,
      approvalFeedback: latestDecision?.feedback ?? plan.approvalFeedback ?? '',
      approvedBy: plan.approvedBy ?? '',
      approvedAt: plan.approvedAt ?? '',
      summary: plan.summary,
      affectedFiles: plan.affectedFiles,
      steps: includeBody ? plan.steps : undefined,
      verificationSteps: plan.verificationSteps ?? [],
      risks: includeBody ? plan.risks : undefined,
      evidence: plan.evidence ?? [],
    },
    currentFiles: files,
    previousResults: results.slice(-3),
  }
}

export function parseTaskContextInput(args: TaskContextInput): Required<Pick<TaskContextInput, 'view' | 'includeBody'>> & TaskContextInput {
  const view = ['overview', 'approved_plan', 'plan_history', 'context', 'result', 'decisions'].includes(String(args.view ?? ''))
    ? String(args.view)
    : 'overview'
  return { ...args, view, includeBody: args.includeBody !== false }
}

export function outcomeToTaskStatus(outcome: ResultOutcome): { action: 'submitResult' | 'submitBlocked' | 'submitFailed'; to: 'WAIT_REVIEW' | 'BLOCKED' | 'FAILED' } {
  if (outcome === 'BLOCKED') return { action: 'submitBlocked', to: 'BLOCKED' }
  if (outcome === 'FAILED') return { action: 'submitFailed', to: 'FAILED' }
  return { action: 'submitResult', to: 'WAIT_REVIEW' }
}


/** 单题只读快照：服务层/工具共享，不暴露凭据，不改写任何记录。 */
export function archiveViewOf(input: {
  task: Task
  plans: Plan[]
  decisions: TaskDecision[]
  results: TaskResult[]
  ticket?: Record<string, unknown> | null
}): Record<string, unknown> {
  const { task, plans, decisions, results, ticket } = input
  const archive = Boolean(task.archivedAt) || task.status === 'DONE'
  return {
    taskId: task.taskId,
    archived: archive,
    state: archive ? 'archived_read_only' : 'active',
    archivedAt: task.archivedAt || '',
    archivedReason: task.archivedReason || '',
    task,
    ticket: ticket ?? null,
    plans,
    decisions,
    results,
    retention: '归档产物只读保留；后续同步/重置/重新派发不会删除历史版本、人工决定与结果。',
  }
}

/** 面向模型的上下文视图：只返回必要裁剪，长文本受 includeBody/limit 控制。 */
export function projectContextView(view: string, input: {
  task: Task
  plans: Plan[]
  decisions: TaskDecision[]
  results: TaskResult[]
  ticket?: Record<string, unknown> | null
  includeBody: boolean
  limit: number
  planVersion?: number
}): Record<string, unknown> {
  const { task, plans, decisions, results, includeBody, limit, planVersion } = input
  const archived = Boolean(task.archivedAt) || task.status === 'DONE'
  const sortedPlans = plans.slice().sort((a, b) => (b.version || 0) - (a.version || 0))
  const selected = planVersion ? plans.find(p => (p.version || 0) === planVersion) : undefined
  const approved = sortedPlans.find(p => p.status === 'approved') || sortedPlans.find(p => p.status === 'pending') || sortedPlans[0]
  const latestResult = results[results.length - 1]
  const clip = (value: string | undefined) => {
    const text = value || ''
    return includeBody ? text.slice(0, limit) : text.slice(0, Math.min(limit, 240))
  }
  const planBrief = (p: Plan) => ({
    planId: p.planId, version: p.version, status: p.status, contentHash: p.contentHash,
    summary: p.summary, affectedFiles: p.affectedFiles, evidenceCount: p.evidence?.length ?? 0,
    verificationSteps: p.verificationSteps ?? [], approvalFeedback: p.approvalFeedback || '',
    approvedBy: p.approvedBy || '', approvedAt: p.approvedAt || '', createdAt: p.createdAt,
  })
  const resultBrief = (r: TaskResult) => ({
    resultId: r.resultId, outcome: r.outcome, planId: r.planId, planVersion: r.planVersion, createdAt: r.createdAt,
    changedFiles: r.changedFiles, verification: r.verification,
    resultMarkdown: includeBody ? r.resultMarkdown.slice(0, limit) : r.resultMarkdown.slice(0, 240),
  })
  const header = {
    taskId: task.taskId, xingtuId: task.identifier, title: task.title || task.projectName,
    projectName: task.projectName, workspacePath: task.workspacePath || '',
    status: task.status, archived, planId: task.planId || '', planVersion: task.planVersion || 0,
    hasMore: limit < 100000,
  }
  if (view === 'overview') {
    return {
      ...header,
      currentPlan: approved ? planBrief(approved) : null,
      latestResult: latestResult ? resultBrief(latestResult) : null,
      decisionCount: decisions.length,
      planCount: plans.length,
      resultCount: results.length,
      nextHint: '需要方案正文用 approved_plan，证据用 context，历史版本用 plan_history，验收结果用 result，决定用 decisions；可用 limit 调整截断长度。',
    }
  }
  if (view === 'approved_plan') {
    const p = selected || sortedPlans.find(x => x.status === 'approved') || sortedPlans.find(x => x.status === 'pending') || sortedPlans[0]
    if (!p) return { ...header, plan: null, note: '尚无方案记录' }
    return {
      ...header,
      plan: {
        ...planBrief(p),
        steps: includeBody ? p.steps.slice(0, limit) : p.steps.slice(0, 240),
        risks: includeBody ? p.risks.slice(0, limit) : p.risks.slice(0, 240),
        evidence: p.evidence ?? [],
        verificationSteps: p.verificationSteps ?? [],
        approvalFeedback: p.approvalFeedback || '',
      },
      note: '仅返回所选版本；历史版本请查 plan_history。',
    }
  }
  if (view === 'plan_history') {
    return { ...header, plans: sortedPlans.slice(0, Math.max(1, Math.min(50, Math.ceil(limit / 500)))) .map(p => ({ ...planBrief(p), steps: includeBody ? p.steps.slice(0, Math.ceil(limit / 3)) : undefined })), totalPlans: plans.length }
  }
  if (view === 'context') {
    if (!approved) return { ...header, evidence: [], note: '尚无方案记录，无结构化调研证据' }
    return {
      ...header,
      sourcePlan: planBrief(approved),
      evidence: approved.evidence ?? [],
      verificationSteps: approved.verificationSteps ?? [],
      risks: includeBody ? approved.risks.slice(0, limit) : approved.risks.slice(0, 240),
      previousResults: results.map(resultBrief),
      note: approved.evidence?.length ? '证据来自规划阶段，行号/路径可能漂移；实施前请按当前工作区文件核对。' : '该方案未提供结构化证据，请自行按 affectedFiles 核对当前代码。',
    }
  }
  if (view === 'decisions') {
    return { ...header, decisions: decisions.slice(-Math.max(1, Math.min(50, Math.ceil(limit / 200)))).map(d => ({ ...d, feedback: includeBody ? d.feedback.slice(0, limit) : d.feedback.slice(0, 240) })), totalDecisions: decisions.length }
  }
  if (view === 'result') {
    return { ...header, results: results.map(r => ({ ...resultBrief(r), resultMarkdown: includeBody ? r.resultMarkdown.slice(0, limit) : r.resultMarkdown.slice(0, 240) })), latestResult: latestResult ? resultBrief(latestResult) : null }
  }
  return { ...header, note: `未知 view=${view}；支持 overview/approved_plan/plan_history/context/decisions/result` }
}
