/**
 * 手动绑定现有会话 UI 离线回归：验证待放行/排队/未绑定会话状态下渲染输入框与绑定按钮，
 * 已绑定任务不再显示手动绑定入口，输入值与错误提示正确转义，并校验 RPC 接线。
 */
import path from 'node:path'
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] ?? '.')
const tempDir = path.join(root, '.tmp-smoke-bind-ui')
const problems = []
const check = (condition, message) => {
  if (condition) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}
const makeNode = () => ({
  tagName: 'DIV', id: '', className: '', textContent: '', innerHTML: '', value: '', hidden: false, style: {}, dataset: {}, children: [],
  classList: { toggle() {}, add() {}, remove() {}, contains() { return false } },
  setAttribute() {}, getAttribute() { return '' }, removeAttribute() {}, remove() {}, addEventListener() {}, removeEventListener() {},
  focus() {}, blur() {}, scrollTo() {}, scrollIntoView() {}, reset() {}, appendChild(child) { this.children.push(child); return child }, prepend(child) { this.children.unshift(child); return child },
  querySelector() { return makeNode() }, querySelectorAll() { return [] },
})
globalThis.document = { activeElement: null, createElement: makeNode, querySelector() { return null }, querySelectorAll() { return [] }, getElementById() { return makeNode() }, addEventListener() {}, removeEventListener() {} }
globalThis.window = { isSecureContext: false, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {}, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }

const raw = (await readFile(path.join(root, 'src/client/workbench-runtime.js'), 'utf8')).replace(/\r\n/g, '\n')
const marker = '  return init();\n}\n'
if (!raw.endsWith(marker)) throw new Error('workbench-runtime 末尾结构变化，需更新回归探针')
const exposed = raw
  .replace("from './workbench-markup.js'", "from '../src/client/workbench-markup.js'")
  .replace(marker, [
    '  const controller = init();',
    '  controller.__testWaitingPanelHtml = (task, ws) => waitingPanelHtml(task, ws);',
    '  controller.__testQueuedPanelHtml = (task, ws) => queuedPanelHtml(task, ws);',
    '  controller.__testRunningPanelHtml = (task, ws) => runningPanelHtml(task, ws);',
    '  controller.__testFailedPanelHtml = (task, ws) => failedPanelHtml(task, ws);',
    '  controller.__testSetState = patch => { Object.assign(state, patch); };',
    '  return controller;',
    '}',
    '',
  ].join('\n'))
await mkdir(tempDir, { recursive: true })
const tempFile = path.join(tempDir, 'runtime.mjs')
await writeFile(tempFile, exposed, 'utf8')

