/**
 * 把真实组件渲染成静态 HTML，用于肉眼/截图确认视觉效果。
 *
 * 会注入宿主真实的 --dsw-alias-* token（值取自 dsh-client-ui-theme 的
 * body / body[data-ds-dark-theme] 两个块，已把 var() 链解析成最终色值），
 * 因此截图能反映插件在真实主题下的外观。
 *
 * 注意：宿主的 --dsw-alias-brand-primary 是「反差色」而不是品牌色 ——
 * 浅色主题是 #0f1115（近黑）、深色主题是 #f9fafb（近白）。
 * 以前这里塞的是理想的 #3f7fbf，预览于是比真实页面好看，掩盖了这个问题；
 * 不要再改回「好看的颜色」，否则预览又会骗人。
 *
 * 用法：node scripts/preview.mjs . [输出目录]
 */
import path from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] ?? '.')
const outDir = path.resolve(process.argv[3] ?? path.join(root, '.preview'))
const css = await readFile(path.join(root, 'src/client/styles.css'), 'utf8')

// 宿主真实 token 值。PREVIEW_DARK=1 时用暗色主题的那一套，验证 token 在双主题下都成立。
const DARK = process.env.PREVIEW_DARK === '1'

const HOST_TOKENS = DARK ? {
  '--dsw-alias-bg-base': '#151517',
  '--dsw-alias-bg-layer-1': '#232324',
  '--dsw-alias-bg-layer-2': '#2c2c2e',
  '--dsw-alias-bg-overlay': '#61666b',
  '--dsw-alias-label-primary': '#f9fafb',
  '--dsw-alias-label-secondary': '#cfd3d6',
  '--dsw-alias-border-l1': '#ffffff0f',
  '--dsw-alias-border-l2': '#ffffff1f',
  '--dsw-alias-brand-primary': '#f9fafb',
  '--dsw-alias-state-success-primary': '#22c55e',
  '--dsw-alias-state-warn-primary': '#f59e0b',
  '--dsw-alias-state-error-primary': '#f25a5a',
  '--dsw-alias-state-idle-primary': '#545557',
  '--dsw-specific-sidebar-fill': '#1b1b1c',
  '--font-sans': 'Inter, "Segoe UI", system-ui, sans-serif',
} : {
  '--dsw-alias-bg-base': '#ffffff',
  '--dsw-alias-bg-layer-1': '#ffffff',
  '--dsw-alias-bg-layer-2': '#ffffff',
  '--dsw-alias-bg-overlay': '#e9ecf2',
  '--dsw-alias-label-primary': '#0f1115',
  '--dsw-alias-label-secondary': '#61666b',
  '--dsw-alias-border-l1': '#0000000a',
  '--dsw-alias-border-l2': '#0000001a',
  '--dsw-alias-brand-primary': '#0f1115',
  '--dsw-alias-state-success-primary': '#22c55e',
  '--dsw-alias-state-warn-primary': '#f59e0b',
  '--dsw-alias-state-error-primary': '#ec1313',
  '--dsw-alias-state-idle-primary': '#d4d4d4',
  '--dsw-specific-sidebar-fill': '#f9fafb',
  '--font-sans': 'Inter, "Segoe UI", system-ui, sans-serif',
}

// ---- 极简 React 替身 ----
const hookStores = new Map()
let stateStore = new Map()
let hookSlot = 0
const effects = []

function componentElement(fn, props) { return { __fn: fn, props: props ?? {} } }

const H = (type, props, ...children) => {
  if (typeof type === 'function') {
    const merged = { ...(props ?? {}) }
    if (children.length) merged.children = children.length === 1 ? children[0] : children
    return componentElement(type, merged)
  }
  const merged = { ...(props ?? {}) }
  if (children.length) merged.children = children.length === 1 ? children[0] : children
  return { type, props: merged }
}

const ReactStandIn = {
  createElement: H,
  Fragment: function Fragment() {},
  useState(initial) {
    const key = hookSlot++
    const store = stateStore
    if (!store.has(key)) store.set(key, typeof initial === 'function' ? initial() : initial)
    return [store.get(key), next => store.set(key, typeof next === 'function' ? next(store.get(key)) : next)]
  },
  useEffect(cb) { effects.push(cb) },
  useMemo(fn) { return fn() },
  useCallback(fn) { return fn },
  useRef(v) { return { current: v } },
}

// ---- 数据来源：REAL_DATA 指向真实同步导出的 JSON 时优先用它 ----
const REAL = process.env.REAL_DATA ? JSON.parse(await readFile(process.env.REAL_DATA, 'utf8')) : null

// ---- 伪数据 ----
const DAY = 24 * 60 * 60 * 1000
// 用真实当前时间：卡片上的「今天 / 昨天 / N 天前」按真实时钟算，预览才和线上一致。
const now = Date.now()
const iso = offsetHours => new Date(now - offsetHours * 3600 * 1000).toISOString()

