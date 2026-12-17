/**
 * 状态闭环与单工单刷新回归（离线）。
 * 覆盖：刷新只读当前工单，绝不拉同项目其他事项；全部详情字段更新（含旧版本号不变的场景）；
 * 本地字段与失败回退保留；刷新转终态/关闭后任务归档；附件失败不阻断状态刷新。
 * 使用假远程适配器注入内存数据，不访问真实星图与 profile。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'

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
      get: key => store.get(key),
      entries: () => store.entries(),
      keys: () => store.keys(),
      get size() { return store.size },
      async put(key, value) { store.set(key, value) },
      async delete(key) { return store.delete(key) },
      async deleteMany(keys) { let n = 0; for (const k of keys) if (store.delete(k)) n++; return n },
      async update(key, fn) {
        if (!store.has(key)) throw new Error(`missing key ${key}`)
        const next = fn(store.get(key))
        store.set(key, next)
        return next
      },
    }
  }
  let globalValue = { auditSeq: 0, scheduleId: '' }
  return { name: 'xingtu_ticket', table, global: { get: () => globalValue, set: async v => { globalValue = v } }, async close() {} }
}

const domain = memoryDomain()
const UID = 'u1'
const projects = [
  { id: 'p-pay', name: '福州电子缴费-缴费平台' },
  { id: 'p-pay2', name: '福州电子缴费-缴费平台二期' },
  { id: 'p-other', name: '福州电子缴费-其他' },
]
const baseItems = {
  'p-pay': [{ id: 'i-project', identifier: 'XT-EXAMPLE-ID', title: '【需求】缴费平台项目内事项', processStatus: 'progress', closeStatus: 0 }],
  'p-pay2': [{ id: 'i-pay2', identifier: 'XT-EXAMPLE-ID', title: '【需求】二期项目内事项', processStatus: 'progress', closeStatus: 0 }],
  'p-other': [{ id: 'i-other', identifier: 'XT-EXAMPLE-ID', title: '【需求】其他项目接口内事项', processStatus: 'progress', closeStatus: 0 }],
}
const remote = {
  pageCalls: [],
  detailCalls: [],
  annexDown: false,
  annexes: [],
  list: JSON.parse(JSON.stringify(baseItems)),
}
const listFor = id => remote.list[id] || []
for (const p of projects) {
  for (const item of listFor(p.id)) {
    item.priority = 2
    item.content = '离线测试正文'
    item.projectId = p.id
    item.head = p.id === 'p-pay' ? UID : 'u2'
    item.testHead = null
    item.headName = p.id === 'p-pay' ? 'your-real-name' : '刘德永'
    item.createTime = '2026-12-16 09:00:00'
    item.completeRate = 0
  }
}

const ctx = {
  get(name) {
    if (name === 'credentials') return { async resolve() { return undefined }, async set() {}, async describe() { return { configured: false } } }
    return undefined
  },
  logger: { warn() {}, info() {}, error() {}, debug() {} },
}
Object.defineProperty(ctx, 'storageDomain', { value: { open: async () => domain, get: () => domain, closeAll: async () => {} }, configurable: true })

const config = { ...mod.Config['~standard'].validate({}).value, autoTrackEnabled: true, maxConcurrent: 3, requestTimeoutMs: 5000 }
const service = new TicketService(ctx, config)
const envId = await service.saveEnvironment({ name: '状态闭环回归', baseUrl: 'http://127.0.0.1:9', account: 'qa', password: 'test-secret', enabled: true })
const fakeWorkspace = path.join(root, '.tmp-sync-project-workspace')
const sceneId = await service.saveScene({ name: '状态闭环测试场景', cwd: fakeWorkspace, autoDispatch: false })
await domain.table('scenes').put(sceneId, { ...domain.table('scenes').get(sceneId), autoDispatch: false })
await service.saveRules(['p-pay', 'p-pay2', 'p-other'].map(match => ({ kind: 'project', match, sceneId })))

// 假适配器：按真实适配器接口注入，只读数据，不访问网络。
const makeAdapter = () => ({
  async myProjects() { return projects.map(p => ({ ...p })) },
  async resolveUserId() { return UID },
  async projectItems(projectId) { remote.pageCalls.push(projectId); return listFor(projectId).map(i => ({ ...i })) },
  async memberUserIds() { return [UID] },
  async itemDetail(itemId) {
    remote.detailCalls.push(itemId)
    for (const items of Object.values(remote.list)) {
      const hit = items.find(i => i.id === itemId)
      if (hit) return { ...hit }
    }
    throw new mod.XingtuError('xingtu/item-missing', `事项 ${itemId} 不存在`)
  },
  async annexes() { if (remote.annexDown) throw new Error('附件接口暂不可用'); return remote.annexes.map(a => ({ ...a })) },
  async downloadAnnex() { throw new Error('无需下载附件') },
})
const testService = Object.create(service)
const adapterCache = new Map()
const fakeAdapter = makeAdapter()
testService.adapter = async environmentId => { if (!adapterCache.has(environmentId)) adapterCache.set(environmentId, fakeAdapter); return adapterCache.get(environmentId) }
testService.resetAdapter = () => {}

// 场景 A：详情刷新只请求本工单；同项目另一条事项不受影响，不列项目、不读其他工单。
// 测试准备直接写入初始工单，避免通过整项目同步把同项目其他工单也带进来。
const payTicketId = `${envId}:i-project`
const siblingId = `${envId}:i-project-sibling`
const seedTicket = (id, item, ticketId) => domain.table('tickets').put(ticketId, {
  ticketId, environmentId: envId, itemId: item.id, identifier: item.identifier, projectId: 'p-pay', projectName: '福州电子缴费-缴费平台',
  moduleName: '', versionName: '', type: 'demand', title: item.title, detail: '旧正文', creator: '旧创建人', head: UID, headName: '旧负责人',
  testHead: 'old-tester', members: ['old-member'], remotePriority: '2', localPriority: 'P1', severity: '', processStatus: 'toBeStart',
  closeStatus: 0, completeRate: 0, remoteClosed: false, sceneId: 'local-scene', executionStatus: '待派单', plannedStartAt: '', plannedEndAt: '',
  createTime: '2026-12-01 09:00:00', remoteHours: 0, localHours: 0, responseDraft: '本地答复草稿', responses: [], myRole: 'head',
  source: 'sync', syncState: 'synced', remoteVersion: 'legacy-reduced-version', localRevision: 1, createdAt: NOW, updatedAt: NOW,
  lastSyncAt: '', lastRefreshAt: '', hoursDate: '', attachments: [], remoteUpdateTime: '',
})
const payItem = listFor('p-pay')[0]
const siblingItem = { ...payItem, id: 'i-project-sibling', identifier: 'XT-EXAMPLE-ID', title: '同项目不应被刷新的事项', content: '兄弟事项正文' }
remote.list['p-pay'].push(siblingItem)
await seedTicket(payTicketId, payItem, payTicketId)
await seedTicket(siblingId, siblingItem, siblingId)
await domain.table('tasks').put('task-sibling', {
  taskId: 'task-sibling', ticketId: siblingId, identifier: siblingItem.identifier, title: siblingItem.title, status: 'DONE',
  sessionId: '', dispatchId: '', archivedAt: NOW, archivedReason: '既有任务，不应被刷新触碰',
})
const siblingBefore = JSON.stringify(domain.table('tickets').get(siblingId))
const siblingTaskBefore = JSON.stringify(domain.table('tasks').get('task-sibling'))
const siblingAnnexBefore = JSON.stringify(domain.table('tickets').get(siblingId).attachments)
// 真实星图 getById 的字段（含此前被漏掉的姓名、模块/版本、类型、严重性、创建人、完成率等）。
Object.assign(payItem, {
  type: 'bug', title: '刷新后的标题', content: '刷新后的完整正文', priority: 1, severity: '2', processStatus: 'submitTest',
  closeStatus: 0, completeRate: 55, difficulty: 3, times: 8, head: UID, headName: '刷新后负责人', testHead: 'u2', testHeadName: '刷新后测试负责人',
  createName: '刷新后创建人', createTime: '2026-12-02 09:30:00', updateTime: '2026-12-16 17:15:00', startTime: '2026-12-03 10:00:00',
  endTime: '2026-12-20 18:00:00', projectId: 'p-pay', projectName: '刷新后的项目名', projectModuleId: 'm1', projectModuleName: '刷新后模块',
  projectVersionId: 'v1', projectVersionName: '刷新后版本', bizProjectId: 'bp1', bizProjectName: '业务项目', parentId: null, disassemble: 0,
  lastProcessStatus: 'progress', annexCount: 2, projectTypeId: 'pt1', projectTypeName: '项目类型',
})
const oldVersion = domain.table('tickets').get(payTicketId).remoteVersion
remote.pageCalls.length = 0
remote.detailCalls.length = 0
const refreshedPay = await testService.refreshTicket(payTicketId, 'user')
const fullTicket = await testService.getTicket(payTicketId)
check(remote.detailCalls.length === 1 && remote.detailCalls[0] === 'i-project', '单条刷新只读取当前工单的 getById')
check(remote.pageCalls.length === 0, '单条刷新不列项目、不调用 projectItems / pageList')
check(fullTicket.title === '刷新后的标题' && fullTicket.detail === '刷新后的完整正文' && fullTicket.type === 'bug', '标题、正文、类型更新')
check(fullTicket.headName === '刷新后负责人' && fullTicket.head === UID && fullTicket.testHeadName === '刷新后测试负责人' && fullTicket.testHead === 'u2', '负责人与测试负责人 id/姓名更新')
check(fullTicket.creator === '刷新后创建人' && fullTicket.createTime === '2026-12-02 09:30:00' && fullTicket.remoteUpdateTime === '2026-12-16 17:15:00', '创建人、创建时间、远端更新时间更新')
check(fullTicket.remotePriority === '1' && fullTicket.severity === '2' && fullTicket.processStatus === 'submitTest' && fullTicket.completeRate === 55 && fullTicket.closeStatus === 0, '优先级、严重性、流程状态、完成率、关闭标记更新')
check(fullTicket.plannedStartAt === '2026-12-03 10:00:00' && fullTicket.plannedEndAt === '2026-12-20 18:00:00', '计划起止时间更新')
check(fullTicket.projectId === 'p-pay' && fullTicket.projectName === '刷新后的项目名' && fullTicket.moduleName === '刷新后模块' && fullTicket.versionName === '刷新后版本', '所属项目、模块、版本更新（兼容 projectModuleName/projectVersionName）')
check(fullTicket.projectModuleId === 'm1' && fullTicket.projectVersionId === 'v1' && fullTicket.difficulty === 3 && fullTicket.times === 8 && fullTicket.bizProjectName === '业务项目', '详情中额外建模的只读字段更新')
check(fullTicket.remoteDetail?.projectModuleName === '刷新后模块' && fullTicket.remoteDetail?.projectVersionName === '刷新后版本' && fullTicket.remoteDetail?.difficulty === 3, '完整清洗后的远端快照保留，供页面查看未单独建模字段')
check(fullTicket.remoteVersion !== oldVersion && fullTicket.lastRefreshAt !== '' && fullTicket.syncState === 'changed', '即使旧 remoteVersion 是精简格式，刷新仍识别为已更新并记录刷新时间')
check(fullTicket.localPriority === 'P1' && fullTicket.sceneId === 'local-scene' && fullTicket.responseDraft === '本地答复草稿' && fullTicket.executionStatus === '待派单', '刷新不改本地紧急度、场景、草稿、执行状态')
check(JSON.stringify(domain.table('tickets').get(siblingId)) === siblingBefore && JSON.stringify(domain.table('tasks').get('task-sibling')) === siblingTaskBefore, '同项目兄弟工单与其任务完全不被修改（含已归档任务）')
check(JSON.stringify(domain.table('tickets').get(siblingId).attachments) === siblingAnnexBefore, '不触碰兄弟工单的附件缓存')

// 同一版本、字段未变再次刷新：不误报 changed，不丢失既有成员等已知值。
const refreshedAgain = await testService.refreshTicket(payTicketId, 'user')
const firstVersion = domain.table('tickets').get(payTicketId).remoteVersion
const secondRefresh = await testService.refreshTicket(payTicketId, 'user')
check(firstVersion === secondRefresh.remoteVersion, '详情未变化再次刷新版本稳定，不反复误报 changed')
check(refreshedAgain.title === '刷新后的标题' && refreshedAgain.creator === '刷新后创建人', '重复刷新保持全部远端字段')
// 局部回包缺少可选字段：不把已知道事实或本地成员清空。
// 详情局部回包（去掉可选字段）；成员接口用隔离的假适配器，模拟成员名单读取失败。
testService.adapter = async () => ({
  ...fakeAdapter,
  async itemDetail(itemId) {
    const detail = await fakeAdapter.itemDetail(itemId)
    delete detail.testHeadName
    delete detail.projectModuleName
    delete detail.projectName
    delete detail.createName
    delete detail.members
    return detail
  },
  async memberUserIds() { throw new Error('成员接口临时不可用') },
})
const partial = await testService.refreshTicket(payTicketId, 'user')
check(partial.headName === '刷新后负责人' && partial.testHeadName === '刷新后测试负责人' && partial.creator === '刷新后创建人', '局部回包未返回的字段保留本地值，不被空串覆盖')
// 成员列表独立读取失败且详情未带成员时，不能用 getById 的缺省值覆盖已缓存名单。
check(partial.moduleName === '刷新后模块' && partial.projectName === '刷新后的项目名' && partial.members.join(',') === UID, '局部回包不误清空已刷新的模块、项目名、成员')
testService.adapter = async () => fakeAdapter
// 远端明确清空可选字段时按远端值落盘（例如移除计划结束时间）。
payItem.endTime = ''
const cleared = await testService.refreshTicket(payTicketId, 'user')
check(cleared.plannedEndAt === '' && cleared.remoteClosed === false, '远端明确返回空值可清空对应字段，不把 closeStatus=0 误判为关闭')
payItem.endTime = '2026-12-20 18:00:00'
await testService.refreshTicket(payTicketId, 'user')

// 星图详情主数据之外，成员 id / 姓名是独立接口，且只读本工单。
const memberCalls = []
testService.adapter = async () => ({
  ...fakeAdapter,
  async memberUserIds(itemId) { memberCalls.push(['ids', itemId]); return ['u1', 'u2'] },
  async memberUserNames(itemId, ids) { memberCalls.push(['names', itemId, ...ids]); return { u1: '负责人甲', u2: '成员乙' } },
})
const withMembers = await testService.refreshTicket(payTicketId, 'user')
check(withMembers.members.join(',') === 'u1,u2' && withMembers.memberNames.u1 === '负责人甲' && withMembers.memberNames.u2 === '成员乙', '刷新本工单同时读取成员 id/姓名并写入本地')
check(memberCalls.every(call => call[1] === 'i-project') && memberCalls.length === 2, '成员接口只请求当前工单，不遍历项目成员')
testService.adapter = async () => ({
  ...fakeAdapter,
  async memberUserIds() { throw new Error('成员接口临时失败') },
})
const membersKept = await testService.refreshTicket(payTicketId, 'user')
check(membersKept.members.join(',') === 'u1,u2' && membersKept.memberNames.u2 === '成员乙' && membersKept.title === '刷新后的标题', '成员接口失败保留旧成员并仍刷新主数据')
testService.adapter = async () => fakeAdapter

// 整项目同步的 projectNames 范围仍只按名称包含筛选（与详情刷新是两条路径）。
remote.pageCalls.length = 0
const runNamed = await testService.sync('manual', envId, 'user', { projectNames: ['二期'] })
check(runNamed.status === 'ok' && remote.pageCalls.length === 1 && remote.pageCalls[0] === 'p-pay2', '整项目同步仍可按 projectNames 包含匹配限定范围，不受单条刷新影响')

// 场景 B：单条刷新发现星图事项流程已到终态（complete），本地任务必须归档为 DONE。
console.log('\n[3] 单条刷新发现星图流程已完成 → 工单状态与任务一起收尾')
let task = await testService.autoIngestAfterSync(payTicketId)
check(Boolean(task) && task.status !== 'DONE', '前置：同步后已建活跃任务')
// 模拟星图网页将状态改为 complete（closeStatus 可能仍为 0，未关闭但流程终结）。
let item = listFor('p-pay')[0]
item.processStatus = 'complete'
const refreshed = await testService.refreshTicket(payTicketId, 'user')
const afterTicket = await testService.getTicket(payTicketId)
const afterTask = domain.table('tasks').get(task.taskId)
check(afterTicket.processStatus === 'complete' && afterTicket.executionStatus === '已完成', '单条刷新后工单流程状态与本地执行状态对齐为已完成')
check(afterTask.status === 'DONE' && Boolean(afterTask.archivedAt), '流程终态时单条刷新把活跃任务一起归档为 DONE（不再挂在待办）')
check(afterTicket.remoteClosed === false && afterTask.acceptedAt === '', '流程完成不等于关闭，也不伪称本地已验收')

// 场景 C：remoteClosed 已由前一次刷新写入但任务仍活跃（修复前 outcome='changed' 时会漏收尾），
// 再次刷新即使内容未变也必须归档。
console.log('\n[4] remoteClosed 已写入但任务仍活跃时，再次刷新仍收尾')
const otherId = `${envId}:i-other`
// 通过整项目同步收录「其他」项目，建立后续关闭场景的任务。
await testService.sync('manual', envId, 'user', { projectNames: ['其他'] })
await testService.autoIngestAfterSync(otherId)
const otherList = listFor('p-other')
otherList[0].closeStatus = 1
otherList[0].processStatus = 'complete'
// 模拟前一次刷新只写入了工单远程字段、遗漏任务收尾。
await testService.refreshTicket(otherId, 'user')
const otherTicket = await testService.getTicket(otherId)
check(otherTicket.remoteClosed === true && otherTicket.executionStatus === '已完成', '关闭事项单条刷新后工单标记关闭/已完成')
const otherTask = await testService.getTask(otherId)
check(Boolean(otherTask) && otherTask.status === 'DONE' && Boolean(otherTask.archivedAt), '关闭确认后任务已归档')
// 手工把任务恢复成活跃但工单仍 remoteClosed，验证再次刷新（内容未变）能补救收尾。
await domain.table('tasks').put(otherTask.taskId, { ...otherTask, status: 'WAITING_REVIEW', archivedAt: '', archivedReason: '' })
let repaired
try { await testService.refreshTicket(otherId, 'user'); repaired = domain.table('tasks').get(otherTask.taskId) } catch (error) {
  problems.push(`再次刷新抛错：${error instanceof Error ? error.message : String(error)}`)
}
check(Boolean(repaired) && repaired.status === 'DONE' && Boolean(repaired.archivedAt), '再次刷新（内容未变、outcome=unchanged/changed 非 closed）仍把活跃任务收尾')

console.log('\n[5] 附件接口失败不阻断状态刷新')
remote.annexDown = true
const pay2Id = `${envId}:i-pay2`
await testService.sync('manual', envId, 'user', { projectNames: ['二期'] })
listFor('p-pay2')[0].processStatus = 'finished'
const refreshedPay2 = await testService.refreshTicket(pay2Id, 'user')
const pay2Ticket = await testService.getTicket(pay2Id)
check(pay2Ticket.executionStatus === '已完成' && pay2Ticket.processStatus === 'finished', '附件读取失败时工单状态仍更新为已完成')
check(refreshedPay2 !== undefined && refreshedPay2.removed !== true, '附件失败不影响刷新返回值')
remote.annexDown = false

console.log('\n[6] 前端接线：详情只刷新本工单，不调用项目同步')
const { readFile } = await import('node:fs/promises')
const clientSrc = await readFile(path.join(root, 'src/client/workbench-runtime.js'), 'utf8')
const refreshFn = clientSrc.slice(clientSrc.indexOf('async function refreshCurrentTicket()'), clientSrc.indexOf('async function reassignTask('))
check(refreshFn.includes("rpc('refreshTicket', { ticketId: task.ticketId })") && refreshFn.includes('const res = await rpc('), '详情刷新按钮只发 refreshTicket，且传当前 ticketId')
check(!refreshFn.includes("rpc('sync'") && !refreshFn.includes('projectIds') && !refreshFn.includes('projectId'), '详情刷新不调用整项目 sync、不传项目范围')
check(clientSrc.includes('data-op="refresh-ticket"') && clientSrc.includes('刷新本工单') && !clientSrc.includes('data-op="sync-project"'), '详情按钮文案为「刷新本工单」，没有同步本项目入口')
check(!clientSrc.includes("rpc('switchTaskSession'") && clientSrc.includes("rpc('correctTaskDispatch', {") && clientSrc.includes("mode: 'switch'"), '切换会话改走已存在的 correctTaskDispatch，带显式 switch 模式')

console.log(`\n${problems.length} problem(s)`)
if (problems.length) { for (const p of problems) console.error(' - ' + p); process.exit(1) }
console.log('SYNC PROJECT STATUS SMOKE OK')
