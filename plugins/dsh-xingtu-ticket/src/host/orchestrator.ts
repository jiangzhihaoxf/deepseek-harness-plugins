// 编排器：把「分诊 → 建 Task → 派会话（简单轨/复杂轨）→ 交卷落库 → 状态推进」串起来。
// 只做纯协调；存储读写与 LLM 调用通过注入的服务完成，避免直接碰 domain 与 ctx。
import { randomUUID } from 'node:crypto'
import type { Dispatch, Plan, PlanSubmission, ResultOutcome, ResultSubmission, Task, TaskDecision, TaskResult, TaskStatus, TaskTrack } from './types.js'
import { ruleBasedTriage, fallbackTriage, type TriageInput } from './triager.js'
import { triageTarget, taskTransition, isTaskTerminal } from './task-state.js'
import {
  normalizeEvidence,
  normalizeSteps,
  normalizeStringList,
  outcomeToTaskStatus,
  planFingerprint,
  renderPlanMarkdown,
  renderResultMarkdown,
} from './task-artifacts.js'

const NOW = () => new Date().toISOString()

export interface RuntimeSnapshot {
  provider: string
  model: string
  preset: string
  reasoningEffort: string
}

/** 编排器依赖的最小服务面（由 TicketService 注入，避免 orchestrator 直接依赖 domain/ctx）。 */
export interface OrchestratorStore {
  /** 取一个 Ticket 的最小可读字段，用于分诊。 */
  getTicketShape(ticketId: string): Promise<{ identifier: string; title: string; type: string; myRole: 'head' | 'testHead' | 'member' | 'none'; projectName: string; sceneId: string }>
  /** 读/写 task 记录。 */
  getTask(ticketId: string): Promise<Task | undefined>
  putTask(task: Task): Promise<void>
  /** 读/写 plan 记录。 */
  putPlan(plan: Plan): Promise<void>
  /** 同一任务的方案版本（含历史）。 */
  listPlans(taskId: string): Promise<Plan[]>
  /** 追加人工决定与结果记录。 */
  putDecision(decision: TaskDecision): Promise<void>
  putResult(result: TaskResult): Promise<void>
  /** 当前运行时模型/推理配置快照；用于判断批准时是否仍与派发时一致。 */
  runtimeSnapshot(sessionId?: string): Promise<RuntimeSnapshot>
  /** 判定 ticket 解析到哪个 sceneId（工作空间）；空串=未分配。 */
  resolveSceneId(ticketId: string): Promise<string>
  /** 场景是否开启自动执行；未开启时任务只排队，不派会话。 */
  sceneAutoEnabled(sceneId: string): Promise<boolean>
  /** LLM 兜底分诊（仅规则返回 null 时调用）。返回 null 表示调用失败。 */
  llmTriage(input: TriageInput): Promise<{ track: TaskTrack; reason: string } | null>
  /** 创建并投递一个执行会话；返回 sessionId。 */
  createSession(request: { ticketId: string; sceneId?: string; cwd: string; workspaceId?: string; prompt: string; agentPreset?: string }): Promise<{ sessionId: string; dispatchId: string; runtime?: RuntimeSnapshot }>
  /** 向已存在会话追加指令（复用 v1 appendToSession）；可选记录本次追加的指令与模式。 */
  appendToSession(dispatchId: string, text: string, meta?: { kind: 'approve' | 'revise'; cacheStrategy?: 'hot_append' }): Promise<'hot_append' | 'cold_recovered'>
  /** 并发熔断：当前正在运行的任务会话数。 */
  runningCount(): Promise<number>
  /** 审计留痕。 */
  audit(actor: string, action: string, ticketId: string, detail: string): Promise<void>
}

function nonEmpty(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim()
}

function maxPlanVersion(plans: Plan[]): number {
  return plans.reduce((max, plan) => Math.max(max, Number(plan.version) || 0), 0)
}

export class Orchestrator {
  constructor(private readonly store: OrchestratorStore, private readonly config: { autoTrackEnabled: boolean; triageFallbackComplex: boolean; maxConcurrent: number; execAgentPreset: string }) {}