const tickets = [
  { ticketId: 't1', identifier: 'XT-20261209-001', projectName: '缴费平台', title: '缴费平台 支付回调偶发超时', sceneId: 's1', sceneName: '支付异常', localPriority: 'P0', remotePriority: '高', executionStatus: '异常', remoteProcessStatus: '处理中', assignee: '张伟', createdAt: iso(26), updatedAt: iso(2), overdue: true, responseDraft: '已定位到回调重试窗口过短…' },
  { ticketId: 't2', identifier: 'XT-20261209-002', projectName: '数币专区', title: '数币专区 对账单缺少渠道字段', sceneId: 's2', sceneName: '数据核对', localPriority: 'P1', remotePriority: '中', executionStatus: '执行中', remoteProcessStatus: '处理中', projectName: '数币专区', assignee: '李娜', createdAt: iso(20), updatedAt: iso(1), overdue: false, responseDraft: '' },
  { ticketId: 't3', identifier: 'XT-20261208-018', projectName: '山东分平台', title: '山东分平台 登录态偶发失效', sceneId: 's3', sceneName: '登录鉴权', localPriority: 'P1', remotePriority: '中', executionStatus: '待验收', remoteProcessStatus: '待确认', projectName: '山东分平台', assignee: '王强', createdAt: iso(30), updatedAt: iso(5), overdue: false, responseDraft: '已补充日志埋点并回归验证。' },
  { ticketId: 't4', identifier: 'XT-20261208-011', projectName: 'xdpod-gateway', title: 'xdpod-gateway 限流阈值调整', sceneId: 's1', sceneName: '性能容量', localPriority: 'P2', remotePriority: '低', executionStatus: '已完成', remoteProcessStatus: '已关闭', projectName: 'xdpod-gateway', assignee: '陈晨', createdAt: iso(52), updatedAt: iso(9), overdue: false, responseDraft: '阈值已调整并观察 24 小时。' },
  { ticketId: 't5', identifier: 'XT-20261207-044', projectName: '加油结算系统', title: '加油结算系统 发票号码重复', sceneId: 's2', sceneName: '数据核对', localPriority: 'P0', remotePriority: '高', executionStatus: '待授权', remoteProcessStatus: '待处理', projectName: '加油结算系统', assignee: '赵敏', createdAt: iso(60), updatedAt: iso(12), overdue: true, responseDraft: '' },
  { ticketId: 't6', identifier: 'XT-20261207-039', projectName: '昆明城市大脑', title: '昆明城市大脑 指标口径对齐', sceneId: 's3', sceneName: '指标口径', localPriority: 'P2', remotePriority: '中', executionStatus: '待派单', remoteProcessStatus: '待处理', projectName: '昆明城市大脑', assignee: '—', createdAt: iso(66), updatedAt: iso(16), overdue: false, responseDraft: '' },
]

// 这份 state 必须与宿主 remote.ts 的 state() 返回值同构，
// 否则预览里会出现 undefined（假数据缺字段），看起来像页面 bug。
const state = {
  environments: [
    { environmentId: 'e1', name: '生产环境', baseUrl: 'https://xingtu.internal/api', account: 'svc_ticket', credentialRef: 'cred-e1', enabled: true, passwordConfigured: true, createdAt: iso(200), updatedAt: iso(30) },
    { environmentId: 'e2', name: '测试环境', baseUrl: 'http://xingtu.test/api', account: 'qa_ticket', credentialRef: 'cred-e2', enabled: false, passwordConfigured: false, createdAt: iso(180), updatedAt: iso(60) },
  ],
  scenes: [
    { sceneId: 's1', name: '支付异常', workspaceId: 'ws-pay', cwd: '~/repos/fuzhou-pay', defaultPreset: 'xingtu-ticket-agent', autoDispatch: true, createdAt: iso(150), updatedAt: iso(3) },
    { sceneId: 's2', name: '数据核对', workspaceId: 'ws-data', cwd: '~/repos/data-check', defaultPreset: '', autoDispatch: false, createdAt: iso(140), updatedAt: iso(9) },
    { sceneId: 's3', name: '登录鉴权', workspaceId: '', cwd: '~/repos/auth-svc', defaultPreset: 'xingtu-ticket-agent', autoDispatch: false, createdAt: iso(120), updatedAt: iso(20) },
  ],
  rules: [
    { ruleId: 'rule-1', kind: 'project', match: '福州电子缴费', sceneId: 's1', position: 0 },
    { ruleId: 'rule-2', kind: 'module', match: '出行码', sceneId: 's2', position: 1 },
  ],
  runs: [
    { runId: 'r1', environmentId: 'e1', kind: 'daily', status: 'ok', startedAt: iso(3.1), finishedAt: iso(3), added: 12, changed: 3, closed: 1, failed: 0, errors: [], memberCheck: 'ok' },
    { runId: 'r2', environmentId: 'e1', kind: 'manual', status: 'partial', startedAt: iso(27.2), finishedAt: iso(27), added: 9, changed: 0, closed: 0, failed: 2, errors: ['成员校验接口超时，已降级'], memberCheck: 'unavailable' },
  ],
  syncing: false,
  config: {
    dailySyncEnabled: true, dailySyncTime: '05:00', timeZone: 'Asia/Shanghai',
    memberCheckEnabled: true, defaultAgentPreset: 'xingtu-ticket-agent',
    acceptTimeoutMinutes: 30, stallMinutes: 10, timeoutMinutes: 180,
    autoTrackEnabled: true, maxConcurrent: 3, triageFallbackComplex: true,
    projectSceneMap: { '福州电子缴费': 's1' },
    execProvider: 'xdpool-gateway-company', execModel: 'deepseek-v4.1-flash', execAgentPreset: '',
  },
  schedule: { scheduleId: 'schedule-a3f2b925', enabled: true, nextRunAt: iso(-8) },
  uploadSupported: false,
}

