import { HarnessError } from '@deepseek-ai/dsh-error'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { TicketService } from './service.js'
import { TicketError } from './service.js'
import type { Priority, ReportPayload } from './types.js'

const text = (value: unknown) => [{
  type: 'text' as const,
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
}]

/**
 * 工单领域对象是普通数据，但接口类型不一定带 JSON 索引签名；
 * 统一经一次 JSON 往返得到规范化 JsonValue，避免在工具边界走私类型。
 */
function asJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue
}

/** 所有工具统一返回 JSON 值，`render` 只做模型可见摘要。 */
const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => text(value),
}

function wrap<T>(fn: () => Promise<T>): Promise<JsonValue> {
  return fn().then(asJson).catch(error => {
    if (error instanceof TicketError) {
      throw new HarnessError(error.message, `XINGTU_TICKET_${error.code.replace(/^ticket\//, '').replace(/-/g, '_').toUpperCase()}`)
    }
    throw error
  })
}

function requireValue(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HarnessError(`参数 ${field} 不能为空`, 'XINGTU_TICKET_ARGS')
  return value.trim()
}

async function activeEnvironment(tickets: TicketService): Promise<string> {
  const env = (await tickets.listEnvironments()).find(e => e.enabled)
  if (!env) throw new TicketError('ticket/no-environment', '尚未配置星图环境，请先在星图工单设置中添加环境')
  return env.environmentId
}

const PRIORITY_VALUES = ['P0', 'P1', 'P2', 'P3']

function taskIdOrThrow(value: unknown): string {
  return requireValue(value, 'taskId')
}

