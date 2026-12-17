/**
 * 离线回归：重启后旧失败/来源会话绑定不得永久占用并发名额。
 * 纯内存 domain + 假 Agent/sessionController，不访问真实星图、DSH profile 或桌面，不改动业务数据。
 *
 * 故障形态：两条旧版本来源会话自动绑定任务缺 sessionOrigin/origin，任务状态残留 IMPLEMENTING，
 * 当前派单已 failed；同时只有一条真正未结束的插件派单。修复后并发只数这条真实派单，
 * 新任务可在上限内正常派发，满额仍然拒绝创建；失败派单真实释放名额，且不自动重试任务。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
const { TicketService } = mod
const problems = []
const check = (condition, message) => {
  if (condition) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}
const NOW = new Date().toISOString()

function memoryDomain() {
  const tables = new Map()
  const table = name => {
    if (!tables.has(name)) tables.set(name, new Map())
    const store = tables.get(name)
    return {
      get: key => store.get(key), entries: () => store.entries(), keys: () => store.keys(), get size() { return store.size },
      async put(key, value) { store.set(key, value) }, async delete(key) { return store.delete(key) },
      async deleteMany(keys) { let n = 0; for (const key of keys) if (store.delete(key)) n += 1; return n },
      async update(key, fn) { if (!store.has(key)) throw new Error(`missing ${name}/${key}`); const next = fn(store.get(key)); store.set(key, next); return next },
    }
  }
  let globalValue = { auditSeq: 0, scheduleId: '' }
  return { name: 'xingtu_ticket', table, global: { get: () => globalValue, set: async value => { globalValue = value } }, async close() {} }
}

const domain = memoryDomain()
const events = []
let sessionSeq = 0
const sessionController = {
  async create(request) {
    const sessionId = `session-slot-live-${++sessionSeq}`
    events.push(['create', sessionId, request.agentPreset ?? ''])
    return { sessionId, agentPreset: request.agentPreset }
  },
  async prompt(request) { events.push(['prompt', request.sessionId]); return { accepted: true } },
  async cancel(request) { events.push(['cancel', request.sessionId]); return { accepted: true } },
}
const workspaceRegistry = {
  archivedSessionIds: [],
  async archiveSession(sessionId) { events.push(['archive', sessionId]) },
  async resolveByPath() { return undefined },
}
const credentials = new Map()
const fakeCredentials = {
  async resolve(ref) { const value = credentials.get(ref); return value ? { value } : undefined },
  async set(ref, value) { credentials.set(ref, value) },
  async describe(ref) { return { configured: credentials.has(ref) } },
}
const ctx = new Context()
ctx.get = name => ({ sessionController, workspaceRegistry, credentials: fakeCredentials })[name]
ctx.logger = { warn() {}, info() {}, error() {}, debug() {} }
Object.defineProperty(ctx, 'storageDomain', { value: { open: async () => domain, get: () => domain, closeAll: async () => {} }, configurable: true })
ctx.tools = { register() {} }
const config = mod.Config['~standard'].validate({}).value
config.autoTrackEnabled = true
config.execProvider = ''
config.execModel = ''
const service = new TicketService(ctx, config)
await service.ready()
const envId = await service.saveEnvironment({ name: '并发名额离线回归', baseUrl: 'http://127.0.0.1:9', account: 'qa', password: 'test-only', enabled: true })
const sceneId = await service.saveScene({ name: '并发回归场景', cwd: process.cwd(), autoDispatch: false })
await service.saveExecutionSettings({ maxConcurrent: 2 })

let ticketSeq = 0
async function makeQueuedTask(identifier, title) {
  ticketSeq += 1
  const ticketId = `${envId}:slot-test-${ticketSeq}`
  await domain.table('tickets').put(ticketId, {
    ticketId, environmentId: envId, itemId: `slot-test-${ticketSeq}`, identifier,
    projectId: 'slot-test-project', projectName: '并发名额离线回归项目', moduleName: '', versionName: '', type: 'demand', title,
    detail: '仅用于离线回归，不访问真实星图。', creator: 'QA', head: 'u1', headName: '负责人', testHead: '', members: [],
    remotePriority: '2', localPriority: 'P1', severity: '', processStatus: 'progress', closeStatus: 0, completeRate: 0, remoteClosed: false,
    sceneId, executionStatus: '待派单', plannedStartAt: '', plannedEndAt: '', createTime: '', remoteHours: 0, localHours: 0, responseDraft: '', responses: [],
    myRole: 'head', source: 'sync', syncState: 'synced', remoteVersion: '', localRevision: 0, createdAt: NOW, updatedAt: NOW,
    lastSyncAt: NOW, lastRefreshAt: '', hoursDate: '', attachments: [], remoteUpdateTime: '',
  })
  const task = await service.ingestTask(ticketId)
  check(task.status === 'QUEUED' && !task.sessionId, `前置：${identifier} 入箱后未自动派发`)
  return task
}

/** 复现旧版本落盘形态：任务和派单均无 origin 字段，只有历史绑定 note（无 requestId、无起始指令）。 */
async function seedLegacyAttached(task, sessionId, dispatchStatus, createdAt = NOW) {
  const dispatchId = `dsp_legacy_slot_${task.taskId}`
  await domain.table('dispatches').put(dispatchId, {
    dispatchId, ticketId: task.ticketId, attemptNo: 1, idempotencyKey: `${task.ticketId}#legacy-attached`,
    sceneId, sceneName: '并发回归场景', workspaceId: '', cwd: process.cwd(), sessionId, agentPreset: '', execProvider: '', execModel: '',
    status: dispatchStatus, note: '来源会话自动绑定（复用原会话，不新建执行会话）', prompt: '', requestId: '',
    createdAt, acceptedAt: createdAt, startedAt: createdAt, heartbeatAt: createdAt, endedAt: dispatchStatus === 'failed' ? NOW : '',
    lastEventSeq: 0, failure: dispatchStatus === 'failed' ? '执行会话已关闭或消失' : '', watchdogLevel: 'ok', watchdogMessage: '',
  })
  await domain.table('tasks').put(task.taskId, { ...task, status: 'IMPLEMENTING', sessionId, dispatchId })
}

