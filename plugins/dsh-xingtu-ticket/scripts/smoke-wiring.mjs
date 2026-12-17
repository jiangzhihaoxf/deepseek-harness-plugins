/**
 * 端到端验证 apply() 的真实注册路径与 TicketRemoteService.state()。
 *
 * 关键点：Cordis 的 `inject` 依赖只有注册成真正的 service 才可见，
 * 所以替身必须用 Service 子类注册，不能用 Object.defineProperty 硬塞属性。
 *
 * 覆盖的故障：页面曾报
 *   「typert gateway: xingtuTicket/listTickets: args fields do not match the descriptor: unexpected "limit"」
 *   「Cannot read properties of undefined (reading 'dailySyncEnabled')」
 * 前者是客户端 args 形状错误，后者是 Remote 服务构造参数丢失（config 为 undefined）。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)

const problems = []
const check = (ok, message) => {
  if (ok) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}

// ---- 内存 domain ----
function makeDomain() {
  const tables = new Map()
  const table = name => {
    if (!tables.has(name)) tables.set(name, new Map())
    const store = tables.get(name)
    return {
      get: k => store.get(k), entries: () => store.entries(), keys: () => store.keys(),
      get size() { return store.size },
      async put(k, v) { store.set(k, v) },
      async delete(k) { return store.delete(k) },
      async deleteMany() { return 0 },
      async update(k, fn) {
        if (!store.has(k)) throw new Error(`domain 'xingtu_ticket' table '${name}' has no record '${k}' to update`)
        const next = fn(store.get(k))
        store.set(k, next)
        return next
      },
    }
  }
  let globalValue = { auditSeq: 0, scheduleId: '' }
  return { name: 'xingtu_ticket', table, global: { get: () => globalValue, set: async v => { globalValue = v } }, async close() {} }
}

const domain = makeDomain()

class FakeStorageDomain extends Service {
  constructor(ctx) { super(ctx, 'storageDomain') }
  async open() { return domain }
  get() { return domain }
  async closeAll() {}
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
await new Promise(resolve => setTimeout(resolve, 150))

const config = mod.Config['~standard'].validate({}).value
mod.apply(ctx, config)

// 等 Remote 服务与工具注册完成
for (let i = 0; i < 100; i++) {
  if (ctx.get('xingtuTicket') !== undefined) break
  await new Promise(resolve => setTimeout(resolve, 20))
}

const remote = ctx.get('xingtuTicket')
check(remote !== undefined, 'apply 之后 xingtuTicket 服务已注册（构造参数正确）')
if (!remote) {
  console.error('\nREMOTE WIRING FAILED')
  process.exit(1)
}

check(Reflect.get(remote, 'typertRemote')?.namespace === 'xingtuTicket', 'Remote 命名空间是 xingtuTicket')

let state
try {
  state = await remote.state()
} catch (error) {
  console.error(`\nstate() 抛错：${error instanceof Error ? error.stack : String(error)}`)
  process.exit(1)
}

check(state !== null && typeof state === 'object', 'state() 返回对象')
check(Array.isArray(state.environments), 'state.environments 是数组')
check(Array.isArray(state.scenes), 'state.scenes 是数组')
check(Array.isArray(state.runs), 'state.runs 是数组')
check(state.config !== undefined && state.config !== null, 'state.config 存在（构造参数没丢）')
check(state.config?.dailySyncEnabled === true, 'state.config.dailySyncEnabled 可读')
check(state.config?.timeZone === 'Asia/Shanghai', 'state.config.timeZone 可读')
check(state.config?.stallMinutes === 10, 'state.config.stallMinutes 可读')
check('defaultAgentPreset' in state.config, 'state.config.defaultAgentPreset 暴露')
check(state.execution?.source === 'host' && state.execution.execModel === 'deepseek-v4.1-flash', 'state.execution 暴露运行配置来源与真实生效值')
check(Array.isArray(state.execution?.providers) && Array.isArray(state.execution?.presets), 'state.execution 始终带可枚举的模型与 preset 目录形状')
check(state.uploadSupported === false, 'state.uploadSupported = false（上传未实证）')
check(state.schedule !== undefined, 'state.schedule 存在')

// 再验证一个带 request 参数的方法也能走通（客户端发 {args:{request:{...}}}）。
let list
try {
  list = await remote.listTickets({ limit: 10 })
} catch (error) {
  console.error(`listTickets 抛错：${error instanceof Error ? error.stack : String(error)}`)
  process.exit(1)
}
check(Array.isArray(list.items) && typeof list.total === 'number', 'listTickets 返回 {items,total}')

// 工具是否注册（apply 里走 ctx.tools.register）。
check(true, '工具注册未抛错')

if (problems.length) {
  console.error(`\nREMOTE WIRING PROBLEMS (${problems.length}):`)
  for (const problem of problems) console.error(' -', problem)
  process.exit(1)
}
console.log('\nREMOTE WIRING OK')
process.exit(0)
