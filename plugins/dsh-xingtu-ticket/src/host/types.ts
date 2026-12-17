import type { Context } from '@deepseek-ai/cordis'

/**
 * 本插件对外暴露的 Remote 失败码。宿主 Gateway 在 SRC 模式下按
 * RemoteErrorDetailsMap 校验业务错误，声明在这里才能作为 `code` 传出。
 */
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 工单业务校验或本地约束拒绝；`reason` 是给人看的原因。 */
    'xingtu-ticket/denied': { readonly reason: string }
  }
}

export type Priority = 'P0' | 'P1' | 'P2' | 'P3'
export type ExecutionStatus = '待派单' | '执行中' | '待授权' | '待验收' | '异常' | '已完成'
export type DispatchStatus = 'pending' | 'accepted' | 'running' | 'blocked' | 'awaiting_review' | 'failed' | 'cancelled'
/** 我在星图这条事项里的角色：决定默认视图与可用动作，不再只记「是否参与」。 */
export type TicketRole = 'head' | 'testHead' | 'member' | 'none'

export interface Ticket {
  ticketId: string
  environmentId: string
  itemId: string
  identifier: string
  projectId: string
  projectName: string
  moduleName: string
  versionName: string
  type: string
  title: string
  detail: string
  creator: string
  head: string
  headName: string
  testHead: string
  /** 星图测试负责人姓名；旧记录没有此字段时页面回落到 testHead id。 */
  testHeadName?: string
  members: string[]
  /** 成员 id → 姓名，只读缓存；成员接口失败不影响主数据与附件刷新。 */
  memberNames?: Record<string, string>
  remotePriority: string
  localPriority: Priority
  severity: string
  processStatus: string
  closeStatus: number
  completeRate: number
  remoteClosed: boolean
  sceneId: string
  executionStatus: ExecutionStatus
  plannedStartAt: string
  plannedEndAt: string
  createTime: string
  remoteHours: number
  localHours: number
  responseDraft: string
  responses: string[]
  result?: unknown
  /** myRole 来自同步时的命中原因；手动拉取的事项为 none，只能看和填工时。 */
  myRole: TicketRole
  /** sync = 按收录口径自动收录；manual = 用户按编号手动拉取。 */
  source: 'sync' | 'manual'
  syncState: 'new' | 'changed' | 'synced' | 'read'
  remoteVersion: string
  localRevision: number
  createdAt: string
  updatedAt: string
  lastSyncAt: string
  /** 单条刷新时间，用于「几分钟前」的新鲜度提示。 */
  lastRefreshAt: string
  /** remoteHours 属于哪一天（目前只读当日工时，避免把「今日」当成累计值展示）。 */
  hoursDate: string
  /** 本地缓存的附件：拉取任务时就同步下来，后续靠 MD5 判断线上文件有没有变。 */
  attachments: AttachmentCache[]
  /** 星图侧的更新时间（事项主表 updateTime）；本地 updatedAt 只是「我们什么时候同步过」。 */
  remoteUpdateTime: string
  /** 最近一次单条详情回包的完整远端快照（含本地暂未单独建模的字段）；只读缓存，绝不回写星图。 */
  remoteDetail?: Record<string, unknown>
}

export interface AttachmentCache {
  annexId: string
  fileId: string
  name: string
  size: number
  md5: string
  path: string
  /** 星图附件记录的 updateTime/createTime：没变就不用重新下载算 MD5。 */
  remoteTime: string
  syncedAt: string
  /** 上一次检测到内容变化的时间；没变过就为空。 */
  changedAt: string
}

/** 页面展示用：缓存状态 + 远端是否还有没同步下来的附件。 */
export interface AttachmentView {
  id: string
  fileId: string
  name: string
  size: number
  md5: string
  path: string
  cached: boolean
  syncedAt: string
  remoteTime: string
}

