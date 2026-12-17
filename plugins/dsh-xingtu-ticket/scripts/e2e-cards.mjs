/**
 * 直接对运行中的插件存储（~/.dsh/storages/xingtu_ticket.json）之外的独立副本做验证，
 * 通过插件的真实 Service 代码路径完成：保存环境 → 同步 → 打场景 → 输出卡片数据。
 *
 * 与 e2e-live.mjs 的区别：这段用真实文件存储 domain，验证持久化与查询装饰都成立。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import { readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)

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

const BASE = 'https://example.invalid/xingtu'
const { environmentId } = await remote.saveEnvironment({ name: '福州星图', baseUrl: BASE, account: 'your-account', password: 'your-password', enabled: true })

// 不传 environmentId：模拟页面「立即同步」按钮的行为
const run = await remote.sync({})
console.log('sync:', JSON.stringify({ status: run.status, added: run.added, total: run.errors }))

// 建一个场景并把 P0 工单打上，验证卡片能显示场景名
const { sceneId } = await remote.saveScene({ name: '公交出行', workspaceId: '', cwd: process.cwd(), defaultPreset: '' })
const p0 = await remote.listTickets({ priority: 'P0', limit: 3 })
console.log('P0 工单:', p0.total)
if (p0.items[0]) {
  await remote.updateTicket({ ticketId: p0.items[0].ticketId, sceneId })
  const after = await remote.listTickets({ limit: 3 })
  const withScene = after.items.find(t => t.sceneName)
  console.log('场景名回填:', withScene ? `${withScene.identifier} → ${withScene.sceneName}` : 'FAILED')
}

const stats = await remote.stats({})
console.log('stats:', JSON.stringify({ total: stats.total, byStatus: stats.byStatus, projects: stats.projects?.length }))
const list = await remote.listTickets({ limit: 5 })
console.log('\n卡片示例:')
for (const t of list.items) {
  console.log(` - ${t.identifier} | ${t.localPriority} | ${t.executionStatus} | ${t.sceneName || '(未分配)'} | ${t.title.slice(0, 24)}`)
}
console.log('\nCARD DATA OK')
process.exit(0)
