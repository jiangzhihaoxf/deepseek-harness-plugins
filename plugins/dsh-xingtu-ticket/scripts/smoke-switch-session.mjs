/**
 * 人工切换会话离线回归（不访问星图、真实 DSH profile 或桌面）。
 * 覆盖：来源会话绑定可直接同场景开新会话（不取消/不归档来源会话）、旧派单只读保留、
 * 已不存在的普通执行会话跳过归档、真实归档失败绝不改绑定/不建新会话、
 * 旧 dispatch/session 乐观锁、归档/终态/无会话拒绝，以及不暴露 Agent 工具入口。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'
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
  check(Boolean(error) && pattern.test(error.message), `${message}${error ? `（${error.message}）` : '（未被拒绝）'}`)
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
const credentials = new Map()
const fakeCredentials = {
  async resolve(ref) { const value = credentials.get(ref); return value ? { value } : undefined },
  async set(ref, value) { credentials.set(ref, value) },
  async describe(ref) { return { configured: credentials.has(ref) } },
}
const events = []
let seq = 0
let archiveFailure = null
const missingSessions = new Set()
const archived = new Set()
const sessions = new Map()
const agents = new Map()
// 本套测试选择「绑定现有会话」时使用的候选清单：不恢复、不发送、不改模型。
const candidateRows = [
  { sessionId: 'session-existing-good', updatedAt: 100, running: false, blank: false, origin: undefined, cwd: 'C:/qa/existing', projections: { values: { title: '现有方案讨论' } } },
  { sessionId: 'session-existing-second', updatedAt: 90, running: true, blank: false, origin: undefined, cwd: 'C:/qa/existing-2', projections: { values: { title: '另一条 <script> 会话' } } },
  { sessionId: 'session-existing-third', updatedAt: 85, running: true, blank: false, origin: undefined, cwd: 'C:/qa/existing-3', projections: { values: { title: '保留 <img onerror> 文本' } } },
  { sessionId: 'session-existing-blank', updatedAt: 80, running: false, blank: true, origin: undefined, cwd: '', projections: {} },
  { sessionId: 'session-child-subagent', updatedAt: 70, running: true, origin: 'subagent', projections: { title: '子代理' } },
  { sessionId: 'session-other-child', updatedAt: 69, running: false, parentSessionId: 'session-existing-good', projections: { title: '后代' } },
  { sessionId: 'session-archived-old', updatedAt: 60, running: false, projections: { title: '已归档' } },
]
const sessionController = {
  async list() { return { items: candidateRows } },
  async create(request) {
    const sessionId = `session-switch-new-${++seq}`
    sessions.set(sessionId, { request, prompts: [] })
    events.push(['create', sessionId, request.workspaceId || '', request.cwd || ''])
    agents.set(sessionId, { model: { select(selection) { events.push(['model.select', sessionId]) }, current() { return undefined } } })
    return { sessionId }
  },
  async prompt(request) {
    if (!sessions.has(request.sessionId)) throw new Error('unknown session')
    sessions.get(request.sessionId).prompts.push(request)
    events.push(['prompt', request.sessionId, request.requestId])
    return { accepted: true }
  },
  async cancel(request) { events.push(['cancel', request.sessionId]); return { accepted: true } },
}
const workspaceRegistry = {
  get archivedSessionIds() { return [...archived] },
  async archiveSession(sessionId, options) {
    if (archiveFailure) throw archiveFailure
    if (missingSessions.has(sessionId)) {
      const err = new Error(`cannot archive session '${sessionId}': live sessions and session persistence hold no such session`)
      err.name = 'WorkspaceUnknownSessionError'
      throw err
    }
    archived.add(sessionId)
    events.push(['archive', sessionId, options?.stopActivity === true])
  },
  async resolveByPath() { return undefined },
}
const config = mod.Config['~standard'].validate({}).value
config.autoTrackEnabled = true
config.execProvider = ''
config.execModel = ''
const ctx = new Context()
ctx.get = name => ({ credentials: fakeCredentials, sessionController, workspaceRegistry, agents })[name]
ctx.logger = { warn() {}, info() {}, error() {}, debug() {} }
Object.defineProperty(ctx, 'storageDomain', { value: { open: async () => domain, get: () => domain, closeAll: async () => {} }, configurable: true })
ctx.tools = { register() {} }
const service = new TicketService(ctx, config)
await service.ready()
const envId = await service.saveEnvironment({ name: '切换会话回归', baseUrl: 'http://127.0.0.1:9', account: 'qa', password: 'test-only', enabled: true })
const sceneId = await service.saveScene({ name: '当前工作场景', cwd: process.cwd(), autoDispatch: false })

let ticketSeq = 0
async function makeTask(identifier, title) {
  ticketSeq += 1
  const id = `${envId}:switch-test-${ticketSeq}`
  const ticket = {
    ticketId: id, environmentId: envId, itemId: `switch-test-${ticketSeq}`, identifier,
    projectId: 'project-switch', projectName: '人工切换会话回归项目', moduleName: '', versionName: '', type: 'demand', title,
    detail: '离线回归，不访问星图。', creator: 'QA', head: 'u1', headName: '负责人', testHead: '', members: [],
    remotePriority: '2', localPriority: 'P1', severity: '', processStatus: 'progress', closeStatus: 0, completeRate: 0,
    remoteClosed: false, sceneId, executionStatus: '待派单', plannedStartAt: '', plannedEndAt: '', createTime: '',
    remoteHours: 0, localHours: 0, responseDraft: '', responses: [], myRole: 'head', source: 'sync', syncState: 'synced',
    remoteVersion: '', localRevision: 0, createdAt: NOW, updatedAt: NOW, lastSyncAt: NOW, lastRefreshAt: '', hoursDate: '',
    attachments: [], remoteUpdateTime: '',
  }
  await domain.table('tickets').put(id, ticket)
  const task = await service.ingestTask(id)
  return task
}

console.log('\n[1] 来源会话已失效：人工切换重新开全新会话，旧来源会话不动、历史留痕')
const attachedTask = await makeTask('XT-EXAMPLE-ID', '漏洞修复')
const oldAttachedSid = 'session-old-attached-invalid'
const bound = await service.bindTaskSession(attachedTask.taskId, oldAttachedSid, 'user')
const boundSidBefore = bound.sessionId
const boundDispatch = await service.getDispatch(bound.dispatchId)
const promptCountBefore = events.filter(e => e[0] === 'create').length
const switched = await service.correctTaskDispatch(attachedTask.taskId, { ...{
  expectedDispatchId: boundDispatch.dispatchId, expectedSessionId: boundSidBefore,
}, mode: 'switch' }, 'user')
const newTask = await service.getTaskById(attachedTask.taskId)
const newDispatch = newTask.dispatchId ? await service.getDispatch(newTask.dispatchId) : undefined
check(switched.redispatched && Boolean(newTask.sessionId) && newTask.sessionId !== oldAttachedSid && newTask.sessionId === newDispatch?.sessionId, '创建并绑定全新执行会话，任务指针替换为新 session/dispatch')
check(newTask.sceneId === sceneId && newDispatch?.sceneId === sceneId && newDispatch?.cwd.replace(/\\/g, '/') === process.cwd().replace(/\\/g, '/'), '保持当前场景与工作目录不变，不要求重新选择场景')
check(newTask.sessionOrigin === 'dispatch' && newTask.status === 'PLANNING' && newDispatch?.status === 'accepted' && newDispatch?.origin === undefined, '新会话标记为插件派发的起始阶段，新派单 accepted 可继续正常回报')
check(events.filter(e => e[0] === 'create').length === promptCountBefore + 1 && sessions.get(newTask.sessionId)?.prompts.length === 1, '只新建一个会话并发送一份起始执行指令')
check((await service.getDispatch(bound.dispatchId)).status === 'cancelled' && (await service.getDispatch(bound.dispatchId)).sessionId === oldAttachedSid, '旧派单标记 cancelled，旧 session 引用、历史记录只读保留')
check(newDispatch?.origin === undefined && newDispatch?.sessionId === newTask.sessionId && newDispatch?.requestId.startsWith('xt-') && String(newDispatch?.prompt || '').includes('方案规划代理'), '新派单是新会话的独立任务派发（带起始调研指令，重新按轨道开始）')
check(!events.some(e => (e[0] === 'cancel' || e[0] === 'archive') && e[1] === oldAttachedSid), '旧来源会话仅解除插件绑定，不取消、不归档')
check(switched.warnings.some(w => w.includes('来源会话') && w.includes('保留')), '结果明确提示来源会话保留')
check((await service.getTicket(attachedTask.ticketId)).executionStatus === '执行中', '任务切换后工单仍为执行中，不被误标已完成')
check((await service.listAudit(attachedTask.ticketId, 50)).some(a => a.action === 'task.session-switched' && a.detail.includes(oldAttachedSid) && a.detail.includes('目标场景')), '写入人工切换审计，记录旧会话与目标场景')

console.log('\n[2] 普通执行会话失效/已被移除：跳过不存在的旧归档，仍完成切换')
const legacyTask = await makeTask('XT-EXAMPLE-ID', '【需求】普通执行会话失效切换')
const first = await service.dispatchTask(legacyTask.taskId, { force: true })
missingSessions.add(first.sessionId)
const beforeSession = first.sessionId
const countBefore2 = events.filter(e => e[0] === 'create').length
archiveFailure = null
const switched2 = await service.correctTaskDispatch(legacyTask.taskId, { ...{
  expectedDispatchId: first.dispatchId, expectedSessionId: beforeSession,
}, mode: 'switch' }, 'user')
const after2 = await service.getTaskById(legacyTask.taskId)
check(switched2.redispatched && Boolean(after2.sessionId) && after2.sessionId !== beforeSession && events.filter(e => e[0] === 'create').length === countBefore2 + 1, '旧会话明确不存在时仍能创建并切换到一个新会话')
check(switched2.warnings.some(w => w.includes('不存在') && w.includes('跳过归档')), '跳过旧会话归档的原因写入 warnings')
check(after2.dispatchId !== first.dispatchId && (await service.getDispatch(first.dispatchId)).status === 'cancelled', '旧派单 cancelled 保留，不因为旧会话不存在而遗漏')
check((await service.getTaskById(legacyTask.taskId)).sceneId === sceneId && sessions.get(after2.sessionId)?.prompts.length === 1, '普通失效会话同场景从该轨道起始指令重新开始，不携带旧方案/已批准标记')

console.log('\n[3] 归档真实失败：绝不清空任务、不建新会话')
const guardedTask = await makeTask('XT-EXAMPLE-ID', '【需求】归档失败不得切换')
const original = await service.dispatchTask(guardedTask.taskId, { force: true })
const snapshot = await service.getTaskById(guardedTask.taskId)
archiveFailure = new Error('模拟归档服务临时失败')
const createsBefore3 = events.filter(e => e[0] === 'create').length
await reject(() => service.correctTaskDispatch(guardedTask.taskId, { ...{
  expectedDispatchId: original.dispatchId, expectedSessionId: original.sessionId,
}, mode: 'switch' }, 'user'), /归档失败.*任务尚未切换/, '归档失败给出可读错误并声明任务未切换')
const after3 = await service.getTaskById(guardedTask.taskId)
check(after3.sessionId === snapshot.sessionId && after3.dispatchId === snapshot.dispatchId && events.filter(e => e[0] === 'create').length === createsBefore3, '归档失败时任务仍绑定旧会话，没有新会话或新指针')
check((await service.getDispatch(original.dispatchId)).status === 'accepted', '归档失败时旧派单状态未被提前标 cancelled')
archiveFailure = null

console.log('\n[4] 旧派单/旧会话乐观锁、归档/终态/无会话都拒绝，且不产生副作用')
const createsBefore4 = events.filter(e => e[0] === 'create').length
await reject(() => service.correctTaskDispatch(guardedTask.taskId, { ...{ expectedDispatchId: 'dsp_old_changed', expectedSessionId: original.sessionId }, mode: 'switch' }, 'user'), /派单已经变化/, '旧派单 id 不一致拒绝切换')
await reject(() => service.correctTaskDispatch(guardedTask.taskId, { ...{ expectedDispatchId: original.dispatchId, expectedSessionId: 'session-old-used' }, mode: 'switch' }, 'user'), /会话已经变化/, '旧会话 id 不一致拒绝切换')
check(events.filter(e => e[0] === 'create').length === createsBefore4 && (await service.getTaskById(guardedTask.taskId)).sessionId === original.sessionId, '乐观锁拒绝无任何新会话或绑定变化')
const noSessTask = await makeTask('XT-EXAMPLE-ID', '【需求】没有会话可切换')
await reject(() => service.correctTaskDispatch(noSessTask.taskId, { ...{}, mode: 'switch' }, 'user'), /没有绑定可切换的会话/, '未绑定会话任务提示通过派发入口而不是切换')
await domain.table('tasks').put(noSessTask.taskId, { ...(await service.getTaskById(noSessTask.taskId)), archivedAt: NOW, status: 'DONE' })
await reject(() => service.correctTaskDispatch(noSessTask.taskId, { ...{}, mode: 'switch' }, 'user'), /已归档.*不能切换会话/, '已归档任务不可切换会话')
const terminalTicket = await service.getTicket(attachedTask.ticketId)
await domain.table('tickets').put(terminalTicket.ticketId, { ...terminalTicket, processStatus: 'complete', executionStatus: '已完成' })
await reject(() => service.correctTaskDispatch(attachedTask.taskId, { ...{ expectedDispatchId: newTask.dispatchId, expectedSessionId: newTask.sessionId }, mode: 'switch' }, 'user'), /已完成.*不能切换会话|已完成.*不能重新派单|工单已完成/, '星图流程已终结的任务不再新开会话')

console.log('\n[4b] 绑定现有会话：复用已有会话，不新建/不发指令/不改模型；旧来源不取消不归档')
const adoptTask = await makeTask('XT-EXAMPLE-ID', '【需求】人工切换为绑定现有会话')
const previousAttached = 'session-previous-source'
await service.bindTaskSession(adoptTask.taskId, previousAttached, 'user')
await domain.table('tasks').update(adoptTask.taskId, raw => ({ ...raw, planMarkdown: '旧方案正文，只能只读保留', planId: 'legacy-plan-not-used' }))
await domain.table('plans').put('plan-for-adopt', { planId: 'plan-for-adopt', taskId: adoptTask.taskId, version: 1, status: 'pending', planMarkdown: '不应继承', createdAt: NOW, updatedAt: NOW })
archived.add('session-archived-old')
const adoptBefore = await service.getTaskById(adoptTask.taskId)
const createsBeforeAdopt = events.filter(e => e[0] === 'create').length
const modelSelectsBeforeAdopt = events.filter(e => e[0] === 'model.select').length
const eventsBeforeAdopt = events.length
const targetAgent = agents.get('session-existing-good')
const adopted = await service.correctTaskDispatch(adoptTask.taskId, { mode: 'switch', expectedDispatchId: adoptBefore.dispatchId, expectedSessionId: adoptBefore.sessionId, targetSessionId: 'session-existing-good' }, 'user')
const adoptAfter = await service.getTaskById(adoptTask.taskId)
const adoptDispatch = await service.getDispatch(adoptAfter.dispatchId)
check(adopted.adoptedExistingSession === true && adopted.adoptedSessionId === 'session-existing-good' && adopted.redispatched === false && adoptAfter.sessionId === 'session-existing-good', '返回明确 adoptedExistingSession，任务指针指向现有会话')
check(adoptAfter.sessionOrigin === 'attached' && adoptAfter.status === 'IMPLEMENTING' && adoptDispatch.origin === 'attached' && adoptDispatch.status === 'running', '现有会话绑定为 attached 派单，任务恢复执行中而不从新轨道开始')
check(adoptAfter.dispatchId !== adoptBefore.dispatchId && adoptDispatch.sessionId === 'session-existing-good' && adoptDispatch.attemptNo === 2, '新建本地 attached 派单记录，递增 attempt，与历史派单并存')
check(adoptDispatch.prompt === '' && adoptDispatch.requestId === '' && adoptDispatch.note.includes('不发送指令'), '目标派单无起始 Prompt/请求 id，只做绑定记录')
check(events.filter(e => e[0] === 'create').length === createsBeforeAdopt && events.filter(e => e[0] === 'model.select').length === modelSelectsBeforeAdopt && events.slice(eventsBeforeAdopt).every(e => !['create', 'prompt', 'model.select', 'archive', 'cancel'].includes(e[0])), '整个切换未新建、未发指令、未改模型、未误取消/归档旧来源会话')
check((await service.getDispatch(adoptBefore.dispatchId)).status === 'cancelled' && (await service.getTicket(adoptTask.ticketId)).executionStatus === '执行中', '旧来源派单 cancelled 留痕，本地工单仍执行中')
check(adopted.archivedSessionIds.length === 0 && adopted.cancelledDispatchIds.includes(adoptBefore.dispatchId), '来源旧派单作废；旧来源会话不归档')
check(adoptAfter.planMarkdown === '' && (await domain.table('plans').get('plan-for-adopt')).status === 'superseded', '旧方案让位且不继承到新绑定；旧版本仍保留')
const adoptAudit = (await service.listAudit(adoptTask.ticketId, 50)).find(a => a.action === 'task.session-switched' && a.detail.includes('改为绑定现有会话 session-existing-good'))
check(Boolean(adoptAudit) && adoptAudit.detail.includes('仅解除绑定') && adoptAudit.detail.includes('不新建会话、不发送指令、不修改该会话的模型配置'), '审计记录旧来源仅解绑、绑定目标会话及不新建/不发指令/不改模型')
check(targetAgent?.model?.current?.() === undefined, '目标会话既有模型配置原样未动')
const repeatCandidate = (await service.listSessionCandidates()).items
check(!repeatCandidate.some(item => item.sessionId === 'session-existing-good' || item.sessionId === previousAttached), '已占用/已被当前任务绑定的会话不再作为可切换候选')

console.log('\n[4c] 目标校验：不存在/同会话/格式错/子代理/已归档/其他活动任务占用都在清理前拒绝')
const adoptGuard = await makeTask('XT-EXAMPLE-ID', '【需求】绑定现有会话失败保护旧绑定')
const guardOld = await service.bindTaskSession(adoptGuard.taskId, 'session-guard-old-source', 'user')
const guardBefore = await service.getTaskById(adoptGuard.taskId)
const guardStartCount = events.length
const guardCreated = events.filter(e => e[0] === 'create').length
const guardSnapshot = JSON.stringify([...domain.table('tasks').entries()].filter(([, t]) => t.taskId !== adoptGuard.taskId))
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: guardBefore.sessionId, targetSessionId: 'session-not-exist' }, 'user'), /不存在或当前不可见.*任务尚未切换/, '不存在的会话被拒绝，不改旧绑定')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: guardBefore.sessionId, targetSessionId: guardBefore.sessionId }, 'user'), /就是当前已绑定的会话/, '绑定到当前同一会话被拒绝')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: guardBefore.sessionId, targetSessionId: 'bad id<x>' }, 'user'), /格式不正确/, '非法目标 ID 被拒绝')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: guardBefore.sessionId, targetSessionId: 'session-child-subagent' }, 'user'), /子代理会话/, '子代理会话被拒绝')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: guardBefore.sessionId, targetSessionId: 'session-archived-old' }, 'user'), /已归档.*不能绑定/, '已归档会话被拒绝')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: guardBefore.sessionId, targetSessionId: 'session-switch-new-1' }, 'user'), /未结束派单|仍绑定任务|仍关联未结束派单/, '别的任务的活跃派单会话不能被抢占')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: 'dsp_changed', expectedSessionId: guardBefore.sessionId, targetSessionId: 'session-existing-good' }, 'user'), /派单已经变化/, '目标绑定仍受旧派单乐观锁约束')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: 'session_changed', targetSessionId: 'session-existing-good' }, 'user'), /会话已经变化/, '目标绑定仍受旧会话乐观锁约束')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { sceneId, redispatch: true, targetSessionId: 'session-existing-good' }, 'user'), /仅支持人工切换会话/, '普通纠正携带 targetSessionId 被拒绝，不忽略新模式')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: guardBefore.sessionId, targetSessionId: '   ' }, 'user'), /请提供要绑定的现有会话 ID/, '空白目标 ID 不当作默认新建')
await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardBefore.dispatchId, expectedSessionId: guardBefore.sessionId, targetSessionId: ['session-existing-good'] }, 'user'), /必须是完整的.*字符串/, '非字符串目标 ID 被拒绝')
const guardAfter = await service.getTaskById(adoptGuard.taskId)
check(guardAfter.sessionId === guardOld.sessionId && guardAfter.dispatchId === guardOld.dispatchId && guardAfter.sessionOrigin === 'attached', '所有目标校验失败时旧任务绑定未清空')
check((await service.getDispatch(guardOld.dispatchId)).status === 'running' && !archived.has('session-guard-old-source'), '失败不改旧派单状态、不归档旧来源会话')
check(events.length === guardStartCount && events.filter(e => e[0] === 'create').length === guardCreated && JSON.stringify([...domain.table('tasks').entries()].filter(([, t]) => t.taskId !== adoptGuard.taskId)) === guardSnapshot, '失败不生成新派单/会话或模型变更，也不影响其他任务')

console.log('\n[4d] 普通插件会话的切换也能绑定现有会话；真实归档失败时不改绑定/不回退旧会话')
const mixedTask = await makeTask('XT-EXAMPLE-ID', '【需求】普通会话改绑已有会话')
await service.saveExecutionSettings({ maxConcurrent: 8 })
const pluginOld = await service.dispatchTask(mixedTask.taskId, { force: true })
check(Boolean(pluginOld.sessionId), '测试前置：普通轨道确实创建了插件会话')
const mixedBefore = await service.getTaskById(mixedTask.taskId)
archiveFailure = new Error('注入归档真实故障：权限拒绝')
const mixedStart = events.length
await reject(() => service.correctTaskDispatch(mixedTask.taskId, { mode: 'switch', expectedDispatchId: pluginOld.dispatchId, expectedSessionId: pluginOld.sessionId, targetSessionId: 'session-existing-second' }, 'user'), /归档失败.*任务尚未切换/, '旧插件会话归档失败时显式报错')
check((await service.getTaskById(mixedTask.taskId)).sessionId === mixedBefore.sessionId && (await service.getTaskById(mixedTask.taskId)).dispatchId === mixedBefore.dispatchId, '归档真实失败不把任务改成目标会话，不清空原任务指针')
check(!archived.has('session-existing-second') && !events.slice(mixedStart).some(e => ['create', 'prompt', 'model.select'].includes(e[0])), '归档失败不修改目标会话也不创建/发指令')
archiveFailure = null
const mixedResult = await service.correctTaskDispatch(mixedTask.taskId, { mode: 'switch', expectedDispatchId: pluginOld.dispatchId, expectedSessionId: pluginOld.sessionId, targetSessionId: 'session-existing-second' }, 'user')
check(mixedResult.adoptedExistingSession === true && mixedResult.task.sessionId === 'session-existing-second' && mixedResult.archivedSessionIds.includes(pluginOld.sessionId) && archived.has(pluginOld.sessionId), '普通旧会话按安全规则归档后，任务改为绑定现有目标会话')
check(events.slice(mixedStart).every(e => e[0] !== 'create' && e[0] !== 'prompt' && e[0] !== 'model.select'), '普通切换绑定现有会话全程不创建/不发送/不改模型')

console.log('\n[4e] 候选列表只读、过滤不可用并脱敏为文本；旧宿主/出错情况明确失败')
const candidateBefore = events.length
const candidates = await service.listSessionCandidates()
const ids = candidates.items.map(i => i.sessionId)
check(events.length === candidateBefore, '读取候选项不创建、取消、归档、发指令或改模型')
check(ids.includes('session-existing-blank') && ids.includes('session-existing-third') && !ids.includes('session-other-child') && !ids.includes('session-child-subagent') && !ids.includes('session-archived-old'), '只展示普通且未归档的现有会话，过滤子代理/归档')
check(candidates.items.find(i => i.sessionId === 'session-existing-blank')?.title === '未命名会话' && candidates.items.find(i => i.sessionId === 'session-existing-third')?.title === '保留 <img onerror> 文本', '从会话只读投影取标题，缺失标题有兜底，保留原文本不执行也不注入 HTML')
const nativeList = sessionController.list
sessionController.list = async () => { throw new Error('注入：宿主会话索引不可读') }
try {
  await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardOld.dispatchId, expectedSessionId: guardOld.sessionId, targetSessionId: 'session-existing-third' }, 'user'), /校验现有会话.*失败.*任务尚未切换/, '会话索引异常时不盲目绑定')
  await reject(() => service.listSessionCandidates(), /读取现有会话列表失败/, '列表读取失败返回可读错误')
} finally { sessionController.list = nativeList }
const guardNative = JSON.parse(JSON.stringify(guardBefore))
check((await service.getTaskById(adoptGuard.taskId)).sessionId === guardNative.sessionId && (await service.getDispatch(guardOld.dispatchId)).status === 'running', '索引异常不改变旧绑定/旧派单')
const nativeArchiveSet = Object.getOwnPropertyDescriptor(workspaceRegistry, 'archivedSessionIds')
const capabilityEventsBefore = events.length
Object.defineProperty(workspaceRegistry, 'archivedSessionIds', { configurable: true, get() { return undefined } })
try {
  await reject(() => service.correctTaskDispatch(adoptGuard.taskId, { mode: 'switch', expectedDispatchId: guardOld.dispatchId, expectedSessionId: guardOld.sessionId, targetSessionId: 'session-existing-third' }, 'user'), /不支持安全校验现有会话/, '旧宿主不能确认归档状态时拒绝现有会话绑定')
  await reject(() => service.listSessionCandidates(), /无法确认会话归档状态/, '无法确认归档状态时不提供候选/绑定')
} finally { Object.defineProperty(workspaceRegistry, 'archivedSessionIds', nativeArchiveSet) }
check((await service.getTaskById(adoptGuard.taskId)).sessionId === guardNative.sessionId && events.length === capabilityEventsBefore, '能力缺失时不退化到新开或普通纠正，不产生写操作')

console.log('\n[5] 该能力只给人工页面：不注册为 Agent 工具')
const toolDefs = []
mod.registerTools(service, tool => toolDefs.push(tool))
const drive = toolDefs.find(tool => tool.name === 'xingtu_task_drive')
check(Boolean(drive) && !String(drive.description).includes('switch') && !String(drive.description).includes('切换会话'), 'xingtu_task_drive 没有新增切换会话动作')
const toolsSource = await readFile(path.join(root, 'src/host/tools.ts'), 'utf8')
check(!/switchTaskSession|切换会话/.test(toolsSource), '工具注册源码不暴露 switchTaskSession/切换会话')
const remoteSource = await readFile(path.join(root, 'src/host/remote.ts'), 'utf8')
check(remoteSource.includes("@Remote('correctTaskDispatch')") && remoteSource.includes("mode?: 'correct' | 'switch'") && remoteSource.includes('expectedSessionId: request.expectedSessionId'), '人工切换复用已有 correctTaskDispatch Remote，显式 mode=switch 并带旧会话乐观锁')
check(!remoteSource.includes("@Remote('switchTaskSession')") && !remoteSource.includes('async switchTaskSession('), '不再导出额外 switchTaskSession Remote，旧宿主无需新路由')
check(!/\bswitchTaskSession\b/.test(String(drive?.description || '')), '新能力不出现在工具描述里')

console.log('\n[6] 页面接线：详情仅人工点击后确认，来源会话也显示切换入口，不再被通用纠正入口挡住')
const clientSrc = await readFile(path.join(root, 'src/client/workbench-runtime.js'), 'utf8')
check(clientSrc.includes("data-switch-task=\"${esc(task.id)}\"") && clientSrc.includes("openCorrection(taskById[switchTask.dataset.switchTask], 'switch')"), '详情按钮绑定人工切换确认对话框')
check(clientSrc.includes("rpc('correctTaskDispatch', {") && clientSrc.includes("mode: 'switch'") && clientSrc.includes('expectedDispatchId: task.rawTask.dispatchId || \'\'') && clientSrc.includes('expectedSessionId: task.rawTask.sessionId || \'\''), '确认后才发带 mode=switch 的 correctTaskDispatch，并带旧派单/旧会话乐观锁')
check(!clientSrc.includes("rpc('switchTaskSession'"), '页面不再调用独立 switchTaskSession 路由')
check(!/来源会话.\{0,35\}return ''/.test(clientSrc) && clientSrc.includes("const attached = task.sessionOrigin === 'attached';"), '来源会话绑定也有切换会话入口，不再因通用纠正保护被隐藏')
check(clientSrc.includes('旧来源会话只解除插件绑定，不取消、不归档') && clientSrc.includes('确认切换并新建会话'), '确认框清楚说明来源会话保留、新开会话')
check(clientSrc.includes('const canSwitch = !task.archived && !isResultTerminalTask(task);'), '归档/结果终态任务不提供切换会话按钮')
check(clientSrc.includes('state.taskSessionSwitch = sres.ok && sres.value?.capabilities?.taskSessionSwitch === true') && clientSrc.includes('state.taskSessionSwitch !== true') && clientSrc.includes('data-switch-needs-reload'), '客户端按宿主能力声明门禁切换按钮、弹窗与提交，旧宿主忽略字段时不会盲发切换')
check(remoteSource.includes('capabilities: { taskSessionSwitch: true, taskSessionExistingBind: true }'), '新宿主 state 显式声明切换与绑定现有会话两项能力，供旧宿主缺失时降级禁用')

console.log(`\n${problems.length} problem(s)`)
if (problems.length) { for (const p of problems) console.error(' - ' + p); process.exit(1) }
console.log('SWITCH SESSION SMOKE OK')