const stats = {
  total: 17, done: 11, remoteClosed: 4, rate: 65, overdue: 2, hours: 28.4, avgDays: 2.6,
  byStatus: { '待派单': 2, '执行中': 4, '待验收': 3, '已完成': 11, '异常': 1 },
  projects: [
    { name: '缴费平台', total: 5, done: 3, rate: 60, abnormal: 1, hours: 9.5 },
    { name: '数币专区', total: 4, done: 3, rate: 75, abnormal: 0, hours: 7.2 },
    { name: '山东分平台', total: 3, done: 2, rate: 67, abnormal: 0, hours: 5.1 },
    { name: 'xdpod-gateway', total: 3, done: 2, rate: 67, abnormal: 0, hours: 4.0 },
    { name: '昆明城市大脑', total: 2, done: 1, rate: 50, abnormal: 0, hours: 2.6 },
  ],
}

const dispatches = [
  { dispatchId: 'd1', ticketId: 't1', sessionId: 'sess-1', attemptNo: 1, status: 'running', agentPreset: 'xingtu-ticket-agent', createdAt: iso(2), startedAt: iso(1.5), heartbeatAt: iso(0.2) },
  { dispatchId: 'd2', identifier: 'XT-20261208-018', projectName: '山东分平台', ticketTitle: '山东分平台 登录态偶发失效', sessionId: 'sess-2', attemptNo: 1, status: 'awaiting_review', agentPreset: 'xingtu-ticket-agent', createdAt: iso(5), startedAt: iso(4), heartbeatAt: iso(1) },
  { dispatchId: 'd3', identifier: 'XT-20261207-044', projectName: '加油结算系统', ticketTitle: '加油结算系统 发票号码重复', sessionId: 'sess-3', attemptNo: 2, status: 'failed', watchdogLevel: 'stall', agentPreset: 'xingtu-ticket-agent', createdAt: iso(12), startedAt: iso(11), heartbeatAt: iso(6) },
]

// v3 决策台：Task 只是投影，卡片上的标题/类型/优先级/时间来自关联的 Ticket。
const V3_TICKETS = [
  {
    ticketId: 'tk1', identifier: 'XT-EXAMPLE-ID', title: '【需求】福码打开默认亮度 80%；右上角增加亮度调节',
    type: '需求', localPriority: 'P1', projectName: '福州电子缴费', moduleName: '出行码-乘车码', versionName: '2026Q4 迭代 3',
    processStatus: '待开始', completeRate: 45, creator: '张恒', head: 'EXAMPLE-PLACEHOLDER', headName: 'EXAMPLE-PLACEHOLDER', testHead: '张恒',
    myRole: 'development', remoteHours: 1.5, createTime: iso(72), updatedAt: iso(0.5),
    members: ['张恒', 'EXAMPLE-PLACEHOLDER', '林晓'], severity: '一般', plannedStartAt: iso(60), plannedEndAt: iso(-2),
    detail: '一、背景\n乘车码页面打开时默认亮度偏低，老年用户反馈看不清二维码，安检口扫码失败率高。\n\n二、需求\n1. 打开乘车码页面时默认亮度调到 80%；\n2. 右上角增加亮度调节滑块，用户可自行调整，并记住本地设置；\n3. 退出页面时恢复系统亮度。\n\n三、验收\n- 冷启动进入页面亮度为 80%；\n- 调节后重进页面保持上次设置；\n- 退出后系统亮度恢复原值。',
  },
  { ticketId: 'tk2', identifier: 'XT-EXAMPLE-ID', title: '【缺陷】泉城通扫码乘车偶发重复扣款', type: '缺陷', localPriority: 'P0', projectName: '泉城通', updatedAt: iso(72) },
  { ticketId: 'tk3', identifier: 'XT-EXAMPLE-ID', title: '【数据查询】查询朴美玉交通钱包充值记录和消费记录', type: '数据查询', localPriority: 'P2', projectName: '福州电子缴费', updatedAt: iso(1.5) },
  { ticketId: 'tk4', identifier: 'XT-EXAMPLE-ID', title: '【需求】删除代码中外部域名的注释字段', type: '需求', localPriority: 'P2', projectName: '莆田惠民宝二期', updatedAt: iso(26) },
  { ticketId: 'tk5', identifier: 'XT-EXAMPLE-ID', title: '支付宝免密代扣 · 签约与扣款流程改造', type: '需求', localPriority: 'P0', projectName: '福州电子缴费', updatedAt: iso(2) },
  { ticketId: 'tk6', identifier: 'XT-EXAMPLE-ID', title: '【需求】联票延期计划 · 退票补偿逻辑', type: '需求', localPriority: 'P1', projectName: '莆田惠民宝二期', updatedAt: iso(30) },
  { ticketId: 'tk7', identifier: 'XT-EXAMPLE-ID', title: '周会 · 评审记录整理', type: '需求', localPriority: 'P3', projectName: '内部', updatedAt: iso(50) },
  { ticketId: 'tk8', identifier: 'XT-EXAMPLE-ID', title: '【需求】缴费平台账单导出支持按月筛选', type: '需求', localPriority: 'P2', projectName: '福州电子缴费', updatedAt: iso(6) },
  { ticketId: 'tk9', identifier: 'XT-EXAMPLE-ID', title: '【问题答复】生产数据排查', type: '需求', localPriority: 'P1', projectName: '福建广电缴费系统（新）', updatedAt: iso(48), remoteClosed: true, closeStatus: 1 },
]

