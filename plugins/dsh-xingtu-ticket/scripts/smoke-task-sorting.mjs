/**
 * 星图任务默认排序 / 负责人筛选离线回归：
 * 1) 待执行、执行中排在最前；complete/tested 等结果终态排最后等待复核关闭；
 * 2) 同组内负责人是我优先、负责人非我靠后，并提供「负责人非我」独立筛选；
 * 3) taskGroupOf 与 projectData 的 ownerIsMe / result 分组口径一致。
 */
import path from 'node:path'
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] ?? '.')
const tempDir = path.join(root, '.tmp-smoke-task-sorting')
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
    '  controller.__testGroupOrder = () => GROUP_ORDER.slice();',
    '  controller.__testTaskGroupOf = task => taskGroupOf(task);',
    '  controller.__testDefaultTaskOrder = (a, b) => defaultTaskOrder(a, b);',
    '  controller.__testOwnerScopeMatch = (task, scope) => matchesOwnerScope(task, scope);',
    '  controller.__testOwnerFilterOptions = () => FILTERS.ownership.options.slice();',
    '  controller.__testProjectData = (taskRows, ticketRows, sceneRows) => { projectData(taskRows, ticketRows, sceneRows); return TASKS.map(t => ({ id: t.id, group: t.group, ownerIsMe: t.ownerIsMe })); };',
    '  return controller;',
    '}',
    '',
  ].join('\n'))
await mkdir(tempDir, { recursive: true })
const tempFile = path.join(tempDir, 'runtime.mjs')
await writeFile(tempFile, exposed, 'utf8')