  /** 组装 Prompt 里的工单身份块：只放编号/标题/项目/工作区，正文与附件交给 agent 自己查。 */
  private ticketOf(task: Task, ctx?: { title?: string; cwd?: string }): import('./prompts.js').PromptTicket {
    return {
      taskId: task.taskId,
      identifier: task.identifier,
      ticketId: task.ticketId,
      title: nonEmpty(ctx?.title) || nonEmpty(task.title) || nonEmpty(task.projectName) || task.identifier,
      projectName: task.projectName,
      workspacePath: nonEmpty(ctx?.cwd) || nonEmpty(task.workspacePath),
    }
  }

  /** 同步后为一条工单建 Task 并分诊；autoTrackEnabled=false 时只建 Task 不派会话。 */
  async ingest(ticketId: string): Promise<Task> {
    const existing = await this.store.getTask(ticketId)
    // 已存在的任务（含归档）不因自动同步重复派发；归档后的显式重做必须走独立的新尝试入口。
    if (existing) return existing
    const shape = await this.store.getTicketShape(ticketId)
    const sceneId = await this.store.resolveSceneId(ticketId)
    const autoEnabled = sceneId ? await this.store.sceneAutoEnabled(sceneId) : false
    // 只有我作为负责人的任务才允许随同步自动进入执行轨道；
    // 负责人非我的任务必须由人工在页面上手动派发或绑定已有会话。
    const autoStart = autoEnabled && shape.myRole === 'head'
    const input: TriageInput = { title: shape.title, type: shape.type, myRole: shape.myRole }
    const rule = ruleBasedTriage(input)
    let track: TaskTrack
    let reason: string
    if (rule) {
      track = rule
      reason = 'rule'
    } else {
      const llm = await this.store.llmTriage(input)
      const resolved = fallbackTriage(llm?.track ?? null, llm?.reason ?? 'LLM 未返回', { triageFallbackComplex: this.config.triageFallbackComplex })
      track = resolved.track
      reason = resolved.reason
    }
    const now = NOW()
    const task: Task = {
      taskId: `task_${randomUUID().slice(0, 8)}`,
      ticketId,
      identifier: shape.identifier,
      title: nonEmpty(shape.title) || shape.identifier || ticketId,
      projectName: shape.projectName,
      workspacePath: '',
      track,
      // 没有开启自动执行的场景只做分诊，任务落「排队中」：不会建会话、不会烧 token。
      status: track === 'MANUAL_ONLY' ? 'MANUAL_ONLY' : (autoStart ? triageTarget(track) : 'QUEUED'),
      sceneId,
      sessionId: '',
      dispatchId: '',
      planMarkdown: '',
      resultSummary: '',
      planId: '',
      planVersion: 0,
      approvalFeedback: '',
      resultId: '',
      resultOutcome: 'COMPLETED',
      changedFiles: [],
      verification: [],
      archivedAt: '',
      archivedReason: '',
      acceptedAt: '',
      acceptedBy: '',
      runtimeProvider: '',
      runtimeModel: '',
      runtimePreset: '',
      runtimeReasoningEffort: '',
      triageReason: reason,
      createdAt: now,
      updatedAt: now,
    }
    await this.store.putTask(task)
    await this.store.audit('system', 'task.ingested', ticketId, `分诊 → ${track}（${reason}）`)
    return task
  }

