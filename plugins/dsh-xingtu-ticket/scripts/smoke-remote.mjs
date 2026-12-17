/**
 * 验证 Remote 服务能被 Gateway 的 SRC 发现机制识别：
 * 必须作为 Cordis Service 注册，并带 `typertRemote`（namespace）绑定与方法标记。
 * 这决定页面能否通过 xingtuTicket/<method> 调用到宿主方法。
 */
import { Context } from '@deepseek-ai/cordis'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? '.')

// 用最小替身满足 apply() 的依赖，只验证服务注册面。
const ctx = new Context()

const stores = { tickets: 0, dispatches: 0 }
const fakeService = {
  listEnvironments: async () => [],
  listScenes: async () => [],
  listRules: async () => [],
  listSyncRuns: async () => [],
  isSyncing: async () => false,
  ensureSchedule: async () => ({ scheduleId: '', enabled: false }),
  listTickets: async () => ({ items: [], total: 0 }),
  listDispatches: async () => [],
  listAudit: async () => [],
}

const { TicketRemoteService } = await import(pathToFileURL(path.join(root, 'src/host/remote.ts')).href).catch(async () => {
  // dist 里没有单独导出 remote 模块时，退回 dist 入口暴露的内部类。
  const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
  return { TicketRemoteService: mod.TicketRemoteService }
})

if (TicketRemoteService === undefined) {
  console.error('FAILED: TicketRemoteService 未导出，无法验证 Remote 面')
  process.exit(1)
}

const service = new TicketRemoteService(ctx, { tickets: fakeService, config: {} })
const problems = []
// state 必须由新宿主自己声明切换能力；否则客户端必须禁用 switch，不能盲发旧路由。
const statePayload = await service.state()
if (statePayload?.capabilities?.taskSessionSwitch !== true) {
  problems.push('state 未声明 capabilities.taskSessionSwitch=true，客户端无法确认新宿主已加载安全切换逻辑')
}
if (statePayload?.capabilities?.taskSessionExistingBind !== true) {
  problems.push('state 未声明 capabilities.taskSessionExistingBind=true，客户端无法确认旧宿主忽略 targetSessionId 时拒绝绑定')
}
fakeService.correctTaskDispatch = async (taskId, input) => ({ taskId, input })
fakeService.listSessionCandidates = async (limit) => ({ items: [{ sessionId: 'session-adopt-ui', title: 'XSS <img onerror> 文本' }], total: 1, truncated: false, seenLimit: limit })
const forwardedExisting = await service.correctTaskDispatch({ taskId: 't-switch-adopt', mode: 'switch', expectedDispatchId: 'd1', expectedSessionId: 's1', targetSessionId: 'session-adopt-ui', redispatch: true, reason: '人工绑定现有会话' })
if (forwardedExisting?.taskId !== 't-switch-adopt' || forwardedExisting?.input?.mode !== 'switch' || forwardedExisting?.input?.targetSessionId !== 'session-adopt-ui' || forwardedExisting?.input?.expectedDispatchId !== 'd1' || forwardedExisting?.input?.expectedSessionId !== 's1') {
  problems.push(`correctTaskDispatch 未原样转发绑定现有会话目标与会话锁：${JSON.stringify(forwardedExisting)}`)
}
const listedView = await service.listTaskSessionCandidates({ limit: 25 })
if (listedView?.seenLimit !== 25 || listedView?.items?.[0]?.sessionId !== 'session-adopt-ui') {
  problems.push('listTaskSessionCandidates 未正确转发 limit / 返回只读候选')
}
// 切换会话复用 correctTaskDispatch：经 Remote 转发 mode/expectedSessionId，且不要求页面重选场景。
const forwardedSwitch = await service.correctTaskDispatch({ taskId: 't-switch', mode: 'switch', expectedDispatchId: 'd1', expectedSessionId: 's1', redispatch: true, reason: '用户手动切换会话' })
if (forwardedSwitch?.input?.mode !== 'switch' || forwardedSwitch?.input?.expectedSessionId !== 's1' || forwardedSwitch?.input?.expectedDispatchId !== 'd1') {
  problems.push(`correctTaskDispatch 未原样转发切换意图与乐观锁：${JSON.stringify(forwardedSwitch)}`)
}
const forwardedGeneric = await service.correctTaskDispatch({ taskId: 't-generic', sceneId: 'scene-new', redispatch: true })
if (forwardedGeneric?.input?.mode !== undefined || forwardedGeneric?.input?.sceneId !== 'scene-new') {
  problems.push('原有纠正派单调用未保持 sceneId 转发且不带 switch mode')
}
const { remoteMethods } = await import('@deepseek-ai/dsh-typert-protocol')

const binding = Reflect.get(service, 'typertRemote')
console.log('binding namespace:', binding?.namespace)
console.log('binding serviceKey:', binding?.serviceKey)

const markers = remoteMethods(service).map(marker => marker.exportName ?? marker.method)
console.log('remote markers:', markers.join(', '))

const registered = ctx.reflect.props['xingtuTicket']?.type
console.log('ctx.reflect.props.xingtuTicket.type:', registered)

if (binding?.namespace !== 'xingtuTicket') problems.push(`namespace 不是 xingtuTicket：${String(binding?.namespace)}`)
if (markers.length === 0) problems.push('没有任何 Remote 方法标记')
if (registered !== 'service') problems.push('xingtuTicket 没有注册为 Cordis service')

// 页面会调用的方法必须都在标记里；漏一个就是页面上点击无反应。
const expected = [
  'state', 'listTickets', 'getTicket', 'updateTicket', 'createDraft',
  'saveEnvironment', 'deleteEnvironment', 'testEnvironment', 'saveScene', 'deleteScene',
  'saveRules', 'saveExecutionConfig', 'resetExecutionConfig', 'listSyncProjects', 'sync', 'dispatch', 'listDispatches', 'review', 'cancelDispatch', 'remind',
  'correctTaskDispatch', 'listTaskSessionCandidates',
  'publishPreview', 'publish', 'listAttachments', 'saveAttachment', 'stats', 'listAudit', 'exportJson',
]
const missing = expected.filter(name => !markers.includes(name))
if (missing.length) problems.push(`缺少 Remote 方法：${missing.join(', ')}`)

if (problems.length) {
  console.error('\nPROBLEMS:')
  for (const problem of problems) console.error(' -', problem)
  process.exit(1)
}
console.log('\nREMOTE SURFACE OK')
