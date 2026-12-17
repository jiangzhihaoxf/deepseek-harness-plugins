import io

# ---------------- host: staleDays ----------------
p = "src/host/service.ts"
s = io.open(p, encoding="utf-8").read()
s = s.replace("""  /** 排序：priority（默认）/ planned / updated / created。 */
  sort?: string""",
"""  /** 排序：priority（默认）/ planned / updated / created。 */
  sort?: string
  /** 超过 N 天没更新（结构化搜索的 >7d）。 */
  staleDays?: number""")
s = s.replace("""        && (!filter.onlyOverdue || isOverdue(t, now))""",
"""        && (!filter.onlyOverdue || isOverdue(t, now))
        && (!filter.staleDays || Date.parse(t.updatedAt) < Date.parse(now) - filter.staleDays * 86_400_000)""")
io.open(p, "w", encoding="utf-8", newline="\n").write(s)

p = "src/host/remote.ts"
s = io.open(p, encoding="utf-8").read()
s = s.replace("""  view?: string
  sort?: string""",
"""  view?: string
  sort?: string
  staleDays?: number""")
io.open(p, "w", encoding="utf-8", newline="\n").write(s)

# ---------------- client ----------------
p = "src/client/index.js"
s = io.open(p, encoding="utf-8").read()

# focusPlan 是无参方法
s = s.replace("const NO_ARG_METHODS = new Set(['state', 'listDispatches', 'exportJson'])",
              "const NO_ARG_METHODS = new Set(['state', 'listDispatches', 'exportJson', 'focusPlan'])")

# 结构化搜索解析器
anchor = "const QUICK_VIEWS = ["
parser = r"""/**
 * 结构化搜索：一个输入框，普通关键字 + 少量片段。
 *
 *   P0 / P1        紧急度
 *   @张三           负责人
 *   #XT-EXAMPLE-ID     编号
 *   is:overdue / is:changed / is:mine
 *   role:head|testHead|member|none|assist
 *   >7d            超过 7 天没更新
 *
 * 解析在前端完成，仍然走 listTickets 的普通参数，后端不需要查询语言。
 */
function parseQuery(input) {
  const out = { text: '', priority: '', owner: '', role: '', view: '', overdue: false, staleDays: 0 }
  const words = String(input || '').trim().split(/\s+/).filter(Boolean)
  const rest = []
  for (const word of words) {
    const lower = word.toLowerCase()
    if (/^p[0-3]$/.test(lower)) out.priority = lower.toUpperCase()
    else if (word.startsWith('@') && word.length > 1) out.owner = word.slice(1)
    else if (word.startsWith('#') && word.length > 1) rest.push(word.slice(1))
    else if (lower === 'is:overdue') out.overdue = true
    else if (lower === 'is:changed') out.view = 'changed'
    else if (lower === 'is:mine') out.role = 'head'
    else if (lower.startsWith('role:')) out.role = lower.slice(5)
    else if (/^>\d+d$/.test(lower)) out.staleDays = Number(lower.slice(1, -1))
    else rest.push(word)
  }
  out.text = rest.join(' ')
  return out
}

/** 给页面一行「识别成了什么」，让结构化搜索不是黑盒。 */
function describeQuery(parsed) {
  const parts = []
  if (parsed.priority) parts.push(parsed.priority)
  if (parsed.owner) parts.push(`@${parsed.owner}`)
  if (parsed.role) parts.push(`role:${parsed.role}`)
  if (parsed.view === 'changed') parts.push('is:changed')
  if (parsed.overdue) parts.push('is:overdue')
  if (parsed.staleDays) parts.push(`>${parsed.staleDays}d`)
  return parts
}

""" + anchor
assert anchor in s
s = s.replace(anchor, parser, 1)

# refreshTickets 使用解析结果
old = """    const res = await rpc('listTickets', {
      environmentId: environmentId || undefined,
      view: quick === 'all' ? undefined : quick,
      executionStatus: status || undefined,
      query: query.trim() || undefined,
      projectId: projectId || undefined,
      priority: priority || undefined,
      owner: owner || undefined,
      sort,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    })"""