console.log('\n[1] 旧来源会话绑定：缺显式 origin 时只读派生 attached，且不占插件并发')
const legacyFailed = await makeQueuedTask('XT-EXAMPLE-ID', '旧来源会话绑定（重启后派单失败）')
const legacyRunning = await makeQueuedTask('XT-EXAMPLE-ID', '旧来源会话绑定（旧记录缺 origin）')
const legacyFailedSid = 'session-qa-legacy-attached-failed'
const legacyRunningSid = 'session-qa-legacy-attached-running'
const oldStamp = new Date(Date.now() - 240 * 60_000).toISOString()
await seedLegacyAttached(legacyFailed, legacyFailedSid, 'failed')
await seedLegacyAttached(legacyRunning, legacyRunningSid, 'running', oldStamp)
check((await service.getTaskById(legacyFailed.taskId)).sessionOrigin === 'attached', 'getTaskById 只读派生历史来源会话绑定')
check((await service.listTasks()).find(t => t.taskId === legacyRunning.taskId)?.sessionOrigin === 'attached', 'listTasks 同样派生 attached，供任务详情与看门狗使用')
check(!Object.prototype.hasOwnProperty.call(domain.table('tasks').get(legacyFailed.taskId), 'sessionOrigin')
  && domain.table('dispatches').get(`dsp_legacy_slot_${legacyFailed.taskId}`).origin === undefined, '读取派生不改写旧任务/派单的存储行')
