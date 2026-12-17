import io

# ---------------- types.ts ----------------
p = "src/host/types.ts"
s = io.open(p, encoding="utf-8").read()
s = s.replace("""export interface HoursEntry {""",
"""export interface FocusItem {
  ticketId: string
  identifier: string
  title: string
  rank: number
  reason: string
  nextAction: 'dispatch' | 'accept' | 'publish' | 'hours' | 'watch' | 'auth'
  estimateMinutes: number
}

/** 今日清单：rules 表示按规则排序，其余为模型生成的顺序（落库可审计）。 */
export interface FocusPlan {
  planId: string
  createdAt: string
  model: string
  items: FocusItem[]
}

export interface HoursEntry {""")
io.open(p, "w", encoding="utf-8", newline="\n").write(s)

# ---------------- store.ts ----------------
p = "src/host/store.ts"
s = io.open(p, encoding="utf-8").read()
s = s.replace("""export const globalSchema""",
"""export const focusItemSchema = z.object({
  ticketId: str,
  identifier: str.default(''),
  title: str.default(''),
  rank: z.number().default(0),
  reason: str.default(''),
  nextAction: z.enum(['dispatch', 'accept', 'publish', 'hours', 'watch', 'auth']).default('watch'),
  estimateMinutes: z.number().default(30),
})

export const focusPlanSchema = z.object({
  planId: str,
  createdAt: iso,
  model: str.default('rules'),
  items: z.array(focusItemSchema).default([]),
})

export const globalSchema""")
s = s.replace("""    hours_days: domainTable(hoursDaySchema),""",
"""    hours_days: domainTable(hoursDaySchema),
    focus_plans: domainTable(focusPlanSchema),""")
io.open(p, "w", encoding="utf-8", newline="\n").write(s)

# ---------------- service.ts ----------------
p = "src/host/service.ts"
s = io.open(p, encoding="utf-8").read()
s = s.replace("""import type {
  AuditEvent, CredentialsLike, Dispatch, Environment, HoursDay, HoursEntry, Priority, ReportPayload,
  Scene, SceneRule, ScheduleLike, SessionControllerLike, SyncRun, Ticket, TicketRole,
} from './types.js'""",
"""import type {
  AuditEvent, CredentialsLike, Dispatch, Environment, FocusItem, FocusPlan, HoursDay, HoursEntry,
  Priority, ReportPayload, Scene, SceneRule, ScheduleLike, SessionControllerLike, SyncRun, Ticket, TicketRole,
} from './types.js'""")

