/**
 * 星图 Agent · 配置中心（v4）
 *
 * 与「静默信号台」同一套纸白 / 墨绿 / 克制的视觉语言。仍然是纯 React 视图，
 * 所有读取与写入继续走宿主 createRpc；不新增或更改任何 Host 协议。
 */

const CFG_SECTIONS = [
  { key: 'env', title: '星图对接', hint: '环境与凭据', icon: 'plug', desc: '管理星图环境与登录凭据。密码只写入宿主凭据服务，不会出现在配置、日志或导出中。' },
  { key: 'scene', title: '场景与工作空间', hint: '映射与规则', icon: 'map', desc: '把星图事项映射到本地工作空间，决定执行会话在哪个目录、用哪个 preset 运行，以及是否自动派发。' },
  { key: 'exec', title: '执行子模型', hint: '模型与并发', icon: 'cpu', desc: '配置执行会话的 Provider、模型、preset、并发与超时；保存后立即用于新建会话。' },
  { key: 'sync', title: '同步与调度', hint: '计划与记录', icon: 'refresh', desc: '查看每日同步计划与最近运行结果，按项目范围手动拉取最新工单。' },
  { key: 'data', title: '数据重置', hint: '导出与清空', icon: 'database', desc: '导出或清空本地业务数据。星图连接、凭据、场景映射与规则会保留。' },
]

