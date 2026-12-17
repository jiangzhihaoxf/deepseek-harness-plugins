/**
 * 用真实账号在同进程内驱动 TicketService 完成「保存环境 → 测试连接 → 同步 → 读取工单」，
 * 验证插件端到端可用（含真实星图 HTTP）。
 *
 * 不写入进度：只读验证，除环境配置外不改动远端数据。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)

const problems = []
const ok = (flag, message) => {
  if (flag) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}

// ---- 内存 domain ----
const tables = new Map()
const table = name => {
  if (!tables.has(name)) tables.set(name, new Map())
  const store = tables.get(name)
  return {
    get: k => store.get(k),
    entries: () => store.entries(),
    keys: () => store.keys(),
    get size() { return store.size },
    async put(k, v) { store.set(k, v) },
    async delete(k) { return store.delete(k) },
    async deleteMany() { return 0 },
    async update(k, fn) {
      if (!store.has(k)) throw new Error(`no record ${k}`)
      const next = fn(store.get(k)); store.set(k, next); return next
    },
  }
}
let globalValue = { auditSeq: 0, scheduleId: '' }
const domain = { name: 'xingtu_ticket', table, global: { get: () => globalValue, set: async v => { globalValue = v } }, async close() {} }

class FakeStorageDomain extends Service {
  constructor(ctx) { super(ctx, 'storageDomain') }
  async open() { return domain }
  get() { return domain }
}
class FakeTools extends Service {
  constructor(ctx) { super(ctx, 'tools') }
  register() { return () => {} }
}
class FakeCredentials extends Service {
  constructor(ctx) { super(ctx, 'credentials'); this.store = new Map() }
  async resolve(ref) { const v = this.store.get(ref); return v === undefined ? undefined : { value: v, source: 'test' } }
  async set(ref, value) { this.store.set(ref, value) }
  async describe(ref) { return { configured: this.store.has(ref) } }
}

const ctx = new Context()
ctx.plugin(FakeStorageDomain)
ctx.plugin(FakeTools)
ctx.plugin(FakeCredentials)
await new Promise(r => setTimeout(r, 150))

const config = mod.Config['~standard'].validate({}).value
mod.apply(ctx, config)
for (let i = 0; i < 100; i++) {
  if (ctx.get('xingtuTicket') !== undefined) break
  await new Promise(r => setTimeout(r, 20))
}
const remote = ctx.get('xingtuTicket')
if (!remote) { console.error('remote service missing'); process.exit(1) }

const BASE = 'https://example.invalid/xingtu'
const ACCOUNT = 'your-account'
const PASSWORD = 'your-password'

console.log('\n[1] 保存环境')
const saved = await remote.saveEnvironment({ name: '福州星图（验证）', baseUrl: BASE, account: ACCOUNT, password: PASSWORD, enabled: true })
ok(typeof saved.environmentId === 'string', `保存环境成功：${saved.environmentId}`)

console.log('\n[2] 测试连接（真实 HTTP 登录 + 项目列表）')
let probe
try {
  probe = await remote.testEnvironment({ environmentId: saved.environmentId })
  ok(probe.ok === true, `测试连接：${probe.message ?? JSON.stringify(probe)}`)
} catch (error) {
  ok(false, `测试连接抛错：${error?.message ?? error}`)
}

console.log('\n[3] 同步真实工单')
let sync
try {
  sync = await remote.sync({})
  console.log('  sync result:', JSON.stringify(sync).slice(0, 300))
  ok(sync && (sync.ok !== false), '同步调用未报错')
} catch (error) {
  ok(false, `同步抛错：${error?.message ?? error}`)
}

console.log('\n[4] 读取工单列表')
const list = await remote.listTickets({ limit: 50 })
ok(Array.isArray(list.items), `listTickets 返回 ${list.items?.length ?? 0} 条，total=${list.total}`)

if (list.items?.length) {
  const t = list.items[0]
  console.log('\n[5] 首条工单字段：')
  for (const key of ['identifier', 'title', 'projectName', 'moduleName', 'type', 'processStatus', 'remotePriority', 'localPriority', 'executionStatus', 'headName', 'createTime', 'completeRate', 'remoteHours', 'sceneId', 'sceneName']) {
    const v = t[key]
    const filled = v !== undefined && v !== null && v !== ''
    ok(filled, `  ${key} = ${JSON.stringify(v)?.slice(0, 60)}`)
  }
  const detail = await remote.getTicket({ ticketId: t.ticketId })
  ok(detail?.ticket, 'getTicket 返回详情')
  const stats = await remote.stats({})
  ok(typeof stats.total === 'number', `stats.total = ${stats.total}`)
  const state = await remote.state()
  ok(state.environments.length > 0, `state.environments = ${state.environments.length}`)
  ok(state.runs.length > 0, `state.runs = ${state.runs.length}`)
}

if (problems.length) {
  console.error(`\nPROBLEMS (${problems.length}):`)
  for (const p of problems) console.error(' -', p)
  process.exit(1)
}
console.log('\nE2E LIVE OK')
process.exit(0)
