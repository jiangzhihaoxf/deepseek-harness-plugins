import io

p = "src/client/index.js"
s = io.open(p, encoding="utf-8").read()

# 1) 状态
s = s.replace("""  const [reopenOpen, setReopenOpen] = React.useState(false)
  const [reopenReason, setReopenReason] = React.useState('')""",
"""  const [reopenOpen, setReopenOpen] = React.useState(false)
  const [reopenReason, setReopenReason] = React.useState('')
  // 回写向导：状态/完成率/工时与答复一起预览、一次提交
  const [options, setOptions] = React.useState(null)
  const [statusCode, setStatusCode] = React.useState('')
  const [rate, setRate] = React.useState(ticket.completeRate ?? 0)
  const [hours, setHours] = React.useState('')
  const [wizardPlan, setWizardPlan] = React.useState(null)""")

# 2) 选项加载
s = s.replace("""  React.useEffect(() => {
    setSceneId(ticket.sceneId ?? '')""",
"""  React.useEffect(() => {
    if (tab !== 'reply' || options || !ticket.itemId) return undefined
    let cancelled = false
    void (async () => {
      const res = await rpc('publishOptions', { ticketId: ticket.ticketId })
      if (cancelled || !res.ok) return
      setOptions(res.value)
      setStatusCode(prev => prev || res.value?.suggested?.processStatus || '')
    })()
    return () => { cancelled = true }
  }, [options, rpc, tab, ticket.itemId, ticket.ticketId])

  React.useEffect(() => {
    setSceneId(ticket.sceneId ?? '')""")

# 3) 向导动作
s = s.replace("""  /** 重新打开已完成的工单，必须写原因。 */""",
"""  /** 回写向导：先算预览（状态/完成率/工时/答复），确认后一次提交并回读。 */
  const previewWizard = async () => {
    const operations = {}
    if (draft.trim()) operations.reply = draft.trim()
    if (statusCode) operations.processStatus = statusCode
    operations.completeRate = Number(rate)
    const hourValue = Number(hours)
    if (Number.isFinite(hourValue) && hourValue > 0) operations.hours = hourValue
    setBusy('preview')
    const res = await rpc('publishPreview', { ticketId: ticket.ticketId, operations })
    setBusy('')
    if (!res.ok) {
      fail(res.error)
      return
    }
    setWizardPlan({ operations, plan: res.value })
  }

  const confirmWizard = async () => {
    if (!wizardPlan) return
    setBusy('publish')
    const res = await rpc('publish', { ticketId: ticket.ticketId, operations: wizardPlan.operations, confirm: true })
    setBusy('')
    if (!res.ok) {
      fail(res.error)
      return
    }
    setWizardPlan(null)
    setHours('')
    setNotice({ tone: 'ok', text: tc('publishedToXingtu') })
    await refreshAll()
  }

  /** 重新打开已完成的工单，必须写原因。 */""")

# 4) 答复页签 -> 回写向导
old = """          : tab === 'reply'
            ? h('div', null,
              h('label', { className: 'xt-label', htmlFor: 'xt-draft' }, tc('responseDraft')),
              h('textarea', {
                id: 'xt-draft', className: 'xt-textarea', value: draft,
                onChange: event => setDraft(event.target.value),
              }),
              h('div', { className: 'xt-actions' },
                h('button', { className: 'xt-btn', type: 'button', disabled: busy === 'save', onClick: () => void saveLocal() }, tc('save')),
              ),
              ticket.responses?.length
                ? h('div', { className: 'xt-note' }, ticket.responses.map((line, index) => h('div', { key: index }, line)))
                : null,
              h('div', { className: 'xt-note' }, '草稿只保存在本机；回写星图请用上方「人工处理 → 确认回写」，或派单后由执行会话提交回执。'),
            )"""
