import type { Context } from '@deepseek-ai/cordis'
import { Config } from './host/config.js'
import { TicketRemoteService } from './host/remote.js'
import { TicketService } from './host/service.js'
import { registerTools } from './host/tools.js'

export const name = 'xingtu-ticket'
// 只把真正必需的放进 inject；会话控制器、调度、凭据在用到时用 ctx.get 判定，
// 这样在没有它们的 profile 里插件仍能加载（派单/定时同步按需报明确错误）。
export const inject = ['tools', 'storageDomain']

export { Config }

const WATCHDOG_INTERVAL_MS = 60_000
const STALE_SYNC_MS = 24 * 60 * 60 * 1000

export function apply(ctx: Context, config: Config) {
  const tickets = new TicketService(ctx, config)

  // 宿主侧 Remote 服务：页面通过包内 RPC 调用 xingtuTicket.* 方法。
  // ctx.plugin 只传一个 config 参数，所以依赖合并成一个对象传入。
  ctx.plugin(TicketRemoteService, { tickets, config })

  registerTools(tickets, tool => ctx.tools.register(tool))

  // 看门狗：定时器只对账本地持久时间戳，不高频轮询会话状态。
  ctx.effect(() => {
    const timer = setInterval(() => {
      tickets.watchdogTick().catch(error => ctx.logger?.warn?.(error))
    }, WATCHDOG_INTERVAL_MS)
    return () => clearInterval(timer)
  }, 'xingtu-ticket: watchdog')

  // 执行会话消失时标记中断，保留派单记录与重派入口。
  ctx.on('agent/disposed', payload => {
    tickets.markInterrupted(payload.agent.id).catch(error => ctx.logger?.warn?.(error))
  })

  // 卸载时释放存储域句柄，否则重载会因「domain already open」永久起不来。
  ctx.effect(() => () => {
    void tickets.close()
  }, 'xingtu-ticket: storage domain')

  // 启动时的陈旧检查：距上次成功同步超过 24 小时则补一次，不逐日补跑。
  ctx.effect(() => {
    let cancelled = false
    void (async () => {
      try {
        await tickets.ensureSchedule()
        // 先把历史场景置为「不自动执行」，并把假执行中的任务改回排队，再决定要不要补同步。
        const migrated = await tickets.migrateDispatchDefaults()
        if (migrated.scenes || migrated.tasks) {
          ctx.logger?.info?.(`xingtu-ticket: 迁移完成 —— 场景 ${migrated.scenes} 置为不自动执行，任务 ${migrated.tasks} 改回排队中`)
        }
        const released = await tickets.reconcileEndedTaskBindings()
        if (released.length) {
          ctx.logger?.info?.(`xingtu-ticket: 释放 ${released.length} 条任务已结束的派单绑定，退回排队等待人工派发或绑定`)
        }
        const env = (await tickets.listEnvironments()).find(e => e.enabled)
        if (!env || cancelled) return
        const last = await tickets.lastSyncAt()
        if (!last || Date.now() - Date.parse(last) > STALE_SYNC_MS) await tickets.sync('daily', env.environmentId, 'startup')
      } catch (error) {
        ctx.logger?.warn?.(error)
      }
    })()
    return () => {
      cancelled = true
    }
  }, 'xingtu-ticket: startup stale sync')
}

// 供 scripts/smoke-remote.mjs 校验 Remote 服务面；运行时由 apply 注册。
export { TicketRemoteService }

// 供 scripts/smoke-logic.mjs 直接测试服务约束；运行时由 apply 实例化。
export { TicketService } from './host/service.js'

// 供离线冒烟与联调脚本直接驱动星图适配器（不进入插件运行时）。
export { XingtuAdapter } from './host/xingtu.js'

// 导出状态机，供测试与页面共享同一套规范。
export {
  checkTransition,
  statusCapabilities,
  isTerminal,
  availableActions,
  EXECUTION_STATUSES,
  TERMINAL_STATUSES,
} from './host/status-machine.js'

// 导出 v3 双轨纯逻辑，供离线冒烟与测试直接驱动（不进入插件运行时）。
export { ruleBasedTriage, fallbackTriage } from './host/triager.js'
export { taskTransition, triageTarget, isTaskTerminal, TASK_STATUSES, TERMINAL_TASK_STATUSES } from './host/task-state.js'
export { Orchestrator } from './host/orchestrator.js'
// 供离线冒烟直接校验工具 schema 与只读绑定边界。
export { registerTools } from './host/tools.js'
// 供离线回归直接约束 Prompt 身份、占位符与最小增量，不进入运行链。
export { autoTrackPrompt, planningPrompt, implementingPrompt, renderPromptTemplate } from './host/prompts.js'