export interface Dispatch {
  dispatchId: string
  ticketId: string
  attemptNo: number
  idempotencyKey: string
  sceneId: string
  sceneName: string
  workspaceId: string
  cwd: string
  sessionId: string
  agentPreset: string
  /** 实际固定到该执行会话的模型路由；空串表示未显式固定，跟随 DSH 默认。 */
  execProvider: string
  execModel: string
  status: DispatchStatus
  note: string
  prompt: string
  requestId: string
  createdAt: string
  acceptedAt: string
  startedAt: string
  heartbeatAt: string
  endedAt: string
  lastEventSeq: number
  result?: unknown
  failure: string
  watchdogLevel: 'ok' | 'unaccepted' | 'stall' | 'timeout' | 'interrupted'
  watchdogMessage: string
  /**
   * dispatch = 插件派单新建的执行会话；attached = 来源会话完成任务后创建工单/任务时自动绑定，
   * 复用原会话、不新建会话、不参与看门狗停滞判定。旧记录缺省时由无 requestId/指令的
   * 来源绑定 note 识别为 attached，其余按 dispatch 处理；读取时派生，不改写旧行。
   */
  origin?: 'dispatch' | 'attached'
}

export interface Scene {
  sceneId: string
  name: string
  workspaceId: string
  cwd: string
  defaultPreset: string
  /**
   * 是否允许该场景自动执行任务分配与校验（默认 false）。
   * 关闭时只同步星图工单、只做分诊，不派执行会话——星图任务量很大，
   * 全量自动跑既烧 token 也无法先验证流程，所以必须人工按场景开启。
   */
  autoDispatch: boolean
  createdAt: string
  updatedAt: string
}

export interface SceneRule {
  ruleId: string
  kind: 'item' | 'module' | 'version' | 'project'
  match: string
  sceneId: string
  position: number
}