const mod = await import(pathToFileURL(tempFile).href)
const controller = mod.mountWorkbench(makeNode(), { rpc: async () => ({ ok: true, value: {} }), openSession() {}, onOpenFullConfig() {} })
try {
  const base = {
    id: 'task_x', taskId: 'task_x', displayId: 'XT-EXAMPLE-ID', ticketId: 'env:1',
    archived: false, rawStatus: 'QUEUED', rawTicket: { processStatus: 'progress', executionStatus: '待派单' },
    ownerIsMe: true, priority: 'P2', updatedDate: new Date('2026-12-16T01:00:00Z'), group: 'queued',
  }

  console.log('\n[1] 执行中/待执行优先，结果终态排最后')
  const order = controller.__testGroupOrder()
  check(order.slice(0, 2).join(',') === 'running,queued', '分组顺序前两位为执行中、待执行')
  check(order.indexOf('running') < order.indexOf('queued') && order.indexOf('queued') < order.indexOf('plan')
    && order.indexOf('plan') < order.indexOf('result') && order.indexOf('result') < order.indexOf('closed'), '待执行/执行中优先于待批方案、结果终态与归档')
  check(controller.__testTaskGroupOf({ ...base, rawTicket: { processStatus: 'complete', executionStatus: '待派单' } }) === 'result', '星图 complete 结果终态归入结果待复核组')
  check(controller.__testTaskGroupOf({ ...base, rawTicket: { processStatus: 'tested', executionStatus: '待派单' } }) === 'result', '星图 tested（已通过）结果终态归入结果待复核组')
  check(controller.__testTaskGroupOf({ ...base, rawTicket: { processStatus: 'submitTest', executionStatus: '待派单' } }) === 'queued', 'submitTest 提测中不误判为结果终态')
  check(controller.__testTaskGroupOf({ ...base, rawStatus: 'MANUAL_ONLY', rawTicket: { processStatus: 'progress' } }) === 'manual', '普通人工跟进任务保留在人工跟进组')
  check(controller.__testTaskGroupOf({ ...base, rawStatus: 'MANUAL_ONLY', rawTicket: { processStatus: 'tested' } }) === 'result', '人工跟进中的已通过任务也移到最后待复核')
  check(controller.__testTaskGroupOf({ ...base, archived: true, rawStatus: 'DONE', rawTicket: { processStatus: 'complete' } }) === 'closed', '已归档任务仍在最后归档组')

  console.log('\n[2] 负责人非我：独立筛选、默认靠后')
  const options = controller.__testOwnerFilterOptions()
  check(options.some(o => o.value === 'others' && o.label === '负责人非我'), '筛选提供独立的「负责人非我」选项')
  check(options.some(o => o.value === 'mine' && o.label === '负责人是我'), '筛选提供「负责人是我」选项')
  const mine = { ...base, rawTicket: { ...base.rawTicket, myRole: 'head' }, ownerIsMe: true }
  const other = { ...base, rawTicket: { ...base.rawTicket, myRole: 'member' }, ownerIsMe: false }
  check(controller.__testOwnerScopeMatch(mine, 'mine') && !controller.__testOwnerScopeMatch(mine, 'others'), '负责人是我匹配正确')
  check(controller.__testOwnerScopeMatch(other, 'others') && !controller.__testOwnerScopeMatch(other, 'mine'), '负责人非我匹配正确')
  check(controller.__testOwnerScopeMatch(other, '') && controller.__testOwnerScopeMatch(mine, ''), '不筛选时负责人范围包含全部任务')
  const runningMine = { ...base, id: 'task_a', rawStatus: 'IMPLEMENTING', group: 'running' }
  const runningOther = { ...base, id: 'task_b', rawStatus: 'IMPLEMENTING', group: 'running', ownerIsMe: false }
  const queuedMine = { ...base, id: 'task_c', group: 'queued' }
  const queuedOther = { ...base, id: 'task_d', group: 'queued', ownerIsMe: false }
  const resultTask = { ...base, id: 'task_e', rawTicket: { processStatus: 'tested' }, group: 'result' }
  check(controller.__testDefaultTaskOrder(runningMine, runningOther) < 0, '同组内负责人是我优先于负责人非我')
  check(controller.__testDefaultTaskOrder(queuedMine, queuedOther) < 0, '待执行组内我的任务排在负责人非我之前')
  check(controller.__testDefaultTaskOrder(queuedMine, resultTask) < 0, '待执行任务排在已通过结果终态之前')
  check(controller.__testDefaultTaskOrder(runningOther, resultTask) < 0, '负责人非我的执行中任务仍优先于结果终态')

  console.log('\n[3] projectData 角色与结果分组口径')
  const taskRows = [
    { taskId: 'task_mine', ticketId: 'env:mine', identifier: 'XT-EXAMPLE-ID', status: 'QUEUED', sceneId: 'scene_1', createdAt: '2026-12-16T00:00:00Z', updatedAt: '2026-12-16T00:00:00Z' },
    { taskId: 'task_other', ticketId: 'env:other', identifier: 'XT-EXAMPLE-ID', status: 'QUEUED', sceneId: 'scene_1', createdAt: '2026-12-16T00:00:00Z', updatedAt: '2026-12-16T00:00:00Z' },
    { taskId: 'task_passed', ticketId: 'env:passed', identifier: 'XT-EXAMPLE-ID', status: 'MANUAL_ONLY', sceneId: 'scene_1', createdAt: '2026-12-16T00:00:00Z', updatedAt: '2026-12-16T00:00:00Z' },
  ]
  const ticketRows = [
    { ticketId: 'env:mine', identifier: 'XT-EXAMPLE-ID', title: '我的任务', myRole: 'head', processStatus: 'progress', executionStatus: '待派单', remoteClosed: false, remoteUpdateTime: '2026-12-16T01:00:00Z' },
    { ticketId: 'env:other', identifier: 'XT-EXAMPLE-ID', title: '别人的任务', myRole: 'member', processStatus: 'progress', executionStatus: '待派单', remoteClosed: false, remoteUpdateTime: '2026-12-16T02:00:00Z' },
    { ticketId: 'env:passed', identifier: 'XT-EXAMPLE-ID', title: '已通过任务', myRole: 'member', processStatus: 'tested', executionStatus: '待派单', remoteClosed: false, remoteUpdateTime: '2026-12-16T03:00:00Z' },
  ]
  const projected = controller.__testProjectData(taskRows, ticketRows, [])
  const byId = Object.fromEntries(projected.map(item => [item.id, item]))
  check(byId.task_mine.ownerIsMe === true && byId.task_other.ownerIsMe === false, 'projectData 按 ticket.myRole 生成 ownerIsMe')
  check(byId.task_mine.group === 'queued' && byId.task_other.group === 'queued', '普通待执行任务保持在待执行组')
  check(byId.task_passed.group === 'result', 'processStatus=tested 的任务映射为结果待复核分组')

  const src = raw
  check(src.includes("ownership: {") && src.includes("label: '负责人非我'") && src.includes('matchesOwnerScope(task, state.filters.ownership)'), '客户端筛选栏已接入负责人范围筛选')
  check(src.includes("add('result', '已出结果 · 待复核关闭'") && src.includes("add('running', '后台执行中'") && src.includes("add('queued', '待执行（排队中）'"), '任务清单按新分组顺序渲染')
} finally {
  try { controller.destroy?.() } catch {}
  await rm(tempDir, { recursive: true, force: true })
}
console.log(`\n${problems.length} problem(s)`)
if (problems.length) { for (const p of problems) console.error(' - ' + p); process.exit(1) }
console.log('TASK SORTING SMOKE OK')