anchor = "  // ---------- 按编号拉取 ----------"
addition = r"""  // ---------- 今日清单（规则候选 + 模型排序） ----------

  /**
   * 规则候选：先把「现在为什么该做」算清楚，再交给模型排序。
   *
   * 不让模型从零挑选——候选集和打分理由都由本地事实推出，
   * 模型只负责在候选里排顺序并给一句人话理由，结果落库可审计。
   */
  focusCandidates(limit = 15): FocusItem[] {
    const now = NOW()
    const scored: Array<{ ticket: Ticket; score: number; reasons: string[] }> = []
    for (const [, raw] of this.cache.tickets()) {
      const ticket = raw as Ticket
      if (ticket.remoteClosed || ticket.executionStatus === '已完成') continue
      const mine = ticket.myRole === 'head' || ticket.myRole === 'testHead'
      const waiting = ticket.executionStatus === '待验收' || ticket.executionStatus === '待授权'
      if (!mine && !waiting) continue
      const reasons: string[] = []
      let score = { P0: 30, P1: 20, P2: 8, P3: 2 }[ticket.localPriority] ?? 0
      if (ticket.localPriority === 'P0' || ticket.localPriority === 'P1') reasons.push(ticket.localPriority)
      if (isOverdue(ticket, now)) {
        const days = Math.max(1, Math.round((Date.parse(now) - Date.parse(String(ticket.plannedEndAt).replace(' ', 'T'))) / 86_400_000))
        score += 40 + Math.min(30, days * 10)
        reasons.push(`已逾期 ${days} 天`)
      } else {
        const end = Date.parse(String(ticket.plannedEndAt || '').replace(' ', 'T'))
        if (Number.isFinite(end) && end - Date.parse(now) <= 3 * 86_400_000) {
          score += 10
          reasons.push('3 天内到期')
        }
      }
      if (ticket.executionStatus === '待授权') { score += 30; reasons.push('等你授权') }
      if (ticket.executionStatus === '待验收') { score += 25; reasons.push('等你验收') }
      if (isUnread(ticket)) { score += 12; reasons.push('星图有变更') }
      if (ticket.myRole === 'head') { score += 10; reasons.push('你负责') }
      else if (ticket.myRole === 'testHead') { score += 5; reasons.push('你是测试负责人') }
      scored.push({ ticket, score, reasons })
    }
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, Math.max(1, limit)).map((entry, index) => {
      const step = this.suggestAction(entry.ticket)
      return {
        ticketId: entry.ticket.ticketId,
        identifier: entry.ticket.identifier,
        title: entry.ticket.title,
        rank: index + 1,
        reason: entry.reasons.join('，') || '待推进',
        nextAction: step.action,
        estimateMinutes: step.minutes,
      }
    })
  }

  /** 单个工单的「下一步」：与页面提示同源，避免两套判断。 */
  private suggestAction(ticket: Ticket): { action: FocusItem['nextAction']; minutes: number } {
    if (ticket.executionStatus === '待授权') return { action: 'auth', minutes: 5 }
    if (ticket.executionStatus === '待验收') return { action: 'accept', minutes: 10 }
    if (ticket.executionStatus === '已完成') return { action: 'publish', minutes: 10 }
    if (ticket.executionStatus === '执行中') return { action: 'watch', minutes: 5 }
    if (ticket.myRole === 'head' || ticket.myRole === 'testHead') return { action: 'dispatch', minutes: 30 }
    return { action: 'hours', minutes: 5 }
  }

  /** 最新清单；没有模型结果时用规则排序兜底（标注 model=rules）。 */
  async focusPlan(): Promise<FocusPlan> {
    const domain = await this.ready()
    const plans = [...domain.table('focus_plans').entries()]
      .map(([, plan]) => plan as FocusPlan)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    if (plans.length) return plans[0]
    const items = this.focusCandidates()
    return { planId: 'rules', createdAt: NOW(), model: 'rules', items }
  }

  /** 保存模型排序结果：只写本地，不改任何工单状态。 */
  async saveFocusPlan(input: { model?: string; items: Array<Partial<FocusItem> & { ticketId: string }> }, actor = 'agent'): Promise<FocusPlan> {
    if (this.domain === undefined) await this.ready()
    const domain = await this.ready()
    const planId = `focus_${randomUUID().slice(0, 8)}`
    const items: FocusItem[] = []
    for (const entry of input.items.slice(0, 20)) {
      const ticket = domain.table('tickets').get(entry.ticketId) as Ticket | undefined
      if (!ticket) continue
      const step = this.suggestAction(ticket)
      items.push({
        ticketId: ticket.ticketId,
        identifier: ticket.identifier,
        title: ticket.title,
        rank: items.length + 1,
        reason: str(entry.reason) || '模型未给理由',
        nextAction: entry.nextAction ?? step.action,
        estimateMinutes: num(entry.estimateMinutes) || step.minutes,
      })
    }
    if (!items.length) throw new TicketError('ticket/focus-empty', '清单为空：没有匹配的工单 id')
    const plan: FocusPlan = { planId, createdAt: NOW(), model: str(input.model) || 'model', items }
    await domain.table('focus_plans').put(planId, plan)
    await this.audit(actor, 'focus.saved', '', `${plan.model} 排序 ${items.length} 条`)
    return plan
  }

""" + anchor
assert anchor in s
s = s.replace(anchor, addition, 1)

# 需要一个在 ready() 之前可用的 tickets 快照：focusCandidates 改成 async
s = s.replace("  focusCandidates(limit = 15): FocusItem[] {", "  async focusCandidates(limit = 15): Promise<FocusItem[]> {")
s = s.replace("""    const now = NOW()
    const scored: Array<{ ticket: Ticket; score: number; reasons: string[] }> = []
    for (const [, raw] of this.cache.tickets()) {
      const ticket = raw as Ticket""",
"""    const domain = await this.ready()
    const now = NOW()
    const scored: Array<{ ticket: Ticket; score: number; reasons: string[] }> = []
    for (const [, raw] of domain.table('tickets').entries()) {
      const ticket = raw as Ticket""")
s = s.replace("    const items = this.focusCandidates()", "    const items = await this.focusCandidates()")
s = s.replace("""    if (this.domain === undefined) await this.ready()
    const domain = await this.ready()""", "    const domain = await this.ready()")
io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("focus service patched")