  /** 触发一条任务进入执行（简单轨直接跑；复杂轨进入只读调研；纯人工跳过）。status 在 ingest 时已定，这里只派会话并记录 sessionId/dispatchId。 */
  async dispatch(task: Task, ctx: { title: string; cwd: string; workspaceId?: string; projectRoot: string; memoryContext: { index: string; recent: string; agents: string }; detail: string }): Promise<Task> {
    if (task.track === 'MANUAL_ONLY') return task
    if (!this.config.autoTrackEnabled) return task
    // 熔断：并发满了就明确落到「排队中」，由下一轮同步继续拉起。
    // 旧实现直接 return、状态却留着 PLANNING/AUTO_RUNNING，页面就会显示「后台执行中」但实际没有会话。
    if (await this.store.runningCount() >= this.config.maxConcurrent) {
      if (task.status === 'QUEUED') return task
      const queued: Task = { ...task, status: 'QUEUED', updatedAt: NOW() }
      await this.store.putTask(queued)
      return queued
    }

    const title = nonEmpty(ctx.title) || nonEmpty(task.title) || task.projectName || task.identifier
    const workspacePath = nonEmpty(ctx.cwd) || nonEmpty(task.workspacePath)
    if (!workspacePath) throw new Error('任务缺少可用工作区，无法生成执行 Prompt')
    const baseTask: Task = { ...task, title, workspacePath }
    const snapshot = await this.store.runtimeSnapshot()
    let withRuntime: Task = {
      ...baseTask,
      runtimeProvider: snapshot.provider,
      runtimeModel: snapshot.model,
      runtimePreset: snapshot.preset,
      runtimeReasoningEffort: snapshot.reasoningEffort,
    }

    if (task.track === 'SIMPLE_AUTO') {
      const { autoTrackPrompt } = await import('./prompts.js')
      // Prompt 只给工单身份 + 自助读单方式，正文/附件让 agent 自己查，避免上下文一开始就被撑爆。
      const prompt = autoTrackPrompt(this.ticketOf(withRuntime, ctx))
      const created = await this.store.createSession({ ticketId: task.ticketId, sceneId: task.sceneId, cwd: workspacePath, workspaceId: ctx.workspaceId, prompt, agentPreset: this.config.execAgentPreset || undefined })
      if (created.runtime?.reasoningEffort) withRuntime = { ...withRuntime, runtimeReasoningEffort: created.runtime.reasoningEffort }
      const next: Task = { ...withRuntime, status: 'AUTO_RUNNING', sessionId: created.sessionId, dispatchId: created.dispatchId, sessionOrigin: 'dispatch', updatedAt: NOW() }
      await this.store.putTask(next)
      return next
    }

    if (task.track === 'COMPLEX_PLAN') {
      const { planningPrompt } = await import('./prompts.js')
      const prompt = planningPrompt(this.ticketOf(withRuntime, ctx))
      const created = await this.store.createSession({ ticketId: task.ticketId, sceneId: task.sceneId, cwd: workspacePath, workspaceId: ctx.workspaceId, prompt, agentPreset: this.config.execAgentPreset || undefined })
      if (created.runtime?.reasoningEffort) withRuntime = { ...withRuntime, runtimeReasoningEffort: created.runtime.reasoningEffort }
      const next: Task = { ...withRuntime, status: 'PLANNING', sessionId: created.sessionId, dispatchId: created.dispatchId, sessionOrigin: 'dispatch', updatedAt: NOW() }
      await this.store.putTask(next)
      return next
    }

    return task
  }

  /** 复杂任务：Agent 交卷结构化方案，生成不可变版本记录。 */
  async submitPlan(task: Task, submission: PlanSubmission): Promise<Task> {
    const tr = taskTransition('submitPlan', task.status)
    if (!tr.ok) throw new Error(tr.reason)
    const now = NOW()
    const summary = nonEmpty(submission.summary)
    if (!summary) throw new Error('方案 summary 不能为空')
    const steps = normalizeSteps(submission.steps)
    if (!steps) throw new Error('方案 steps 不能为空')
    const risks = normalizeSteps(submission.risks)
    if (!risks) throw new Error('方案 risks 不能为空')
    const evidence = normalizeEvidence(submission.evidence)
    const verificationSteps = normalizeStringList(submission.verificationSteps)
    const affectedFiles = normalizeStringList(submission.affectedFiles)
    const prior = await this.store.listPlans(task.taskId)
    const version = maxPlanVersion(prior) + 1
    const material = { summary, evidence, affectedFiles, steps, verificationSteps, risks }
    const plan: Plan = {
      planId: `plan_${randomUUID().slice(0, 8)}`,
      taskId: task.taskId,
      version,
      xingtuId: task.identifier,
      title: nonEmpty(task.title) || task.projectName,
      projectName: task.projectName,
      workspacePath: nonEmpty(task.workspacePath),
      summary,
      evidence,
      affectedFiles,
      steps,
      verificationSteps,
      risks,
      status: 'pending',
      contentHash: planFingerprint(material),
      createdBySessionId: task.sessionId || '',
      approvalFeedback: '',
      approvedBy: '',
      approvedAt: '',
      supersededReason: '',
      origin: 'runtime',
      createdAt: now,
      updatedAt: now,
    }
    // 旧版本只做状态降级，内容与历史始终保留，不覆盖。
    for (const old of prior) {
      if (old.status === 'pending' || old.status === 'approved') {
        await this.store.putPlan({ ...old, status: 'superseded', updatedAt: now })
      }
    }
    await this.store.putPlan(plan)
    const next = this.applyTransition(task, 'submitPlan', {
      planId: plan.planId,
      planVersion: version,
      planMarkdown: renderPlanMarkdown(plan),
      approvalFeedback: '',
      updatedAt: now,
    })
    await this.store.putTask(next)
    await this.store.audit('agent', 'task.plan-submitted', task.ticketId, `方案 v${version}（${plan.planId}）已提交，等待人工审批`)
    return next
  }

