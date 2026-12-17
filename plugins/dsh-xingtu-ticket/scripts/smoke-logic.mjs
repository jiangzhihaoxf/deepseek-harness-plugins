/**
 * 纯逻辑测试：直接对 dist/index.js 里的服务行为打桩，
 * 覆盖工单同步/派单/回执/验收/看门狗的关键约束。
 * 用内存替身代替 ctx.storageDomain，不接触 profile 或真实星图。
 */
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)

const problems = []
const check = (condition, message) => {
  if (condition) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}

// ---- 内存 domain 实现（与 storage-domain 契约一致的最小子集）----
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
      async update(key, fn) {
        if (!store.has(key)) throw new Error(`domain table update on missing key ${key}`)
        const next = fn(store.get(key))
        store.set(key, next)
        return next
      },
    }
  }
  let globalValue = { auditSeq: 0, scheduleId: '' }
  return {
    name: 'xingtu_ticket',
    table,
    global: { get: () => globalValue, set: async v => { globalValue = v } },
    async close() {},
  }
}

const domain = memoryDomain()
const log = []

const ctx = new Context()
// 最小服务替身：只提供被测代码实际读取的成员。
const credentials = new Map()
const fakeCredentials = {
  async resolve(ref) { const v = credentials.get(ref); return v ? { value: v } : undefined },
  async set(ref, value) { credentials.set(ref, value) },
  async describe(ref) { return { configured: credentials.has(ref) } },
}
Object.defineProperty(ctx, 'storageDomain', {
  value: { open: async () => domain, get: () => domain, closeAll: async () => {} },
  configurable: true,
})
Object.defineProperty(ctx, 'credentials', { value: fakeCredentials, configurable: true })
Object.defineProperty(ctx, 'sessionController', { value: undefined, configurable: true })
const createdPrompts = []
Object.defineProperty(ctx, 'schedule', {
  value: {
    async create(request) { log.push(['schedule.create', request]); return { id: 'schedule-1' } },
    async view() { return { id: 'schedule-1' } },
    async edit() { return {} },
  },
  configurable: true,
})
ctx.get = name => {
  if (name === 'credentials') return fakeCredentials
  if (name === 'storageDomain') return ctx.storageDomain
  if (name === 'schedule') return ctx.schedule
  if (name === 'sessionController') return ctx.sessionController
  return undefined
}
ctx.logger = { warn() {}, info() {}, error() {}, debug() {} }

const config = {
  dailySyncEnabled: true, dailySyncTime: '05:00', timeZone: 'Asia/Shanghai',
  memberCheckEnabled: true, priorityMap: { 1: 'P0', 2: 'P1', 3: 'P2' },
  acceptTimeoutMinutes: 2, stallMinutes: 10, timeoutMinutes: 120,
  detailConcurrency: 4, defaultAgentPreset: '', requestTimeoutMs: 5000,
}

// 被测类没有从入口导出，按需要在入口补导出更麻烦——这里用 apply 的等价注册面：
// 通过 TicketRemoteService 的内部实例化来拿 TicketService 不可行，因此改用工具面验证。
const { TicketService } = mod
if (!TicketService) {
  console.error('dist/index.js 未导出 TicketService，无法直接做逻辑测试')
  process.exit(2)
}

const service = new TicketService(ctx, config)

console.log('\n[1] 本地草稿与本地字段')
const draft = await service.createLocalDraft({
  environmentId: 'env_1', title: '本地草稿', detail: '内容', projectId: 'p1', projectName: '项目', priority: 'P2',
})
check(draft.ticketId.startsWith('local_'), '草稿 ticketId 有 local_ 前缀')
check(draft.executionStatus === '待派单', '草稿默认待派单')
check(draft.itemId === '', '草稿没有星图 itemId')
const updated = await service.updateTicket(draft.ticketId, { localPriority: 'P0', responseDraft: '草稿答复' })
check(updated.localPriority === 'P0', '本地紧急度可改')
check(updated.responseDraft === '草稿答复', '答复草稿可改')
check(updated.localRevision === draft.localRevision + 1, '本地修改递增 localRevision')
try {
  await service.updateTicket(draft.ticketId, { sceneId: 'no_such_scene' })
  check(false, '不存在的场景应被拒绝')
} catch (error) {
  check(String(error.message).includes('场景'), '不存在的场景被拒绝')
}

