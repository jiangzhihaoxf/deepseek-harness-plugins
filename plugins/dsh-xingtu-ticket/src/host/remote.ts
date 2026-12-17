import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Config } from './config.js'
import type { CreateXingtuItemRequest, PublishOperations } from './service.js'
import { TicketError, TicketService, type RuntimeExecutionInput } from './service.js'
import type { Priority } from './types.js'

export interface StateRequest { _: never }
export interface IdRequest { ticketId: string }
export interface FilterRequest {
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
  owner?: string
  ownerScope?: 'mine' | 'others' | 'all'
  role?: string
  view?: string
  sort?: string
  staleDays?: number
}
export interface UpdateTicketRequest {
  ticketId: string
  sceneId?: string
  localPriority?: Priority
  responseDraft?: string
}
export interface EnvironmentRequest {
  environmentId?: string
  name: string
  baseUrl: string
  account: string
  password?: string
  enabled?: boolean
}
export interface SceneRequest {
  sceneId?: string
  name: string
  workspaceId?: string
  cwd?: string
  defaultPreset?: string
  autoDispatch?: boolean
}
export interface PublishRequest {
  ticketId: string
  operations: PublishOperations
  confirm?: boolean
}
export interface ReportRequest {
  dispatchId: string
  sessionId: string
  seq: number
  kind: 'heartbeat' | 'blocked' | 'partial' | 'final'
  stage?: string
  progress?: number
  message?: string
  permissionWait?: boolean
  result?: unknown
  hours?: number
}

function fail(error: unknown): never {
  if (error instanceof TicketError) throw new RemoteError('xingtu-ticket/denied', error.message, { reason: error.code })
  if (error instanceof RemoteError) throw error
  throw new RemoteError('gateway/internal', error instanceof Error ? error.message : String(error), {})
}

/**
 * 页面可调用的宿主入口。方法名经 @Remote 导出；Gateway 在没有生成产物时按源码模式解析，
 * 参数只使用具名 JSON 字段。
 */
/**
 * 页面可调用的宿主入口。方法名经 @Remote 导出；Gateway 在没有生成产物时按源码模式解析，
 * 参数只使用具名 JSON 字段。
 *
 * 注意：`ctx.plugin(Class, arg)` 只传递一个 config 参数，因此依赖必须合并成单个对象，
 * 不能声明成多个构造参数（否则后面的参数永远是 undefined）。
 */
export class TicketRemoteService extends TypertRemoteService {
  constructor(ctx: Context, deps: { tickets: TicketService; config: Config }) {
    super(ctx, 'xingtuTicket')
    this.tickets = deps.tickets
    this.config = deps.config
  }

  private readonly tickets: TicketService
  private readonly config: Config

  @Remote('state')
  async state(): Promise<unknown> {
    try {
      const [environments, scenes, rules, runs, syncing, schedule] = await Promise.all([
        this.tickets.listEnvironments(),
        this.tickets.listScenes(),
        this.tickets.listRules(),
        this.tickets.listSyncRuns(10),
        this.tickets.isSyncing(),
        this.tickets.ensureSchedule(),
      ])
      // 运行覆盖层只存在插件服务里；Remote 不能继续读构造时捕获的启动 config 快照。
      const config = typeof this.tickets.getRuntimeConfig === 'function' ? this.tickets.getRuntimeConfig() : this.config
      const execution = typeof this.tickets.getExecutionSettingsView === 'function' ? await this.tickets.getExecutionSettingsView() : undefined
      return {
        environments,
        scenes,
        rules,
        runs,
        syncing,
        schedule,
        execution,
        config: {
          dailySyncEnabled: config.dailySyncEnabled,
          dailySyncTime: config.dailySyncTime,
          timeZone: config.timeZone,
          memberCheckEnabled: config.memberCheckEnabled,
          acceptTimeoutMinutes: config.acceptTimeoutMinutes,
          stallMinutes: config.stallMinutes,
          timeoutMinutes: config.timeoutMinutes,
          defaultAgentPreset: config.defaultAgentPreset,
          autoTrackEnabled: config.autoTrackEnabled,
          maxConcurrent: config.maxConcurrent,
          triageFallbackComplex: config.triageFallbackComplex,
          projectSceneMap: config.projectSceneMap,
          execProvider: config.execProvider,
          execModel: config.execModel,
          execAgentPreset: config.execAgentPreset,
        },
        uploadSupported: false,
        // 能力声明必须由宿主自己给出：旧宿主忽略新增参数，不能让它把 switch 请求当普通纠正执行。
        capabilities: { taskSessionSwitch: true, taskSessionExistingBind: true },
      }
    } catch (error) {
      fail(error)
    }
  }