  /** 简单轨/实施完成：Agent 交卷结果；保留旧字符串入参兼容。 */
  async submitResult(task: Task, input: ResultSubmission | string): Promise<Task> {
    const submission: ResultSubmission = typeof input === 'string' ? { resultMarkdown: input } : (input || { resultMarkdown: '' })
    const markdown = nonEmpty(submission.resultMarkdown)
    if (!markdown) throw new Error('结果 resultMarkdown 不能为空')
    const outcomeRaw = nonEmpty(submission.outcome).toUpperCase() || 'COMPLETED'
    if (!['COMPLETED', 'BLOCKED', 'FAILED'].includes(outcomeRaw)) throw new Error(`未知结果状态：${outcomeRaw}`)
    const outcome = outcomeRaw as ResultOutcome
    const mapped = outcomeToTaskStatus(outcome)
    const tr = taskTransition(mapped.action, task.status)
    if (!tr.ok) throw new Error(tr.reason)
    const now = NOW()
    const plans = await this.store.listPlans(task.taskId)
    const plan = plans.find(p => p.planId === task.planId)
      || plans.slice().sort((a, b) => (b.version || 0) - (a.version || 0))[0]
    const result: TaskResult = {
      resultId: `res_${randomUUID().slice(0, 8)}`,
      taskId: task.taskId,
      planId: plan?.planId ?? task.planId ?? '',
      planVersion: plan?.version ?? task.planVersion ?? 0,
      planHash: plan?.contentHash ?? '',
      outcome,
      resultMarkdown: markdown,
      changedFiles: normalizeStringList(submission.changedFiles),
      verification: normalizeStringList(submission.verification),
      actor: 'agent',
      sessionId: task.sessionId || '',
      dispatchId: task.dispatchId || '',
      origin: 'runtime',
      createdAt: now,
    }
    await this.store.putResult(result)
    const next = this.applyTransition(task, mapped.action, {
      resultId: result.resultId,
      resultOutcome: outcome,
      resultSummary: renderResultMarkdown(result),
      changedFiles: result.changedFiles,
      verification: result.verification,
      updatedAt: now,
    })
    await this.store.putTask(next)
    await this.store.audit('agent', 'task.result-submitted', task.ticketId, `结果 ${outcome}（${result.resultId}）已提交${plan ? `，对应方案 v${plan.version}` : ''}`)
    return next
  }