const V3_TASKS = [
  { taskId: 'ta1', ticketId: 'tk1', identifier: 'XT-EXAMPLE-ID', projectName: '福州电子缴费', track: 'COMPLEX_PLAN', status: 'WAIT_PLAN', sceneId: 's1', planMarkdown: '## 改造步骤\n\n1. 在 `theme.ts` 增加 `DEFAULT_BRIGHTNESS = 0.8`；\n2. `useBrightness` 读取本地缓存，无缓存则用 0.8；\n3. 右上角挂载 `BrightnessSlider`。\n\n## 风险\n\n- 旧用户无缓存，首次回落到 0.8。', resultSummary: '', sessionId: '', dispatchId: '', triageReason: '跨文件改造', createdAt: iso(3), updatedAt: iso(0.5) },
  { taskId: 'ta2', ticketId: 'tk2', identifier: 'XT-EXAMPLE-ID', projectName: '泉城通', track: 'COMPLEX_PLAN', status: 'WAIT_PLAN', sceneId: '', planMarkdown: '## 方案\n\n定位重复扣款的幂等键缺失。', resultSummary: '', sessionId: '', dispatchId: '', triageReason: '缺陷复盘需要方案', createdAt: iso(80), updatedAt: iso(72) },
  { taskId: 'ta3', ticketId: 'tk3', identifier: 'XT-EXAMPLE-ID', projectName: '福州电子缴费', track: 'SIMPLE_AUTO', status: 'WAIT_REVIEW', sceneId: 's2', planMarkdown: '', resultSummary: '已导出充值 3 笔、消费 2 笔，合计差额 0。', sessionId: 'sess-a1', dispatchId: 'dsp-a1', triageReason: '单次查询', createdAt: iso(2), updatedAt: iso(1.5) },
  { taskId: 'ta4', ticketId: 'tk4', identifier: 'XT-EXAMPLE-ID', projectName: '莆田惠民宝二期', track: 'SIMPLE_AUTO', status: 'WAIT_REVIEW', sceneId: 's3', planMarkdown: '', resultSummary: '删除 5 处外部域名注释，编译通过。', sessionId: 'sess-a2', dispatchId: 'dsp-a2', triageReason: '文本清理', createdAt: iso(30), updatedAt: iso(26) },
  { taskId: 'ta5', ticketId: 'tk5', identifier: 'XT-EXAMPLE-ID', projectName: '福州电子缴费', track: 'COMPLEX_PLAN', status: 'AUTO_RUNNING', sceneId: 's1', planMarkdown: '', resultSummary: '', sessionId: 'sess-a3', dispatchId: 'dsp-a3', triageReason: '多端联调', createdAt: iso(4), updatedAt: iso(2) },
  { taskId: 'ta6', ticketId: 'tk6', identifier: 'XT-EXAMPLE-ID', projectName: '莆田惠民宝二期', track: 'COMPLEX_PLAN', status: 'IMPLEMENTING', sceneId: 's2', planMarkdown: '', resultSummary: '', sessionId: '', dispatchId: '', triageReason: '需要方案评审', createdAt: iso(34), updatedAt: iso(30) },
  { taskId: 'ta8', ticketId: 'tk8', identifier: 'XT-EXAMPLE-ID', projectName: '福州电子缴费', track: 'SIMPLE_AUTO', status: 'QUEUED', sceneId: 's3', planMarkdown: '', resultSummary: '', sessionId: '', dispatchId: '', triageReason: '场景未开自动执行', createdAt: iso(8), updatedAt: iso(6) },
  { taskId: 'ta9', ticketId: 'tk9', identifier: 'XT-EXAMPLE-ID', projectName: '福建广电缴费系统（新）', track: 'COMPLEX_PLAN', status: 'DONE', sceneId: 's3', planMarkdown: '', resultSummary: '', sessionId: '', dispatchId: '', triageReason: '已完成', createdAt: iso(60), updatedAt: iso(48) },
  { taskId: 'ta7', ticketId: 'tk7', identifier: 'XT-EXAMPLE-ID', projectName: '内部', track: 'MANUAL_ONLY', status: 'MANUAL_ONLY', sceneId: 's3', planMarkdown: '', resultSummary: '', sessionId: '', dispatchId: '', triageReason: '仅填工时', createdAt: iso(60), updatedAt: iso(50) },
]

