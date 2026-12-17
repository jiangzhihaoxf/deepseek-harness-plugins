/**
 * Client 半的离线校验：模拟浏览器模块表、最小 React 挂载与 DOM 替身，执行 client.js，
 * 验证工厂注册、apply() 的 slot 注册、v4 命令式工作台挂载、RPC 参数信封与销毁清理。
 *
 * 这里不做真正的 reconciliation：用最小“函数组件递归调用器”触发 hooks + useEffect，
 * 让真实 WorkbenchView effect 执行 mountWorkbench(node, ...)，从而发现挂载/首轮 RPC 接线问题。
 * 归档面板的具体内容由 smoke-archive-ui.mjs 直接渲染真实 closedPanelHtml 校验。
 */
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { readFile } from 'node:fs/promises'

const root = path.resolve(process.argv[2] ?? '.')
const source = await readFile(path.join(root, 'client.js'), 'utf8')
const problems = []
const check = (condition, message) => {
  if (condition) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}
const registrations = []
const pluginEffects = []
let factoryRegistration

const makeNode = (tag = 'div') => ({
  tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', innerHTML: '', value: '', hidden: false,
  style: {}, dataset: {}, children: [], isConnected: true,
  classList: { toggle() {}, add() {}, remove() {}, contains() { return false } },
  setAttribute() {}, getAttribute() { return 'xingtu-ticket' }, removeAttribute() {}, remove() {},
  addEventListener() {}, removeEventListener() {}, focus() {}, blur() {}, scrollTo() {}, scrollIntoView() {}, reset() {},
  querySelector() { return makeNode('div') }, querySelectorAll() { return [] },
  appendChild(child) { this.children.push(child); return child }, prepend(child) { this.children.unshift(child); return child },
})

globalThis.__XT_INFO_OPEN__ = true
globalThis.document = {
  activeElement: null,
  head: { appendChild() {} },
  createElement(tag) { return makeNode(tag) },
  querySelector() { return null }, querySelectorAll() { return [] }, getElementById() { return makeNode('div') },
  addEventListener() {}, removeEventListener() {},
}
globalThis.window = {
  __ModuleLoader__: {
    load(registration) {
      factoryRegistration = registration
      return registration.factory
    },
  },
  isSecureContext: false,
  setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
  addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
}

try {
  await import(pathToFileURL(path.join(root, 'client.js')).href)
} catch (error) {
  // 上一行只是浏览器模块格式的文件路径；模块内只调用 window.__ModuleLoader__.load 注册工厂。
  console.log('client module load:', error instanceof Error ? error.message : String(error))
}
if (!factoryRegistration) {
  // 仍经 Function 对原始 source 执行一次，校验注册结构。
  new Function('window', 'document', source)(globalThis.window, globalThis.document)
}
check(factoryRegistration?.id === 'dsh-xingtu-ticket', 'client.js 注册工厂 id 为包名 dsh-xingtu-ticket')

// ---------- React 替身（保留 ref 给命令式挂载） ----------
let hookSlot = 0
const hookStores = new Map()
let stateStore = new Map()
const pendingEffects = []
function componentElement(fn, props) { return { __fn: fn, props: props ?? {} } }
const ReactStandIn = {
  createElement(type, props, ...children) {
    const merged = { ...(props ?? {}) }
    if (children.length > 0) merged.children = children.length === 1 ? children[0] : children
    if (typeof type === 'function') return componentElement(type, merged)
    // 真实 React 会把 ref.current 指向宿主节点；这里直接给 DOM 替身，让 WorkbenchView.effect 可挂载。
    if (merged.ref && typeof merged.ref === 'object') merged.ref.current = makeNode(type)
    return { type, props: merged }
  },
  Fragment: function Fragment() {},
  useState(initial) {
    const key = hookSlot++
    const store = stateStore
    if (!store.has(key)) store.set(key, typeof initial === 'function' ? initial() : initial)
    return [store.get(key), next => { store.set(key, typeof next === 'function' ? next(store.get(key)) : next) }]
  },
  useEffect(cb) { pendingEffects.push(cb) },
  useMemo(fn) { return fn() },
  useCallback(fn) { return fn },
  useRef(value) { return value && typeof value === 'object' && 'current' in value ? value : { current: value } },
}
function renderTree(element, depth = 0, rendered = []) {
  if (element === null || element === undefined || typeof element === 'boolean') return element
  if (typeof element === 'string' || typeof element === 'number') return element
  if (Array.isArray(element)) {
    for (const child of element) renderTree(child, depth, rendered)
    return element
  }
  if (element.__fn) {
    if (depth > 15) throw new Error('组件递归过深，可能是渲染循环')
    hookSlot = 0
    const name = element.__fn.name || 'anonymous'
    rendered.push(name)
    if (!hookStores.has(name)) hookStores.set(name, new Map())
    stateStore = hookStores.get(name)
    return renderTree(element.__fn(element.props), depth + 1, rendered)
  }
  if (element.props?.children !== undefined) renderTree(element.props.children, depth + 1, rendered)
  return element
}

// ---------- 宿主 RPC 替身 ----------
const rpcCalls = []
const responses = {
  // v4 决策台首轮挂载：任务清单空、工单列表分页、状态对象形状完整。
  listTasks: [],
  state: {
    environments: [], scenes: [], rules: [], runs: [], syncing: false,
    schedule: { scheduleId: '', enabled: false }, uploadSupported: false,
    config: { dailySyncEnabled: true, autoTrackEnabled: true, maxConcurrent: 3 },
  },
  listTickets: { items: [], total: 0, counts: {}, owners: [], projects: [] },
}
const fakeConnection = {
  rpc: {
    async call(channel, endpoint, payload) {
      rpcCalls.push({ channel, endpoint, payload })
      const method = String(endpoint).split('/').pop()
      if (method in responses) return { ok: true, value: responses[method] }
      return { ok: true, value: {} }
    },
  },
}