  /** 人工批准方案 → 唤醒原会话实施；决定、审批意见与方案状态持久化并审计。 */
  async approve(task: Task, feedback: string, actor = 'user'): Promise<Task> {
    const tr = taskTransition('approve', task.status)
    if (!tr.ok) throw new Error(tr.reason)
    const plans = await this.store.listPlans(task.taskId)
    const now = NOW()
    let plan: Plan | undefined = plans.find(p => p.planId === task.planId && p.status === 'pending')
      || plans.filter(p => p.status === 'pending').sort((a, b) => (b.version || 0) - (a.version || 0))[0]
    if (!plan && task.planMarkdown?.trim()) {
      // 极旧数据只有 task.planMarkdown，没有 plans 行：批准前补一条可追溯的 legacy 方案。
      const { legacyPlanFromTask } = await import('./task-artifacts.js')
      const legacy = legacyPlanFromTask(task, now)
      if (legacy) {
        plan = legacy
        await this.store.putPlan(plan)
      }
    }
    if (!plan) throw new Error('任务缺少可批准的方案记录，请重新调研提交方案')
    if (plan.status !== 'pending') throw new Error(`方案 v${plan.version} 当前状态为 ${plan.status}，不能重复批准`)
    const note = nonEmpty(feedback)
    const { implementingPrompt } = await import('./prompts.js')
    const prompt = implementingPrompt(this.ticketOf(task), { planId: plan.planId, version: plan.version, approvalFeedback: note })
    // 先投递再落状态：投递失败时审批决定不生效，避免出现“已批准但会话没收到”。
    // 运行配置与派发时不同则拒绝热续接针对错误模型继续执行，提示重新派单冷启动。
    const observedNow = await this.store.runtimeSnapshot(task.sessionId)
    if (task.runtimeProvider && task.runtimeModel && (observedNow.provider !== task.runtimeProvider || observedNow.model !== task.runtimeModel)) {
      throw new Error(`运行配置已从 ${task.runtimeProvider}/${task.runtimeModel} 变为 ${observedNow.provider}/${observedNow.model}；批准未生效，请重新派单后按冷启动上下文继续`)
    }
    if (task.runtimeReasoningEffort && observedNow.reasoningEffort && observedNow.reasoningEffort !== task.runtimeReasoningEffort) {
      throw new Error(`推理强度已从 ${task.runtimeReasoningEffort} 变为 ${observedNow.reasoningEffort}；批准未生效，请重新派单后按冷启动上下文继续`)
    }
    const strategy = await this.store.appendToSession(task.dispatchId, prompt, { kind: 'approve', cacheStrategy: 'hot_append' })
    const decision: TaskDecision = {
      decisionId: `dec_${randomUUID().slice(0, 8)}`,
      taskId: task.taskId,
      planId: plan.planId,
      planVersion: plan.version,
      planHash: plan.contentHash,
      action: 'approved',
      feedback: note,
      actor,
      sessionId: task.sessionId || '',
      dispatchId: task.dispatchId || '',
      cacheStrategy: strategy,
      origin: 'runtime',
      createdAt: now,
    }
    await this.store.putDecision(decision)
    await this.store.putPlan({
      ...plan,
      status: 'approved',
      approvalFeedback: note,
      approvedBy: actor,
      approvedAt: now,
      updatedAt: now,
    })
    const next = this.applyTransition(task, 'approve', {
      planId: plan.planId,
      planVersion: plan.version,
      approvalFeedback: note,
      updatedAt: now,
    })
    await this.store.putTask(next)
    await this.store.audit(actor, 'task.approved', task.ticketId, `批准方案 v${plan.version}（${plan.planId}）；${note ? `补充意见：${note}` : '无补充意见'}；续接方式：${strategy}`)
    return next
  }