// PREVIEW_PICK=running|queued|review|plan 时把对应状态的任务排到第一条，
// 这样默认选中就是那块面板，截图可以直接核对。
const PICK_STATUS = { plan: 'WAIT_PLAN', review: 'WAIT_REVIEW', running: 'AUTO_RUNNING', queued: 'QUEUED' }[process.env.PREVIEW_PICK ?? ''] ?? ''

function rotateTasks(list) {
  if (!PICK_STATUS) return list
  const index = list.findIndex(task => task.status === PICK_STATUS)
  if (index <= 0) return list
  return [list[index], ...list.slice(0, index), ...list.slice(index + 1)]
}

// 预览里的附件：宿主已经把文件缓存到本地，页面拿到的就是缓存记录。
const V3_ATTACHMENTS = [
  { id: 'an1', fileId: 'f1', name: '漏洞清单.xlsx', size: 5858, md5: 'ccc', cached: true, syncedAt: '', path: 'C:\\Users\\jiang\\.dsh\\xingtu-ticket\\attachments\\XT-EXAMPLE-ID\\漏洞清单.xlsx' },
  { id: 'an2', fileId: 'f2', name: '亮度需求-接口说明.docx', size: 88064, md5: 'bbb', cached: true, syncedAt: '', path: 'C:\\Users\\jiang\\.dsh\\xingtu-ticket\\attachments\\XT-EXAMPLE-ID\\亮度需求-接口说明.docx' },
]

// 附件预览用的是文本，方便在没有浏览器 Blob 的环境里也能看出排版。
const PREVIEW_TEXT = '一、漏洞概述\n1. 支付平台订单回调未校验签名，存在伪造回调风险；\n2. 后台导出接口未做越权校验。\n\n二、修复建议\n1. 回调统一走 verifySign()；\n2. 导出接口补 @PreAuthorize。\n'

const detail = {
  ticket: tickets[0],
  dispatches: [{ dispatchId: 'd1', attemptNo: 1, status: 'running', agentPreset: 'xingtu-ticket-agent', dispatchedAt: iso(2), progress: 45 }],
  audit: [
    { auditId: 'a1', at: iso(2), action: 'dispatch', message: '派单给 xingtu-ticket-agent' },
    { auditId: 'a2', at: iso(3), action: 'sync', message: '从星图拉取到本地' },
  ],
}

// ---- RPC 替身：REAL_DATA 存在时用真实同步结果 ----
const rpc = async (method, args = {}) => {
  if (REAL) {
    switch (method) {
      case 'state': return { ok: true, value: REAL.state }
      case 'listTickets': return { ok: true, value: REAL.list }
      case 'listDispatches': return { ok: true, value: REAL.dispatches ?? [] }
      case 'stats': return { ok: true, value: REAL.stats }
      case 'getTicket': return { ok: true, value: REAL.detail }
      default: return { ok: true, value: null }
    }
  }
  switch (method) {
    case 'state': return { ok: true, value: state }
    case 'listTasks': return { ok: true, value: rotateTasks(V3_TASKS) }
    case 'listTickets': return { ok: true, value: { items: V3_TICKETS, total: V3_TICKETS.length, counts: { all: V3_TICKETS.length } } }
    case 'listAttachments': return { ok: true, value: V3_ATTACHMENTS }
    case 'saveAttachment': return { ok: true, value: { path: '/tmp/dsh-xingtu-ticket/XT-EXAMPLE-ID/福码亮度-UI标注图.png', bytes: 1258291 } }
    case 'saveAttachmentAs': return { ok: true, value: { path: 'C:\\Users\\jiang\\Downloads\\福码亮度-UI标注图.docx', name: '福码亮度-UI标注图.docx' } }
    case 'openAttachment': return { ok: true, value: { path: 'C:\\Users\\jiang\\.dsh\\xingtu-ticket\\attachments\\XT-EXAMPLE-ID\\福码亮度-UI标注图.docx' } }
    case 'syncAttachments': return { ok: true, value: { added: 0, changed: 1, names: ['亮度需求-接口说明.txt'] } }
    case 'readAttachment': return {
      ok: true,
      value: args.annexId === 'an2' ? {
        name: '亮度需求-接口说明.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: 88064,
        path: 'C:\\Users\\jiang\\.dsh\\xingtu-ticket\\attachments\\XT-EXAMPLE-ID\\亮度需求-接口说明.docx',
        kind: 'docx',
        blocks: [
          { type: 'h', level: 1, runs: [{ text: '一、背景' }] },
          { type: 'p', runs: [{ text: '乘车码页面打开时默认亮度偏低，老年用户反馈看不清二维码，安检口扫码失败率高。' }] },
          { type: 'h', level: 2, runs: [{ text: '二、需求' }] },
          { type: 'li', ordered: true, runs: [{ text: '打开乘车码页面时默认亮度调到 80%；' }] },
          { type: 'li', ordered: true, runs: [{ text: '右上角增加亮度调节滑块，', }, { text: '并记住本地设置', bold: true }, { text: '；' }] },
          { type: 'li', ordered: true, runs: [{ text: '退出页面时恢复系统亮度。' }] },
          { type: 'table', rows: [['验收项', '期望'], ['冷启动进入页面', '亮度 80%'], ['调节后重进页面', '保持上次设置']] },
          { type: 'p', runs: [{ text: '注：', bold: true }, { text: '本文件仅用于示例渲染。', italic: true }] },
        ],
      } : {
        name: '漏洞清单.xlsx',
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 5858,
        path: 'C:\\Users\\jiang\\.dsh\\xingtu-ticket\\attachments\\XT-EXAMPLE-ID\\漏洞清单.xlsx',
        kind: 'xlsx',
        sheets: [
          {
            name: '漏洞清单',
            truncated: false,
            totalRows: 6,
            rows: [
              ['序号', '漏洞名称', '风险等级', '发现时间', '状态'],
              ['1', '支付回调未校验签名', '高危', '2026-12-02', '已修复'],
              ['2', '后台导出接口越权', '中危', '2026-12-02', '修复中'],
              ['3', '登录验证码可重放', '低危', '2026-12-03', '待确认'],
              ['4', 'JWT 未校验过期时间', '高危', '2026-12-03', '已修复'],
              ['5', '文件上传未限制类型', '中危', '2026-12-04', '修复中'],
            ],
          },
          { name: '统计', truncated: false, totalRows: 4, rows: [['风险等级', '数量'], ['高危', '2'], ['中危', '2'], ['低危', '1']] },
        ],
      },
    }
    case 'publishOptions': return {
      ok: true,
      value: {
        statuses: [
          { code: 'doing', name: '处理中' },
          { code: 'complete', name: '完成' },
          { code: 'suspend', name: '挂起' },
        ],
        suggested: { processStatus: 'complete', completeRate: 100, reply: '' },
        warnings: [],
      },
    }
    case 'publishPreview': return {
      ok: true,
      value: {
        operations: ['流转状态'],
        steps: [{ operation: 'processStatus', endpoint: '/work/item/handleProcessStatus', payload: {} }],
        warnings: [],
      },
    }
    case 'publish': return { ok: true, value: { plan: { steps: [] }, receipts: ['流转状态已回写'] } }
    case 'submitHours': return { ok: true, value: { written: true, receipts: ['工时已登记'], plan: { total: 1, entries: [] } } }
    case 'listDispatches': return { ok: true, value: dispatches }
    case 'stats': return { ok: true, value: stats }
    case 'getTicket': return { ok: true, value: detail }
    default: return { ok: true, value: null }
  }
}