const now = '2026-12-16T12:00:00.000Z'
const ws = { id: 'scene_1', name: '福州电子缴费-缴费平台', autoEnabled: false }
const baseTask = {
  id: 'task_1', taskId: 'task_1', ticketId: 'env:1', identifier: 'XT-EXAMPLE-ID', title: '测试任务',
  rawStatus: 'QUEUED', rawTask: { taskId: 'task_1', status: 'QUEUED' }, rawTicket: {}, archived: false,
  sessionId: '', sessionOrigin: '', attachments: [], completeRate: 0, triageReason: 'rule',
  track: 'COMPLEX_PLAN', group: 'queued', wsId: 'scene_1',
}
const mod = await import(pathToFileURL(tempFile).href)
const controller = mod.mountWorkbench(makeNode(), { rpc: async () => ({ ok: true, value: {} }), openSession() {}, onOpenFullConfig() {} })
try {
  console.log('\n[1] 未绑定任务提供「绑定现有会话」输入框与按钮')
  const waiting = controller.__testWaitingPanelHtml(baseTask, ws)
  check(waiting.includes('绑定现有会话') && waiting.includes('复用原会话'), '待放行面板展示绑定现有会话入口')
  check(waiting.includes('data-op-field="bind-session"') && waiting.includes('data-bind-session="task_1"'), '输入框与绑定按钮绑定到当前任务')
  check(waiting.includes('placeholder="粘贴现有会话 ID') && waiting.includes('aria-label="现有会话 ID"'), '输入框有明确占位与无障碍标签')
  check(waiting.includes('data-dispatch="task_1"'), '创建会话（手动派发）入口保留')
  check(waiting.includes('不会创建新会话，也不会向该会话发送指令'), '说明绑定不新建会话、不发指令')
  const queued = controller.__testQueuedPanelHtml(baseTask, { ...ws, autoEnabled: true })
  check(queued.includes('data-op-field="bind-session"') && queued.includes('data-bind-session="task_1"'), '排队中面板同样支持手动绑定')
  const runningNoSession = controller.__testRunningPanelHtml({ ...baseTask, rawStatus: 'SYNCED', group: 'running' }, ws)
  check(runningNoSession.includes('data-bind-session="task_1"'), '未创建会话的运行态任务也可填写会话 ID 绑定')
  const failedNoSession = controller.__testFailedPanelHtml({ ...baseTask, rawStatus: 'FAILED', group: 'failed' }, ws)
  check(failedNoSession.includes('data-op-field="bind-session"') && failedNoSession.includes('data-bind-session="task_1"'), '无会话的异常任务也可手动绑定现有会话')

  console.log('\n[2] 已绑定/来源会话任务不重复展示绑定入口')
  const attached = controller.__testRunningPanelHtml({ ...baseTask, rawStatus: 'IMPLEMENTING', group: 'running', sessionId: 'session-abc', sessionOrigin: 'attached' }, ws)
  check(attached.includes('来源会话已绑定') && attached.includes('打开来源会话'), '来源会话绑定任务展示打开来源会话')
  check(!attached.includes('data-bind-session') && !attached.includes('bind-session'), '已绑定任务不显示手动绑定输入框')
  const dispatched = controller.__testRunningPanelHtml({ ...baseTask, rawStatus: 'IMPLEMENTING', group: 'running', sessionId: 'session-new', sessionOrigin: 'dispatch' }, ws)
  check(dispatched.includes('打开执行会话') && !dispatched.includes('data-bind-session'), '派单任务保留打开执行会话且不显示绑定入口')
  const failedWithSession = controller.__testFailedPanelHtml({ ...baseTask, rawStatus: 'FAILED', group: 'failed', sessionId: 'session-new' }, ws)
  check(failedWithSession.includes('查看执行会话') && !failedWithSession.includes('data-bind-session'), '有会话的异常任务只展示查看执行会话')

  console.log('\n[3] 输入值、错误态与源码接线')
  controller.__testSetState({ bindSessionText: 'session-test-123', bindSessionError: '' })
  const filled = controller.__testWaitingPanelHtml(baseTask, ws)
  check(filled.includes('value="session-test-123"'), '已输入的会话 ID 在重渲染后保留')
  controller.__testSetState({ bindSessionText: 'bad"<x>', bindSessionError: '会话 ID 格式不正确' })
  const errored = controller.__testWaitingPanelHtml(baseTask, ws)
  check(errored.includes('role="alert"') && errored.includes('会话 ID 格式不正确'), '绑定错误以 alert 角色展示')
  check(errored.includes('value="bad&quot;&lt;x&gt;"'), '输入值经过 HTML 转义，避免注入')
  const src = raw
  check(src.includes("rpc('bindTaskSession', { taskId: task.taskId, sessionId })"), '绑定按钮调用真实 Remote bindTaskSession')
  check(src.includes('data-bind-session="${esc(task.id)}"') && src.includes('data-op-field="bind-session"'), '事件委托与输入框字段对应')
  check(/event\.key !== 'Enter'.*bind-session/s.test(src), '会话 ID 输入框支持回车提交绑定')
  check(src.includes('if (state.bindSessionError) state.bindSessionError = \'\''), '重新输入时清空旧错误')
} finally {
  try { controller.destroy?.() } catch {}
  await rm(tempDir, { recursive: true, force: true })
}
console.log(`\n${problems.length} problem(s)`)
if (problems.length) { for (const p of problems) console.error(' - ' + p); process.exit(1) }
console.log('BIND UI SMOKE OK')