  /** 人工打回 → 唤醒原会话重新调研（保留旧版本与决定）。 */
  async revise(task: Task, feedback: string, actor = 'user'): Promise<Task> {
    const tr = taskTransition('revise', task.status)
    if (!tr.ok) throw new Error(tr.reason)
    const note = nonEmpty(feedback)
    const now = NOW()
    const plans = await this.store.listPlans(task.taskId)
    const plan = plans.find(p => p.planId === task.planId)
      || plans.slice().sort((a, b) => (b.version || 0) - (a.version || 0))[0]
    const message = task.status === 'BLOCKED'
      ? `人工要求基于阻塞现场重新调研并提交新版本方案：\n${note || '（无补充意见，请结合当前阻塞现场给出下一步方案）'}`
      : `人工打回，请按以下意见重新调研并再次提交方案：\n${note}`
    const strategy = await this.store.appendToSession(task.dispatchId, message, { kind: 'revise', cacheStrategy: 'hot_append' })
    const decision: TaskDecision = {
      decisionId: `dec_${randomUUID().slice(0, 8)}`,
      taskId: task.taskId,
      planId: plan?.planId ?? task.planId ?? '',
      planVersion: plan?.version ?? task.planVersion ?? 0,
      planHash: plan?.contentHash ?? '',
      action: 'revised',
      feedback: note,
      actor,
      sessionId: task.sessionId || '',
      dispatchId: task.dispatchId || '',
      cacheStrategy: strategy,
      origin: 'runtime',
      createdAt: now,
    }
    await this.store.putDecision(decision)
    if (plan) {
      await this.store.putPlan({
        ...plan,
        status: plan.status === 'pending' ? 'revised' : 'superseded',
        approvalFeedback: note || plan.approvalFeedback,
        updatedAt: now,
      })
    }
    const next = this.applyTransition(task, 'revise', {
      approvalFeedback: '',
      updatedAt: now,
    })
    await this.store.putTask(next)
    await this.store.audit(actor, 'task.revised', task.ticketId, `打回方案 v${plan?.version ?? task.planVersion ?? 0}（${plan?.planId ?? (task.planId || '—')}）重新调研；意见：${note || '（无）'}；续接方式：${strategy}`)
    return next
  }

  /** 人工验收通过：记录验收决定与归档时间；不再把本地验收伪装成星图已关闭。 */
  async accept(task: Task, actor = 'user'): Promise<Task> {
    const tr = taskTransition('accept', task.status)
    if (!tr.ok) throw new Error(tr.reason)
    const now = NOW()
    const plans = await this.store.listPlans(task.taskId)
    const plan = plans.find(p => p.planId === task.planId)
    const decision: TaskDecision = {
      decisionId: `dec_${randomUUID().slice(0, 8)}`,
      taskId: task.taskId,
      planId: plan?.planId ?? task.planId ?? '',
      planVersion: plan?.version ?? task.planVersion ?? 0,
      planHash: plan?.contentHash ?? '',
      action: 'accepted',
      feedback: '',
      actor,
      sessionId: task.sessionId || '',
      dispatchId: task.dispatchId || '',
      origin: 'runtime',
      createdAt: now,
    }
    await this.store.putDecision(decision)
    const next = this.applyTransition(task, 'accept', {
      archivedAt: task.archivedAt || now,
      archivedReason: task.archivedReason || '本地验收通过（归档只读保留）',
      acceptedAt: now,
      acceptedBy: actor,
      updatedAt: now,
    })
    await this.store.putTask(next)
    await this.store.audit(actor, 'task.accepted', task.ticketId, `本地验收通过${plan ? `（方案 v${plan.version}，${plan.planId}）` : ''}；已归档保留，星图状态以同步为准`)
    return next
  }

  /** 切换工作空间 → 重新分诊/计划/执行。 */
  async reassign(task: Task, sceneId: string): Promise<Task> {
    const next = this.applyTransition(task, 'reassign')
    next.sceneId = sceneId
    next.sessionId = ''
    next.dispatchId = ''
    await this.store.putTask(next)
    await this.store.audit('user', 'task.reassigned', task.ticketId, `切换工作空间 → ${sceneId}，重新分诊`)
    return next
  }

  /** 纯状态构造：绝不在这里隐式写库，调用方 await putTask 一次，避免两次未串行写入互相覆盖。 */
  private applyTransition(task: Task, action: Parameters<typeof taskTransition>[0], extra: Partial<Task> = {}): Task {
    const tr = taskTransition(action, task.status)
    if (!tr.ok) throw new Error(tr.reason)
    return { ...task, ...extra, status: tr.to as TaskStatus, updatedAt: NOW() }
  }

  private async forceStatus(task: Task, status: TaskStatus): Promise<Task> {
    const next: Task = { ...task, status, updatedAt: NOW() }
    await this.store.putTask(next)
    return next
  }
}

export { isTaskTerminal }