new = r"""          : tab === 'reply'
            ? h('div', { className: 'xt-wizard' },
              h('section', { className: 'xt-wizard-step' },
                h('h5', { className: 'xt-section-title' }, tc('wizardStepReply')),
                h('textarea', {
                  id: 'xt-draft', className: 'xt-textarea', value: draft,
                  onChange: event => setDraft(event.target.value),
                }),
                h('div', { className: 'xt-actions' },
                  h('button', { className: 'xt-btn sm', type: 'button', disabled: busy === 'save', onClick: () => void saveLocal() }, tc('save')),
                )),
              h('section', { className: 'xt-wizard-step' },
                h('h5', { className: 'xt-section-title' }, tc('wizardStepStatus')),
                options === null
                  ? h('div', { className: 'xt-sub' }, tc('loading'))
                  : h('div', { className: 'xt-form-row' },
                    h('label', { className: 'xt-form-label', htmlFor: 'xt-status' }, tc('wizardStatus')),
                    h('select', {
                      id: 'xt-status', className: 'xt-select', value: statusCode,
                      onChange: event => setStatusCode(event.target.value),
                    },
                    h('option', { value: '' }, tc('wizardKeepStatus')),
                    (options.statuses ?? []).map(item => h('option', { key: item.code, value: item.code }, `${item.name}（${item.code}）`)))),
                (options?.warnings ?? []).length
                  ? h('div', { className: 'xt-note warn' }, (options.warnings ?? []).join('；'))
                  : null),
              h('section', { className: 'xt-wizard-step' },
                h('h5', { className: 'xt-section-title' }, tc('wizardStepRate')),
                h('div', { className: 'xt-form-row' },
                  h('label', { className: 'xt-form-label', htmlFor: 'xt-rate' }, tc('completeRate')),
                  h('input', {
                    id: 'xt-rate', className: 'xt-input xt-rate-input', type: 'number', min: '0', max: '100', step: '10',
                    value: String(rate),
                    onChange: event => setRate(Math.max(0, Math.min(100, Number(event.target.value) || 0))),
                  }))),
              h('section', { className: 'xt-wizard-step' },
                h('h5', { className: 'xt-section-title' }, tc('wizardStepHours')),
                h('div', { className: 'xt-form-row' },
                  h('label', { className: 'xt-form-label', htmlFor: 'xt-hours' }, tc('colHours')),
                  h('input', {
                    id: 'xt-hours', className: 'xt-input xt-rate-input', type: 'number', min: '0', max: '24', step: '0.5',
                    value: hours, placeholder: '0',
                    onChange: event => setHours(event.target.value),
                  })),
                h('div', { className: 'xt-hint' }, tc('wizardHoursHint'))),
              h('div', { className: 'xt-actions' },
                h('button', { className: 'xt-btn primary sm', type: 'button', disabled: busy === 'preview', onClick: () => void previewWizard() },
                  busy === 'preview' ? tc('syncing') : tc('wizardPreview')),
                wizardPlan
                  ? h('button', { className: 'xt-btn primary sm', type: 'button', disabled: busy === 'publish', onClick: () => void confirmWizard() }, tc('confirmPublish'))
                  : null),
              wizardPlan
                ? h('div', { className: 'xt-note' },
                  h('div', null, `${tc('publishPreview')}：${(wizardPlan.plan?.operations ?? []).join('、')}`),
                  h('ul', { className: 'xt-wizard-plan' },
                    (wizardPlan.plan?.steps ?? []).map((step, index) => h('li', { key: index },
                      h('span', { className: 'xt-mono' }, step.endpoint), ` · ${step.operation}`))),
                  (wizardPlan.plan?.warnings ?? []).length
                    ? h('div', { className: 'xt-note warn' }, (wizardPlan.plan.warnings ?? []).join('；'))
                    : null)
                : null,
              ticket.responses?.length
                ? h('div', { className: 'xt-note' }, ticket.responses.map((line, index) => h('div', { key: index }, line)))
                : null,
            )"""
assert old in s
s = s.replace(old, new)

# 5) 文案
s = s.replace("""  focusAction_auth: '去授权',""",
"""  focusAction_auth: '去授权',
  wizardStepReply: '① 答复',
  wizardStepStatus: '② 状态',
  wizardStepRate: '③ 完成率',
  wizardStepHours: '④ 今日工时',
  wizardStatus: '目标状态',
  wizardKeepStatus: '保持当前状态（不改）',
  wizardHoursHint: '工时按当日整体覆盖提交，会与当日其他记录合并，不会覆盖别的工单。',
  wizardPreview: '预览回写',
  wizardDone: '回写完成并已回读',""")
io.open(p, "w", encoding="utf-8", newline="\n").write(s)

# 6) 样式
p = "src/client/styles.css"
c = io.open(p, encoding="utf-8").read()
c += """

/* 回写向导：四步纵向排布，最后一步统一预览、统一提交。 */
.xt-wizard { display: flex; flex-direction: column; gap: 12px; }
.xt-wizard-step { display: flex; flex-direction: column; gap: 6px; }
.xt-wizard-step + .xt-wizard-step { border-top: 1px dashed var(--xt-border); padding-top: 10px; }
.xt-rate-input { width: 88px; height: 30px; text-align: right; }
.xt-wizard-plan { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 3px; font-size: 11.5px; }
.xt-wizard-plan li { color: var(--xt-sub); word-break: break-all; }
"""
io.open(p, "w", encoding="utf-8", newline="\n").write(c)
print("wizard patched")