console.log('\n[2] 场景与规则')
const sceneA = await service.saveScene({ name: '福州缴费', cwd: '/tmp/a' })
const sceneB = await service.saveScene({ name: '城市码平台', cwd: '/tmp/b' })
check((await service.listScenes()).length === 2, '两个场景已保存')
try {
  await service.saveScene({ name: '无目标' })
  check(false, '既无工作区也无目录的场景应被拒绝')
} catch {
  check(true, '既无工作区也无目录的场景被拒绝')
}
const rules = await service.saveRules([
  { kind: 'item', match: 'XT-EXAMPLE-ID', sceneId: sceneA },
  { kind: 'module', match: '核心', sceneId: sceneB },
])
check(rules.length === 2 && rules[0].position === 0 && rules[1].position === 1, '规则按顺序保存')
check(service.resolveScene({ identifier: 'XT-EXAMPLE-ID', projectId: 'p', moduleName: '核心', versionName: 'v' }, rules) === sceneA,
  '事项级规则优先于模块规则')
check(service.resolveScene({ identifier: 'X', projectId: 'p', moduleName: '核心', versionName: 'v' }, rules) === sceneB,
  '未命中事项规则时命中模块规则')
check(service.resolveScene({ identifier: 'X', projectId: 'p', moduleName: '无', versionName: 'v' }, rules) === '',
  '全部未命中返回未分配')

console.log('\n[3] 派单需要会话控制器')
let dispatchError = ''
try {
  await service.dispatch({ ticketId: draft.ticketId, sceneId: sceneA })
} catch (error) {
  dispatchError = String(error.message)
}
check(dispatchError.includes('会话控制器'), '缺少 sessionController 时派单给出明确错误')

console.log('\n[4] 回执绑定与幂等（伪造 dispatch）')
// 直接写一条 dispatch 记录来验证 report 的绑定、序号与状态推进。
const dispatchId = 'dsp_test_1'
const sessionId = 'session-test'
const now = new Date().toISOString()
const baseDispatch = {
  dispatchId, ticketId: draft.ticketId, attemptNo: 1, idempotencyKey: 'k',
  sceneId: sceneA, sceneName: '福州缴费', workspaceId: '', cwd: '/tmp/a', sessionId,
  agentPreset: '', status: 'accepted', note: '', prompt: '', requestId: 'req',
  createdAt: now, acceptedAt: now, startedAt: '', heartbeatAt: '', endedAt: '',
  lastEventSeq: 0, failure: '', watchdogLevel: 'ok', watchdogMessage: '',
}
await (await service.ready()).table('dispatches').put(dispatchId, baseDispatch)
// 伪造派单后，工单必须处于「执行中」—— 状态机不再允许从未派单状态直接回报。
await (await service.ready()).table('tickets').update(draft.ticketId, t => ({ ...t, executionStatus: '执行中' }))

let mismatch = ''
try {
  await service.report(dispatchId, 'other-session', 1, { kind: 'heartbeat', message: 'x' })
} catch (error) {
  mismatch = String(error.message)
}
check(mismatch.includes('无权'), '其他会话不能回报这个派单')

const beat = await service.report(dispatchId, sessionId, 1, { kind: 'heartbeat', stage: '读代码', progress: 10 })
check(beat.accepted === true, '首次心跳被接受')
const duplicate = await service.report(dispatchId, sessionId, 1, { kind: 'heartbeat', message: '重复' })
check(duplicate.accepted === false, '相同序号按幂等忽略')
const stale = await service.report(dispatchId, sessionId, 0, { kind: 'heartbeat' })
check(stale.accepted === false, '小于已记录序号的回执被忽略')

const blocked = await service.report(dispatchId, sessionId, 2, { kind: 'blocked', permissionWait: true, message: '需要写权限' })
check(blocked.accepted === true, '阻塞回执被接受')
check((await service.getTicket(draft.ticketId)).executionStatus === '待授权', '权限等待进入待授权')

const final = await service.report(dispatchId, sessionId, 3, {
  kind: 'final', result: { summary: '完成修复', files: ['a.ts'] }, hours: 1.5,
})
check(final.accepted === true, '最终回执被接受')
const finalTicket = await service.getTicket(draft.ticketId)
check(finalTicket.executionStatus === '待验收', '最终回执进入待验收')
check(finalTicket.localHours === 1.5, '最终回执累计本地工时')
// 该工单前面已经写过草稿，最终回执不得覆盖用户草稿。
check(finalTicket.responseDraft === '草稿答复', '最终回执不覆盖已有答复草稿')