check(await service.runningTaskCount() === 0, '两条历史来源会话（即使一条派单记录仍未结束）不计入插件并发槽位')
const watchdogChanged = await service.watchdogTick()
check(watchdogChanged.length === 0 && (await service.getDispatch(`dsp_legacy_slot_${legacyRunning.taskId}`)).watchdogLevel === 'ok', '看门狗跳过无 origin 的历史 attached 派单，不误判停滞')
const legacyReleased = await service.getTaskById(legacyFailed.taskId)
check(legacyReleased.status === 'QUEUED' && !legacyReleased.sessionId && !legacyReleased.dispatchId && legacyReleased.sessionOrigin === '', '看门狗释放旧来源绑定中当前派单已 failed 的 stale 任务指针并退回排队')
check((await service.getTicket(legacyFailed.ticketId)).executionStatus === '待派单' && (await service.getDispatch(`dsp_legacy_slot_${legacyFailed.taskId}`)).status === 'failed', '释放后工单退回待派单，失败派单及历史原样保留')
check((await service.getTaskById(legacyRunning.taskId)).sessionOrigin === 'attached' && (await service.getTaskById(legacyRunning.taskId)).sessionId === legacyRunningSid, '派单仍未结束的历史来源绑定不被抢先清除或当作失败')
const releasedEntries = async () => (await service.listAudit('', 100)).filter(a => a.action === 'task.ended-binding-released')
const releaseCount = (await releasedEntries()).length
await service.watchdogTick()
check((await releasedEntries()).length === releaseCount, '第二轮看门狗不再重复释放或写审计')
await service.markInterrupted(legacyRunningSid)
check((await service.getDispatch(`dsp_legacy_slot_${legacyRunning.taskId}`)).status === 'running', '会话释放事件不把历史 attached 派单标失败')

console.log('\n[2] 实际名额只算尚未结束的插件派单：可派新任务，满额仍拦')
const liveTask = await makeQueuedTask('XT-EXAMPLE-ID', '真实占位的插件执行任务')
const liveDispatched = await service.dispatchTask(liveTask.taskId, { force: true })
const liveSid = liveDispatched.sessionId
check(Boolean(liveSid) && liveDispatched.dispatchId && events.filter(e => e[0] === 'create').length === 1, '前置：一条真实插件派单创建成功')
check(await service.runningTaskCount() === 1, '两个历史来源会话不占槽：真实并发为 1，而不是原故障的 3')
const target = await makeQueuedTask('XT-EXAMPLE-ID', '旧版统一支付平台漏洞修复')
const targetDispatched = await service.dispatchTask(target.taskId, { force: true })
check(Boolean(targetDispatched.sessionId) && targetDispatched.dispatchId && targetDispatched.status === 'PLANNING'
  && events.filter(e => e[0] === 'create').length === 2, '上限 2 下队列任务手动派发成功，不再因历史假占位报未派发')
check(await service.runningTaskCount() === 2, '目标创建后真实并发为 2')
const overflow = await makeQueuedTask('XT-EXAMPLE-ID', '满额时仍应排队')
const overflowResult = await service.dispatchTask(overflow.taskId, { force: true })
check(overflowResult.status === 'QUEUED' && !overflowResult.sessionId && events.filter(e => e[0] === 'create').length === 2, '真实并发已满时仍拒绝创建第三条，容量上限未被绕过')

