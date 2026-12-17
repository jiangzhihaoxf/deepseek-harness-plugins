/**
 * 离线回归：会话先完成任务、再通过插件生成星图工单/任务时，自动绑定来源会话。
 * 覆盖：不新建执行会话；任务/工单状态推进；来源会话可提交结果；看门狗不误判；
 * 补绑旧任务（bind）；暂停/纠正不取消或归档用户原会话。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
const { TicketService } = mod

const problems = []
const check = (condition, message) => {
  if (condition) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}
const reject = async (fn, pattern, message) => {
  let error
  try { await fn() } catch (caught) { error = caught }
  check(Boolean(error) && pattern.test(error.message), `${message}${error ? `（实际：${error.message.slice(0, 120)}）` : ''}`)
}
const NOW = new Date().toISOString()

function memoryDomain() {
  const tables = new Map()
  const table = name => {
    if (!tables.has(name)) tables.set(name, new Map())
    const store = tables.get(name)
    return {
      get: key => store.get(key),
      entries: () => store.entries(),
      keys: () => store.keys(),
      get size() { return store.size },
      async put(key, value) { store.set(key, value) },
      async delete(key) { return store.delete(key) },
      async deleteMany(keys) { let n = 0; for (const k of keys) if (store.delete(k)) n++; return n },
      async update(key, fn) { if (!store.has(key)) throw new Error(`missing key ${key}`); const next = fn(store.get(key)); store.set(key, next); return next },
    }
  }
  let globalValue = { auditSeq: 0, scheduleId: '' }
  return { name: 'xingtu_ticket', table, global: { get: () => globalValue, set: async v => { globalValue = v } }, async close() {} }
}

const domain = memoryDomain()
const credentials = new Map()
const fakeCredentials = {
  async resolve(ref) { const v = credentials.get(ref); return v ? { value: v } : undefined },
  async set(ref, value) { credentials.set(ref, value) },
  async describe(ref) { return { configured: credentials.has(ref) } },
}
const sessionCalls = { create: 0, prompt: 0, cancel: 0, selectModel: 0, archived: [] }
const sessionController = {
  async create(request) { sessionCalls.create += 1; return { sessionId: `session-new-${sessionCalls.create}`, agentPreset: request.agentPreset } },
  async prompt() { sessionCalls.prompt += 1; return { accepted: true } },
  async cancel() { sessionCalls.cancel += 1; return {} },
}
const workspaceRegistry = {
  archivedSessionIds: [],
  async archiveSession(sessionId) { workspaceRegistry.archivedSessionIds.push(sessionId); sessionCalls.archived.push(sessionId) },
  async resolveByPath() { return undefined },
}
const config = mod.Config['~standard'].validate({}).value
config.autoTrackEnabled = true
config.execProvider = ''
config.execModel = ''
const ctx = new Context()
ctx.get = name => ({ credentials: fakeCredentials, sessionController, workspaceRegistry })[name]
ctx.logger = { warn() {}, info() {}, error() {}, debug() {} }
Object.defineProperty(ctx, 'storageDomain', { value: { open: async () => domain, get: () => domain, closeAll: async () => {} }, configurable: true })
ctx.tools = { register() {} }

const service = new TicketService(ctx, config)
await service.ready()
const envId = await service.saveEnvironment({ name: '回归环境', baseUrl: 'http://127.0.0.1:9', account: 'qa', password: 'test-secret', enabled: true })
const sceneId = await service.saveScene({ name: '福州电子缴费-缴费平台', cwd: process.cwd(), autoDispatch: true })
await domain.table('scenes').update(sceneId, raw => ({ ...raw, autoDispatch: true }))

let createdSeq = 0
function makeFakeAdapter(options = {}) {
  const calls = []
  const items = new Map()
  const projects = [{ id: 'p-fz', name: '福州市电子缴费公共服务平台及相关服务运维（2026年）项目' }]
  const currentUserId = options.userId ?? 'u1'
  const head = options.head ?? 'u1'
  const headName = options.headName ?? '负责人'
  const adapter = {
    calls,
    async myProjects() { return projects },
    async resolveUserId() { return currentUserId },
    async addItem(payload) {
      calls.push(['addItem', payload])
      createdSeq += 1
      const id = `21331460${String(createdSeq).padStart(8, '0')}`
      const identifier = `2612160${String(createdSeq + 20)}`
      items.set(id, {
        id, identifier, title: payload.title, content: payload.content ?? '', type: payload.type,
        priority: payload.priority, difficulty: payload.difficulty, processStatus: 'submitTest', closeStatus: 0, completeRate: 100,
        startTime: '2026-12-16 18:21:59', endTime: null, head, headName, testHead: '', members: [],
        projectName: projects[0].name,
      })
      return { id, raw: { identifier } }
    },
    async itemDetail(id) {
      calls.push(['itemDetail', id])
      if (id.startsWith('21331460')) return JSON.parse(JSON.stringify(items.get(id)))
      throw new Error('not found')
    },
    async subsequentStatuses() { return [{ code: 'submitTest', name: '已提交测试' }, { code: 'progress', name: '处理中' }] },
    async editContent(id, title, content) { const it = items.get(id); if (it) { it.title = title; it.content = content } return null },
    async setCompleteRate(id, completeRate) { const it = items.get(id); if (it) it.completeRate = completeRate; return null },
    async setProcessStatus(id, status) { const it = items.get(id); if (it) it.processStatus = status; return null },
    async editStartTime(id, startTime) { const it = items.get(id); if (it) it.startTime = startTime; return null },
    async editEndTime(id, endTime) { const it = items.get(id); if (it) it.endTime = endTime; return null },
    async hoursByDate() { return [] },
    async reportHours() { return null },
  }
  return adapter
}

console.log('\n[1] 会话内调用 create：自动绑定来源会话，不新建会话（即使场景开启自动执行）')
const adapter = makeFakeAdapter()
service.adapter = async () => adapter
const toolDefs = []
mod.registerTools(service, tool => toolDefs.push(tool))
const publishTool = toolDefs.find(tool => tool.name === 'xingtu_ticket_publish')
const originSession = 'session-a3cd1ed2-5b6a-4626-927a-c1b010f379d8'
const exec = { agent: { id: originSession }, signal: new AbortController().signal }
const created = await publishTool.execute({
  action: 'create', confirm: true, projectId: 'p-fz', type: 'demand',
  title: '【需求】有福青年卡离线码增加旧链路动态开关（兼容SDK3.9未发版）',
  detail: '会话完成任务后通过插件生成工单和任务。', priority: 2, difficulty: 2,
}, exec)
check(created.created === true && Boolean(created.task), '工具创建成功并建立本地任务')
check(created.task.sessionId === originSession, '新任务自动绑定到来源会话')
check(String(created.task.sessionOrigin) === 'attached', '任务标记为 attached 来源会话绑定')
check(Boolean(created.task.dispatchId), '生成绑定用的派单记录 id')
check(['IMPLEMENTING', 'AUTO_RUNNING'].includes(created.task.status), `任务不落在 QUEUED（实际 ${created.task.status}）`)
check(created.ticket.executionStatus === '执行中', '本地工单从待派单推进为执行中')
check(sessionCalls.create === 0 && sessionCalls.prompt === 0, '自动绑定不创建新会话、不发送 Prompt')
const dispatch = await service.getDispatch(created.task.dispatchId)
check(dispatch.origin === 'attached' && dispatch.sessionId === originSession && dispatch.status === 'running', '派单记录标记 attached 并指向来源会话')
let audits = await service.listAudit(created.ticket.ticketId, 50)
check(audits.some(a => a.action === 'task.session-bound' && a.detail.includes(originSession) && a.detail.includes('不新建执行会话')), '写入 task.session-bound 审计')

console.log('\n[2] 来源会话可直接提交结果；其他会话被拒绝')
await reject(() => service.submitResult(created.task.taskId, { outcome: 'COMPLETED', resultMarkdown: '冒充' }, 'session-other'), /旧会话无权|mismatch/, '其他会话不能提交该任务结果')
const submitted = await service.submitResult(created.task.taskId, {
  outcome: 'COMPLETED', resultMarkdown: '已完成离线码旧链路开关改造，24 个用例通过。', changedFiles: ['SdkOfflineController.java'], verification: ['JUnit 24/24 通过'],
}, originSession)
check(submitted.status === 'WAIT_REVIEW' && submitted.resultOutcome === 'COMPLETED', '来源会话提交结果后进入待验收')
const accepted = await service.acceptTask(created.task.taskId)
check(accepted.status === 'DONE' && Boolean(accepted.acceptedAt), '待验收可被人工验收并归档')

console.log('\n[3] 看门狗/会话事件不会误判自动绑定的来源会话')
const adapter2 = makeFakeAdapter()
service.adapter = async () => adapter2
const created2 = await service.createXingtuItem({ projectId: 'p-fz', type: 'demand', title: '【需求】看门狗不误判绑定会话', detail: 'x' }, true, 'agent', originSession)
const attachedDispatch = await service.getDispatch(created2.task.dispatchId)
const longAgo = new Date(Date.now() - 240 * 60_000).toISOString()
await domain.table('dispatches').put(attachedDispatch.dispatchId, { ...attachedDispatch, createdAt: longAgo, acceptedAt: longAgo, startedAt: longAgo, heartbeatAt: longAgo })
const changed = await service.watchdogTick()
check(!changed.some(d => d.dispatchId === attachedDispatch.dispatchId), '看门狗跳过 attached 派单，不标记 stall/timeout')
check((await service.getTicket(created2.ticket.ticketId)).executionStatus === '执行中', '工单仍保持执行中，不被误判异常')
await service.markInterrupted(originSession)
check((await service.getDispatch(attachedDispatch.dispatchId)).status === 'running', '宿主会话释放事件不把 attached 派单标记失败')

console.log('\n[4] 补绑已有任务的入口（bind）幂等且拒绝改绑到其他会话')
const tk = {
  ticketId: `${envId}:legacy-item-1`, environmentId: envId, itemId: 'legacy-item-1', identifier: 'XT-EXAMPLE-ID',
  projectId: 'p-fz', projectName: '福州市电子缴费公共服务平台及相关服务运维（2026年）项目', moduleName: '', versionName: '', type: 'demand',
  title: '【需求】补绑已有任务', detail: 'x', creator: 'QA', head: 'u1', headName: '负责人', testHead: '', members: [], remotePriority: '2', localPriority: 'P1', severity: '',
  processStatus: 'submitTest', closeStatus: 0, completeRate: 100, remoteClosed: false, sceneId, executionStatus: '待派单', plannedStartAt: '', plannedEndAt: '',
  createTime: '', remoteHours: 0, localHours: 0, responseDraft: '', responses: [], myRole: 'head', source: 'sync', syncState: 'new', remoteVersion: '', localRevision: 0,
  createdAt: NOW, updatedAt: NOW, lastSyncAt: NOW, lastRefreshAt: '', hoursDate: '', attachments: [], remoteUpdateTime: '',
}
await domain.table('tickets').put(tk.ticketId, tk)
const legacyTask = await service.ingestTask(tk.ticketId)
check(!legacyTask.sessionId && ['PLANNING', 'QUEUED'].includes(legacyTask.status), '补绑前任务未绑定会话且尚未进入实施')
const bound = await service.bindTaskSession(legacyTask.taskId, originSession, 'user')
check(bound.sessionId === originSession && bound.sessionOrigin === 'attached' && bound.status === 'IMPLEMENTING', '补绑后任务绑定来源会话并进入实施状态')
check((await service.getTicket(tk.ticketId)).executionStatus === '执行中', '补绑后工单执行状态同步推进为执行中')
const again = await service.bindTaskSession(legacyTask.taskId, originSession, 'user')
check(again.dispatchId === bound.dispatchId, '重复绑定同一会话幂等，不产生新派单')
const dispatchCount = (await service.listDispatches(tk.ticketId)).length
check(dispatchCount === 1, '补绑只生成一条 attached 派单记录')
await reject(() => service.bindTaskSession(legacyTask.taskId, 'session-other', 'user'), /已绑定会话|不能自动改绑/, '已绑定任务不能被静默改绑到其他会话')
check(sessionCalls.create === 0, '补绑同样不创建新会话')

console.log('\n[5] 解除绑定/纠正不取消、不归档用户来源会话')
const paused = await service.pauseTask(legacyTask.taskId)
check(paused.status === 'QUEUED' && paused.sessionId === '' && paused.sessionOrigin === '', '暂停/解除绑定把任务退回排队并清除会话引用')
check(sessionCalls.cancel === 0, '解除 attached 绑定不会 cancel 用户来源会话')
check((await service.getDispatch(bound.dispatchId)).status === 'cancelled', '原 attached 派单标记 cancelled')
check((await service.getTicket(tk.ticketId)).executionStatus === '待派单', '工单退回待派单')
const boundAgain = await service.bindTaskSession(legacyTask.taskId, originSession, 'user')
const corrected = await service.correctTaskDispatch(legacyTask.taskId, { redispatch: false, reason: '切换场景' })
check(corrected.task.sessionId === '' && corrected.task.status === 'QUEUED', '纠正只解除绑定并退回排队')
check(sessionCalls.cancel === 0 && sessionCalls.archived.length === 0, '纠正 attached 任务不取消、不归档用户来源会话')
check(corrected.warnings.some(w => w.includes('保留') && w.includes(originSession)), '纠正结果明确提示保留了来源会话')
void boundAgain

console.log('\n[6] 非会话来源（UI/Remote）保持原行为：可自动分诊并派新会话')
const adapter3 = makeFakeAdapter()
service.adapter = async () => adapter3
const remoteCreated = await service.createXingtuItem({ projectId: 'p-fz', type: 'demand', title: '【需求】非会话来源创建', detail: 'x', sceneId }, true, 'user')
check(Boolean(remoteCreated.task) && Boolean(remoteCreated.task.sessionId) && remoteCreated.task.sessionOrigin === 'dispatch', '无来源会话时仍由调度创建并标记 dispatch 会话')
check(sessionCalls.create >= 1, '非会话来源的自动派发路径未被破坏')

console.log('\n[7] 异常任务手动绑定现有会话后回到执行中')
const failedTk = {
  ...tk,
  ticketId: `${envId}:failed-item-1`, itemId: 'failed-item-1', identifier: 'XT-EXAMPLE-ID', title: '【需求】异常任务手动绑定',
  executionStatus: '异常',
}
await domain.table('tickets').put(failedTk.ticketId, failedTk)
const failedTask = await service.ingestTask(failedTk.ticketId)
await domain.table('tasks').update(failedTask.taskId, () => ({ ...failedTask, status: 'FAILED' }))
const revived = await service.bindTaskSession(failedTask.taskId, originSession, 'user')
check(revived.status === 'IMPLEMENTING' && revived.sessionId === originSession && revived.sessionOrigin === 'attached', '异常任务绑定会话后状态恢复为实施中')
check((await service.getTicket(failedTk.ticketId)).executionStatus === '执行中', '异常工单绑定会话后本地执行状态恢复为执行中')
const liveUsers = await service.listTasks()
check(liveUsers.some(t => t.taskId === failedTask.taskId && t.status === 'IMPLEMENTING'), '任务列表可查到已恢复绑定的任务')

console.log('\n[8] 负责人非我：不自动绑定/自动派发，必须人工发起')
const adapterOther = makeFakeAdapter({ userId: 'u1', head: 'u2', headName: '王洋' })
service.adapter = async () => adapterOther
const createCallsBefore = sessionCalls.create
const createdOther = await service.createXingtuItem({
  projectId: 'p-fz', type: 'demand', title: '【需求】负责人非我会话创建', detail: 'x', head: 'u2', sceneId,
}, true, 'agent', originSession)
check(createdOther.ticket.myRole !== 'head', '负责人非当前账号时，本地工单角色不是 head')
check(Boolean(createdOther.task) && !createdOther.task.sessionId && !createdOther.task.dispatchId, '负责人非我：不自动绑定来源会话')
check(createdOther.task.status === 'QUEUED', '负责人非我：任务停在待执行，不自动进入执行中')
check(sessionCalls.create === createCallsBefore, '负责人非我：创建流程没有新建会话')
check((await service.listAudit(createdOther.ticket.ticketId, 50)).some(a => a.action === 'task.session-bind-skipped' && a.detail.includes('人工发起')), '写入跳过自动绑定的审计')
check(createdOther.note.includes('未自动绑定') && createdOther.note.includes('人工'), '创建结果提示需人工发起，不误报已绑定')
const manualBoundOther = await service.bindTaskSession(createdOther.task.taskId, originSession, 'user')
check(manualBoundOther.sessionId === originSession && manualBoundOther.sessionOrigin === 'attached' && manualBoundOther.status === 'IMPLEMENTING', '负责人非我的任务可由人工 bind 后进入执行中')

const autoOtherTk = {
  ...tk,
  ticketId: `${envId}:other-head-sync-1`, itemId: 'other-head-sync-1', identifier: 'XT-EXAMPLE-ID',
  title: '【需求】负责人非我同步不自动派发', head: 'u2', headName: '王洋', myRole: 'member',
  processStatus: 'progress', executionStatus: '待派单', sceneId,
}
await domain.table('tickets').put(autoOtherTk.ticketId, autoOtherTk)
const autoCallsBefore = sessionCalls.create
const autoOtherTask = await service.autoIngestAfterSync(autoOtherTk.ticketId)
check(!autoOtherTask.sessionId && autoOtherTask.status === 'QUEUED', '负责人非我：同步后不自动派发，任务保持待执行')
check(sessionCalls.create === autoCallsBefore, '负责人非我：同步流程没有新建会话')

console.log('\n[9] listTickets：负责人非我独立筛选 + 默认排序靠后/结果终态最后')
const sortTickets = [
  { ...tk, ticketId: `${envId}:sort-mine`, itemId: 'sort-mine', identifier: 'XT-EXAMPLE-ID', title: '我的待执行', projectId: 'p-sort-test', myRole: 'head', localPriority: 'P3', executionStatus: '待派单', processStatus: 'progress', remoteClosed: false, createTime: '2026-12-16 09:00:00' },
  { ...tk, ticketId: `${envId}:sort-other`, itemId: 'sort-other', identifier: 'XT-EXAMPLE-ID', title: '非我负责的待执行', projectId: 'p-sort-test', myRole: 'member', localPriority: 'P0', executionStatus: '待派单', processStatus: 'progress', remoteClosed: false, createTime: '2026-12-16 10:00:00' },
  { ...tk, ticketId: `${envId}:sort-running`, itemId: 'sort-running', identifier: 'XT-EXAMPLE-ID', title: '负责人非我的执行中', projectId: 'p-sort-test', myRole: 'member', localPriority: 'P2', executionStatus: '执行中', processStatus: 'progress', remoteClosed: false, createTime: '2026-12-16 08:00:00' },
  { ...tk, ticketId: `${envId}:sort-result`, itemId: 'sort-result', identifier: 'XT-EXAMPLE-ID', title: '已通过待复核', projectId: 'p-sort-test', myRole: 'head', localPriority: 'P0', executionStatus: '待派单', processStatus: 'tested', remoteClosed: false, createTime: '2026-12-16 11:00:00' },
]
for (const row of sortTickets) await domain.table('tickets').put(row.ticketId, row)
const sortedAll = await service.listTickets({ projectId: 'p-sort-test', limit: 100 })
check(sortedAll.items[0]?.title === '负责人非我的执行中', '默认排序：执行中的任务排最前')
const mineIndex = sortedAll.items.findIndex(t => t.title === '我的待执行')
const otherIndex = sortedAll.items.findIndex(t => t.title === '非我负责的待执行')
const resultIndex = sortedAll.items.findIndex(t => t.title === '已通过待复核')
check(mineIndex >= 0 && otherIndex > mineIndex, '默认排序：同状态桶内负责人是我的排在负责人非我之前')
check(resultIndex === sortedAll.items.length - 1, '默认排序：tested 结果终态排在最后')
const otherOnly = await service.listTickets({ projectId: 'p-sort-test', ownerScope: 'others', limit: 100 })
check(otherOnly.items.length === 2 && otherOnly.items.every(t => t.myRole !== 'head'), 'ownerScope=others 只返回负责人非我的任务')
const mineOnly = await service.listTickets({ projectId: 'p-sort-test', ownerScope: 'mine', limit: 100 })
check(mineOnly.items.length === 2 && mineOnly.items.every(t => t.myRole === 'head'), 'ownerScope=mine 只返回负责人是我的任务')

console.log('\n[10] 任务残留失败派单的旧 sessionId 时，允许手动改绑新会话')
const staleSid = 'session-fcacabae-7694-4fc6-a61c-a2e3618eeaec'
const newSid = 'session-40e03467-d5b5-4566-b023-b1d234db55a8'
const staleTk = {
  ...tk,
  ticketId: `${envId}:stale-bind-1`, itemId: 'stale-bind-1', identifier: 'XT-EXAMPLE-ID', title: '漏洞修复',
  projectId: 'p-stale-bind', myRole: 'head', head: 'u1', headName: 'your-real-name',
  processStatus: 'progress', executionStatus: '异常', remoteClosed: false,
}
await domain.table('tickets').put(staleTk.ticketId, staleTk)
const staleTask = await service.ingestTask(staleTk.ticketId)
const oldFailedDispatchId = 'dsp_stale_failed_1'
const templateDispatch = await service.getDispatch(bound.dispatchId)
await domain.table('dispatches').put(oldFailedDispatchId, {
  ...templateDispatch,
  dispatchId: oldFailedDispatchId,
  ticketId: staleTk.ticketId,
  sessionId: staleSid,
  origin: 'dispatch',
  status: 'failed',
  failure: '执行会话已关闭或消失',
  endedAt: NOW,
  createdAt: NOW,
})
await domain.table('tasks').put(staleTask.taskId, {
  ...staleTask,
  status: 'QUEUED',
  sessionId: staleSid,
  dispatchId: oldFailedDispatchId,
  sessionOrigin: '',
})
const rebound = await service.bindTaskSession(staleTask.taskId, newSid, 'user')
check(rebound.sessionId === newSid && rebound.dispatchId !== oldFailedDispatchId && rebound.sessionOrigin === 'attached', '旧派单已失败时，手动绑定新会话成功并替换任务会话引用')
check(rebound.status === 'IMPLEMENTING', '手动改绑后任务恢复实施中')
check((await service.getTicket(staleTk.ticketId)).executionStatus === '执行中', '手动改绑后工单恢复执行中')
check((await service.getDispatch(oldFailedDispatchId)).status === 'failed', '旧失败派单保留为历史失败记录，不删除')
const reboundDispatch = await service.getDispatch(rebound.dispatchId)
check(reboundDispatch.status === 'running' && reboundDispatch.sessionId === newSid && reboundDispatch.origin === 'attached', '新绑定的 attached 派单指向新会话')
check((await service.listAudit(staleTk.ticketId, 50)).some(a => a.action === 'task.session-bound' && a.detail.includes(staleSid) && a.detail.includes('已释放')), '改绑审计记录释放旧失效会话')

if (problems.length) {
  console.error(`\nSESSION BINDING TESTS FAILED (${problems.length}):`)
  for (const problem of problems) console.error(' -', problem)
  process.exit(1)
}
console.log('\nSESSION BINDING TESTS OK')
