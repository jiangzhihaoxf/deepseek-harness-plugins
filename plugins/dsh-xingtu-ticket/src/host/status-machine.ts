/**
 * 工单执行状态的唯一规范。
 *
 * 之前每个方法各自写 executionStatus（dispatch / review / report / sync / 看门狗…），
 * 结果「已完成的工单还能派单」「完成后被标记处理中」这类矛盾反复出现。
 * 现在所有状态变更都必须经过 canTransition() —— 想加新入口也绕不过去。
 */
import type { Ticket } from './types.js'

export type ExecutionStatus = Ticket['executionStatus']

/** 状态全集。页面筛选标签按这个顺序展示。 */
export const EXECUTION_STATUSES: ExecutionStatus[] = [
  '待派单', '执行中', '待授权', '待验收', '异常', '已完成',
]

/** 终态：进入后不能再派单、不能再回退，只能由星图侧完结/重开或人工显式重开。 */
export const TERMINAL_STATUSES: ExecutionStatus[] = ['已完成']

/** 允许流转的动作。新增动作时必须同时补 TRANSITIONS。 */
export type StatusAction =
  | 'dispatch'        // 派单，创建执行会话
  | 'start'           // 会话已接受并开始执行
  | 'report'          // 执行会话回报（心跳/阶段/阻塞/最终）
  | 'blocked'         // 回报阻塞（异常或等待授权）
  | 'awaitReview'     // 提交最终回执，等待验收
  | 'accept'          // 人工验收通过
  | 'reject'          // 验收退回
  | 'fail'            // 标记失败，回到待派单
  | 'cancelDispatch'  // 取消派单
  | 'correctDispatch' // 纠正派单：取消旧派单并允许重新选择工作空间
  | 'manualStart'     // 人工标记处理中
  | 'manualDone'      // 人工完成
  | 'syncClosed'      // 同步发现星图已完结
  | 'reopen'          // 显式重开（需用户说明）

interface Rule {
  from: ExecutionStatus[]
  to: ExecutionStatus
}

/**
 * 动作 -> 允许的来源状态 + 目标状态。
 * dispatch 只允许从「待派单」出发：已完成的工单不该还能派单。
 */
const TRANSITIONS: Record<StatusAction, Rule> = {
  dispatch: { from: ['待派单'], to: '执行中' },
  start: { from: ['待派单', '执行中', '异常'], to: '执行中' },
  report: { from: ['执行中', '待授权', '异常'], to: '执行中' },
  blocked: { from: ['执行中', '待授权', '异常'], to: '异常' },
  awaitReview: { from: ['执行中', '待授权', '异常'], to: '待验收' },
  accept: { from: ['待验收', '执行中', '异常'], to: '已完成' },
  reject: { from: ['待验收'], to: '执行中' },
  fail: { from: ['待验收', '执行中', '待授权', '异常'], to: '待派单' },
  cancelDispatch: { from: ['执行中', '待授权', '异常'], to: '待派单' },
  correctDispatch: { from: ['待派单', '执行中', '待授权', '待验收', '异常'], to: '待派单' },
  manualStart: { from: ['待派单', '异常', '执行中'], to: '执行中' },
  manualDone: { from: ['待派单', '执行中', '异常', '待验收', '待授权', '已完成'], to: '已完成' },
  syncClosed: { from: ['待派单', '执行中', '待授权', '待验收', '异常', '已完成'], to: '已完成' },
  // 重新打开要回到「待派单」：这样才能重新派单；直接跳到执行中会卡住。
  reopen: { from: ['已完成'], to: '待派单' },
}

export class StatusConflict extends Error {
  constructor(
    public readonly action: StatusAction,
    public readonly from: ExecutionStatus,
    public readonly to: ExecutionStatus,
    public readonly reason: string,
  ) {
    super(reason)
    this.name = 'StatusConflict'
  }
}

export function isTerminal(status: ExecutionStatus): boolean {
  return TERMINAL_STATUSES.includes(status)
}

/** 某个动作在当前状态是否允许；不允许时给出可读原因。 */
export function checkTransition(
  action: StatusAction,
  from: ExecutionStatus,
): { ok: true; to: ExecutionStatus } | { ok: false; reason: string } {
  const rule = TRANSITIONS[action]
  if (!rule) return { ok: false, reason: `未知动作 ${action}` }
  if (rule.from.includes(from)) return { ok: true, to: rule.to }
  // 幂等：仅限「重复点同一个按钮」类动作，且该动作本意就是「把状态设置成 X」。
  // dispatch 与 reopen 例外：它们有副作用的语义（开新会话 / 改生命周期），
  // 必须严格要求来源状态，否则会误判成合法。
  const IDEMPOTENT: StatusAction[] = ['manualStart', 'manualDone', 'syncClosed', 'report']
  if (rule.to === from && IDEMPOTENT.includes(action)) return { ok: true, to: from }
  const why = isTerminal(from)
    ? `工单已处于终态「${from}」，不能再执行「${ACTION_LABEL[action]}」。如需重新处理，请使用「重新打开」。`
    : `当前状态「${from}」不能执行「${ACTION_LABEL[action]}」。允许的状态：${rule.from.join('、')}。`
  return { ok: false, reason: why }
}

const ACTION_LABEL: Record<StatusAction, string> = {
  dispatch: '派单',
  start: '开始执行',
  report: '回报进度',
  blocked: '回报阻塞',
  awaitReview: '提交回执',
  accept: '验收通过',
  reject: '验收退回',
  fail: '标记失败',
  cancelDispatch: '取消派单',
  correctDispatch: '纠正派单',
  manualStart: '标记处理中',
  manualDone: '人工完成',
  syncClosed: '同步完结',
  reopen: '重新打开',
}

export function actionLabel(action: StatusAction): string {
  return ACTION_LABEL[action] ?? action
}

/**
 * 页面用的操作可用性快照：一次问清楚所有按钮该不该亮，
 * 避免前端各自 if-else 写死状态判断（那是之前状态互相矛盾的根源）。
 */
export function statusCapabilities(status: ExecutionStatus): Record<string, { enabled: boolean; reason: string }> {
  const out: Record<string, { enabled: boolean; reason: string }> = {}
  for (const action of Object.keys(TRANSITIONS) as StatusAction[]) {
    const r = checkTransition(action, status)
    out[action] = { enabled: r.ok, reason: r.ok ? '' : r.reason }
  }
  return out
}

/** 当前状态下对用户可见的可用操作，供页面决定按钮是否禁用。 */
export function availableActions(status: ExecutionStatus): StatusAction[] {
  return (Object.keys(TRANSITIONS) as StatusAction[]).filter(a => {
    const rule = TRANSITIONS[a]
    return rule.from.includes(status) || rule.to === status
  })
}
