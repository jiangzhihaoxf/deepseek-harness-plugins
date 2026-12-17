/**
 * 回归：星图事项被移出成员 / 从可见事项列表消失后，重新同步必须清理本地副本。
 * 用本地 HTTP 替身模拟星图接口，不接触真实星图和本机存储。
 */
import http from 'node:http'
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
  return {
    name: 'xingtu_ticket',
    table,
    global: { get: () => globalValue, set: async value => { globalValue = value } },
    async close() {},
  }
}

const UID = 'u1'
const OTHER = 'u2'
const project = {
  id: 'p1',
  projectName: '莆田市惠民宝升级改造项目（二期）',
  devs: [{ id: UID, userName: 'your-account', userRealName: 'your-real-name' }],
}
const remote = {
  included: { A: true, B: true, C: true },
  members: { A: [UID, OTHER], B: [UID, OTHER], C: [UID] },
  deleted: { A: false, B: false, C: false },
  memberApiDown: false,
  items: {
    A: { id: 'id-a', identifier: 'XT-EXAMPLE-ID', title: '电子钱包对接惠民宝token改造', content: '正文', priority: 2, processStatus: 'submitTest', closeStatus: 0, completeRate: 0, projectId: 'p1', head: OTHER, testHead: null, createTime: '2026-10-30 15:09:51', headName: '刘德永' },
    B: { id: 'id-b', identifier: 'XT-EXAMPLE-ID', title: '另一条工作成员事项', content: '正文', priority: 2, processStatus: 'submitTest', closeStatus: 0, completeRate: 0, projectId: 'p1', head: OTHER, testHead: null, createTime: '2026-10-30 15:09:51', headName: '刘德永' },
    C: { id: 'id-c', identifier: 'XT-EXAMPLE-ID', title: '我负责的事项', content: '正文', priority: 2, processStatus: 'progress', closeStatus: 0, completeRate: 0, projectId: 'p1', head: UID, testHead: null, createTime: '2026-10-30 15:09:51', headName: 'your-real-name' },
  },
}

const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  const body = raw ? JSON.parse(raw) : undefined
  const url = new URL(req.url, 'http://127.0.0.1')
  const send = data => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: 200, msg: 'ok', data }))
  }
  if (url.pathname === '/login') return send({ accessToken: { value: 'test-token' } })
  if (url.pathname === '/project/list') return send([project])
  if (url.pathname === '/work/item/pageList') {
    const records = Object.entries(remote.items)
      .filter(([key]) => remote.included[key])
      .map(([, item]) => item)
    return send({ records, pages: 1, total: records.length })
  }
  if (url.pathname === '/work/item/getById') {
    const entry = Object.entries(remote.items).find(([, item]) => item.id === url.searchParams.get('id'))
    if (!entry || remote.deleted[entry[0]]) return send(null)
    return send(entry[1])
  }
  if (url.pathname === '/work/item/listMemberUserIds') {
    if (remote.memberApiDown) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: 500, msg: 'member api down' }))
      return
    }
    const entry = Object.entries(remote.items).find(([, item]) => item.id === url.searchParams.get('id'))
    return send(entry ? remote.members[entry[0]] : [])
  }
  res.writeHead(404).end('not found')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()

const domain = memoryDomain()
const credentials = new Map()
const fakeCredentials = {
  async resolve(ref) { const value = credentials.get(ref); return value === undefined ? undefined : { value } },
  async set(ref, value) { credentials.set(ref, value) },
  async describe(ref) { return { configured: credentials.has(ref) } },
}
const ctx = {
  storageDomain: { open: async () => domain, get: () => domain, closeAll: async () => {} },
  credentials: fakeCredentials,
  get(name) { return name === 'credentials' ? fakeCredentials : undefined },
  logger: { warn() {}, info() {}, error() {}, debug() {} },
}
const config = { ...mod.Config['~standard'].validate({}).value, autoTrackEnabled: false, requestTimeoutMs: 5000 }
const service = new TicketService(ctx, config)
const envId = await service.saveEnvironment({
  name: '本地回归替身', baseUrl: `http://127.0.0.1:${address.port}`, account: 'your-account', password: 'test-secret', enabled: true,
})
const ticketId = item => `${envId}:${item.id}`