// ---- 加载真实 client.js ----
let factoryRegistration
const requireShim = {
  react: ReactStandIn,
  '@deepseek-ai/dsh-client-ui-primitives': {},
}
// 预览只需要 DOM 的最小替身：CSS 由本脚本直接写进 <style>，不走注入路径。
globalThis.document = {
  createElement() {
    return { setAttribute() {}, getAttribute() { return 'xingtu-ticket' }, remove() {}, style: {}, textContent: '' }
  },
  head: { appendChild() {} },
  querySelectorAll() { return [] },
}

globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      factoryRegistration = { id, factory }
      return factory
    },
  },
}

// 工单信息默认是收起的；预览要看展开态就给它一个初始展开的开关。
globalThis.__XT_INFO_OPEN__ = process.env.PREVIEW_INFO !== '0'
globalThis.__XT_CLOSED_OPEN__ = process.env.PREVIEW_CLOSED === '1'

const modulePath = pathToFileURL(path.join(root, 'client.js')).href
await import(modulePath)

const requireFn = name => {
  if (name === 'react') return ReactStandIn
  throw new Error(`unexpected require: ${name}`)
}

const regs = []
const ctx = {
  get: name => (name === 'connection' ? { rpc: { call: (_ch, endpoint) => rpc(String(endpoint).split('/').pop()) } } : undefined),
  effect() { return () => {} },
  slots: {
    inject(_n, cb) { const d = cb(); return () => { if (typeof d === 'function') d() } },
    register(options, component) { regs.push({ options, component }); return () => {} },
  },
}
factoryRegistration.factory(requireFn).apply(ctx)

const main = regs.find(r => r.options.name === 'main')

// ---- 渲染成 HTML ----
function expand(value, depth = 0) {
  if (depth > 20 || value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(item => expand(item, depth + 1))
  if (typeof value !== 'object') return value
  if (value.__fn) {
    hookSlot = 0
    const name = value.__fn.name || 'anonymous'
    if (!hookStores.has(name)) hookStores.set(name, new Map())
    stateStore = hookStores.get(name)
    return expand(value.__fn(value.props), depth + 1)
  }
  return { ...value, props: { ...value.props, children: expand(value.props?.children, depth + 1) } }
}

const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'meta', 'link'])

// React 驼峰 SVG 属性 → HTML 原生属性名（预览直接写 HTML，不经过 React）。
const SVG_ATTR = {
  viewBox: 'viewBox', strokeWidth: 'stroke-width', strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin', strokeMiterlimit: 'stroke-miterlimit',
  fillRule: 'fill-rule', clipRule: 'clip-rule', strokeDasharray: 'stroke-dasharray',
  strokeDashoffset: 'stroke-dashoffset', clipPath: 'clip-path', fillOpacity: 'fill-opacity',
  strokeOpacity: 'stroke-opacity', stopColor: 'stop-color', stopOpacity: 'stop-opacity',
  textAnchor: 'text-anchor', dominantBaseline: 'dominant-baseline', preserveAspectRatio: 'preserveAspectRatio',
}

