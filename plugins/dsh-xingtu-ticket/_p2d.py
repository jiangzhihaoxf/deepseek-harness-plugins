import io

# ---------------- host: publishOptions ----------------
p = "src/host/service.ts"
s = io.open(p, encoding="utf-8").read()
anchor = "  async publishPreview(ticketId: string, operations: PublishOperations): Promise<PublishPlan> {"
addition = r"""  /**
   * 回写向导的选项：当前状态下星图允许流转到的状态 + 建议值。
   * 页面据此填充「状态」下拉，避免用户手填一个会被服务端拒绝的编码。
   */
  async publishOptions(ticketId: string): Promise<{
    statuses: Array<{ code: string; name: string }>
    suggested: { processStatus: string; completeRate: number; reply: string }
    warnings: string[]
  }> {
    const ticket = await this.getTicket(ticketId)
    const warnings: string[] = []
    if (!ticket.itemId) {
      return {
        statuses: [],
        suggested: { processStatus: '', completeRate: Math.max(ticket.completeRate ?? 0, 0), reply: ticket.responseDraft ?? '' },
        warnings: ['本地草稿没有对应的星图事项，无法回写'],
      }
    }
    const adapter = await this.adapter(ticket.environmentId)
    let statuses: Array<{ code: string; name: string }> = []
    try {
      statuses = await adapter.subsequentStatuses(ticket.itemId)
    } catch (error) {
      warnings.push(`读取可流转状态失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const prefer = statuses.find(s => /^(complete|passed|pass)$/i.test(s.code))
      ?? statuses.find(s => /complete|完成/i.test(`${s.code}${s.name}`))
      ?? statuses[statuses.length - 1]
    return {
      statuses,
      suggested: {
        processStatus: prefer?.code ?? '',
        completeRate: ticket.executionStatus === '已完成' ? 100 : Math.max(ticket.completeRate ?? 0, 0),
        reply: ticket.responseDraft ?? '',
      },
      warnings,
    }
  }

""" + anchor
assert anchor in s
s = s.replace(anchor, addition, 1)
io.open(p, "w", encoding="utf-8", newline="\n").write(s)

# ---------------- remote ----------------
p = "src/host/remote.ts"
s = io.open(p, encoding="utf-8").read()
anchor = "  @Remote('publishPreview')"
addition = """  @Remote('publishOptions')
  async publishOptions(request: IdRequest): Promise<unknown> {
    try {
      return await this.tickets.publishOptions(request.ticketId)
    } catch (error) {
      fail(error)
    }
  }

""" + anchor
assert anchor in s
s = s.replace(anchor, addition, 1)
io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("host wizard patched")