// 无草稿时，summary 作为草稿初值（用独立工单验证）。
const blank = await service.createLocalDraft({
  environmentId: 'env_1', title: '无草稿工单', detail: '', projectId: 'p1', projectName: '项目',
})
const blankDispatchId = 'dsp_test_2'
await (await service.ready()).table('dispatches').put(blankDispatchId, {
  ...baseDispatch, dispatchId: blankDispatchId, ticketId: blank.ticketId, idempotencyKey: 'k2',
})
// 同上：伪造派单也要让工单进入「执行中」，否则状态机会拒绝回执。
await (await service.ready()).table('tickets').update(blank.ticketId, t => ({ ...t, executionStatus: '执行中' }))
await service.report(blankDispatchId, sessionId, 1, { kind: 'final', result: { summary: '总结内容' } })
check((await service.getTicket(blank.ticketId)).responseDraft === '总结内容', '无草稿时最终回执 summary 填入草稿')

console.log('\n[5] 验收与退回')
const accepted = await service.review(draft.ticketId, 'accept')
check(accepted.executionStatus === '已完成', '验收通过后本地工单完成')
const afterFinal = await service.report(dispatchId, sessionId, 4, { kind: 'heartbeat' })
check(afterFinal.accepted === false, '派单结束后拒绝新回执')

console.log('\n[6] 看门狗与中断')
// 总超时 120 分钟（config.timeoutMinutes）：超过它才是 timeout，否则是 stall。
await (await service.ready()).table('dispatches').put(dispatchId, {
  ...baseDispatch, status: 'running', createdAt: new Date(Date.now() - 130 * 60_000).toISOString(),
  acceptedAt: new Date(Date.now() - 130 * 60_000).toISOString(), heartbeatAt: new Date(Date.now() - 60 * 60_000).toISOString(),
  lastEventSeq: 5,
})
const watchdog = await service.watchdogTick()
check(watchdog.some(item => item.watchdogLevel === 'timeout'), '超过总超时判为 timeout')

// 未超总超时、但心跳停滞超过阈值 → stall。
await (await service.ready()).table('dispatches').put(dispatchId, {
  ...baseDispatch, status: 'running', createdAt: new Date(Date.now() - 20 * 60_000).toISOString(),
  acceptedAt: new Date(Date.now() - 20 * 60_000).toISOString(), heartbeatAt: new Date(Date.now() - 15 * 60_000).toISOString(),
  lastEventSeq: 6, watchdogLevel: 'ok',
})
const stalled = await service.watchdogTick()
check(stalled.some(item => item.watchdogLevel === 'stall'), '心跳停滞超过阈值判为 stall')
await (await service.ready()).table('dispatches').put(dispatchId, {
  ...baseDispatch, status: 'running', createdAt: new Date(Date.now() - 130 * 60_000).toISOString(),
  acceptedAt: new Date(Date.now() - 130 * 60_000).toISOString(), heartbeatAt: new Date(Date.now() - 60 * 60_000).toISOString(),
  lastEventSeq: 7,
})
await service.markInterrupted(sessionId)
const interrupted = await service.getDispatch(dispatchId)
check(interrupted.status === 'failed' && interrupted.watchdogLevel === 'interrupted', '会话消失标记中断')

console.log('\n[7] 统计口径')
// 单独立一条已完成工单，避免被上面的中断测试影响。
const doneTicket = await service.createLocalDraft({
  environmentId: 'env_1', title: '已完成工单', detail: '', projectId: 'p1', projectName: '项目',
})
// 状态机要求「验收通过」只能从待验收/执行中/异常出发；
// 新建草稿是「待派单」，先人工标记执行中再验收。
await service.completeManually(doneTicket.ticketId, { executionStatus: '执行中' })
await service.review(doneTicket.ticketId, 'accept')
const stats = await service.stats('')
check(stats.total >= 2, '统计包含工单')
check(stats.done >= 1, '统计包含本地完成')
check(stats.remoteClosed === 0, '星图关闭与本地完成分开计数')
check(stats.byStatus['已完成'] >= 1, '状态分布包含已完成')
check(stats.projects.length >= 1, '项目维度有数据')

console.log('\n[8] 审计只追加')
const audit = await service.listAudit()
check(audit.length > 0, '审计有记录')
const seqs = audit.map(event => event.seq)
check(new Set(seqs).size === seqs.length, '审计序号唯一')

console.log('\n[9] 导出不含凭据')
const dump = await service.exportJson()
const text = JSON.stringify(dump)
check(!/password/i.test(text), '导出没有 password 字段')
check(!text.includes('XINGTU_TICKET_'), '导出没有凭据 ref')

console.log('\n[10] 定时任务幂等')
const first = await service.ensureSchedule()
const second = await service.ensureSchedule()
check(first.scheduleId === second.scheduleId, '重复调用不会新建第二个任务')
check(log.filter(([action]) => action === 'schedule.create').length === 1, '只创建了一次调度任务')