try {
  console.log('\n[1] 首次同步收录负责人 / 工作成员')
  const first = await service.sync('manual', envId)
  check(first.status === 'ok' && first.added === 3, `首次同步新增 3 条（实际 ${first.status}/${first.added}）`)
  check(domain.table('tickets').get(ticketId(remote.items.A)) !== undefined, '工作成员事项 A 已入库')
  check(domain.table('tickets').get(ticketId(remote.items.B)) !== undefined, '工作成员事项 B 已入库')
  check(domain.table('tickets').get(ticketId(remote.items.C)) !== undefined, '负责人事项 C 已入库')

  // 构造 A 的本地任务链和一条手动拉取的本地工单，验证清理边界。
  const now = new Date().toISOString()
  const aTicketId = ticketId(remote.items.A)
  await domain.table('tasks').put('task_a', {
    taskId: 'task_a', ticketId: aTicketId, identifier: 'XT-EXAMPLE-ID', projectName: project.projectName,
    track: 'MANUAL_ONLY', status: 'MANUAL_ONLY', sceneId: '', sessionId: '', dispatchId: '', planMarkdown: '',
    resultSummary: '', triageReason: 'rule', createdAt: now, updatedAt: now,
  })
  await domain.table('plans').put('plan_a', {
    planId: 'plan_a', taskId: 'task_a', projectName: project.projectName, summary: '方案', affectedFiles: [],
    steps: '', risks: '', status: 'pending', createdAt: now, updatedAt: now,
  })
  await domain.table('dispatches').put('dsp_a', {
    dispatchId: 'dsp_a', ticketId: aTicketId, attemptNo: 1, idempotencyKey: 'k', sceneId: '', sceneName: '',
    workspaceId: '', cwd: '', sessionId: 'session-a', agentPreset: '', execProvider: '', execModel: '',
    status: 'accepted', note: '', prompt: '', requestId: '', createdAt: now, acceptedAt: now, startedAt: '',
    heartbeatAt: '', endedAt: '', lastEventSeq: 0, failure: '', watchdogLevel: 'ok', watchdogMessage: '',
  })
  const sample = domain.table('tickets').get(ticketId(remote.items.B))
  await domain.table('tickets').put(`${envId}:manual-1`, {
    ...sample, ticketId: `${envId}:manual-1`, itemId: 'manual-1', identifier: 'XT-EXAMPLE-ID', title: '手动拉取的事项',
    source: 'manual', myRole: 'none', syncState: 'read',
  })

  console.log('\n[2] 事项从 pageList 消失（移出成员）→ 重新同步本地移除')
  remote.included.A = false
  remote.members.A = [OTHER]
  const second = await service.sync('manual', envId)
  check(second.status === 'ok' && second.removed === 1, `同步计数 removed=1（实际 ${second.removed}）`)
  check(domain.table('tickets').get(aTicketId) === undefined, 'A 本地工单已移除')
  check(domain.table('tasks').get('task_a') === undefined, 'A 的任务已移除')
  check(domain.table('plans').get('plan_a') === undefined, 'A 的方案已移除')
  check(domain.table('dispatches').get('dsp_a') === undefined, 'A 的派单已移除')
  check(domain.table('tickets').get(ticketId(remote.items.B)) !== undefined, 'B 仍在本地')
  check(domain.table('tickets').get(ticketId(remote.items.C)) !== undefined, 'C 仍在本地')
  check(domain.table('tickets').get(`${envId}:manual-1`) !== undefined, 'source=manual 的工单不自动清理')
  check(domain.table('sync_runs').get(second.runId)?.removed === 1, 'sync_runs 持久化 removed 计数')
  const removedAudit = (await service.listAudit(aTicketId)).find(event => event.action === 'ticket.removed')
  check(Boolean(removedAudit) && removedAudit.detail.includes('XT-EXAMPLE-ID'), '移除留有审计事件与编号')

  console.log('\n[3] 事项仍在 pageList 但工作成员已不含我 → 重新同步同样移除')
  remote.included.A = true
  remote.members.A = [UID, OTHER]
  await service.sync('manual', envId)
  check(domain.table('tickets').get(aTicketId) !== undefined, '恢复成员后 A 重新入库')
  remote.members.A = [OTHER]
  const third = await service.sync('manual', envId)
  check(third.removed === 1 && domain.table('tickets').get(aTicketId) === undefined, '仅失去成员身份也会本地移除')

  console.log('\n[4] 工作成员接口不可用时降级，不误删仍在列表里的工单')
  remote.members.A = [UID, OTHER]
  await service.sync('manual', envId)
  remote.memberApiDown = true
  const degraded = await service.sync('manual', envId)
  check(degraded.memberCheck === 'unavailable' && degraded.removed === 0, '成员接口失败如实降级且不清理')
  check(domain.table('tickets').get(aTicketId) !== undefined, '降级时 A 保留')
  remote.memberApiDown = false

  console.log('\n[5] 单条刷新核对成员身份；已删除事项也从本地移除')
  remote.members.A = [OTHER]
  const refreshedA = await service.refreshTicket(aTicketId)
  check(refreshedA.removed === true && domain.table('tickets').get(aTicketId) === undefined, '单条刷新发现失去成员身份时移除')
  const cTicketId = ticketId(remote.items.C)
  remote.deleted.C = true
  const refreshedC = await service.refreshTicket(cTicketId)
  check(refreshedC.removed === true && domain.table('tickets').get(cTicketId) === undefined, '单条刷新发现事项已删除时移除')
} finally {
  await new Promise(resolve => server.close(resolve))
}

console.log(`\n${problems.length} problem(s)`)
if (problems.length) {
  for (const problem of problems) console.error(' - ' + problem)
  process.exit(1)
}
console.log('REMOVAL SYNC SMOKE OK')
