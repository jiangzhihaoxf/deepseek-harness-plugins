/**
 * 星图 Agent · 静默信号台（v4）客户端入口。
 *
 * 页面仍然只有两个视图：
 *   1. 工作台（inbox，默认）：由 ./workbench.js 挂载 v4 三栏界面，左「工作空间 + 配置入口」、
 *      中「任务清单 + 筛选」、右「任务详情 / 人工闸门」。所有数据与动作走 createRpc 的真实宿主 RPC。
 *   2. 配置台（config）：保留原有星图对接、场景/工作空间映射、执行子模型、同步与调度、数据重置。
 *
 * v3 的旧决策台及其 Markdown/附件渲染已由新运行时替代并从本文件移除。
 */

import { WorkbenchView } from './workbench.js'
import { ConfigView } from './config-view.js'

const CSS = __CLIENT_CSS__

const PANEL_ID = 'xingtu-ticket'
const SLOT_ID = 'xingtu-ticket'

const TEXT = {
  brand: '星图 Agent',
  subtitle: '静默分诊 · 后台执行',
  inbox: '决策台',
  config: '配置',
  connected: '已连接',
  offline: '未配置环境',
  env: '环境',
  syncNow: '立即同步',
  syncing: '同步中…',
  lastSync: '上次同步',
  nextSync: '下次同步',
  never: '从未',
  emptyNoEnv: '尚未配置星图环境，请先到「配置 → 星图对接」添加环境',
  error: '出了点问题',
  retry: '重试',
  loading: '加载中…',
  save: '保存',
  saved: '已保存',
  confirm: '确认',
  close: '关闭',
  cancel: '取消',
  untitled: '（无标题）',
  unknown: '未分配',
  syncTime: '每日',
  // ==== 配置台 ====
  cfgEnv: '星图对接',
  cfgScene: '场景与工作空间',
  cfgExec: '执行子模型',
  cfgSync: '同步与调度',
  cfgData: '数据重置',
  envName: '显示名',
  envUrl: 'API 地址',
  envAccount: '账号',
  envPassword: '密码',
  envPasswordKeep: '留空表示不修改',
  envEnabled: '启用',
  addEnv: '新增环境',
  editEnv: '编辑',
  deleteEnv: '删除',
  testConn: '测试连接',
  testing: '测试中…',
  passwordSet: '密码已配置',
  passwordUnset: '未配置密码',
  sceneName: '场景名称',
  sceneWorkspace: '工作区 id',
  sceneCwd: '或工作目录',
  scenePreset: '默认 preset',
  addScene: '新增场景',
  saveRules: '保存规则',
  ruleKind: '规则类型',
  ruleMatch: '匹配值',
  ruleScene: '目标场景',
  addRule: '新增规则',
  ruleKindItem: '按编号',
  ruleKindModule: '按模块',
  ruleKindVersion: '按版本',
  ruleKindProject: '按项目',
  execProvider: 'Provider',
  execModel: '模型',
  execAgentPreset: '执行 preset（可选，优先于默认）',
  autoTrack: '自动派发执行',
  autoTrackHint: '关闭后同步只分诊不派会话，需手动触发',
  maxConcurrent: '并发会话上限',
  triageFallback: '分诊兜底判复杂轨',
  syncEnabled: '启用每日同步',
  syncTimeLabel: '每日时间',
  syncZone: '时区',
  memberCheck: '收录工作成员',
  scheduleId: '调度任务',
  recentRuns: '最近同步',
  runKind: '类型',
  runStatus: '结果',
  runAdded: '新增',
  runChanged: '变更',
  runClosed: '关闭',
  runFailed: '失败',
  runAt: '开始时间',
  resetDataTitle: '清空业务数据（保留配置）',
  resetDataHint: '清空活跃工单、派单、任务投影、工时与清单；已归档任务及其方案、人工决定、结果、历史派单和审计只读保留。星图连接、场景映射、映射规则保留。',
  resetDataBtn: '清空业务数据',
  resetAndSyncBtn: '清空后重新拉取',
  resetDone: '已清空 {n} 张表',
  readOnlyConfig: '以下阈值在 cordis.patch.yml 的插件 config 中修改，页面只读展示。',
  storageNote: '数据保存于插件自有存储域；卸载插件默认保留用户数据。',
  exportHint: '导出内容不含凭据与 Token。',
}