export interface Environment {
  environmentId: string
  name: string
  baseUrl: string
  account: string
  credentialRef: string
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface SyncRun {
  runId: string
  environmentId: string
  kind: 'daily' | 'manual' | 'full'
  status: 'running' | 'ok' | 'partial' | 'failed'
  startedAt: string
  finishedAt: string
  added: number
  changed: number
  closed: number
  /** 本轮从本地移除的工单数（星图中已不可见：被移出成员/负责人，或事项被删除/转移）。 */
  removed: number
  failed: number
  errors: string[]
  memberCheck: 'ok' | 'unavailable'
}

export interface AuditEvent {
  seq: number
  time: string
  actor: string
  action: string
  ticketId: string
  detail: string
  requestId: string
}

export interface XingtuCredentials {
  account: string
  password: string
}

export interface SessionControllerLike {
  create(request: { workspaceId?: string; cwd?: string; sessionId?: string; agentPreset?: string }): Promise<{ sessionId: string; agentPreset?: string }>
  prompt(request: { requestId: string; sessionId: string; mode: 'queue' | 'steer'; content: Array<{ type: 'text'; text: string }> }, signal?: AbortSignal): Promise<{ accepted: true }>
  /** 取消当前活跃轮次（保留待处理队列）；不同 DSH 版本的控制器对象可能没有此方法。 */
  cancel?(request: { sessionId: string }): unknown
  /** 只列当前可见的已挂载/持久化会话，不恢复 Agent（由宿主实现，旧测试替身可缺省）。 */
  list?(request: unknown, signal?: AbortSignal): Promise<{ items?: readonly Record<string, unknown>[] }>
}

export interface ScheduleLike {
  create(request: {
    title: string
    prompt: string
    timing: { kind: 'daily'; daily: { time: string; time_zone: string } }
    target?: { kind: 'new_once'; create?: { cwd?: string; agentPreset?: string } }
  }, signal?: AbortSignal): Promise<{ id: string }>
  view(request: { id: string }): Promise<{ id?: string } | undefined | null>
  edit?(request: { id: string; action: 'delete' }): Promise<unknown>
}

export interface CredentialsLike {
  resolve(ref: string): Promise<{ value?: string } | undefined>
  set(ref: string, value: string): Promise<void>
  describe(ref: string): Promise<{ configured: boolean }>
}

export interface HostServices {
  ctx: Context
}

export interface FocusItem {
  ticketId: string
  identifier: string
  title: string
  rank: number
  reason: string
  nextAction: 'dispatch' | 'accept' | 'publish' | 'hours' | 'watch' | 'auth'
  estimateMinutes: number
}

/** 今日清单：rules 表示按规则排序，其余为模型生成的顺序（落库可审计）。 */
export interface FocusPlan {
  planId: string
  createdAt: string
  model: string
  items: FocusItem[]
}

export interface HoursEntry {
  jobId: string
  jobName: string
  projectId: string
  projectVersionId: string
  times: number
}

export interface HoursDay {
  date: string
  fetchedAt: string
  total: number
  entries: HoursEntry[]
}

export interface ReportPayload {
  kind: 'heartbeat' | 'blocked' | 'partial' | 'final'
  stage?: string
  progress?: number
  message?: string
  needUserAction?: string
  permissionWait?: boolean
  result?: unknown
  hours?: number
}

// ==== v3 双轨任务（新增，与 Ticket 并列，用 ticketId 一一对应）====

/** 分诊轨道：简单自动 / 复杂方案 / 纯人工。 */
export type TaskTrack = 'SIMPLE_AUTO' | 'COMPLEX_PLAN' | 'MANUAL_ONLY'

/** 双轨流程状态（与 v1 Ticket.executionStatus 解耦）。 */
export type TaskStatus =
  | 'SYNCED' | 'TRIAGING'
  | 'QUEUED'
  | 'AUTO_RUNNING' | 'PLANNING' | 'WAIT_PLAN' | 'IMPLEMENTING'
  | 'WAIT_REVIEW' | 'DONE' | 'MANUAL_ONLY' | 'FAILED' | 'BLOCKED'

/**
 * 一条星图工单在「决策流」里的轨道化执行记录。
 * taskId 与 ticketId 一一对应；工作空间归属复用 v1 的 sceneId（场景=工作空间）。
 */
export interface Task {
  taskId: string
  ticketId: string
  identifier: string
  /** 工单标题快照：后续 Prompt 与方案身份都从这里取，不再出现空标题。 */
  title: string
  projectName: string
  /** 任务绑定的绝对工作区；派发时写入，后续 Prompt 直接复用。 */
  workspacePath: string
  track: TaskTrack
  status: TaskStatus
  /** 关联 v1 场景（工作空间）；空串=未分配。 */
  sceneId: string
  sessionId: string
  dispatchId: string
  planMarkdown: string
  resultSummary: string
  /** 最新方案的稳定标识与版本；旧任务为空，由兼容迁移补读。 */
  planId: string
  planVersion: number
  /** 当前待批/已批方案的审批补充意见（只读投影）。 */
  approvalFeedback: string
  /** 最新结果的三态与结构化摘要（只读投影）。 */
  resultId: string
  resultOutcome: ResultOutcome
  changedFiles: string[]
  verification: string[]
  /** 归档时间/原因；归档是只读保留，不是删除。 */
  archivedAt: string
  archivedReason: string
  /** 显式本地验收（acceptTask）时间/验收人；旧数据无此记录时不冒称本地验收。 */
  acceptedAt: string
  acceptedBy: string
  /** 派发时的运行配置快照，用于检测批准前宿主配置漂移。 */
  runtimeProvider: string
  runtimeModel: string
  runtimePreset: string
  runtimeReasoningEffort: string
  /** 任务提交方案的 id 前缀规范：新数据显式记录，旧表记录缺失时按旧投影兼容。 */
  triageReason: string
  /** 执行会话来源：dispatch = 插件派单创建；attached = 来源会话创建工单后自动绑定/人工复用现有会话。旧记录缺省时在读取时由当前派单派生。 */
  sessionOrigin?: 'dispatch' | 'attached' | ''
  createdAt: string
  updatedAt: string
}

/** 一次派单纠正的结果：旧派单已取消、旧会话已归档/停用，任务可立即重派或退回排队。 */
export interface TaskCorrectionResult {
  task: Task
  previousSessionIds: string[]
  cancelledDispatchIds: string[]
  archivedSessionIds: string[]
  targetSceneId: string
  targetCwd: string
  redispatched: boolean
  redispatchError: string
  warnings: string[]
  /** 人工切换时实际绑定的会话：新创建或选中的现有会话。 */
  adoptedSessionId?: string
  adoptedExistingSession?: boolean
}

/** 调研证据：规划阶段核验到的事实，实施阶段按需读取而不是回放全部工具输出。 */
export interface PlanEvidence {
  target: string
  location: string
  finding: string
}

/** 复杂任务的改造方案（不可变版本，每次提交/重新规划新增一条）。 */
export interface Plan {
  planId: string
  taskId: string
  /** 任务内递增版本号；旧数据迁移时为 1。 */
  version: number
  xingtuId: string
  title: string
  projectName: string
  workspacePath: string
  /** 估算受影响文件的绝对或工作区相对路径白名单。 */
  summary: string
  evidence: PlanEvidence[]
  affectedFiles: string[]
  steps: string
  verificationSteps: string[]
  risks: string
  status: 'pending' | 'approved' | 'revised' | 'superseded'
  contentHash: string
  createdBySessionId: string
  approvalFeedback: string
  approvedBy: string
  approvedAt: string
  /** 被新版本/重派/附件更新替代时的原因（只读审计）。 */
  supersededReason: string
  /** legacy = 从旧 task.planMarkdown/plans 行回填；runtime = 新链路提交。 */
  origin?: 'legacy' | 'runtime'
  createdAt: string
  updatedAt: string
}

/** 人工审批/打回/验收决定，只追加不覆盖。 */
export interface TaskDecision {
  decisionId: string
  taskId: string
  planId: string
  planVersion: number
  planHash: string
  action: 'approved' | 'revised' | 'accepted' | 'rejected'
  feedback: string
  actor: string
  sessionId: string
  dispatchId: string
  /** 本次人工决定触发的续接策略；schedule/版本校验实际执行结果。 */
  cacheStrategy?: 'hot_append' | 'cold_recovered'
  createdAt: string
  origin?: 'legacy' | 'runtime'
}

export type ResultOutcome = 'COMPLETED' | 'BLOCKED' | 'FAILED'

/** 一次交卷/结果上报，只追加不覆盖；旧 resultSummary 仅作最新投影。 */
export interface TaskResult {
  resultId: string
  taskId: string
  planId: string
  planVersion: number
  planHash: string
  outcome: ResultOutcome
  resultMarkdown: string
  changedFiles: string[]
  verification: string[]
  actor: string
  sessionId: string
  dispatchId: string
  createdAt: string
  origin?: 'legacy' | 'runtime'
}

/** 交卷工具的入参（submit_task_result / submit_modification_plan 共用承载）。 */
export interface PlanSubmission {
  xingtuId: string
  summary: string
  affectedFiles: string[]
  steps: string
  risks: string
  evidence?: PlanEvidence[]
  verificationSteps?: string[]
  title?: string
  workspacePath?: string
}

/** submit_task_result 的结构化入参。 */
export interface ResultSubmission {
  outcome?: ResultOutcome
  resultMarkdown: string
  changedFiles?: string[]
  verification?: string[]
}

/** 任务上下文只读视图的查询入参。 */
export interface TaskContextInput {
  taskId?: string
  identifier?: string
  view?: string
  planVersion?: number
  includeBody?: boolean
  limit?: number
}