const CFG_ICONS = {
  sliders: ['M4 7h9', 'M17 7h3', 'M15 4v6', 'M4 17h4', 'M12 17h8', 'M10 14v6'],
  plug: ['M9 2v6', 'M15 2v6', 'M6 8h12v4a6 6 0 0 1-12 0z', 'M12 18v4'],
  map: ['m9 4-6 2v14l6-2 6 2 6-2V4l-6 2z', 'M9 4v14', 'M15 6v14'],
  cpu: ['M6 6h12v12H6z', 'M9 2v4', 'M15 2v4', 'M9 18v4', 'M15 18v4', 'M2 9h4', 'M2 15h4', 'M18 9h4', 'M18 15h4'],
  refresh: ['M20 12a8 8 0 1 1-2.34-5.66', 'M20 4v5h-5'],
  database: ['M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 3-9 3 4.03 3 9 3z', 'M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5', 'M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3'],
  arrowLeft: ['M19 12H5', 'm12 19-7-7 7-7'],
  arrowRight: ['M5 12h14', 'm13 6 6 6-6 6'],
  download: ['M12 3v12', 'm7 10 5 5 5-5', 'M4 21h16'],
  alert: ['M12 3 2.5 20h19z', 'M12 9v5', 'M12 17.5h.01'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v5', 'M12 7.5h.01'],
  check: ['M20 6 9 17l-5-5'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  plus: ['M12 5v14', 'M5 12h14'],
  edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4z'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v5', 'M14 11v5'],
  shield: ['M12 3 4 6v6c0 5 3.5 7.5 8 9 4.5-1.5 8-4 8-9V6z', 'm9 12 2 2 4-4'],
  lock: ['M6 11h12v9H6z', 'M8 11V8a4 4 0 0 1 8 0v3'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
  activity: ['M3 12h4l3-8 4 16 3-8h4'],
  server: ['M4 4h16v7H4z', 'M4 13h16v7H4z', 'M8 7.5h.01', 'M8 16.5h.01'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  pause: ['M8 5v14', 'M16 5v14'],
  chevronDown: ['m6 9 6 6 6-6'],
  downloadCircle: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v8', 'm9 12 3 3 3-3'],
}

function cfgIcon(h, name, size, extra) {
  const paths = CFG_ICONS[name] || CFG_ICONS.info
  const s = size || 16
  return h('svg', {
    className: `icon xtc-ico${extra ? ' ' + extra : ''}`, viewBox: '0 0 24 24', width: s, height: s,
    fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
  }, paths.map((d, i) => h('path', { key: i, d })))
}

function cfgText(value) {
  return value === undefined || value === null ? '' : String(value)
}

function cfgShortTime(iso) {
  if (!iso) return '—'
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return String(iso)
  const d = new Date(at)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function cfgFileName() {
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  return `xingtu-ticket-export-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`
}

function cfgFailure(error, fallback) {
  const raw = error && typeof error === 'object' && typeof error.message === 'string' ? error.message : String(error ?? fallback ?? '操作失败')
  const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
  let friendly = raw
  if (/args fields do not match the descriptor/.test(raw)) friendly = '页面与宿主的接口参数对不上，通常是插件版本不一致，请刷新页面；仍然失败请重装插件。'
  else if (/gateway\/internal|Cannot read properties/.test(`${code} ${raw}`)) friendly = '宿主调用插件时出错了，插件可能未正确加载，请刷新页面后重试。'
  else if (/unauthorized|401/.test(raw)) friendly = '与宿主的连接未授权，请刷新页面重新登录。'
  else if (/Failed to fetch|network|ECONN/i.test(raw)) friendly = '连接宿主失败，请确认应用仍在运行，然后重试。'
  return code && friendly === raw ? `${friendly}（${code}）` : friendly
}

const CFG_EXEC_KEYS = ['execProvider', 'execModel', 'execAgentPreset', 'defaultAgentPreset', 'maxConcurrent', 'acceptTimeoutMinutes', 'stallMinutes', 'timeoutMinutes']
const CFG_EXEC_LABELS = {
  execProvider: 'Provider', execModel: '执行模型', execAgentPreset: '执行 preset', defaultAgentPreset: '全局默认 preset',
  maxConcurrent: '并发上限', acceptTimeoutMinutes: '接单超时', stallMinutes: '停滞判定', timeoutMinutes: '执行超时',
}

function cfgExecValues(config) {
  const source = config && typeof config === 'object' ? config : {}
  const values = {}
  for (const key of CFG_EXEC_KEYS) values[key] = source[key] === undefined || source[key] === null ? '' : String(source[key])
  return values
}

const CFG_KIND = { item: '编号', module: '模块', version: '版本', project: '项目' }
const CFG_RUN_STATUS = { ok: ['ok', '成功'], failed: ['danger', '失败'], error: ['danger', '失败'], running: ['info', '进行中'], partial: ['warn', '部分完成'] }
const CFG_RUN_KIND = { manual: '手动', daily: '每日', full: '全量' }

export function ConfigView(props) {
  const h = props.h
  const React = props.React
  const rpc = props.rpc
  const setView = props.setView

  const [state, setState] = React.useState(null)
  const [section, setSection] = React.useState(props.initialSection || 'env')
  const [notice, setNotice] = React.useState(null)
  const [loadError, setLoadError] = React.useState('')
  const [busy, setBusy] = React.useState('')
  const [pullScope, setPullScope] = React.useState([])
  const [scopeOpen, setScopeOpen] = React.useState(false)
  const [projects, setProjects] = React.useState([])
  const [projectsStatus, setProjectsStatus] = React.useState('idle')
  const [projectsError, setProjectsError] = React.useState('')

  const [env, setEnv] = React.useState({ name: '', baseUrl: '', account: '', password: '', enabled: true })
  const [envId, setEnvId] = React.useState('')
  const [envErrors, setEnvErrors] = React.useState({})

  const [scene, setScene] = React.useState({ name: '', workspaceId: '', cwd: '', defaultPreset: '', autoDispatch: false })
  const [sceneId, setSceneId] = React.useState('')
  const [sceneOpen, setSceneOpen] = React.useState(false)
  const [sceneErrors, setSceneErrors] = React.useState({})

  const [rulesDraft, setRulesDraft] = React.useState([])
  const [rulesBase, setRulesBase] = React.useState('[]')
  const [rulesError, setRulesError] = React.useState('')
  const [execDraft, setExecDraft] = React.useState(null)
  const [execErrors, setExecErrors] = React.useState({})
  const [armed, setArmed] = React.useState('')
  const [confirmTarget, setConfirmTarget] = React.useState(null)

  const busyRef = React.useRef('')
  const rootRef = React.useRef(null)
  const confirmCancelRef = React.useRef(null)
  const hasLoadedRef = React.useRef(false)
  const envNameRef = React.useRef(null)
  const envFormRef = React.useRef(null)
  const sceneNameRef = React.useRef(null)
  const sceneFormRef = React.useRef(null)
  const projectsLoadedRef = React.useRef(false)
  const projectsRequestRef = React.useRef(false)

  const notify = (tone, text, title) => setNotice({ tone, text, title })
  const failLocal = error => notify('danger', cfgFailure(error), '操作未完成')

  function lock(key) {
    if (busyRef.current) return false
    busyRef.current = key
    setBusy(key)
    return true
  }

  function unlock() {
    busyRef.current = ''
    setBusy('')
  }

  function focusWhenReady(selectors, delay) {
    window.setTimeout(() => {
      for (const selector of selectors) {
        const el = rootRef.current && rootRef.current.querySelector(selector)
        if (el && !el.disabled && typeof el.focus === 'function') { el.focus({ preventScroll: true }); return }
      }
    }, delay || 90)
  }

  function openConfirm(type, id) {
    setConfirmTarget({ type, id })
    window.setTimeout(() => { if (confirmCancelRef.current) confirmCancelRef.current.focus({ preventScroll: true }) }, 45)
  }

  function cancelConfirm() {
    const target = confirmTarget
    setConfirmTarget(null)
    if (target) focusWhenReady([`[data-confirm-key="${target.type}:${target.id}"]`])
  }

  function armReset(mode) {
    setArmed(mode)
    window.setTimeout(() => { if (confirmCancelRef.current) confirmCancelRef.current.focus({ preventScroll: true }) }, 45)
  }

  function cancelArmed() {
    const previous = armed
    setArmed('')
    if (previous) focusWhenReady([`[data-arm="${previous}"]`])
  }

  function focusSoon(ref) {
    window.setTimeout(() => {
      const el = ref.current
      if (!el || typeof el.focus !== 'function') return
      try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) } catch { /* older engines */ }
      el.focus({ preventScroll: true })
    }, 40)
  }

  const refreshState = React.useCallback(async opts => {
    const settings = opts || {}
    let res
    try { res = await rpc('state') } catch (error) { res = { ok: false, error } }
    if (!res || !res.ok) {
      const message = cfgFailure(res && res.error, '读取配置失败')
      if (!hasLoadedRef.current) setLoadError(message)
      else notify('danger', `刷新配置失败：${message}`, '配置未刷新')
      return false
    }
    hasLoadedRef.current = true
    setLoadError('')
    setState(res.value || {})
    if (!settings.keepRules) {
      const mapped = Array.isArray(res.value?.rules) ? res.value.rules.map(r => ({ ruleId: r.ruleId, kind: r.kind, match: r.match, sceneId: r.sceneId })) : []
      setRulesDraft(mapped)
      setRulesBase(JSON.stringify(mapped))
    }
    return true
  }, [rpc])

  const loadProjects = React.useCallback(async (force) => {
    if (projectsRequestRef.current || (projectsLoadedRef.current && force !== true && force !== 'retry')) return
    projectsRequestRef.current = true
    setProjectsStatus('loading')
    setProjectsError('')
    try {
      const res = await rpc('listSyncProjects')
      if (!res || !res.ok) {
        setProjectsStatus('error')
        setProjectsError(cfgFailure(res && res.error, '读取星图项目目录失败'))
        return
      }
      const rows = Array.isArray(res.value?.projects) ? res.value.projects : []
      const next = []
      const seen = new Set()
      for (const item of rows) {
        const name = String(item && item.name != null ? item.name : '').trim()
        if (!name || seen.has(name)) continue
        seen.add(name)
        next.push(name)
      }
      setProjects(next)
      setProjectsStatus('ready')
      projectsLoadedRef.current = true
      setPullScope(prev => prev.filter(name => seen.has(name)))
    } catch (error) {
      setProjectsStatus('error')
      setProjectsError(cfgFailure(error, '读取星图项目目录失败'))
    } finally {
      projectsRequestRef.current = false
    }
  }, [rpc])

  React.useEffect(() => { void refreshState() }, [refreshState])
  React.useEffect(() => {
    setScopeOpen(false)
    if (section === 'sync' || section === 'data') void loadProjects(false)
  }, [section, loadProjects])

  React.useEffect(() => {
    if (!scopeOpen) return undefined
    const onPointer = event => {
      const picker = rootRef.current && rootRef.current.querySelector('.xtc-scope-select.is-open')
      if (picker && !picker.contains(event.target)) setScopeOpen(false)
    }
    const onEscape = event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setScopeOpen(false)
      const trigger = rootRef.current && rootRef.current.querySelector('.xtc-scope-select.is-open [data-scope-toggle]')
      if (trigger && typeof trigger.focus === 'function') trigger.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onEscape, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onEscape, true)
    }
  }, [scopeOpen])

  function resetEnvForm() {
    setEnvId('')
    setEnv({ name: '', baseUrl: '', account: '', password: '', enabled: true })
    setEnvErrors({})
  }

  function clearSceneForm() {
    setSceneId('')
    setScene({ name: '', workspaceId: '', cwd: '', defaultPreset: '', autoDispatch: false })
    setSceneErrors({})
  }

  function startNewEnv() {
    resetEnvForm()
    setNotice(null)
    focusSoon(envNameRef)
  }

  function editEnv(item) {
    setEnvId(item.environmentId)
    setEnv({ name: item.name ?? '', baseUrl: item.baseUrl ?? '', account: item.account ?? '', password: '', enabled: item.enabled !== false })
    setEnvErrors({})
    setNotice(null)
    setConfirmTarget(null)
    focusSoon(envNameRef)
  }

  function startNewScene() {
    clearSceneForm()
    setSceneOpen(true)
    setNotice(null)
    setConfirmTarget(null)
    focusSoon(sceneNameRef)
  }

  function editScene(item) {
    setSceneId(item.sceneId)
    setScene({ name: item.name ?? '', workspaceId: item.workspaceId ?? '', cwd: item.cwd ?? '', defaultPreset: item.defaultPreset ?? '', autoDispatch: item.autoDispatch === true })
    setSceneErrors({})
    setSceneOpen(true)
    setNotice(null)
    setConfirmTarget(null)
    focusSoon(sceneNameRef)
  }

  function closeSceneForm() {
    clearSceneForm()
    setSceneOpen(false)
  }

  async function saveEnv() {
    const editing = envId !== ''
    const draft = { ...env, name: env.name.trim(), baseUrl: env.baseUrl.trim(), account: env.account.trim() }
    const errors = {}
    if (!draft.name) errors.name = '请填写环境名称'
    if (!draft.baseUrl) errors.baseUrl = '请填写星图 API 地址'
    else if (!/^https?:\/\/\S+$/i.test(draft.baseUrl)) errors.baseUrl = '地址需要以 http:// 或 https:// 开头'
    if (!draft.account) errors.account = '请填写登录账号'
    if (!editing && !draft.password) errors.password = '新增环境需要填写密码'
    setEnvErrors(errors)
    if (Object.keys(errors).length) { notify('warn', '请先补全表单中标出的必填项。', '还不能保存'); return }
    if (!lock('env-save')) return
    try {
      const res = await rpc('saveEnvironment', { ...draft, environmentId: envId || undefined })
      if (!res.ok) { failLocal(res.error); return }
      resetEnvForm()
      notify('ok', editing ? '环境已更新；密码留空时沿用原密码。' : '环境已保存；密码保存在凭据服务中，不会出现在配置、日志或导出里。', editing ? '环境已更新' : '环境已接入')
      await refreshState({ keepRules: true })
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function testEnv(environmentId) {
    if (!lock(`env-test:${environmentId}`)) return
    try {
      const res = await rpc('testEnvironment', { environmentId })
      if (!res.ok) { failLocal(res.error); return }
      const result = res.value || {}
      notify(result.ok ? 'ok' : 'warn', result.message || (result.ok ? '已连接星图并完成凭据校验。' : '连接测试未通过，请检查地址、账号与密码。'), result.ok ? '连接测试通过' : '连接测试未通过')
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function deleteEnv(environmentId) {
    if (!lock(`env-delete:${environmentId}`)) return
    try {
      const res = await rpc('deleteEnvironment', { environmentId })
      if (!res.ok) { failLocal(res.error); return }
      if (environmentId === envId) resetEnvForm()
      setConfirmTarget(null)
      notify('ok', '环境已删除；已缓存到本机的工单不会立即丢失，但该环境不再参与后续同步。', '环境已删除')
      await refreshState({ keepRules: true })
      focusWhenReady(['.xtc-toolbar .xtc-btn-soft:not(:disabled)', '.xtc-notice-close'])
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function saveScene() {
    const editing = sceneId !== ''
    const draft = { name: scene.name.trim(), workspaceId: scene.workspaceId.trim(), cwd: scene.cwd.trim(), defaultPreset: scene.defaultPreset.trim(), autoDispatch: scene.autoDispatch === true }
    const errors = {}
    if (!draft.name) errors.name = '请填写场景名称'
    if (!draft.workspaceId && !draft.cwd) errors.target = '工作区 ID 与工作目录至少填写一项'
    if (draft.cwd && !draft.workspaceId && !/^([a-zA-Z]:[\\/]|~[\\/]|\/|\\\\)/.test(draft.cwd)) errors.cwd = '请填写绝对路径（例如 C:/repos/app 或 ~/repos/app）'
    setSceneErrors(errors)
    if (Object.keys(errors).length) { notify('warn', '请先补全场景名称，并绑定工作区 ID 或有效的工作目录。', '还不能保存'); return }
    if (!lock('scene-save')) return
    try {
      const res = await rpc('saveScene', { ...draft, sceneId: sceneId || undefined })
      if (!res.ok) { failLocal(res.error); return }
      if (editing) notify('ok', `「${draft.name}」已更新；新的映射、执行目录与开关从下一次派发开始生效。`, '场景已更新')
      else if (draft.autoDispatch) notify('warn', `「${draft.name}」已加入场景目录，并已开启自动执行：下次同步起该场景的任务会自动派发并走校验，会消耗模型 token。`, '场景已创建，自动执行已开启')
      else notify('ok', `「${draft.name}」已加入场景目录；自动执行默认关闭，只同步与分诊。`, '场景已创建')
      clearSceneForm()
      setSceneOpen(false)
      await refreshState({ keepRules: true })
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function toggleSceneAuto(item) {
    const next = item.autoDispatch !== true
    if (!lock(`scene-auto:${item.sceneId}`)) return
    try {
      const res = await rpc('saveScene', {
        sceneId: item.sceneId, name: item.name, workspaceId: item.workspaceId ?? '', cwd: item.cwd ?? '',
        defaultPreset: item.defaultPreset ?? '', autoDispatch: next,
      })
      if (!res.ok) { failLocal(res.error); return }
      notify(next ? 'warn' : 'ok', next
        ? `已开启「${item.name}」的自动执行：下次同步起该场景的任务会自动派发，同一时间最多跑「并发上限」条，会消耗模型 token。`
        : `已关闭「${item.name}」的自动执行：只同步工单与分诊，不再派发执行会话。`, next ? '自动执行已开启' : '已切回仅分诊')
      await refreshState({ keepRules: true })
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function deleteScene(item) {
    if (!lock(`scene-delete:${item.sceneId}`)) return
    try {
      const res = await rpc('deleteScene', { sceneId: item.sceneId })
      if (!res.ok) { failLocal(res.error); return }
      if (item.sceneId === sceneId) { clearSceneForm(); setSceneOpen(false) }
      setConfirmTarget(null)
      const referenced = rulesDraft.some(r => r.sceneId === item.sceneId)
      if (referenced) {
        setRulesDraft(prev => prev.map(r => r.sceneId === item.sceneId ? { ...r, sceneId: '' } : r))
        setRulesError('')
      }
      notify('ok', referenced
        ? `场景「${item.name}」已删除；关联工单会回到未分配，本地目录与文件不受影响。引用它的映射规则已标为待重新选择，请指定新目标后保存规则。`
        : `场景「${item.name}」已删除；关联工单会回到未分配，本地目录与文件不受影响。`, '场景已删除')
      await refreshState({ keepRules: true })
      focusWhenReady(['.xtc-toolbar .xtc-btn-soft:not(:disabled)', '.xtc-notice-close'])
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  function addRule() {
    setRulesDraft(prev => [...prev, { ruleId: '', kind: 'project', match: '', sceneId: '' }])
    setRulesError('')
  }

  function updateRule(index, patch) {
    setRulesDraft(prev => prev.map((r, i) => i === index ? { ...r, ...patch } : r))
    setRulesError('')
  }

  function removeRule(index) {
    setRulesDraft(prev => prev.filter((_, i) => i !== index))
    setRulesError('')
  }

  async function saveRules() {
    if (!rulesDraft.some(() => true)) { /* an empty list is a valid way to clear every rule */ }
    const invalid = rulesDraft.findIndex(r => !String(r.match ?? '').trim() || !r.sceneId)
    if (invalid >= 0) {
      const reasons = []
      if (!String(rulesDraft[invalid].match ?? '').trim()) reasons.push('填写匹配值')
      if (!rulesDraft[invalid].sceneId) reasons.push('选择目标场景')
      setRulesError(`第 ${invalid + 1} 条规则还不完整：请${reasons.join('，并')}。`)
      notify('warn', `第 ${invalid + 1} 条映射规则尚未填写完整，暂时不能保存。`, '检查映射规则')
      return
    }
    if (!lock('rules')) return
    try {
      const payload = rulesDraft.map(r => ({ ...r, match: r.match.trim() }))
      const res = await rpc('saveRules', { rules: payload })
      if (!res.ok) { failLocal(res.error); return }
      setRulesError('')
      notify('ok', `已保存 ${payload.length} 条映射规则；按列表顺序匹配，命中第一条即生效。`, '映射规则已保存')
      await refreshState()
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  /* Execution-model draft: strings while editing, normalized integers only on save. */
  function updateExec(key, value) {
    const next = { ...(execDraft || cfgExecValues(config)), [key]: value }
    if (key === 'execProvider') {
      // Provider and model are one route. Switching provider picks its first advertised model; blank follows host default.
      const group = value ? execProviders.find(item => item.id === value) : null
      next.execModel = value ? (group && Array.isArray(group.models) && group.models[0] ? String(group.models[0].id) : '') : ''
    }
    setExecDraft(next)
    setNotice(null)
    setExecErrors(prev => {
      const cleared = key === 'execProvider' ? ['execProvider', 'execModel'] : [key]
      if (!cleared.some(name => prev[name])) return prev
      const copy = { ...prev }
      for (const name of cleared) delete copy[name]
      return copy
    })
  }

  async function saveExec() {
    const saved = cfgExecValues(config)
    const draftValues = execDraft || saved
    const draft = {}
    const errors = {}
    for (const key of ['execProvider', 'execModel', 'execAgentPreset', 'defaultAgentPreset']) draft[key] = String(draftValues[key] ?? '').trim()
    const changed = key => String(draftValues[key] ?? '').trim() !== saved[key]
    if (Boolean(draft.execProvider) !== Boolean(draft.execModel)) {
      if (!draft.execProvider) errors.execProvider = '请选择 Provider；或同时清空模型以跟随宿主默认'
      else errors.execModel = '请选择要固定到新会话的执行模型'
    } else if (draft.execProvider && draft.execModel && (changed('execProvider') || changed('execModel'))) {
      const group = execProviders.find(item => item.id === draft.execProvider)
      if (!execution.catalogAvailable) errors.execModel = execution.catalogError || '当前无法读取宿主模型目录，暂时不能切换模型'
      else if (!group) errors.execProvider = '该 Provider 不在宿主当前可用的模型目录中，请重新选择'
      else if (!Array.isArray(group.models) || !group.models.some(item => item.id === draft.execModel)) {
        errors.execModel = group.error ? `该 Provider 当前不可用：${group.error}` : '该模型不在所选 Provider 的当前可用目录中，请重新选择'
      }
    }
    for (const key of ['execAgentPreset', 'defaultAgentPreset']) {
      if (!draft[key] || !changed(key)) continue
      const label = CFG_EXEC_LABELS[key]
      const preset = execPresets.find(item => item.id === draft[key])
      if (!execution.presetsAvailable) errors[key] = execution.presetsError || `当前无法读取宿主 preset 目录，暂时不能更改${label}`
      else if (!preset) errors[key] = `「${draft[key]}」不在宿主当前的 preset 目录中`
      else if (preset.broken) errors[key] = `「${draft[key]}」当前不可用：${preset.broken}`
    }
    const integer = (key, label, unit) => {
      const raw = String(draftValues[key] ?? '').trim()
      const bounds = execution.limits && Array.isArray(execution.limits[key]) ? execution.limits[key] : { maxConcurrent: [1, 8], acceptTimeoutMinutes: [1, 1440], stallMinutes: [1, 1440], timeoutMinutes: [5, 10080] }[key]
      const min = Number(bounds[0]), max = Number(bounds[1])
      if (!/^-?\d+$/.test(raw)) { errors[key] = `${label}需填写整数`; return }
      const value = Number(raw)
      if (!Number.isSafeInteger(value) || value < min || value > max) { errors[key] = `请输入 ${min}–${max} ${unit}之间的整数`; return }
      draft[key] = value
    }
    integer('maxConcurrent', '并发会话上限', '条')
    integer('acceptTimeoutMinutes', '接单超时', '分钟')
    integer('stallMinutes', '停滞判定', '分钟')
    integer('timeoutMinutes', '执行超时', '分钟')
    setExecErrors(errors)
    if (Object.keys(errors).length) {
      notify('warn', `有 ${Object.keys(errors).length} 项运行参数需要修正，修改后再保存；当前生效配置没有改变。`, '检查运行配置')
      focusWhenReady([`[data-exec-key="${Object.keys(errors)[0]}"]`])
      return
    }
    if (!lock('exec-save')) return
    setNotice(null)
    try {
      const payload = {
        execProvider: draft.execProvider, execModel: draft.execModel,
        execAgentPreset: draft.execAgentPreset, defaultAgentPreset: draft.defaultAgentPreset,
        maxConcurrent: draft.maxConcurrent, acceptTimeoutMinutes: draft.acceptTimeoutMinutes,
        stallMinutes: draft.stallMinutes, timeoutMinutes: draft.timeoutMinutes,
      }
      const res = await rpc('saveExecutionConfig', payload)
      if (!res.ok) { failLocal(res.error); return }
      setExecDraft(null)
      setExecErrors({})
      const route = payload.execProvider ? `${payload.execProvider} / ${payload.execModel}` : '跟随宿主默认模型'
      notify('ok', `新会话将使用 ${route}；并发上限 ${payload.maxConcurrent} 条，接单超时 ${payload.acceptTimeoutMinutes} 分钟、停滞判定 ${payload.stallMinutes} 分钟、执行超时 ${payload.timeoutMinutes} 分钟。配置已保存到本插件存储，重启后保留；已在运行的会话不切换模型。`, '运行配置已保存并生效')
      await refreshState({ keepRules: true })
      focusWhenReady(['.xtc-notice-close'])
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function resetExec() {
    if (!lock('exec-reset')) return
    setNotice(null)
    try {
      const res = await rpc('resetExecutionConfig')
      if (!res.ok) { failLocal(res.error); return }
      setExecDraft(null)
      setExecErrors({})
      notify('ok', '已删除本地运行覆盖层，恢复为宿主启动的 Provider、模型、preset、并发与超时设置。cordis.patch.yml 未被改动；新建执行会话将读取恢复后的值。', '已恢复宿主启动配置')
      await refreshState({ keepRules: true })
      focusWhenReady(['.xtc-notice-close'])
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function doResetData() {
    if (!lock('reset')) return
    try {
      const res = await rpc('resetData')
      if (!res.ok) { failLocal(res.error); return }
      const n = Object.values(res.value?.cleared ?? {}).reduce((a, b) => a + (Number(b) || 0), 0)
      setArmed('')
      notify('ok', `已清空本地业务数据（共 ${n} 条记录）；星图连接、凭据、场景映射与规则均已保留。`, '业务数据已清空')
      await refreshState()
      focusWhenReady(['.xtc-notice-close'])
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function doResetAndSync() {
    if (!lock('reset')) return
    try {
      const projectNames = scopeNames.slice()
      const res = await rpc('resetAndSync', { projectNames })
      if (!res.ok) { failLocal(res.error); return }
      const run = res.value?.sync
      setArmed('')
      notify(run?.status === 'ok' ? 'ok' : 'warn', projectNames.length
        ? `已清空本地业务数据，并按「${projectNames.join('、')}」重新拉取：新增 ${run?.added ?? 0} 条，变更 ${run?.changed ?? 0} 条。`
        : `已清空本地业务数据并全量重新拉取：新增 ${run?.added ?? 0} 条，变更 ${run?.changed ?? 0} 条。`, '清空并重新拉取完成')
      await refreshState()
      focusWhenReady(['.xtc-notice-close'])
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function doSync() {
    if (!lock('sync')) return
    try {
      setScopeOpen(false)
      const projectNames = scopeNames.slice()
      const res = await rpc('sync', projectNames.length ? { kind: 'manual', projectNames } : {})
      if (!res.ok) { failLocal(res.error); return }
      const run = res.value || {}
      notify(run.status === 'ok' ? 'ok' : 'warn', `同步${run.status === 'ok' ? '完成' : '部分完成'}${projectNames.length ? `（范围：${projectNames.join('、')}）` : ''}：新增 ${run.added ?? 0}，变更 ${run.changed ?? 0}，关闭 ${run.closed ?? 0}，移除 ${run.removed ?? 0}，失败 ${run.failed ?? 0}。`, run.status === 'ok' ? '同步完成' : '同步部分完成')
      await refreshState()
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  async function doExport() {
    if (!lock('export')) return
    try {
      const res = await rpc('exportJson')
      if (!res.ok) { failLocal(res.error); return }
      const dump = res.value ?? {}
      const rows = Object.entries(dump).filter(([, v]) => Array.isArray(v))
      const summary = rows.map(([k, v]) => `${k} ${v.length} 条`).join('，') || '无业务数据'
      let downloaded = false
      try {
        const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = cfgFileName()
        a.style.display = 'none'
        document.body.appendChild(a)
        a.click()
        a.remove()
        window.setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }, 1500)
        downloaded = true
      } catch { downloaded = false }
      notify(downloaded ? 'ok' : 'warn', `${downloaded ? '已生成并下载 JSON 导出文件' : '已生成导出数据，但浏览器未接受文件下载'}：${summary}。文件不包含密码、Token 或凭据。`, downloaded ? '导出文件已生成' : '导出文件未能下载')
    } catch (error) { failLocal(error) } finally { unlock() }
  }

  const environments = Array.isArray(state?.environments) ? state.environments : []
  const scenes = Array.isArray(state?.scenes) ? state.scenes : []
  const config = state?.config && typeof state.config === 'object' ? state.config : {}
  const execution = state?.execution && typeof state.execution === 'object' ? state.execution : {}
  const execProviders = Array.isArray(execution.providers) ? execution.providers : []
  const execPresets = Array.isArray(execution.presets) ? execution.presets : []
  const runs = Array.isArray(state?.runs) ? state.runs : []
  const schedule = state?.schedule && typeof state.schedule === 'object' ? state.schedule : {}
  const enabledEnvs = environments.filter(item => item.enabled !== false)
  const autoScenes = scenes.filter(item => item.autoDispatch === true)
  const rulesDirty = JSON.stringify(rulesDraft) !== rulesBase
  const scopeNames = Array.isArray(pullScope) ? pullScope.filter(name => typeof name === 'string' && name.trim()) : []
  const active = CFG_SECTIONS.find(item => item.key === section) || CFG_SECTIONS[0]
  const activeIndex = CFG_SECTIONS.indexOf(active)
  const anyBusy = Boolean(busy)

  function noticeHtml() {
    if (!notice) return null
    const title = notice.title || { ok: '已完成', warn: '请留意', danger: '操作未完成', info: '说明' }[notice.tone] || '提示'
    const icon = notice.tone === 'ok' ? 'check' : notice.tone === 'info' ? 'info' : 'alert'
    return h('div', { className: `xtc-notice tone-${notice.tone}`, role: notice.tone === 'danger' ? 'alert' : 'status' },
      h('span', { className: 'xtc-notice-icon', 'aria-hidden': true }, cfgIcon(h, icon, 16)),
      h('div', { className: 'xtc-notice-copy' }, h('strong', null, title), h('p', null, notice.text)),
      h('button', { className: 'xtc-notice-close', type: 'button', 'aria-label': '关闭提示', onClick: () => setNotice(null) }, cfgIcon(h, 'x', 15)))
  }

  function badge(tone, text, icon) {
    return h('span', { className: `xtc-badge tone-${tone}` }, icon ? cfgIcon(h, icon, 12) : null, h('span', null, text))
  }

  function textField(opts) {
    const errorId = opts.error ? `${opts.id}-error` : undefined
    const hintId = opts.hint && !opts.error ? `${opts.id}-hint` : undefined
    return h('label', { className: `xtc-field${opts.error ? ' has-error' : ''}${opts.className ? ' ' + opts.className : ''}`, htmlFor: opts.id },
      h('span', { className: 'xtc-field-label' }, opts.label, opts.required ? h('i', { className: 'xtc-required', 'aria-hidden': true }, '*') : null),
      h('input', {
        id: opts.id, ref: opts.inputRef || undefined, className: 'xtc-input', type: opts.type || 'text', value: opts.value,
        placeholder: opts.placeholder || '', autoComplete: opts.autoComplete || 'off', spellCheck: false,
        'aria-invalid': opts.error ? 'true' : undefined, 'aria-describedby': errorId || hintId || undefined,
        onChange: e => opts.onChange(e.target.value),
      }),
      opts.error ? h('span', { className: 'xtc-field-error', id: errorId, role: 'alert' }, cfgIcon(h, 'alert', 12), opts.error)
        : opts.hint ? h('span', { className: 'xtc-field-hint', id: hintId }, opts.hint) : null)
  }

  function smallSelect(opts) {
    return h('span', { className: `xtc-select-wrap${opts.className ? ' ' + opts.className : ''}` },
      h('select', { className: 'xtc-select', value: opts.value, 'aria-label': opts.label, disabled: opts.disabled || undefined, onChange: e => opts.onChange(e.target.value) },
        opts.options.map(opt => h('option', { key: opt.value, value: opt.value }, opt.label))),
      h('span', { className: 'xtc-select-chevron', 'aria-hidden': true }, cfgIcon(h, 'chevronDown', 14)))
  }

  /* ------------------------------------------------------------------------
     Rail
     ------------------------------------------------------------------------ */

  const connected = enabledEnvs.length > 0
  const rail = h('aside', { className: 'xtc-rail', 'aria-label': '配置分区' },
    h('div', { className: 'xtc-brand' },
      h('span', { className: 'xtc-brand-mark', 'aria-hidden': true }, cfgIcon(h, 'sliders', 19)),
      h('div', { className: 'xtc-brand-copy' }, h('strong', null, '星图 Agent'), h('span', null, '配置中心'))),
    h('div', { className: `xtc-status-card${connected ? '' : ' is-idle'}` },
      h('div', { className: 'xtc-status-top' }, h('span', { className: 'xtc-status-dot', 'aria-hidden': true }), h('span', null, connected ? '已接入星图' : '尚未接入星图')),
      h('strong', { className: 'xtc-status-title' }, connected ? enabledEnvs[0].name : '等待添加环境'),
      h('p', { className: 'xtc-status-sub' }, `${environments.length} 个环境 · ${scenes.length} 个场景`),
      h('div', { className: 'xtc-status-foot' }, cfgIcon(h, autoScenes.length ? 'activity' : 'shield', 13), h('span', null, autoScenes.length ? `${autoScenes.length} 个场景会自动执行` : '自动执行默认关闭，仅同步与分诊'))),
    h('p', { className: 'xtc-rail-label' }, '配置分区'),
    h('nav', { className: 'xtc-nav', 'aria-label': '配置分区导航' }, CFG_SECTIONS.map((item, index) => {
      const on = section === item.key
      return h('button', { key: item.key, type: 'button', className: `xtc-nav-item${on ? ' is-active' : ''}`, 'aria-current': on ? 'page' : undefined, onClick: () => { setSection(item.key); setNotice(null); setArmed(''); setConfirmTarget(null); setRulesError('') } },
        h('span', { className: 'xtc-nav-icon', 'aria-hidden': true }, cfgIcon(h, item.icon, 17)),
        h('span', { className: 'xtc-nav-copy' }, h('strong', null, item.title), h('span', null, `${String(index + 1).padStart(2, '0')} · ${item.hint}`)))
    })),
    h('div', { className: 'xtc-rail-foot' },
      h('button', { type: 'button', className: 'xtc-back', onClick: () => setView('inbox') }, cfgIcon(h, 'arrowLeft', 15), h('span', null, '返回工作台'))))

  /* ------------------------------------------------------------------------
     Environment section
     ------------------------------------------------------------------------ */

  function envSection() {
    const envRows = environments.map(item => {
      const off = item.enabled === false
      const testing = busy === `env-test:${item.environmentId}`
      const deleting = busy === `env-delete:${item.environmentId}`
      const confirming = confirmTarget && confirmTarget.type === 'env' && confirmTarget.id === item.environmentId
      return h('article', { key: item.environmentId, className: `xtc-env-item${off ? ' is-off' : ''}`, 'data-environment-id': item.environmentId },
        h('div', { className: 'xtc-env-head' },
          h('span', { className: 'xtc-env-mark', 'aria-hidden': true }, cfgIcon(h, 'server', 19)),
          h('div', { className: 'xtc-env-titlewrap' },
            h('div', { className: 'xtc-env-titleline' }, h('h3', null, item.name || '未命名环境'),
              badge(off ? 'neutral' : 'ok', off ? '已停用' : '已启用', off ? 'pause' : 'activity'),
              item.passwordConfigured ? badge('info', '凭据已配置', 'shield') : badge('warn', '凭据未配置', 'alert')),
            h('p', { className: 'xtc-env-id mono' }, item.environmentId))),
        h('dl', { className: 'xtc-env-facts' },
          h('div', null, h('dt', null, 'API 地址'), h('dd', { className: 'mono xtc-break', title: item.baseUrl }, item.baseUrl || '—')),
          h('div', null, h('dt', null, '登录账号'), h('dd', null, item.account || '—'))),
        confirming
          ? h('div', { className: 'xtc-confirm-strip', role: 'alertdialog', 'aria-label': '确认删除环境' },
            h('div', { className: 'xtc-confirm-copy' }, h('strong', null, `删除「${item.name}」？`), h('span', null, '删除后该环境不再参与同步；已缓存到本机的工单不会立即丢失，但无法继续更新或派发。')),
            h('div', { className: 'xtc-confirm-actions' },
              h('button', { ref: confirmCancelRef, className: 'xtc-btn xtc-btn-quiet xtc-btn-sm', type: 'button', disabled: Boolean(busy), onClick: cancelConfirm }, '取消'),
              h('button', { className: 'xtc-btn xtc-btn-danger-solid xtc-btn-sm', type: 'button', disabled: Boolean(busy), onClick: () => void deleteEnv(item.environmentId) }, deleting ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'trash', 14), deleting ? '正在删除…' : '确认删除')))
          : h('div', { className: 'xtc-env-foot' },
            h('span', { className: 'xtc-cred-note' }, cfgIcon(h, 'lock', 13), h('span', null, off ? '环境已停用，不参与同步' : '凭据由宿主凭据服务保管')),
            h('div', { className: 'xtc-actions' },
              h('button', { className: 'xtc-btn xtc-btn-secondary xtc-btn-sm', type: 'button', disabled: anyBusy, onClick: () => void testEnv(item.environmentId) }, testing ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'activity', 14), testing ? '测试中…' : '测试连接'),
              h('button', { className: 'xtc-btn xtc-btn-quiet xtc-btn-sm', type: 'button', disabled: anyBusy, onClick: () => editEnv(item) }, cfgIcon(h, 'edit', 14), '编辑'),
              h('button', { className: 'xtc-btn xtc-btn-quiet-danger xtc-btn-sm', type: 'button', disabled: anyBusy, 'data-confirm-key': `env:${item.environmentId}`, onClick: () => openConfirm('env', item.environmentId) }, cfgIcon(h, 'trash', 14), '删除'))))
    })

    const form = h('form', { className: 'xtc-card xtc-form-card', ref: envFormRef, noValidate: true, onSubmit: e => { e.preventDefault(); void saveEnv() } },
      h('header', { className: 'xtc-card-head' },
        h('div', { className: 'xtc-card-title' }, h('h2', null, envId ? '编辑环境' : '新增环境'), h('p', null, envId ? '留空密码表示沿用原凭据，不会回显已保存的密码。' : '密码只写入宿主凭据服务，保存后不再回显。')),
        envId ? badge('info', '正在编辑', 'edit') : null),
      h('div', { className: 'xtc-card-body' },
        h('div', { className: 'xtc-form-grid' },
          textField({ id: 'xtc-env-name', label: '显示名称', required: true, placeholder: '例如：福州星图', value: env.name, error: envErrors.name, inputRef: envNameRef, onChange: v => { setEnv({ ...env, name: v }); if (envErrors.name) setEnvErrors({ ...envErrors, name: '' }) } }),
          textField({ id: 'xtc-env-account', label: '登录账号', required: true, placeholder: '星图登录账号', value: env.account, error: envErrors.account, onChange: v => { setEnv({ ...env, account: v }); if (envErrors.account) setEnvErrors({ ...envErrors, account: '' }) } }),
          textField({ id: 'xtc-env-url', label: 'API 地址', required: true, placeholder: 'http://host:port/path', value: env.baseUrl, error: envErrors.baseUrl, className: 'is-wide', onChange: v => { setEnv({ ...env, baseUrl: v }); if (envErrors.baseUrl) setEnvErrors({ ...envErrors, baseUrl: '' }) } }),
          textField({ id: 'xtc-env-password', label: envId ? '密码（留空表示不修改）' : '登录密码', required: !envId, type: 'password', placeholder: envId ? '••••••••  留空沿用原密码' : '请输入星图登录密码', value: env.password, error: envErrors.password, autoComplete: 'new-password', className: 'is-wide', onChange: v => { setEnv({ ...env, password: v }); if (envErrors.password) setEnvErrors({ ...envErrors, password: '' }) } })),
        h('label', { className: 'xtc-check-row' },
          h('input', { type: 'checkbox', checked: env.enabled !== false, onChange: e => setEnv({ ...env, enabled: e.target.checked }) }),
          h('span', { className: 'xtc-check-copy' }, h('strong', null, '启用该环境'), h('span', null, '停用后不参与同步与派发，已有配置与凭据仍然保留。'))),
        h('div', { className: 'xtc-form-actions' },
          h('button', { className: 'xtc-btn xtc-btn-primary', type: 'submit', disabled: anyBusy }, busy === 'env-save' ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'check', 15), busy === 'env-save' ? '保存中…' : envId ? '保存修改' : '保存环境'),
          envId ? h('button', { className: 'xtc-btn xtc-btn-secondary', type: 'button', disabled: anyBusy, onClick: resetEnvForm }, '取消编辑') : null,
          !envId ? h('span', { className: 'xtc-form-footnote' }, cfgIcon(h, 'shield', 13), '凭据服务加密存储') : null)))

    return h('div', null,
      h('div', { className: 'xtc-toolbar' },
        h('p', { className: 'xtc-toolbar-summary' }, h('strong', null, environments.length), ' 个环境', h('span', { className: 'xtc-toolbar-dot', 'aria-hidden': true }), h('strong', null, enabledEnvs.length), ' 个启用'),
        h('button', { className: 'xtc-btn xtc-btn-soft', type: 'button', disabled: anyBusy || envId !== '', title: envId ? '请先保存或取消当前编辑' : undefined, onClick: startNewEnv }, cfgIcon(h, 'plus', 15), '新增环境')),
      h('div', { className: 'xtc-env-grid' },
        h('section', { className: 'xtc-card xtc-env-card', 'aria-labelledby': 'xtc-env-list-title' },
          h('header', { className: 'xtc-card-head' },
            h('div', { className: 'xtc-card-title' }, h('h2', { id: 'xtc-env-list-title' }, '已配置环境'), h('p', null, '启用中的环境会参与同步；密码状态以宿主凭据服务为准。')),
            h('span', { className: 'xtc-count' }, String(environments.length))),
          h('div', { className: 'xtc-card-body xtc-env-body' },
            environments.length === 0
              ? h('div', { className: 'xtc-empty xtc-empty-card' }, h('span', { className: 'xtc-empty-icon' }, cfgIcon(h, 'plug', 22)), h('strong', null, '还没有星图环境'), h('p', null, '填写新增环境表单并测试连接，工作台才有工单数据源。'))
              : h('div', { className: 'xtc-env-list' }, envRows),
            h('p', { className: 'xtc-soft-note' }, cfgIcon(h, 'lock', 13), '密码仅在保存时提交给宿主凭据服务，之后不会回显，也不会进入日志或导出。'))),
        form))
  }

  /* ------------------------------------------------------------------------
     Scene section
     ------------------------------------------------------------------------ */

  function sceneSection() {
    const sceneRows = scenes.map((item, index) => {
      const on = item.autoDispatch === true
      const pending = busy === `scene-auto:${item.sceneId}`
      const confirming = confirmTarget && confirmTarget.type === 'scene' && confirmTarget.id === item.sceneId
      return h('article', { key: item.sceneId, className: `xtc-scene-item${on ? ' is-auto' : ''}${pending ? ' is-saving' : ''}`, 'data-scene-id': item.sceneId },
        h('div', { className: 'xtc-scene-main' },
          h('span', { className: 'xtc-scene-index mono', 'aria-hidden': true }, String(index + 1).padStart(2, '0')),
          h('div', { className: 'xtc-scene-copy' },
            h('div', { className: 'xtc-scene-titleline' }, h('h3', null, item.name), on ? badge('ok', '自动执行中', 'activity') : null),
            h('p', { className: 'xtc-scene-target', title: item.cwd || item.workspaceId || '' }, cfgIcon(h, item.cwd ? 'folder' : 'map', 14), h('span', { className: 'mono' }, item.cwd || (item.workspaceId ? `工作区 ${item.workspaceId}` : '尚未绑定工作目录'))),
            item.cwd && item.workspaceId ? h('p', { className: 'xtc-scene-wsmeta' }, '工作区 ID：', h('span', { className: 'mono' }, item.workspaceId)) : null),
          h('div', { className: 'xtc-scene-preset' }, h('span', { className: 'xtc-cell-label' }, '默认 preset'), h('span', { className: `xtc-cell-value mono${item.defaultPreset ? '' : ' is-muted'}` }, item.defaultPreset || '跟随全局')),
          h('div', { className: 'xtc-scene-auto' }, h('span', { className: 'xtc-cell-label' }, '自动执行'),
            h('div', { className: 'xtc-auto-control' },
              h('button', { className: `xtc-switch${on ? ' is-on' : ''}${pending ? ' is-busy' : ''}`, type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': `「${item.name}」自动执行`, disabled: anyBusy, onClick: () => void toggleSceneAuto(item) }, h('span', { className: 'xtc-switch-thumb', 'aria-hidden': true })),
              h('span', { className: `xtc-auto-state${on ? ' is-on' : ''}` }, pending ? '保存中…' : on ? '已开启' : '仅分诊'))),
          h('div', { className: 'xtc-scene-actions' },
            h('button', { className: 'xtc-btn xtc-btn-quiet xtc-btn-icon', type: 'button', title: '编辑场景', 'aria-label': `编辑场景「${item.name}」`, disabled: anyBusy, onClick: () => editScene(item) }, cfgIcon(h, 'edit', 15)),
            h('button', { className: 'xtc-btn xtc-btn-quiet-danger xtc-btn-icon', type: 'button', title: '删除场景', 'aria-label': `删除场景「${item.name}」`, disabled: anyBusy, 'data-confirm-key': `scene:${item.sceneId}`, onClick: () => openConfirm('scene', item.sceneId) }, cfgIcon(h, 'trash', 15)))),
        confirming ? h('div', { className: 'xtc-confirm-strip', role: 'alertdialog', 'aria-label': '确认删除场景' },
          h('div', { className: 'xtc-confirm-copy' }, h('strong', null, `删除场景「${item.name}」？`), h('span', null, '关联工单会回到未分配，本地目录与文件不受影响。引用它的映射规则会在草稿中标记为待重新选择，保存规则后生效。')),
          h('div', { className: 'xtc-confirm-actions' },
            h('button', { ref: confirmCancelRef, className: 'xtc-btn xtc-btn-quiet xtc-btn-sm', type: 'button', disabled: Boolean(busy), onClick: cancelConfirm }, '取消'),
            h('button', { className: 'xtc-btn xtc-btn-danger-solid xtc-btn-sm', type: 'button', disabled: Boolean(busy), onClick: () => void deleteScene(item) }, busy === `scene-delete:${item.sceneId}` ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'trash', 14), busy === `scene-delete:${item.sceneId}` ? '正在删除…' : '确认删除'))) : null)
    })

    const sceneForm = sceneOpen ? h('form', { className: 'xtc-card xtc-form-card xtc-scene-form', ref: sceneFormRef, noValidate: true, onSubmit: e => { e.preventDefault(); void saveScene() } },
      h('header', { className: 'xtc-card-head' },
        h('div', { className: 'xtc-card-title' }, h('h2', null, sceneId ? '编辑场景' : '新增场景'), h('p', null, sceneId ? '修改后保存立即生效；正在运行中的会话不受影响。' : '把一类星图事项路由到确定的本地工作目录与执行配置。')),
        sceneId ? badge('info', '正在编辑', 'edit') : badge('neutral', '草稿', 'edit')),
      h('div', { className: 'xtc-card-body' },
        h('div', { className: 'xtc-form-grid' },
          textField({ id: 'xtc-scene-name', label: '场景名称', required: true, placeholder: '例如：福州电子缴费', value: scene.name, error: sceneErrors.name, inputRef: sceneNameRef, onChange: v => { setScene({ ...scene, name: v }); if (sceneErrors.name) setSceneErrors({ ...sceneErrors, name: '' }) } }),
          textField({ id: 'xtc-scene-preset', label: '默认 preset', placeholder: '留空则跟随全局默认 preset', value: scene.defaultPreset, hint: '会话启动时传给 Agent 的默认角色或工作流。', onChange: v => setScene({ ...scene, defaultPreset: v }) }),
          textField({ id: 'xtc-scene-ws', label: '工作区 ID', placeholder: '已有 DSH 工作区时填写', value: scene.workspaceId, error: sceneErrors.target, hint: '与工作目录二选一即可；也可以同时保留。', onChange: v => { setScene({ ...scene, workspaceId: v }); if (sceneErrors.target) setSceneErrors({ ...sceneErrors, target: '' }) } }),
          textField({ id: 'xtc-scene-cwd', label: '或工作目录', placeholder: 'C:/repos/app 或 ~/repos/app', value: scene.cwd, error: sceneErrors.cwd, hint: '本地项目的绝对路径，支持 ~ 表示用户目录。', onChange: v => { setScene({ ...scene, cwd: v }); if (sceneErrors.cwd || sceneErrors.target) setSceneErrors({ ...sceneErrors, cwd: '', target: '' }) } })),
        h('label', { className: `xtc-check-row${scene.autoDispatch ? ' is-armed' : ''}` },
          h('input', { type: 'checkbox', checked: scene.autoDispatch === true, onChange: e => setScene({ ...scene, autoDispatch: e.target.checked }) }),
          h('span', { className: 'xtc-check-copy' }, h('strong', null, '开启自动执行', scene.autoDispatch ? badge('warn', '消耗模型 token', 'alert') : null), h('span', null, '该场景的任务会由后台自动派发执行并走校验。建议先小范围验证，并确认全局派发与并发上限。'))),
        h('div', { className: 'xtc-form-actions' },
          h('button', { className: 'xtc-btn xtc-btn-primary', type: 'submit', disabled: anyBusy }, busy === 'scene-save' ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'check', 15), busy === 'scene-save' ? '保存中…' : sceneId ? '保存修改' : '保存场景'),
          h('button', { className: 'xtc-btn xtc-btn-secondary', type: 'button', disabled: anyBusy, onClick: closeSceneForm }, '取消')))) : null

    const kindOptions = [{ value: 'item', label: '按编号' }, { value: 'module', label: '按模块' }, { value: 'version', label: '按版本' }, { value: 'project', label: '按项目' }]
    const targetOptions = [{ value: '', label: '选择目标场景…' }].concat(scenes.map(s => ({ value: s.sceneId, label: s.name })))
    const rulesHtml = rulesDraft.length === 0
      ? h('div', { className: 'xtc-empty xtc-empty-card xtc-empty-rules' }, h('span', { className: 'xtc-empty-icon' }, cfgIcon(h, 'map', 22)), h('strong', null, '还没有映射规则'), h('p', null, '新增一条规则，把星图项目、模块、版本或事项编号自动路由到目标场景。没有命中规则的任务会进入「未分配」。'))
      : h('div', { className: 'xtc-rules', role: 'list', 'aria-label': '映射规则，按匹配顺序排列' }, rulesDraft.map((rule, index) => {
        const missingMatch = rulesError && !String(rule.match ?? '').trim()
        const missingTarget = rulesError && !rule.sceneId
        return h('div', { key: rule.ruleId || `new-${index}`, className: 'xtc-rule-row', role: 'listitem' },
          h('span', { className: 'xtc-rule-index mono', 'aria-hidden': true }, String(index + 1).padStart(2, '0')),
          smallSelect({ value: rule.kind, label: `第 ${index + 1} 条规则的匹配方式`, disabled: anyBusy, options: kindOptions, className: 'xtc-rule-kind', onChange: value => updateRule(index, { kind: value }) }),
          h('input', { className: `xtc-input xtc-rule-match${missingMatch ? ' is-invalid' : ''}`, value: rule.match, placeholder: `输入${CFG_KIND[rule.kind] || '匹配'}值`, 'aria-label': `第 ${index + 1} 条规则的匹配值`, 'aria-invalid': missingMatch ? 'true' : undefined, disabled: anyBusy, onChange: e => updateRule(index, { match: e.target.value }) }),
          h('span', { className: 'xtc-rule-arrow', 'aria-hidden': true }, cfgIcon(h, 'arrowRight', 15)),
          smallSelect({ value: rule.sceneId, label: `第 ${index + 1} 条规则的目标场景`, disabled: anyBusy, options: targetOptions, className: `xtc-rule-target${missingTarget ? ' is-invalid' : ''}`, onChange: value => updateRule(index, { sceneId: value }) }),
          h('button', { className: 'xtc-btn xtc-btn-quiet-danger xtc-btn-icon xtc-btn-sm', type: 'button', disabled: anyBusy, title: '删除这条规则', 'aria-label': `删除第 ${index + 1} 条规则`, onClick: () => removeRule(index) }, cfgIcon(h, 'x', 15)))
      }))

    return h('div', null,
      h('div', { className: 'xtc-toolbar' },
        h('p', { className: 'xtc-toolbar-summary' }, h('strong', null, scenes.length), ' 个场景', h('span', { className: 'xtc-toolbar-dot', 'aria-hidden': true }), h('strong', null, autoScenes.length), ' 个自动执行'),
        sceneOpen ? null : h('button', { className: 'xtc-btn xtc-btn-soft', type: 'button', disabled: anyBusy, onClick: startNewScene }, cfgIcon(h, 'plus', 15), '新增场景')),
      sceneForm,
      h('section', { className: 'xtc-card xtc-scene-card', 'aria-labelledby': 'xtc-scene-list-title' },
        h('header', { className: 'xtc-card-head xtc-card-head-list' },
          h('div', { className: 'xtc-card-title' }, h('h2', { id: 'xtc-scene-list-title' }, '场景目录'), h('p', null, '自动执行默认关闭：只同步与静默分诊，不消耗 token。开启前建议先小范围验证。')),
          h('span', { className: 'xtc-count' }, String(scenes.length))),
        scenes.length === 0
          ? h('div', { className: 'xtc-card-body' }, h('div', { className: 'xtc-empty xtc-empty-card' }, h('span', { className: 'xtc-empty-icon' }, cfgIcon(h, 'map', 22)), h('strong', null, '尚未配置执行场景'), h('p', null, '新增一个场景并绑定工作目录或工作区。未分配场景的任务可以查看，但不能派单执行。')))
          : h('div', { className: 'xtc-scene-list' }, sceneRows)),
      h('section', { className: 'xtc-card xtc-rules-card', 'aria-labelledby': 'xtc-rules-title' },
        h('header', { className: 'xtc-card-head' },
          h('div', { className: 'xtc-card-title' }, h('h2', { id: 'xtc-rules-title' }, '映射规则'), h('p', null, '按从上到下的顺序匹配，命中第一条即生效；没有命中的任务保持「未分配」。')),
          h('div', { className: 'xtc-head-extras' }, rulesDirty ? h('span', { className: 'xtc-dirty' }, h('i', { 'aria-hidden': true }), '未保存') : null, h('span', { className: 'xtc-count' }, String(rulesDraft.length)))),
        h('div', { className: 'xtc-card-body' },
          rulesHtml,
          rulesError ? h('p', { className: 'xtc-inline-error', role: 'alert' }, cfgIcon(h, 'alert', 14), rulesError) : null,
          h('div', { className: 'xtc-rules-foot' },
            h('span', { className: 'xtc-soft-note' }, cfgIcon(h, rulesDirty ? 'edit' : 'check', 13), rulesDirty ? '规则有更改，保存后才会参与新工单的路由。' : '规则已与宿主配置同步。'),
            h('div', { className: 'xtc-actions' },
              h('button', { className: 'xtc-btn xtc-btn-secondary xtc-btn-sm', type: 'button', disabled: anyBusy, onClick: addRule }, cfgIcon(h, 'plus', 14), '新增规则'),
              h('button', { className: `xtc-btn xtc-btn-sm ${rulesDirty ? 'xtc-btn-primary' : 'xtc-btn-secondary'}`, type: 'button', disabled: anyBusy || !rulesDirty, onClick: () => void saveRules() }, busy === 'rules' ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'check', 14), busy === 'rules' ? '保存中…' : '保存规则'))))))
  }

  /* ------------------------------------------------------------------------
     Execution section — persisted runtime settings for new task sessions
     ------------------------------------------------------------------------ */

  function execSection() {
    const saved = cfgExecValues(config)
    const values = execDraft || saved
    const dirty = execDraft !== null && CFG_EXEC_KEYS.some(key => String(execDraft[key] ?? '').trim() !== saved[key])
    const sourceSaved = execution.source === 'saved'
    const auto = config.autoTrackEnabled !== false
    const fallbackComplex = config.triageFallbackComplex !== false
    const limitsFor = key => Array.isArray(execution.limits && execution.limits[key])
      ? execution.limits[key]
      : { maxConcurrent: [1, 8], acceptTimeoutMinutes: [1, 1440], stallMinutes: [1, 1440], timeoutMinutes: [5, 10080] }[key]

    const errorHtml = (key, dark) => execErrors[key]
      ? h('span', { className: dark ? 'xtc-run-error' : 'xtc-run-threshold-error', id: `xtc-run-${key}-error`, role: 'alert' }, cfgIcon(h, 'alert', 12), h('span', null, execErrors[key]))
      : null
    const describedBy = key => execErrors[key] ? `xtc-run-${key}-error` : undefined

    const providerIds = new Set(execProviders.map(item => item.id))
    const providerOptions = [{ value: '', label: '跟随宿主默认 Provider' }].concat(execProviders.map(item => ({
      value: item.id, label: item.error ? `${item.name || item.id} · 当前不可用` : `${item.name || item.id}${item.name && item.name !== item.id ? ` · ${item.id}` : ''}`,
    })))
    if (saved.execProvider && !providerIds.has(saved.execProvider)) providerOptions.push({ value: saved.execProvider, label: `${saved.execProvider} · 当前配置（目录未列出）` })
    const selectedProvider = execProviders.find(item => item.id === values.execProvider)
    const providerModels = selectedProvider && Array.isArray(selectedProvider.models) ? selectedProvider.models : []
    const modelIds = new Set(providerModels.map(item => item.id))
    let modelOptions
    if (!values.execProvider) modelOptions = [{ value: '', label: '跟随宿主默认模型' }]
    else {
      modelOptions = [{ value: '', label: providerModels.length ? '选择模型…' : '此 Provider 暂无可用模型', disabled: true }].concat(providerModels.map(item => ({
        value: item.id, label: `${item.name || item.id}${item.name && item.name !== item.id ? ` · ${item.id}` : ''}`,
      })))
      if (values.execModel && !modelIds.has(values.execModel)) modelOptions.push({ value: values.execModel, label: `${values.execModel} · 当前配置（目录未列出）` })
    }

    const presetOptions = (value, executable) => {
      const options = [{ value: '', label: executable ? '跟随宿主默认 preset' : '不设置（旧版派发不追加 preset）' }]
      const seen = new Set()
      for (const preset of execPresets) {
        if (!preset || !preset.id || seen.has(preset.id)) continue
        seen.add(preset.id)
        const name = preset.name && preset.name !== preset.id ? `${preset.name} · ${preset.id}` : preset.id
        options.push({ value: preset.id, label: `${name}${preset.isDefault ? ' · 宿主默认' : ''}${preset.broken ? ' · 当前不可用' : ''}`, disabled: Boolean(preset.broken) })
      }
      if (value && !seen.has(value)) options.push({ value, label: `${value} · 当前配置（目录未列出）` })
      return options
    }

    const selectControl = (key, label, value, options, onChange, extraClass, dark) => h('select', {
      id: `xtc-run-${key}`, className: `${dark === false ? 'xtc-input' : 'xtc-run-select'} mono${extraClass ? ' ' + extraClass : ''}`,
      value, disabled: anyBusy || undefined, 'data-exec-key': key,
      'aria-invalid': execErrors[key] ? 'true' : undefined, 'aria-describedby': describedBy(key),
      onChange: event => onChange(event.target.value),
    }, options.map(opt => h('option', { key: opt.value, value: opt.value, disabled: opt.disabled || undefined }, opt.label)))

    const warningRows = []
    if (!execution.catalogAvailable) warningRows.push(execution.catalogError || '无法读取宿主模型目录，当前暂时不能切换模型。')
    for (const provider of execProviders) if (provider.error && provider.id === values.execProvider) warningRows.push(`${provider.name || provider.id}：${provider.error}`)
    if (!execution.presetsAvailable) warningRows.push(execution.presetsError || '无法读取宿主 preset 目录，当前暂时不能切换 preset。')

    const modelField = h('div', { className: `xtc-run-model${execErrors.execModel ? ' has-error' : ''}` },
      h('label', { htmlFor: 'xtc-run-execModel' }, values.execProvider ? '执行模型' : '执行模型 · 跟随宿主默认'),
      h('div', { className: 'xtc-run-model-control' },
        selectControl('execModel', '执行模型', values.execModel, modelOptions, value => updateExec('execModel', value), 'xtc-run-select-lg', true),
        h('span', { className: 'xtc-run-chevron', 'aria-hidden': true }, cfgIcon(h, 'chevronDown', 18))),
      errorHtml('execModel', true))

    const runField = (key, label, control, extraClass) => h('div', { className: `xtc-run-field${execErrors[key] ? ' has-error' : ''}${extraClass ? ' ' + extraClass : ''}` },
      h('label', { className: 'xtc-run-label', htmlFor: `xtc-run-${key}` }, label),
      control, errorHtml(key, true))

    const providerField = runField('execProvider', 'Provider',
      h('div', { className: 'xtc-run-control' },
        selectControl('execProvider', 'Provider', values.execProvider, providerOptions, value => updateExec('execProvider', value)),
        h('span', { className: 'xtc-run-chevron', 'aria-hidden': true }, cfgIcon(h, 'chevronDown', 15))))
    const presetField = runField('execAgentPreset', '执行 preset',
      h('div', { className: 'xtc-run-control' },
        selectControl('execAgentPreset', '执行 preset', values.execAgentPreset, presetOptions(values.execAgentPreset, true), value => updateExec('execAgentPreset', value)),
        h('span', { className: 'xtc-run-chevron', 'aria-hidden': true }, cfgIcon(h, 'chevronDown', 15))))
    const defaultPresetField = runField('defaultAgentPreset', '全局默认 preset',
      h('div', { className: 'xtc-run-control' },
        selectControl('defaultAgentPreset', '全局默认 preset', values.defaultAgentPreset, presetOptions(values.defaultAgentPreset, false), value => updateExec('defaultAgentPreset', value)),
        h('span', { className: 'xtc-run-chevron', 'aria-hidden': true }, cfgIcon(h, 'chevronDown', 15))))
    const concurrencyField = runField('maxConcurrent', '并发会话上限',
      h('div', { className: 'xtc-run-control xtc-run-number' },
        h('input', {
          id: 'xtc-run-maxConcurrent', className: 'xtc-run-input mono', type: 'number', inputMode: 'numeric', min: limitsFor('maxConcurrent')[0], max: limitsFor('maxConcurrent')[1], step: 1,
          value: values.maxConcurrent, disabled: anyBusy || undefined, 'data-exec-key': 'maxConcurrent', 'aria-invalid': execErrors.maxConcurrent ? 'true' : undefined, 'aria-describedby': describedBy('maxConcurrent'),
          onChange: event => updateExec('maxConcurrent', event.target.value),
        }), h('span', { className: 'xtc-run-unit' }, '条')))

    const hero = h('section', { className: 'xtc-card xtc-spec-card xtc-run-card', 'aria-labelledby': 'xtc-exec-title' },
      h('header', { className: 'xtc-spec-head' },
        h('div', { className: 'xtc-spec-title' }, h('span', { className: 'xtc-spec-mark', 'aria-hidden': true }, cfgIcon(h, 'cpu', 19)), h('div', null, h('p', { className: 'xtc-kicker' }, '执行会话'), h('h2', { id: 'xtc-exec-title' }, '运行配置'))),
        h('span', { className: `xtc-on-dark-badge${dirty ? ' is-dirty' : ''}` }, cfgIcon(h, dirty ? 'edit' : 'sliders', 12), dirty ? '有未保存更改' : '可配置')),
      modelField,
      h('div', { className: 'xtc-spec-facts xtc-run-facts' }, providerField, presetField, defaultPresetField, concurrencyField),
      h('p', { className: 'xtc-spec-note' }, cfgIcon(h, 'info', 14), values.execProvider ? '保存后的模型将只固定到新建的执行会话，首个 turn 即生效；已在运行的会话保持原模型，DSH 全局默认模型也不会被修改。' : '当前不指定专用模型，新执行会话跟随 DSH 默认路由；需要专用子模型时选择 Provider 与模型即可。'),
      warningRows.map((text, index) => h('p', { className: 'xtc-run-warning', role: 'status', key: index }, cfgIcon(h, 'alert', 13), h('span', null, text))))

    const policy = h('section', { className: 'xtc-card xtc-policy-card', 'aria-labelledby': 'xtc-policy-title' },
      h('header', { className: 'xtc-card-head' },
        h('div', { className: 'xtc-card-title' }, h('h2', { id: 'xtc-policy-title' }, '派发与兜底'), h('p', null, '决定同步之后自动做什么，以及分诊失败时如何兜底。')),
        badge('neutral', '宿主策略', 'lock')),
      h('div', { className: 'xtc-card-body' },
        h('div', { className: 'xtc-policy-list' },
          h('div', { className: 'xtc-policy-row' },
            h('span', { className: 'xtc-policy-icon', 'aria-hidden': true }, cfgIcon(h, 'activity', 17)),
            h('div', { className: 'xtc-policy-copy' }, h('strong', null, '自动派发执行'), h('p', null, '开启后，符合条件的场景任务会由后台自动创建执行会话并走校验；关闭时仅保留手动单条派发。')),
            badge(auto ? 'ok' : 'warn', auto ? '已开启' : '已关闭', auto ? 'check' : 'pause')),
          h('div', { className: 'xtc-policy-row' },
            h('span', { className: 'xtc-policy-icon', 'aria-hidden': true }, cfgIcon(h, 'shield', 17)),
            h('div', { className: 'xtc-policy-copy' }, h('strong', null, '分诊兜底'), h('p', null, fallbackComplex ? '分诊未得出明确轨道时，保守判为复杂轨并进入只读调研，避免误自动执行。' : '分诊未得出明确轨道时，回退为简单轨并可能被自动执行，请谨慎关闭。')),
            badge(fallbackComplex ? 'info' : 'warn', fallbackComplex ? '保守判复杂轨' : '回退简单轨', fallbackComplex ? 'shield' : 'alert'))),
        h('p', { className: 'xtc-run-policy-note' }, cfgIcon(h, 'lock', 13), '这两项是派发安全策略，本轮仍只读；在宿主插件配置中维护，不会随下方「保存并应用」改变。'),
        !auto ? h('p', { className: 'xtc-inline-warn', role: 'status' }, cfgIcon(h, 'alert', 15), '全局自动派发当前关闭：工作台里的手动单条派发仍然可用；场景抽屉里的自动开关要等全局打开后才会真正调度。') : null))

    const target = (key, label, icon) => {
      const [min, max] = limitsFor(key)
      const invalid = Boolean(execErrors[key])
      return h('div', { className: `xtc-threshold xtc-run-threshold${invalid ? ' has-error' : ''}` },
        h('label', { className: 'xtc-threshold-top', htmlFor: `xtc-run-${key}` }, h('span', { className: 'xtc-threshold-icon', 'aria-hidden': true }, cfgIcon(h, icon, 16)), h('span', null, label)),
        h('div', { className: 'xtc-run-threshold-control' },
          h('input', {
            id: `xtc-run-${key}`, className: 'xtc-run-threshold-input mono', type: 'number', inputMode: 'numeric', min, max, step: 1,
            value: values[key], disabled: anyBusy || undefined, 'data-exec-key': key, 'aria-invalid': invalid ? 'true' : undefined, 'aria-describedby': describedBy(key),
            onChange: event => updateExec(key, event.target.value),
          }), h('span', { className: 'xtc-run-threshold-unit' }, '分钟')),
        errorHtml(key, false))
    }
    const thresholds = h('section', { className: 'xtc-card xtc-threshold-card', 'aria-labelledby': 'xtc-threshold-title' },
      h('header', { className: 'xtc-card-head' }, h('div', { className: 'xtc-card-title' }, h('h2', { id: 'xtc-threshold-title' }, '超时与阈值'), h('p', null, '看门狗据此判断未接单、执行停滞与超时，保护并发位不被长期占用。保存后从下一轮检查开始生效。')), badge('info', '可调节', 'sliders')),
      h('div', { className: 'xtc-card-body xtc-thresholds' },
        target('acceptTimeoutMinutes', '接单超时', 'clock'),
        target('stallMinutes', '停滞判定', 'activity'),
        target('timeoutMinutes', '执行超时', 'shield')))

    const savedAt = execution.updatedAt ? cfgShortTime(execution.updatedAt) : ''
    const barTitle = dirty ? '有尚未保存的更改' : sourceSaved ? '本地运行配置已生效' : '正在使用宿主启动配置'
    const barText = dirty
      ? `下方草稿尚未生效。当前生效的是${sourceSaved ? '上次保存的本地运行配置' : '宿主 cordis.patch.yml 的启动配置'}；点击「保存并应用」后才会切换。`
      : sourceSaved
        ? `保存于 ${savedAt || '本机'}，优先于宿主启动配置并在重启后保留。新建任务会话与派发读取当前值；恢复宿主启动值不会改写 cordis.patch.yml。`
        : '来自宿主 cordis.patch.yml。可在这里保存为插件本地运行配置，立即用于新会话并在重启后保留；分诊与自动派发策略不受影响。'
    const actions = h('div', { className: 'xtc-run-bar-actions' },
      sourceSaved ? h('button', { className: 'xtc-btn xtc-btn-secondary', type: 'button', disabled: anyBusy, 'data-exec-action': 'reset', onClick: () => void resetExec() }, busy === 'exec-reset' ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'refresh', 15), h('span', null, busy === 'exec-reset' ? '恢复中…' : '恢复宿主启动值')) : null,
      h('button', { className: 'xtc-btn xtc-btn-primary', id: 'xtcRunSaveBtn', type: 'button', disabled: anyBusy || !dirty, 'data-exec-action': 'save', onClick: () => void saveExec() },
        busy === 'exec-save' ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'check', 15), h('span', null, busy === 'exec-save' ? '保存并应用…' : '保存并应用')))
    const bar = h('section', { className: `xtc-run-bar${dirty ? ' is-dirty' : ''}`, 'aria-label': '保存运行配置' },
      h('div', { className: 'xtc-run-bar-copy' },
        h('span', { className: 'xtc-run-bar-icon', 'aria-hidden': true }, cfgIcon(h, dirty ? 'edit' : sourceSaved ? 'check' : 'info', 16)),
        h('div', null, h('strong', null, barTitle), h('p', null, barText))),
      actions)

    return h('div', { className: 'xtc-stack xtc-exec-stack' },
      h('div', { className: 'xtc-exec-grid' }, hero, policy),
      thresholds,
      bar)
  }

  /* ------------------------------------------------------------------------
     Project scope picker — one searchable-by-eye list, multi-select, none = all
     ------------------------------------------------------------------------ */

  function scopePicker(options) {
    const { id, dark, hintId } = options
    const open = scopeOpen
    const loading = projectsStatus === 'loading'
    const error = projectsStatus === 'error'
    const ready = projectsStatus === 'ready'
    const selected = scopeNames
    const toggleProject = (name, checked) => {
      if (anyBusy) return
      setPullScope(prev => {
        const current = Array.isArray(prev) ? prev : []
        if (checked) return current.includes(name) ? current : [...current, name]
        return current.filter(item => item !== name)
      })
    }
    const onTriggerKeyDown = event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      if (loading || anyBusy) return
      if (!open) setScopeOpen(true)
      window.setTimeout(() => {
        const menu = rootRef.current && rootRef.current.querySelector('.xtc-scope-select.is-open .xtc-scope-menu')
        if (!menu) return
        const inputs = Array.from(menu.querySelectorAll('[data-scope-option]'))
        const target = event.key === 'ArrowUp' ? inputs[inputs.length - 1] : (inputs.find(input => input.checked) || inputs[0])
        const fallback = menu.querySelector('button:not(:disabled)')
        if (target) target.focus({ preventScroll: true })
        else if (fallback) fallback.focus({ preventScroll: true })
      }, 55)
    }
    const onMenuKeyDown = event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      if (!event.target || typeof event.target.matches !== 'function' || !event.target.matches('[data-scope-option]')) return
      const inputs = Array.from(event.currentTarget.querySelectorAll('[data-scope-option]'))
      if (!inputs.length) return
      const current = inputs.indexOf(event.target)
      let next = current
      if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = inputs.length - 1
      else if (event.key === 'ArrowDown') next = (current + 1) % inputs.length
      else next = (current - 1 + inputs.length) % inputs.length
      event.preventDefault()
      inputs[next].focus({ preventScroll: true })
    }

    let triggerBody
    if (loading) triggerBody = h('span', { className: 'xtc-scope-loading' }, h('span', { className: 'action-spinner', 'aria-hidden': true }), h('span', null, '正在读取项目目录…'))
    else if (selected.length) triggerBody = [
      h('span', { className: 'xtc-scope-count', key: 'count' }, `已选 ${selected.length} 项`),
      h('span', { className: 'xtc-scope-summary', key: 'summary' }, selected.join('、')),
    ]
    else triggerBody = [
      h('span', { className: 'xtc-scope-all', key: 'all' }, '全部项目'),
      h('span', { className: 'xtc-scope-default', key: 'default' }, '默认'),
    ]
    const triggerTitle = selected.length ? selected.join('、') : loading ? '正在读取项目目录' : '全部项目（默认）'
    const trigger = h('button', {
      id, type: 'button', className: 'xtc-scope-trigger', 'data-scope-toggle': 'true',
      disabled: anyBusy || loading || undefined, 'aria-expanded': open ? 'true' : 'false', 'aria-controls': open ? `${id}-menu` : undefined, 'aria-describedby': hintId,
      title: triggerTitle, onClick: () => { if (!anyBusy && !loading) setScopeOpen(prev => !prev) }, onKeyDown: onTriggerKeyDown,
    }, h('span', { className: 'xtc-scope-trigger-copy' }, triggerBody), h('span', { className: `xtc-scope-chevron${open ? ' is-open' : ''}`, 'aria-hidden': true }, cfgIcon(h, 'chevronDown', 16)))

    let menuBody
    if (loading) {
      menuBody = h('div', { className: 'xtc-scope-state', role: 'status' }, h('span', { className: 'action-spinner', 'aria-hidden': true }), h('span', null, '正在读取你在星图参与的项目…'))
    } else if (!projects.length) {
      menuBody = error
        ? h('div', { className: 'xtc-scope-state is-error', role: 'status' },
          h('span', { className: 'xtc-scope-state-icon', 'aria-hidden': true }, cfgIcon(h, 'alert', 18)),
          h('div', null, h('strong', null, '暂时读不到项目目录'), h('p', null, projectsError || '请检查星图连接后重试。'), h('p', { className: 'xtc-scope-state-note' }, '不选项目仍然可以直接同步全部项目。')),
          h('button', { className: 'xtc-scope-retry', type: 'button', disabled: anyBusy || undefined, onClick: () => void loadProjects('retry') }, cfgIcon(h, 'refresh', 13), '重新读取'))
        : h('div', { className: 'xtc-scope-state', role: 'status' },
          h('span', { className: 'xtc-scope-state-icon', 'aria-hidden': true }, cfgIcon(h, 'folder', 18)),
          h('div', null, h('strong', null, '没有可列出的参与项目'), h('p', null, '当前账号的星图项目目录为空。保持不选，仍会按全部项目尝试同步。')))
    } else {
      const optionsHtml = h('div', { className: 'xtc-scope-options' }, projects.map(name => {
        const checked = selected.includes(name)
        return h('label', { className: `xtc-scope-option${checked ? ' is-selected' : ''}`, key: name, title: name, 'data-scope-row': name },
          h('input', { type: 'checkbox', className: 'xtc-scope-check', checked, disabled: anyBusy || undefined, 'data-scope-option': name, onChange: event => toggleProject(name, event.target.checked) }),
          h('span', { className: 'xtc-scope-box', 'aria-hidden': true }, checked ? cfgIcon(h, 'check', 12) : null),
          h('span', { className: 'xtc-scope-option-name' }, name))
      }))
      menuBody = error
        ? h('div', null, h('p', { className: 'xtc-scope-stale', role: 'status' }, cfgIcon(h, 'alert', 13), '刷新项目目录失败，以下为上次读取结果；仍可同步全部。'), optionsHtml)
        : optionsHtml
    }

    const menu = open ? h('div', { className: 'xtc-scope-menu', id: `${id}-menu`, role: 'group', 'aria-label': '选择要同步的项目', onKeyDown: onMenuKeyDown },
      h('div', { className: 'xtc-scope-menu-head' },
        h('span', { className: 'xtc-scope-menu-title' }, cfgIcon(h, 'folder', 13), h('span', null, '选择项目'), ready && projects.length ? h('span', { className: 'xtc-scope-menu-count' }, String(projects.length)) : null),
        selected.length
          ? h('button', { className: 'xtc-scope-clear', type: 'button', disabled: anyBusy || undefined, title: '清空已选项目，恢复默认的全部项目', onClick: () => { if (!anyBusy) setPullScope([]) } }, cfgIcon(h, 'x', 12), h('span', null, '清空 · 全部项目'))
          : h('span', { className: 'xtc-scope-menu-note' }, '不勾选 = 全部项目')),
      menuBody,
      projects.length && !error ? h('div', { className: 'xtc-scope-menu-foot' }, cfgIcon(h, 'info', 12), h('span', null, selected.length ? `已选 ${selected.length} 个；仅作用于下一次${dark ? '手动同步' : '重新拉取'}。` : '未选择任何项目，将同步全部项目。')) : null) : null

    return h('div', {
      className: `xtc-scope-select ${dark ? 'is-dark' : 'is-light'}${open ? ' is-open' : ''}`,
      onBlur: event => { if (open && !(event.relatedTarget && event.currentTarget.contains(event.relatedTarget))) setScopeOpen(false) },
    }, trigger, menu)
  }

  /* ------------------------------------------------------------------------
     Sync section
     ------------------------------------------------------------------------ */

  function syncSection() {
    const enabled = config.dailySyncEnabled !== false
    const memberOn = config.memberCheckEnabled !== false
    const time = config.dailySyncTime || '—'
    const zone = config.timeZone || '—'
    const nextRun = schedule.nextRunAt ? cfgShortTime(schedule.nextRunAt) : (schedule.enabled === false || !enabled ? '未登记' : '由宿主调度器管理')
    const scheduleId = schedule.scheduleId || '尚未登记'

    const scheduleCard = h('section', { className: 'xtc-card xtc-schedule-card', 'aria-labelledby': 'xtc-schedule-title' },
      h('header', { className: 'xtc-card-head' },
        h('div', { className: 'xtc-card-title' }, h('h2', { id: 'xtc-schedule-title' }, '自动同步计划'), h('p', null, '每日定时由宿主调度器执行，插件启动时自动登记。')),
        badge(enabled ? 'ok' : 'warn', enabled ? '每日同步已启用' : '每日同步已关闭', enabled ? 'clock' : 'pause')),
      h('div', { className: 'xtc-card-body' },
        h('div', { className: 'xtc-schedule-hero' },
          h('div', { className: 'xtc-schedule-clock' }, h('strong', { className: 'mono' }, time), h('span', null, zone)),
          h('div', { className: 'xtc-schedule-copy' }, h('strong', null, enabled ? '每天自动拉取一次' : '自动拉取已关闭'), h('p', null, enabled ? '同步新增、变更与关闭事项；自动派发仍受场景开关与全局开关共同约束。' : '不再按计划自动同步，仍可在右侧手动拉取最新工单。'))),
        h('dl', { className: 'xtc-facts-list' },
          h('div', null, h('dt', null, '收录工作成员'), h('dd', null, memberOn ? '已开启' : '已关闭', h('span', { className: 'xtc-fact-note' }, memberOn ? '同步时识别成员角色' : '不额外检测成员角色'))),
          h('div', null, h('dt', null, '下次计划'), h('dd', null, nextRun)),
          h('div', { className: 'is-span' }, h('dt', null, '调度任务'), h('dd', { className: 'mono xtc-break', title: scheduleId }, scheduleId)))))

    const manualCard = h('section', { className: `xtc-card xtc-manual-card${scopeOpen ? ' is-scope-open' : ''}`, 'aria-labelledby': 'xtc-manual-title' },
      h('header', { className: 'xtc-manual-head' },
        h('span', { className: 'xtc-manual-icon', 'aria-hidden': true }, cfgIcon(h, 'refresh', 19)),
        h('div', null, h('p', { className: 'xtc-kicker' }, '按需拉取'), h('h2', { id: 'xtc-manual-title' }, '手动同步'))),
      h('p', { className: 'xtc-manual-desc' }, '立即从星图拉取最新工单。可多选项目缩小范围；不选则默认拉取全部项目。'),
      h('form', { className: 'xtc-manual-form', onSubmit: e => { e.preventDefault(); void doSync() } },
        h('label', { className: 'xtc-dark-label', htmlFor: 'xtc-pull-scope' }, '项目范围'),
        h('div', { className: 'xtc-scope-row' },
          scopePicker({ id: 'xtc-pull-scope', dark: true, hintId: 'xtc-scope-hint' }),
          h('button', { className: 'xtc-btn xtc-dark-cta', type: 'submit', disabled: anyBusy }, cfgIcon(h, 'refresh', 15, busy === 'sync' ? 'is-spinning' : ''), busy === 'sync' ? '同步中…' : '立即同步'))),
      h('p', { className: 'xtc-dark-hint', id: 'xtc-scope-hint' },
        scopeNames.length ? `本次仅同步所选 ${scopeNames.length} 个项目；未勾选其他项目不会拉取。` : projectsStatus === 'loading' ? '未选择项目时默认同步全部项目；正在读取可选项目…' : projectsStatus === 'error' ? '项目目录暂时不可用，可点击选择框重试；不选仍会同步全部项目。' : '未选择任何项目，默认同步全部项目。可多选；选择只作用于下一次手动同步。'))

    const runRows = runs.map(run => {
      const st = CFG_RUN_STATUS[run.status] || ['warn', run.status || '未知']
      const count = (value, danger) => h('td', { className: `num mono${Number(value) ? '' : ' is-zero'}${danger && Number(value) ? ' is-danger' : ''}` }, String(value ?? 0))
      return h('tr', { key: run.runId || `${run.startedAt}-${run.kind}` },
        h('td', { className: 'mono xtc-run-time' }, cfgShortTime(run.startedAt)),
        h('td', null, h('span', { className: 'xtc-run-kind' }, CFG_RUN_KIND[run.kind] || run.kind || '—')),
        h('td', null, badge(st[0], st[1])),
        count(run.added, false), count(run.changed, false), count(run.closed, false), count(run.removed, false), count(run.failed, true))
    })
    const runsCard = h('section', { className: 'xtc-card xtc-table-card', 'aria-labelledby': 'xtc-runs-title' },
      h('header', { className: 'xtc-card-head' }, h('div', { className: 'xtc-card-title' }, h('h2', { id: 'xtc-runs-title' }, '最近同步'), h('p', null, '最近 10 次同步结果，包含每日自动、手动与全量对账。')), h('span', { className: 'xtc-count' }, String(runs.length))),
      runs.length === 0
        ? h('div', { className: 'xtc-card-body' }, h('div', { className: 'xtc-empty xtc-empty-card xtc-empty-runs' }, h('span', { className: 'xtc-empty-icon' }, cfgIcon(h, 'refresh', 22)), h('strong', null, '还没有同步记录'), h('p', null, '点击上方「立即同步」完成第一次拉取，结果会记录在这里。')))
        : h('div', { className: 'xtc-table-wrap' }, h('table', { className: 'xtc-table' },
          h('caption', { className: 'xtc-sr-only' }, '最近同步结果'),
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, '开始时间'), h('th', { scope: 'col' }, '方式'), h('th', { scope: 'col' }, '结果'), h('th', { scope: 'col', className: 'num' }, '新增'), h('th', { scope: 'col', className: 'num' }, '变更'), h('th', { scope: 'col', className: 'num' }, '关闭'), h('th', { scope: 'col', className: 'num' }, '移除'), h('th', { scope: 'col', className: 'num' }, '失败'))),
          h('tbody', null, runRows))))

    return h('div', { className: 'xtc-stack' }, h('div', { className: 'xtc-sync-top' }, scheduleCard, manualCard), runsCard)
  }

  /* ------------------------------------------------------------------------
     Data section
     ------------------------------------------------------------------------ */

  function dataSection() {
    const exportCard = h('section', { className: 'xtc-card xtc-export-card', 'aria-labelledby': 'xtc-export-title' },
      h('div', { className: 'xtc-export-icon', 'aria-hidden': true }, cfgIcon(h, 'downloadCircle', 24)),
      h('div', { className: 'xtc-export-copy' }, h('h2', { id: 'xtc-export-title' }, '导出本地数据'), h('p', null, '把工单、派单、场景、规则、同步记录与审计导出为 JSON，用于留档、迁移或排障。'), h('div', { className: 'xtc-export-tags' }, ['工单', '派单', '场景', '规则', '同步记录', '审计'].map(x => h('span', { key: x }, x)), h('span', { className: 'is-safe' }, cfgIcon(h, 'shield', 12), '不含密码、Token 与凭据'))),
      h('div', { className: 'xtc-export-act' },
        h('span', { className: 'xtc-export-fmt mono' }, 'JSON · UTF-8'),
        h('button', { className: 'xtc-btn xtc-btn-primary', type: 'button', disabled: anyBusy, onClick: () => void doExport() }, busy === 'export' ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'download', 15), busy === 'export' ? '正在打包…' : '导出 JSON')))

    const confirmCopy = armed === 'reset'
      ? { title: '确认清空全部本地业务数据？', text: '工单、任务、派单、方案、工时与审计记录将被清空，此操作不可撤销。环境、凭据、场景与规则会保留。', action: '确认清空' }
      : { title: '确认清空并立即重新拉取？', text: `${scopeNames.length ? `清空后将只重新拉取所选 ${scopeNames.length} 个项目：${scopeNames.join('、')}。` : '清空后将重新拉取全部项目。'}耗时取决于星图数据量，此操作不可撤销。`, action: busy === 'reset' ? '正在清空并拉取…' : '确认清空并拉取' }

    const dangerCard = h('section', { className: 'xtc-card xtc-danger-card', 'aria-labelledby': 'xtc-danger-title' },
      h('header', { className: 'xtc-card-head' },
        h('div', { className: 'xtc-danger-head' }, h('span', { className: 'xtc-danger-icon', 'aria-hidden': true }, cfgIcon(h, 'alert', 19)), h('div', { className: 'xtc-card-title' }, h('h2', { id: 'xtc-danger-title' }, '清空本地业务数据'), h('p', null, '用于重置本地投影或排除同步异常；不会修改星图远端事项。'))),
        badge('danger', '不可撤销', 'alert')),
      h('div', { className: 'xtc-card-body' },
        h('div', { className: 'xtc-impact-grid' },
          h('div', { className: 'xtc-impact is-clear' }, h('p', { className: 'xtc-impact-title' }, cfgIcon(h, 'trash', 14), '会被清空'), h('ul', null, h('li', null, '本地工单投影与同步记录'), h('li', null, '任务、派单、方案与工时'), h('li', null, '审计记录与今日清单'))),
          h('div', { className: 'xtc-impact is-keep' }, h('p', { className: 'xtc-impact-title' }, cfgIcon(h, 'shield', 14), '完整保留'), h('ul', null, h('li', null, '星图连接、账号与凭据'), h('li', null, '场景与工作空间映射'), h('li', null, '映射规则与运行参数')))),
        h('div', { className: 'xtc-scope-field' },
          h('label', { className: 'xtc-field-label', htmlFor: 'xtc-reset-scope' }, '重新拉取范围（仅影响「清空后重新拉取」）'),
          scopePicker({ id: 'xtc-reset-scope', dark: false, hintId: 'xtc-reset-scope-hint' }),
          h('span', { className: 'xtc-field-hint', id: 'xtc-reset-scope-hint' }, scopeNames.length ? `将只重新拉取所选 ${scopeNames.length} 个项目；仅清空不会使用此范围。` : projectsStatus === 'loading' ? '正在读取可选项目；未选择时默认重新拉取全部项目。' : projectsStatus === 'error' ? '项目目录暂时不可用，可点击选择框重试；不选仍按全部项目。' : '未选择任何项目，默认重新拉取全部项目；仅清空不会使用此范围。')),
        armed
          ? h('div', { className: 'xtc-confirm-box', role: 'alertdialog', 'aria-label': '确认危险操作' },
            h('span', { className: 'xtc-confirm-box-icon', 'aria-hidden': true }, cfgIcon(h, 'alert', 19)),
            h('div', { className: 'xtc-confirm-box-copy' }, h('strong', null, confirmCopy.title), h('p', null, confirmCopy.text), armed === 'reset-sync' ? h('p', { className: 'xtc-confirm-scope' }, cfgIcon(h, 'refresh', 13), `重新拉取范围：${scopeNames.length ? scopeNames.join('、') : '全部项目'}`) : null),
            h('div', { className: 'xtc-confirm-actions' },
              h('button', { ref: confirmCancelRef, className: 'xtc-btn xtc-btn-secondary xtc-btn-sm', type: 'button', disabled: anyBusy, onClick: cancelArmed }, '取消'),
              h('button', { className: 'xtc-btn xtc-btn-danger-solid xtc-btn-sm', type: 'button', disabled: anyBusy, onClick: () => void (armed === 'reset' ? doResetData() : doResetAndSync()) }, busy === 'reset' ? h('span', { className: 'action-spinner', 'aria-hidden': true }) : cfgIcon(h, 'trash', 14), busy === 'reset' ? (armed === 'reset' ? '正在清空…' : '正在清空并拉取…') : confirmCopy.action)))
          : h('div', { className: 'xtc-danger-actions' },
            h('p', { className: 'xtc-soft-note' }, cfgIcon(h, 'info', 13), '两个操作都会先要求二次确认，执行前不会写入任何数据。'),
            h('div', { className: 'xtc-actions' },
              h('button', { className: 'xtc-btn xtc-btn-danger', type: 'button', disabled: anyBusy, 'data-arm': 'reset', onClick: () => armReset('reset') }, cfgIcon(h, 'trash', 15), '仅清空业务数据'),
              h('button', { className: 'xtc-btn xtc-btn-danger-solid', type: 'button', disabled: anyBusy, 'data-arm': 'reset-sync', onClick: () => armReset('reset-sync') }, cfgIcon(h, 'refresh', 15), '清空并重新拉取')))))

    const storageNote = h('div', { className: 'xtc-storage-note' },
      h('span', { className: 'xtc-storage-icon', 'aria-hidden': true }, cfgIcon(h, 'database', 16)),
      h('p', null, h('strong', null, '数据在哪里'), h('span', null, '工单与配置保存在插件自有存储域；卸载插件默认保留用户数据，重新安装后可继续使用。导出文件不包含凭据与 Token。')))

    return h('div', { className: 'xtc-stack' }, exportCard, dangerCard, storageNote)
  }

  /* ------------------------------------------------------------------------
     Frame + loading/error states
     ------------------------------------------------------------------------ */

  if (loadError && !state) {
    return h('div', { className: 'xt-root xta-root xtc-root' },
      h('div', { className: 'xtc-state', role: 'alert' },
        h('span', { className: 'xtc-state-icon is-error', 'aria-hidden': true }, cfgIcon(h, 'alert', 26)),
        h('p', { className: 'xtc-kicker' }, '配置中心'),
        h('h1', null, '暂时读不到配置'),
        h('p', { className: 'xtc-state-desc' }, loadError),
        h('div', { className: 'xtc-state-actions' },
          h('button', { className: 'xtc-btn xtc-btn-primary', type: 'button', onClick: () => { setLoadError(''); void refreshState() } }, cfgIcon(h, 'refresh', 15), '重新加载配置'),
          h('button', { className: 'xtc-btn xtc-btn-secondary', type: 'button', onClick: () => setView('inbox') }, cfgIcon(h, 'arrowLeft', 15), '返回工作台'))))
  }

  if (!state) {
    return h('div', { className: 'xt-root xta-root xtc-root' },
      h('div', { className: 'xtc-state', role: 'status', 'aria-live': 'polite' },
        h('span', { className: 'xtc-state-icon', 'aria-hidden': true }, h('span', { className: 'action-spinner' })),
        h('p', { className: 'xtc-kicker' }, '配置中心'),
        h('h1', null, '正在读取配置'),
        h('p', { className: 'xtc-state-desc' }, '正在从宿主载入环境、场景、运行参数与同步记录，请稍候。')))
  }

  const body = section === 'env' ? envSection()
    : section === 'scene' ? sceneSection()
      : section === 'exec' ? execSection()
        : section === 'sync' ? syncSection()
          : dataSection()

  return h('div', { ref: rootRef, className: 'xt-root xta-root xtc-root', 'data-plugin-view': 'config' },
    h('div', { className: 'xtc-shell' }, rail,
      h('main', { className: 'xtc-main' },
        h('div', { className: 'xtc-page' },
          h('header', { className: 'xtc-page-head' },
            h('div', { className: 'xtc-page-heading' },
              h('nav', { className: 'xtc-crumb', 'aria-label': '面包屑' }, h('span', null, '配置中心'), h('span', { className: 'xtc-crumb-sep', 'aria-hidden': true }, '/'), h('span', { className: 'is-current' }, active.title)),
              h('h1', null, active.title),
              h('p', { className: 'xtc-page-desc' }, active.desc)),
            h('span', { className: 'xtc-section-index mono', 'aria-hidden': true }, String(activeIndex + 1).padStart(2, '0'), h('i', null, ` / ${String(CFG_SECTIONS.length).padStart(2, '0')}`))),
          noticeHtml(),
          h('div', { className: 'xtc-content', key: section }, body)))))
}