console.log('\n[3] 真实中断/失败派单立即释放名额；只允许人工重试，不自动重派')
await service.markInterrupted(liveSid)
check((await service.getDispatch(liveDispatched.dispatchId)).status === 'failed' && (await service.getDispatch(liveDispatched.dispatchId)).watchdogLevel === 'interrupted', '真实执行会话消失时派单按原语义标 failed')
const releasedImmediately = await service.getTaskById(liveTask.taskId)
check(releasedImmediately.status === 'QUEUED' && !releasedImmediately.sessionId && !releasedImmediately.dispatchId, '会话中断后立即释放任务失效绑定并退回排队，可马上人工重派')
check((await service.getTicket(liveTask.ticketId)).executionStatus === '待派单', '立即释放后本地工单退回待派单，人工重派可恢复执行中')
check(await service.runningTaskCount() === 1, '名额以派单真实状态为准：失败派单立即不占位，即使任务投影尚未更新')
// 模拟释放前旧代码可能留下的弱投影：任务看起来仍执行中，但当前派单确认 failed；它不能继续占位。
await domain.table('tasks').put(liveTask.taskId, { ...releasedImmediately, status: 'PLANNING', sessionId: liveSid, dispatchId: liveDispatched.dispatchId })
check(await service.runningTaskCount() === 1, '即使任务状态仍停在 PLANNING，当前派单 failed 也不计入真实并发')
const createsBeforeWake = events.filter(e => e[0] === 'create').length
const watchdogAgain = await service.watchdogTick()
check(watchdogAgain.length === 0 && events.filter(e => e[0] === 'create').length === createsBeforeWake, '看门狗轮询不自动重派或创建新会话')
const releasedTask = await service.getTaskById(liveTask.taskId)
check(releasedTask.status === 'QUEUED' && !releasedTask.sessionId && !releasedTask.dispatchId && releasedTask.sessionOrigin === '', '看门狗仍会清理历史上残留的弱执行投影并退回排队')
check((await service.getDispatch(liveDispatched.dispatchId)).status === 'failed' && (await service.listAudit(liveTask.ticketId, 100)).some(a => a.action === 'task.ended-binding-released'), '释放不改写失败派单历史，并记录独立对账审计')
const releaseAuditBeforeSecondTick = (await service.listAudit(liveTask.ticketId, 100)).filter(a => a.action === 'task.ended-binding-released').length
const secondTick = await service.watchdogTick()
check(secondTick.length === 0 && (await service.listAudit(liveTask.ticketId, 100)).filter(a => a.action === 'task.ended-binding-released').length === releaseAuditBeforeSecondTick, '已释放任务幂等，不再重复写审计')
const retried = await service.dispatchTask(overflow.taskId, { force: true })
check(Boolean(retried.sessionId) && retried.dispatchId !== overflowResult.dispatchId && events.filter(e => e[0] === 'create').length === createsBeforeWake + 1, '释放后人工重试原先满额的任务，成功创建新会话')
check(await service.runningTaskCount() === 2, '重试成功后如实占用一个名额')
const liveAfter = await service.getDispatch(liveDispatched.dispatchId)
check(liveAfter.status === 'failed' && liveAfter.failure === '执行会话已关闭或消失', '失败派单历史保留可追溯，未删除或重写')
const failedAudit = await service.listAudit(liveTask.ticketId, 100)
check(failedAudit.some(a => a.action === 'task.dispatched-manually' && a.detail.includes('手动派发')) && failedAudit.some(a => a.action === 'dispatch.interrupted'), '审计区分真实手动派发与看门狗中断')

console.log('\n[4] 对账幂等与纠正历史来源会话绑定：仍识别为 attached，只解绑，不取消/不归档用户来源会话')
const reconciledAtStartup = await service.reconcileEndedTaskBindings()
check(reconciledAtStartup.length === 0, '已由看门狗释放的旧绑定不再被启动对账重复处理，任务保持排队等待人工')
const cancelsBefore = events.filter(e => e[0] === 'cancel').length
const archivesBefore = events.filter(e => e[0] === 'archive').length
const corrected = await service.correctTaskDispatch(legacyRunning.taskId, { redispatch: false, reason: '回归：清理历史来源绑定' })
check(corrected.task.status === 'QUEUED' && !corrected.task.sessionId && corrected.task.sessionOrigin === ''
  && (await service.getDispatch(`dsp_legacy_slot_${legacyRunning.taskId}`)).status === 'cancelled', '纠正停用当前绑定并退回排队，旧派单 cancelled 只读留存')
