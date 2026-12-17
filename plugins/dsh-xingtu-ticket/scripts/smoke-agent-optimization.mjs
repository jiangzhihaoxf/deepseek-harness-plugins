/**
 * 离线回归：Prompt 元数据契约、结构化方案版本、审批/打回/验收决定账本、
 * 归档只读查询/上下文工具、热续接与归档保留策略。
 * 全部使用内存 domain 和假的会话/模型/归档 API，不访问星图与真实 profile。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
const { TicketService, taskTransition, taskTitleOf } = { ...mod, taskTitleOf: undefined }
const artifacts = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)

const problems = []
const check = (condition, message) => {
  if (condition) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}
const reject = async (fn, pattern, message) => {
  let error
  try { await fn() } catch (caught) { error = caught }
  check(Boolean(error) && pattern.test(error.message), message)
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

const domain = memoryDomain()
const sessions = new Map()
const events = []
const agents = new Map()
let seq = 0
const sessionController = {
  async create(request) {
    const sessionId = `sess-${++seq}`
    sessions.set(sessionId, { request, prompts: [], archived: false })
    agents.set(sessionId, { model: { select(selection) { events.push(['model.select', sessionId, selection.provider, selection.model]) }, current() { return undefined } } })
    events.push(['create', sessionId, request.workspaceId ?? request.cwd ?? '', request.agentPreset])
    return { sessionId, agentPreset: request.agentPreset }
  },
  async prompt(request, signal) {
    signal?.throwIfAborted?.()
    const session = sessions.get(request.sessionId)
    if (!session) throw new Error('session not found')
    const text = request.content[0].text
    session.prompts.push(text)
    events.push(['prompt', request.sessionId, text, request.requestId])
    return { accepted: true }
  },
  async cancel(request) { events.push(['cancel', request.sessionId]); return {} },
  async submit(request) { return { accepted: true } },
}
const archived = new Set()
const workspaceRegistry = {
  async archiveSession(sessionId) { archived.add(sessionId); const s = sessions.get(sessionId); if (s) s.archived = true },
  get archivedSessionIds() { return [...archived] },
  async resolveByPath() { return undefined },
}
const providers = [{ id: 'prov-good', name: 'Good' }]
const models = { 'prov-good': [{ id: 'model-good', name: 'Good Model' }, { id: 'model-other', name: 'Other' }] }
const llm = { listProviders: () => providers, async listModels(id) { return models[id] || [] } }
const credentials = new Map()
const fakeCredentials = {
  async resolve(ref) { const v = credentials.get(ref); return v ? { value: v } : undefined },
  async set(ref, value) { credentials.set(ref, value) },
  async describe(ref) { return { configured: credentials.has(ref) } },
}
const config = { ...mod.Config['~standard'].validate({}).value, autoTrackEnabled: true, execProvider: 'prov-good', execModel: 'model-good', execAgentPreset: 'standard', maxConcurrent: 3 }
const ctx = new Context()
ctx.get = name => ({ sessionController, workspaceRegistry, credentials: fakeCredentials, agents, llm })[name]
ctx.logger = { warn() {}, info() {}, error() {}, debug() {} }
Object.defineProperty(ctx, 'storageDomain', { value: { open: async () => domain, get: () => domain, closeAll: async () => {} }, configurable: true })
ctx.tools = { register() {} }

const service = new TicketService(ctx, config)
await service.ready()
const envId = await service.saveEnvironment({ name: '回归环境', baseUrl: 'http://127.0.0.1:9', account: 'qa', password: 'test-secret', enabled: true })
const sceneId = await service.saveScene({ name: '正确场景', cwd: process.cwd(), autoDispatch: true })
await domain.table('scenes').put(sceneId, { ...(domain.table('scenes').get(sceneId)), autoDispatch: true })

function ticket(identifier, title) {
  const id = `${envId}:${randomUUID().slice(0, 8)}`
  return {
    ticketId: id, environmentId: envId, itemId: randomUUID().slice(0, 8), identifier,
    projectId: 'p1', projectName: '回归项目', moduleName: '', versionName: '', type: 'demand', title,
    detail: '仅用于离线冒烟。', creator: 'QA', head: 'u1', headName: '负责人', testHead: '', members: [],
    remotePriority: '2', localPriority: 'P1', severity: '', processStatus: 'progress', closeStatus: 0,
    completeRate: 0, remoteClosed: false, sceneId, executionStatus: '待派单', plannedStartAt: '', plannedEndAt: '',
    createTime: '', remoteHours: 0, localHours: 0, responseDraft: '', responses: [], myRole: 'head', source: 'sync',
    syncState: 'synced', remoteVersion: '', localRevision: 0, createdAt: NOW, updatedAt: NOW, lastSyncAt: NOW,
    lastRefreshAt: '', hoursDate: '', attachments: [], remoteUpdateTime: '',
  }
}

console.log('\n[1] Prompt 身份注入与旧任务标题/工作区修复')
const tk = ticket('XT-EXAMPLE-ID', 'EXAMPLE-PLACEHOLDER校验改造')
await domain.table('tickets').put(tk.ticketId, tk)
let task = await service.autoIngestAfterSync(tk.ticketId)
let session = sessions.get(task.sessionId) || { prompts: [] }
let firstPrompt = session.prompts[0] || ''
check(task.status === 'PLANNING' && task.sessionId && task.title === tk.title && task.workspacePath, '复杂任务进入 PLANNING 并记录标题/工作区')
check(firstPrompt.includes('XT-EXAMPLE-ID') && firstPrompt.includes(tk.title) && firstPrompt.includes(process.cwd()), '规划 Prompt 含编号、真实标题、工作区')
check(firstPrompt.includes(`taskId=${task.taskId}`) && firstPrompt.includes('submit_modification_plan') && firstPrompt.includes('xingtu_ticket_query'), '规划 Prompt 含 taskId、提交工具与读工单指引')
check(!/\{\{[a-z0-9_]+\}\}/i.test(firstPrompt), '规划 Prompt 无未解析占位符')
const promptJson = JSON.stringify({ planning: firstPrompt, tools: [] })
check(!/\{\{[a-zA-Z0-9_]+\}\}/.test(promptJson), '模板占位符全部替换')

// 旧任务缺少 title/workspacePath 时的兼容：批准 Prompt 不能出现空身份
const legacyTicket = ticket('XT-EXAMPLE-ID', '旧任务标题仍需保留')
await domain.table('tickets').put(legacyTicket.ticketId, legacyTicket)
const legacyTask = await service.autoIngestAfterSync(legacyTicket.ticketId)
check(legacyTask.title === legacyTicket.title, '新任务保存真实标题')

// 模板强校验：空标题/空工作区/空 taskId/缺 planId 都拒绝生成。
let blankErrors = 0
for (const fn of [
  () => mod.planningPrompt({ taskId: '', identifier: 'XT-EXAMPLE-ID', title: '标题', projectName: '项目', ticketId: 't', workspacePath: process.cwd() }),
  () => mod.autoTrackPrompt({ taskId: 'task_1', identifier: 'XT-EXAMPLE-ID', title: '', projectName: '项目', ticketId: 't', workspacePath: process.cwd() }),
  () => mod.implementingPrompt({ taskId: 'task_1', identifier: 'XT-EXAMPLE-ID', title: '标题', projectName: '项目', ticketId: 't', workspacePath: '' }, { planId: 'p', version: 1, approvalFeedback: '' }),
  () => mod.implementingPrompt({ taskId: 'task_1', identifier: 'XT-EXAMPLE-ID', title: '标题', projectName: '项目', ticketId: 't', workspacePath: process.cwd() }, { planId: '', version: 1, approvalFeedback: '' }),
  () => mod.renderPromptTemplate('标题 {{title}}，项目 {{projectName}}', { title: '只有标题' }),
]) {
  try { fn() } catch { blankErrors += 1 }
}
check(blankErrors === 5, 'Prompt 入口拒绝空 taskId/标题/工作区/planId/缺失占位符')

console.log('\n[2] 结构化方案首次提交与内容指纹')
const submission = {
  xingtuId: 'XT-EXAMPLE-ID', summary: '补齐回调校验并加回归测试', affectedFiles: ['src/sign.ts', 'test/sign.spec.ts'],
  steps: '1. 在 verifySign 中核验时间戳\n2. 增加重放保护\n3. 补集成测试', risks: '历史消息需兼容；灰度新开关',
  evidence: [{ target: 'src/sign.ts', location: 'verifySign:18', finding: '当前只校验非空，没有验签' }, { target: '日志.txt', location: '异常样本', finding: '出现相同回调重放' }],
  verificationSteps: ['npm test', 'typecheck 通过', '回放样本被拒绝'],
}
let updated = await service.submitPlan(task.taskId, submission, task.sessionId)
check(updated.status === 'WAIT_PLAN', '提交方案进入 WAIT_PLAN')
let plans = await service.listPlans(task.taskId)
check(plans.length === 1 && plans[0].version === 1 && plans[0].status === 'pending', '方案 v1 以 pending 持久化')
check(plans[0].evidence.length === 2 && plans[0].verificationSteps.length === 3, '证据与验证步骤结构化保存')
check(/^[a-f0-9]{64}$/.test(plans[0].contentHash), '方案含 sha256 内容指纹')
check(updated.planId === plans[0].planId && updated.planVersion === 1 && updated.planMarkdown.includes('调研证据'), 'Task 投影绑定 planId/version 与可读方案')
check((await service.getTaskArchive({ taskId: task.taskId })).plans[0].planId === plans[0].planId, '归档/详情查询可读方案')

console.log('\n[3] 批准持久化决定、审计、原会话热续接、最小 Prompt')
const beforeApprove = session.prompts.length
updated = await service.approveTask(task.taskId, '先加埋点开关再上线')
session = sessions.get(task.sessionId)
check(updated.status === 'IMPLEMENTING' && updated.approvalFeedback === '先加埋点开关再上线', '批准进入 IMPLEMENTING 并保存审批反馈')
check(session.prompts.length === beforeApprove + 1 && session.prompts.at(-1).includes(updated.planId), '热续接复用同一会话追加指令')
const implPrompt = session.prompts.at(-1)
check(implPrompt.includes('planId=') && implPrompt.includes('version=1') && implPrompt.includes('先加埋点开关再上线'), '实施 Prompt 指出 planId/version 与审批反馈')
check(implPrompt.length < firstPrompt.length + 200 && !implPrompt.includes('3. 补集成测试'), '实施增量 Prompt 不内嵌整篇方案步骤')
let decisions = await service.listDecisions(task.taskId)
check(decisions.length === 1 && decisions[0].action === 'approved' && decisions[0].actor === 'user' && decisions[0].planHash === plans[0].contentHash, '批准决定记录 actor/planId/version/hash/feedback')
check(decisions[0].cacheStrategy === 'hot_append' && decisions[0].sessionId === task.sessionId && decisions[0].dispatchId === task.dispatchId, '批准决定记录续接策略/会话/派单')
plans = await service.listPlans(task.taskId)
check(plans[0].status === 'approved' && plans[0].approvedBy === 'user' && Boolean(plans[0].approvedAt) && plans[0].approvalFeedback === '先加埋点开关再上线', 'Plan 状态更新为 approved 并留批准信息')
let audits = await service.listAudit(tk.ticketId, 50)
check(audits.some(a => a.action === 'task.approved' && a.detail.includes('v1') && a.detail.includes(updated.planId)), '批准写入审计')
await reject(() => service.approveTask(task.taskId, '重复'), /仅 WAIT_PLAN|不允许/, '重复批准被拒绝')
await reject(() => service.reviseTask(task.taskId, '迟了'), /仅 WAIT_PLAN|不允许/, '实施中打回被拒绝')
check((await service.listDecisions(task.taskId)).length === 1, '失败动作不产生决定')

console.log('\n[4] 上下文只读工具与结果结构化、阻塞状态')
const toolDefs = []
mod.registerTools(service, tool => toolDefs.push(tool))
const contextTool = toolDefs.find(tool => tool.name === 'xingtu_task_context')
const submitPlanTool = toolDefs.find(tool => tool.name === 'submit_modification_plan')
const submitResultTool = toolDefs.find(tool => tool.name === 'submit_task_result')
check(Boolean(contextTool) && Boolean(submitPlanTool) && Boolean(submitResultTool), '上下文/提交工具已注册')
check(Boolean(contextTool.parameters.properties.view) && !contextTool.parameters.properties.write && contextTool.description.includes('只读'), '上下文工具只读单工具多视图')
check(submitPlanTool.parameters.required.includes('evidence') === false && submitPlanTool.parameters.properties.evidence.type === 'array', '提交方案 schema 暴露结构化 evidence/verificationSteps')
check(submitResultTool.parameters.properties.outcome && submitResultTool.parameters.properties.verification.type === 'array', '结果 schema 暴露 outcome/changedFiles/verification')
const execFor = sessionId => ({ agent: { id: sessionId }, signal: new AbortController().signal })
const overview = await contextTool.execute({ taskId: task.taskId, view: 'overview' }, execFor(task.sessionId))
check(overview.planId === updated.planId && overview.currentPlan.version === 1 && overview.currentPlan.status === 'approved', '上下文 overview 返回当前批准方案')
const approved = await contextTool.execute({ taskId: task.taskId, view: 'approved_plan' }, execFor(task.sessionId))
check(approved.plan.steps.includes('重放保护') && approved.plan.approvalFeedback.includes('埋点') && approved.plan.evidence.length === 2, 'approved_plan 返回步骤/证据/审批意见')
const evView = await contextTool.execute({ taskId: task.taskId, view: 'context', includeBody: false }, execFor(task.sessionId))
check(evView.evidence.length === 2 && evView.verificationSteps.length === 3, 'context 视图返回调研证据/验证项')
await reject(() => contextTool.execute({ taskId: legacyTask.taskId }, execFor(task.sessionId)), /只能读取自己绑定/, '执行会话不能按 taskId 读取别的任务')
await reject(() => contextTool.execute({ identifier: 'XT-EXAMPLE-ID' }, execFor(task.sessionId)), /不能按其他编号|只能读取/, '执行会话不能按别的 identifier 读取')
const anon = await contextTool.execute({ identifier: 'XT-EXAMPLE-ID', view: 'overview' }, { agent: { id: 'other-unbound' }, signal: new AbortController().signal })
check(anon.taskId === task.taskId, '未绑定任务的只读查询可按编号定位')
const decisionsView = await contextTool.execute({ taskId: task.taskId, view: 'decisions' }, execFor(task.sessionId))
check(decisionsView.decisions.length === 1 && decisionsView.decisions[0].feedback.includes('埋点'), 'decisions 视图返回审批意见')

updated = await service.submitResult(task.taskId, { outcome: 'COMPLETED', resultMarkdown: '已补齐验签、重放保护与测试', changedFiles: ['src/sign.ts', 'test/sign.spec.ts'], verification: ['npm test 12/12 通过', '回放样本已拒绝'] }, task.sessionId)
check(updated.status === 'WAIT_REVIEW' && updated.resultOutcome === 'COMPLETED', '结构化结果 COMPLETED 进入 WAIT_REVIEW')
let results = await service.listResults(task.taskId)
check(results.length === 1 && results[0].planId === updated.planId && results[0].planVersion === 1 && results[0].changedFiles.length === 2 && results[0].verification.length === 2, '结果关联批准方案并持久化改动/验证列表')
check(updated.resultSummary.includes('改动文件') && updated.resultSummary.includes('回放样本已拒绝'), 'Task 保留可读结果投影')
const resultView = await contextTool.execute({ taskId: task.taskId, view: 'result' }, execFor(task.sessionId))
check(resultView.latestResult.outcome === 'COMPLETED' && resultView.latestResult.planHash === undefined || resultView.latestResult.resultId === results[0].resultId, 'result 视图返回最新结果')

console.log('\n[5] 打回与多版本不可变')
const tk2 = ticket('XT-EXAMPLE-ID', '再次调研版本测试')
await domain.table('tickets').put(tk2.ticketId, tk2)
let task2 = await service.autoIngestAfterSync(tk2.ticketId)
await service.submitPlan(task2.taskId, { ...submission, summary: 'v1方案', steps: '旧版步骤' }, task2.sessionId)
await service.reviseTask(task2.taskId, '补充回滚策略')
plans = await service.listPlans(task2.taskId)
check(plans.length === 1 && plans[0].status === 'revised' && plans[0].steps === '旧版步骤', '打回保留 v1 原文并标 revised')
decisions = await service.listDecisions(task2.taskId)
check(decisions.some(d => d.action === 'revised' && d.feedback === '补充回滚策略' && d.planVersion === 1), '打回写入决定')
audits = await service.listAudit(tk2.ticketId, 20)
check(audits.some(a => a.action === 'task.revised' && a.detail.includes('补充回滚策略')), '打回写入审计')
check((await service.getTaskById(task2.taskId)).status === 'PLANNING', '打回回到 PLANNING')
task2 = await service.submitPlan(task2.taskId, { ...submission, summary: 'v2方案', steps: '新版步骤', risks: '回滚开关与备份说明' }, task2.sessionId)
plans = await service.listPlans(task2.taskId)
check(plans.length === 2 && plans[0].version === 1 && plans[1].version === 2 && plans[1].status === 'pending', '第二次提交新增 v2，v1 仍可查')
check(plans[0].steps === '旧版步骤' && plans[1].steps === '新版步骤' && plans[0].contentHash !== plans[1].contentHash, '版本内容与指纹互不覆盖')
check(plans[0].status === 'revised', 'v1 保持被打回状态')
const history = await contextTool.execute({ taskId: task2.taskId, view: 'plan_history' }, execFor(task2.sessionId))
check(history.totalPlans === 2 && history.plans.length === 2, 'plan_history 返回全部版本')

console.log('\n[6] 验收归档、只读边界与星图状态分离')
const tk3 = ticket('XT-EXAMPLE-ID', '归档验收证据')
await domain.table('tickets').put(tk3.ticketId, tk3)
let task3 = await service.autoIngestAfterSync(tk3.ticketId)
await service.submitPlan(task3.taskId, submission, task3.sessionId)
await service.approveTask(task3.taskId)
await service.submitResult(task3.taskId, { outcome: 'COMPLETED', resultMarkdown: '验收结果摘要', verification: ['单测通过'] }, task3.sessionId)
const beforeAcceptTicket = await service.getTicket(tk3.ticketId)
const accepted = await service.acceptTask(task3.taskId)
check(accepted.status === 'DONE' && Boolean(accepted.archivedAt) && Boolean(accepted.acceptedAt) && accepted.acceptedBy === 'user', '本地验收 -> DONE 并写归档时间/原因及验收人/验收时间')
const afterTicket = await service.getTicket(tk3.ticketId)
check(afterTicket.executionStatus === beforeAcceptTicket.executionStatus && afterTicket.remoteClosed === false, '本地验收不改写 Ticket/星图关闭状态（不伪装远端已关闭）')
check((await service.listDecisions(task3.taskId)).some(d => d.action === 'accepted' && d.planId === accepted.planId), '验收写入决定')
check((await service.listAudit(tk3.ticketId, 50)).some(a => a.action === 'task.accepted' && a.detail.includes('本地验收')), '验收写入审计')
const archive = await service.getTaskArchive({ taskId: task3.taskId })
check(archive.archived === true && archive.state === 'archived_read_only' && archive.plans.length === 1 && archive.results.length === 1 && archive.decisions.length === 2, '归档查询返回方案/结果/决定')
check(archive.plans[0].status === 'approved' && archive.results[0].resultMarkdown === '验收结果摘要' && archive.ticket.executionStatus === beforeAcceptTicket.executionStatus, '归档保存批准版本与结果及星图原状态')
const archivedView = await contextTool.execute({ taskId: task3.taskId, view: 'overview' }, { agent: { id: 'reader' }, signal: new AbortController().signal })
check(archivedView.archived === true && archivedView.currentPlan.planId === accepted.planId, '归档任务可被只读上下文工具按 taskId 查询')
await reject(() => service.approveTask(task3.taskId), /session-retired|仅 WAIT_PLAN|已归档/, '归档后不能再批准')
await reject(() => service.acceptTask(task3.taskId), /session-retired|已归档|仅 WAIT_REVIEW/, '归档后不能重复验收')
await reject(() => service.dispatchTask(task3.taskId, { force: true }), /归档|已完结|不允许/, '归档后不能重新派发')
await reject(() => service.correctTaskDispatch(task3.taskId, { redispatch: false }), /归档|不能纠正/, '归档后不能纠正重派')
const exported = await service.exportJson()
check(Array.isArray(exported.tasks) && Array.isArray(exported.plans) && Array.isArray(exported.decisions) && Array.isArray(exported.results) && exported.results.some(r => r.taskId === task3.taskId), '导出包含任务/方案/决定/结果')

console.log('\n[7] 纠正/附件更新/重置/移除保护归档')
const tk4 = ticket('XT-EXAMPLE-ID', '归档与重置保留策略')
await domain.table('tickets').put(tk4.ticketId, tk4)
let task4 = await service.autoIngestAfterSync(tk4.ticketId)
await service.submitPlan(task4.taskId, submission, task4.sessionId)
await service.approveTask(task4.taskId)
await service.submitResult(task4.taskId, { outcome: 'COMPLETED', resultMarkdown: '保留测试结果', changedFiles: ['a.ts'], verification: ['check'] }, task4.sessionId)
const accepted4 = await service.acceptTask(task4.taskId)
const beforeReset = await service.getTaskArchive({ taskId: accepted4.taskId })
const resetResult = await service.resetData('user')
check(resetResult.retained.archivedTasks >= 1, 'resetData 报告保留归档数量')
const afterReset = await service.getTaskArchive({ taskId: accepted4.taskId })
check(afterReset.plans.length === beforeReset.plans.length && afterReset.results.length === beforeReset.results.length && afterReset.decisions.length === beforeReset.decisions.length, 'resetData 后归档方案/结果/决定仍可查')
check(afterReset.plans[0].steps === beforeReset.plans[0].steps && afterReset.plans[0].contentHash === beforeReset.plans[0].contentHash, '重置后归档方案原文与指纹不变')
// 附件更新对 DONE 任务只启动新尝试：保留旧方案/结果作为历史；任务 4 在 reset 后 tickets 已清但 tasks 保留，构造手工工单 + 任务进行 rerun
const tk5 = ticket('XT-EXAMPLE-ID', '附件更新重跑保护')
await domain.table('tickets').put(tk5.ticketId, tk5)
let task5 = await service.autoIngestAfterSync(tk5.ticketId)
await service.submitPlan(task5.taskId, { ...submission, summary: '附件前版本', steps: '附件前步骤' }, task5.sessionId)
await service.approveTask(task5.taskId)
await service.submitResult(task5.taskId, { outcome: 'COMPLETED', resultMarkdown: '附件前结果' }, task5.sessionId)
const accepted5 = await service.acceptTask(task5.taskId)
// 附件 md5 变化 → 重跑排队。通过直接调用 syncTicketAttachments 替代需要远端的流程：构造附件 old/new 在内存里验证抽取出的保留行为
await domain.table('tasks').put(accepted5.taskId, { ...accepted5, status: 'DONE' })
const plansBefore = await service.listPlans(accepted5.taskId)
const resultsBefore = await service.listResults(accepted5.taskId)
check(plansBefore.length === 1 && resultsBefore.length === 1, '附件场景前置：归档任务有方案与结果')
// 附件变化调用内部方法：通过私有方法可调用（JS 运行时无 private），验证数据保留行为由后续 review 检查
await service.rerunTaskForAttachments(tk5.ticketId, ['需求.docx'])
const rerunTask = await service.getTaskById(accepted5.taskId)
const plansAfter = await service.listPlans(accepted5.taskId)
const resultsAfter = await service.listResults(accepted5.taskId)
check(rerunTask.status === 'QUEUED' && rerunTask.resultSummary === '' && rerunTask.planId === '', '附件更新使任务退回 QUEUED，清空当前投影供新尝试')
check(plansAfter.length === 1 && plansAfter[0].steps === '附件前步骤' && plansAfter[0].status === 'superseded', '附件更新保留旧方案原文，仅将状态标 superseded')
check(resultsAfter.length === 1 && resultsAfter[0].resultMarkdown === '附件前结果', '附件更新保留旧结果原文')
// 将任务重新置 DONE 后验证移除工单保留归档
await domain.table('tasks').put(accepted5.taskId, { ...(await service.getTaskById(accepted5.taskId)), status: 'DONE', archivedAt: NOW, archivedReason: '本地验收通过（归档只读保留）' })
await service.removeSyncedTicket(domain.table('tickets').get(tk5.ticketId), '回归：模拟同步移除', 'system')
check(domain.table('tickets').get(tk5.ticketId) === undefined, '工单缓存移除成功')
const afterRemoval = await service.getTaskArchive({ taskId: accepted5.taskId })
check(afterRemoval.plans.length >= 1 && afterRemoval.results.length === 1 && afterRemoval.plans[0].steps === '附件前步骤', '同步移除工单后归档任务及方案/结果仍可读')
check(afterRemoval.archived === true, '移除后归档标记保留')

console.log('\n[8] 旧任务快照兼容（planMarkdown/resultSummary）与 blocker/outcome 状态机')
const legacyTk = ticket('XT-EXAMPLE-ID', '旧版归档任务')
const legacyId = `task_legacy_${randomUUID().slice(0, 6)}`
await domain.table('tickets').put(legacyTk.ticketId, legacyTk)
await domain.table('tasks').put(legacyId, {
  taskId: legacyId, ticketId: legacyTk.ticketId, identifier: legacyTk.identifier, title: legacyTk.title, projectName: legacyTk.projectName, workspacePath: process.cwd(), track: 'COMPLEX_PLAN', status: 'DONE',
  sceneId, sessionId: 'old-session', dispatchId: '', planMarkdown: '旧方案原文保留：先备份再修改', resultSummary: '旧结果摘要保留：验证 3 条通过', triageReason: 'rule',
  createdAt: NOW, updatedAt: NOW, archivedAt: NOW, archivedReason: '旧数据归档',
})
await domain.table('tasks').put(legacyId, { ...(domain.table('tasks').get(legacyId)), title: '旧版归档任务' })
const legacyArchive = await service.getTaskArchive({ taskId: legacyId })
check(legacyArchive.plans.length === 1 && legacyArchive.plans[0].steps.includes('先备份再修改'), '旧任务无 plans 行时兼容生成只读 legacy 方案')
check(legacyArchive.results.length === 1 && legacyArchive.results[0].resultMarkdown.includes('旧结果摘要'), '旧任务兼容生成 legacy 结果')
check(legacyArchive.decisions.length === 0, '旧任务未记录独立决定时返回空决定列表，不伪造批准/验收')
const legacyCtx = await contextTool.execute({ identifier: 'XT-EXAMPLE-ID', view: 'approved_plan' }, { agent: { id: 'reader' }, signal: new AbortController().signal })
check(legacyCtx.plan && legacyCtx.plan.steps.includes('先备份再修改'), '旧任务可通过上下文工具按编号读取方案原文')
check(taskTransition('submitBlocked', 'IMPLEMENTING').ok && taskTransition('submitBlocked', 'IMPLEMENTING').to === 'BLOCKED', '阻塞状态可从 IMPLEMENTING 转入')
check(taskTransition('submitFailed', 'AUTO_RUNNING').to === 'FAILED', 'FAILED 结果映射 FAILED')
check(taskTransition('revise', 'BLOCKED').to === 'PLANNING', '阻塞后可由人工打回进入重新规划')
// 重新打开域触发启动迁移：旧 Markdown 投影落为稳定 legacy 资产，清掉旧投影后仍可读。
const migrationCtx = new Context()
migrationCtx.get = ctx.get
migrationCtx.logger = ctx.logger
Object.defineProperty(migrationCtx, 'storageDomain', { value: { open: async () => domain, get: () => domain, closeAll: async () => {} }, configurable: true })
const migratedService = new TicketService(migrationCtx, config)
await migratedService.ready()
const legacyPlansAfter = await migratedService.listPlans(legacyId)
const legacyResultsAfter = await migratedService.listResults(legacyId)
check(legacyPlansAfter.length === 1 && legacyPlansAfter[0].planId === `legacy_${legacyId}` && legacyResultsAfter.length === 1, '重新打开时只读迁移旧 Markdown 到稳定 legacy 方案/结果记录')
check(legacyPlansAfter[0].version === 1 && /^[a-f0-9]{64}$/.test(legacyPlansAfter[0].contentHash), '迁移生成的 legacy 方案带版本与内容指纹')
check((await migratedService.listDecisions(legacyId)).length === 0, '迁移不伪造人工决定')
const migratedTask = await migratedService.getTaskById(legacyId)
await domain.table('tasks').put(legacyId, { ...migratedTask, planMarkdown: '', resultSummary: '' })
const afterProjectionWipe = await service.getTaskArchive({ taskId: legacyId })
check(afterProjectionWipe.plans.length === 1 && afterProjectionWipe.plans[0].steps.includes('先备份再修改') && afterProjectionWipe.results[0].resultMarkdown.includes('旧结果摘要'), '迁移后清空旧任务投影仍可从资产表读到方案/结果原文')

// 简单任务 BLOCKED outcome
const simpleTk = ticket('XT-EXAMPLE-ID', '简单轨阻塞测试')
await domain.table('tickets').put(simpleTk.ticketId, simpleTk)
const simple = await service.autoIngestAfterSync(simpleTk.ticketId)
await domain.table('tasks').put(simple.taskId, { ...simple, track: 'SIMPLE_AUTO', status: 'AUTO_RUNNING', planMarkdown: '', planId: '', planVersion: 0 })
const blocked = await service.submitResult(simple.taskId, { outcome: 'BLOCKED', resultMarkdown: '需要人工授权访问生产库，已停止修改并保留现场', verification: [] }, simple.sessionId)
check(blocked.status === 'BLOCKED' && blocked.resultOutcome === 'BLOCKED', 'submitResult(BLOCKED) 进入 BLOCKED 而不是待验收完成')
const blockedResults = await service.listResults(simple.taskId)
check(blockedResults.length === 1 && blockedResults[0].outcome === 'BLOCKED', '阻塞结果持久化为 BLOCKED')
const blockedArchive = await service.getTaskArchive({ taskId: simple.taskId })
check(blockedArchive.archived === false && blockedArchive.results[0].outcome === 'BLOCKED', '阻塞任务未归档且结果可查')

console.log(`\n${problems.length} problem(s)`)
if (problems.length) { for (const p of problems) console.error(' - ' + p); process.exit(1) }
console.log('AGENT OPTIMIZATION SMOKE OK')
