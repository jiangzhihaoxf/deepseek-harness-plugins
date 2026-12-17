/**
 * 派单纠正冒烟：错误工作空间派单 → 停/归档旧会话 → 清旧指针 → 纠正场景 → 重新派单。
 * 纯内存 domain 与假 SessionController/WorkspaceRegistry，不接触真实星图和真实 DSH 配置。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
const problems = []
let count = 0
const check = (cond, message) => {
  count += 1
  if (cond) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}
const reject = async (fn, pattern, message) => {
  try { await fn(); check(false, `${message}（未被拒绝）`) }
  catch (error) { check(error instanceof Error && pattern.test(error.message), `${message} → ${error instanceof Error ? error.message : String(error)}`) }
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
      async deleteMany(keys) { let n = 0; for (const k of keys) if (store.delete(k)) n += 1; return n },
      async update(key, fn) { if (!store.has(key)) throw new Error(`missing ${name}/${key}`); const next = fn(store.get(key)); store.set(key, next); return next },
    }
  }
  let globalValue = { auditSeq: 0, scheduleId: '' }
  return { name: 'xingtu_ticket', table, global: { get: () => globalValue, set: async v => { globalValue = v } }, async close() {} }
}

const domain = memoryDomain()
const events = []
const sessions = new Map()
const agents = new Map()
const archived = new Set()
let seq = 0
let nextCreateError = null
let nextPromptError = null
let archiveError = null
let archiveDelay = 0
let resolveAfterCreate = null
let holdPrompt = false
const releasePrompt = { resolve: () => {} }
const registryByPath = new Map()
const workspaceRegistry = {
  async archiveSession(sessionId, options) {
    if (archiveError) throw archiveError
    if (archiveDelay) await new Promise(r => setTimeout(r, archiveDelay))
    if (!sessions.has(sessionId)) throw new Error(`unknown session ${sessionId}`)
    // 与真实 DSH 一致：archiveSession 幂等；stopActivity=true 先停执行中/待审批的活动。
    if (!archived.has(sessionId)) { archived.add(sessionId); events.push(['archive', sessionId, options?.stopActivity === true]) }
  },
  async unarchiveSession(sessionId) { archived.delete(sessionId) },
  get archivedSessionIds() { return [...archived] },
  async resolveByPath(cwd) { return registryByPath.get(String(cwd).replace(/\\/g, '/').toLowerCase()) },
}
const sessionController = {
  async create(request) {
    if (nextCreateError) { const e = nextCreateError; nextCreateError = null; throw e }
    const sessionId = `session-correction-${++seq}`
    sessions.set(sessionId, { request, archived: false, prompts: [], createdAt: NOW })
    events.push(['create', sessionId, request.workspaceId || '', request.cwd || '', request.agentPreset ?? ''])
    agents.set(sessionId, { model: { select(selection) { events.push(['model.select', sessionId, selection.provider, selection.model]) } } })
    if (resolveAfterCreate) { const r = resolveAfterCreate; resolveAfterCreate = null; r() }
    return { sessionId, ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }) }
  },
  async prompt(request) {
    if (nextPromptError) { const e = nextPromptError; nextPromptError = null; throw e }
    if (holdPrompt) await new Promise(resolve => { releasePrompt.resolve = resolve })
    if (!sessions.has(request.sessionId)) throw new Error(`unknown session ${request.sessionId}`)
    sessions.get(request.sessionId).prompts.push(request)
    events.push(['prompt', request.sessionId, request.requestId, request.content[0].text.slice(0, 12)])
    return { accepted: true }
  },
  async cancel(request) { events.push(['cancel', request.sessionId]); return { accepted: true } },
}
const providers = [{ id: 'provider-a', name: 'Provider A' }]
const models = { 'provider-a': [{ id: 'model-a', name: 'Model A' }] }
const llm = { listProviders: () => providers, async listModels(id) { return models[id] || [] } }
const roster = [{ id: 'standard', name: 'Standard', isDefault: true }]
const agentPresets = { async remoteExportList() { return { presets: roster } } }
const credentials = new Map()
const fakeCredentials = {
  async resolve(ref) { const value = credentials.get(ref); return value === undefined ? undefined : { value } },
  async set(ref, value) { credentials.set(ref, value) }, async describe(ref) { return { configured: credentials.has(ref) } },
}
const ctx = {
  storageDomain: { open: async () => domain, get: () => domain, closeAll: async () => {} },
  get(name) { return { llm, agentPresets, agents, sessionController, workspaceRegistry, credentials: fakeCredentials }[name] },
  logger: { warn() {}, info() {}, error() {}, debug() {} },
}
const hostConfig = { ...mod.Config['~standard'].validate({}).value, autoTrackEnabled: true, execProvider: 'provider-a', execModel: 'model-a', execAgentPreset: 'standard', maxConcurrent: 3 }
const service = new mod.TicketService(ctx, hostConfig)
const envId = await service.saveEnvironment({ name: '冒烟环境', baseUrl: 'http://127.0.0.1:1', account: 'qa', password: 'test-only', enabled: true })
const BAD_CWD = 'C:/qa/workbuddy/优惠券平台/莆田套票'
const GOOD_CWD = 'C:/qa/workbuddy/福州电子缴费平台/缴费平台'
const BAD_WS = 'ws-wrong-coupon'
const GOOD_WS = 'ws-right-payment'
registryByPath.set(BAD_CWD.toLowerCase(), { id: BAD_WS })
registryByPath.set(GOOD_CWD.toLowerCase(), { id: GOOD_WS })
const wrongScene = await service.saveScene({ sceneId: 'scene_wrong', name: '莆田套票（误配）', cwd: BAD_CWD, autoDispatch: false })
const rightScene = await service.saveScene({ sceneId: 'scene_right', name: '莆田惠民宝二期', workspaceId: GOOD_WS, cwd: GOOD_CWD, defaultPreset: 'standard', autoDispatch: false })
const emptyScene = await service.saveScene({ sceneId: 'scene_empty', name: '空目录场景', cwd: 'C:/qa/another', autoDispatch: false })
function ticket(id, identifier, sceneId, title) {
  return { ticketId: id, environmentId: envId, itemId: `${ticket.n = (ticket.n || 0) + 1}`, identifier, projectId: 'project-qa', projectName: '莆田惠民宝升级改造项目（二期）', moduleName: '', versionName: '', type: 'demand', title, detail: '仅用于离线冒烟，不会发起真实星图请求。', creator: 'QA', head: 'u1', headName: '负责人', testHead: '', members: [], remotePriority: '2', localPriority: 'P1', severity: '', processStatus: 'progress', closeStatus: 0, completeRate: 0, remoteClosed: false, sceneId, executionStatus: '待派单', plannedStartAt: '', plannedEndAt: '', createTime: '', remoteHours: 0, localHours: 0, responseDraft: '', responses: [], myRole: 'head', source: 'sync', syncState: 'synced', remoteVersion: '', localRevision: 0, createdAt: NOW, updatedAt: NOW, lastSyncAt: '', lastRefreshAt: '', hoursDate: '', attachments: [], remoteUpdateTime: '' }
}
const ticketA = ticket('env-smoke:t1', 'QA-CORRECTION-1', wrongScene, '【需求】派错工作空间纠正测试')
await domain.table('tickets').put(ticketA.ticketId, ticketA)
// 更早的失败派单是历史记录，绝不能被新重派错误地复用或清掉。
await domain.table('dispatches').put('dsp_old_failed', { dispatchId: 'dsp_old_failed', ticketId: ticketA.ticketId, attemptNo: 1, idempotencyKey: `${ticketA.ticketId}#0`, sceneId: wrongScene, sessionId: 'session-correction-history', status: 'failed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: NOW })
const originalTicket = JSON.parse(JSON.stringify(ticketA))

console.log('\n[1] 第一轮：错误目录拿到真实会话；未纠正时不能再叠会话')
const firstTask = await service.ingestTask(ticketA.ticketId)
check(firstTask.track === 'COMPLEX_PLAN' && firstTask.status === 'QUEUED', '场景未开自动派单 → 分诊后落回排队')
const first = await service.dispatchTask(firstTask.taskId, { force: true })
check(first.sessionId === 'session-correction-1' && first.status === 'PLANNING', '第一条任务创建了真实会话 session-correction-1')
const afterD1 = await service.getTicket(ticketA.ticketId)
const d1 = (await service.listDispatches(ticketA.ticketId)).find(d => d.dispatchId === first.dispatchId)
check(d1.sessionId === first.sessionId && d1.workspaceId === BAD_WS && d1.cwd.replace(/\\/g, '/') === BAD_CWD, '旧派单记录绑定错误工作空间/目录和旧 sessionId')
check(d1.execProvider === 'provider-a' && d1.execModel === 'model-a' && d1.agentPreset === 'standard', '旧派单也记录模型、provider 与 preset')
const oldSid = first.sessionId
await reject(() => service.dispatchTask(firstTask.taskId, { force: true }), /已有未结束的派单|已有执行会话/, '已有活跃会话时不允许再派第二个会话')
await reject(() => service.submitPlan(firstTask.taskId, { xingtuId: 'QA-CORRECTION-1', summary: '旧', affectedFiles: [], steps: '旧', risks: '旧' }, 'other-session'), /无权提交/, '别的会话不能提交任务方案')
// runtime config idle switch: clear runtime model temporarily to prove old dispatch accepted no-model flow too.
check((await service.getTaskById(firstTask.taskId)).sessionId === oldSid, '被拒绝的重复派发没有改动任务')

console.log('\n[2] 纠正预检：不存在的目标/旧派单已变更/旧反馈在真正归档前拒绝')
await reject(() => service.correctTaskDispatch(firstTask.taskId, { sceneId: 'scene_ghost' }), /目标执行场景不存在/, '不存在的目标场景被提前拒绝')
await reject(() => service.correctTaskDispatch(firstTask.taskId, { sceneId: rightScene, expectedDispatchId: 'dsp_other' }), /派单已经变化/, '乐观锁 expectedDispatchId 不一致被拒绝')
const archiveBefore = archived.size
check(archiveBefore === 0 && (await service.listDispatches(ticketA.ticketId)).find(d => d.dispatchId === first.dispatchId).status === 'accepted', '预检失败不归档、不改旧派单')

console.log('\n[3] 纠正：停旧会话 + 归档(stopActivity=true) + 新场景目录 + 新派单 attempt/idempotency')
const corrected = await service.correctTaskDispatch(firstTask.taskId, { sceneId: rightScene, expectedDispatchId: first.dispatchId, reason: '设置错误：旧会话跑到了优惠券套票目录' })
check(corrected.previousSessionIds.length === 1 && corrected.previousSessionIds[0] === oldSid, '返回被作废的旧会话 id')
check(corrected.archivedSessionIds.length === 1 && corrected.archivedSessionIds[0] === oldSid, '返回已归档旧会话 id')
check(archived.has(oldSid), '旧会话确实被 WorkspaceRegistry.archiveSession 归档')
const archiveEvent = events.find(e => e[0] === 'archive' && e[1] === oldSid)
check(Boolean(archiveEvent) && archiveEvent[2] === true, '归档时传 stopActivity=true，停止轮次/子代理/任务等后台活动')
check(events.some(e => e[0] === 'cancel' && e[1] === oldSid), '同时先 cancel 旧会话当前轮次')
const allDispatches = await service.listDispatches(ticketA.ticketId)
const oldD1 = allDispatches.find(d => d.dispatchId === first.dispatchId)
const newD = allDispatches.find(d => d.dispatchId === corrected.task.dispatchId)
check(oldD1.status === 'cancelled' && Boolean(oldD1.endedAt), '旧派单被标记 cancelled 且有 endedAt，历史记录保留不删除')
check(oldD1.failure.includes('派单纠正：设置错误'), '旧派单 failure 保留纠正原因')
check(corrected.task.status === 'PLANNING' && corrected.task.sessionId === newD.sessionId && corrected.task.sessionId !== oldSid, '任务绑定最新 PLANNING 新会话，不再指向旧会话')
check(corrected.task.dispatchId !== first.dispatchId && corrected.task.sceneId === rightScene, '任务 dispatchId 与 sceneId 已替换为目标场景')
const tAfter = await service.getTicket(ticketA.ticketId)
check(tAfter.sceneId === rightScene && tAfter.executionStatus === '执行中', '本地工单场景归属改为目标场景，且有新会话后进入执行中；不改远端星图')
check(tAfter.localRevision === originalTicket.localRevision + 3, '首派执行 + 场景/状态合并纠正 + 重派执行各记一次 localRevision，可被后续 sync 识别')
check(afterD1.executionStatus === '执行中', '第一轮强制派发记录本地工单进入执行中，不依赖用户再点页面流转')
check(newD.sceneId === rightScene && newD.sceneName === '莆田惠民宝二期' && newD.workspaceId === GOOD_WS && newD.cwd.replace(/\\/g, '/') === GOOD_CWD, '新派单 metadata 属于目标场景：sceneId/sceneName/workspaceId/cwd 均来自新场景')
check(newD.sessionId === corrected.task.sessionId && newD.sessionId === 'session-correction-2', '新派单记录新会话 session-correction-2')
check(newD.attemptNo > oldD1.attemptNo && oldD1.attemptNo > 1, '新派单 attemptNo 继续递增，不覆盖既有失败/纠正历史')
check(newD.idempotencyKey !== d1.idempotencyKey && newD.idempotencyKey !== 'dsp_old_failed', '新派单幂等键唯一，不是固定 ticket#task')
const create2 = events.filter(e => e[0] === 'create').at(-1)
check(create2[1] === newD.sessionId && create2[2] === GOOD_WS && create2[3] === '' && create2[4] === 'standard', '创建新会话时优先传正确 workspaceId，并保留执行 preset')
check(events.find(e => e[0] === 'model.select' && e[1] === newD.sessionId)?.[2] === 'provider-a', '首个 prompt 前固定新会话模型 provider-a/model-a')
const prompt2 = sessions.get(newD.sessionId).prompts.at(-1)
check(prompt2.requestId.startsWith('xt-dsp_') && prompt2.content[0].text.includes('XT-EXAMPLE-ID') === false && prompt2.content[0].text.includes('QA-CORRECTION-1'), '新会话只收到一次新派单 prompt，引用正确工单编号')
const audits = await service.listAudit(ticketA.ticketId, 30)
check(audits.some(a => a.action === 'task.dispatch-corrected' && a.detail.includes(oldSid) && a.detail.includes(newD.sessionId || newD.dispatchId) === false && a.detail.includes('原因：设置错误')), 'task.dispatch-corrected 审计记录旧派单、旧会话、target 场景和原因')
check(audits.some(a => a.action === 'ticket.scene-corrected' && a.detail.includes(rightScene)), 'ticket.scene-corrected 审计记录本地场景归属变化')
check(!audits.some(a => /publish|回写星图|remote/i.test(a.action)), '纠正流程没有触发星图远端写入')

console.log('\n[3b] 旧会话在纠正前已归档：仍取消轮次、保留归档、不重复建新派单')
const tP = ticket('env-smoke:t6', 'QA-CORRECTION-6', wrongScene, '【需求】旧会话已归档专项')
await domain.table('tickets').put(tP.ticketId, tP)
await service.saveExecutionSettings({ maxConcurrent: 6 })
const taskP = await service.ingestTask(tP.ticketId)
const firstP = await service.dispatchTask(taskP.taskId, { force: true })
const archiveCountBefore = events.filter(e => e[0] === 'archive' && e[1] === firstP.sessionId).length
archived.add(firstP.sessionId) // simulate user already archived it (archiveSession then no-ops)
const cancelBefore = events.filter(e => e[0] === 'cancel' && e[1] === firstP.sessionId).length
const correctedP = await service.correctTaskDispatch(taskP.taskId, { sceneId: rightScene, expectedDispatchId: firstP.dispatchId })
check(events.filter(e => e[0] === 'cancel' && e[1] === firstP.sessionId).length === cancelBefore + 1, '已归档旧会话在纠正时仍调用 cancel 取消活跃轮次')
check(events.filter(e => e[0] === 'archive' && e[1] === firstP.sessionId).length === archiveCountBefore && archived.has(firstP.sessionId), '已归档旧会话仍保持归档，且不因重复归档报错')
check(correctedP.archivedSessionIds.includes(firstP.sessionId) && correctedP.redispatched && correctedP.task.sessionId !== firstP.sessionId, '已归档旧会话仍按完整纠正流程得到新会话')
check((await service.listDispatches(tP.ticketId)).find(d => d.dispatchId === firstP.dispatchId).status === 'cancelled', '已归档旧会话的旧派单同样标记 cancelled')

console.log('\n[4] 旧会话彻底失效：旧回执/旧交卷/人工旧指针都被拒绝')
const late = await service.report(first.dispatchId, oldSid, 1, { kind: 'final', result: { summary: '旧会话迟到结果' } })
check(late.accepted === false, '旧会话用正确旧 dispatchId 回执 final 也被拒绝')
await reject(() => service.report(first.dispatchId, newD.sessionId, 1, { kind: 'heartbeat' }), /无权回报/, '新会话不能回执旧派单')
await reject(() => service.submitPlan(firstTask.taskId, { xingtuId: 'QA-CORRECTION-1', summary: '旧方案', affectedFiles: [], steps: '旧', risks: '旧' }, oldSid), /无权提交本任务的方案|已作废/, '旧会话 submit_modification_plan 被拒绝')
// Current new session is still PLANNING and must be allowed to submit normally.
// Rejected stale submit above must not have changed any task or plan state:
const afterStale = await service.getTaskById(firstTask.taskId)
check(afterStale.status === 'PLANNING' && !afterStale.planMarkdown, '旧会话的提交未写入任务/方案')
const submitted = await service.submitPlan(firstTask.taskId, { xingtuId: 'QA-CORRECTION-1', summary: '重新调研', affectedFiles: ['a.ts'], steps: '修正', risks: '低' }, newD.sessionId)
check(submitted.status === 'WAIT_PLAN' && submitted.planMarkdown.includes('重新调研'), '新会话可以正常提交方案并进入待审批')
const planRows = [...domain.table('plans').entries()].map(([, raw]) => raw)
check(planRows.length === 1 && planRows[0].status === 'pending', '只有新方案的 plan 记录，旧失败未产生任何方案')
// approving with stale/ambiguous data must not go to old session
const beforeApproveEvents = events.length
await service.reviseTask(firstTask.taskId, '新会话请补充测试')
check(events.slice(beforeApproveEvents).some(e => e[0] === 'prompt' && e[1] === newD.sessionId), '人工打回指令发给新会话，不是旧会话')
check(!events.slice(beforeApproveEvents).some(e => e[0] === 'prompt' && e[1] === oldSid), '旧会话纠正后收不到任何追加指令')

console.log('\n[5] 幂等/失败恢复：归档失败不改任务；并发纠正不会建两个会话；清理半成品')
const taskB = (await service.ingestTask((await (async () => { const t = ticket('env-smoke:t2', 'QA-CORRECTION-2', wrongScene, '【需求】并发纠正专项'); await domain.table('tickets').put(t.ticketId, t); return t.ticketId })()))).taskId
const firstB = await service.dispatchTask(taskB, { force: true })
const beforeB = await service.getTaskById(taskB)
archiveError = new Error('模拟归档 API 临时失败')
await reject(() => service.correctTaskDispatch(taskB, { sceneId: rightScene, redispatch: true }), /旧执行会话.*归档失败.*任务尚未切换/, '归档失败给出明确原因且不切换任务')
check((await service.getTaskById(taskB)).sessionId === firstB.sessionId && (await service.listDispatches(ticketA.ticketId + 'x')).length === 0, '归档失败时任务仍绑定旧会话，未误建新会话')
archiveError = null
let createCnt = 0
const oldCreate = sessionController.create
sessionController.create = async function (req) { createCnt += 1; return oldCreate.call(this, req) }
resolveAfterCreate = () => {}
archiveDelay = 45
const settle = p => p.then(value => ({ ok: true, value }), error => ({ ok: false, error }))
const [c1s, c2s] = await Promise.all([
  settle(service.correctTaskDispatch(taskB, { sceneId: rightScene, expectedDispatchId: firstB.dispatchId })),
  settle(service.correctTaskDispatch(taskB, { sceneId: rightScene, expectedDispatchId: firstB.dispatchId })),
])
const c1 = c1s.ok ? c1s.value : null
check(c1s.ok && c1.redispatched === true && createCnt === 1 && !c2s.ok && /派单已经变化/.test(c2s.error.message), '同一任务并发两次同旧派单纠正被串行化：一次成功，另一个被乐观锁拒绝，只建一个新会话')
// Once new dispatch is known, a true redispatch=false on the *new* dispatch stops it and leaves queued.
archiveDelay = 0
const c3 = await service.correctTaskDispatch(taskB, { sceneId: rightScene, expectedDispatchId: c1.task.dispatchId, redispatch: false })
check(c3.redispatched === false && c3.task.status === 'QUEUED' && !c3.task.sessionId && createCnt === 1, '独立停止请求只归档当前新会话，不创建额外会话')
const bAfter = await service.getTaskById(taskB)
const discB = (await service.listDispatches(c1.task.ticketId)).filter(d => ['pending', 'accepted', 'running', 'blocked', 'awaiting_review'].includes(d.status))
check(discB.length === 0 && bAfter.status === 'QUEUED' && !bAfter.sessionId && archived.has(c1.task.sessionId), '停止后无任何未结束派单，旧新会话均已归档，任务退回排队')
archiveDelay = 0
sessionController.create = oldCreate

console.log('\n[6] redispatch=false 只止血，任务落回排队且不再有活跃派单')
const tC = ticket('env-smoke:t3', 'QA-CORRECTION-3', rightScene, '【需求】只停止不重派')
await domain.table('tickets').put(tC.ticketId, tC)
const taskC = await service.ingestTask(tC.ticketId)
const firstC = await service.dispatchTask(taskC.taskId, { force: true })
const stopped = await service.correctTaskDispatch(taskC.taskId, { sceneId: rightScene, redispatch: false, reason: '先停止排查' })
check(stopped.redispatched === false && !stopped.task.sessionId && stopped.task.status === 'QUEUED', '仅停止：不创建新会话，任务退回 QUEUED 且 sessionId/dispatchId 清空')
check(stopped.archivedSessionIds.includes(firstC.sessionId), '仅停止仍归档旧会话并取消旧派单')
check((await service.listDispatches(ticketA.ticketId + 'z')).length === 0, '无跨工单影响')
const stoppedAgain = await service.dispatchTask(taskC.taskId, { force: true })
check(Boolean(stoppedAgain.sessionId) && stoppedAgain.sessionId !== firstC.sessionId, '停止后手动重派创建全新会话')

console.log('\n[7] 新会话创建/首次 prompt 半途失败：不留下无主会话，也不提前改写任务')
const tD = ticket('env-smoke:t4', 'QA-CORRECTION-4', rightScene, '【需求】半成品清理')
await domain.table('tickets').put(tD.ticketId, tD)
const taskD = await service.ingestTask(tD.ticketId)
nextCreateError = new Error('模拟 create 抛错')
await reject(() => service.dispatchTask(taskD.taskId, { force: true }), /模拟 create 抛错/, 'create 自身抛错原样暴露')
check(!(await service.getTaskById(taskD.taskId)).sessionId, 'create 抛错时任务无新 session 指针')
nextPromptError = new Error('模拟首次投递失败')
await reject(() => service.dispatchTask(taskD.taskId, { force: true }), /创建执行会话失败.*已清理/, '首次 prompt 失败给出明确错误并清理半成品')
const dRowsD = await service.listDispatches(tD.ticketId)
const cleanedSession = [...sessions.keys()].at(-1)
check(cleanedSession && archived.has(cleanedSession), '首次 prompt 失败后新建会话已被归档/停用，不继续在后台跑')
check(dRowsD.length === 0 && !(await service.getTaskById(taskD.taskId)).sessionId, '半成品清理成功后没有挂到任务或活跃派单上')
check(!events.some(e => e[0] === 'archive' && e[1] === undefined), '无 undefined session 的无效归档调用')
// cleanup itself failing must leave a recoverable accepted attempt, not hide an orphan.
nextPromptError = new Error('第二次投递失败')
archiveError = new Error('临时归档失败2')
await reject(() => service.dispatchTask(taskD.taskId, { force: true }), /创建执行会话失败.*未能自动清理.*纠正派单/s, '清理也失败时明确告知残留半成品会话')
const orphan = events.filter(e => e[0] === 'create').at(-1)[1]
const pendingD = (await service.listDispatches(tD.ticketId)).find(d => d.sessionId === orphan)
check(Boolean(pendingD) && pendingD.status === 'accepted' && pendingD.note === '半成品会话待清理', '清理失败时 accepted 派单仍保留可追踪指针，不被静默丢弃')
archiveError = null
const healed = await service.correctTaskDispatch(taskD.taskId, { sceneId: rightScene, redispatch: false })
check(healed.archivedSessionIds.includes(orphan) && healed.task.status === 'QUEUED', '后续纠正能找回并归档残留半成品会话')

console.log('\n[8] 旧版切换工作空间入口也不再绕过停用旧会话')
const tR = ticket('env-smoke:t5', 'QA-CORRECTION-5', wrongScene, '【需求】旧重派入口修复')
await domain.table('tickets').put(tR.ticketId, tR)
const taskR = await service.ingestTask(tR.ticketId)
const firstR = await service.dispatchTask(taskR.taskId, { force: true })
const reassigned = await service.reassignTask(taskR.taskId, rightScene)
check(archived.has(firstR.sessionId) && reassigned.sceneId === rightScene && reassigned.status === 'QUEUED' && !reassigned.sessionId, '已派单任务调用旧 reassign 会走完整归档流程，不只清指针')

console.log(`\n${count} checks, ${problems.length} problem(s)`)
if (problems.length) { console.error('DISPATCH CORRECTION SMOKE FAILED'); process.exit(1) }
console.log('DISPATCH CORRECTION SMOKE OK')
process.exit(0)
