/**
 * 归档 UI 离线回归：在受控 DOM/RPC 替身中运行真实 workbench-runtime，
 * 取真实 closedPanelHtml 输出，验证归档只读可查方案版本/决定/结果与验证，
 * 且本地验收与星图未关闭状态分开显示。不访问真实星图与桌面。
 */
import path from 'node:path'
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] ?? '.')
const tempDir = path.join(root, '.tmp-smoke-archive-ui')
const problems = []
const check = (condition, message) => {
  if (condition) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}
const makeNode = () => {
  const node = {
    tagName: 'DIV', id: '', className: '', textContent: '', innerHTML: '', value: '', hidden: false, style: {}, dataset: {}, children: [],
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false } },
    setAttribute() {}, getAttribute() { return '' }, removeAttribute() {}, remove() {}, addEventListener() {}, removeEventListener() {},
    focus() {}, blur() {}, scrollTo() {}, scrollIntoView() {}, reset() {}, appendChild(child) { this.children.push(child); return child }, prepend(child) { this.children.unshift(child); return child },
    querySelector() { return makeNode() }, querySelectorAll() { return [] },
  }
  return node
}
globalThis.document = { activeElement: null, createElement: makeNode, querySelector() { return null }, querySelectorAll() { return [] }, getElementById() { return makeNode() }, addEventListener() {}, removeEventListener() {} }
globalThis.window = { isSecureContext: false, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {}, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }

const raw = (await readFile(path.join(root, 'src/client/workbench-runtime.js'), 'utf8')).replace(/\r\n/g, '\n')
const marker = '  return init();\n}\n'
if (!raw.endsWith(marker)) throw new Error('workbench-runtime 末尾结构变化，需更新回归探针')
const exposed = raw.replace("from './workbench-markup.js'", "from '../src/client/workbench-markup.js'").replace(marker, "  const controller = init();\n  controller.__testClosedPanelHtml = task => closedPanelHtml(task);\n  controller.__testWriteArchiveCache = (taskId, value) => { state.archiveCache[taskId] = value; delete state.archiveLoading[taskId]; };\n  return controller;\n}\n")
await mkdir(tempDir, { recursive: true })
const tempFile = path.join(tempDir, 'runtime.mjs')
await writeFile(tempFile, exposed, 'utf8')