const require = name => {
  if (name === 'react') return ReactStandIn
  throw new Error(`unexpected require: ${name}`)
}
const fakeSlots = {
  inject(_name, callback) { const dispose = callback(); return () => { if (typeof dispose === 'function') dispose() } },
  register(options, component) { registrations.push({ options, component }); return () => {} },
}
const openSessionCalls = []
const fakeUiWorkspace = { openSession(sessionId) { openSessionCalls.push(sessionId) } }
const ctx = {
  get: name => (name === 'connection' ? fakeConnection : name === 'uiWorkspace' ? fakeUiWorkspace : undefined),
  effect(callback, label) { const dispose = callback(); pluginEffects.push({ label, dispose }); return () => {} },
  slots: fakeSlots,
}
const plugin = factoryRegistration.factory(require)
check(plugin.inject.includes('slots') && plugin.inject.includes('connection'), '插件声明 slots/connection 注入')
plugin.apply(ctx)
check(registrations.length === 2, '注册 sidebar.panellist 与 main 两个 slot')
const sidebar = registrations.find(r => r.options.name === 'sidebar.panellist')
const main = registrations.find(r => r.options.name === 'main')
check(Boolean(sidebar) && Boolean(main), '图标入口与决策台主视图均注册')

const effectDisposers = []
for (const registration of registrations) {
  pendingEffects.length = 0
  hookSlot = 0
  stateStore = new Map()
  const rendered = []
  try {
    const element = registration.component(registration === sidebar ? { size: 20, active: false } : {})
    renderTree(element, 0, rendered)
    if (registration === main) {
      check(rendered.includes('Root') && rendered.includes('WorkbenchView'), '主视图经 Root → WorkbenchView 适配器渲染')
      for (const effect of pendingEffects.splice(0)) {
        const dispose = effect()
        if (typeof dispose === 'function') effectDisposers.push(dispose)
      }
    }
  } catch (error) {
    problems.push(`${registration.options.name} 渲染/挂载抛错：${error instanceof Error ? error.stack : String(error)}`)
  }
}

await new Promise(resolve => setTimeout(resolve, 80))
const methodList = rpcCalls.map(call => String(call.endpoint).split('/').pop())
console.log('mounted rpc calls:', methodList.join(', ') || '(none)')
for (const required of ['listTasks', 'state', 'listTickets']) check(methodList.includes(required), `v4 工作台挂载首轮调用 ${required}`)
check(rpcCalls.every(c => c.channel === '/api' && String(c.endpoint).startsWith('xingtuTicket/')), '所有 RPC 使用 /api xingtuTicket 命名空间')
const noArgMethods = new Set(['state', 'listDispatches', 'exportJson', 'focusPlan', 'listTasks', 'resetData', 'resetExecutionConfig', 'listSyncProjects'])
let envelopeProblems = 0
for (const call of rpcCalls) {
  const method = String(call.endpoint).split('/').pop()
  const args = call.payload?.args
  if (!args || typeof args !== 'object' || Array.isArray(args)) { envelopeProblems += 1; continue }
  const keys = Object.keys(args)
  if (noArgMethods.has(method)) {
    if (keys.length !== 0) { envelopeProblems += 1; console.error('  envelope mismatch', call.endpoint, call.payload) }
  } else if (keys.length !== 1 || keys[0] !== 'request') { envelopeProblems += 1; console.error('  envelope mismatch', call.endpoint, call.payload) }
}
check(envelopeProblems === 0, '无参方法发 {args:{}}，带参方法只发 {args:{request:{...}}}')

// 不存在的会话不能崩溃：当前没有任务，openSelectedSession 不适用；只校验实际 openSession 适配器存在。
check(/openSession/.test(source) && /uiWorkspace/.test(source), 'client.js 使用 uiWorkspace.openSession 打开执行会话')
check(!/#\/session\//.test(source), 'client.js 没有不存在的 #/session/ 死链')
// esbuild 会把中文转义成 \uXXXX，中文源码断言读 src/client；bundle 只断言 ASCII 的 RPC 名。
check(source.includes('getTaskArchive'), 'client.js 注册归档查询 RPC 调用')

// 清理：卸载所有 effect（包括 WorkbenchView destroy + 插件 interval）必须无异常。
let disposeErrors = 0
for (const dispose of [...effectDisposers, ...pluginEffects.map(item => item.dispose)]) {
  try { if (typeof dispose === 'function') dispose() } catch (error) { disposeErrors += 1; console.error('  dispose error:', error) }
}
check(disposeErrors === 0, '卸载 effect 与命令式工作台 destroy 全部无异常')

// 归档面板的 DOM 内容与只读约束由独立 smoke-archive-ui 覆盖；这里保留文案源码防回退。
const src = await readFile(path.join(root, 'src/client/workbench-runtime.js'), 'utf8')
check(!/采纳并回写星图/.test(src) && src.includes('归档页不提供批准、重派、编辑或回写操作') && src.includes('不会自动回写星图'), '验收/归档文案不再宣称已回写星图或提供归档后写操作')

console.log(`\n${problems.length} problem(s)`)
if (problems.length) { for (const problem of problems) console.error(' - ' + problem); process.exit(1) }
console.log('CLIENT SMOKE OK')