new = """    const parsed = parseQuery(query)
    const res = await rpc('listTickets', {
      environmentId: environmentId || undefined,
      view: quick !== 'all' ? quick : (parsed.view || undefined),
      executionStatus: status || undefined,
      query: parsed.text || undefined,
      projectId: projectId || undefined,
      priority: priority || parsed.priority || undefined,
      owner: owner || parsed.owner || undefined,
      role: parsed.role || undefined,
      onlyOverdue: parsed.overdue || undefined,
      staleDays: parsed.staleDays || undefined,
      sort,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    })"""
assert old in s
s = s.replace(old, new)

# 今日清单状态 + 加载
s = s.replace("""  const [pullId, setPullId] = React.useState('')
  const [hoursFocus, setHoursFocus] = React.useState('')""",
"""  const [pullId, setPullId] = React.useState('')
  const [hoursFocus, setHoursFocus] = React.useState('')
  const [focus, setFocus] = React.useState(null)""")

s = s.replace("""  React.useEffect(() => {
    void refreshState()
  }, [refreshState])""",
"""  const refreshFocus = React.useCallback(async () => {
    const res = await rpc('focusPlan', {})
    if (res.ok) setFocus(res.value)
  }, [rpc])

  React.useEffect(() => {
    void refreshState()
    void refreshFocus()
  }, [refreshFocus, refreshState])""")

# 同步完成后刷新清单
s = s.replace("""    await Promise.all([refreshState(), refreshTickets(), refreshDispatches()])
  }""",
"""    await Promise.all([refreshState(), refreshTickets(), refreshDispatches(), refreshFocus()])
  }""")

# 工具栏识别提示
s = s.replace("""    h('button', { className: 'xt-btn sm ghost', type: 'button', onClick: resetFilters }, tc('reset')),
  )""",
"""    h('button', { className: 'xt-btn sm ghost', type: 'button', onClick: resetFilters }, tc('reset')),
  )

  const parsedHint = describeQuery(parseQuery(query))""")

# chips 行右侧显示识别结果
s = s.replace("""    checked.length
      ? h('span', { className: 'xt-chips-info' }, tc('selectedCount', { n: checked.length }))
      : null,
  )""",
"""    checked.length
      ? h('span', { className: 'xt-chips-info' }, tc('selectedCount', { n: checked.length }))
      : parsedHint.length
        ? h('span', { className: 'xt-chips-info xt-parse-hint' }, `${tc('parseHint')} ${parsedHint.join(' · ')}`)
        : null,
  )

  const focusBand = focus && (focus.items ?? []).length
    ? h('section', { className: 'xt-ai', 'aria-label': tc('focusTitle') },
      h('div', { className: 'xt-ai-head' },
        h('span', { className: 'xt-ai-badge' }, tc('focusTitle')),
        h('strong', null, tc('focusCaption')),
        h('span', { className: 'xt-ai-meta' },
          focus.model === 'rules'
            ? tc('focusRulesHint')
            : `${tc('focusBy')} ${focus.model} · ${shortTime(focus.createdAt)}`)),
      h('div', { className: 'xt-ai-list' },
        (focus.items ?? []).slice(0, 3).map(item => {
          const target = (rows ?? []).find(row => row.ticketId === item.ticketId)
          const identifier = item.identifier || target?.identifier || ''
          const title = item.title || target?.title || ''
          return h('div', { key: item.ticketId, className: 'xt-ai-card' },
            h('span', { className: 'xt-ai-rank' }, String(item.rank)),
            h('div', { className: 'xt-ai-body' },
              h('div', { className: 'xt-ai-id' }, identifier),
              h('div', { className: 'xt-ai-title', title }, title || tc('untitled')),
              h('div', { className: 'xt-ai-why' }, item.reason || '')),
            h('button', {
              className: 'xt-ai-go',
              type: 'button',
              onClick: () => { item.nextAction === 'hours' ? gotoHours(item.ticketId) : setSelectedId(item.ticketId) },
            }, tc(`focusAction_${item.nextAction}`) || tc('nextWatch')))
        })))
    : null""")

# 把清单插到 chips 之前
s = s.replace("""  const ticketsPage = h('div', { className: 'xt-content' },
    strip,
    chips,""",
"""  const ticketsPage = h('div', { className: 'xt-content' },
    strip,
    focusBand,
    chips,""")

io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("client patched")