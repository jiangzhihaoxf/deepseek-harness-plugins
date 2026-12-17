/**
 * 状态机专项测试：把「工单状态维护规范」逐条钉死。
 * 这些规则是之前反复出问题的地方（已完成还能派单、完成后被退回处理中）。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert'

const root = path.resolve(process.argv[2] ?? '.')
const m = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
const { checkTransition, statusCapabilities, isTerminal, availableActions } = m

const problems = []
const check = (cond, msg) => { if (!cond) problems.push(msg) }

// ---- 1. 派单 ----
check(checkTransition('dispatch', '待派单').ok, '待派单应该可以派单')
check(!checkTransition('dispatch', '已完成').ok, '已完成的工单不能派单')
check(!checkTransition('dispatch', '执行中').ok, '执行中的工单不能重复派单（dispatch 不做幂等）')
check(!checkTransition('dispatch', '待授权').ok, '待授权不能派单')
check(!checkTransition('manualStart', '已完成').ok, '已完成的工单不能通过任何人工动作回到执行中')
check(!checkTransition('dispatch', '待验收').ok, '待验收的工单不能派单')

// ---- 2. 人工流转 ----
check(checkTransition('manualDone', '待派单').ok, '待派单可以人工完成')
check(checkTransition('manualDone', '执行中').ok, '执行中可以人工完成')
check(checkTransition('manualDone', '已完成').ok, '重复人工完成应幂等')
check(checkTransition('manualStart', '待派单').ok, '待派单可以标记处理中')
check(!checkTransition('manualStart', '已完成').ok, '已完成的工单不能退回处理中')
check(checkTransition('manualStart', '执行中').ok, '执行中重复标记应幂等通过')

// ---- 3. 验收 ----
check(checkTransition('accept', '待验收').ok, '待验收可以验收通过')
check(checkTransition('reject', '待验收').ok, '待验收可以退回')
check(!checkTransition('reject', '已完成').ok, '已完成的工单不能验收退回')
check(checkTransition('fail', '异常').ok, '异常可以标记失败回到待派单')

// ---- 4. 派单回报 ----
check(checkTransition('report', '执行中').ok, '执行中可以回报进度')
check(!checkTransition('report', '已完成').ok, '已完成不接受进度回报')
check(checkTransition('awaitReview', '执行中').ok, '执行中可以提交回执')
check(!checkTransition('awaitReview', '已完成').ok, '已完成不需要再提交回执')

// ---- 5. 同步与重开 ----
check(checkTransition('syncClosed', '执行中').ok, '同步发现星图已完结应能完结本地')
check(checkTransition('syncClosed', '已完成').ok, '已完成重复同步完结应幂等')
check(checkTransition('reopen', '已完成').ok, '已完成可以显式重新打开')
check(checkTransition('reopen', '已完成').to === '待派单', '重新打开应回到待派单，否则重开后仍不能派单')
check(!checkTransition('reopen', '待派单').ok, '未完成的工单无需重新打开')

// ---- 6. 终态 ----
check(isTerminal('已完成'), '已完成是终态')
check(!isTerminal('执行中'), '执行中不是终态')

// ---- 7. 拒绝时要给可读原因 ----
const r = checkTransition('dispatch', '已完成')
check(!r.ok && /终态/.test(r.reason), '拒绝派单要说清楚是终态')
const r2 = checkTransition('dispatch', '待验收')
check(!r2.ok && /允许的状态/.test(r2.reason), '拒绝时要列出允许的状态')

// ---- 8. 能力快照与逐个判断一致 ----
for (const status of ['待派单', '执行中', '待验收', '异常', '已完成']) {
  const caps = statusCapabilities(status)
  check(caps.dispatch.enabled === checkTransition('dispatch', status).ok, `${status}: dispatch 能力与规则不一致`)
  check(caps.reopen.enabled === checkTransition('reopen', status).ok, `${status}: reopen 能力与规则不一致`)
}
const doneCaps = statusCapabilities('已完成')
check(doneCaps.dispatch.enabled === false, '已完成的能力快照里派单必须是禁用')
check(doneCaps.reopen.enabled === true, '已完成的能力快照里应允许重新打开')

// ---- 9. 无死状态：每个状态至少有一个可行动作 ----
for (const status of ['待派单', '执行中', '待授权', '待验收', '异常', '已完成']) {
  check(availableActions(status).length > 0, `${status} 是死状态，没有任何可执行动作`)
}

// ---- 10. 源码层面：service 里不应该再有裸写状态 ----
{
  const { readFile } = await import('node:fs/promises')
  const src = await readFile(path.join(root, 'src/host/service.ts'), 'utf8')
  const bare = [...src.matchAll(/executionStatus: '(执行中|已完成|异常|待派单)'/g)]
  // 允许：新建工单初始值 + 状态机给出的目标值以外不应出现裸写
  check(bare.length <= 2, `service.ts 里仍有 ${bare.length} 处裸写状态，应改为走状态机`)
}

if (problems.length) {
  console.error(`\nSTATUS MACHINE FAILED (${problems.length}):`)
  for (const p of problems) console.error(' -', p)
  process.exit(1)
}
console.log('STATUS MACHINE OK（12 组规则全部满足）')