function toHtml(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string') return escape(node)
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(toHtml).join('')
  const { type, props = {} } = node
  if (typeof type !== 'string') return ''
  const attrs = []
  for (const [key, value] of Object.entries(props)) {
    if (key === 'children' || value === undefined || value === null) continue
    if (key.startsWith('on') || key === 'key' || key === 'ref') continue
    if (key === 'className') { attrs.push(`class="${escape(String(value))}"`); continue }
    // React 的 style 是对象，预览里得自己序列化，否则会渲染成 [object Object]。
    if (key === 'style' && typeof value === 'object') {
      const css = Object.entries(value)
        .map(([prop, raw]) => `${prop.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)}:${String(raw)}`)
        .join(';')
      if (css) attrs.push(`style="${escape(css)}"`)
      continue
    }
    if (value === true) { attrs.push(key); continue }
    if (value === false) continue
    // React 的 SVG 属性是驼峰（viewBox 除外）；HTML 解析器只认原生名字。
    // 不转换的话 strokeWidth / strokeLinecap 会被当成未知属性丢掉，图标只剩填充。
    const attrName = key === 'htmlFor' ? 'for' : SVG_ATTR[key] ?? key
    attrs.push(`${attrName}="${escape(String(value))}"`)
  }
  const attrText = attrs.length ? ' ' + attrs.join(' ') : ''
  if (VOID_TAGS.has(type)) return `<${type}${attrText}>`
  // 浏览器按 <option selected> 决定 <select> 的当前项，不认 select 自己的 value；
  // 静态 HTML 里必须把选中项标出来，否则预览会永远显示第一个 option（误导核对）。
  if (type === 'select') return `<${type}${attrText}>${toHtmlWithSelect(props, props.children)}</${type}>`
  return `<${type}${attrText}>${toHtml(props.children)}</${type}>`
}