const now = '2026-12-16T01:22:59.594Z'
const task = {
  taskId: 'task_599ef2a3', ticketId: 'env_bf:2116080802594623489', identifier: 'XT-EXAMPLE-ID', title: 'EXAMPLE-PLACEHOLDER校验改造', projectName: '缴费平台', workspacePath: 'C:/work/payment',
  track: 'COMPLEX_PLAN', status: 'DONE', sceneId: 'scene_1', sessionId: 'session-3ea249cf', dispatchId: 'dsp_160d5a18-5',
  planMarkdown: '旧投影不应覆盖资产表', resultSummary: '旧投影结果不应覆盖资产表', planId: 'plan_v2', planVersion: 2, approvalFeedback: '需保留兼容分支',
  archivedAt: now, archivedReason: '本地验收通过（归档只读保留）', createdAt: now, updatedAt: now,
}
const ticket = { ticketId: task.ticketId, identifier: task.identifier, title: task.title, projectName: task.projectName, executionStatus: '异常', processStatusName: '处理中', remoteClosed: false, completeRate: 0, type: 'demand', attachments: [] }
const archivePayload = {
  archived: true, state: 'archived_read_only', archivedAt: now, archivedReason: task.archivedReason, task, ticket,
  plans: [
    { planId: 'plan_v1', version: 1, status: 'revised', summary: '第一版概述', steps: '第一版步骤：补充重放保护', risks: '风险：历史消息兼容', affectedFiles: ['src/sign.ts'], evidence: [{ target: 'src/sign.ts', location: 'verifySign:18', finding: '当前只校验非空' }], verificationSteps: ['npm test'], approvalFeedback: '', contentHash: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555ffff6666aaaa7777bbbb8888', createdAt: now, updatedAt: now },
    { planId: 'plan_v2', version: 2, status: 'approved', summary: '第二版概述', steps: '第二版步骤：增加埋点开关', risks: '风险：灰度开关回退', affectedFiles: ['src/sign.ts', 'test/sign.spec.ts'], evidence: [{ target: '签核样本.json', location: '样本 3', finding: '存在相同回调重放' }], verificationSteps: ['typecheck 通过', '回放样本被拒绝', '回归 12/12'], approvalFeedback: '需保留兼容分支', approvedBy: 'user', approvedAt: now, contentHash: 'bbbb1111aaaa2222cccc3333dddd4444eeee5555ffff6666aaaa7777bbbb8888', createdAt: now, updatedAt: now },
  ],
  decisions: [
    { decisionId: 'dec_1', action: 'revised', actor: 'user', planId: 'plan_v1', planVersion: 1, feedback: '补重放保护', createdAt: now },
    { decisionId: 'dec_2', action: 'approved', actor: 'user', planId: 'plan_v2', planVersion: 2, feedback: '需保留兼容分支', createdAt: now },
    { decisionId: 'dec_3', action: 'accepted', actor: 'user', planId: 'plan_v2', planVersion: 2, feedback: '', createdAt: now },
  ],
  results: [{ resultId: 'res_1', outcome: 'COMPLETED', planId: 'plan_v2', planVersion: 2, resultMarkdown: '已完成验签改造并保留兼容分支。', changedFiles: ['src/sign.ts', 'test/sign.spec.ts'], verification: ['回归测试 12/12 通过'], createdAt: now }],
}
const mod = await import(pathToFileURL(tempFile).href)
const controller = mod.mountWorkbench(makeNode(), { rpc: async () => ({ ok: true, value: {} }), openSession() {}, onOpenFullConfig() {} })
try {
  const taskView = { taskId: task.taskId, id: task.taskId, identifier: task.identifier, rawStatus: task.status, rawTask: { ...task }, rawTicket: ticket }
  controller.__testWriteArchiveCache(task.taskId, archivePayload)
  const html = controller.__testClosedPanelHtml(taskView)
  console.log('\n[1] 归档面板内容完整且只读')
  check(html.includes('本地已验收（只读归档）'), '明确显示本地已验收（只读归档）')
  check(html.includes('星图侧尚未确认关闭') && html.includes('异常') && html.includes('remoteClosed=false'), '与星图未关闭/异常状态分开呈现，不伪称星图已归档')
  check(html.includes('方案 v1') && html.includes('方案 v2') && html.includes('第一版步骤') && html.includes('第二版步骤'), '展示历史与当前方案版本原文')
  check(html.includes('plan_v1') && html.includes('plan_v2') && html.includes('aaaa1111bbbb') && html.includes('bbbb1111aaaa'), '展示 planId 与内容指纹')
  check(html.includes('调研证据（1）') && html.includes('当前只校验非空') && html.includes('验证步骤：') && html.includes('回归 12/12'), '展示结构化证据与验证步骤')
  check(html.includes('人工决定记录') && html.includes('打回重新调研') && html.includes('批准方案') && html.includes('本地验收通过') && html.includes('需保留兼容分支') && html.includes('补重放保护'), '展示决定历史、审批反馈和验收记录')
  check(html.includes('已完成验签改造并保留兼容分支。') && html.includes('改动文件：') && html.includes('回归测试 12/12 通过') && html.includes('对应方案 v2'), '展示结果正文、改动文件、验证及对应版本')
  check(!/<button[^>]+data-(action|op|dispatch|cancel|open-session|correct-task|copy-id)=/.test(html) && !html.includes('data-action='), '归档面板没有任何批准/打回/验收/派单/编辑/回写/复制按钮')
  check(!html.includes('旧投影不应覆盖资产表') && !html.includes('旧投影结果不应覆盖资产表'), '有资产表时以结构化资产为准，不被旧 task 投影覆盖')
  check(html.includes('只读') && html.includes('无操作'), '只读状态标签明确')

  console.log('\n[2] 旧任务快照降级与错误兜底')
  controller.__testWriteArchiveCache(task.taskId, {})
  const legacyView = { taskId: task.taskId, id: task.taskId, rawStatus: 'DONE', rawTask: { ...task, archivedReason: '旧数据归档', archivedAt: '', resultSummary: '旧版结果原文保留', planMarkdown: '旧版方案原文保留' }, rawTicket: ticket }
  const legacyHtml = controller.__testClosedPanelHtml(legacyView)
  check(legacyHtml.includes('旧版方案原文保留') && legacyHtml.includes('旧版结果原文保留') && legacyHtml.includes('旧版方案快照'), 'RPC 无结构化数据时回退展示旧版方案/结果快照，不白屏')
  check(legacyHtml.includes('旧版任务未持久化独立决定记录') && !legacyHtml.includes('本地验收通过'), '旧任务无决定记录时不伪造批准/验收')
  check(!/本地已验收/.test(legacyHtml), '无本地验收证据的旧归档不标成本地验收')
  const emptyView = { taskId: 'task_empty', id: 'task_empty', rawStatus: 'DONE', rawTask: { taskId: 'task_empty', status: 'DONE', planMarkdown: '', resultSummary: '', archivedAt: now }, rawTicket: { executionStatus: '已完成', remoteClosed: true } }
  controller.__testWriteArchiveCache('task_empty', { archived: true, state: 'archived_read_only', task: emptyView.rawTask, ticket: emptyView.rawTicket, plans: [], decisions: [], results: [] })
  const emptyHtml = controller.__testClosedPanelHtml(emptyView)
  check(emptyHtml.includes('星图事项已完成/关闭（只读归档）') && emptyHtml.includes('旧版任务未持久化独立决定记录') && emptyHtml.includes('没有保存方案内容') && emptyHtml.includes('没有保存结果内容'), '空归档与星图已关闭旧记录明确只读，不误标本地验收、不伪造决定')
  check(emptyHtml.includes('已确认星图侧已关闭/完成'), '星图已关闭时明确标注确认状态')
} finally {
  try { controller.destroy?.() } catch {}
  await rm(tempDir, { recursive: true, force: true })
}
console.log(`\n${problems.length} problem(s)`)
if (problems.length) { for (const p of problems) console.error(' - ' + p); process.exit(1) }
console.log('ARCHIVE UI SMOKE OK')
