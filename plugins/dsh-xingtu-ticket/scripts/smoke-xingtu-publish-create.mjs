/**
 * 离线回归：星图回写/流转、主动新建事项 + 回读同步。
 * 覆盖线上已暴露的问题：星图业务码为字符串时被吞、新建事项缺开始/结束时间导致流转失败、
 * 回写后未校验远端真实状态却提示成功、以及通过插件创建星图事项并写入本地工单/任务。
 * 全部使用内存 domain 和假 adapter/fetch，不访问真实星图或 profile。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
const { TicketService, XingtuAdapter } = mod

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

console.log('\n[1] XingtuAdapter：字符串业务码必须按失败处理，成功码 "200" 正常放行')
{
  const originalFetch = globalThis.fetch
  const responses = []
  let nextBody = { code: '200', msg: '操作成功', data: { accessToken: { value: 'token-1' } } }
  globalThis.fetch = async () => new Response(JSON.stringify(nextBody), { status: 200, headers: { 'content-type': 'application/json' } })
  const adapter = new XingtuAdapter('http://x.test', 'acct', 'pwd', 5000)
  await adapter.login()
  check(adapter.token === 'token-1', '登录响应 code="200"（字符串）被正常接受')

  nextBody = { code: '-2', msg: '请先设置开始时间', data: null }
  let rejected
  try { await adapter.setProcessStatus('item-1', 'progress') } catch (error) { rejected = error }
  check(Boolean(rejected) && rejected.code === 'xingtu/-2' && rejected.message.includes('请先设置开始时间'), 'handleProcessStatus 返回 code="-2" 时抛错并保留服务端原文')
  await reject(() => adapter.setProcessStatus('item-1', 'progress'), /请先设置开始时间/, '失败的业务码不会被当成成功')

  nextBody = { code: '200', msg: '操作成功', data: 'new-item-9' }
  const added = await adapter.addItem({ title: 'x' })
  check(added.id === 'new-item-9', 'addItem 解析字符串 data 为事项 id')
  nextBody = { code: 200, msg: '操作成功', data: { id: 'obj-item-1', identifier: 'XT-EXAMPLE-ID' } }
  const addedObj = await adapter.addItem({ title: 'y' })
  check(addedObj.id === 'obj-item-1' && addedObj.raw.identifier === 'XT-EXAMPLE-ID', 'addItem 兼容对象 data')
  globalThis.fetch = originalFetch
  void responses
}

const domain = memoryDomain()
const credentials = new Map()
const fakeCredentials = {
  async resolve(ref) { const v = credentials.get(ref); return v ? { value: v } : undefined },
  async set(ref, value) { credentials.set(ref, value) },
  async describe(ref) { return { configured: credentials.has(ref) } },
}
const config = mod.Config['~standard'].validate({}).value
config.autoTrackEnabled = true
config.execProvider = 'prov-good'
config.execModel = 'model-good'
const ctx = new Context()
ctx.get = name => ({ credentials: fakeCredentials })[name]
ctx.logger = { warn() {}, info() {}, error() {}, debug() {} }
Object.defineProperty(ctx, 'storageDomain', { value: { open: async () => domain, get: () => domain, closeAll: async () => {} }, configurable: true })
ctx.tools = { register() {} }

const service = new TicketService(ctx, config)
await service.ready()
const envId = await service.saveEnvironment({ name: '回归环境', baseUrl: 'http://127.0.0.1:9', account: 'qa', password: 'test-secret', enabled: true })

function ticket(identifier, title) {
  const id = `${envId}:${randomUUID().slice(0, 8)}`
  return {
    ticketId: id, environmentId: envId, itemId: randomUUID().slice(0, 8), identifier,
    projectId: 'p1', projectName: '泰安市鲁通码平台实施项目', moduleName: '', versionName: '', type: 'devops', title,
    detail: '正文', creator: 'QA', head: 'u1', headName: '负责人', testHead: '', members: [],
    remotePriority: '2', localPriority: 'P1', severity: '', processStatus: 'toBeStart', closeStatus: 0,
    completeRate: 0, remoteClosed: false, sceneId: '', executionStatus: '待派单', plannedStartAt: '', plannedEndAt: '',
    createTime: '', remoteHours: 0, localHours: 0, responseDraft: '', responses: [], myRole: 'head', source: 'sync',
    syncState: 'synced', remoteVersion: '', localRevision: 0, createdAt: NOW, updatedAt: NOW, lastSyncAt: NOW,
    lastRefreshAt: '', hoursDate: '', attachments: [], remoteUpdateTime: '',
  }
}

const FINISH = new Set(['complete', 'cancel', 'notHandled'])
function makeFakeAdapter(options = {}) {
  const state = {
    id: options.id ?? 'item-1', identifier: options.identifier ?? 'XT-EXAMPLE-ID', title: options.title ?? '【运维】EXAMPLE-PLACEHOLDER数据梳理汇总表填写与归档',
    content: '正文', type: 'devops', priority: 2, difficulty: 2, processStatus: 'toBeStart', closeStatus: 0, completeRate: 0,
    startTime: '', endTime: '', head: 'u1', headName: '负责人', testHead: '', members: [],
  }
  const calls = []
  const projects = [
    { id: 'p1', name: '泰安市鲁通码平台实施项目' },
    { id: 'p2', name: '泰安其他项目' },
  ]
  const mode = { silentStatus: false, detailError: false, ...options }
  let createdDone = false
  const adapter = {
    state, calls, projects,
    async myProjects() { calls.push(['myProjects']); return projects },
    async addItem(payload) {
      calls.push(['addItem', payload])
      if (mode.createError) throw new Error('无效事项类型')
      createdDone = true
      return { id: 'new-item-1', raw: { identifier: 'XT-EXAMPLE-ID' } }
    },
    async itemDetail(id) {
      calls.push(['itemDetail', id])
      if (id === 'new-item-1' && createdDone) {
        if (mode.detailError) throw new Error('回读失败')
        return {
          id: 'new-item-1', identifier: 'XT-EXAMPLE-ID', title: '【运维】新登记任务', content: '正文内容', type: 'devops', priority: 2,
          difficulty: 2, processStatus: 'toBeStart', closeStatus: 0, completeRate: 0, startTime: null, endTime: null,
          head: 'u1', headName: '负责人', testHead: null, members: [], projectName: '泰安市鲁通码平台实施项目',
        }
      }
      if (options.detailError) throw new Error('回读失败')
      return JSON.parse(JSON.stringify(state))
    },
    async subsequentStatuses() {
      calls.push(['subsequentStatuses'])
      return [{ code: 'toBeStart', name: '待开始' }, { code: 'progress', name: '处理中' }, { code: 'complete', name: '完成' }]
    },
    async editStartTime(id, startTime) {
      calls.push(['editStartTime', id, startTime])
      if (mode.startTimeError) throw new Error('设置开始时间失败')
      state.startTime = startTime
      if (mode.silentStatus) return null
      return null
    },
    async editEndTime(id, endTime) { calls.push(['editEndTime', id, endTime]); state.endTime = endTime; return null },
    async setProcessStatus(id, status) {
      calls.push(['setProcessStatus', id, status])
      if (mode.silentStatus) return null
      if (status !== 'toBeStart' && !state.startTime) throw new Error('POST /work/item/handleProcessStatus 失败：请先设置开始时间')
      if (FINISH.has(status) && !state.endTime) throw new Error('POST /work/item/handleProcessStatus 失败：请先设置结束时间')
      state.processStatus = status
      return null
    },
    async setCompleteRate(id, completeRate) { calls.push(['setCompleteRate', id, completeRate]); state.completeRate = completeRate; return null },
    async editContent(id, title, content) { calls.push(['editContent', id, title, content]); state.title = title; state.content = content; return null },
    async hoursByDate() { calls.push(['hoursByDate']); return [] },
    async reportHours(date, items) { calls.push(['reportHours', date, items]); return null },
  }
  return adapter
}

console.log('\n[2] 回写预览：新建事项缺开始/结束时间时列出补齐步骤（只读）')
{
  const tk = ticket('XT-EXAMPLE-ID', '【运维】EXAMPLE-PLACEHOLDER数据梳理汇总表填写与归档')
  await domain.table('tickets').put(tk.ticketId, tk)
  const adapter = makeFakeAdapter({ id: tk.itemId, identifier: tk.identifier, title: tk.title })
  service.adapter = async () => adapter
  const preview = await service.publishPreview(tk.ticketId, { processStatus: 'complete', completeRate: 100 })
  check(preview.warnings.length === 0, 'complete 在当前可流转状态列表内，不产生拦截警告')
  check(preview.steps.map(s => s.operation).join('>') === 'startTime>endTime>processStatus>completeRate', '预览按 startTime→endTime→processStatus→completeRate 排序')
  check(preview.operations.includes('开始时间') && preview.operations.includes('结束时间'), '预览显式列出补齐开始/结束时间')
  check(adapter.calls.every(call => !['setProcessStatus', 'editStartTime', 'editEndTime', 'setCompleteRate'].includes(call[0])), '预览不发送任何写请求')
  check(adapter.state.processStatus === 'toBeStart', '预览后远端状态不变')

  console.log('\n[3] 确认回写：补齐时间后真实流转，回读一致才更新本地为已完成')
  let verified
  try {
    verified = await service.publish(tk.ticketId, { processStatus: 'complete', completeRate: 100 }, true, 'user')
  } catch (error) {
    check(false, `确认回写不应失败：${error.message}`)
  }
  check(Boolean(verified) && verified.receipts.some(r => r.startsWith('startTime')) && verified.receipts.some(r => r.startsWith('processStatus')), '回执包含补齐时间与状态流转')
  const writes = adapter.calls.map(call => call[0]).filter(name => !['itemDetail', 'subsequentStatuses'].includes(name))
  check(writes.join('>') === 'editStartTime>editEndTime>setProcessStatus>setCompleteRate', '写请求按预览顺序真实发送')
  check(Boolean(adapter.state.startTime) && Boolean(adapter.state.endTime) && adapter.state.processStatus === 'complete' && adapter.state.completeRate === 100, '远端状态/完成率/起止时间均生效')
  const local = await service.getTicket(tk.ticketId)
  check(local.processStatus === 'complete' && local.completeRate === 100, '本地工单回读为 complete / 100%')
  check(local.executionStatus === '已完成' && local.remoteClosed === false, '本地执行状态对齐已完成，星图 closeStatus 仍保持独立')
  const audits = await service.listAudit(tk.ticketId, 50)
  check(audits.some(a => a.action === 'publish.submitted' && a.detail.includes('已回读星图确认')), '成功写入审计 publish.submitted')
}

console.log('\n[4] 回写失败：服务端拒绝或静默不生效时必须报错、不得伪报成功')
{
  const tk = ticket('XT-EXAMPLE-ID', '静默失败测试单')
  await domain.table('tickets').put(tk.ticketId, tk)
  const adapter = makeFakeAdapter({ id: tk.itemId, identifier: tk.identifier, title: tk.title, silentStatus: true })
  service.adapter = async () => adapter
  let error
  try { await service.publish(tk.ticketId, { processStatus: 'progress' }, true, 'user') } catch (caught) { error = caught }
  check(Boolean(error) && error.code === 'ticket/publish-failed' && /回读状态仍为/.test(error.message), '静默不生效被回读校验识破并抛出明确错误')
  const local = await service.getTicket(tk.ticketId)
  check(local.processStatus === 'toBeStart' && local.executionStatus === '待派单', '本地不被错误地改成目标状态')
  const audits = await service.listAudit(tk.ticketId, 50)
  check(audits.some(a => a.action === 'publish.failed' && a.detail.includes('回读状态仍为')), '失败写审计 publish.failed')
  check(!audits.some(a => a.action === 'publish.submitted'), '失败不写 publish.submitted')

  const tk2 = ticket('XT-EXAMPLE-ID', '前置步骤失败测试单')
  await domain.table('tickets').put(tk2.ticketId, tk2)
  const adapter2 = makeFakeAdapter({ id: tk2.itemId, identifier: tk2.identifier, title: tk2.title, startTimeError: true })
  service.adapter = async () => adapter2
  let error2
  try { await service.publish(tk2.ticketId, { processStatus: 'progress' }, true, 'user') } catch (caught) { error2 = caught }
  check(Boolean(error2) && /星图回写失败.*设置开始时间失败/.test(error2.message), '前置写接口失败时透出原始失败原因')
  check(!adapter2.calls.some(call => call[0] === 'setProcessStatus'), '前置步骤失败后不继续发送状态流转请求')
  await reject(() => service.publish(tk2.ticketId, { processStatus: 'progress' }, false, 'user'), /确认|confirm/, '未确认的回写被拒绝')
}

console.log('\n[5] 新建星图事项：预览不写、确认后创建 + 回读 + 本地工单/任务同步')
{
  const adapter = makeFakeAdapter()
  service.adapter = async () => adapter
  const input = {
    projectName: '鲁通码', type: 'devops', title: '【运维】新登记任务', detail: '正文内容',
    priority: 2, difficulty: 2,
  }
  const preview = await service.previewCreateXingtuItem(input)
  check(preview.supported === true && preview.project.id === 'p1', '项目名关键字唯一命中 p1')
  check(preview.request.type === 'devops' && preview.request.title === input.title && preview.request.content === '正文内容', '预览请求体字段与脚本 add 结构一致')
  check(preview.request.priority === 2 && preview.request.difficulty === 2 && preview.request.completeRate === 0 && preview.request.closeStatus === 0, '默认 priority/difficulty/completeRate/closeStatus 正确')
  check(adapter.calls.every(call => call[0] === 'myProjects'), 'create-preview 只读项目列表，不调用 addItem/itemDetail')
  await reject(() => service.createXingtuItem(input, false, 'agent'), /确认|confirm/, '未确认的创建被拒绝')
  check(adapter.calls.every(call => call[0] !== 'addItem'), '未确认时未调用 addItem')

  const created = await service.createXingtuItem(input, true, 'agent')
  const addCalls = adapter.calls.filter(call => call[0] === 'addItem')
  check(addCalls.length === 1 && addCalls[0][1].projectId === 'p1', '确认后只调用一次 /work/item/add 且带 projectId')
  check(created.created === true && created.item.id === 'new-item-1' && created.item.identifier === 'XT-EXAMPLE-ID', '结果返回回读后的新事项 id/编号')
  const ticketId = `${envId}:new-item-1`
  check(created.ticket.ticketId === ticketId && created.ticket.identifier === 'XT-EXAMPLE-ID' && created.ticket.itemId === 'new-item-1', '新事项已写入本地工单')
  check(created.ticket.source === 'sync' && created.ticket.myRole === 'head' && created.ticket.processStatus === 'toBeStart', '本地工单来源/角色/状态正确')
  check(Boolean(created.task) && created.task.ticketId === ticketId, '创建后自动分诊建立本地任务')
  const listed = await service.listTickets({ query: 'XT-EXAMPLE-ID' })
  check(listed.items.some(item => item.ticketId === ticketId), '新工单在本地列表中可查')
  const audits = await service.listAudit(ticketId, 50)
  check(audits.some(a => a.action === 'item.created') && audits.some(a => a.action === 'item.synced'), '创建与同步均写入审计')
}

console.log('\n[6] 新建校验与故障边界')
{
  const adapter = makeFakeAdapter()
  service.adapter = async () => adapter
  await reject(() => service.previewCreateXingtuItem({ projectName: '泰安', type: 'devops', title: 'x' }), /多个项目.*projectId/, '项目关键字命中多个时拒绝并要求指定 projectId')
  await reject(() => service.previewCreateXingtuItem({ projectName: '不存在', type: 'devops', title: 'x' }), /未找到|可选/, '项目不存在时给出候选')
  await reject(() => service.previewCreateXingtuItem({ projectName: '鲁通码', type: 'badtype', title: 'x' }), /无效事项类型/, '非法事项类型在发请求前拒绝')
  await reject(() => service.previewCreateXingtuItem({ projectName: '鲁通码', type: 'devops', title: 'x', severity: 1 }), /severity 仅/, '非缺陷类型传 severity 被拒绝')
  await reject(() => service.previewCreateXingtuItem({ projectName: '鲁通码', type: 'devops', title: '' }), /标题|title/, '空标题被拒绝')
  const alias = await service.previewCreateXingtuItem({ projectName: '鲁通码', type: 'task', title: '别名映射' })
  check(alias.request.type === 'job', 'task 别名映射为 job')
  check(adapter.calls.every(call => call[0] !== 'addItem'), '所有校验失败场景均未调用 addItem')

  const failCreate = makeFakeAdapter({ createError: true })
  service.adapter = async () => failCreate
  await reject(() => service.createXingtuItem({ projectName: '鲁通码', type: 'devops', title: '创建失败' }, true, 'agent'), /无效事项类型/, '星图创建接口报错时原样透出')
  check((await service.listAudit('', 50)).some(a => a.action === 'item.create-failed'), '创建接口失败写入 item.create-failed 审计')

  const failSync = makeFakeAdapter({ detailError: true })
  service.adapter = async () => failSync
  let syncError
  try { await service.createXingtuItem({ projectName: '鲁通码', type: 'devops', title: '回读失败' }, true, 'agent') } catch (caught) { syncError = caught }
  check(Boolean(syncError) && syncError.code === 'ticket/create-sync-failed' && syncError.message.includes('new-item-1') && syncError.message.includes('请勿重复创建'), '远端已创建但回读失败时错误带上新 id 并提示勿重复创建')
  check(failSync.calls.filter(call => call[0] === 'addItem').length === 1, '回读失败后不自动重试创建')
  check((await service.listAudit('', 200)).some(a => a.action === 'item.created-sync-failed' && a.detail.includes('new-item-1')), '同步失败写入审计并保留新事项 id')
}

console.log('\n[7] 工具 schema 暴露 create-preview / create')
{
  const toolDefs = []
  mod.registerTools(service, tool => toolDefs.push(tool))
  const publishTool = toolDefs.find(tool => tool.name === 'xingtu_ticket_publish')
  check(Boolean(publishTool), 'xingtu_ticket_publish 已注册')
  check(publishTool.description.includes('create-preview') && publishTool.description.includes('create'), '工具描述说明新建能力')
  for (const field of ['type', 'projectId', 'projectName', 'priority', 'difficulty', 'severity', 'times', 'startTime', 'endTime', 'sceneId', 'localPriority']) {
    check(Boolean(publishTool.parameters.properties[field]), `工具参数包含 ${field}`)
  }
  const exec = { signal: new AbortController().signal }
  const preview = await publishTool.execute({ action: 'create-preview', projectName: '鲁通码', type: 'devops', title: '经工具预览', detail: '内容' }, exec)
  check(preview.supported === true && preview.request.title === '经工具预览', '经工具 action=create-preview 返回真实请求预览')
  await reject(() => publishTool.execute({ action: 'create', projectName: '鲁通码', type: 'devops', title: '经工具创建' }, exec), /确认|confirm/, '经工具 action=create 未确认被拒绝')
}

if (problems.length) {
  console.error(`\nXINGTU PUBLISH/CREATE TESTS FAILED (${problems.length}):`)
  for (const problem of problems) console.error(' -', problem)
  process.exit(1)
}
console.log('\nXINGTU PUBLISH/CREATE TESTS OK')
