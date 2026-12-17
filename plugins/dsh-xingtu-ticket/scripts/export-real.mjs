/**
 * 用真实星图账号同步一次，并把页面所需的全部数据导出成 JSON，
 * 供 scripts/preview.mjs 渲染出「真实数据」的页面截图。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { Context, Service } from '@deepseek-ai/cordis'

const root = path.resolve(process.argv[2] ?? '.')
const out = path.resolve(process.argv[3] ?? '/c/temp/xingtu-real.json')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)

const tables = new Map()
const table = name => {
  if (!tables.has(name)) tables.set(name, new Map())
  const store = tables.get(name)
  return {
    get: k => store.get(k), entries: () => store.entries(), keys: () => store.keys(),
    get size() { return store.size },
    async put(k, v) { store.set(k, v) }, async delete(k) { return store.delete(k) },
    async deleteMany() { return 0 },
    async update(k, fn) { const n = fn(store.get(k)); store.set(k, n); return n },
  }
}
let g = { auditSeq: 0, scheduleId: '' }
const domain = { name: 'xingtu_ticket', table, global: { get: () => g, set: async v => { g = v } }, async close() {} }
class F1 extends Service { constructor(c) { super(c, 'storageDomain') } async open() { return domain } get() { return domain } }
class F2 extends Service { constructor(c) { super(c, 'tools') } register() { return () => {} } }
class F3 extends Service {
  constructor(c) { super(c, 'credentials'); this.m = new Map() }
  async resolve(r) { const v = this.m.get(r); return v === undefined ? undefined : { value: v } }
  async set(r, v) { this.m.set(r, v) }
  async describe(r) { return { configured: this.m.has(r) } }
}
const ctx = new Context()
ctx.plugin(F1); ctx.plugin(F2); ctx.plugin(F3)
await new Promise(r => setTimeout(r, 150))
mod.apply(ctx, mod.Config['~standard'].validate({}).value)
for (let i = 0; i < 100; i++) { if (ctx.get('xingtuTicket')) break; await new Promise(r => setTimeout(r, 20)) }
const remote = ctx.get('xingtuTicket')

const { environmentId } = await remote.saveEnvironment({
  name: '福州星图（生产）',
  baseUrl: 'https://example.invalid/xingtu',
  account: 'your-account', password: 'your-password', enabled: true,
})

const run = await remote.sync({})
console.log('sync:', run.status, 'added', run.added)

// 建两个真实场景，并按项目名规则分配一部分工单，让卡片有场景名可显示
const s1 = await remote.saveScene({ name: '缴费平台', workspaceId: '', cwd: process.cwd(), defaultPreset: '' })
const s2 = await remote.saveScene({ name: '公交出行', workspaceId: '', cwd: process.cwd(), defaultPreset: '' })

const all = await remote.listTickets({ limit: 400 })
let n = 0
for (const t of all.items) {
  const target = /公交|乘车|卡证|福码/.test(t.title) ? s1.sceneId : (/缴费|支付|订单|发票/.test(t.title) ? s2.sceneId : '')
  if (!target || n >= 12) continue
  await remote.updateTicket({ ticketId: t.ticketId, sceneId: target })
  n++
}
console.log('场景已分配:', n)

const state = await remote.state()
const list = await remote.listTickets({ limit: 12 })
const stats = await remote.stats({})

const payload = {
  state: {
    ...state,
    environments: state.environments.map(e => ({ ...e, passwordConfigured: true })),
  },
  list: { items: list.items, total: list.total },
  dispatches: [],
  stats,
  detail: list.items[0] ? await remote.getTicket({ ticketId: list.items[0].ticketId }) : null,
}
await writeFile(out, JSON.stringify(payload, null, 2), 'utf8')
console.log('wrote', out)
console.log('total tickets:', list.total, '| first:', list.items[0]?.identifier, list.items[0]?.title?.slice(0, 20))
process.exit(0)
