// 双轨任务状态机纯函数：定义 TaskAction、任务状态迁移规则与终态判定，无 IO。
import type { TaskStatus, TaskTrack } from './types.js'

export type TaskAction =
  | 'triage'
  | 'start'
  | 'submitPlan'
  | 'submitResult'
  | 'submitBlocked'
  | 'submitFailed'
  | 'approve'
  | 'revise'
  | 'accept'
  | 'fail'
  | 'reassign'
  | 'markManual'

export const TASK_STATUSES: TaskStatus[] = [
  'SYNCED',
  'TRIAGING',
  'QUEUED',
  'AUTO_RUNNING',
  'PLANNING',
  'WAIT_PLAN',
  'IMPLEMENTING',
  'WAIT_REVIEW',
  'DONE',
  'MANUAL_ONLY',
  'FAILED',
  'BLOCKED',
]

export const TERMINAL_TASK_STATUSES: TaskStatus[] = ['DONE', 'MANUAL_ONLY']

/** triage 的目标取决于轨道：SIMPLE_AUTO -> AUTO_RUNNING, COMPLEX_PLAN -> PLANNING, MANUAL_ONLY -> MANUAL_ONLY。 */
export function triageTarget(track: TaskTrack): TaskStatus {
  const targetByTrack: Record<TaskTrack, TaskStatus> = {
    SIMPLE_AUTO: 'AUTO_RUNNING',
    COMPLEX_PLAN: 'PLANNING',
    MANUAL_ONLY: 'MANUAL_ONLY',
  }
  return targetByTrack[track]
}

export function isTaskTerminal(s: TaskStatus): boolean {
  return s === 'DONE' || s === 'MANUAL_ONLY'
}

interface TransitionOk {
  ok: true
  to: TaskStatus
}

interface TransitionRejected {
  ok: false
  reason: string
}

type TransitionResult = TransitionOk | TransitionRejected

const ok = (to: TaskStatus): TransitionOk => ({ ok: true, to })
const rejected = (reason: string): TransitionRejected => ({ ok: false, reason })

export function taskTransition(action: TaskAction, from: TaskStatus): TransitionResult {
  switch (action) {
    case 'triage':
      switch (from) {
        case 'SYNCED':
        case 'TRIAGING':
          return rejected('triage 的目标取决于 track，请使用 triageTarget(track) 决定目标状态')
        default:
          return rejected(`状态 ${from} 不允许 triage`)
      }

    case 'start':
      if (from === 'AUTO_RUNNING') return ok('AUTO_RUNNING')
      return rejected(`状态 ${from} 不允许 start（仅 AUTO_RUNNING 可幂等 start）`)

    case 'submitResult':
      if (from === 'AUTO_RUNNING' || from === 'IMPLEMENTING') return ok('WAIT_REVIEW')
      return rejected(`状态 ${from} 不允许 submitResult`)

    case 'submitBlocked':
      if (from === 'AUTO_RUNNING' || from === 'IMPLEMENTING') return ok('BLOCKED')
      return rejected(`状态 ${from} 不允许 submitBlocked（仅执行中可提交阻塞）`)

    case 'submitFailed':
      if (from === 'AUTO_RUNNING' || from === 'IMPLEMENTING') return ok('FAILED')
      return rejected(`状态 ${from} 不允许 submitFailed（仅执行中可提交失败）`)

    case 'submitPlan':
      if (from === 'PLANNING') return ok('WAIT_PLAN')
      return rejected(`状态 ${from} 不允许 submitPlan（仅 PLANNING 可提交方案）`)

    case 'approve':
      if (from === 'WAIT_PLAN') return ok('IMPLEMENTING')
      return rejected(`状态 ${from} 不允许 approve（仅 WAIT_PLAN 可批准）`)

    case 'accept':
      if (from === 'WAIT_REVIEW') return ok('DONE')
      return rejected(`状态 ${from} 不允许 accept（仅 WAIT_REVIEW 可验收）`)

    // 阻塞任务需人工介入后重新调研/实施：允许从 BLOCKED 退回 PLANNING 生成新版本方案。
    case 'revise':
      if (from === 'WAIT_PLAN' || from === 'BLOCKED') return ok('PLANNING')
      return rejected(`状态 ${from} 不允许 revise（仅 WAIT_PLAN/BLOCKED 可打回）`)

    case 'fail':
      if (isTaskTerminal(from) || from === 'FAILED' || from === 'BLOCKED') {
        return rejected(`状态 ${from} 已是终态，不允许 fail`)
      }
      return ok('FAILED')

    case 'reassign':
      return ok('TRIAGING')

    case 'markManual':
      if (from === 'SYNCED' || from === 'TRIAGING') return ok('MANUAL_ONLY')
      return rejected(`状态 ${from} 不允许 markManual（仅 SYNCED/TRIAGING 可标记纯人工）`)
  }
}