  /**
   * 保存「执行子模型」运行配置。只写本插件 storage-domain 的覆盖层并立即应用；
   * 不改 DSH 全局默认模型，也不改写 cordis.patch.yml。
   */
  @Remote('saveExecutionConfig')
  async saveExecutionConfig(request: RuntimeExecutionInput): Promise<unknown> {
    try {
      return await this.tickets.saveExecutionSettings(request ?? {}, 'user')
    } catch (error) {
      fail(error)
    }
  }

  /** 删除本地运行覆盖层，恢复宿主插件配置的启动值。 */
  @Remote('resetExecutionConfig')
  async resetExecutionConfig(): Promise<unknown> {
    try {
      return await this.tickets.resetExecutionSettings('user')
    } catch (error) {
      fail(error)
    }
  }

  @Remote('listTickets')
  async listTickets(request: FilterRequest): Promise<unknown> {
    try {
      return await this.tickets.listTickets(request)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('getTicket')
  async getTicket(request: IdRequest): Promise<unknown> {
    try {
      const [ticket, dispatches, audit] = await Promise.all([
        this.tickets.getTicket(request.ticketId),
        this.tickets.listDispatches(request.ticketId),
        this.tickets.listAudit(request.ticketId, 50),
      ])
      return { ticket, dispatches, audit }
    } catch (error) {
      fail(error)
    }
  }

  @Remote('refreshTicket')
  async refreshTicket(request: IdRequest): Promise<unknown> {
    try {
      return await this.tickets.refreshTicket(request.ticketId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('refreshTickets')
  async refreshTickets(request: { ticketIds: string[] }): Promise<unknown> {
    try {
      return await this.tickets.refreshTickets(request.ticketIds)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('markRead')
  async markRead(request: { ticketIds: string[] }): Promise<unknown> {
    try {
      return await this.tickets.markRead(request.ticketIds)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('readHours')
  async readHours(request: { date?: string }): Promise<unknown> {
    try {
      return await this.tickets.readHours(request?.date)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('submitHours')
  async submitHours(request: { date?: string; items: Array<{ ticketId: string; hours: number }>; confirm?: boolean }): Promise<unknown> {
    try {
      return await this.tickets.submitHours({
        date: request.date,
        items: request.items ?? [],
        confirm: request.confirm === true,
      })
    } catch (error) {
      fail(error)
    }
  }

  @Remote('pullTicket')
  async pullTicket(request: { identifier: string }): Promise<unknown> {
    try {
      return await this.tickets.pullTicket(request.identifier)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('updateTicket')
  async updateTicket(request: UpdateTicketRequest): Promise<unknown> {
    try {
      const ticket = await this.tickets.updateTicket(request.ticketId, request)
      await this.tickets.audit('user', 'ticket.updated', request.ticketId, Object.keys(request).filter(k => k !== 'ticketId').join(','))
      return ticket
    } catch (error) {
      fail(error)
    }
  }

  @Remote('createDraft')
  async createDraft(request: { environmentId: string; title: string; detail: string; projectId: string; projectName: string; type?: string; sceneId?: string; priority?: Priority }): Promise<unknown> {
    try {
      return await this.tickets.createLocalDraft(request)
    } catch (error) {
      fail(error)
    }
  }

  /** 新建星图事项预览（只读）：校验项目/类型/字段并返回将要发送的请求体，不写星图。 */
  @Remote('createItemPreview')
  async createItemPreview(request: CreateXingtuItemRequest): Promise<unknown> {
    try {
      return await this.tickets.previewCreateXingtuItem(request)
    } catch (error) {
      fail(error)
    }
  }

  /** 确认新建星图事项：真实调用 /work/item/add，并回读同步本地工单/任务。 */
  @Remote('createItem')
  async createItem(request: CreateXingtuItemRequest & { confirm?: boolean }): Promise<unknown> {
    try {
      if (request.confirm !== true) throw new TicketError('ticket/confirm-required', '新建星图事项前必须先预览并明确确认（confirm=true）')
      const { confirm: _confirm, ...input } = request
      return await this.tickets.createXingtuItem(input, true, 'user')
    } catch (error) {
      fail(error)
    }
  }

  @Remote('saveEnvironment')
  async saveEnvironment(request: EnvironmentRequest): Promise<unknown> {
    try {
      return { environmentId: await this.tickets.saveEnvironment(request) }
    } catch (error) {
      fail(error)
    }
  }

  @Remote('deleteEnvironment')
  async deleteEnvironment(request: { environmentId: string }): Promise<unknown> {
    try {
      await this.tickets.deleteEnvironment(request.environmentId)
      return { ok: true }
    } catch (error) {
      fail(error)
    }
  }

  @Remote('testEnvironment')
  async testEnvironment(request: { environmentId: string }): Promise<unknown> {
    try {
      return await this.tickets.testEnvironment(request.environmentId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('saveScene')
  async saveScene(request: SceneRequest): Promise<unknown> {
    try {
      return { sceneId: await this.tickets.saveScene(request) }
    } catch (error) {
      fail(error)
    }
  }

  @Remote('deleteScene')
  async deleteScene(request: { sceneId: string }): Promise<unknown> {
    try {
      await this.tickets.deleteScene(request.sceneId)
      return { ok: true }
    } catch (error) {
      fail(error)
    }
  }

  @Remote('saveRules')
  async saveRules(request: { rules: Array<{ ruleId?: string; kind: 'item' | 'module' | 'version' | 'project'; match: string; sceneId: string }> }): Promise<unknown> {
    try {
      return { rules: await this.tickets.saveRules(request.rules) }
    } catch (error) {
      fail(error)
    }
  }

  /** 手动同步项目范围下拉的只读目录；不传项目即同步全部，不写任何业务数据。 */
  @Remote('listSyncProjects')
  async listSyncProjects(): Promise<unknown> {
    try {
      return await this.tickets.listSyncProjects(await this.activeEnvironment())
    } catch (error) {
      fail(error)
    }
  }

  @Remote('sync')
  // 注意：Gateway 的 SRC 模式要求参数是「无默认值、无解构、无 rest 的唯一标识符」，
  // 因此这里不能写 `request = {}`（会报 gateway/signature-invalid）。
  // 省略参数时由下面自己兜底成空对象。
  async sync(request?: { environmentId?: string; kind?: 'daily' | 'manual' | 'full'; projectNames?: string[] }): Promise<unknown> {
    try {
      request ??= {}
      // 页面「立即同步」不带 environmentId；省略时必须回落到第一个启用的环境，
      // 否则会把 undefined 当成 id 传给 adapter()，同步直接报「星图环境不存在」。
      const environmentId = request.environmentId || await this.activeEnvironment()
      const kind = request.kind === 'full' || request.kind === 'manual' ? request.kind : 'daily'
      // projectNames 是「只拉这些项目」的手动同步范围；都不传就是全量。
      // 详情页刷新单条不经过这里，只调用 refreshTicket。
      return await this.tickets.sync(kind, environmentId, 'user', {
        projectNames: request.projectNames,
      })
    } catch (error) {
      fail(error)
    }
  }

  @Remote('resetData')
  async resetData(): Promise<unknown> {
    try {
      return await this.tickets.resetData('user')
    } catch (error) {
      fail(error)
    }
  }

  @Remote('resetAndSync')
  async resetAndSync(request: { environmentId?: string; kind?: 'daily' | 'manual' | 'full'; projectNames?: string[] }): Promise<unknown> {
    try {
      const environmentId = request?.environmentId || await this.activeEnvironment()
      const kind = request?.kind === 'full' || request?.kind === 'manual' ? request.kind : 'manual'
      return await this.tickets.resetAndSync(environmentId, kind, 'user', { projectNames: request?.projectNames })
    } catch (error) {
      fail(error)
    }
  }

  /** 第一个启用的星图环境；没有时给出可操作的提示而不是内部错误。 */
  private async activeEnvironment(): Promise<string> {
    const env = (await this.tickets.listEnvironments()).find(entry => entry.enabled)
    if (!env) fail(new Error('尚未配置星图环境，请先在「设置 → 星图连接」中添加环境'))
    return env!.environmentId
  }

  @Remote('dispatch')
  async dispatch(request: { ticketId: string; sceneId: string; note?: string; workspaceId?: string; agentPreset?: string }): Promise<unknown> {
    try {
      return await this.tickets.dispatch(request)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('listDispatches')
  async listDispatches(): Promise<unknown> {
    try {
      return await this.tickets.listDispatches()
    } catch (error) {
      fail(error)
    }
  }

  @Remote('review')
  async review(request: { ticketId: string; action: 'accept' | 'reject' | 'fail' }): Promise<unknown> {
    try {
      return await this.tickets.review(request.ticketId, request.action)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('completeManually')
  async completeManually(request: { ticketId: string; executionStatus?: string; note?: string; reply?: string }): Promise<unknown> {
    try {
      return await this.tickets.completeManually(request.ticketId, {
        executionStatus: request.executionStatus as never,
        note: request.note,
        reply: request.reply,
      })
    } catch (error) {
      fail(error)
    }
  }

  @Remote('manualPublishPlan')
  async manualPublishPlan(request: { ticketId: string; note?: string }): Promise<unknown> {
    try {
      return await this.tickets.manualPublishPlan(request.ticketId, request.note ?? '')
    } catch (error) {
      fail(error)
    }
  }

  @Remote('reopen')
  async reopen(request: { ticketId: string; reason?: string }): Promise<unknown> {
    try {
      return await this.tickets.reopen(request.ticketId, request.reason ?? '')
    } catch (error) {
      fail(error)
    }
  }

  @Remote('cancelDispatch')
  async cancelDispatch(request: { dispatchId: string }): Promise<unknown> {
    try {
      await this.tickets.cancelDispatch(request.dispatchId)
      return { ok: true }
    } catch (error) {
      fail(error)
    }
  }

  @Remote('remind')
  async remind(request: { dispatchId: string; text?: string }): Promise<unknown> {
    try {
      await this.tickets.appendToSession(request.dispatchId, request.text?.trim() || '用户催办：请汇报当前进度；如遇阻塞请调用 xingtu_ticket_report(kind=blocked) 说明原因。')
      await this.tickets.audit('user', 'dispatch.reminded', (await this.tickets.getDispatch(request.dispatchId)).ticketId, '', request.dispatchId)
      return { ok: true }
    } catch (error) {
      fail(error)
    }
  }

  @Remote('publishOptions')
  async publishOptions(request: IdRequest): Promise<unknown> {
    try {
      return await this.tickets.publishOptions(request.ticketId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('publishPreview')
  async publishPreview(request: PublishRequest): Promise<unknown> {
    try {
      return await this.tickets.publishPreview(request.ticketId, request.operations)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('publish')
  async publish(request: PublishRequest): Promise<unknown> {
    try {
      return await this.tickets.publish(request.ticketId, request.operations, request.confirm === true)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('listAttachments')
  async listAttachments(request: IdRequest): Promise<unknown> {
    try {
      return await this.tickets.listAttachments(request.ticketId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('saveAttachment')
  async saveAttachment(request: { ticketId: string; annexId: string }): Promise<unknown> {
    try {
      return await this.tickets.saveAttachment(request.ticketId, request.annexId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('readAttachment')
  async readAttachment(request: { ticketId: string; annexId: string }): Promise<unknown> {
    try {
      return await this.tickets.readAttachment(request.ticketId, request.annexId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('saveAttachmentAs')
  async saveAttachmentAs(request: { ticketId: string; annexId: string; targetDir?: string }): Promise<unknown> {
    try {
      return await this.tickets.saveAttachmentAs(request.ticketId, request.annexId, request.targetDir)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('openAttachment')
  async openAttachment(request: { ticketId: string; annexId: string }): Promise<unknown> {
    try {
      return await this.tickets.openAttachment(request.ticketId, request.annexId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('syncAttachments')
  async syncAttachments(request: { ticketId: string }): Promise<unknown> {
    try {
      return await this.tickets.syncTicketAttachments(request.ticketId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('focusPlan')
  async focusPlan(): Promise<unknown> {
    try {
      return await this.tickets.focusPlan()
    } catch (error) {
      fail(error)
    }
  }

  @Remote('stats')
  async stats(request: { projectId?: string }): Promise<unknown> {
    try {
      return await this.tickets.stats(request.projectId ?? '')
    } catch (error) {
      fail(error)
    }
  }

  @Remote('listAudit')
  async listAudit(request: { ticketId?: string; limit?: number }): Promise<unknown> {
    try {
      return await this.tickets.listAudit(request.ticketId ?? '', request.limit ?? 200)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('exportJson')
  async exportJson(): Promise<unknown> {
    try {
      return await this.tickets.exportJson()
    } catch (error) {
      fail(error)
    }
  }

  // ==== v3 双轨决策台 ====

  @Remote('listTasks')
  async listTasks(): Promise<unknown> {
    try {
      return await this.tickets.listTasks()
    } catch (error) {
      fail(error)
    }
  }

  @Remote('getTaskArchive')
  async getTaskArchive(request: { taskId?: string; identifier?: string }): Promise<unknown> {
    try {
      return await this.tickets.getTaskArchive(request ?? {})
    } catch (error) {
      fail(error)
    }
  }

  @Remote('readTaskContext')
  async readTaskContext(request: import('./types.js').TaskContextInput): Promise<unknown> {
    try {
      return await this.tickets.readTaskContext(request ?? {})
    } catch (error) {
      fail(error)
    }
  }

  @Remote('ingestTask')
  async ingestTask(request: { ticketId: string }): Promise<unknown> {
    try {
      return await this.tickets.ingestTask(request.ticketId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('dispatchTask')
  async dispatchTask(request: { taskId: string; force?: boolean }): Promise<unknown> {
    try {
      return await this.tickets.dispatchTask(request.taskId, { force: request.force === true })
    } catch (error) {
      fail(error)
    }
  }

  @Remote('pauseTask')
  async pauseTask(request: { taskId: string }): Promise<unknown> {
    try {
      return await this.tickets.pauseTask(request.taskId)
    } catch (error) {
      fail(error)
    }
  }

  /** 将已有来源会话绑定到任务（不新建会话、不发送指令）；用于补绑完成任务后生成的工单/任务。 */
  @Remote('bindTaskSession')
  async bindTaskSession(request: { taskId: string; sessionId: string }): Promise<unknown> {
    try {
      return await this.tickets.bindTaskSession(request.taskId, request.sessionId, 'user')
    } catch (error) {
      fail(error)
    }
  }

  /** 读取可绑定到任务的现有会话摘要（只读，不激活会话）；人工切换对话框使用。 */
  @Remote('listTaskSessionCandidates')
  async listTaskSessionCandidates(request?: { limit?: number }): Promise<unknown> {
    try {
      return await this.tickets.listSessionCandidates(request?.limit)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('correctTaskDispatch')
  async correctTaskDispatch(request: { taskId: string; sceneId?: string; expectedDispatchId?: string; redispatch?: boolean; reason?: string; mode?: 'correct' | 'switch'; expectedSessionId?: string; targetSessionId?: string }): Promise<unknown> {
    try {
      return await this.tickets.correctTaskDispatch(request.taskId, {
        sceneId: request.sceneId,
        expectedDispatchId: request.expectedDispatchId,
        redispatch: request.redispatch,
        reason: request.reason,
        mode: request.mode,
        expectedSessionId: request.expectedSessionId,
        targetSessionId: request.targetSessionId,
      })
    } catch (error) {
      fail(error)
    }
  }

  @Remote('approveTask')
  async approveTask(request: { taskId: string; feedback?: string }): Promise<unknown> {
    try {
      return await this.tickets.approveTask(request.taskId, request.feedback ?? '')
    } catch (error) {
      fail(error)
    }
  }

  @Remote('reviseTask')
  async reviseTask(request: { taskId: string; feedback: string }): Promise<unknown> {
    try {
      return await this.tickets.reviseTask(request.taskId, request.feedback)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('acceptTask')
  async acceptTask(request: { taskId: string }): Promise<unknown> {
    try {
      return await this.tickets.acceptTask(request.taskId)
    } catch (error) {
      fail(error)
    }
  }

  @Remote('reassignTask')
  async reassignTask(request: { taskId: string; sceneId: string }): Promise<unknown> {
    try {
      return await this.tickets.reassignTask(request.taskId, request.sceneId)
    } catch (error) {
      fail(error)
    }
  }
}