/** 渲染 <select> 的选项，并给与 select.value 相同的 option 打上 selected。 */
function toHtmlWithSelect(selectProps, children) {
  const selected = selectProps.value
  const mark = node => {
    if (node === null || node === undefined || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(mark)
    const { type, props = {} } = node
    if (type === 'option') {
      const hit = selected !== undefined && String(props.value) === String(selected)
      return { ...node, props: { ...props, selected: hit || undefined } }
    }
    return { ...node, props: { ...props, children: mark(props.children) } }
  }
  return toHtml(mark(children))
}

function escape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 渲染一次并让 effect 落定，返回 HTML 片段。 */
async function renderOnce(component) {
  hookSlot = 0
  effects.length = 0
  let tree = expand(component({}))
  for (const effect of effects.splice(0)) {
    try { effect() } catch {}
  }
  await new Promise(resolve => setTimeout(resolve, 30))
  // 第二轮：首轮 effect 里拿到的数据（任务、附件）要再渲染一次才看得见，
  // 且这些数据可能触发新的 effect（例如按选中任务拉附件），所以也要跑。
  hookSlot = 0
  effects.length = 0
  tree = expand(component({}))
  for (const effect of effects.splice(0)) {
    try { effect() } catch {}
  }
  await new Promise(resolve => setTimeout(resolve, 30))
  hookSlot = 0
  tree = expand(component({}))
  return toHtml(tree)
}

await mkdir(outDir, { recursive: true })

const tokenStyle = Object.entries(HOST_TOKENS).map(([k, v]) => `  ${k}: ${v};`).join('\n')
const page = (body, extraClass = '') => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>星图工单 预览</title>
<style>
/* 模拟宿主：token 定义在 body 上，和 dsh-client-ui-theme 完全一致 */
body {
${tokenStyle}
  margin: 0;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--font-sans);
}
#stage { height: 100vh; display: flex; flex-direction: column; box-sizing: border-box; }
${css}
</style>
</head>
<body${DARK ? ' data-ds-dark-theme' : ''}>
<div id="stage" class="${extraClass}">${body}</div>
</body>
</html>`

let firstHtml = await renderOnce(main.component)

// PREVIEW_ATTACH=1：点开第一个附件，截图即可看到预览弹窗。
if (process.env.PREVIEW_ATTACH === '1') {
  // 先按 renderOnce 的节奏跑三轮，等附件列表这类异步数据落定。
  const settle = async () => {
    hookSlot = 0
    effects.length = 0
    const tree = expand(main.component({}))
    for (const e of effects.splice(0)) { try { e() } catch {} }
    await new Promise(r => setTimeout(r, 40))
    return tree
  }
  await settle()
  await settle()
  const tree = await settle()
  const findAttach = node => {
    if (!node || typeof node !== 'object') return null
    if (Array.isArray(node)) { for (const i of node) { const f = findAttach(i); if (f) return f } return null }
    if (node.type === 'button' && String(node.props?.className ?? '').includes('xt-inbox-attachitem')) return node
    return findAttach(node.props?.children)
  }
  const chip = findAttach(tree)
  console.log('chip:', chip ? JSON.stringify(chip.props.children && String(chip.props.children[1]?.props?.children ?? '')) : 'none')
  if (chip) { try { await chip.props.onClick() } catch (e) { console.log('click failed:', e && e.message) } }
  const dump = [...stateStore.entries()].filter(([, v]) => v && typeof v === 'object' && v.kind === 'cached')
  console.log('cached states:', dump.length, 'store size:', stateStore.size)
  const out = await settle()
  const final = await settle()
  firstHtml = toHtml(final ?? out)
  console.log('attachment preview opened:', firstHtml.includes('xt-modal'))
}

// PREVIEW_OPEN=1 时点开第一张卡片，截图即可看到详情弹窗。
if (process.env.PREVIEW_OPEN === '1') {
  hookStores.clear()
  effects.length = 0
  hookSlot = 0
  stateStore = new Map()
  let tree = expand(main.component({}))
  for (const e of effects.splice(0)) { try { e() } catch {} }
  await new Promise(r => setTimeout(r, 40))
  hookSlot = 0
  tree = expand(main.component({}))
  const findCard = node => {
    if (!node || typeof node !== 'object') return null
    if (Array.isArray(node)) { for (const i of node) { const f = findCard(i); if (f) return f } return null }
    if (node.type === 'article' && String(node.props?.className ?? '').includes('xt-card-ticket')) return node
    return findCard(node.props?.children)
  }
  const card = findCard(tree)
  if (card) card.props.onClick()
  hookSlot = 0
  effects.length = 0
  let out = expand(main.component({}))
  for (const e of effects.splice(0)) { try { e() } catch {} }
  await new Promise(r => setTimeout(r, 60))
  hookSlot = 0
  out = expand(main.component({}))
  firstHtml = toHtml(out)
  console.log('detail opened:', firstHtml.includes('xt-sheet'))

  // PREVIEW_MANUAL=1：再点开「人工处理」，检查展开后的排版
  if (process.env.PREVIEW_MANUAL === '1') {
    const findBtn = node => {
      if (!node || typeof node !== 'object') return null
      if (Array.isArray(node)) { for (const i of node) { const f = findBtn(i); if (f) return f } return null }
      if (node.type === 'button' && /人工处理/.test(String(node.props?.children ?? ''))) return node
      return findBtn(node.props?.children)
    }
    hookSlot = 0
    let t2 = expand(main.component({}))
    const btn = findBtn(t2)
    if (btn) btn.props.onClick()
    hookSlot = 0
    effects.length = 0
    let o2 = expand(main.component({}))
    for (const e of effects.splice(0)) { try { e() } catch {} }
    await new Promise(r => setTimeout(r, 50))
    hookSlot = 0
    o2 = expand(main.component({}))
    firstHtml = toHtml(o2)
    console.log('manual panel opened:', firstHtml.includes('xt-manual'))
  }
}
await writeFile(path.join(outDir, 'overview.html'), page(firstHtml), 'utf8')
console.log('wrote overview.html')

// 逐视图：点导航切换后再渲染。
// ---- 逐视图导出：决策台 + 配置台的五个分区 ----
// 页面结构已收敛成「决策台 + 配置台」，旧的工单/执行/统计/设置四页不存在了。
const SECTION_LABELS = ['星图对接', '场景与工作空间', '执行子模型', '同步与调度', '数据重置']
const SECTION_FILES = ['config-env', 'config-scene', 'config-exec', 'config-sync', 'config-data']

// resetRender 清空 hook 状态（等价于「重新打开页面」）；
// rerender 保留状态，只重新展开一次 —— 点击导航后必须用它，否则状态被清回首页。
const resetRender = async () => {
  hookStores.clear()
  effects.length = 0
  hookSlot = 0
  stateStore = new Map()
  return rerender()
}

const rerender = async () => {
  hookSlot = 0
  let tree = expand(main.component({}))
  for (const effect of effects.splice(0)) { try { effect() } catch {} }
  await new Promise(resolve => setTimeout(resolve, 20))
  hookSlot = 0
  tree = expand(main.component({}))
  return tree
}

const clickButton = (tree, label) => {
  let clicked = false
  const walk = node => {
    if (clicked || !node || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const item of node) walk(item); return }
    if (node.type === 'button' && node.props?.onClick) {
      const text = JSON.stringify(node.props.children ?? '')
      if (text.includes(label)) { node.props.onClick(); clicked = true; return }
    }
    walk(node.props?.children)
  }
  walk(tree)
  return clicked
}

// 决策台首屏
{
  const out = await resetRender()
  await writeFile(path.join(outDir, 'inbox.html'), page(toHtml(out)), 'utf8')
  console.log('wrote inbox.html')
}

// 配置台：先点开左栏「配置」，再逐个点分区
for (let i = 0; i < SECTION_LABELS.length; i += 1) {
  const label = SECTION_LABELS[i]
  let tree = await resetRender()
  if (!clickButton(tree, '配置')) { console.log('WARN: 找不到「配置」入口'); break }
  tree = await rerender()
  if (i > 0 && !clickButton(tree, label)) console.log(`WARN: 找不到分区「${label}」`)
  const out = await rerender()
  await writeFile(path.join(outDir, `${SECTION_FILES[i]}.html`), page(toHtml(out)), 'utf8')
  console.log(`wrote ${SECTION_FILES[i]}.html`)
}
console.log('preview written to', outDir)
process.exit(0)
