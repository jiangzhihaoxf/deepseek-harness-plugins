/**
 * 运行时执行子模型配置冒烟：纯内存 domain / 假 LLM 与 Agent，不接触真实星图和 DSH 配置。
 * 验证持久化读回、校验、并发/阈值即时生效、会话级模型固定、宿主默认回落与恢复。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
const problems = []
let checks = 0
const check = (condition, message) => { checks += 1; if (condition) console.log(`  ok: ${message}`); else { problems.push(message); console.error(`  FAIL: ${message}`) } }
const reject = async (fn, pattern, message) => {
  try { await fn(); check(false, message + '（未拒绝）') } catch (error) { check(error instanceof Error && pattern.test(error.message), `${message} → ${error instanceof Error ? error.message : String(error)}`) }
}

function memoryDomain() {
  const tables = new Map()
  const table = name => {
    if (!tables.has(name)) tables.set(name, new Map())
    const store = tables.get(name)
    return {
      get: key => store.get(key), entries: () => store.entries(), keys: () => store.keys(), get size() { return store.size },
      async put(key, value) { store.set(key, value) }, async delete(key) { return store.delete(key) },
      async deleteMany(keys) { let n = 0; for (const k of keys) if (store.delete(k)) n += 1; return n },
      async update(key, fn) { if (!store.has(key)) throw new Error(`missing ${name}/${key}`); const next = fn(store.get(key)); store.set(key, next); return next },
    }
  }
  let globalValue = { auditSeq: 0, scheduleId: 'schedule-qa' }
  return { name: 'xingtu_ticket', table, global: { get: () => globalValue, set: async v => { globalValue = v } }, async close() {} }
}

const domain = memoryDomain()
const events = []
const agents = new Map()
let sessionSeq = 0
const sessionController = {
  async create(request) {
    const sessionId = `session-qa-${++sessionSeq}`
    events.push(['create', sessionId, request.agentPreset ?? ''])
    agents.set(sessionId, { model: { select(selection) { events.push(['model.select', sessionId, selection.provider, selection.model]) } } })
    return { sessionId, ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }) }
  },
  async prompt(request) { events.push(['prompt', request.sessionId, request.content[0].text.slice(0, 22)]) ; return { accepted: true } },
  async cancel(request) { events.push(['cancel', request.sessionId]) },
}
const removedFromWorkspace = []
const archiveEvents = []
const workspaceRegistry = {
  async archiveSession(sessionId, options) { archiveEvents.push(['archive', sessionId, options?.stopActivity === true]) },
  async resolveByPath() { return undefined },
}
const providers = [
  { id: 'xdpool-gateway-company', name: 'Company Gateway' },
  { id: 'backup-provider', name: 'Backup' },
  { id: 'broken-provider', name: 'Broken' },
]
const models = {
  'xdpool-gateway-company': [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }, { id: 'glm-5.4', name: 'GLM 5.4' }, { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', description: '长上下文' }],
  'backup-provider': [{ id: 'backup-model', name: 'Backup Model' }],
}
const presetRoster = [{ id: 'standard', name: '标准', isDefault: true }, { id: 'review', name: '审阅', description: '只读检查' }, { id: 'legacy', name: '旧版' }, { id: 'broken', name: '损坏', broken: 'composition failed' }]
const llm = {
  listProviders: () => providers,
  async listModels(id) { if (id === 'broken-provider') throw new Error('catalog temporarily unavailable'); return models[id] || [] },
}
const agentPresets = { async remoteExportList() { return { presets: presetRoster } } }
const ctx = {
  storageDomain: { open: async () => domain, get: () => domain, closeAll: async () => {} },
  get(name) { return { llm, agentPresets, agents, sessionController, workspaceRegistry }[name] },
  logger: { warn() {}, info() {}, error() {}, debug() {} },
}
const config = mod.Config['~standard'].validate({}).value
const service = new mod.TicketService(ctx, config)
const save = patch => service.saveExecutionSettings(patch, 'qa')
const NOW = new Date().toISOString()
const sceneId = 'scene-qa'
await domain.table('scenes').put(sceneId, { sceneId, name: 'QA 工作空间', workspaceId: '', cwd: 'C:/qa/workspace', defaultPreset: '', autoDispatch: false, createdAt: NOW, updatedAt: NOW })
function ticket(id, identifier, title) {
  return { ticketId: id, environmentId: 'env-qa', itemId: String(Math.random()).slice(2), identifier, projectId: 'project-qa', projectName: '运行配置测试', moduleName: '', versionName: '', type: 'demand', title, detail: '仅用于离线冒烟。', creator: 'QA', head: 'u1', headName: '负责人', testHead: '', members: [], remotePriority: '2', localPriority: 'P1', severity: '', processStatus: 'progress', closeStatus: 0, completeRate: 0, remoteClosed: false, sceneId, executionStatus: '待派单', plannedStartAt: '', plannedEndAt: '', createTime: '', remoteHours: 0, localHours: 0, responseDraft: '', responses: [], myRole: 'head', source: 'sync', syncState: 'synced', remoteVersion: '', localRevision: 0, createdAt: NOW, updatedAt: NOW, lastSyncAt: '', lastRefreshAt: '', hoursDate: '', attachments: [], remoteUpdateTime: '' }
}
await domain.table('tickets').put('env-qa:t1', ticket('env-qa:t1', 'QA001', '【需求】运行模型专项测试'))
await domain.table('tickets').put('env-qa:t2', ticket('env-qa:t2', 'QA002', '【需求】并发阈值专项测试'))
await domain.table('tickets').put('env-qa:t3', ticket('env-qa:t3', 'QA003', '【需求】恢复宿主默认专项测试'))
await domain.table('tickets').put('env-qa:t4', ticket('env-qa:t4', 'QA004', '【需求】旧版派发专项测试'))

console.log('\n[1] 宿主基线与实时目录')
const initial = await service.getExecutionSettingsView()
check(initial.source === 'host' && initial.updatedAt === '', '初始 source=host，没有本地覆盖层')
check(initial.execProvider === 'xdpool-gateway-company' && initial.execModel === 'deepseek-v4.1-flash', '初始值来自宿主 Config')
check(initial.maxConcurrent === 3 && initial.acceptTimeoutMinutes === 2 && initial.stallMinutes === 10 && initial.timeoutMinutes === 120, '初始并发与超时来自宿主 Config')
check(initial.catalogAvailable && initial.catalogError === '' && initial.providers.length === 3, '读取真实形状的模型目录（2 可用 + 1 失败隔离）')
check(initial.providers.find(item => item.id === 'xdpool-gateway-company').models.some(item => item.id === 'glm-5.4'), '模型目录包含可切换模型')
check(Boolean(initial.providers.find(item => item.id === 'broken-provider').error), '单 Provider 目录失败带可读原因')
check(initial.presetsAvailable && initial.presets.some(item => item.id === 'standard' && item.isDefault) && initial.presets.some(item => item.broken), 'preset roster 带默认与不可用标记')
check(initial.limits.maxConcurrent[0] === 1 && initial.limits.maxConcurrent[1] === 8, '返回并发上下限')

console.log('\n[2] 保存、审计与重新实例化后的持久化')
const saved = await save({ execProvider: 'xdpool-gateway-company', execModel: 'glm-5.4', execAgentPreset: 'review', defaultAgentPreset: 'legacy', maxConcurrent: 1, acceptTimeoutMinutes: 1, stallMinutes: 4, timeoutMinutes: 30 })
check(saved.source === 'saved' && Boolean(saved.updatedAt), '保存后 source=saved 且有 updatedAt')
check(saved.execModel === 'glm-5.4' && saved.execAgentPreset === 'review' && saved.defaultAgentPreset === 'legacy', '返回值回读新模型与 preset')
check(saved.maxConcurrent === 1 && saved.acceptTimeoutMinutes === 1 && saved.stallMinutes === 4 && saved.timeoutMinutes === 30, '返回值回读并发与三项超时')
check(saved.host.execModel === 'deepseek-v4.1-flash', '宿主启动值保持独立，可用于恢复')
check(config.execModel === 'deepseek-v4.1-flash', '不原地修改宿主传入 config 对象')
check(domain.table('runtime_settings').get('execution')?.execModel === 'glm-5.4', '覆盖层落在插件 storage-domain 的 runtime_settings/execution')
check((await service.listAudit('', 10)).some(item => item.action === 'execution.settings.updated' && /execModel/.test(item.detail)), '审计记录字段变化，不含凭据')
const reopened = new mod.TicketService(ctx, config)
const hydrated = await reopened.getExecutionSettingsView()
check(hydrated.source === 'saved' && hydrated.execModel === 'glm-5.4' && hydrated.execAgentPreset === 'review' && hydrated.maxConcurrent === 1 && hydrated.timeoutMinutes === 30, '同一存储重新实例化后读回已保存配置')

console.log('\n[3] 非法输入全部在落盘前拒绝')
const beforeInvalid = JSON.stringify(domain.table('runtime_settings').get('execution'))
await reject(() => reopened.saveExecutionSettings({ execProvider: 'xdpool-gateway-company', execModel: '' }), /同时留空|同时配置|要么/, '只填 Provider 被拒绝')
await reject(() => reopened.saveExecutionSettings({ execProvider: '', execModel: 'glm-5.4' }), /同时留空|同时配置|要么/, '只填模型被拒绝')
await reject(() => reopened.saveExecutionSettings({ execModel: 'ghost-model' }), /不在 Provider.*可用目录/, '目录中不存在的模型被拒绝')
await reject(() => reopened.saveExecutionSettings({ execProvider: 'unknown-provider', execModel: 'backup-model' }), /不在宿主当前可用|不在宿主当前可用/, '不存在的 Provider 被拒绝')
await reject(() => reopened.saveExecutionSettings({ execAgentPreset: 'ghost-preset' }), /不在当前宿主.*preset 目录/, '不存在的执行 preset 被拒绝')
await reject(() => reopened.saveExecutionSettings({ defaultAgentPreset: 'broken' }), /当前不可用/, '激活失败的 preset 被拒绝')
for (const [patch, pattern, label] of [
  [{ maxConcurrent: 0 }, /1–8/, '并发 0'], [{ maxConcurrent: 9 }, /1–8/, '并发 9'], [{ maxConcurrent: 2.5 }, /必须是整数/, '并发小数'], [{ maxConcurrent: '2' }, /必须是整数/, '并发字符串'],
  [{ acceptTimeoutMinutes: 0 }, /1–1440/, '接单超时 0'], [{ stallMinutes: 1441 }, /1–1440/, '停滞 1441'], [{ timeoutMinutes: 4 }, /5–10080/, '执行超时 4'], [{ timeoutMinutes: 10081 }, /5–10080/, '执行超时 10081'], [{ timeoutMinutes: Infinity }, /必须是整数/, '执行超时 Infinity'],
]) await reject(() => reopened.saveExecutionSettings(patch), pattern, label + ' 被拒绝')
await reject(() => reopened.saveExecutionSettings({ execModel: 'glm\n-5.4' }), /不能包含控制字符/, '控制字符被拒绝')
await reject(() => reopened.saveExecutionSettings(null), /请求格式|Cannot read/, '非对象请求被拒绝')
check(JSON.stringify(domain.table('runtime_settings').get('execution')) === beforeInvalid, '所有非法请求不改变已保存覆盖层')
const afterInvalid = await reopened.getExecutionSettingsView()
check(afterInvalid.execModel === 'glm-5.4' && afterInvalid.maxConcurrent === 1 && afterInvalid.execAgentPreset === 'review', '失败后内存生效值保持上次成功配置')

console.log('\n[4] 新任务会话在首个 prompt 前固定模型，并发与阈值读取新值')
const task1 = await reopened.ingestTask('env-qa:t1')
check(task1.track === 'COMPLEX_PLAN', '规则分诊复杂轨')
const dispatched1 = await reopened.dispatchTask(task1.taskId, { force: true })
check(dispatched1.status === 'PLANNING' && dispatched1.sessionId === 'session-qa-1', '第一条任务在新配置下创建会话')
check(JSON.stringify(events.slice(0, 3)) === JSON.stringify([['create', 'session-qa-1', 'review'], ['model.select', 'session-qa-1', 'xdpool-gateway-company', 'glm-5.4'], ['prompt', 'session-qa-1', '你是星图任务']].map((row, i) => i === 2 ? ['prompt', row[1], events[2][2]] : row)), '顺序为 create(preset=review) → model.select(glm-5.4) → prompt（首轮即固定）')
check(events[1][2] === 'xdpool-gateway-company' && events[1][3] === 'glm-5.4', 'Agent 会话级选择记录了精确 provider/model')
const d1 = (await reopened.listDispatches(task1.ticketId)).at(-1)
check(d1.agentPreset === 'review' && d1.execProvider === 'xdpool-gateway-company' && d1.execModel === 'glm-5.4', '派单记录留痕 preset 与实际模型路由')
const task2 = await reopened.ingestTask('env-qa:t2')
const queued2 = await reopened.dispatchTask(task2.taskId, { force: true })
check(queued2.status === 'QUEUED' && !queued2.sessionId && sessionSeq === 1, '并发上限已即时降为 1：第二条不创建会话')
const raised = await reopened.saveExecutionSettings({ execProvider: 'backup-provider', execModel: 'backup-model', execAgentPreset: 'standard', defaultAgentPreset: 'legacy', maxConcurrent: 2, acceptTimeoutMinutes: 2, stallMinutes: 8, timeoutMinutes: 60 })
check(raised.execModel === 'backup-model' && raised.maxConcurrent === 2, '切换到另一 Provider/模型并提高并发')
const dispatched2 = await reopened.dispatchTask(task2.taskId, { force: true })
const call2 = events.filter(item => item[0] === 'model.select').at(-1)
check(dispatched2.status === 'PLANNING' && dispatched2.sessionId === 'session-qa-2', '提高并发后实际按新上限允许第二条运行')
check(call2[1] === 'session-qa-2' && call2[2] === 'backup-provider' && call2[3] === 'backup-model', '第二条会话固定新 provider/model')
check(events.find(item => item[0] === 'create' && item[1] === 'session-qa-2')[2] === 'standard', '第二条会话使用新执行 preset')
const legacy = await reopened.dispatch({ ticketId: 'env-qa:t4', sceneId })
const legacyEvent = events.filter(item => item[0] === 'model.select').at(-1)
check(legacy.agentPreset === 'legacy' && legacy.execProvider === 'backup-provider' && legacy.execModel === 'backup-model', '旧版派发同样读取新模型与 defaultAgentPreset 兜底')
check(legacyEvent[1] === legacy.sessionId && legacyEvent[2] === 'backup-provider' && legacyEvent[3] === 'backup-model', '旧版派发在首次 prompt 前固定模型')

console.log('\n[5] 跟随宿主默认与恢复启动值')
const follow = await reopened.saveExecutionSettings({ execProvider: '', execModel: '' })
check(follow.source === 'saved' && follow.execProvider === '' && follow.execModel === '' && follow.execAgentPreset === 'standard', '可显式清空 Provider/模型以跟随 DSH 默认')
const reset = await reopened.resetExecutionSettings('qa')
check(reset.source === 'host' && reset.updatedAt === '', '恢复后 source=host，无覆盖层')
check(reset.execProvider === 'xdpool-gateway-company' && reset.execModel === 'deepseek-v4.1-flash' && reset.execAgentPreset === '' && reset.defaultAgentPreset === '' && reset.maxConcurrent === 3 && reset.stallMinutes === 10 && reset.timeoutMinutes === 120, '恢复全部八项宿主启动值')
check(domain.table('runtime_settings').get('execution') === undefined, '恢复会删除本地覆盖记录')
check((await reopened.listAudit('', 10)).some(item => item.action === 'execution.settings.reset'), '恢复动作有审计记录')
const task3 = await reopened.ingestTask('env-qa:t3')
const dispatched3 = await reopened.dispatchTask(task3.taskId, { force: true })
const call3 = events.filter(item => item[0] === 'model.select').at(-1)
const create3 = events.filter(item => item[0] === 'create').at(-1)
check(dispatched3.status === 'PLANNING' && create3[2] === '', '恢复后新任务不指定 preset，回到宿主默认策略')
check(call3[1] === dispatched3.sessionId && call3[2] === 'xdpool-gateway-company' && call3[3] === 'deepseek-v4.1-flash', '恢复后新任务按宿主 Config 模型固定')
check(events.filter(item => item[0] === 'create').length === 4 && events.filter(item => item[0] === 'model.select').length === 4, '前三个新会话与旧版会话均未被改写，只有新会话应用恢复后的值')
const reopenedAgain = new mod.TicketService(ctx, config)
check((await reopenedAgain.getExecutionSettingsView()).source === 'host', '恢复状态在重新实例化后仍保持')
await reopenedAgain.resetExecutionSettings('qa')
check((await reopenedAgain.listAudit('', 5)).filter(item => item.action === 'execution.settings.reset').length === 1, '无覆盖层时恢复为幂等 no-op，不重复写审计')

console.log('\n[6] 手动同步项目目录（只读，供多选下拉使用）')
const catalogEnvBefore = JSON.stringify([...domain.table('runtime_settings').entries()])
const adapterCalls = []
reopenedAgain.listEnvironments = async () => [{ environmentId: 'env-on', enabled: true }, { environmentId: 'env-off', enabled: false }]
reopenedAgain.adapter = async id => { adapterCalls.push(id); return { async myProjects() { return [{ id: 'p2', name: ' 福建广电缴费 ' }, { id: 'p1', name: '莆田市惠民宝升级改造项目（二期）' }, { id: 'p1-dup', name: '莆田市惠民宝升级改造项目（二期）' }, { id: 'p3', name: '　 ' }, { id: 'p4', name: '昆明城市大脑' }, null] } } }
const catalog = await reopenedAgain.listSyncProjects('env-on')
check(catalog.environmentId === 'env-on' && adapterCalls.join(',') === 'env-on', '只读取指定环境的项目目录')
check(catalog.projects.length === 3 && catalog.projects.every(item => item.id && item.name === item.name.trim()), '项目名称去空白并按名称去重，忽略空项')
check(catalog.projects.some(item => item.id === 'p2' && item.name === '福建广电缴费') && catalog.projects.some(item => item.id === 'p1' && item.name === '莆田市惠民宝升级改造项目（二期）') && catalog.projects.some(item => item.name === '昆明城市大脑'), '返回账号参与的完整项目名用于多选')
check(catalog.projects.map(item => item.name).join('|') === [...catalog.projects].map(item => item.name).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')).join('|'), '按中文名称稳定排序')
await reject(() => reopenedAgain.listSyncProjects('missing'), /尚未配置可用的星图环境/, '没有可用环境时给出可操作错误')
await reject(() => reopenedAgain.listSyncProjects('env-off'), /已停用/, '停用环境不读取项目目录')
check(adapterCalls.join(',') === 'env-on', '失败路径不触发网络目录读取')
check(JSON.stringify([...domain.table('runtime_settings').entries()]) === catalogEnvBefore, '读取项目目录不改写任何运行配置或业务表')

console.log(`\n${checks} checks, ${problems.length} problem(s)`)
if (problems.length) { for (const problem of problems) console.error(' - ' + problem); process.exit(1) }
console.log('RUNTIME CONFIG SMOKE OK')