function tc(key, params) {
  const template = TEXT[key] ?? key
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (_match, name) => String(params[name] ?? ''))
}

function shortTime(iso) {
  if (!iso) return '—'
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return iso
  const d = new Date(at)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function errorText(error) {
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message
  return String(error)
}

function describeFailure(error) {
  const raw = errorText(error)
  const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
  let friendly = raw
  if (/args fields do not match the descriptor/.test(raw)) {
    friendly = '页面与宿主的接口参数对不上，通常是插件版本不一致，请刷新页面；仍然失败请重装插件。'
  } else if (/gateway\/internal|Cannot read properties/.test(code + raw)) {
    friendly = '宿主调用插件时出错了，插件可能未正确加载，请刷新页面后重试。'
  } else if (/unauthorized|401/.test(raw)) {
    friendly = '与宿主的连接未授权，请刷新页面重新登录。'
  } else if (/Failed to fetch|network|ECONN/i.test(raw)) {
    friendly = '连接宿主失败，请确认应用仍在运行，然后重试。'
  }
  return { friendly, raw, code }
}

const NO_ARG_METHODS = new Set(['state', 'listDispatches', 'exportJson', 'focusPlan', 'listTasks', 'resetData', 'resetExecutionConfig', 'listSyncProjects'])

function createRpc(ctx) {
  let call = undefined
  try {
    const connection = ctx.get('connection')
    const rpc = connection && connection.rpc
    if (rpc && typeof rpc.call === 'function') call = rpc.call.bind(rpc)
  } catch {
    call = undefined
  }
  if (call === undefined) return undefined
  return async (method, args) => {
    const body = NO_ARG_METHODS.has(method) || args === undefined
      ? { args: {} }
      : { args: { request: args } }
    try {
      const result = await call('/api', `xingtuTicket/${method}`, body)
      if (!result || typeof result !== 'object') {
        return { ok: false, error: { code: 'gateway/internal', message: '远端返回了无法识别的结果' } }
      }
      if (result.ok === true) return { ok: true, value: result.value }
      return { ok: false, error: result.error ?? { code: 'gateway/internal', message: '调用失败' } }
    } catch (error) {
      return { ok: false, error: { code: 'gateway/internal', message: errorText(error) } }
    }
  }
}

function LoadFailure(props) {
  const h = props.h
  return h('div', { className: 'xt-root xt-root-simple' },
    h('div', { className: 'xt-empty' },
      h('strong', null, tc('error')),
      h('p', null, props.message ?? ''),
      h('p', { className: 'xt-sub' }, '插件已安装，但页面无法访问宿主 RPC（可能需要刷新页面）。'),
    ),
  )
}

function openSession(ctx, sessionId) {
  try {
    const uiWorkspace = ctx && typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined
    if (uiWorkspace && typeof uiWorkspace.openSession === 'function') {
      uiWorkspace.openSession(sessionId)
      return true
    }
  } catch {
    // 落到下面的提示
  }
  return false
}

// ==== 顶层：inbox / config 两个视图切换 ====

function Root(props) {
  const h = props.h
  const React = props.React
  const rpc = props.rpc
  const ctx = props.ctx

  const [view, setViewState] = React.useState('inbox')
  const [configSection, setConfigSection] = React.useState('env')
  const setView = React.useCallback((next, section) => {
    if (typeof section === 'string' && section) setConfigSection(section)
    setViewState(next)
  }, [])

  const fail = React.useCallback(error => {
    const { friendly, raw, code } = describeFailure(error)
    // 决策台与配置台各自维护自己的提示条，这里只做统一兜底弹窗风格提示。
    // 实际上每个视图内部会用自己的 notice 状态渲染，这里留一个最小实现供 LoadFailure 之外复用。
    void code; void raw
    if (typeof friendly === 'string' && friendly) {
      // no-op：真正的提示在视图内部渲染
    }
  }, [])

  return view === 'inbox'
    ? h(WorkbenchView, { h, React, rpc, ctx, fail, setView, openSession: sid => openSession(ctx, sid) })
    : h(ConfigView, { h, React, rpc, ctx, fail, setView, initialSection: configSection })
}

// ==== 图标：一套线性图标（24 网格、1.7 描边、圆头圆角、currentColor）====
// 页面里不再出现 emoji / 字符图标；新增图标一律加到这张表，保证粗细与圆角一致。
const ICONS = {
  brand: ['M9 4h6l4 8-4 8H9l-4-8z', 'M12 8v4l2 2'],
  layers: ['m12 3 9 5-9 5-9-5z', 'm3 12 9 5 9-5', 'm3 17 9 5 9-5'],
  alert: ['M12 3 2.5 20h19z', 'M12 9v5', 'M12 17.5h.01'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  refresh: ['M20 12a8 8 0 1 1-2.34-5.66', 'M20 4v5h-5'],
  sliders: ['M4 7h9', 'M17 7h3', 'M15 4v6', 'M4 17h4', 'M12 17h8', 'M10 14v6'],
  chevronRight: ['m9 18 6-6-6-6'],
  chevronDown: ['m6 9 6 6 6-6'],
  chevronUp: ['m18 15-6-6-6 6'],
  arrowLeft: ['M19 12H5', 'm12 19-7-7 7-7'],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  check: ['M20 6 9 17l-5-5'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  download: ['M12 3v12', 'm7 10 5 5 5-5', 'M4 21h16'],
  message: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  play: ['m6 3 14 9-14 9z'],
  rotateCcw: ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5'],
  clipboardCheck: ['M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2', 'M9 4h6v4H9z', 'm9 14 2 2 4-4'],
  plug: ['M9 2v6', 'M15 2v6', 'M6 8h12v4a6 6 0 0 1-12 0z', 'M12 18v4'],
  map: ['m9 4-6 2v14l6-2 6 2 6-2V4l-6 2z', 'M9 4v14', 'M15 6v14'],
  cpu: ['M6 6h12v12H6z', 'M9 2v4', 'M15 2v4', 'M9 18v4', 'M15 18v4', 'M2 9h4', 'M2 15h4', 'M18 9h4', 'M18 15h4'],
  database: ['M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z', 'M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5', 'M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3'],
}

function ico(h, name, size) {
  const paths = ICONS[name] ?? ICONS.folder
  const s = size ?? 14
  return h('svg', {
    className: 'xt-ico', viewBox: '0 0 24 24', width: s, height: s,
    fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
  }, paths.map((d, i) => h('path', { key: i, d })))
}

// ==== 侧栏图标 ====

function MiniIcon(props) {
  const h = props.h
  const size = typeof props.size === 'number' ? props.size : 20
  return h('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': true, style: { display: 'block', opacity: props.active ? 1 : 0.85 },
  },
  h('path', { d: 'M9 4h6l4 8-4 8H9l-4-8z' }),
  h('path', { d: 'M12 8.5v4' }),
  h('path', { d: 'M12 15.5h.01' }))
}

// ==== 插件入口 ====

function createPlugin(require) {
  return {
    inject: ['slots', 'connection'],
    apply(ctx) {
      const React = require('react')
      const rpc = createRpc(ctx)

      if (rpc === undefined) {
        const missing = () => React.createElement(LoadFailure, { h: React.createElement, message: 'connection.rpc.call 不可用' })
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => tc('brand') },
          props => React.createElement(MiniIcon, { h: React.createElement, size: props.size, active: props.active }),
        ))
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, missing))
        return
      }

      if (typeof CSS === 'string' && CSS.length > 0) {
        const style = document.createElement('style')
        style.setAttribute('data-plugin', SLOT_ID)
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(() => () => style.remove(), 'xingtu-ticket: styles')
      }

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
        { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => tc('brand') },
        props => React.createElement(MiniIcon, { h: React.createElement, size: props.size, active: props.active }),
      ))

      ctx.slots.inject('main', () => ctx.slots.register(
        { name: 'main', key: PANEL_ID },
        () => React.createElement(Root, { h: React.createElement, React, rpc, ctx }),
      ))
    },
  }
}

window.__ModuleLoader__.load({
  id: 'dsh-xingtu-ticket',
  factory(require) {
    return createPlugin(require)
  },
})