console.log('\n[11] 环境保存与凭据隔离')
const envId = await service.saveEnvironment({ name: '测试', baseUrl: 'https://x.test', account: 'u', password: 'test-secret-placeholder' })
check(credentials.get(`XINGTU_TICKET_${envId.toUpperCase()}`) === 'test-secret-placeholder', '密码进入凭据服务')
const envs = await service.listEnvironments()
check(envs[0].passwordConfigured === true, '环境报告密码已配置')
check(!JSON.stringify(envs).includes('test-secret-placeholder'), '环境记录不含密码明文')
let missingPassword = ''
try {
  await service.saveEnvironment({ name: '空密码', baseUrl: 'https://y.test', account: 'u2' })
} catch (error) {
  missingPassword = String(error.message)
}
check(missingPassword.includes('密码'), '新环境缺密码被拒绝')

console.log('\n[12] 存储域句柄的生命周期')
// 重载后旧句柄未关闭时，ready() 必须能回收并重新打开，而不是永久失败。
const reloadDomain = memoryDomain()
let openAttempts = 0
let closed = 0
const facility = {
  async open() {
    openAttempts++
    if (openAttempts === 1) {
      const error = new Error("domain 'xingtu_ticket' is already open")
      throw error
    }
    return reloadDomain
  },
  get(name) {
    return name === 'xingtu_ticket'
      ? { close: async () => { closed++ } }
      : undefined
  },
  async closeAll() {},
}

const ctx2 = new Context()
Object.defineProperty(ctx2, 'storageDomain', { value: facility, configurable: true })
ctx2.get = () => undefined
ctx2.logger = { warn() {}, info() {}, error() {}, debug() {} }
const reloaded = new TicketService(ctx2, config)
const reopened = await reloaded.ready()
check(openAttempts === 2, '检测到已打开时重新尝试一次')
check(closed === 1, '回收了遗留句柄')
check(reopened === reloadDomain, '回收后拿到了新的 domain 句柄')

// close() 释放句柄，并且可以重复调用。
await reloaded.close()
await reloaded.close()
const afterClose = await reloaded.ready()
check(afterClose === reloadDomain, 'close 之后还能重新打开')

// ---- 源码级回归：本轮在真实星图上暴露的三个 bug ----
const remoteSrc = await readFile(path.join(root, 'src/host/remote.ts'), 'utf8')
const xingtuSrc = await readFile(path.join(root, 'src/host/xingtu.ts'), 'utf8')
const serviceSrc = await readFile(path.join(root, 'src/host/service.ts'), 'utf8')

// 1) 页面「立即同步」不传 environmentId；不回落就会把 undefined 当环境 id，
//    真实表现是同步 status=failed、errors=["星图环境不存在"]。
check(/request\.environmentId \|\|/.test(remoteSrc), 'Remote.sync 在省略 environmentId 时回落到启用环境')
check(/activeEnvironment\(\)/.test(remoteSrc), 'Remote.sync 有启用环境回落实现')

// 2) sync() 用 Promise.all 并发发请求；两个请求各自登录会互相顶掉令牌，
//    真实表现是「当前账号没有参与任何星图项目」（projects 读到 0 条）。
check(/processStatusName: STATUS_CN\[/.test(serviceSrc), '状态编码映射为中文名')
check(/typeName: TYPE_CN\[/.test(serviceSrc), '类型编码映射为中文名')
check(/manualPublishPlan/.test(serviceSrc), '人工完成会生成星图回写计划')
check(/assertTransition\(ticket, action\)/.test(serviceSrc), '人工流转走状态机裁决')
check(/ticket\/status-conflict/.test(serviceSrc), '状态冲突有统一错误码')
check(/ticket\.status-aligned/.test(serviceSrc), '同步会把星图已完结的工单对齐为已完成')
check(/loginPromise/.test(xingtuSrc), 'XingtuAdapter.login 做了并发去重')
check(/if \(!this\.token\) await this\.login\(\)/.test(xingtuSrc), 'call() 首次请求前串行登录')

// 3) 工单只存 sceneId；卡片要显示场景名，列表与详情都要回填 sceneName。
check(/decorateTicket\(t, scenes\.get/.test(serviceSrc), 'listTickets 回填 sceneName 与中文名')
check(/decorateTicket\(ticket, scene\?\.name/.test(serviceSrc), 'getTicket 回填 sceneName 与中文名')

if (problems.length) {
  console.error(`\nLOGIC TESTS FAILED (${problems.length}):`)
  for (const problem of problems) console.error(' -', problem)
  process.exit(1)
}
console.log('\nLOGIC TESTS OK')
