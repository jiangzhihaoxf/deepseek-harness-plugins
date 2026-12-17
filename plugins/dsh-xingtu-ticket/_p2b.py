import io

# ---------------- remote.ts ----------------
p = "src/host/remote.ts"
s = io.open(p, encoding="utf-8").read()
anchor = "  @Remote('statistics')"
if anchor not in s:
    anchor = "  @Remote('stats')"
addition = """  @Remote('focusPlan')
  async focusPlan(): Promise<unknown> {
    try {
      return await this.tickets.focusPlan()
    } catch (error) {
      fail(error)
    }
  }

""" + anchor
assert anchor in s
s = s.replace(anchor, addition, 1)
io.open(p, "w", encoding="utf-8", newline="\n").write(s)

# ---------------- tools.ts ----------------
p = "src/host/tools.ts"
s = io.open(p, encoding="utf-8").read()
anchor = """  register(defineTool({
    name: 'xingtu_ticket_edit',"""
addition = r"""  register(defineTool({
    name: 'xingtu_ticket_focus',
    description: '今日清单：读取规则候选（candidates）、读取最新清单（get），或把模型排序结果写回本地（save，只写本地不改工单）。',
    parameters: {
      action: { type: 'string', required: true, description: 'candidates（规则候选）、get（最新清单）或 save（保存模型排序）' },
      model: { type: 'string', description: 'save 时的排序者标识，例如 deepseek-v4' },
      items: { type: 'string', description: 'save 时的 JSON 数组字符串：[{ticketId, reason, nextAction, estimateMinutes}]，顺序即排名' },
    },
    output,
    async execute(args) {
      return wrap(async () => {
        if (args.action === 'candidates') {
          return { candidates: await tickets.focusCandidates(), note: '按规则打分；请只在这批候选里排序，不要新增工单' }
        }
        if (args.action === 'save') {
          let parsed: unknown
          try {
            parsed = JSON.parse(String(args.items ?? '[]'))
          } catch {
            throw new HarnessError('items 不是合法 JSON 数组', 'XINGTU_TICKET_ARGS')
          }
          if (!Array.isArray(parsed)) throw new HarnessError('items 必须是数组', 'XINGTU_TICKET_ARGS')
          const items = parsed
            .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
            .map(entry => ({
              ticketId: String(entry.ticketId ?? ''),
              reason: typeof entry.reason === 'string' ? entry.reason : '',
              nextAction: entry.nextAction as never,
              estimateMinutes: Number(entry.estimateMinutes) || 0,
            }))
            .filter(entry => entry.ticketId)
          const plan = await tickets.saveFocusPlan({ model: args.model, items })
          return { plan, note: '已保存到本地清单；页面刷新后展示。未修改任何工单或星图数据。' }
        }
        return { plan: await tickets.focusPlan() }
      })
    },
  }))

""" + anchor
assert anchor in s
s = s.replace(anchor, addition, 1)
io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("remote/tools patched")