check(events.filter(e => e[0] === 'cancel').length === cancelsBefore && events.filter(e => e[0] === 'archive').length === archivesBefore, '历史 attached 来源会话不被 cancel 或 archive')
check(corrected.warnings.some(w => w.includes('保留') && w.includes(legacyRunningSid)), '纠正警告明确提示旧来源会话已保留')

console.log('\n[5] 显式 dispatch 不被旧 note 误判为 attached')
// 显式 origin=dispatch 永远优先于历史 note；正常插件派单真实占用槽位。
const explicit = await makeQueuedTask('XT-EXAMPLE-ID', '显式 dispatch 的旧派单')
const explicitSid = 'session-qa-explicit-dispatch'
const explicitDispatchId = 'dsp_explicit_dispatch_origin'
await domain.table('dispatches').put(explicitDispatchId, {
  ...(await service.getDispatch(targetDispatched.dispatchId)), dispatchId: explicitDispatchId, ticketId: explicit.ticketId,
  sessionId: explicitSid, origin: 'dispatch', note: '来源会话绑定（复用原会话，不新建执行会话）', prompt: '', requestId: '', createdAt: oldStamp,
})
await domain.table('tasks').put(explicit.taskId, { ...explicit, status: 'IMPLEMENTING', sessionId: explicitSid, dispatchId: explicitDispatchId })
check((await service.getTaskById(explicit.taskId)).sessionOrigin !== 'attached', '显式 dispatch 不被旧绑定 note 覆盖为 attached')
check(await service.runningTaskCount() === 3, '显式 dispatch 的真实活跃派单仍正常占用名额')
const interruptedOld = await service.markInterrupted(explicitSid)
check((await service.getDispatch(explicitDispatchId)).status === 'failed' && (await service.getTaskById(explicit.taskId)).sessionOrigin !== 'attached', '显式 dispatch 中断不被误当来源绑定而跳过')

console.log('\n[6] 对账只处理当前仍指向已结束派单的活跃残留，不碰已换绑或另有任务')
const recheck = await makeQueuedTask('XT-EXAMPLE-ID', '释放前重读防覆盖')
const staleDuringRace = await makeQueuedTask('XT-EXAMPLE-ID', '陈旧派单 FAILED')
const raceSidOld = 'session-qa-race-old'
const raceSidNew = 'session-qa-race-new'
await seedLegacyAttached(staleDuringRace, raceSidOld, 'failed')
const rebound = await service.bindTaskSession(staleDuringRace.taskId, raceSidNew, 'user')
check(rebound.status === 'IMPLEMENTING' && rebound.sessionId === raceSidNew && rebound.sessionOrigin === 'attached', '前置：人工已把原任务改绑到一个仍活跃的 attached 派单')
await domain.table('dispatches').put('dsp_race_new_running', {
  ...(await service.getDispatch(rebound.dispatchId)),
  dispatchId: 'dsp_race_new_running', ticketId: staleDuringRace.ticketId, sessionId: raceSidNew,
  origin: 'attached', status: 'running', note: '人工切换并绑定现有会话', createdAt: NOW, endedAt: '',
})
await domain.table('tasks').put(staleDuringRace.taskId, { ...rebound, dispatchId: 'dsp_race_new_running' })
await service.reconcileEndedTaskBindings()
const afterRace = await service.getTaskById(staleDuringRace.taskId)
check(afterRace.sessionId === raceSidNew && afterRace.dispatchId === 'dsp_race_new_running' && afterRace.sessionOrigin === 'attached', '对账只以任务当前新派单判断，不因旧 failed 派单仍留历史就清掉新绑定')
const otherStill = await service.getTaskById(recheck.taskId)
check(otherStill.status === 'QUEUED' && !otherStill.sessionId, '未绑定派单的其他任务不被对账改写或派发')

console.log(`\n${problems.length} problem(s)`)
if (problems.length) { console.error('DISPATCH SLOTS SMOKE FAILED'); process.exit(1) }
console.log('DISPATCH SLOTS SMOKE OK')