export function registerTools(tickets: TicketService, register: (tool: ReturnType<typeof defineTool>) => void): void {
  register(defineTool({
    name: 'xingtu_ticket_query',
    description: '查询星图工单中心的本地工单：列表、详情、统计或同步状态。只读，不访问星图。',
    parameters: {
      scope: { type: 'string', required: true, description: 'list（列表）、detail（详情）、summary（统计）或 sync-status（同步状态）' },
      ticketId: { type: 'string', description: 'scope=detail 时的工单 id' },
      executionStatus: { type: 'string', description: '按本地执行状态筛选：待派单、执行中、待授权、待验收、异常、已完成' },
      projectId: { type: 'string', description: '按星图项目 id 筛选' },
      priority: { type: 'string', description: '按本地紧急度筛选：P0、P1、P2、P3' },
      query: { type: 'string', description: '编号、标题、项目或负责人关键字' },
      includeClosed: { type: 'boolean', description: 'scope=list 时是否包含已完成/已关闭工单（归档只读也包含），默认 false' },
      owner: { type: 'string', description: '负责人：填 me 表示我负责，或填姓名精确匹配' },
      ownerScope: { type: 'string', description: '负责人范围：mine（负责人是我）、others（负责人非我）、all（全部）' },
      role: { type: 'string', description: '我的角色：head、testHead、member、none 或 assist' },
      view: { type: 'string', description: '快捷视图：today（今日要我处理）、mine、assist、hours、changed、overdue' },
      sort: { type: 'string', description: '排序：priority（默认）、planned、updated、created' },
      limit: { type: 'number', description: '返回条数，默认 50' },
    },
    output,
    async execute(args) {
      return wrap(async () => {
        if (args.scope === 'detail') {
          const ticketId = requireValue(args.ticketId, 'ticketId')
          const [ticket, dispatches, audit] = await Promise.all([
            tickets.getTicket(ticketId),
            tickets.listDispatches(ticketId),
            tickets.listAudit(ticketId, 20),
          ])
          // 详情附带只读任务摘要，归档任务不再只能靠调度工具侧面读取。
          const taskSummary = await tickets.listTasks().then(rows => rows.find(t => t.ticketId === ticketId)).catch(() => undefined)
          return { ticket, dispatches, audit, task: taskSummary ?? null }
        }
        if (args.scope === 'summary') return tickets.stats(args.projectId ?? '')
        if (args.scope === 'sync-status') {
          const [environments, runs, syncing] = await Promise.all([
            tickets.listEnvironments(),
            tickets.listSyncRuns(5),
            tickets.isSyncing(),
          ])
          return { environments, runs, syncing }
        }
        return tickets.listTickets({
          executionStatus: args.executionStatus,
          projectId: args.projectId,
          priority: args.priority,
          owner: args.owner,
          ownerScope: args.ownerScope === 'mine' || args.ownerScope === 'others' || args.ownerScope === 'all'
            ? args.ownerScope
            : undefined,
          role: args.role,
          view: args.view,
          sort: args.sort,
          query: args.query,
          includeClosed: args.includeClosed === true,
          limit: args.limit ?? 50,
        })
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_ticket_focus',
    description: '今日清单：读取规则候选（candidates）、读取最新清单（get），或把模型排序结果写回本地（save，只写本地不改工单）。',
    parameters: {
      action: { type: 'string', required: true, description: 'candidates（规则候选）、get（最新清单）或 save（保存模型排序）' },
      model: { type: 'string', description: 'save 时的排序者标识，例如 deepseek-v4' },
      items: { type: 'string', description: 'save 时的 JSON 数组字符串：[{ticketId, reason, nextAction, estimateMinutes}]，顺序即排名' },
    },
    output,
    async execute(args) {
      return wrap(async () => {
        if (args.action === 'candidates') {
          return { candidates: await tickets.focusCandidates(), note: '按规则打分；请只在这批候选里排序，不要新增工单' }
        }
        if (args.action === 'save') {
          let parsed: unknown
          try {
            parsed = JSON.parse(String(args.items ?? '[]'))
          } catch {
            throw new HarnessError('items 不是合法 JSON 数组', 'XINGTU_TICKET_ARGS')
          }
          if (!Array.isArray(parsed)) throw new HarnessError('items 必须是数组', 'XINGTU_TICKET_ARGS')
          const items = parsed
            .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
            .map(entry => ({
              ticketId: String(entry.ticketId ?? ''),
              reason: typeof entry.reason === 'string' ? entry.reason : '',
              nextAction: entry.nextAction as never,
              estimateMinutes: Number(entry.estimateMinutes) || 0,
            }))
            .filter(entry => entry.ticketId)
          const plan = await tickets.saveFocusPlan({ model: args.model, items })
          return { plan, note: '已保存到本地清单；页面刷新后展示。未修改任何工单或星图数据。' }
        }
        return { plan: await tickets.focusPlan() }
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_ticket_edit',
    description: '在本地修改星图工单：调整场景、本地紧急度或答复草稿，或创建一条本地草稿。不会写入星图。',
    parameters: {
      action: { type: 'string', required: true, description: 'update（修改本地字段）或 create-draft（创建本地草稿）' },
      ticketId: { type: 'string', description: 'action=update 时的工单 id' },
      sceneId: { type: 'string', description: '新的场景 id' },
      localPriority: { type: 'string', description: '本地紧急度：P0、P1、P2、P3' },
      responseDraft: { type: 'string', description: '答复草稿' },
      environmentId: { type: 'string', description: 'create-draft：所属星图环境 id' },
      title: { type: 'string', description: 'create-draft：标题' },
      detail: { type: 'string', description: 'create-draft：详情' },
      projectId: { type: 'string', description: 'create-draft：星图项目 id' },
      projectName: { type: 'string', description: 'create-draft：星图项目名称' },
    },
    output,
    async execute(args) {
      return wrap(async () => {
        if (args.action === 'create-draft') {
          const ticket = await tickets.createLocalDraft({
            environmentId: requireValue(args.environmentId, 'environmentId'),
            title: requireValue(args.title, 'title'),
            detail: args.detail ?? '',
            projectId: requireValue(args.projectId, 'projectId'),
            projectName: requireValue(args.projectName, 'projectName'),
          })
          return { ticket, note: '仅保存为本地草稿，尚未写入星图；同步到星图需用户在工单页面确认。' }
        }
        const ticketId = requireValue(args.ticketId, 'ticketId')
        if (args.localPriority !== undefined && !PRIORITY_VALUES.includes(args.localPriority)) {
          throw new HarnessError('localPriority 只能是 P0、P1、P2、P3', 'XINGTU_TICKET_ARGS')
        }
        const ticket = await tickets.updateTicket(
          ticketId,
          { sceneId: args.sceneId, localPriority: args.localPriority as Priority | undefined, responseDraft: args.responseDraft },
          'agent',
        )
        return ticket
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_ticket_sync',
    description: '从星图拉取归属于当前账号的事项并更新本地工单。只读星图，不写入任何内容。每日定时任务与手动同步都使用它；传 projectNames 时只拉这些项目（例如只拉「广电」）。',
    parameters: {
      kind: { type: 'string', description: 'daily（每日增量，默认）、manual（手动）或 full（全量对账，包含已关闭事项）' },
      environmentId: { type: 'string', description: '星图环境 id；省略时使用第一个启用的环境' },
      projectNames: { type: 'array', items: { type: 'string' }, description: '只拉取名称包含这些关键字的星图项目；省略则全量拉取' },
    },
    output,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      return wrap(async () => {
        const environmentId = args.environmentId ? requireValue(args.environmentId, 'environmentId') : await activeEnvironment(tickets)
        const kind = args.kind === 'full' || args.kind === 'manual' ? args.kind : 'daily'
        const projectNames = Array.isArray(args.projectNames) ? args.projectNames.map(String) : []
        const run = await tickets.sync(kind, environmentId, 'agent', { projectNames })
        return {
          run,
          note: run.memberCheck === 'unavailable' ? '工作成员接口不可用，本次仅按负责人和测试负责人收录。' : '',
        }
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_ticket_reset',
    description: '清空本地星图工单业务数据（工单、任务、同步记录、派单记录），然后立即按范围重新拉取。只读星图，本地清空不可撤销；不传 projectNames 时等于把全部项目重新拉一遍。',
    parameters: {
      projectNames: { type: 'array', items: { type: 'string' }, description: '清空后只重新拉取名称包含这些关键字的项目；省略则拉全部' },
      kind: { type: 'string', description: 'manual（默认）或 full（全量对账，包含已关闭事项）' },
      environmentId: { type: 'string', description: '星图环境 id；省略时使用第一个启用的环境' },
    },
    output,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      return wrap(async () => {
        const environmentId = args.environmentId ? requireValue(args.environmentId, 'environmentId') : await activeEnvironment(tickets)
        const kind = args.kind === 'full' ? 'full' : 'manual'
        const projectNames = Array.isArray(args.projectNames) ? args.projectNames.map(String) : []
        const result = await tickets.resetAndSync(environmentId, kind, 'agent', { projectNames })
        return {
          cleared: result.reset.cleared,
          sync: result.sync,
          note: projectNames.length ? `已清空并按「${projectNames.join('、')}」重新拉取。` : '已清空并全量重新拉取。',
        }
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_ticket_report',
    description: '被派单的执行会话向星图工单中心回报进度或最终结果。派单提示词中会给出 dispatchId。',
    parameters: {
      dispatchId: { type: 'string', required: true, description: '派单标识' },
      seq: { type: 'number', required: true, description: '递增序号；重复或不大于已记录序号的回执会被忽略' },
      kind: { type: 'string', required: true, description: 'heartbeat（进度）、blocked（阻塞）、partial（阶段结果）或 final（最终结果）' },
      stage: { type: 'string', description: '当前阶段' },
      progress: { type: 'number', description: '0-100 的进度' },
      message: { type: 'string', description: '简要说明；blocked 时说明需要的人操作' },
      permissionWait: { type: 'boolean', description: 'blocked 是否因为等待用户授权' },
      hours: { type: 'number', description: '本次登记工时（小时），final 时有效' },
      result: { type: 'json', description: '结构化结果：summary、files、verification、hours、remaining 等' },
    },
    output,
    async execute(args, exec) {
      return wrap(async () => {
        const sessionId = exec.agent?.id
        if (!sessionId) throw new HarnessError('无法识别当前执行会话', 'XINGTU_TICKET_NO_SESSION')
        if (!['heartbeat', 'blocked', 'partial', 'final'].includes(args.kind)) {
          throw new HarnessError('kind 只能是 heartbeat、blocked、partial 或 final', 'XINGTU_TICKET_ARGS')
        }
        return tickets.report(requireValue(args.dispatchId, 'dispatchId'), String(sessionId), args.seq, {
          kind: args.kind as 'heartbeat' | 'blocked' | 'partial' | 'final',
          stage: args.stage,
          progress: args.progress,
          message: args.message,
          permissionWait: args.permissionWait,
          result: args.result as ReportPayload['result'],
          hours: args.hours,
        })
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_ticket_attachment',
    description: '列出、同步或下载星图事项的附件。附件会缓存到本地（拉取任务时也会自动同步），后续靠 MD5 判断线上文件是否变更；不会自动执行或读取文件内容。',
    parameters: {
      action: { type: 'string', required: true, description: 'list（含本地缓存状态）、sync（重新下载并覆盖本地）、preview（读缓存并解析预览）、download（返回本地缓存路径）或 saveAs（另存到指定目录）' },
      ticketId: { type: 'string', required: true, description: '工单 id' },
      annexId: { type: 'string', description: 'action=download 时的附件 id' },
      targetDir: { type: 'string', description: 'action=saveAs 时的目标目录；省略则弹系统目录选择器' },
    },
    output,
    async execute(args) {
      return wrap(async () => {
        const ticketId = requireValue(args.ticketId, 'ticketId')
        if (args.action === 'download') return tickets.saveAttachment(ticketId, requireValue(args.annexId, 'annexId'))
        if (args.action === 'sync') return tickets.syncTicketAttachments(ticketId)
        if (args.action === 'preview') {
          const data = await tickets.readAttachment(ticketId, requireValue(args.annexId, 'annexId'))
          // 工具输出不放二进制；docx 只给块数和前几块，够判断解析对不对。
          return {
            name: data.name,
            kind: data.kind,
            size: data.size,
            path: data.path,
            mime: data.mime,
            blockCount: data.blocks?.length ?? 0,
            blocks: data.blocks?.slice(0, 12) ?? [],
            hasBase64: Boolean(data.base64),
          }
        }
        if (args.action === 'saveAs') {
          return tickets.saveAttachmentAs(ticketId, requireValue(args.annexId, 'annexId'), String(args.targetDir ?? ''))
        }
        return tickets.listAttachments(ticketId)
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_ticket_publish',
    description: '星图写操作统一入口：回写已有工单（答复、状态、完成率、工时），或新建星图事项（create-preview 预览 → create 确认创建，插件负责回读详情、写入本地工单并分诊建任务）。任何写入都必须先预览、再由用户确认后传 confirm=true；新建事项接口无幂等，失败后先查询/同步，不要盲目重试。',
    parameters: {
      action: { type: 'string', required: true, description: 'preview（预览回写）、publish（执行回写）、create-preview（新建星图事项预览）或 create（创建星图事项并同步到本地工单）' },
      ticketId: { type: 'string', description: '工单 id' },
      reply: { type: 'string', description: '要追加到星图正文的答复' },
      processStatus: { type: 'string', description: '目标状态代码，例如 progress / complete；必须属于当前允许流转的后续状态。新建事项缺少开始/结束时间时，插件会在预览中列出并自动补齐' },
      completeRate: { type: 'number', description: '完成率 0-100' },
      hours: { type: 'number', description: '今日登记工时（小时）' },
      title: { type: 'string', description: '新建事项：标题（必填）' },
      detail: { type: 'string', description: '新建事项：正文描述' },
      type: { type: 'string', description: '新建事项类型 code：bug / demand / demand_bug / optimize / change / dev / test / ui / doc / devops / deploy / meeting / training / job；兼容 task→job、requirement→demand 等别名' },
      projectId: { type: 'string', description: '新建事项：星图项目 id（与 projectName 二选一）' },
      projectName: { type: 'string', description: '新建事项：星图项目名称或关键字；必须唯一命中，多个候选时需改用 projectId' },
      priority: { type: 'number', description: '新建事项：星图优先级 1–3，默认 2' },
      difficulty: { type: 'number', description: '新建事项：难度 0–4，默认 2' },
      severity: { type: 'number', description: '新建事项：严重性 0–3（仅 bug / demand_bug）' },
      times: { type: 'number', description: '新建事项：预估工时（小时）' },
      startTime: { type: 'string', description: '新建事项：计划开始时间 yyyy-MM-dd HH:mm:ss' },
      endTime: { type: 'string', description: '新建事项：计划结束时间 yyyy-MM-dd HH:mm:ss' },
      projectVersionId: { type: 'string', description: '新建事项：项目版本 id' },
      projectModuleId: { type: 'string', description: '新建事项：项目模块 id' },
      head: { type: 'string', description: '新建事项：负责人 userId；省略则默认当前星图账号' },
      environmentId: { type: 'string', description: '新建事项：星图环境 id；省略使用第一个启用环境' },
      sceneId: { type: 'string', description: '新建事项：写入本地工单时指定的场景/工作空间 id；省略按现有场景规则解析' },
      localPriority: { type: 'string', description: '新建事项：本地紧急度 P0/P1/P2/P3；省略按星图优先级映射' },
      confirm: { type: 'boolean', description: 'action=publish 或 create 时必须为 true，表示用户已确认预览内容' },
    },
    output,
    async execute(args, exec) {
      return wrap(async () => {
        if (args.action === 'create-preview') {
          return tickets.previewCreateXingtuItem({
            environmentId: args.environmentId,
            projectId: args.projectId,
            projectName: args.projectName,
            type: requireValue(args.type, 'type'),
            title: requireValue(args.title, 'title'),
            detail: args.detail ?? '',
            priority: args.priority,
            difficulty: args.difficulty,
            severity: args.severity,
            times: args.times,
            projectVersionId: args.projectVersionId,
            projectModuleId: args.projectModuleId,
            startTime: args.startTime,
            endTime: args.endTime,
            head: args.head,
            sceneId: args.sceneId,
            localPriority: args.localPriority as Priority | undefined,
          })
        }
        if (args.action === 'create') {
          if (args.confirm !== true) throw new HarnessError('新建星图事项前必须由用户确认预览内容（confirm=true）', 'XINGTU_TICKET_CONFIRM_REQUIRED')
          const originSessionId = exec?.agent?.id ? String(exec.agent.id) : ''
          return tickets.createXingtuItem({
            environmentId: args.environmentId,
            projectId: args.projectId,
            projectName: args.projectName,
            type: requireValue(args.type, 'type'),
            title: requireValue(args.title, 'title'),
            detail: args.detail ?? '',
            priority: args.priority,
            difficulty: args.difficulty,
            severity: args.severity,
            times: args.times,
            projectVersionId: args.projectVersionId,
            projectModuleId: args.projectModuleId,
            startTime: args.startTime,
            endTime: args.endTime,
            head: args.head,
            sceneId: args.sceneId,
            localPriority: args.localPriority as Priority | undefined,
          }, true, 'agent', originSessionId)
        }
        const ticketId = requireValue(args.ticketId, 'ticketId')
        const operations = {
          reply: args.reply,
          processStatus: args.processStatus,
          completeRate: args.completeRate,
          hours: args.hours,
        }
        if (args.action === 'preview') return tickets.publishPreview(ticketId, operations)
        if (args.action !== 'publish') throw new HarnessError('action 只能是 preview、publish、create-preview 或 create', 'XINGTU_TICKET_ARGS')
        if (args.confirm !== true) throw new HarnessError('写入星图前必须由用户确认预览内容（confirm=true）', 'XINGTU_TICKET_CONFIRM_REQUIRED')
        return tickets.publish(ticketId, operations, true, 'agent')
      })
    },
  }))

  // ==== v3 双轨交卷工具 ====

  register(defineTool({
    name: 'submit_modification_plan',
    description: '复杂任务调研完成后，提交结构化改造方案并挂起等待人工审批。严禁在批准前修改业务代码。仅派单绑定的执行会话可提交；旧会话回执一律拒绝。',
    parameters: {
      taskId: { type: 'string', required: true, description: '任务 id（派单提示词中会给出）' },
      xingtuId: { type: 'string', required: true, description: '星图单号，如 XT-EXAMPLE-ID' },
      summary: { type: 'string', required: true, description: '一句话改造目标与核心思路' },
      affectedFiles: { type: 'array', items: { type: 'string' }, required: true, description: '预计修改的文件相对路径列表' },
      steps: { type: 'string', required: true, description: '可执行的分步改造计划（只写怎么改，Markdown 或编号列表）' },
      risks: { type: 'string', required: true, description: '潜在影响面、前置核对、兼容性风险与回退策略' },
      evidence: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { target: { type: 'string', description: '文件、附件或对象名' }, location: { type: 'string', description: '类/方法/SQL ID/行号/符号' }, finding: { type: 'string', description: '核实到的客观事实，不放敏感原文' } } }, description: '调研证据：规划阶段核实的文件位置与结论，实施阶段按需读取' },
      verificationSteps: { type: 'array', items: { type: 'string' }, description: '修改后要执行的编译、类型检查、lint、测试或手工验证项' },
    },
    output,
    async execute(args, exec) {
      return wrap(async () => {
        // 必须由当前派单绑定会话提交；不能以缺省身份绕过旧会话隔离。
        const execSessionId = exec?.agent?.id ? String(exec.agent.id) : ''
        if (!execSessionId) throw new HarnessError('无法识别当前执行会话，提交方案被拒绝', 'XINGTU_TICKET_NO_SESSION')
        const task = await tickets.submitPlan(requireValue(args.taskId, 'taskId'), {
          xingtuId: requireValue(args.xingtuId, 'xingtuId'),
          summary: requireValue(args.summary, 'summary'),
          affectedFiles: Array.isArray(args.affectedFiles) ? args.affectedFiles.map(String) : [],
          steps: requireValue(args.steps, 'steps'),
          risks: requireValue(args.risks, 'risks'),
          evidence: Array.isArray(args.evidence) ? args.evidence as import('./types.js').PlanEvidence[] : undefined,
          verificationSteps: Array.isArray(args.verificationSteps) ? args.verificationSteps.map(String) : undefined,
        }, execSessionId)
        return { task, message: '方案已提交至决策台，当前会话挂起等待人工确认。' }
      })
    },
  }))

  register(defineTool({
    name: 'submit_task_result',
    description: '简单任务或实施阶段完成后，提交可直接验收的结果摘要（查询表格、改动清单、测试证据）。仅派单绑定的执行会话可提交；旧会话回执一律拒绝。',
    parameters: {
      taskId: { type: 'string', required: true, description: '任务 id（派单提示词中会给出）' },
      xingtuId: { type: 'string', required: true, description: '星图单号，如 XT-EXAMPLE-ID' },
      outcome: { type: 'string', description: '结果状态：COMPLETED（默认，交验）、BLOCKED（超纲/需人工决策/方案与代码冲突，暂停保留现场）、FAILED（无法继续且不可恢复）' },
      resultMarkdown: { type: 'string', required: true, description: '结果摘要 Markdown：查询表格 / 改动文件清单 + 验证证据；BLOCKED/FAILED 时写清原因与现场' },
      changedFiles: { type: 'array', items: { type: 'string' }, description: '本次实际改动文件列表（相对路径），没有改动则省略或空数组' },
      verification: { type: 'array', items: { type: 'string' }, description: '实际执行的验证项及结果，例如 tsc --noEmit 通过、冒烟脚本 N 条通过' },
    },
    output,
    async execute(args, exec) {
      return wrap(async () => {
        const execSessionId = exec?.agent?.id ? String(exec.agent.id) : ''
        if (!execSessionId) throw new HarnessError('无法识别当前执行会话，提交结果被拒绝', 'XINGTU_TICKET_NO_SESSION')
        const outcomeRaw = String(args.outcome ?? 'COMPLETED').toUpperCase()
        if (!['COMPLETED', 'BLOCKED', 'FAILED'].includes(outcomeRaw)) throw new HarnessError('outcome 只能是 COMPLETED、BLOCKED 或 FAILED', 'XINGTU_TICKET_ARGS')
        const outcome = outcomeRaw as 'COMPLETED' | 'BLOCKED' | 'FAILED'
        const task = await tickets.submitResult(taskIdOrThrow(args.taskId), {
          outcome,
          resultMarkdown: requireValue(args.resultMarkdown, 'resultMarkdown'),
          changedFiles: Array.isArray(args.changedFiles) ? args.changedFiles.map(String) : [],
          verification: Array.isArray(args.verification) ? args.verification.map(String) : [],
        }, execSessionId)
        return {
          task,
          message: outcome === 'COMPLETED' ? '结果已送达待验收队列。' : outcome === 'BLOCKED' ? '阻塞现场已记录；请等人工确认后按反馈继续，勿继续修改。' : '失败结果已记录；请保留现场并等待人工处理。',
        }
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_task_context',
    description: '只读读取当前/已归档星图任务的方案与上下文：overview（概览）、approved_plan（当前/指定版本方案）、plan_history（全部历史版本）、context（调研证据与验证项）、decisions（人工批准/打回/验收记录及反馈）、result（验收结果与改动证据）。用于实施前核对批准方案、冷恢复或归档查看，不写数据、不触发同步。',
    parameters: {
      taskId: { type: 'string', description: '任务 id；省略时可使用 identifier 按星图编号定位，或由当前派单会话隐式绑定' },
      identifier: { type: 'string', description: '星图编号，例如 XT-EXAMPLE-ID（可定位本地/归档任务）' },
      view: { type: 'string', description: 'overview（默认）、approved_plan、plan_history、context、decisions 或 result' },
      planVersion: { type: 'number', description: '可选：读取指定方案版本' },
      includeBody: { type: 'boolean', description: '是否含正文（默认 true）；false 仅返回摘要，节约上下文' },
      limit: { type: 'number', description: '每个长文本字段的字符上限（200–40000，默认 8000）' },
    },
    output,
    async execute(args, exec) {
      return wrap(async () => {
        const sessionId = exec?.agent?.id ? String(exec.agent.id) : ''
        const requestedTaskId = args.taskId ? String(args.taskId).trim() : undefined
        const requestedIdentifier = args.identifier ? String(args.identifier).trim() : undefined
        let boundTaskId: string | undefined
        if (sessionId) {
          const tasks = await tickets.listTasks()
          const bound = tasks.find(t => t.sessionId === sessionId)
          if (bound) {
            boundTaskId = bound.taskId
            if (requestedTaskId && requestedTaskId !== bound.taskId) throw new HarnessError('当前执行会话只能读取自己绑定的任务上下文', 'XINGTU_TICKET_SESSION_MISMATCH')
            if (requestedIdentifier && requestedIdentifier.toLowerCase() !== String(bound.identifier).toLowerCase()) throw new HarnessError('当前执行会话不能按其他编号读取任务上下文', 'XINGTU_TICKET_SESSION_MISMATCH')
          }
        }
        const taskId = requestedTaskId || boundTaskId
        if (!taskId && !requestedIdentifier) throw new HarnessError('请提供 taskId 或 identifier；执行会话内可省略以读取自身任务', 'XINGTU_TICKET_ARGS')
        if (!taskId && requestedIdentifier) {
          const tasks = await tickets.listTasks()
          const hit = tasks.find(t => String(t.identifier).toLowerCase() === requestedIdentifier.toLowerCase())
          if (!hit) throw new HarnessError(`未找到编号 ${requestedIdentifier} 的任务；请确认已同步或使用归档查询`, 'XINGTU_TICKET_NOT_FOUND')
        }
        return tickets.readTaskContext({
          taskId,
          identifier: requestedIdentifier,
          view: args.view,
          planVersion: args.planVersion,
          includeBody: args.includeBody,
          limit: args.limit,
        })
      })
    },
  }))

  register(defineTool({
    name: 'xingtu_task_drive',
    description: '手动驱动单条星图工单走双轨：ingest（分诊并建任务）、bind（把已有来源会话绑定到任务，不新建会话）、dispatch（派新会话执行）、pause（暂停执行并退回排队）、correct（纠正派错单：取消并归档旧派单会话、按修正后的场景重派；来源会话自动绑定只解除绑定不归档原会话）、get（查任务状态）、list（列出全部任务）。用于验证/兜底单条流程，不触发全量同步。',
    parameters: {
      action: { type: 'string', required: true, description: 'ingest、bind、dispatch、pause、correct、get 或 list' },
      ticketId: { type: 'string', description: '工单 id（action=ingest 时必填；action=get 时二选一）' },
      taskId: { type: 'string', description: '任务 id（action=dispatch/get 时用）' },
      sessionId: { type: 'string', description: 'action=bind 时必填：已完成任务并生成工单的来源会话 id（session-...）；绑定后复用该会话，不新建执行会话' },
      identifier: { type: 'string', description: '星图编号，如 XT-EXAMPLE-ID（action=ingest 的便捷入口，内部解析成 ticketId）' },
      sceneId: { type: 'string', description: 'action=correct 时的新场景/工作空间 id；省略则保持当前场景' },
      expectedDispatchId: { type: 'string', description: 'action=correct 时可选的乐观锁：任务当前 dispatchId 必须与它一致才执行' },
      redispatch: { type: 'boolean', description: 'action=correct 时是否立即重派；默认 true，false 表示只停止旧派单并退回排队' },
      reason: { type: 'string', description: 'action=correct 时的纠正原因，写入审计与旧派单失败说明' },
    },
    output,
    async execute(args) {
      return wrap(async () => {
        if (args.action === 'list') return { tasks: await tickets.listTasks() }
        if (args.action === 'get') {
          const task = args.taskId
            ? await tickets.getTaskById(args.taskId)
            : args.ticketId ? await tickets.getTask(args.ticketId) : undefined
          return { task: task ?? null }
        }
      if (args.action === 'dispatch') {
        // 工具是人工/Agent 主动派单，绕过场景开关，但只影响这一条。
        const task = await tickets.dispatchTask(requireValue(args.taskId, 'taskId'), { force: true })
        return { task }
      }
        if (args.action === 'pause') {
          // 暂停：取消正在跑的会话轮次，任务退回「排队中」，不会留下后台烧 token 的会话。
          return { task: await tickets.pauseTask(requireValue(args.taskId, 'taskId')) }
        }
        if (args.action === 'bind') {
          return { task: await tickets.bindTaskSession(requireValue(args.taskId, 'taskId'), requireValue(args.sessionId, 'sessionId'), 'user') }
        }
      if (args.action === 'correct') {
        return await tickets.correctTaskDispatch(requireValue(args.taskId, 'taskId'), {
          sceneId: args.sceneId,
          expectedDispatchId: args.expectedDispatchId,
          redispatch: args.redispatch !== false,
          reason: args.reason,
        })
      }
        if (args.action === 'ingest') {
          let ticketId = args.ticketId
          if (!ticketId && args.identifier) {
            const env = await activeEnvironment(tickets)
            const { items } = await tickets.listTickets({ query: args.identifier, limit: 5 })
            const hit = items.find(t => t.identifier === args.identifier)
            if (hit) ticketId = hit.ticketId
            else return { error: `未在本地找到编号 ${args.identifier} 的工单；请先同步。`, environmentId: env }
          }
          const task = await tickets.ingestTask(requireValue(ticketId, 'ticketId'))
          return { task }
        }
        throw new HarnessError('action 只能是 ingest、bind、dispatch、pause、correct、get 或 list', 'XINGTU_TICKET_ARGS')
      })
    },
  }))
}
