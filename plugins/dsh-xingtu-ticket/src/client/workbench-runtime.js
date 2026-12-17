/* ==========================================================================
   星图 Agent · 静默信号台 — DSH 插件运行时
   由已验收的离线原型适配：保留全部视觉与交互模型，数据与动作改接真实 RPC。
   本文件不包含演示数据；所有工作空间、任务、附件均来自宿主插件。
   ========================================================================== */
import { WORKBENCH_MARKUP } from './workbench-markup.js'

const XTA = 'xta-'

/**
 * 工单标题属于工单（tickets），任务（tasks）只保存 ticketId。
 * 任务列表必须按 ticketId 取到对应工单标题，不能用项目名冒充标题；
 * 缺少工单时退回编号，至少保留可识别的身份。
 */
export function taskTitleOf(task, ticket) {
  const title = String(ticket?.title ?? '').trim();
  if (title) return title;
  return String(task?.identifier || ticket?.identifier || task?.taskId || '（无标题）').trim();
}

/**
 * 决策台一次要拿到全部工单（含已关闭）才能在本地把每条任务 join 到真实标题。
 * 宿主 listTickets 默认一页只回 50 条；事项多时会静默漏掉后面的工单，
 * 前端只能看到 task.projectName，于是中间列出现一整列项目名。
 * 这里按 total 翻页收齐并去重；任一页失败都返回错误，不再拿项目名兜底。
 */
export async function loadAllTickets(rpc, options = {}) {
  const includeClosed = options.includeClosed !== false;
  const pageSize = Math.max(1, Math.floor(Number(options.pageSize) || 200));
  const items = [];
  const seen = new Set();
  let offset = 0;
  let total = null;
  for (let page = 0; page < 1000; page += 1) {
    const res = await rpc('listTickets', { includeClosed, limit: pageSize, offset });
    if (!res || !res.ok) {
      return {
        ok: false,
        error: res?.error || { code: 'gateway/internal', message: '工单列表加载失败' },
      };
    }
    const rows = Array.isArray(res.value?.items) ? res.value.items : [];
    const before = items.length;
    for (const row of rows) {
      if (!row || typeof row.ticketId !== 'string' || seen.has(row.ticketId)) continue;
      seen.add(row.ticketId);
      items.push(row);
    }
    const reported = Number(res.value?.total);
    if (Number.isFinite(reported) && reported >= 0) total = reported;
    offset += rows.length;
    // 一页没有任何新工单（例如宿主忽略 offset、一直回同一页）就停，
    // 由下面的完整性校验给出明确错误，避免无限翻页。
    if (!rows.length || items.length === before || (total !== null && items.length >= total)) break;
    if (total === null && rows.length < pageSize) break;
  }
  if (total !== null && items.length < total) {
    return {
      ok: false,
      error: {
        code: 'xingtu-ticket/tickets-incomplete',
        message: `工单列表未加载完整（${items.length}/${total} 条），无法取得全部事项标题`,
      },
    };
  }
  return { ok: true, value: { items } };
}

export function mountWorkbench(root, options) {
  'use strict';

  /* ------------------------------------------------------------------------
     Utilities
     ------------------------------------------------------------------------ */

  // Three action glyphs live only in the runtime (not in the prototype sprite).
  const EXTRA_ICONS = {
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h7"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  };
  const ICON = (name, extra) => EXTRA_ICONS[name]
    ? `<svg class="icon${extra ? ' ' + extra : ''}" viewBox="0 0 24 24" aria-hidden="true">${EXTRA_ICONS[name]}</svg>`
    : `<svg class="icon${extra ? ' ' + extra : ''}" aria-hidden="true"><use href="#${XTA}i-${name}"></use></svg>`;

  const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ESCAPE_MAP[ch]);
  const pad2 = n => String(n).padStart(2, '0');

  function hhmm(date) {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function clockText(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : hhmm(d);
  }

  function fileExtOf(name) {
    const match = /\.([a-z0-9]+)$/i.exec(String(name ?? ''));
    return match ? match[1].toUpperCase().slice(0, 5) : 'FILE';
  }

  function fileSizeText(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  const priorityHtml = priority => priority
    ? `<span class="prio p${esc(String(priority).replace(/^P/i, '').slice(0, 1) || '3')}">${esc(priority)}</span>`
    : '';

  const TYPE_LABEL = {
    job: '执行任务', query: '数据查询', bug: '缺陷', demand: '需求', dev: '开发', devops: '运维',
    doc: '文档', meeting: '会议 / 工时', test: '测试', optimize: '优化', demand_bug: '设计缺陷', change: '变更',
    ui: 'UI 设计', deploy: '发版', training: '培训', 数据查询: '查询', 查询: '查询', 需求: '需求', 缺陷: '缺陷',
  };
  const typeTextOf = ticket => TYPE_LABEL[ticket?.type] ?? ticket?.type ?? '';
  const RUN_STATUS_TEXT = {
    TRIAGING: '静默分诊中', PLANNING: '只读调研中', IMPLEMENTING: '改造实施中', AUTO_RUNNING: '自动执行中',
    WAIT_PLAN: '待批方案', WAIT_REVIEW: '待验收结果', FAILED: '执行异常', BLOCKED: '执行阻塞', DONE: '已完成', MANUAL_ONLY: '人工跟进',
    SYNCED: '等待分诊',
  };

  /**
   * MANUAL_ONLY 是「不交给 Agent」的轨道，不等于只填工时，也不是一个星图流程状态。
   * 面向人时展示星图事实状态：通过就显示通过，处理中就是处理中；只有真正缺少状态时才回落。
   * tone 对应 workbench 的状态点 / 徽章；variant=passed 的深绿色面板用于已通过、等待负责人收尾。
   */
  const MANUAL_PROCESS_META = {
    tested: { label: '通过', tone: 'done', icon: 'check', variant: 'passed' },
    complete: { label: '已完成', tone: 'done', icon: 'check', variant: 'passed' },
    progress: { label: '处理中', tone: 'info', icon: 'activity', variant: 'human' },
    submitTest: { label: '已提交测试', tone: 'info', icon: 'clock', variant: 'human' },
    toBeStart: { label: '待开始', tone: 'manual', icon: 'clock', variant: 'human' },
    toBeConfirmed: { label: '待确认', tone: 'plan', icon: 'clock', variant: 'human' },
    communicate: { label: '沟通中', tone: 'manual', icon: 'calendar', variant: 'human' },
    suspend: { label: '暂停处理', tone: 'plan', icon: 'pause', variant: 'human' },
    untested: { label: '未测试', tone: 'plan', icon: 'clock', variant: 'human' },
    notHandled: { label: '未处理', tone: 'manual', icon: 'info', variant: 'human' },
    cancel: { label: '已取消', tone: 'manual', icon: 'archive', variant: 'human' },
  };

  function manualMetaOf(task) {
    const ticket = task.rawTicket || {};
    const code = String(ticket.processStatus || ticket.remoteStatus || '').trim();
    const known = code ? MANUAL_PROCESS_META[code] : null;
    if (known) return { ...known, code, known: true };
    const returnedName = String(ticket.processStatusName || '').trim();
    return { label: returnedName || code || '人工跟进', tone: 'manual', icon: 'calendar', variant: 'human', code, known: false, hasName: Boolean(returnedName) };
  }

  /* Mutable projection refreshed from RPC. */
  let WORKSPACES = [];
  let wsById = {};
  let TASKS = [];
  let taskById = {};
  let activeTasks = [];
  let closedTasks = [];
  let workspaceOrder = [];

  const TYPE_ORDER = ['job', 'bug', 'demand', 'dev', 'devops', 'test', 'optimize', 'doc', 'query', 'meeting'];
  const DEFAULT_TYPE_LABEL = '全部类型';
  const GROUP_ORDER = ['running', 'queued', 'plan', 'review', 'failed', 'manual', 'result', 'closed'];
  const PRIORITY_ORDER = { P0: 0, P1: 1, P2: 2, P3: 3 };
  const RESULT_TERMINAL_PROCESS = new Set([
    'complete', 'tested', 'pass', 'passed', 'closed', 'finish', 'finished',
    'cancel', 'canceled', 'cancelled', 'nothandled',
  ]);

  const TIME_LIMIT = { today: 0, '3d': 3, '7d': 7, '30d': 30 };

  const FILTERS = {
    status: {
      label: '状态', align: 'left',
      options: [
        { value: '', label: '全部状态' },
        { value: 'plan', label: '待批方案' },
        { value: 'review', label: '待验收' },
        { value: 'running', label: '会话中' },
        { value: 'queued', label: '待执行' },
        { value: 'manual', label: '人工跟进' },
        { value: 'failed', label: '执行异常' }
      ]
    },
    ownership: {
      label: '负责人', align: 'left',
      options: [
        { value: '', label: '全部负责人' },
        { value: 'mine', label: '负责人是我' },
        { value: 'others', label: '负责人非我' }
      ]
    },
    type: {
      label: '类型', align: 'left',
      options: [{ value: '', label: DEFAULT_TYPE_LABEL }]
    },
    time: {
      label: '时间', align: 'right',
      options: [
        { value: '', label: '全部时间' },
        { value: 'today', label: '今天' },
        { value: '3d', label: '近 3 天' },
        { value: '7d', label: '近 7 天' },
        { value: '30d', label: '近 30 天' }
      ]
    },
    priority: {
      label: '重要性', align: 'right',
      options: [
        { value: '', label: '全部优先级' },
        { value: 'P0', label: 'P0' },
        { value: 'P1', label: 'P1' },
        { value: 'P2', label: 'P2' },
        { value: 'P3', label: 'P3' }
      ]
    }
  };

  /* ------------------------------------------------------------------------
     State
     ------------------------------------------------------------------------ */

  const state = {
    wsFilter: 'all',
    keyword: '',
    filters: { status: '', ownership: '', type: '', time: '', priority: '' },
    selectedId: null,
    expandedGroups: { running: true, queued: true, plan: true, review: true, failed: true, manual: true, result: true, closed: false },
    infoOpen: false,
    infoDetailOpen: false,
    dispatchingId: null,
    bindingSessionId: null,
    bindSessionText: '',
    bindSessionError: '',
    lastSync: '',
    syncing: false,
    syncingWs: {},
    loaded: false,
    loadError: '',
    filterMenu: null,
    configOpen: false,
    railOpen: false,
    lastFocusBeforeDrawer: null,
    lastDetailId: null,
    archiveCache: {},
    archiveLoading: {},
    archiveError: {},
    view: null,
    toastTimer: null,
    // Real-write feedback; one request at a time per control, never optimistic for ticket writes.
    actionBusy: '',
    pendingToggle: '',
    reviseText: '',
    hoursInput: '',
    rateInput: '',
    flowTarget: '',
    flowPreview: null,
    flowOptions: null,
    flowLoading: false,
    attachBusy: '',
    attachNames: {},
    preview: null,
    previewSheet: 0,
    previewAction: '',
    attachSeq: 0,
    previewUrl: '',
    correctOpen: false,
    correctTaskId: '',
    correctMode: 'correct',
    correctSceneId: '',
    correctReason: '',
    correctError: '',
    correctRedispatch: true,
    correctDispatches: null,
    // 切换会话：新建执行会话（默认），或绑定选中的已有会话（不发送指令）。
    correctTargetMode: 'new',
    correctExistingInput: '',
    correctExistingList: [],
    correctExistingState: '',
    correctExistingError: '',
    correctExistingSeq: 0,
    correctDispatchSeq: 0,
    listDispatches: typeof options.listDispatches === 'function' ? options.listDispatches : null,
    lastFocusBeforeCorrection: null,
    scenes: [],
    environments: [],
    autoTrackEnabled: true,
    // 宿主显式声明支持人工切换（显式 mode 与旧会话锁）后才允许发出切换写请求。
    taskSessionSwitch: false,
    // 旧宿主只认「新开」，忽略 targetSessionId 仍会新建；必须由宿主显式声明才允许绑定现有会话。
    taskSessionExistingBind: false,
    loadSeq: 0,
  };

  const els = {};
  let disposed = false;
  let pollTimer = null;
  let copiedId = '';
  let copyFeedbackTimer = null;
  const pendingTimers = new Set();

  function later(fn, ms) {
    const id = window.setTimeout(() => {
      pendingTimers.delete(id);
      if (!disposed) fn();
    }, ms);
    pendingTimers.add(id);
    return id;
  }

  const rpc = options.rpc;

  /* ------------------------------------------------------------------------
     Data projection — RPC records -> the visual model used by the workbench
     ------------------------------------------------------------------------ */

  function parseWhen(value) {
    if (value === undefined || value === null || value === '') return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number') { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; }
    const text = String(value).trim();
    if (!text) return null;
    if (/^\d+$/.test(text)) { const d = new Date(Number(text)); return Number.isNaN(d.getTime()) ? null : d; }
    // 星图返回 "YYYY-MM-DD HH:mm:ss"（无时区），按本机时区解释，与旧决策台一致。
    let d = new Date(text.replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T'));
    if (Number.isNaN(d.getTime())) d = new Date(text);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function daysBetween(date) {
    if (!date) return 0;
    const today = new Date();
    const a = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const b = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    return Math.max(0, Math.round((b - a) / 86_400_000));
  }

  function dateStamp(date) {
    if (!date) return '';
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function fullStamp(date) {
    if (!date) return '—';
    return `${dateStamp(date)} ${hhmm(date)}`;
  }

  function shortStamp(value) {
    if (!value) return '—';
    const d = parseWhen(value);
    return d ? `${dateStamp(d)} ${hhmm(d)}` : String(value);
  }

  function ageText(days) {
    if (days === 0) return '今天';
    if (days === 1) return '昨天';
    return `${days}天前`;
  }

  function topStatus(ticket) {
    if (!ticket) return '';
    return ticket.remoteClosed === true ? 'closed' : ticket.remoteStatus || ticket.processStatus || '';
  }

  function taskGroupOf(task) {
    if (task.archived) return 'closed';
    if (isResultTerminalTask(task)) return 'result';
    const status = task.rawStatus;
    if (status === 'WAIT_PLAN') return 'plan';
    if (status === 'WAIT_REVIEW') return 'review';
    if (['SYNCED', 'AUTO_RUNNING', 'PLANNING', 'IMPLEMENTING', 'TRIAGING'].includes(status)) return 'running';
    if (status === 'QUEUED') return 'queued';
    if (status === 'FAILED') return 'failed';
    if (status === 'BLOCKED') return 'failed';
    if (status === 'MANUAL_ONLY') return 'manual';
    return 'manual';
  }

  /** complete/tested 等结果终态只是在等任务发起人复核关闭，不应排在待执行/执行中之前。 */
  function isResultTerminalTask(task) {
    const ticket = task.rawTicket || {};
    const process = String(ticket.processStatus || ticket.remoteStatus || '').trim().toLowerCase();
    return ticket.remoteClosed === true
      || ticket.executionStatus === '已完成'
      || RESULT_TERMINAL_PROCESS.has(process);
  }

  function matchesOwnerScope(task, scope) {
    if (scope === 'mine') return task.ownerIsMe === true;
    if (scope === 'others') return task.ownerIsMe !== true;
    return true;
  }

  /** 默认顺序：执行中 → 待执行 → 其他活跃处理 → 结果终态/归档；同组内我的任务优先、负责人非我的靠后。 */
  function defaultTaskOrder(a, b) {
    const rank = task => {
      const index = GROUP_ORDER.indexOf(task.group);
      return index < 0 ? GROUP_ORDER.length : index;
    };
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    const ownerRank = task => task.ownerIsMe === true ? 0 : 1;
    if (ownerRank(a) !== ownerRank(b)) return ownerRank(a) - ownerRank(b);
    const priorityRank = task => Object.prototype.hasOwnProperty.call(PRIORITY_ORDER, task.priority) ? PRIORITY_ORDER[task.priority] : 9;
    if (priorityRank(a) !== priorityRank(b)) return priorityRank(a) - priorityRank(b);
    const time = task => task.updatedDate instanceof Date ? task.updatedDate.getTime() : 0;
    if (time(a) !== time(b)) return time(b) - time(a);
    return String(a.displayId || a.id).localeCompare(String(b.displayId || b.id));
  }

  function normalizeAttachments(ticket) {
    const list = Array.isArray(ticket?.attachments) ? ticket.attachments : [];
    return list.map((item, index) => ({
      id: item.id ?? item.annexId ?? `annex-${index}`,
      name: item.name ?? `附件 ${index + 1}`,
      size: Number(item.size ?? 0),
      sizeText: fileSizeText(item.size),
      ext: fileExtOf(item.name ?? ''),
      cached: item.cached ?? Boolean(item.path),
      raw: item,
    }));
  }

  function rebuildIndexes() {
    wsById = {};
    WORKSPACES.forEach(ws => { wsById[ws.id] = ws; });
    taskById = {};
    TASKS.forEach(task => { taskById[task.id] = task; });
    activeTasks = TASKS.filter(task => task.group !== 'closed');
    closedTasks = TASKS.filter(task => task.group === 'closed');

    // Type filter reflects actual ticket types in this tenant, ordered by domain frequency.
    const present = [...new Set(activeTasks.map(task => task.type).filter(Boolean))];
    present.sort((a, b) => {
      const ia = TYPE_ORDER.indexOf(a); const ib = TYPE_ORDER.indexOf(b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || String(a).localeCompare(String(b));
    });
    FILTERS.type.options = [{ value: '', label: DEFAULT_TYPE_LABEL }, ...present.map(value => ({ value, label: value }))];
    if (state.filters.type && !present.includes(state.filters.type)) state.filters.type = '';
  }

  function projectData(taskRows, ticketRows, sceneRows) {
    WORKSPACES = (sceneRows || []).slice().sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))).map(scene => ({
      id: scene.sceneId,
      name: scene.name || '未命名工作空间',
      autoEnabled: scene.autoDispatch === true,
      raw: scene,
    }));
    const ticketMap = {};
    (ticketRows || []).forEach(ticket => { ticketMap[ticket.ticketId] = ticket; });

    TASKS = (taskRows || []).map(task => {
      const ticket = ticketMap[task.ticketId] || {};
      const updatedDate = parseWhen(ticket.remoteUpdateTime || ticket.updatedAt || task.updatedAt);
      const days = daysBetween(updatedDate);
      const archived = task.status === 'DONE' || ticket.remoteClosed === true;
      const closedState = task.status === 'DONE' || ticket.executionStatus === '已完成' ? 'done' : 'closed';
      const priority = ticket.localPriority ? String(ticket.localPriority).toUpperCase() : '';
      const type = ticket.type || (ticket.typeName ? typeTextOf(ticket) : '') || '';
      const validScene = WORKSPACES.some(ws => ws.id === task.sceneId);
      const attachments = normalizeAttachments(ticket);
      return {
        // 同一条“归档只读保留 + 新尝试”可能有两个任务；界面主键用 taskId 唯一，编号仅作展示。
        id: task.taskId,
        identifier: task.identifier || ticket.identifier || task.identifier || '',
        displayId: task.identifier || ticket.identifier || task.taskId,
        taskId: task.taskId,
        ticketId: task.ticketId,
        title: taskTitleOf(task, ticket),
        wsId: validScene ? task.sceneId : 'unassigned',
        priority,
        type,
        typeLabel: TYPE_LABEL[type] || '工单',
        days,
        ageText: ageText(days),
        updatedAt: fullStamp(updatedDate),
        updatedDate,
        owner: ticket.headName || ticket.head || '—',
        projectName: ticket.projectName || task.projectName || '',
        description: ticket.detail || '这条工单暂时没有事项说明。',
        attachments,
        attachmentCount: attachments.length,
        createdAt: updatedDate,
        rawStatus: task.status,
        rawTask: task,
        rawTicket: ticket,
        group: '',
        archived,
        closedState,
        track: task.track || '',
        sessionId: task.sessionId || '',
        sessionOrigin: task.sessionOrigin || '',
        ownerIsMe: ticket.myRole === 'head',
        triageReason: task.triageReason || '',
        planMarkdown: task.planMarkdown || '',
        resultSummary: task.resultSummary || '',
        completeRate: Number(ticket.completeRate ?? 0) || 0,
      };
    });
    TASKS.forEach(task => { task.group = taskGroupOf(task); });
    rebuildIndexes();
  }

  async function loadData(opts) {
    const settings = opts || {};
    const seq = ++state.loadSeq;
    if (!state.loaded) {
      state.loadError = '';
      showLoading();
    }
    const [tres, sres, kres] = await Promise.all([
      rpc('listTasks'),
      rpc('state'),
      loadAllTickets(rpc, { includeClosed: true }),
    ]);
    if (disposed || seq !== state.loadSeq) return false;
    // A transient failure during background polling keeps the last good screen.
    if (settings.background && (!tres.ok || !sres.ok || !kres.ok)) return false;
    if (!tres.ok) {
      const message = tres.error?.message || '任务清单加载失败';
      state.loaded = false;
      state.loadError = message;
      showLoadError(message);
      return false;
    }
    if (!kres.ok) {
      const detail = kres.error?.message || '工单列表加载失败';
      const message = `事项标题加载失败：${detail}`;
      state.loaded = false;
      state.loadError = message;
      showLoadError(message);
      return false;
    }
    const tasks = Array.isArray(tres.value) ? tres.value : [];
    if (!settings.background) {
      state.archiveCache = {};
      state.archiveLoading = {};
      state.archiveError = {};
      state.lastDetailId = null;
    }
    const scenes = sres.ok ? (sres.value?.scenes ?? []) : [];
    const items = kres.value?.items ?? [];
    state.scenes = scenes;
    state.environments = sres.ok ? (sres.value?.environments ?? []) : [];
    state.autoTrackEnabled = sres.ok ? sres.value?.config?.autoTrackEnabled !== false : true;
    state.taskSessionSwitch = sres.ok && sres.value?.capabilities?.taskSessionSwitch === true;
    state.taskSessionExistingBind = sres.ok && sres.value?.capabilities?.taskSessionExistingBind === true;
    const runs = sres.ok && Array.isArray(sres.value?.runs) ? sres.value.runs : [];
    state.lastSync = clockText(runs[0]?.finishedAt || runs[0]?.startedAt || '');
    projectData(tasks, items, scenes);
    state.loaded = true;
    state.loadError = '';

    const current = state.selectedId && taskById[state.selectedId];
    if (!current) state.selectedId = activeTasks[0]?.id || closedTasks[0]?.id || null;
    // A background poll must not discard a half-composed ticket operation.
    if (!settings.background) {
      state.flowOptions = null;
      state.flowPreview = null;
      state.flowLoading = false;
      state.flowTarget = '';
    }
    if (state.correctOpen && !taskById[state.correctTaskId]) {
      state.correctOpen = false;
      state.correctTaskId = '';
      state.correctMode = 'correct';
      state.correctReason = '';
      state.correctError = '';
    }
    renderRail();
    initFilters();
    updateSearchUI();
    updateAll();
    if ((settings.info || state.infoOpen) && state.selectedId && !settings.background) {
      state.infoOpen = true;
      state.flowLoading = true;
      renderDetail(state.view || ensureSelection());
      void loadInfoExtras(state.selectedId);
    }
    return true;
  }

  function showLoading() {
    els.taskCount.textContent = '读取中';
    els.taskCount.removeAttribute('aria-label');
    els.taskList.innerHTML = `<div class="list-loading" role="status"><span class="action-spinner" aria-hidden="true"></span><span>正在读取星图工单…</span></div>`;
    els.filterRow.innerHTML = '';
    els.detail.innerHTML = `<div class="detail-empty"><span class="detail-empty-icon" aria-hidden="true">${ICON('layers')}</span><h1>正在整理工作台</h1><p>同步本地任务投影与工单上下文，请稍候。</p></div>`;
  }

  function showLoadError(message) {
    els.taskCount.textContent = '加载失败';
    els.taskCount.removeAttribute('aria-label');
    els.taskList.innerHTML = `<div class="list-empty"><span class="list-empty-icon" aria-hidden="true">${ICON('alert')}</span><h2>暂时读不到任务</h2><p>${esc(message)}</p><button class="btn-inline" type="button" data-retry-load>重新加载</button></div>`;
    els.detail.innerHTML = detailEmptyHtml();
  }

  /* ------------------------------------------------------------------------
     Derived task state
     ------------------------------------------------------------------------ */

  function workspaceOf(task) {
    return wsById[task.wsId] || { id: 'unassigned', name: '未分配', autoEnabled: false };
  }

  function uiOf(task) {
      if (task.group === 'closed') {
      const done = task.closedState === 'done';
      return { group: 'closed', tone: done ? 'done' : 'closed', cardText: done ? '已完成' : '已关闭', infoText: done ? '已完成' : '已关闭' };
    }
    if (task.group === 'manual') {
      const manual = manualMetaOf(task);
      return { group: 'manual', tone: manual.tone, cardText: manual.label, infoText: manual.label, manual };
    }
    if (task.group === 'plan') {
      return { group: 'plan', tone: 'plan', cardText: '待批方案', infoText: '待批方案' };
    }
    if (task.group === 'review') {
      return { group: 'review', tone: 'review', cardText: '待验收', infoText: '待验收' };
    }
    if (task.group === 'running') {
      if (task.rawStatus === 'SYNCED') return { group: 'running', tone: 'queued', cardText: '待分诊', infoText: '待分诊' };
      const label = task.rawStatus === 'TRIAGING' ? '分诊中' : '会话中';
      return { group: 'running', tone: 'running', cardText: label, infoText: label };
    }
    if (task.group === 'failed') {
      if (task.rawStatus === 'BLOCKED') return { group: 'failed', tone: 'plan', cardText: '已阻塞', infoText: '等待人工' };
      return { group: 'failed', tone: 'danger', cardText: '执行异常', infoText: '执行异常' };
    }
    const ws = workspaceOf(task);
    if (ws.autoEnabled) return { group: 'queued', tone: 'queued', cardText: '排队中', infoText: '排队中' };
    return { group: 'queued', tone: 'waiting', cardText: '尚未执行', infoText: '尚未执行' };
  }

  function workspaceCount(wsId) {
    if (wsId === 'unassigned') return activeTasks.filter(task => !wsById[task.wsId]).length;
    return activeTasks.filter(task => task.wsId === wsId).length;
  }

  function isMobileView() {
    return window.matchMedia('(max-width: 900px)').matches;
  }

  function isOverlayRail() {
    return window.matchMedia('(max-width: 1199px)').matches;
  }

  /* ------------------------------------------------------------------------
     View / filtering
     ------------------------------------------------------------------------ */

  function ensureSelection() {
    const keyword = state.keyword.trim().toLowerCase();
    const hasDropdownFilter = Object.values(state.filters).some(Boolean);
    const narrowFilterActive = Boolean(keyword) || hasDropdownFilter;

    const visible = activeTasks.filter(task => {
      if (state.wsFilter === 'unassigned') {
        if (wsById[task.wsId]) return false;
      } else if (state.wsFilter !== 'all' && task.wsId !== state.wsFilter) return false;

      const ui = uiOf(task);
      const ws = workspaceOf(task);

      if (state.filters.status) {
        if (state.filters.status === 'manual') {
          if (ui.group !== 'manual') return false;
        } else if (ui.group !== state.filters.status) {
          return false;
        }
      }
      if (state.filters.type && task.type !== state.filters.type) return false;
      if (!matchesOwnerScope(task, state.filters.ownership)) return false;
      if (state.filters.time) {
        const limit = TIME_LIMIT[state.filters.time];
        if (task.days > limit) return false;
      }
      if (state.filters.priority && task.priority !== state.filters.priority) return false;

      if (keyword) {
        const hay = `${task.displayId || task.id} ${task.title} ${task.owner} ${ws.name}`.toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });
    visible.sort(defaultTaskOrder);

    let closedVisible = [];
    if (!narrowFilterActive) {
      closedVisible = closedTasks.filter(task => state.wsFilter === 'all'
        || (state.wsFilter === 'unassigned' ? !wsById[task.wsId] : task.wsId === state.wsFilter));
      closedVisible.sort(defaultTaskOrder);
    }

    const current = taskById[state.selectedId];
    let sel = null;

    if (current) {
      if (current.group === 'closed') {
        if (!narrowFilterActive && state.expandedGroups.closed && closedVisible.some(t => t.id === current.id)) {
          sel = current;
        }
      } else if (visible.some(t => t.id === current.id)) {
        sel = current;
      }
    }

    if (!sel && visible.length) sel = visible[0];
    state.selectedId = sel ? sel.id : null;

    return {
      visible,
      closedVisible,
      sel,
      ui: sel ? uiOf(sel) : null,
      narrowFilterActive
    };
  }

  /* ------------------------------------------------------------------------
     Left rail
     ------------------------------------------------------------------------ */

  function renderRail() {
    const rows = [];
    const overview = els.app.querySelector('.overview-stats');
    if (overview) {
      const spaces = overview.querySelector('[data-overview-spaces]');
      const tasksNode = overview.querySelector('[data-overview-tasks]');
      if (spaces) spaces.textContent = String(WORKSPACES.length);
      if (tasksNode) tasksNode.textContent = String(activeTasks.length);
    }

    rows.push(`
      <div class="ws-row" data-ws-row="all">
        <button class="ws-select" type="button" data-ws-select="all">
          <span class="ws-index" aria-hidden="true">${ICON('layers')}</span>
          <span class="ws-name">全部工作空间</span>
        </button>
        <span class="ws-count">${activeTasks.length}</span>
      </div>`);

    const unassignedCount = workspaceCount('unassigned');
    rows.push(`
      <div class="ws-row${unassignedCount === 0 ? ' is-zero' : ''}" data-ws-row="unassigned">
        <button class="ws-select" type="button" data-ws-select="unassigned">
          <span class="ws-index" aria-hidden="true">${ICON('inbox')}</span>
          <span class="ws-name">未分配</span>
        </button>
        <span class="ws-count">${unassignedCount}</span>
      </div>`);

    WORKSPACES.forEach((ws, index) => {
      rows.push(`
        <div class="ws-row has-sync${workspaceCount(ws.id) === 0 ? ' is-zero' : ''}" data-ws-row="${esc(ws.id)}">
          <button class="ws-select" type="button" data-ws-select="${esc(ws.id)}">
            <span class="ws-index" aria-hidden="true">${pad2(index + 1)}</span>
            <span class="ws-name">${esc(ws.name)}</span>
          </button>
          <span class="ws-count">${workspaceCount(ws.id)}</span>
          <button class="ws-sync" type="button" data-ws-sync="${esc(ws.id)}" aria-label="仅同步工作空间「${esc(ws.name)}」" title="仅同步「${esc(ws.name)}」">${ICON('refresh')}</button>
        </div>`);
    });

    els.wsList.innerHTML = rows.join('');
  }

  function updateRailSelection() {
    els.wsList.querySelectorAll('.ws-row').forEach(row => {
      const on = row.dataset.wsRow === state.wsFilter;
      row.classList.toggle('is-selected', on);
      const button = row.querySelector('.ws-select');
      if (on) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    });
  }

  function closeRail(restoreFocus) {
    if (!state.railOpen) return;
    state.railOpen = false;
    els.app.classList.remove('is-rail-open');
    els.railToggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) els.railToggle.focus({ preventScroll: true });
  }

  function openRail() {
    state.railOpen = true;
    els.app.classList.add('is-rail-open');
    els.railToggle.setAttribute('aria-expanded', 'true');
    const target = els.wsList.querySelector('.ws-row.is-selected .ws-select') || els.wsList.querySelector('.ws-select');
    if (target) target.focus({ preventScroll: true });
  }

  function messageOf(error, fallback) {
    return error && typeof error === 'object' && error.message ? error.message : (fallback || '操作失败');
  }

  function syncSummary(run) {
    const value = run || {};
    const partial = value.status && value.status !== 'ok';
    const bits = [];
    if (value.added !== undefined) bits.push(`新增 ${value.added}`);
    if (value.changed !== undefined) bits.push(`变更 ${value.changed}`);
    if (value.closed !== undefined) bits.push(`关闭 ${value.closed}`);
    if (value.removed) bits.push(`移除 ${value.removed}`);
    if (value.failed) bits.push(`失败 ${value.failed}`);
    return { partial, text: bits.length ? bits.join(' · ') : '' };
  }

  async function refreshSingleWorkspace(button) {
    const wsId = button.dataset.wsSync;
    const ws = wsById[wsId];
    if (!ws || state.syncingWs[wsId]) return;

    const refocus = document.activeElement === button;
    state.syncingWs[wsId] = true;
    button.disabled = true;
    button.classList.add('is-syncing');
    button.setAttribute('aria-busy', 'true');
    try {
      const inScene = activeTasks.filter(task => task.wsId === wsId);
      const names = [...new Set([ws.name, ...inScene.map(task => task.rawTicket?.projectName).filter(Boolean)])].filter(Boolean);
      let res = await rpc('sync', { kind: 'manual', projectNames: names });
      let toastText = '';
      let tone = 'ok';
      if (res.ok) {
        const run = res.value || {};
        const sum = syncSummary(run);
        tone = sum.partial ? 'warn' : 'ok';
        toastText = `「${ws.name}」已同步${sum.text ? ' · ' + sum.text : ''}`;
      } else {
        // 工作空间名不一定是星图项目名：退化为重新拉取该空间已有工单。
        const ids = inScene.map(task => task.ticketId).slice(0, 50);
        if (!ids.length) throw new Error(messageOf(res.error, '同步失败'));
        const fallback = await rpc('refreshTickets', { ticketIds: ids });
        if (!fallback.ok) throw new Error(messageOf(fallback.error, '同步失败'));
        const okCount = (Array.isArray(fallback.value) ? fallback.value : []).filter(item => item.ok).length;
        toastText = `「${ws.name}」已刷新 ${okCount} 条工单`;
      }
      if (disposed) return;
      await loadData();
      showToast(toastText, tone);
      if (refocus) {
        const next = els.wsList.querySelector(`[data-ws-sync="${wsId}"]`);
        if (next) next.focus({ preventScroll: true });
      }
    } catch (error) {
      if (disposed) return;
      showToast(`同步失败：${messageOf(error, '请稍后重试')}`, 'error');
      if (refocus && button.isConnected) button.focus({ preventScroll: true });
    } finally {
      delete state.syncingWs[wsId];
      if (!disposed) {
        const live = els.wsList.querySelector(`[data-ws-sync="${wsId}"]`);
        if (live) { live.disabled = false; live.classList.remove('is-syncing'); live.removeAttribute('aria-busy'); }
      }
    }
  }

  async function syncAll() {
    if (state.syncing) return;
    const refocus = document.activeElement === els.syncBtn;
    state.syncing = true;
    updateHeadTop();
    try {
      const res = await rpc('sync', { kind: 'manual' });
      if (disposed) return;
      if (!res.ok) {
        showToast(`同步失败：${messageOf(res.error, '请稍后重试')}`, 'error');
        return;
      }
      const sum = syncSummary(res.value);
      await loadData();
      showToast(`同步${sum.partial ? '部分完成' : '完成'}${sum.text ? ' · ' + sum.text : ''}`, sum.partial ? 'warn' : 'ok');
    } catch (error) {
      if (!disposed) showToast(`同步失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      state.syncing = false;
      if (!disposed) {
        updateHeadTop();
        if (refocus) els.syncBtn.focus({ preventScroll: true });
      }
    }
  }

  /* Light auto-refresh, like the legacy inbox: background execution and
     scheduled syncs change task state without a page reload. Polling never
     runs while the operator is composing a write or has advanced controls open. */
  async function autoRefresh() {
    if (disposed || !state.loaded || document.hidden || state.syncing) return;
    if (Object.keys(state.syncingWs).length || state.dispatchingId || state.actionBusy || state.pendingToggle) return;
    if (state.configOpen || state.preview || state.infoOpen || state.filterMenu) return;
    const focused = document.activeElement;
    if (focused && (els.filterRow.contains(focused) || els.wsList.contains(focused) || els.detail.contains(focused))) return;
    const focusedTask = focused && els.taskList.contains(focused) && focused.matches('.task-card') ? focused.dataset.taskId : '';
    const updated = await loadData({ background: true });
    if (updated && focusedTask && !disposed) {
      const card = els.taskList.querySelector(`[data-task-id="${CSS.escape(String(focusedTask))}"]`);
      if (card && !document.activeElement?.closest?.('.drawer-layer')) card.focus({ preventScroll: true });
    }
  }

  /* ------------------------------------------------------------------------
     Header, search, filter controls
     ------------------------------------------------------------------------ */

  function updateHeadTop(view) {
    const current = view || state.view || ensureSelection();
    els.taskCount.textContent = `${current.visible.length} / ${activeTasks.length}`;
    els.taskCount.setAttribute('aria-label', `当前显示 ${current.visible.length} 条，共 ${activeTasks.length} 条`);
    els.syncText.textContent = state.lastSync ? `上次同步 ${state.lastSync}` : '尚未同步';
    els.syncBtn.disabled = state.syncing;
    els.syncBtn.classList.toggle('is-syncing', state.syncing);
    els.syncBtn.setAttribute('aria-busy', state.syncing ? 'true' : 'false');
    els.syncLabel.textContent = state.syncing ? '同步中…' : '立即同步';
  }

  function updateQueryNote() {
    const count = (state.keyword.trim() ? 1 : 0) + Object.values(state.filters).filter(Boolean).length;
    els.queryNote.hidden = count === 0;
    if (count > 0) els.queryNoteText.textContent = `已应用 ${count} 项筛选`;
  }

  function updateSearchUI() {
    const hasValue = els.search.value.length > 0;
    els.searchHint.hidden = hasValue;
    els.searchClear.hidden = !hasValue;
  }

  function initFilters() {
    els.filterRow.innerHTML = Object.entries(FILTERS).map(([key, config]) => {
      const options = config.options.map(option => `
        <button class="filter-option" type="button" role="option" data-filter-option="${esc(key)}" data-value="${esc(option.value)}" aria-selected="${option.value === state.filters[key]}">
          <span>${esc(option.label)}</span>${ICON('check')}
        </button>`).join('');

      return `
        <div class="filter" data-filter="${esc(key)}">
          <button class="filter-trigger" id="filter-trigger-${esc(key)}" type="button" data-filter-trigger="${esc(key)}" aria-haspopup="listbox" aria-expanded="false" aria-controls="filter-menu-${esc(key)}" aria-label="${esc(config.label)}筛选">
            <span class="filter-label">${esc(config.label)}</span>
            ${ICON('chevron-down', 'filter-chevron')}
          </button>
          <div class="filter-menu${config.align === 'right' ? ' is-right' : ''}" id="filter-menu-${esc(key)}" role="listbox" aria-label="${esc(config.label)}选项" hidden>
            ${options}
          </div>
        </div>`;
    }).join('');
    syncFilterUI();
  }

  function syncFilterUI() {
    Object.entries(FILTERS).forEach(([key, config]) => {
      const value = state.filters[key];
      const chosen = config.options.find(o => o.value === value) || config.options[0];
      const trigger = els.filterRow.querySelector(`[data-filter-trigger="${key}"]`);
      const menu = els.filterRow.querySelector(`#filter-menu-${key}`);
      if (!trigger || !menu) return;
      trigger.querySelector('.filter-label').textContent = value ? chosen.label : config.label;
      trigger.classList.toggle('is-active', Boolean(value));
      trigger.setAttribute('aria-expanded', state.filterMenu === key ? 'true' : 'false');
      menu.hidden = state.filterMenu !== key;
      menu.querySelectorAll('.filter-option').forEach(option => {
        option.setAttribute('aria-selected', option.dataset.value === value ? 'true' : 'false');
      });
    });
  }

  function closeFilterMenu(restoreFocus) {
    const key = state.filterMenu;
    if (!key) return;
    state.filterMenu = null;
    syncFilterUI();
    if (restoreFocus) {
      const trigger = els.filterRow.querySelector(`[data-filter-trigger="${key}"]`);
      if (trigger) trigger.focus({ preventScroll: true });
    }
  }

  function openFilterMenu(key, focusEdge) {
    if (!FILTERS[key]) return;
    if (state.filterMenu && state.filterMenu !== key) {
      state.filterMenu = null;
    }
    state.filterMenu = key;
    syncFilterUI();
    const menu = els.filterRow.querySelector(`#filter-menu-${key}`);
    if (!menu) return;
    const options = Array.from(menu.querySelectorAll('.filter-option'));
    const selected = options.find(option => option.getAttribute('aria-selected') === 'true');
    const target = focusEdge === 'last' ? options[options.length - 1] : (focusEdge === 'first' ? options[0] : (selected || options[0]));
    if (target) target.focus({ preventScroll: true });
  }

  function chooseFilter(key, value) {
    if (!FILTERS[key]) return;
    state.filters[key] = value;
    state.filterMenu = null;
    syncFilterUI();
    updateAll();
    const trigger = els.filterRow.querySelector(`[data-filter-trigger="${key}"]`);
    if (trigger) trigger.focus({ preventScroll: true });
  }

  function clearAllFilters() {
    state.wsFilter = 'all';
    state.keyword = '';
    els.search.value = '';
    Object.keys(state.filters).forEach(key => { state.filters[key] = ''; });
    state.filterMenu = null;
    state.infoOpen = false;
    updateSearchUI();
    syncFilterUI();
    updateAll();
    const card = els.taskList.querySelector('.task-card.is-selected');
    if (card) card.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------------
     Task list
     ------------------------------------------------------------------------ */

  function statusTagHtml(ui) {
    return `<span class="status-tag tone-${ui.tone}"><span class="dot" aria-hidden="true"></span>${esc(ui.cardText)}</span>`;
  }

  function copyButtonContent() {
    return `${ICON('copy', 'copy-icon-idle')}${ICON('check', 'copy-icon-done')}`;
  }

  function taskCardHtml(task, ui) {
    const ws = workspaceOf(task);
    const selected = state.selectedId === task.id;
    const copied = copiedId === task.id;
    return `
      <div class="task-item">
        <button class="task-card${selected ? ' is-selected' : ''}" type="button" data-task-id="${esc(task.id)}" aria-pressed="${selected}">
          <span class="task-top">
            <span class="task-id">${esc(task.displayId || task.id)}</span>
            ${priorityHtml(task.priority)}
            <span class="task-age">${esc(task.ageText)}</span>
          </span>
          <span class="task-title">${esc(task.title)}</span>
          <span class="task-meta">
            <span class="meta-workspace">${ICON('grid')}<span>${esc(ws.name)}</span></span>
            <span class="meta-dot" aria-hidden="true"></span>
            <span class="meta-owner">${ICON('user')}<span>${esc(task.owner)}</span></span>
            ${statusTagHtml(ui)}
          </span>
        </button>
        <button class="task-copy${copied ? ' is-copied' : ''}" type="button" data-copy-id="${esc(task.id)}" aria-label="${copied ? '已复制' : '复制'}工单编号 ${esc(task.displayId || task.id)}" title="${copied ? '已复制' : '复制工单编号'}">
          ${copyButtonContent()}
        </button>
      </div>`;
  }

  function groupHtml(group, isOpen) {
    const itemsHtml = group.items.map(task => taskCardHtml(task, uiOf(task))).join('');
    const itemsId = `group-items-${group.key}`;
    return `
      <section class="group" data-group="${esc(group.key)}">
        <button class="group-toggle" type="button" data-group-toggle="${esc(group.key)}" aria-expanded="${isOpen}" aria-controls="${itemsId}">
          ${ICON('chevron-down', 'group-chevron')}
          <span class="group-name">${esc(group.title)}</span>
          ${group.sub ? `<span class="group-sub">${esc(group.sub)}</span>` : ''}
          <span class="group-count">${group.items.length}</span>
        </button>
        <div class="group-items" id="${itemsId}"${isOpen ? '' : ' hidden'}>${itemsHtml}</div>
      </section>`;
  }

  function renderTaskList(view) {
    if (!view.visible.length) {
      const isUnassigned = state.wsFilter === 'unassigned';
      const filtering = Boolean(state.keyword.trim()) || Object.values(state.filters).some(Boolean) || state.wsFilter !== 'all';
      if (!activeTasks.length && !closedTasks.length) {
        els.taskList.innerHTML = `
          <div class="list-empty">
            <span class="list-empty-icon" aria-hidden="true">${ICON('inbox')}</span>
            <h2>还没有同步到工单</h2>
            <p>点击上方「立即同步」从星图拉取归属于你的任务；首次同步会按场景规则完成静默分诊。</p>
          </div>`;
        return;
      }
      els.taskList.innerHTML = `
        <div class="list-empty">
          <span class="list-empty-icon" aria-hidden="true">${ICON('filter-off')}</span>
          <h2>${isUnassigned ? '未分配下暂无任务' : '没有符合条件的任务'}</h2>
          <p>${isUnassigned ? '当前工单都已归属到具体空间。可以回到全部工作空间继续查看。' : '试试减少筛选条件，或清除关键词后重新查找。'}</p>
          ${filtering ? '<button class="btn-inline" type="button" data-clear-all>查看全部任务</button>' : ''}
        </div>`;
      return;
    }

    const groups = [];
    const pick = group => view.visible.filter(t => t.group === group).sort(defaultTaskOrder);
    const add = (key, title, sub) => {
      const items = pick(key);
      if (items.length) groups.push({ key, title, sub, items });
    };
    add('running', '后台执行中', '会话中');
    add('queued', '待执行（排队中）', '未开跑');
    add('plan', '待批方案', '等你决定');
    add('review', '待验收结果', '等你采纳');
    add('failed', '执行异常', '需人工关注');
    add('manual', '人工跟进 · 不派单', '无需 Agent 执行');
    add('result', '已出结果 · 待复核关闭', '等待任务发起人确认');
    if (view.closedVisible.length) groups.push({ key: 'closed', title: '已关闭（只读）', sub: '归档 · 不计入清单', items: view.closedVisible });

    els.taskList.innerHTML = groups.map(group => groupHtml(group, state.expandedGroups[group.key] !== false)).join('');
  }

  function toggleGroup(key) {
    state.expandedGroups[key] = !(state.expandedGroups[key] !== false);
    updateAll();
    const toggle = els.taskList.querySelector(`[data-group-toggle="${key}"]`);
    if (toggle) toggle.focus({ preventScroll: true });
  }

  function selectTask(taskId, options) {
    const settings = options || {};
    const task = taskById[taskId];
    if (!task) return;

    state.selectedId = taskId;
    state.infoOpen = false;
    state.reviseText = '';
    state.flowTarget = '';
    state.flowPreview = null;
    state.flowOptions = null;
    state.hoursInput = '';
    state.rateInput = '';
    state.bindSessionText = '';
    state.bindSessionError = '';
    updateAll();

    if (isMobileView()) {
      els.app.classList.add('is-detail-open');
      els.detail.scrollTop = 0;
      const title = els.detail.querySelector('.detail-title');
      if (title) title.focus({ preventScroll: true });
      return;
    }

    if (settings.restoreFocus !== false) {
      const card = els.taskList.querySelector(`[data-task-id="${taskId}"]`);
      if (card) card.focus({ preventScroll: true });
    }
  }

  function goBackToList() {
    if (!els.app.classList.contains('is-detail-open')) return;
    els.app.classList.remove('is-detail-open');
    const card = els.taskList.querySelector(`[data-task-id="${state.selectedId}"]`) || els.taskList.querySelector('.task-card');
    if (card) card.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------------
     Detail rendering
     ------------------------------------------------------------------------ */

  function infoStripHtml(task, ui, ws) {
    const open = state.infoOpen;
    const count = task.attachments.length;
    return `
      <section class="info-strip${open ? ' is-open' : ''}" aria-label="工单信息">
        <button class="info-summary" id="infoToggle" type="button" aria-expanded="${open}" aria-controls="ticketInfoBody">
          <span class="info-label">${ICON('file')}工单信息</span>
          <span class="info-divider" aria-hidden="true"></span>
          <span class="info-fields">
            <span class="info-field"><span class="info-key">状态</span><span class="info-status-dot tone-${ui.tone}" aria-hidden="true"></span><span class="info-val">${esc(ui.infoText)}</span></span>
            <span class="info-field"><span class="info-key">类型</span><span class="info-val mono">${esc(task.type)}</span></span>
            <span class="info-field">${priorityHtml(task.priority)}</span>
            <span class="info-field"><span class="info-key">空间</span><span class="info-val">${esc(ws.name)}</span></span>
            <span class="info-field"><span class="info-key">附件</span><span class="info-val">${count}</span></span>
            <span class="info-field"><span class="info-key">时间</span><span class="info-val">${esc(task.updatedAt.slice(5))}</span></span>
          </span>
          <span class="info-toggle"><span>${open ? '收起' : '展开'}</span>${ICON('chevron-down')}</span>
        </button>
        <div class="info-body" id="ticketInfoBody"${open ? '' : ' hidden'}>
          ${infoBodyHtml(task, ws)}
        </div>
      </section>`;
  }

  function infoBodyHtml(task, ws) {
    const ticket = task.rawTicket || {};
    const fact = (label, value) => `<div class="info-fact"><dt>${esc(label)}</dt><dd>${esc(value === '' || value === null || value === undefined ? '—' : value)}</dd></div>`;
    const people = (ticket.members || []).map(id => ticket.memberNames?.[id] || id).join('、');
    const typeLabel = TYPE_LABEL[ticket.type] || ticket.typeName || ticket.type || '—';
    const statusLabel = ticket.processStatusName || ticket.processStatus || '—';
    const closeLabel = ticket.closeStatus === 1 ? '已完结' : '未完结';
    const files = task.attachments.length
      ? task.attachments.map(file => {
          const busy = state.attachBusy === String(file.id);
          return `
          <button class="file-item${busy ? ' is-busy' : ''}" type="button" data-attachment-id="${esc(file.id)}" title="${file.cached ? '已缓存到本地，点击查看' : '点击读取并预览附件'}"${busy ? ' disabled' : ''}>
            <span class="file-ext" aria-hidden="true">${esc(file.ext || 'FILE')}</span>
            <span class="file-name">${esc(state.attachNames[file.id] || file.name)}</span>
            <span class="file-size">${esc(file.sizeText || fileSizeText(file.size))}</span>
          </button>`;
        }).join('')
      : '<p class="files-empty">这条工单暂时没有附件。</p>';
    const syncingAttachments = state.attachBusy === 'sync';

    return `
      <div class="info-grid">
        <div class="info-summary-text">
          <p class="info-overline">事项摘要</p>
          <p class="info-description">${esc(task.description)}</p>
        </div>
        <dl class="info-facts">
          ${fact('负责人', ticket.headName || ticket.head || task.owner)}
          ${fact('测试负责人', ticket.testHeadName || ticket.testHead)}
          ${fact('类型', typeLabel)}
          ${fact('星图流程状态', statusLabel)}
          ${fact('完成率 / 完结', `${Number(ticket.completeRate ?? 0)}% · ${closeLabel}`)}
          ${fact('星图优先级 / 严重性', [ticket.remotePriority, ticket.severity].filter(v => v !== '' && v !== null && v !== undefined).join(' / '))}
          ${fact('创建人', ticket.creator)}
          ${fact('成员', people)}
          ${fact('所属项目', ticket.projectName)}
          ${fact('模块 / 版本', [ticket.moduleName, ticket.versionName].filter(Boolean).join(' / '))}
          ${fact('计划起止', [ticket.plannedStartAt, ticket.plannedEndAt].filter(Boolean).join(' → '))}
          ${fact('星图创建时间', ticket.createTime)}
          ${fact('所属空间', ws.name)}
          ${fact('最近更新', task.updatedAt)}
          ${ticket.lastRefreshAt ? fact('上次刷新本工单', shortStamp(ticket.lastRefreshAt)) : ''}
        </dl>
      </div>
      <div class="info-files">
        <div class="info-files-title">${ICON('paperclip')}<span>附件明细 · ${task.attachments.length}</span>
          ${task.archived ? '' : `<span class="files-toolbar"><button class="files-sync${syncingAttachments ? ' is-busy' : ''}" type="button" data-sync-attachments="${esc(task.ticketId)}"${syncingAttachments ? ' disabled' : ''}>${ICON('refresh', syncingAttachments ? 'is-spinning' : '')}<span>${syncingAttachments ? '同步中…' : '同步附件'}</span></button></span>`}
        </div>
        <div class="file-list">${files}</div>
      </div>
      ${opsHtml(task)}`;
  }

  /* Inline ticket operations: the v4 surface keeps every existing write action,
     but tucks them into the expanded ticket information so the default view stays calm. */
  function opsHtml(task) {
    if (task.archived) {
      return `<div class="ops-block"><p class="ops-title">${ICON('lock')}工单操作<span class="ops-readonly">只读归档</span></p><p class="ops-hint">星图事项已完成或关闭，本页不再提供派发、填工时或回写。</p></div>`;
    }
    const ticket = task.rawTicket || {};
    const busy = state.actionBusy;
    const hoursBusy = busy === 'hours';
    const flowBusy = busy === 'flow-preview' || busy === 'flow-publish';
    const reassignBusy = busy === 'reassign';
    const refreshBusy = busy === 'refresh-ticket';
    // One write at a time: while any RPC is in flight, lock every sibling control.
    const controlsLocked = Boolean(busy);
    const statuses = Array.isArray(state.flowOptions?.statuses) ? state.flowOptions.statuses : [];
    const flowPlaceholder = state.flowLoading ? '读取可流转状态…' : (statuses.length ? '选择目标状态…' : '暂无可流转状态');
    const warnText = Array.isArray(state.flowOptions?.warnings) ? state.flowOptions.warnings.join('；') : '';
    const preview = state.flowPreview;
    const spaceOptions = [`<option value="">未分配</option>`].concat(WORKSPACES.map(ws => `<option value="${esc(ws.id)}"${ws.id === task.wsId ? ' selected' : ''}>${esc(ws.name)}</option>`)).join('');
    const statusOptions = [`<option value="">${esc(flowPlaceholder)}</option>`].concat(statuses.map(s => `<option value="${esc(s.code)}"${state.flowTarget === s.code ? ' selected' : ''}>${esc(s.name || s.code)}</option>`)).join('');

    return `
      <div class="ops-block">
        <p class="ops-title">${ICON('sliders')}工单操作<span class="ops-readonly">真实写入星图 · 慎重复核</span></p>
        <div class="ops-row" aria-label="调整工作空间">
          <label class="ops-label" for="xta-op-reassign">所属空间</label>
          <select class="ops-select" id="xta-op-reassign" data-op="reassign"${controlsLocked ? ' disabled' : ''} aria-label="调整工作空间">${spaceOptions}</select>
          ${reassignBusy ? '<span class="action-spinner" aria-label="正在保存"></span>' : ''}
        </div>
        <div class="ops-row" aria-label="登记今日工时">
          <label class="ops-label" for="xta-op-hours">今日工时</label>
          <input class="ops-input" id="xta-op-hours" data-op-field="hours" type="number" min="0" step="0.5" value="${esc(state.hoursInput)}" placeholder="${esc(String(ticket.remoteHours ?? 0))}" aria-label="今日工时（小时）"${controlsLocked ? ' disabled' : ''}>
          <span class="ops-unit">小时</span>
          <button class="ops-btn" type="button" data-op="submit-hours"${hoursBusy || busy ? ' disabled' : ''}>${hoursBusy ? '提交中…' : '提交工时'}</button>
          <button class="ops-btn" type="button" data-op="refresh-ticket"${refreshBusy || busy ? ' disabled' : ''} title="只从星图重新读取这一条工单的最新信息与附件；不拉取同项目的其他工单">${ICON('refresh', refreshBusy ? 'is-spinning' : '')}<span>${refreshBusy ? '刷新中…' : '刷新本工单'}</span></button>
        </div>
        <div class="ops-row" aria-label="流转星图状态">
          <label class="ops-label" for="xta-op-flow">流转到</label>
          <select class="ops-select" id="xta-op-flow" data-op="flow-target"${controlsLocked || state.flowLoading ? ' disabled' : ''}>${statusOptions}</select>
          <label class="ops-label" for="xta-op-rate">完成率</label>
          <input class="ops-input" id="xta-op-rate" data-op-field="rate" type="number" min="0" max="100" step="5" value="${esc(state.rateInput || '')}" placeholder="${esc(String(ticket.completeRate ?? 0))}" aria-label="完成率（百分比）"${controlsLocked ? ' disabled' : ''}>
          <span class="ops-unit">%</span>
        </div>
        <div class="ops-row">
          <button class="ops-btn${preview ? ' is-primary' : ''}" type="button" data-op="flow-preview"${!state.flowTarget || flowBusy || Boolean(busy) ? ' disabled' : ''}>${busy === 'flow-preview' ? '生成预览中…' : '预览回写'}</button>
          ${preview ? `<button class="ops-btn is-danger-quiet" type="button" data-op="flow-publish"${flowBusy ? ' disabled' : ''}>${busy === 'flow-publish' ? '回写中…' : '确认回写星图'}</button>` : ''}
          ${warnText ? `<p class="ops-hint">${esc(warnText)}</p>` : ''}
        </div>
        ${preview ? `<div class="ops-plan"><strong>回写预览 · 确认后才会写入星图</strong>将执行 ${Array.isArray(preview.steps) ? preview.steps.length : 0} 步：${esc((preview.operations ?? []).join('、') || '—')}${Array.isArray(preview.warnings) && preview.warnings.length ? `<div class="ops-plan-warn">${esc(preview.warnings.join('；'))}</div>` : ''}</div>` : ''}
        <p class="ops-hint">工时按星图当天实际值合并，不会覆盖他人填写；完成率留空时不回写，避免把已有进度覆盖成 0。</p>
      </div>`;
  }

  function signalRailHtml(steps) {
    return `
      <ol class="signal-rail" aria-label="执行进度">
        ${steps.map(step => {
          const stateClass = step.state === 'done' ? ' is-done' : step.state === 'active' ? ' is-active' : ' is-idle';
          const nodeIcon = step.state === 'done' ? ICON('check') : step.state === 'active' ? ICON(step.icon || 'clock') : '';
          return `
            <li class="signal-step${stateClass}">
              <span class="signal-node" aria-hidden="true">${nodeIcon}</span>
              <span class="signal-label">${esc(step.label)}</span>
              <span class="signal-sub">${esc(step.sub)}</span>
            </li>`;
        }).join('')}
      </ol>`;
  }

  function dispatchButtonHtml(task, label, busyLabel) {
    const busy = state.dispatchingId === task.id;
    const locked = Boolean(state.actionBusy) || Boolean(state.bindingSessionId);
    return `
      <button class="btn btn-primary" id="dispatchBtn" type="button" data-dispatch="${esc(task.id)}"${busy || locked ? ' disabled' : ''}${busy ? ' aria-busy="true"' : ''}>
        ${ICON(busy ? 'refresh' : 'arrow-right', busy ? 'is-spinning' : '')}
        <span>${busy ? busyLabel : label}</span>
      </button>`;
  }

  function bindSessionHtml(task) {
    const busy = state.bindingSessionId === task.id;
    const locked = Boolean(state.actionBusy) || Boolean(state.dispatchingId) || Boolean(state.bindingSessionId);
    const value = state.bindSessionText || '';
    const error = state.bindSessionError || '';
    return `
      <div class="release-row release-row--quiet bind-session-row">
        <div class="release-copy">
          <div class="release-name"><h3>绑定现有会话</h3><span class="scope-tag is-neutral">复用原会话</span></div>
          <p>复制已有会话 ID（session-…）粘贴到下方，直接绑定到当前任务；不会创建新会话，也不会向该会话发送指令。</p>
          <div class="revise-field bind-field">
            <input class="revise-input bind-input" type="text" data-op-field="bind-session" value="${esc(value)}" placeholder="粘贴现有会话 ID，例如 session-…" aria-label="现有会话 ID" autocomplete="off" spellcheck="false"${locked ? ' disabled' : ''}>
            <button class="btn btn-secondary" type="button" data-bind-session="${esc(task.id)}"${locked ? ' disabled' : ''}${busy ? ' aria-busy="true"' : ''}>${busy ? '<span class="action-spinner" aria-hidden="true"></span><span>绑定中…</span>' : `${ICON('terminal')}<span>绑定会话</span>`}</button>
          </div>
          ${error ? `<p class="revise-hint bind-error" role="alert">${esc(error)}</p>` : '<p class="revise-hint">填入完整会话 ID 后点击绑定；绑定后工单进入「执行中」，可继续在原会话提交结果。</p>'}
        </div>
      </div>`;
  }

  function configButtonHtml() {
    return `
      <button class="btn btn-secondary" id="openConfigBtn" type="button" data-open-config>
        <span>前往场景与工作空间</span>${ICON('arrow-up-right')}
      </button>`;
  }

  function executionHtml(task, ui, ws) {
    if (task.group === 'closed') return closedPanelHtml(task);
    if (task.group === 'manual') return manualPanelHtml(task, ui);
    const body = task.group === 'plan' ? planPanelHtml(task, ws)
      : task.group === 'review' ? reviewPanelHtml(task, ws)
        : task.group === 'running' ? runningPanelHtml(task, ws)
          : task.group === 'failed' ? failedPanelHtml(task, ws)
            : ws.autoEnabled ? queuedPanelHtml(task, ws)
              : waitingPanelHtml(task, ws);
    return body.replace(/<\/section>\s*$/, `${correctActionHtml(task, ws)}</section>`);
  }

  /* Any active task with an issued session can be switched to a fresh session,
     including an attached session that has become invalid. Terminal tasks stay read-only. */
  function correctActionHtml(task, ws) {
    if (!task.sessionId && !task.rawTask?.dispatchId) return '';
    if (state.correctOpen && state.correctTaskId === task.id) return '';
    const attached = task.sessionOrigin === 'attached';
    const locked = Boolean(state.actionBusy);
    // 星图流程已到结果终态的任务只等待复核/关闭，不再开启新会话。
    const canSwitch = !task.archived && !isResultTerminalTask(task);
    const switchReady = state.taskSessionSwitch === true;
    return `<div class="xta-correct-entry">
        <div class="xta-correct-copy"><strong>会话失效，或需要重新开始？</strong><span>${attached ? '当前是来源会话绑定。人工确认切换后，旧来源会话仅解除绑定、不取消不归档；同场景新开一个执行会话，旧派单与历史只读保留。' : '当前会话绑定在「' + esc(ws.name) + '」。切换会用同一场景创建新会话；插件创建的旧会话会被停用归档，旧派单与历史只读保留。'}</span></div>
        <div class="xta-correct-actions">
          ${attached ? '' : `<button class="btn btn-secondary" type="button" data-correct-task="${esc(task.id)}"${locked ? ' disabled' : ''}><span>纠正派单</span>${ICON('sliders')}</button>`}
          ${canSwitch ? `<button class="btn btn-secondary" type="button"${switchReady ? ` data-switch-task="${esc(task.id)}"` : ' data-switch-needs-reload'} title="${switchReady ? '人工确认后停用当前绑定并新开执行会话' : '当前宿主尚未加载支持安全切换的插件版本；请重启 DSH 后重试'}"${locked || !switchReady ? ' disabled' : ''}><span>${switchReady ? '切换会话' : '会话切换 · 重启 DSH 后可用'}</span>${ICON('refresh')}</button>` : ''}
        </div>
      </div>`;
  }

  function waitingPanelHtml(task, ws) {
    return `
      <section class="state-panel" data-state="waiting" aria-labelledby="stateTitle">
        <div class="state-head">
          <span class="state-emblem" aria-hidden="true">${ICON('pause')}</span>
          <div class="state-heading">
            <p class="state-eyebrow">等待人工放行</p>
            <h2 class="state-title" id="stateTitle" tabindex="-1">尚未执行</h2>
          </div>
          <span class="policy-pill is-off">${ICON('lock')}自动执行 · 未开启</span>
        </div>
        <p class="state-lead">工单已同步到本机并完成静默分诊。所属空间「${esc(ws.name)}」尚未开启自动执行，因此<strong>没有创建执行会话</strong>，只保留工单与分诊结果。</p>
        ${signalRailHtml([
          { state: 'done', label: '同步入箱', sub: '已同步' },
          { state: 'done', label: '静默分诊', sub: '分诊完成' },
          { state: 'active', icon: 'pause', label: '创建会话', sub: '等待放行' },
          { state: 'idle', label: '开始执行', sub: '未开始' }
        ])}
        <div class="release-area">
          <h3 class="release-title">选择放行方式</h3>
          <div class="release-row release-row--primary">
            <div class="release-copy">
              <div class="release-name"><h3>仅手动派发这一条</h3><span class="scope-tag">仅本次</span></div>
              <p>立即为当前工单创建执行会话，不改变「${esc(ws.name)}」的自动执行策略。</p>
            </div>
            ${dispatchButtonHtml(task, '手动派发这一条', '正在创建会话…')}
          </div>
          ${bindSessionHtml(task)}
          <div class="release-row release-row--quiet">
            <div class="release-copy">
              <div class="release-name"><h3>开启空间自动执行</h3><span class="scope-tag is-neutral">长期生效</span></div>
              <p>前往「配置 → 场景与工作空间」，为这个空间打开自动执行开关。</p>
            </div>
            ${configButtonHtml()}
          </div>
        </div>
      </section>`;
  }

  function queuedPanelHtml(task, ws) {
    return `
      <section class="state-panel" data-state="queued" aria-labelledby="stateTitle">
        <div class="state-head">
          <span class="state-emblem" aria-hidden="true">${ICON('clock')}</span>
          <div class="state-heading">
            <p class="state-eyebrow">自动执行 · 等待调度</p>
            <h2 class="state-title" id="stateTitle" tabindex="-1">排队中</h2>
          </div>
          <span class="policy-pill is-on">${ICON('check')}自动执行 · 已开启</span>
        </div>
        <p class="state-lead">所属空间「${esc(ws.name)}」已开启自动执行，也已完成静默分诊。工单已进入队列，<strong>尚未分配到执行位</strong>；下一轮调度会自动尝试创建会话，通常无需人工操作。</p>
        ${signalRailHtml([
          { state: 'done', label: '同步入箱', sub: '已同步' },
          { state: 'done', label: '静默分诊', sub: '分诊完成' },
          { state: 'active', icon: 'clock', label: '创建会话', sub: '排队中' },
          { state: 'idle', label: '开始执行', sub: '未开始' }
        ])}
        <div class="release-area">
          <h3 class="release-title">想提前开始？</h3>
          <div class="release-row release-row--primary">
            <div class="release-copy">
              <div class="release-name"><h3>提前派发这一条</h3><span class="scope-tag">跳过排队</span></div>
              <p>立即为当前工单创建执行会话，其余任务继续在队列中等待。</p>
            </div>
            ${dispatchButtonHtml(task, '手动派发这一条', '正在创建会话…')}
          </div>
          ${bindSessionHtml(task)}
          <div class="release-row release-row--quiet">
            <div class="release-copy">
              <div class="release-name"><h3>管理自动执行策略</h3><span class="scope-tag is-neutral">已开启</span></div>
              <p>前往「配置 → 场景与工作空间」，可随时调整该空间的自动执行开关。</p>
            </div>
            ${configButtonHtml()}
          </div>
        </div>
      </section>`;
  }

  function inlineMd(text) {
    return esc(text).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }

  function renderMarkdownHtml(text, empty) {
    const source = typeof text === 'string' ? text.replace(/\r\n/g, '\n') : '';
    if (!source.trim()) return `<p class="artifact-empty">${esc(empty || '（暂无内容）')}</p>`;
    const lines = source.split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      if (/^\s*>\s?/.test(line)) {
        const quoted = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) { quoted.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
        out.push(`<blockquote><p>${inlineMd(quoted.join(' '))}</p></blockquote>`);
        continue;
      }
      if (/^\s*```/.test(line)) {
        const lang = line.replace(/^\s*```/, '').trim();
        const body = [];
        i += 1;
        while (i < lines.length && !/^\s*```/.test(lines[i])) { body.push(lines[i]); i += 1; }
        i += 1;
        out.push(`<pre data-lang="${esc(lang)}"><code>${esc(body.join('\n'))}</code></pre>`);
        continue;
      }
      const heading = /^(#{1,4})\s+(.*)$/.exec(line);
      if (heading) {
        const level = Math.min(heading[1].length + 1, 4);
        out.push(`<h${level}>${inlineMd(heading[2])}</h${level}>`);
        i += 1;
        continue;
      }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { out.push('<hr>'); i += 1; continue; }
      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        const ordered = /^\s*\d+\.\s+/.test(line);
        const items = [];
        while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, ''));
          i += 1;
        }
        out.push(`<${ordered ? 'ol' : 'ul'}>${items.map(item => `<li>${inlineMd(item)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*```|\s*>|\s*([-*+]|\d+\.)\s|\s*(-{3,}|\*{3,})\s*$)/.test(lines[i])) {
        para.push(lines[i]); i += 1;
      }
      out.push(`<p>${inlineMd(para.join(' '))}</p>`);
    }
    return out.join('');
  }

  function artifactHtml(title, text, empty, meta) {
    return `
      <div class="artifact-block">
        <div class="artifact-head">${ICON('file')}<span>${esc(title)}</span>${meta ? `<span class="artifact-meta">${esc(meta)}</span>` : ''}</div>
        <div class="artifact-md">${renderMarkdownHtml(text, empty)}</div>
      </div>`;
  }

  function planPanelHtml(task, ws) {
    const busy = state.actionBusy;
    const approving = busy === 'approve';
    const revising = busy === 'revise';
    const locked = Boolean(busy);
    return `
      <section class="state-panel" data-state="plan" aria-labelledby="stateTitle">
        <div class="state-head">
          <span class="state-emblem" aria-hidden="true">${ICON('pause')}</span>
          <div class="state-heading">
            <p class="state-eyebrow">Agent 等待你的决定</p>
            <h2 class="state-title" id="stateTitle" tabindex="-1">待批方案</h2>
          </div>
          <span class="policy-pill is-off">${ICON('clock')}等待批准</span>
        </div>
        <p class="state-lead">Agent 已完成调研并产出改造方案。所属空间「${esc(ws.name)}」中的这条任务<strong>停在人工确认闸门</strong>；批准后才会开始改造，也可以补充意见打回重新调研。</p>
        ${signalRailHtml([
          { state: 'done', label: '同步入箱', sub: '已同步' },
          { state: 'done', label: '静默分诊', sub: '分诊完成' },
          { state: 'active', icon: 'pause', label: '方案评审', sub: '等待批准' },
          { state: 'idle', label: '开始改造', sub: '未开始' }
        ])}
        ${artifactHtml('改造方案', task.planMarkdown, '（方案尚未提交，可等待 Agent 完成或打回重新调研。）', '只读预览')}
        <div class="release-area">
          <h3 class="release-title">决定下一步</h3>
          <div class="release-row release-row--primary">
            <div class="release-copy">
              <div class="release-name"><h3>确认方案并开始改造</h3><span class="scope-tag">本次计划</span></div>
              <p>批准后 Agent 将按方案继续改造并自检；也可以先补充修改意见再决定。</p>
            </div>
            <button class="btn btn-primary" type="button" data-action="approve"${locked ? ' disabled' : ''}>${approving ? `<span class="action-spinner" aria-hidden="true"></span><span>正在批准…</span>` : `${ICON('check')}<span>确认方案并开始改造</span>`}</button>
          </div>
          <div class="release-row release-row--quiet">
            <div class="release-copy">
              <div class="release-name"><h3>有需要调整的地方？</h3><span class="scope-tag is-neutral">打回重做</span></div>
              <p>补充修改意见后由 Agent 重新调研；意见为空时会按当前上下文重新评估。</p>
              <div class="revise-field">
                <input class="revise-input" type="text" data-op-field="revise" value="${esc(state.reviseText)}" placeholder="补充修改意见（可选）…" aria-label="修改意见"${locked ? ' disabled' : ''}>
                <button class="btn btn-secondary" type="button" data-action="revise"${locked ? ' disabled' : ''}>${revising ? '<span class="action-spinner" aria-hidden="true"></span>提交中…' : '打回重新调研'}</button>
              </div>
              <p class="revise-hint"><span class="kbd-chip">Ctrl / ⌘ + Enter</span> 快速批准当前方案</p>
            </div>
          </div>
        </div>
      </section>`;
  }

  function reviewPanelHtml(task, ws) {
    const busy = state.actionBusy;
    const accepting = busy === 'accept';
    const locked = Boolean(busy);
    return `
      <section class="state-panel" data-state="review" aria-labelledby="stateTitle">
        <div class="state-head">
          <span class="state-emblem" aria-hidden="true">${ICON('check')}</span>
          <div class="state-heading">
            <p class="state-eyebrow">Agent 已产出结果</p>
            <h2 class="state-title" id="stateTitle" tabindex="-1">待验收结果</h2>
          </div>
          <span class="policy-pill is-review">${ICON('activity')}等待验收</span>
        </div>
        <p class="state-lead">执行结果已经产出，任务停在<strong>验收闸门</strong>。请对照上方结果与工单要求核对；采纳只会在<strong>本地验收并归档任务</strong>，不会自动回写星图，星图状态仍以同步或工单页明确认为准。</p>
        ${signalRailHtml([
          { state: 'done', label: '同步入箱', sub: '已同步' },
          { state: 'done', label: '静默分诊', sub: '分诊完成' },
          { state: 'done', label: '创建会话', sub: '已创建' },
          { state: 'active', icon: 'check', label: '结果验收', sub: '等待采纳' }
        ])}
        ${artifactHtml('验收结果', task.resultSummary, '（结果摘要尚未提交，可直接打回重做。）', task.sessionId ? '会话已归档' : '会话结果')}
        <div class="release-area">
          <h3 class="release-title">验收这一步</h3>
          <div class="release-row release-row--primary">
            <div class="release-copy">
              <div class="release-name"><h3>本地验收并归档</h3><span class="scope-tag">保留证据</span></div>
              <p>确认结果满足要求后，任务转为本地已完成并只读归档；不会调用星图回写接口。需要回写状态或完成率时，请另在工单页确认。</p>
            </div>
            <button class="btn btn-primary" type="button" data-action="accept"${locked ? ' disabled' : ''}>${accepting ? `<span class="action-spinner" aria-hidden="true"></span><span>正在验收…</span>` : `${ICON('check')}<span>采纳结果并归档</span>`}</button>
          </div>
        </div>
        <p class="revise-hint">验收环节只提供本地验收并归档；不会自动回写星图。若结果需要返工，当前不提供就地打回，请先重新派发一轮尝试，旧记录会继续只读保留。</p>
      </section>`;
  }

  function runningPanelHtml(task, ws) {
    const stage = RUN_STATUS_TEXT[task.rawStatus] || '自动执行中';
    const progress = Math.max(0, Math.min(100, Math.round(Number(task.completeRate) || 0)));
    const synced = task.rawStatus === 'SYNCED';
    const triaging = task.rawStatus === 'TRIAGING';
    const preTriage = synced || triaging;
    const attached = task.sessionOrigin === 'attached';
    const loaded = task.attachments.length ? `（含 ${task.attachments.length} 个附件）` : '';
    const steps = preTriage
      ? [
          { state: 'done', label: '同步入箱', sub: '已同步' },
          synced
            ? { state: 'active', icon: 'clock', label: '静默分诊', sub: '等待开始' }
            : { state: 'active', icon: 'activity', label: '静默分诊', sub: '进行中' },
          { state: 'idle', label: '创建会话', sub: '等待中' },
          { state: 'idle', label: '开始执行', sub: '未开始' }
        ]
      : attached
        ? [
            { state: 'done', label: '完成任务', sub: '来源会话已完成' },
            { state: 'done', label: '生成工单', sub: '已回读同步' },
            { state: 'done', label: '绑定会话', sub: '复用原会话' },
            { state: 'active', icon: 'terminal', label: '继续处理', sub: stage }
          ]
        : [
          { state: 'done', label: '同步入箱', sub: '已同步' },
          { state: 'done', label: '静默分诊', sub: '分诊完成' },
          { state: 'done', label: '创建会话', sub: '已创建' },
          { state: 'active', icon: 'terminal', label: '开始执行', sub: stage }
        ];
    return `
      <section class="state-panel" data-state="running" aria-labelledby="stateTitle">
        <div class="state-head">
          <span class="state-emblem" aria-hidden="true">${ICON('terminal')}</span>
          <div class="state-heading">
            <p class="state-eyebrow">${synced ? '工单已入箱' : triaging ? '静默分诊处理中' : attached ? '来源会话自动绑定' : '执行会话运行中'}</p>
            <h2 class="state-title" id="stateTitle" tabindex="-1">${synced ? '等待分诊' : triaging ? '正在分诊' : attached ? '来源会话已绑定' : '后台执行中'}</h2>
          </div>
          <span class="policy-pill ${synced ? 'is-off' : 'is-live'}">${ICON(synced ? 'clock' : 'activity')}${synced ? '等待调度分诊' : triaging ? '分诊处理中' : attached ? '已绑定 · 不新建会话' : '会话已创建'}</span>
        </div>
        <p class="state-lead">${synced ? '工单已同步到本机，正在等待后台分诊。此阶段<strong>尚未创建执行会话</strong>，也无需人工操作；调度器会在下一轮自动开始分诊。' : triaging ? 'Agent 正在分析工单上下文并判断合适的执行轨道。<strong>分诊完成后</strong>，符合条件的任务会自动创建会话并进入执行。' : attached ? `这条工单由来源会话完成任务后生成，已自动绑定到会话「${esc(task.sessionId)}」，<strong>不会重新创建执行会话</strong>。后续结果提交与验收沿用原会话；也可以直接打开来源会话查看过程。` : `执行会话已创建，Agent 正在「${esc(ws.name)}」中处理这条工单。<strong>完成后会自动转入待验收</strong>；也可以直接打开会话查看实时过程。`}</p>
        ${signalRailHtml(steps)}
        <div class="runtime-block" data-stage="${esc(task.rawStatus)}">
          <div class="runtime-head">
            <div>
              <span class="runtime-kicker">当前阶段</span>
              <strong class="runtime-stage">${esc(stage)}</strong>
            </div>
            <span class="runtime-live"><span class="runtime-live-dot" aria-hidden="true"></span>${synced ? '等待开始' : '实时推进中'}</span>
          </div>
          <div class="runtime-progress" role="progressbar" aria-label="工单完成率" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><span style="width:${progress}%"></span></div>
          <ol class="runtime-log" aria-label="执行动态">
            <li><span class="log-mark" aria-hidden="true">${ICON('check')}</span><span>载入工单${esc(loaded)}与项目上下文</span></li>
            ${task.triageReason && !synced ? `<li><span class="log-mark" aria-hidden="true">${ICON('check')}</span><span>分诊结论：${esc(task.triageReason)}</span></li>` : ''}
            ${task.sessionId ? `<li><span class="log-mark" aria-hidden="true">${ICON('check')}</span><span>${attached ? '来源会话' : '执行会话'} ${esc(task.sessionId)} ${attached ? '已自动绑定' : '已创建'}</span></li>` : ''}
            <li class="is-active"><span class="log-mark" aria-hidden="true"></span><span>${esc(stage)}${task.rawStatus === 'SYNCED' ? '，等待调度器开始分诊' : task.rawStatus === 'PLANNING' ? '，整理只读调研结论' : task.rawStatus === 'IMPLEMENTING' ? '，修改代码并自检' : '，等待阶段结果'}</span></li>
          </ol>
        </div>
        <div class="release-area">
          ${task.sessionId ? `<div class="release-row">
            <p class="run-action-copy"><strong>无需停留此页</strong><span>任务完成或需要你决定时，清单与状态会同步更新。</span></p>
            <button class="btn btn-primary" type="button" id="openSessionBtn" data-open-session="${esc(task.id)}"><span>${attached ? '打开来源会话' : '打开执行会话'}</span>${ICON('arrow-up-right')}</button>
          </div>` : `<div class="release-row"><p class="run-action-copy"><strong>会话尚未创建</strong><span>${preTriage ? '分诊完成后符合自动执行条件的任务会自动创建会话。' : '请等待调度器创建会话，或稍后重新查看任务状态。'}</span></p></div>`}
          ${task.sessionId ? '' : bindSessionHtml(task)}
        </div>
      </section>`;
  }

  function failedPanelHtml(task, ws) {
    const blocked = task.rawStatus === 'BLOCKED';
    const reason = task.triageReason ? `<div class="quiet-note"><span class="note-index" aria-hidden="true">02</span><div><strong>最近一次记录</strong><p>${esc(task.triageReason)}</p></div></div>` : '';
    return `
      <section class="state-panel" data-state="${blocked ? 'blocked' : 'failed'}" aria-labelledby="stateTitle">
        <div class="state-head">
          <span class="state-emblem" aria-hidden="true">${ICON('info')}</span>
          <div class="state-heading">
            <p class="state-eyebrow">${blocked ? 'Agent 已停止并保留现场' : '执行未能正常完成'}</p>
            <h2 class="state-title" id="stateTitle" tabindex="-1">${blocked ? '等待人工决策' : '执行异常'}</h2>
          </div>
          <span class="policy-pill ${blocked ? 'is-off' : 'is-danger'}">${ICON('info')}${blocked ? '阻塞 · 不自动重试' : '需要人工关注'}</span>
        </div>
        <p class="state-lead">${blocked ? `这条任务在「${esc(ws.name)}」中提交了阻塞：可能超出轨道能力、需要人工授权，或方案与真实代码冲突。任务不会自动重试或伪装完成；请在人工确认后重新派单或生成修订方案。` : `这条任务在「${esc(ws.name)}」中执行失败或未能接单。请先展开上方工单信息查看附件与事项上下文，再结合会话记录判断下一步。`}</p>
        ${task.resultSummary ? artifactHtml(blocked ? '阻塞说明与现场' : '最近一次结果', task.resultSummary, '', '只读 · 结构化结果') : ''}
        <div class="quiet-notes">
          <div class="quiet-note"><span class="note-index" aria-hidden="true">01</span><div><strong>不会自动重试</strong><p>异常任务停留在当前分组，避免无人值守时反复消耗 token。</p></div></div>
          ${reason || '<div class="quiet-note"><span class="note-index" aria-hidden="true">02</span><div><strong>下一步</strong><p>可先同步当前项目，或在会话中查看失败原因；需要时再联系管理员处理。</p></div></div>'}
        </div>
        ${task.sessionId ? `<div class="release-area"><div class="release-row"><p class="run-action-copy"><strong>保留现场</strong><span>执行会话仍可用于排查失败原因。</span></p><button class="btn btn-secondary" type="button" data-open-session="${esc(task.id)}"><span>查看执行会话</span>${ICON('arrow-up-right')}</button></div></div>` : `<div class="release-area">${bindSessionHtml(task)}</div>`}
      </section>`;
  }

  function manualPanelHtml(task, ui) {
    const meta = (ui && ui.manual) || manualMetaOf(task);
    const passed = meta.variant === 'passed';
    const hasOwner = task.owner && task.owner !== '—';
    const ownerName = hasOwner ? task.owner : '项目负责人';
    const eyebrow = passed ? `星图流程已${meta.label === '通过' ? '通过' : '完成'} · 无需我们执行` : '无需 Agent 执行 · 人工跟进';
    const pillClass = passed ? 'is-review' : 'is-muted';
    // 宿主会原样保留新状态的中文名；即便字典还没收录，也如实显示，只有连名称都没有时才说未知。
    const hasNamedState = meta.known || meta.hasName;
    const hasRawCode = !hasNamedState && Boolean(meta.code);
    const lead = passed
      ? `这条事项在星图已${meta.label === '通过' ? '通过' : '完成'}，后续收尾由${hasOwner ? `项目负责人<strong>${esc(ownerName)}</strong>` : '项目负责人'}在星图完成。我们这边只需等待项目经理完结，<strong>无需派发、执行或回写</strong>。`
      : hasNamedState
        ? `这条事项在星图的当前流程状态是「${esc(meta.label)}」。静默分诊已将它归为人工跟进事项：不进入自动队列、不创建执行会话，本页也不提供派发入口。`
        : hasRawCode
          ? `星图返回了尚未收录中文名的流程编码「${esc(meta.code)}」。本工作台原样显示，不猜测它的含义；这条事项归为人工跟进，不进入自动队列、不创建执行会话，也不提供派发入口。`
          : `这条事项被归为人工跟进，星图暂未返回流程状态。它不进入自动队列、不创建执行会话，本页也不提供派发入口。`;
    const statusTitle = passed
      ? `状态已到「${esc(meta.label)}」`
      : hasNamedState ? `星图当前状态：${esc(meta.label)}` : hasRawCode ? `星图原始状态编码：${esc(meta.code)}` : '星图暂未返回流程状态';
    const statusNote = passed
      ? `星图记录最近更新于 ${esc(task.updatedAt)}。${meta.label === '通过' ? '流程通过' : '流程完成'}是星图上的流程结果，不是 Agent 的执行结果，也不会触发派单。`
      : hasNamedState
        ? `最近更新于 ${esc(task.updatedAt)}。这是星图上的流程状态，不代表 Agent 正在执行；本工作台只如实同步，不改写它。`
        : hasRawCode
          ? `最近更新于 ${esc(task.updatedAt)}。这个编码不在当前展示字典中，本工作台只保留原文，不代表 Agent 正在执行，也不会据此自动派发。`
          : `最近更新于 ${esc(task.updatedAt)}。缺少流程状态时仍保留在人工跟进清单，不会猜测或自动派发。`;
    const nextTitle = passed ? '接下来：等待项目经理完结' : '后续以星图流程为准';
    const nextNote = passed
      ? `${hasOwner ? `等待${esc(ownerName)}` : '等待项目负责人'}在星图完成最终收尾并关闭。下一次同步读到已关闭后会将它移入只读归档；在此之前只留在人工跟进清单。`
      : `Agent 不会为这条事项创建工作会话或消耗 token。如需继续推进，请由对应负责人在星图按实际流程人工处理；展开上方「工单信息」仍可同步工单、查看附件或登记工时。`;
    return `
      <section class="state-panel" data-state="${passed ? 'manual-passed' : 'manual'}" data-manual-status="${esc(meta.code || 'unknown')}" aria-labelledby="stateTitle">
        <div class="state-head">
          <span class="state-emblem" aria-hidden="true">${ICON(meta.icon)}</span>
          <div class="state-heading">
            <p class="state-eyebrow">${eyebrow}</p>
            <h2 class="state-title" id="stateTitle" tabindex="-1">${esc(meta.label)}</h2>
          </div>
          <span class="policy-pill ${pillClass}">${ICON(passed ? 'check' : 'lock')}无需派发 · 不进入执行队列</span>
        </div>
        <p class="state-lead">${lead}</p>
        <div class="quiet-notes">
          <div class="quiet-note">
            <span class="note-index" aria-hidden="true">01</span>
            <div><strong>${statusTitle}</strong><p>${statusNote}</p></div>
          </div>
          <div class="quiet-note">
            <span class="note-index" aria-hidden="true">02</span>
            <div><strong>${nextTitle}</strong><p>${nextNote}</p></div>
          </div>
        </div>
      </section>`;
  }

  function ensureArchive(task) {
    if (!task || !task.taskId) return;
    const cache = state.archiveCache || (state.archiveCache = {});
    if (Object.prototype.hasOwnProperty.call(cache, task.taskId)) return;
    const loading = state.archiveLoading || (state.archiveLoading = {});
    if (loading[task.taskId]) return;
    loading[task.taskId] = true;
    const refreshArchiveDetail = () => {
      if (state.selectedId !== task.id) return;
      // 后台轮询可能重建了对象；统一走 updateAll 重新合并当前视图，保留选中任务。
      updateAll();
    };
    void Promise.resolve(rpc('getTaskArchive', { taskId: task.taskId })).then(res => {
      if (disposed) return;
      delete loading[task.taskId];
      if (res && res.ok === true && res.value && typeof res.value === 'object' && Object.keys(res.value).length > 0) {
        cache[task.taskId] = res.value;
        delete state.archiveError[task.taskId];
      } else {
        // 测试替身或旧宿主没有该 RPC 时保持空缓存，避免每个渲染周期重复请求。
        cache[task.taskId] = {};
        state.archiveError[task.taskId] = res && res.ok === false ? messageOf(res.error, '归档详情读取失败') : '';
      }
      refreshArchiveDetail();
    }).catch(error => {
      if (disposed) return;
      delete loading[task.taskId];
      cache[task.taskId] = {};
      state.archiveError[task.taskId] = messageOf(error, '归档详情读取失败');
      refreshArchiveDetail();
    });
  }

  function archivePlanHtml(plan, index, archived) {
    const version = Number(plan.version) || index + 1;
    const statusText = { pending: '待审批记录', approved: '已批准', revised: '已打回修订', superseded: '已被替代' }[plan.status] || plan.status || '历史版本';
    const evidence = Array.isArray(plan.evidence) ? plan.evidence : [];
    const verification = Array.isArray(plan.verificationSteps) ? plan.verificationSteps : [];
    const affected = Array.isArray(plan.affectedFiles) ? plan.affectedFiles : [];
    const meta = `v${version} · ${statusText}${plan.planId ? ` · ${plan.planId}` : ''}`;
    const digest = plan.contentHash ? ` · 指纹 ${String(plan.contentHash).slice(0, 12)}` : '';
    const details = [];
    if (plan.summary) details.push(`<p><strong>概述：</strong>${esc(plan.summary)}</p>`);
    if (evidence.length) {
      details.push(`<p><strong>调研证据（${evidence.length}）：</strong></p><ul>${evidence.map(e => {
        const where = [e.target, e.location].filter(Boolean).join(' · ');
        return `<li>${esc(where ? `${where}：` : '')}${esc(e.finding || '')}</li>`;
      }).join('')}</ul>`);
    }
    if (affected.length) details.push(`<p><strong>影响文件：</strong>${affected.map(esc).join('、')}</p>`);
    if (verification.length) details.push(`<p><strong>验证步骤：</strong></p><ol>${verification.map(v => `<li>${esc(v)}</li>`).join('')}</ol>`);
    if (plan.approvalFeedback) details.push(`<p><strong>审批补充意见：</strong>${esc(plan.approvalFeedback)}</p>`);
    if (plan.supersededReason) details.push(`<p><strong>替代原因：</strong>${esc(plan.supersededReason)}</p>`);
    if (archived && plan.status === 'pending') details.push('<p class="artifact-empty">旧记录显示为待审批，但任务已归档；这里仅按原样展示历史状态，不提供审批操作。</p>');
    return `
      <div class="artifact-block archive-plan" data-plan-id="${esc(plan.planId || '')}" data-plan-version="${version}">
        <div class="artifact-head">${ICON('file')}<span>方案 v${version}</span><span class="artifact-meta">${esc(meta + digest)}</span></div>
        <div class="artifact-md">
          ${plan.steps ? renderMarkdownHtml(plan.steps, '') : '<p class="artifact-empty">（该版本未记录步骤正文）</p>'}
          ${plan.risks ? `<p><strong>风险与前置核对：</strong></p><div>${renderMarkdownHtml(plan.risks, '')}</div>` : ''}
          ${details.join('')}
        </div>
      </div>`;
  }

  function archiveHostedLegacyPlanHtml(text) {
    return `
      <div class="artifact-block archive-plan archive-legacy">
        <div class="artifact-head">${ICON('file')}<span>旧版方案快照</span><span class="artifact-meta">Markdown · 只读</span></div>
        <div class="artifact-md">${renderMarkdownHtml(text, '')}</div>
      </div>`;
  }

  function archiveResultHtml(result, index) {
    const outcomeText = { COMPLETED: '完成并交验', BLOCKED: '阻塞 · 待人工决策', FAILED: '执行失败' }[result.outcome] || result.outcome || '结果';
    const files = Array.isArray(result.changedFiles) ? result.changedFiles : [];
    const verification = Array.isArray(result.verification) ? result.verification : [];
    const meta = `${outcomeText}${result.planVersion ? ` · 对应方案 v${result.planVersion}` : ''}${result.createdAt ? ` · ${shortStamp(result.createdAt)}` : ''}`;
    const extra = [];
    if (files.length) extra.push(`<p><strong>改动文件：</strong>${files.map(esc).join('、')}</p>`);
    if (verification.length) extra.push(`<p><strong>验证记录：</strong></p><ol>${verification.map(v => `<li>${esc(v)}</li>`).join('')}</ol>`);
    return `
      <div class="artifact-block archive-result" data-result-id="${esc(result.resultId || '')}" data-outcome="${esc(result.outcome || '')}">
        <div class="artifact-head">${ICON('check')}<span>${index > 0 ? `历史结果 #${index + 1}` : '验收结果'}</span><span class="artifact-meta">${esc(meta)}</span></div>
        <div class="artifact-md">${renderMarkdownHtml(result.resultMarkdown || '', '')}${extra.join('')}</div>
      </div>`;
  }

  function archiveDecisionsHtml(decisions) {
    const actionText = { approved: '批准方案', revised: '打回重新调研', accepted: '本地验收通过', rejected: '拒绝方案' };
    if (!decisions.length) {
      return artifactHtml('人工决定记录', '', '旧版任务未持久化独立决定记录；无法确认具体批准人/时间，不伪造补写。');
    }
    const items = decisions.map(d => {
      const bits = [
        `${esc(shortStamp(d.createdAt))} · ${esc(d.actor || '—')} · <strong>${esc(actionText[d.action] || d.action)}</strong>`,
        d.planVersion || d.planId ? `（方案 v${Number(d.planVersion) || '—'}${d.planId ? ` · ${esc(d.planId)}` : ''}）` : '',
        d.action === 'approved' || d.action === 'revised' ? `<br>意见：${esc(d.feedback || '（无补充意见）')}` : '',
        d.action === 'revised' ? `<br>原方案保留在方案历史中，后续新提交生成递增版本。` : '',
      ];
      return `<li>${bits.filter(Boolean).join(' ')}</li>`;
    }).join('');
    return `
      <div class="artifact-block archive-decisions">
        <div class="artifact-head">${ICON('sliders')}<span>人工决定记录</span><span class="artifact-meta">${decisions.length} 条 · 只读</span></div>
        <div class="artifact-md"><ol>${items}</ol></div>
      </div>`;
  }

  function closedPanelHtml(task) {
    ensureArchive(task);
    const rawTask = task.rawTask || {};
    const ticket = task.rawTicket || {};
    const data = state.archiveCache?.[task.taskId] || null;
    const loading = !data || Object.keys(data).length === 0 && Boolean(state.archiveLoading?.[task.taskId]);
    const archiveError = state.archiveError?.[task.taskId] || '';
    const localDone = rawTask.status === 'DONE' || task.rawStatus === 'DONE';
    const remoteClosed = ticket.remoteClosed === true || ticket.executionStatus === '已完成';
    const reason = data?.archivedReason || rawTask.archivedReason || '';
    const plans = Array.isArray(data?.plans) ? data.plans.slice().sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0)) : [];
    const results = Array.isArray(data?.results) ? data.results : [];
    const decisions = Array.isArray(data?.decisions) ? data.decisions : [];
    // 只有显式验收时间或真实 accepted 决定才标“本地已验收”；旧 DONE 记录不凭 resultSummary 推测。
    const localAccept = localDone && (Boolean(rawTask.acceptedAt) || reason.includes('本地验收通过') || decisions.some(d => d.action === 'accepted' && d.actor && d.actor !== 'legacy'));
    const legacyPlan = rawTask.planMarkdown || task.planMarkdown || '';
    const legacyResult = rawTask.resultSummary || task.resultSummary || '';
    const planHtml = plans.length
      ? plans.map((plan, index) => archivePlanHtml(plan, plans.length - 1 - index, localDone)).join('')
      : (legacyPlan ? archiveHostedLegacyPlanHtml(legacyPlan) : artifactHtml('批准方案', '', '（没有保存方案内容）'));
    const resultHtml = results.length
      ? results.map((result, index) => archiveResultHtml(result, index)).join('')
      : (legacyResult ? archiveResultHtml({ outcome: rawTask.resultOutcome || 'COMPLETED', resultMarkdown: legacyResult, changedFiles: rawTask.changedFiles || [], verification: rawTask.verification || [], planVersion: rawTask.planVersion || 0, createdAt: rawTask.updatedAt || rawTask.createdAt }, 0) : artifactHtml('验收结果', '', '（没有保存结果内容）'));
    // 星图已完成、本地未验收的历史记录以星图事实为准；不能用“本地已完成”覆盖星图状态。
    const headerTitle = localAccept ? '本地已验收（只读归档）' : remoteClosed ? '星图事项已完成/关闭（只读归档）' : localDone ? '本地任务已完成（只读归档）' : '归档任务（只读）';
    const starState = ticket.executionStatus || '未知';
    const starNote = remoteClosed
      ? '已确认星图侧已关闭/完成。'
      : `星图侧尚未确认关闭（当前本地工单状态：${esc(starState)}；remoteClosed=${ticket.remoteClosed === true}）。本地归档/验收不等于已回写星图。`;
    // 历史任务可能由旧链路完成：只陈述本地已完成，不伪造独立验收决定。
    const localNote = localAccept
      ? ''
      : (localDone ? '该历史任务未记录独立验收决定，仅按迁移后的只读归档展示；不据此推定谁批准或验收。' : '');
    const lead = localAccept
      ? `该任务已在本机人工验收并归档，方案、审批决定与结果作为只读证据保留。<strong>${starNote}</strong>`
      : `该任务已归档为只读记录，历史上的方案、决定与结果继续保留供追溯。${localNote}<strong>${starNote}</strong>`;
    const loadingNote = loading ? '<p class="artifact-empty">正在读取完整归档记录（方案版本、决定与结果历史）…</p>' : '';
    const errorNote = archiveError ? `<p class="artifact-empty">归档详情读取失败：${esc(archiveError)}。当前显示任务内保存的旧版快照。</p>` : '';
    return `
      <section class="state-panel archive-panel" data-state="closed" aria-labelledby="stateTitle">
        <div class="state-head">
          <span class="state-emblem" aria-hidden="true">${ICON('archive')}</span>
          <div class="state-heading">
            <p class="state-eyebrow">任务归档 · 只读历史</p>
            <h2 class="state-title" id="stateTitle" tabindex="-1">${headerTitle}</h2>
          </div>
          <span class="policy-pill is-muted">${ICON('lock')}只读 · 无操作</span>
        </div>
        <p class="state-lead">${lead}</p>
        <div class="quiet-notes">
          <div class="quiet-note">
            <span class="note-index" aria-hidden="true">01</span>
            <div><strong>归档原因与时间</strong><p>${esc(reason || (localDone ? '已完成任务归档' : '工单关闭'))} · ${esc(shortStamp(data?.archivedAt || rawTask.archivedAt || rawTask.updatedAt || rawTask.createdAt))}</p></div>
          </div>
          <div class="quiet-note">
            <span class="note-index" aria-hidden="true">02</span>
            <div><strong>星图状态（独立事实）</strong><p>${starNote} 工时、流程状态与网关回写以星图为准；归档页不提供批准、重派、编辑或回写操作。</p></div>
          </div>
        </div>
        ${loadingNote}${errorNote}
        <div class="archive-section" aria-label="方案历史">${planHtml}</div>
        ${archiveDecisionsHtml(decisions)}
        <div class="archive-section" aria-label="结果历史">${resultHtml}</div>
      </section>`;
  }

  function detailEmptyHtml() {
    return `
      <div class="detail-empty">
        <span class="detail-empty-icon" aria-hidden="true">${ICON('layers')}</span>
        <h1>从清单中选择一条任务</h1>
        <p>查看工单信息、执行进度，并决定是否让 Agent 开始处理。</p>
      </div>`;
  }

  function renderDetail(view) {
    const task = view.sel;
    if (!task) {
      state.lastDetailId = null;
      els.detail.innerHTML = detailEmptyHtml();
      els.detail.setAttribute('aria-label', '任务详情');
      return;
    }

    const ui = view.ui;
    const ws = workspaceOf(task);
    const selectionChanged = task.id !== state.lastDetailId;
    state.lastDetailId = task.id;
    if (selectionChanged) els.detail.scrollTop = 0;

    els.detail.setAttribute('aria-label', `任务详情：${task.displayId || task.id} ${task.title}`);
    els.detail.innerHTML = `
      <header class="detail-head" id="detailHead">
        <div class="detail-head-inner">
          <div class="detail-head-main">
            <div class="detail-ident">
              <button class="detail-back" id="backBtn" type="button" aria-label="返回任务清单">${ICON('chevron-left')}</button>
              <div class="detail-id-box">
                <span class="detail-id-label">工单编号</span>
                <span class="detail-id" title="点击可选中整个工单编号">${esc(task.displayId || task.id)}</span>
                <button class="detail-id-copy${copiedId === task.id ? ' is-copied' : ''}" type="button" data-copy-id="${esc(task.id)}" aria-label="${copiedId === task.id ? '已复制' : '复制'}工单编号 ${esc(task.displayId || task.id)}" title="${copiedId === task.id ? '已复制' : '复制工单编号'}">
                  ${copyButtonContent()}<span class="detail-id-copy-label" data-copy-label>${copiedId === task.id ? '已复制' : '复制'}</span>
                </button>
              </div>
              <span class="detail-id-rule" aria-hidden="true"></span>
              <span class="detail-kind">星图工单</span>
            </div>
            <h1 class="detail-title" tabindex="-1">${esc(task.title)}</h1>
          </div>
          <div class="workspace-badge" title="所属空间：${esc(ws.name)}">
            <span class="workspace-mark" aria-hidden="true">${ICON('grid')}</span>
            <span class="workspace-badge-text">
              <span class="workspace-badge-label">所属空间</span>
              <span class="workspace-badge-name">${esc(ws.name)}</span>
            </span>
          </div>
        </div>
      </header>
      <div class="detail-content${selectionChanged ? '' : ' no-animation'}">
        ${infoStripHtml(task, ui, ws)}
        ${executionHtml(task, ui, ws)}
      </div>`;

    syncDetailHead();
    renderCorrectionDialog();
  }

  function openCorrection(task, mode) {
    if (!task) return;
    const old = task.rawTask || {};
    if (state.actionBusy) return;
    const nextMode = mode === 'switch' ? 'switch' : 'correct';
    if (nextMode === 'switch' && (!task.sessionId || task.archived)) { showToast('这条任务没有可切换的执行会话', 'warn'); return; }
    if (nextMode === 'switch' && state.taskSessionSwitch !== true) {
      showToast('宿主尚未加载支持安全切换的版本，请重启 DSH 后再试；当前绑定未更改', 'warn');
      return;
    }
    if (nextMode === 'correct' && task.sessionOrigin === 'attached') return;
    state.lastFocusBeforeCorrection = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.correctOpen = true;
    state.correctTaskId = task.id;
    state.correctMode = nextMode;
    const rawTicket = task.rawTicket || {};
    state.correctSceneId = old.sceneId || rawTicket.sceneId || '';
    state.correctReason = '';
    state.correctError = '';
    state.correctRedispatch = true;
    state.correctTargetMode = 'new';
    state.correctExistingInput = '';
    state.correctExistingList = [];
    state.correctExistingState = '';
    state.correctExistingError = '';
    const existingSeq = ++state.correctExistingSeq;
    state.correctDispatches = null;
    const seq = ++state.correctDispatchSeq;
    updateAll();
    // listDispatches is a zero-argument host RPC returning all dispatches; narrow to this ticket in the UI.
    const list = state.listDispatches || (() => rpc('listDispatches'));
    void Promise.resolve(list(task.ticketId)).then(res => {
      if (disposed || !state.correctOpen || state.correctTaskId !== task.id || seq !== state.correctDispatchSeq) return;
      // Accept both the component RPC envelope and an already-unwrapped dispatch list
      // (the host's listDispatches RPC returns Dispatch[] directly).
      const rows = res && res.ok === true ? res.value : res && res.ok === false ? null : res;
      if (Array.isArray(rows)) {
        state.correctDispatches = rows.filter(d => !d || !d.ticketId || d.ticketId === task.ticketId);
        renderCorrectionDialog();
      }
    }).catch(() => undefined);
    if (nextMode === 'switch') {
      if (state.taskSessionExistingBind === true) {
        state.correctExistingState = 'loading';
        void rpc('listTaskSessionCandidates', { limit: 160 }).then(res => {
          if (disposed || !state.correctOpen || state.correctTaskId !== task.id || state.correctMode !== 'switch' || seq !== state.correctDispatchSeq || existingSeq !== state.correctExistingSeq) return;
          if (!res.ok) {
            state.correctExistingState = 'failed';
            state.correctExistingError = messageOf(res.error, '读取现有会话失败');
          } else {
            state.correctExistingList = Array.isArray(res.value?.items) ? res.value.items : [];
            state.correctExistingState = 'ready';
          }
          renderCorrectionDialog();
        }).catch(error => {
          if (disposed || !state.correctOpen || state.correctTaskId !== task.id || state.correctMode !== 'switch' || seq !== state.correctDispatchSeq || existingSeq !== state.correctExistingSeq) return;
          state.correctExistingState = 'failed';
          state.correctExistingError = messageOf(error, '读取现有会话失败');
          renderCorrectionDialog();
        });
      }
    }
  }

  function closeCorrection() {
    if (state.actionBusy === 'correct') return;
    const previous = state.lastFocusBeforeCorrection;
    state.correctOpen = false;
    state.correctTaskId = '';
    state.correctMode = 'correct';
    state.correctSceneId = '';
    state.correctReason = '';
    state.correctError = '';
    state.correctTargetMode = 'new';
    state.correctExistingInput = '';
    state.correctExistingList = [];
    state.correctExistingState = '';
    state.correctExistingError = '';
    state.correctExistingSeq += 1;
    state.correctDispatches = null;
    state.lastFocusBeforeCorrection = null;
    if (els.correctHost) {
      els.correctHost.innerHTML = '';
      els.app.inert = false;
    }
    updateAll();
    if (previous && previous.isConnected && !previous.disabled && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
  }

  async function submitCorrection() {
    if (state.actionBusy === 'correct') return;
    const task = taskById[state.correctTaskId];
    if (!task) return;
    const switchMode = state.correctMode === 'switch';
    const sceneId = state.correctSceneId;
    if (!switchMode && !sceneId) { state.correctError = '请选择修正后的场景/工作空间。'; updateAll(); return; }
    if (switchMode && state.taskSessionSwitch !== true) {
      state.correctError = '宿主尚未加载支持安全切换的版本，请重启 DSH 后重试；当前绑定未更改';
      updateAll();
      return;
    }
    const reuseExisting = switchMode && state.correctTargetMode === 'existing';
    // 只转义用户要复用的已有会话 ID，不把普通「新建」请求变成改绑；旧宿主缺少能力时严格拒绝。
    const targetSessionId = reuseExisting ? String(state.correctExistingInput || '').trim() : '';
    if (reuseExisting) {
      if (state.taskSessionExistingBind !== true) {
        state.correctError = '当前宿主尚未加载支持「绑定现有会话」的版本，请重启 DSH 后重试；当前绑定未更改';
        updateAll();
        return;
      }
      if (!targetSessionId || targetSessionId.length > 160 || !/^session-[A-Za-z0-9-]+$/.test(targetSessionId)) {
        state.correctError = '请输入或选择一个完整的现有会话 ID（session-…）；当前绑定未更改。';
        updateAll();
        return;
      }
      if (targetSessionId === (task.rawTask.sessionId || '')) {
        state.correctError = '该会话已经是当前任务的绑定会话，请选择其他现有会话或新建执行会话；当前绑定未更改。';
        updateAll();
        return;
      }
    }
    const redispatch = switchMode ? true : state.correctRedispatch !== false;
    state.actionBusy = 'correct';
    state.correctError = '';
    updateAll();
    try {
      // 切换会话复用已有的 correctTaskDispatch 入口，显式带上 mode=switch 和旧会话锁；
      // 绑定已有会话仅在宿主声明 taskSessionExistingBind 能力时附带 targetSessionId；
      // 旧 Host 不认识新字段，绝不能让它忽略字段后按新建/普通纠正误执行。
      const res = await rpc('correctTaskDispatch', {
        taskId: task.rawTask.taskId,
        // 切换保持当前场景；纠正模式才使用用户选的场景。省略 sceneId，旧 Host 会沿用任务当前场景。
        ...(switchMode ? {} : { sceneId }),
        expectedDispatchId: task.rawTask.dispatchId || '',
        ...(switchMode ? { mode: 'switch', expectedSessionId: task.rawTask.sessionId || '' } : {}),
        ...(reuseExisting ? { targetSessionId } : {}),
        redispatch,
        reason: state.correctReason,
      });
      if (disposed) return;
      if (!res.ok) {
        const rawError = messageOf(res.error, switchMode ? '切换会话失败' : '纠正派单失败，旧会话仍在原状态');
        state.correctError = switchMode && /HTTP\s*404|transport failure|invocation-unavailable|no active Remote/i.test(rawError)
          ? `宿主尚未加载支持切换的插件版本，或页面与插件版本不一致。请重新加载/重启应用后重试；再次确认前先刷新任务，核对当前会话是否已变化。（${rawError}）`
          : rawError;
        updateAll();
        return;
      }
      const result = res.value || {};
      state.actionBusy = '';
      state.correctOpen = false;
      state.correctTaskId = '';
      state.correctMode = 'correct';
      state.correctTargetMode = 'new';
      state.correctExistingInput = '';
      state.correctExistingList = [];
      state.correctExistingState = '';
      state.correctExistingError = '';
      state.correctReason = '';
      state.correctError = '';
      state.correctDispatches = null;
      state.lastFocusBeforeCorrection = null;
      els.app.inert = false;
      if (els.correctHost) els.correctHost.innerHTML = '';
      const refreshed = await loadData();
      if (disposed) return;
      if (!refreshed) {
        showToast(`${switchMode ? '旧绑定已处理' : '旧会话已停用'}，但刷新任务清单失败，请手动刷新后确认新派单`, 'warn');
      } else if (result.adoptedExistingSession === true) {
        state.expandedGroups.running = true;
        if (taskById[task.id]) state.selectedId = task.id;
        updateAll();
        showToast(`已绑定现有会话 ${result.adoptedSessionId || targetSessionId} · 未新建会话、未发送指令；旧派单与历史仍可追溯`, 'ok');
      } else if (result.redispatchError) {
        showToast(`${switchMode ? '旧绑定已释放' : '旧派单已停止并归档'}；${result.redispatchError}`, 'warn');
      } else if (result.redispatched) {
        if (switchMode) {
          state.expandedGroups.running = true;
          if (taskById[task.id]) state.selectedId = task.id;
          updateAll();
          showToast('已创建新的执行会话 · 旧派单与历史仍可追溯', 'ok');
        } else {
          showToast(`已归档 ${result.archivedSessionIds?.length ?? 0} 个旧会话，并按新场景重新派单`, 'ok');
        }
      } else if (!redispatch) {
        showToast('旧会话已停止并归档，任务退回排队中，可稍后手动派发', 'ok');
      } else {
        showToast('旧会话已停止并归档；重派未创建新会话，请检查并发上限或目标场景', 'warn');
      }
    } catch (error) {
      if (!disposed) {
        state.correctError = messageOf(error, switchMode ? '切换会话失败' : '纠正派单失败');
      }
    } finally {
      if (!disposed) {
        state.actionBusy = '';
        updateAll();
      }
    }
  }

  function renderCorrectionDialog() {
    if (!els.correctHost) return;
    const task = state.correctOpen ? taskById[state.correctTaskId] : null;
    const switchMode = state.correctMode === 'switch';
    // 弹窗打开期间任务归档/流程到终态/失去会话/宿主能力丢失：撤回确认框，避免误改绑定。
    if (!task || (switchMode && (!task.sessionId || task.archived || isResultTerminalTask(task) || state.taskSessionSwitch !== true
      || (state.correctTargetMode === 'existing' && state.taskSessionExistingBind !== true)))) {
      if (els.correctHost.innerHTML) els.correctHost.innerHTML = '';
      els.app.inert = false;
      state.correctOpen = false;
      state.correctTaskId = '';
      state.correctMode = 'correct';
      return;
    }
    const rawTask = task.rawTask || {};
    const ticket = task.rawTicket || {};
    const attached = task.sessionOrigin === 'attached';
    const scenes = (state.scenes || []).map(raw => ({ sceneId: raw.sceneId, name: raw.name, cwd: raw.cwd || '', raw }));
    const target = scenes.find(s => s.sceneId === state.correctSceneId);
    const dispatches = Array.isArray(state.correctDispatches) ? state.correctDispatches : [];
    const ticketDispatches = dispatches.filter(d => !d.ticketId || d.ticketId === task.ticketId);
    const old = [...ticketDispatches].reverse().find(d => d.dispatchId === rawTask.dispatchId) || [...ticketDispatches].reverse().find(d => ['pending', 'accepted', 'running', 'blocked'].includes(d.status)) || ticketDispatches.at(-1);
    const oldCwd = old?.cwd || '';
    const busy = state.actionBusy === 'correct';
    const switchUnsupported = switchMode && state.taskSessionSwitch !== true;
    const option = s => `<option value="${esc(s.sceneId)}"${s.sceneId === state.correctSceneId ? ' selected' : ''}>${esc(s.name)}${s.cwd ? ` · ${esc(s.cwd)}` : ''}</option>`;
    const currentWorkspace = wsById[task.wsId];
    const targetWorkspaceId = target?.raw?.workspaceId || '';
    const cwdChanged = Boolean(target && target.cwd && oldCwd && String(target.cwd).replace(/\\/g, '/').toLowerCase() !== String(oldCwd).replace(/\\/g, '/').toLowerCase());
    const workspaceChanged = Boolean(targetWorkspaceId && currentWorkspace?.raw?.workspaceId && targetWorkspaceId !== currentWorkspace.raw.workspaceId);
    const pathChanged = cwdChanged || workspaceChanged;
    const wasOpen = Boolean(els.correctHost.querySelector('.xta-correct-layer'));
    const reuseExisting = switchMode && state.correctTargetMode === 'existing';
    const existingSupported = state.taskSessionExistingBind === true;
    const existingId = String(state.correctExistingInput || '').trim();
    const existingList = Array.isArray(state.correctExistingList) ? state.correctExistingList : [];
    const existingValid = !reuseExisting || (existingSupported && existingId.length <= 160 && /^session-[A-Za-z0-9-]+$/.test(existingId) && existingId !== (rawTask.sessionId || ''));
    const sampleHolder = (rawTask.sessionId && existingId === rawTask.sessionId)
      ? '当前旧会话'
      : existingList.find(item => item.sessionId === existingId)?.title || '';
    const whyDisabled = switchMode && reuseExisting && !existingSupported
      ? '宿主尚未加载支持安全绑定现有会话的版本，请重启 DSH 后再试；当前绑定未更改。'
      : switchMode && reuseExisting && existingId === (rawTask.sessionId || '')
        ? '目标会话就是当前任务的旧会话，请选择其他会话或改为新建。'
        : switchMode && reuseExisting && !existingId
          ? '请先选择一个现有会话，或粘贴完整的会话 ID；未选择时不会提交。'
          : switchMode && reuseExisting && (existingId.length > 160 || !/^session-[A-Za-z0-9-]+$/.test(existingId))
            ? '现有会话 ID 格式不正确，应为完整的 session-…'
            : '';
    const cleanupLead = `${attached ? '旧来源会话只解除插件绑定，不取消、不归档；' : '插件创建的旧会话会先取消并归档；若旧会话已不存在则跳过归档。'}旧工作区文件不删除，星图事项、旧方案、决定与结果只读保留；旧派单标记 cancelled。`;
    const leadText = switchMode
      ? (reuseExisting
        ? `将把这枚已存在的会话直接绑定到当前任务。${cleanupLead}不会创建新会话、不会向目标会话发送指令，也不会修改它的模型配置或历史；互不兼容的旧方案/旧审批不会继承。`
        : `将在人工确认后为这条任务新开一个执行会话，按任务轨道重新开始。${cleanupLead}新会话从干净状态开始。`)
      : '将先取消并归档当前执行会话、作废旧派单，再按下面确认的场景创建新会话并派发。旧工作区里的文件不会被删除，星图事项也不会被改写。';
    const targetPicker = switchMode ? `
      <fieldset class="xta-target-modes">
        <legend>切换方式</legend>
        <label class="xta-target-mode${!reuseExisting ? ' is-active' : ''}">
          <input type="radio" name="xtaTargetMode" value="new"${reuseExisting ? '' : ' checked'}${busy ? ' disabled' : ''}>
          <span><strong>新开一个执行会话</strong><small>沿用当前场景与轨道，重新发送起始指令</small></span>
        </label>
        <label class="xta-target-mode${reuseExisting ? ' is-active' : ''}${existingSupported ? '' : ' is-unavailable'}">
          <input type="radio" name="xtaTargetMode" value="existing"${reuseExisting ? ' checked' : ''}${busy || !existingSupported ? ' disabled' : ''}>
          <span><strong>绑定现有会话</strong><small>${existingSupported ? '复用已有会话，不新建、不发送指令' : '当前宿主不支持安全绑定，请重启 DSH 后重试'}</small></span>
        </label>
      </fieldset>
      ${reuseExisting ? `
        <label class="xta-correct-field xta-existing-field">
          <span>选择或粘贴现有会话 ID</span>
          <input type="text" class="xta-existing-input" data-correct-existing-input value="${esc(state.correctExistingInput || '')}" placeholder="session-…（完整会话 ID）" aria-label="现有会话 ID" aria-invalid="${Boolean(whyDisabled)}" autocomplete="off" spellcheck="false"${busy ? ' disabled' : ''}>
        </label>
        <div class="xta-existing-help">
          ${whyDisabled ? `<p class="xta-correct-preview is-changed" role="status">${esc(whyDisabled)}</p>` : `<p class="xta-correct-preview">${sampleHolder ? `已选：<strong>${esc(sampleHolder)}</strong>。` : ''}下方仅列出当前账号可见、未归档、非子代理且未被活动任务占用的会话；不在此列也可粘贴完整 ID，提交时会再次校验。</p>`}
        </div>
        ${state.correctExistingState === 'loading' ? '<p class="xta-existing-note" role="status">正在读取可用会话…</p>' : ''}
        ${state.correctExistingState === 'failed' ? `<p class="xta-correct-preview is-changed" role="status">现有会话列表读取失败（${esc(state.correctExistingError)}）；仍可粘贴完整会话 ID，提交时会校验。</p>` : ''}
        ${existingList.length ? `<div class="xta-existing-list" role="listbox" aria-label="可用现有会话">${existingList.map(item => {
          const selected = item.sessionId === existingId;
          return `<button type="button" class="xta-existing-item${selected ? ' is-selected' : ''}" role="option" aria-selected="${selected}" data-pick-existing="${esc(item.sessionId)}"${busy ? ' disabled' : ''}>
            <span class="xta-existing-title">${esc(item.title || '未命名会话')}</span>
            <span class="xta-existing-meta">${item.running ? '正在运行' : '未运行'}${item.blank ? ' · 空会话' : ''}${item.cwd ? ` · ${esc(item.cwd)}` : ''}</span>
            <span class="xta-existing-id mono">${esc(item.sessionId)}</span>
          </button>`;
        }).join('')}</div>` : (state.correctExistingState === 'ready' ? '<p class="xta-existing-note">暂无可列出的现有会话；仍可粘贴完整会话 ID（提交时校验）。</p>' : '')}
      ` : ''}
    ` : '';
    els.correctHost.innerHTML = `
      <div class="xta-correct-layer" data-correct-layer>
        <div class="xta-correct-scrim" data-correct-close></div>
        <section class="xta-correct-modal${switchMode ? ' is-switch' : ''}${switchMode && reuseExisting ? ' is-adopt' : ''}" role="dialog" aria-modal="true" aria-labelledby="xtaCorrectTitle">
          <header class="xta-correct-head">
            <div>
              <p class="xta-correct-eyebrow">${switchMode ? '切换会话' : '派单纠错'} · ${esc(task.id)}</p>
              <h2 id="xtaCorrectTitle">${switchMode ? (reuseExisting ? '停用当前绑定，改为绑定现有会话' : '停用当前绑定，新开一个执行会话') : '停止旧会话，按正确场景重新派单'}</h2>
            </div>
            <button class="xta-correct-x" type="button" data-correct-close aria-label="关闭纠正派单对话框"${busy ? ' disabled' : ''}>${ICON('x')}</button>
          </header>
          <div class="xta-correct-body">
            <p class="xta-correct-lead">${leadText}</p>
            <dl class="xta-correct-facts">
              <div><dt>工单编号</dt><dd>${esc(ticket.identifier || rawTask.identifier || task.displayId || task.id)}</dd></div>
              <div><dt>当前旧派单</dt><dd class="mono">${esc(old?.dispatchId || rawTask.dispatchId || '—')} · ${esc(old?.status || '记录读取中…')}</dd></div>
              <div><dt>${switchMode ? '当前绑定会话' : '旧会话'}</dt><dd class="mono">${esc(old?.sessionId || task.sessionId || '—')}</dd></div>
              <div><dt>${switchMode ? '目标场景' : '旧派发目录'}</dt><dd class="mono">${switchMode ? esc('「' + (target?.name || '当前场景') + '」 · ' + (target?.cwd || '（未配置 cwd）')) : esc(oldCwd || '（尚未读取到派发记录）')}</dd></div>
            </dl>
            ${switchMode ? `
              ${targetPicker}
              <p class="xta-correct-preview${attached ? '' : ' is-changed'}">${attached ? '来源会话保护：旧来源会话仅解除绑定，<strong>不取消、不归档</strong>；不会向它再发指令。' : '旧执行会话将被停止并归档；<strong>旧派单与历史不删除</strong>。'}</p>
              ${reuseExisting
                ? `<p class="xta-correct-preview">绑定后当前任务沿用现有轨道，并关联到场景「${esc(target?.name || '当前场景')}」的工作目录供新派发记录留痕；目标会话的原工作目录与执行上下文<strong>保持不变</strong>，不会迁移工作区。目标会话必须当前仍存在且未归档；不会出现两条同时推进同一任务的派单。</p>`
                : `<p class="xta-correct-preview">新会话固定使用当前场景「${esc(target?.name || '当前场景')}」，沿用当前任务的执行轨道与模型配置，重新收到该轨道的起始调研/执行指令；不会把旧方案继承为本轮已批准方案，也不会改变工作空间或星图事项。</p>
              ${scenes.length ? '' : '<p class="xta-correct-preview is-changed">尚未配置有效场景，无法创建新会话。</p>'}`}`
      : `
              <label class="xta-correct-field">
                <span>修正后的场景 / 工作空间</span>
                <select data-correct-scene${busy ? ' disabled' : ''}>${scenes.length ? scenes.map(option).join('') : '<option value="">尚未配置场景</option>'}</select>
              </label>
              <p class="xta-correct-preview${pathChanged ? ' is-changed' : ''}">新会话目标目录：<strong class="mono">${esc(target?.cwd || '（未配置 cwd）')}</strong>${targetWorkspaceId ? ` · 工作空间 <span class="mono">${esc(targetWorkspaceId)}</span>` : ''}${pathChanged ? ' · 与旧派发不同' : ''}</p>
              <label class="xta-correct-field">
                <span>纠正原因（可选，记入审计）</span>
                <textarea data-correct-reason rows="2" placeholder="例如：场景目录原先配错，旧会话被派到了错误工作区…"${busy ? ' disabled' : ''}>${esc(state.correctReason || '')}</textarea>
              </label>
              <label class="xta-correct-check">
                <input type="checkbox" data-correct-redispatch${state.correctRedispatch !== false ? ' checked' : ''}${busy ? ' disabled' : ''}>
                <span>立即按上面的场景重新派单（取消勾选则只停止旧会话，任务退回排队中）</span>
              </label>`}
            ${state.correctError ? `<div class="xta-correct-error" role="alert">${esc(state.correctError)}</div>` : ''}
          </div>
          <footer class="xta-correct-foot">
            <button class="btn btn-secondary" type="button" data-correct-close${busy ? ' disabled' : ''}>取消</button>
            <button class="btn btn-primary" type="button" data-correct-submit${busy || switchUnsupported || (reuseExisting && !existingValid) || (!switchMode && !state.correctSceneId) || (switchMode && !reuseExisting && !target) ? ' disabled' : ''}${busy ? ' aria-busy="true"' : ''}>${busy ? `<span class="action-spinner" aria-hidden="true"></span><span>${switchMode ? (reuseExisting ? '正在绑定现有会话…' : '正在打开新执行会话…') : '正在停止旧会话并重新派单…'}</span>` : `${ICON('refresh')}<span>${switchMode ? (reuseExisting ? '确认切换并绑定现有会话' : '确认切换并新建会话') : (state.correctRedispatch !== false ? '停止旧会话并重新派单' : '停止旧会话并退回排队')}</span>`}</button>
          </footer>
        </section>
      </div>`;
    els.app.inert = true;
    if (!wasOpen) {
      const focusTarget = els.correctHost.querySelector('[data-correct-scene]') || els.correctHost.querySelector('[data-correct-close]');
      if (focusTarget) focusTarget.focus({ preventScroll: true });
    } else if (document.activeElement && !els.correctHost.contains(document.activeElement)) {
      const focusTarget = els.correctHost.querySelector('[data-correct-scene]') || els.correctHost.querySelector('[data-correct-close]');
      if (focusTarget) focusTarget.focus({ preventScroll: true });
    }
  }

  function syncDetailHead() {
    const head = els.detail.querySelector('.detail-head');
    if (head) head.classList.toggle('is-stuck', els.detail.scrollTop > 3);
  }

  function toggleInfo() {
    const task = taskById[state.selectedId];
    if (!task) return;
    state.infoOpen = !state.infoOpen;
    if (state.infoOpen) {
      state.infoDetailOpen = false;
      state.flowTarget = '';
      state.flowPreview = null;
      state.flowOptions = null;
      state.flowLoading = true;
      state.hoursInput = '';
      state.rateInput = '';
    }
    renderDetail(state.view || ensureSelection());
    const toggle = els.detail.querySelector('#infoToggle');
    if (toggle) toggle.focus({ preventScroll: true });
    if (state.infoOpen) void loadInfoExtras(task.id);
  }

  async function loadInfoExtras(taskId, opts) {
    const settings = opts || {};
    const task = taskById[taskId];
    if (!task) return;
    const [ares, fres] = await Promise.all([
      rpc('listAttachments', { ticketId: task.ticketId }),
      rpc('publishOptions', { ticketId: task.ticketId }),
    ]);
    if (disposed || state.selectedId !== taskId) return;
    if (ares.ok && Array.isArray(ares.value)) {
      task.attachments = normalizeAttachments({ attachments: ares.value });
      task.attachmentCount = task.attachments.length;
    }
    state.flowOptions = fres.ok ? fres.value : null;
    state.flowLoading = false;
    if (!settings.silent && state.infoOpen) {
      renderDetail(state.view || ensureSelection());
      if (settings.restoreSelector) {
        const target = els.detail.querySelector(settings.restoreSelector);
        if (target) target.focus({ preventScroll: true });
      }
    }
  }

  function focusDetail(selector, fallback) {
    const target = els.detail.querySelector(selector) || (fallback ? els.detail.querySelector(fallback) : null);
    if (target) target.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------------
     Real task actions — every RPC below writes through the existing host API.
     ------------------------------------------------------------------------ */

  async function dispatchTask(taskId) {
    const task = taskById[taskId];
    if (!task || state.dispatchingId) return;
    state.dispatchingId = taskId;
    renderDetail(state.view || ensureSelection());
    let succeeded = false;
    try {
      const res = await rpc('dispatchTask', { taskId: task.taskId, force: true });
      if (disposed) return;
      if (!res.ok) {
        showToast(`派发失败：${messageOf(res.error, '宿主未接受这次派发')}`, 'error');
        return;
      }
      const value = res.value || {};
      if (value.sessionId) {
        state.expandedGroups.running = true;
        succeeded = true;
        await loadData();
        if (disposed) return;
        showToast('会话已创建 · 工单已转入后台执行');
      } else {
        await loadData();
        if (disposed) return;
        showToast('未派发：并发名额已满，或该任务不可自动执行；未新建会话', 'warn');
      }
    } catch (error) {
      if (!disposed) showToast(`派发失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      if (!disposed) {
        state.dispatchingId = null;
        updateAll();
        if (state.selectedId === taskId) {
          if (succeeded) focusDetail('#openSessionBtn', '.detail-title');
          else focusDetail('#dispatchBtn', '.detail-title');
        }
      }
    }
  }

  async function bindSessionTask(taskId) {
    const task = taskById[taskId];
    if (!task || state.bindingSessionId) return;
    const sessionId = String(state.bindSessionText || '').trim();
    let invalid = '';
    if (!sessionId) invalid = '请先粘贴现有会话 ID（session-…）';
    else if (!/^session-[A-Za-z0-9-]+$/.test(sessionId)) invalid = '会话 ID 格式不正确，应为 session-…，请粘贴完整会话 ID';
    if (invalid) {
      state.bindSessionError = invalid;
      showToast(invalid, 'warn');
      updateAll();
      focusDetail('[data-op-field="bind-session"]');
      return;
    }
    state.bindingSessionId = taskId;
    state.bindSessionError = '';
    updateAll();
    let succeeded = false;
    try {
      const res = await rpc('bindTaskSession', { taskId: task.taskId, sessionId });
      if (disposed) return;
      if (!res.ok) {
        const message = messageOf(res.error, '宿主未接受本次绑定');
        state.bindSessionError = message;
        showToast(`绑定失败：${message}`, 'error');
        return;
      }
      state.expandedGroups.running = true;
      state.bindSessionText = '';
      state.bindSessionError = '';
      succeeded = true;
      await loadData();
      if (disposed) return;
      showToast('已绑定现有会话 · 复用原会话，不新建会话');
    } catch (error) {
      if (!disposed) {
        const message = messageOf(error, '请稍后重试');
        state.bindSessionError = message;
        showToast(`绑定失败：${message}`, 'error');
      }
    } finally {
      if (!disposed) {
        state.bindingSessionId = null;
        updateAll();
        if (state.selectedId === taskId) focusDetail(succeeded ? '#openSessionBtn' : '[data-op-field="bind-session"]', '.detail-title');
      }
    }
  }

  async function runTaskAction(kind, task) {
    if (!task || state.actionBusy) return;
    state.actionBusy = kind;
    updateAll();
    try {
      let res;
      const feedback = state.reviseText.trim();
      if (kind === 'approve') res = await rpc('approveTask', { taskId: task.taskId, feedback });
      else if (kind === 'accept') res = await rpc('acceptTask', { taskId: task.taskId });
      else res = await rpc('reviseTask', { taskId: task.taskId, feedback });
      if (disposed) return;
      if (!res.ok) {
        showToast(`${kind === 'accept' ? '验收' : kind === 'approve' ? '批准' : '打回'}失败：${messageOf(res.error, '操作未生效')}`, 'error');
        return;
      }
      const success = kind === 'approve' ? '已批准方案 · 原会话将继续实施' : kind === 'accept' ? '已在本地验收并只读归档 · 星图状态尚未回写' : '已提交意见 · 任务已打回重新处理';
      state.reviseText = '';
      await loadData();
      if (!disposed) showToast(success);
    } catch (error) {
      if (!disposed) showToast(`操作失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      if (!disposed) {
        state.actionBusy = '';
        updateAll();
        focusDetail('.detail-title');
      }
    }
  }

  function currentTicketTask() {
    return taskById[state.selectedId] || null;
  }

  async function submitHours() {
    const task = currentTicketTask();
    if (!task || state.actionBusy) return;
    const raw = String(state.hoursInput).trim();
    if (raw === '') { showToast('请先填写今日工时（支持小数，如 1.5）', 'warn'); focusDetail('[data-op-field="hours"]'); return; }
    const hours = Number(raw);
    if (!Number.isFinite(hours) || hours < 0) { showToast('工时需要是大于等于 0 的数字', 'warn'); focusDetail('[data-op-field="hours"]'); return; }
    state.actionBusy = 'hours';
    renderDetail(state.view || ensureSelection());
    focusDetail('[data-op="submit-hours"]');
    try {
      const res = await rpc('submitHours', { items: [{ ticketId: task.ticketId, hours }] });
      if (disposed) return;
      if (!res.ok) { showToast(`工时提交失败：${messageOf(res.error, '请稍后重试')}`, 'error'); return; }
      state.hoursInput = '';
      await loadData({ info: true });
      if (!disposed) showToast(hours > 0 ? `已登记 ${hours} 小时` : '已清除该工单今日工时');
    } catch (error) {
      if (!disposed) showToast(`工时提交失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      if (!disposed) { state.actionBusy = ''; updateAll(); }
    }
  }

  async function refreshCurrentTicket() {
    const task = currentTicketTask();
    if (!task || state.actionBusy) return;
    state.actionBusy = 'refresh-ticket';
    renderDetail(state.view || ensureSelection());
    try {
      // 只刷新当前这一条星图事项：正文、状态、负责人、起止时间、流程/完成率与附件；
      // 不调用整项目 sync，也不读取或改写同项目的其他工单。
      const res = await rpc('refreshTicket', { ticketId: task.ticketId });
      if (disposed) return;
      if (!res.ok) { showToast(`刷新本工单失败：${messageOf(res.error, '请稍后重试')}`, 'error'); return; }
      await loadData({ info: true });
      if (disposed) return;
      if (res.value?.removed) {
        showToast('星图已不再收录该事项，已从本地移除', 'warn');
      } else {
        const current = taskById[task.taskId] || taskById[task.id];
        if (current && current.group === 'closed') {
          state.expandedGroups.closed = true;
          state.selectedId = current.id;
          updateAll();
        }
        showToast('已刷新本工单的最新信息与附件');
      }
    } catch (error) {
      if (!disposed) showToast(`刷新本工单失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      if (!disposed) { state.actionBusy = ''; updateAll(); }
    }
  }

  async function reassignTask(task, sceneId) {
    if (!task || state.actionBusy) return;
    if ((sceneId || 'unassigned') === task.wsId) return;
    state.actionBusy = 'reassign';
    renderDetail(state.view || ensureSelection());
    try {
      const res = await rpc('reassignTask', { taskId: task.taskId, sceneId: sceneId || '' });
      if (disposed) return;
      if (!res.ok) { showToast(`调整工作空间失败：${messageOf(res.error, '请稍后重试')}`, 'error'); return; }
      await loadData({ info: true });
      if (!disposed) showToast('已调整所属工作空间');
    } catch (error) {
      if (!disposed) showToast(`调整工作空间失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      if (!disposed) { state.actionBusy = ''; updateAll(); }
    }
  }

  function flowOperations() {
    const operations = { processStatus: state.flowTarget };
    const raw = String(state.rateInput ?? '').trim();
    const rate = Number(raw);
    if (raw !== '' && Number.isFinite(rate)) operations.completeRate = Math.max(0, Math.min(100, Math.round(rate)));
    return operations;
  }

  async function flowPreview() {
    const task = currentTicketTask();
    if (!task || !state.flowTarget || state.actionBusy) return;
    state.actionBusy = 'flow-preview';
    renderDetail(state.view || ensureSelection());
    try {
      const res = await rpc('publishPreview', { ticketId: task.ticketId, operations: flowOperations() });
      if (disposed) return;
      if (!res.ok) { showToast(`回写预览失败：${messageOf(res.error, '请检查目标状态')}`, 'error'); return; }
      state.flowPreview = res.value || {};
    } catch (error) {
      if (!disposed) showToast(`回写预览失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      if (!disposed) {
        state.actionBusy = '';
        renderDetail(state.view || ensureSelection());
        focusDetail(state.flowPreview ? '[data-op="flow-publish"]' : '[data-op="flow-preview"]');
      }
    }
  }

  async function flowPublish() {
    const task = currentTicketTask();
    if (!task || !state.flowTarget || !state.flowPreview || state.actionBusy) return;
    state.actionBusy = 'flow-publish';
    renderDetail(state.view || ensureSelection());
    try {
      const res = await rpc('publish', { ticketId: task.ticketId, operations: flowOperations(), confirm: true });
      if (disposed) return;
      if (!res.ok) { showToast(`回写失败：${messageOf(res.error, '星图未接受本次流转')}`, 'error'); return; }
      const receipts = Array.isArray(res.value?.receipts) ? res.value.receipts : [];
      state.flowPreview = null;
      state.flowTarget = '';
      state.rateInput = '';
      await loadData({ info: true });
      if (!disposed) showToast(`已回写星图：${receipts.join('，') || '完成'}`);
    } catch (error) {
      if (!disposed) showToast(`回写失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      if (!disposed) { state.actionBusy = ''; updateAll(); }
    }
  }

  async function syncAttachments(task) {
    if (!task || state.attachBusy) return;
    state.attachBusy = 'sync';
    renderDetail(state.view || ensureSelection());
    focusDetail('[data-sync-attachments]');
    try {
      const res = await rpc('syncAttachments', { ticketId: task.ticketId });
      if (disposed) return;
      if (!res.ok) { showToast(`附件同步失败：${messageOf(res.error, '请稍后重试')}`, 'error'); return; }
      const run = res.value || {};
      state.attachBusy = '';
      await loadInfoExtras(task.id, { restoreSelector: '[data-sync-attachments]' });
      if (!disposed) showToast(`附件已同步 · 新增 ${run.added ?? 0} · 更新 ${run.changed ?? 0}${run.names?.length ? `（${run.names.join('、')}）` : ''}`);
    } catch (error) {
      if (!disposed) showToast(`附件同步失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      if (!disposed) {
        state.attachBusy = '';
        if (state.infoOpen) renderDetail(state.view || ensureSelection());
      }
    }
  }

  /* ------------------------------------------------------------------------
     Attachment preview — reuses the legacy modal CSS (host-token surface).
     ------------------------------------------------------------------------ */

  function base64ToBytes(base64) {
    const binary = atob(String(base64 ?? ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function previewKindOf(mime, name) {
    const m = String(mime ?? '').toLowerCase();
    const ext = (/\.([a-z0-9]+)$/i.exec(String(name ?? ''))?.[1] ?? '').toLowerCase();
    if (m.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) return 'image';
    if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (ext === 'docx' || m.includes('wordprocessingml')) return 'docx';
    if (ext === 'xlsx' || m.includes('spreadsheetml')) return 'xlsx';
    if (m.startsWith('text/') || ['txt', 'md', 'json', 'csv', 'log', 'xml', 'yml', 'yaml', 'sql', 'js', 'ts', 'html', 'css'].includes(ext)) return 'text';
    return 'other';
  }

  function decodeText(bytes) {
    const utf8 = new TextDecoder('utf-8').decode(bytes);
    if (!utf8.includes('\uFFFD')) return utf8;
    try { return new TextDecoder('gbk').decode(bytes); } catch { return utf8; }
  }

  function docRunsHtml(runs) {
    return (runs || []).map(run => run.bold || run.italic
      ? `<span style="${run.bold ? 'font-weight:600;' : ''}${run.italic ? 'font-style:italic;' : ''}">${esc(run.text)}</span>`
      : esc(run.text)).join('');
  }

  function docBlocksHtml(blocks) {
    let orderedIndex = 0;
    return (blocks || []).map(block => {
      if (block.type === 'h') { orderedIndex = 0; const level = Math.min(Math.max(Number(block.level) || 1, 1), 4); return `<h${level} class="xt-doc-h">${docRunsHtml(block.runs)}</h${level}>`; }
      if (block.type === 'li') { const marker = block.ordered ? `${(orderedIndex += 1)}.` : '·'; return `<p class="xt-doc-li">${marker} ${docRunsHtml(block.runs)}</p>`; }
      orderedIndex = 0;
      if (block.type === 'table') return `<table class="xt-doc-table"><tbody>${(block.rows || []).map(row => `<tr>${row.map(cell => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      return `<p class="xt-doc-p">${docRunsHtml(block.runs)}</p>`;
    }).join('');
  }

  function xlsxSheetHtml(sheet) {
    if (!sheet) return '';
    const table = `<table class="xt-xlsx-table"><tbody>${(sheet.rows || []).map((row, index) => `<tr${index === 0 ? ' class="head"' : ''}>${row.map(cell => `<td title="${esc(cell)}">${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const note = sheet.truncated ? `<p class="xt-xlsx-note">只显示了前 ${sheet.rows.length} 行 / 40 列（共 ${sheet.totalRows} 行），完整内容请「另存为」或「打开文件」。</p>` : '';
    return `<div class="xt-xlsx">${table}${note}</div>`;
  }

  function previewHtml() {
    const p = state.preview;
    if (!p) return '';
    let body = '';
    if (p.loading) body = '<div class="xt-modal-hint">正在读取附件…</div>';
    else if (p.kind === 'image') body = `<img class="xt-modal-img" src="${esc(p.url)}" alt="${esc(p.name)}">`;
    else if (p.kind === 'pdf') body = `<iframe class="xt-modal-frame" src="${esc(p.url)}" title="${esc(p.name)}"></iframe>`;
    else if (p.kind === 'docx') body = `<div class="xt-modal-doc">${docBlocksHtml(p.blocks || [])}</div>`;
    else if (p.kind === 'xlsx') {
      const sheets = p.sheets || [];
      const tabs = sheets.length > 1 ? `<div class="xt-xlsx-tabs">${sheets.map((sheet, index) => `<button class="xt-xlsx-tab${index === state.previewSheet ? ' on' : ''}" type="button" data-preview-sheet="${index}">${esc(sheet.name)}</button>`).join('')}</div>` : '';
      body = `<div class="xt-modal-sheet">${tabs}${xlsxSheetHtml(sheets[state.previewSheet] || sheets[0])}</div>`;
    } else if (p.kind === 'text') body = `<pre class="xt-modal-text">${esc(p.text || '')}</pre>`;
    else body = `<div class="xt-modal-cached"><div class="xt-modal-badge">已缓存到本地</div><p class="xt-modal-cachedname">${esc(p.name || '附件')}</p><p class="xt-modal-hint small">这类文件浏览器无法直接还原版式，可用系统程序打开，或另存到自己的目录。</p>${p.path ? `<p class="xt-modal-path xt-mono" title="${esc(p.path)}">${esc(p.path)}</p>` : ''}</div>`;
    const busy = state.attachBusy === String(p.id);
    const openBusy = busy && !p.loading && state.previewAction === 'open';
    const saveBusy = busy && !p.loading && state.previewAction === 'save';
    const kindLabel = p.kind === 'docx' ? 'Word 文档 · 只读预览（版式简化，原样看请「打开文件」）' : p.kind === 'xlsx' ? 'Excel 表格 · 只读预览（公式/样式不还原，原样看请「打开文件」）' : (p.mime || '');
    return `
      <div class="xt-modal" data-preview-backdrop>
        <div class="xt-modal-card" role="dialog" aria-modal="true" aria-label="附件预览：${esc(p.name || '附件')}">
          <div class="xt-modal-head">
            <span class="xt-modal-name" title="${esc(p.name || '')}">${esc(p.name || '附件')}</span>
            ${p.size ? `<span class="xt-modal-size">${esc(fileSizeText(p.size))}</span>` : ''}
            <button class="xt-modal-x" type="button" data-preview-close aria-label="关闭预览">${ICON('x')}</button>
          </div>
          <div class="xt-modal-body">${body}</div>
          <div class="xt-modal-foot">
            <span class="xt-modal-mime">${esc(kindLabel)}</span>
            <button class="xt-btn" type="button" data-preview-open${busy || p.loading ? ' disabled' : ''}>${openBusy ? '打开中…' : `${ICON('external')}打开文件`}</button>
            <button class="xt-btn" type="button" data-preview-save${busy || p.loading ? ' disabled' : ''}>${saveBusy ? '保存中…' : `${ICON('download')}另存为…`}</button>
            <button class="xt-btn primary" type="button" data-preview-close>关闭</button>
          </div>
        </div>
      </div>`;
  }

  function renderPreview() {
    if (!els.previewHost) return;
    els.previewHost.innerHTML = previewHtml();
    if (state.preview) {
      els.app.inert = true;
      const close = els.previewHost.querySelector('.xt-modal-x');
      if (close) close.focus({ preventScroll: true });
    }
  }

  function closePreview(cancelPending) {
    if (!state.preview) return;
    if (cancelPending !== false) {
      // Dismissing while a read is in flight cancels its late result.
      state.attachSeq += 1;
      state.attachBusy = '';
    }
    if (state.previewUrl) { try { URL.revokeObjectURL(state.previewUrl); } catch { /* ignore */ } }
    state.preview = null;
    state.previewUrl = '';
    state.previewSheet = 0;
    state.previewAction = '';
    if (els.previewHost) els.previewHost.innerHTML = '';
    els.app.inert = Boolean(state.configOpen);
    if (state.configOpen) {
      const target = els.drawerLayer.querySelector('[data-toggle-ws][aria-checked]') || els.drawerLayer.querySelector('button');
      if (target) target.focus({ preventScroll: true });
    } else {
      const back = els.detail.querySelector(`[data-attachment-id="${state.attachId || ''}"]`) || els.detail.querySelector('#infoToggle');
      if (back) back.focus({ preventScroll: true });
    }
  }

  async function openAttachment(task, file) {
    if (!task || !file || state.attachBusy) return;
    const seq = ++state.attachSeq;
    state.attachId = String(file.id);
    const guess = previewKindOf('', file.name);
    if (guess === 'other') {
      state.preview = { ...file, ticketId: task.ticketId, kind: 'cached', loading: false, path: file.raw?.path || '' };
      renderPreview();
      return;
    }
    state.attachBusy = String(file.id);
    state.previewSheet = 0;
    state.previewAction = '';
    state.preview = { ...file, ticketId: task.ticketId, loading: true, kind: guess };
    renderPreview();
    const button = els.detail.querySelector(`[data-attachment-id="${CSS.escape(String(file.id))}"]`);
    if (button) { button.classList.add('is-busy'); button.disabled = true; }
    try {
      const res = await rpc('readAttachment', { ticketId: task.ticketId, annexId: file.id });
      if (disposed || seq !== state.attachSeq) return;
      if (!res.ok) {
        if (state.preview && state.preview.id === file.id) closePreview(false);
        showToast(`预览失败：${messageOf(res.error, '请稍后重试')}`, 'error');
        return;
      }
      const data = res.value || {};
      const name = data.name || file.name || `附件-${file.id}`;
      const mime = data.mime || '';
      const kind = data.kind || previewKindOf(mime, name);
      const next = { ...file, ticketId: task.ticketId, name, mime, size: data.size ?? file.size, kind, loading: false };
      if (kind === 'docx') next.blocks = data.blocks || [];
      else if (kind === 'xlsx') next.sheets = data.sheets || [];
      else if (kind === 'other' || kind === 'cached') { next.kind = 'cached'; next.path = data.path || file.raw?.path || ''; }
      else {
        const bytes = base64ToBytes(data.base64);
        if (kind === 'text') next.text = decodeText(bytes);
        else if (kind === 'image' || kind === 'pdf') {
          if (state.previewUrl) { try { URL.revokeObjectURL(state.previewUrl); } catch { /* ignore */ } }
          state.previewUrl = URL.createObjectURL(new Blob([bytes], { type: mime || 'application/octet-stream' }));
          next.url = state.previewUrl;
        }
      }
      state.attachNames[file.id] = name;
      state.preview = next;
      state.previewSheet = 0;
      state.attachBusy = '';
      renderPreview();
    } catch (error) {
      if (!disposed && seq === state.attachSeq) {
        if (state.preview && state.preview.id === file.id) closePreview(false);
        showToast(`预览失败：${messageOf(error, '附件暂时无法读取')}`, 'error');
      }
    } finally {
      if (seq === state.attachSeq) state.attachBusy = '';
      if (!disposed && button && button.isConnected) { button.classList.remove('is-busy'); button.disabled = false; }
      if (!disposed && !state.preview && button && button.isConnected) button.focus({ preventScroll: true });
    }
  }

  async function previewFileAction(kind) {
    const p = state.preview;
    if (!p || state.attachBusy) return;
    state.attachBusy = String(p.id);
    state.previewAction = kind;
    renderPreview();
    try {
      const method = kind === 'save' ? 'saveAttachmentAs' : 'openAttachment';
      const res = await rpc(method, { ticketId: p.ticketId || state.attachIdTicket, annexId: p.id });
      if (disposed) return;
      if (!res.ok) { showToast(`${kind === 'save' ? '另存为' : '打开'}失败：${messageOf(res.error, '请稍后重试')}`, 'error'); return; }
      if (kind === 'save') { if (res.value?.path) showToast(`已保存到 ${res.value.path}`); }
      else showToast(`已用系统程序打开 ${res.value?.path || p.name || ''}`);
    } catch (error) {
      if (!disposed) showToast(`${kind === 'save' ? '另存为' : '打开'}失败：${messageOf(error, '请稍后重试')}`, 'error');
    } finally {
      state.attachBusy = '';
      state.previewAction = '';
      if (!disposed && state.preview) renderPreview();
    }
  }

  /* ------------------------------------------------------------------------
     Configuration drawer
     ------------------------------------------------------------------------ */

  function renderDrawer() {
    const previousBody = els.drawerLayer.querySelector('.drawer-body');
    const scrollTop = previousBody ? previousBody.scrollTop : 0;
    const onCount = WORKSPACES.filter(w => w.autoEnabled).length;
    const offCount = WORKSPACES.length - onCount;
    const currentWsId = state.selectedId && taskById[state.selectedId] ? taskById[state.selectedId].wsId : null;

    const rows = WORKSPACES.map(ws => {
      const on = ws.autoEnabled;
      const current = ws.id === currentWsId;
      return `
        <li class="policy-row${current ? ' is-current' : ''}${on ? ' is-on' : ''}">
          <div class="policy-copy">
            <div class="policy-name"><span>${esc(ws.name)}</span>${current ? '<span class="policy-here">当前任务</span>' : ''}</div>
            <p class="policy-sub">${on ? '自动创建执行会话' : '仅同步工单 · 完成分诊'}</p>
          </div>
          <button class="switch" type="button" role="switch" aria-checked="${on}" aria-label="「${esc(ws.name)}」自动执行" data-toggle-ws="${esc(ws.id)}"${state.pendingToggle ? ` disabled${state.pendingToggle === ws.id ? ' aria-busy="true"' : ''}` : ''}><span class="switch-thumb" aria-hidden="true"></span></button>
        </li>`;
    }).join('');

    els.drawerContent.innerHTML = `
      <div class="drawer-head">
        <div class="drawer-top">
          <span class="drawer-kicker">${ICON('sliders')}配置</span>
          <button class="drawer-close" id="drawerCloseBtn" type="button" aria-label="关闭配置">${ICON('x')}</button>
        </div>
        <h2 class="drawer-title" id="drawerTitle">场景与工作空间</h2>
        <p class="drawer-desc">控制每个空间是否自动派发。关闭后仍会同步工单并完成分诊，只是不创建执行会话；已有会话不受影响。</p>
        ${state.autoTrackEnabled === false ? '<p class="revise-hint" style="color:var(--amber-text)">全局「自动派发执行」当前关闭；开启空间开关后，还需在完整配置的「执行子模型」中确认全局开关，调度器才会自动派发。</p>' : ''}
        <div class="drawer-summary">
          <span><i class="summary-dot" aria-hidden="true"></i>已开启 <b>${onCount}</b> 个空间</span>
          <span><i class="summary-dot is-off" aria-hidden="true"></i>仅分诊 <b>${offCount}</b> 个空间</span>
        </div>
      </div>
      <div class="drawer-body">
        <ul class="policy-list" aria-label="工作空间自动执行策略">${rows}</ul>
      </div>
      <div class="drawer-foot">
        <button class="drawer-more" type="button" data-open-full-config>完整配置 ${ICON('arrow-up-right')}</button>
        <span class="drawer-foot-note">开关即时写入场景配置</span>
        <button class="btn btn-secondary btn-compact" id="drawerDoneBtn" type="button">完成</button>
      </div>`;

    const body = els.drawerLayer.querySelector('.drawer-body');
    if (body) body.scrollTop = scrollTop;
  }

  function openDrawer(trigger) {
    if (state.configOpen) return;
    if (state.railOpen) closeRail(false);
    state.lastFocusBeforeDrawer = trigger || document.activeElement;
    state.configOpen = true;
    renderDrawer();
    els.app.inert = true;
    els.drawerLayer.inert = false;
    els.drawerLayer.classList.add('is-open');
    els.drawerLayer.setAttribute('aria-hidden', 'false');
    const target = els.drawerLayer.querySelector('.policy-row.is-current .switch') || els.drawerLayer.querySelector('.drawer-close');
    if (target) target.focus({ preventScroll: true });
  }

  function closeDrawer(restoreFocus) {
    if (!state.configOpen) return;
    state.configOpen = false;
    els.drawerLayer.classList.remove('is-open');
    els.drawerLayer.setAttribute('aria-hidden', 'true');
    els.drawerLayer.inert = true;
    els.app.inert = false;
    const previous = state.lastFocusBeforeDrawer;
    state.lastFocusBeforeDrawer = null;
    if (restoreFocus === false) return;
    if (previous && previous.isConnected && !previous.disabled && typeof previous.focus === 'function') {
      previous.focus({ preventScroll: true });
      return;
    }
    const fallback = els.detail.querySelector('#dispatchBtn, #openSessionBtn, #stateTitle, .detail-title');
    if (fallback) fallback.focus({ preventScroll: true });
  }

  async function toggleWorkspaceAuto(wsId) {
    const ws = wsById[wsId];
    if (!ws || state.pendingToggle) return;
    const previous = ws.autoEnabled;
    const next = !previous;
    state.pendingToggle = wsId;
    renderDrawer();
    try {
      const raw = ws.raw || {};
      const res = await rpc('saveScene', {
        sceneId: ws.id,
        name: ws.name,
        workspaceId: raw.workspaceId ?? '',
        cwd: raw.cwd ?? '',
        defaultPreset: raw.defaultPreset ?? '',
        autoDispatch: next,
      });
      if (disposed) return;
      if (!res.ok) {
        showToast(`保存失败：${messageOf(res.error, '场景配置未能写入')}`, 'error');
        state.pendingToggle = '';
        renderDrawer();
        updateAll();
        const back = els.drawerLayer.querySelector(`[data-toggle-ws="${wsId}"]`);
        if (back) back.focus({ preventScroll: true });
        return;
      }
      ws.autoEnabled = next;
      if (ws.raw) ws.raw.autoDispatch = next;
      state.pendingToggle = '';
      renderDrawer();
      updateAll();
      const target = els.drawerLayer.querySelector(`[data-toggle-ws="${wsId}"]`);
      if (target) target.focus({ preventScroll: true });
      const suffix = next && state.autoTrackEnabled === false ? '；全局自动派发当前关闭，请在完整配置中打开' : '';
      showToast(`已${next ? '开启' : '关闭'}「${ws.name}」自动执行${suffix}`, next && state.autoTrackEnabled === false ? 'warn' : 'ok');
    } catch (error) {
      if (disposed) return;
      state.pendingToggle = '';
      renderDrawer();
      updateAll();
      showToast(`保存失败：${messageOf(error, '场景配置未能写入')}`, 'error');
      const back = els.drawerLayer.querySelector(`[data-toggle-ws="${wsId}"]`);
      if (back) back.focus({ preventScroll: true });
    }
  }

  function trapDrawerFocus(event) {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(els.drawerLayer.querySelectorAll('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter(el => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ------------------------------------------------------------------------
     Toast and global rendering
     ------------------------------------------------------------------------ */

  async function writeClipboardText(text) {
    try {
      if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Permission denied / insecure webview: fall back to a selected off-screen field.
    }
    const field = document.createElement('textarea');
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    field.value = text;
    field.setAttribute('readonly', '');
    field.setAttribute('aria-hidden', 'true');
    field.tabIndex = -1;
    field.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
    root.appendChild(field);
    let copied = false;
    try {
      field.focus({ preventScroll: true });
      field.select();
      field.setSelectionRange(0, text.length);
      copied = document.execCommand('copy') === true;
    } catch {
      copied = false;
    }
    field.remove();
    if (previous && previous.isConnected) previous.focus({ preventScroll: true });
    return copied;
  }

  function paintCopyState(id, copied) {
    root.querySelectorAll('[data-copy-id]').forEach(button => {
      if (button.dataset.copyId !== id) return;
      button.classList.toggle('is-copied', copied);
      const number = taskById[id]?.displayId || id;
      button.setAttribute('aria-label', `${copied ? '已复制' : '复制'}工单编号 ${number}`);
      button.title = copied ? '已复制' : '复制工单编号';
      const label = button.querySelector('[data-copy-label]');
      if (label) label.textContent = copied ? '已复制' : '复制';
    });
  }

  async function copyTicketId(rawId) {
    const id = String(rawId ?? '').trim();
    if (!id) return;
    const number = taskById[id]?.displayId || id;
    const copied = await writeClipboardText(number);
    if (disposed) return;
    if (!copied) {
      showToast('复制失败，请打开该工单，在详情中点击编号选中后复制', 'warn');
      return;
    }
    if (copyFeedbackTimer !== null) {
      window.clearTimeout(copyFeedbackTimer);
      pendingTimers.delete(copyFeedbackTimer);
      copyFeedbackTimer = null;
    }
    const previousId = copiedId;
    copiedId = id;
    if (previousId && previousId !== id) paintCopyState(previousId, false);
    paintCopyState(id, true);
    showToast(`已复制工单编号 ${number}`);
    copyFeedbackTimer = later(() => {
      copyFeedbackTimer = null;
      const expiredId = copiedId;
      copiedId = '';
      if (expiredId) paintCopyState(expiredId, false);
    }, 1800);
  }

  function showToast(message, tone) {
    window.clearTimeout(state.toastTimer);
    pendingTimers.delete(state.toastTimer);
    els.toast.textContent = message;
    els.toast.classList.remove('is-error', 'is-warn');
    if (tone === 'error') els.toast.classList.add('is-error');
    if (tone === 'warn') els.toast.classList.add('is-warn');
    els.toast.classList.add('is-visible');
    state.toastTimer = later(() => {
      els.toast.classList.remove('is-visible');
      els.toast.classList.remove('is-error', 'is-warn');
    }, tone === 'error' ? 4200 : 3000);
  }

  function updateAll(view) {
    if (!state.loaded) return;
    const current = view || ensureSelection();
    state.view = current;
    updateHeadTop(current);
    updateQueryNote();
    updateRailSelection();
    renderTaskList(current);
    renderDetail(current);
  }

  /* ------------------------------------------------------------------------
     Events
     ------------------------------------------------------------------------ */

  function onDocumentPointerDown(event) {
    if (state.filterMenu && !event.target.closest('.filter')) closeFilterMenu(false);
  }

  function onDocumentKeyDown(event) {
    if (event.key === 'Escape') {
      if (state.preview) {
        event.preventDefault();
        closePreview();
        return;
      }
      if (state.correctOpen) {
        event.preventDefault();
        closeCorrection();
        return;
      }
      if (state.configOpen) {
        event.preventDefault();
        closeDrawer(true);
        return;
      }
      if (state.filterMenu) {
        event.preventDefault();
        closeFilterMenu(true);
        return;
      }
      if (state.railOpen) {
        event.preventDefault();
        closeRail(true);
        return;
      }
      if (isMobileView() && els.app.classList.contains('is-detail-open')) {
        event.preventDefault();
        goBackToList();
      }
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !state.preview && !state.configOpen) {
      const task = currentTicketTask();
      if (task && task.group === 'plan' && !state.actionBusy) {
        event.preventDefault();
        void runTaskAction('approve', task);
      }
      return;
    }

    const isTyping = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]');
    if (event.key === '/' && !isTyping && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (state.configOpen || state.preview) return;
      event.preventDefault();
      if (state.railOpen) closeRail(false);
      if (isMobileView() && els.app.classList.contains('is-detail-open')) goBackToList();
      els.search.focus({ preventScroll: true });
    }
  }

  function openSelectedSession(taskId) {
    const task = taskById[taskId];
    if (!task || !task.sessionId) { showToast('这条任务还没有执行会话', 'warn'); return; }
    let opened = false;
    try { opened = options.openSession(task.sessionId) === true; } catch { opened = false; }
    if (!opened) showToast(`未能打开执行会话 ${task.sessionId}，请从侧栏会话列表进入`, 'warn');
  }

  function bindEvents() {
    /* Left rail */
    els.overviewCard.addEventListener('click', () => {
      if (!state.loaded) return;
      if (state.wsFilter === 'all' && !state.keyword && !Object.values(state.filters).some(Boolean)) {
        els.detail.scrollTop = 0;
        showToast('已在全部工作空间');
        return;
      }
      state.wsFilter = 'all';
      state.infoOpen = false;
      updateAll();
    });

    els.wsList.addEventListener('click', event => {
      const syncButton = event.target.closest('[data-ws-sync]');
      if (syncButton) {
        void refreshSingleWorkspace(syncButton);
        return;
      }
      const select = event.target.closest('[data-ws-select]');
      if (!select || !state.loaded) return;
      const next = select.dataset.wsSelect;
      if (next === state.wsFilter) {
        if (isOverlayRail()) closeRail(false);
        return;
      }
      state.wsFilter = next;
      state.infoOpen = false;
      state.flowPreview = null;
      state.reviseText = '';
      const wasOverlay = isOverlayRail();
      updateAll();
      if (wasOverlay) {
        closeRail(false);
        if (!isMobileView()) {
          const card = els.taskList.querySelector('.task-card.is-selected') || els.taskList.querySelector('.task-card');
          if (card) card.focus({ preventScroll: true });
        }
      }
    });

    els.configEntry.addEventListener('click', () => openDrawer(els.configEntry));
    els.railToggle.addEventListener('click', () => {
      if (state.railOpen) closeRail(true);
      else openRail();
    });
    els.railScrim.addEventListener('click', () => closeRail(true));

    /* Header + search */
    els.syncBtn.addEventListener('click', () => { void syncAll(); });
    els.search.addEventListener('input', () => {
      state.keyword = els.search.value;
      updateSearchUI();
      if (state.filterMenu) closeFilterMenu(false);
      updateAll();
    });
    els.search.addEventListener('keydown', event => {
      if (event.key === 'Escape' && els.search.value) {
        event.preventDefault();
        event.stopPropagation();
        state.keyword = '';
        els.search.value = '';
        updateSearchUI();
        updateAll();
      }
    });
    els.searchClear.addEventListener('click', () => {
      state.keyword = '';
      els.search.value = '';
      updateSearchUI();
      updateAll();
      els.search.focus({ preventScroll: true });
    });
    els.clearFilters.addEventListener('click', clearAllFilters);

    /* Custom selects */
    els.filterRow.addEventListener('click', event => {
      const trigger = event.target.closest('[data-filter-trigger]');
      if (trigger) {
        const key = trigger.dataset.filterTrigger;
        if (state.filterMenu === key) closeFilterMenu(true);
        else openFilterMenu(key);
        return;
      }
      const option = event.target.closest('[data-filter-option]');
      if (option) chooseFilter(option.dataset.filterOption, option.dataset.value);
    });

    els.filterRow.addEventListener('keydown', event => {
      const trigger = event.target.closest('.filter-trigger');
      if (trigger && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        openFilterMenu(trigger.dataset.filterTrigger, event.key === 'ArrowUp' ? 'last' : 'first');
        return;
      }
      if (!state.filterMenu) return;
      const menu = els.filterRow.querySelector(`#filter-menu-${state.filterMenu}`);
      if (!menu) return;
      const options = Array.from(menu.querySelectorAll('.filter-option'));
      const index = options.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        options[(index + 1 + options.length) % options.length].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        options[(index - 1 + options.length) % options.length].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        options[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        options[options.length - 1].focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeFilterMenu(true);
      } else if (event.key === 'Tab') {
        closeFilterMenu(false);
      }
    });

    /* Task list */
    els.taskList.addEventListener('click', event => {
      if (event.target.closest('[data-retry-load]')) { void loadData(); return; }
      const clearButton = event.target.closest('[data-clear-all]');
      if (clearButton) { clearAllFilters(); return; }
      const groupToggle = event.target.closest('[data-group-toggle]');
      if (groupToggle) { toggleGroup(groupToggle.dataset.groupToggle); return; }
      // The copy control is a sibling of the card button: copying must not change selection.
      const copyButton = event.target.closest('[data-copy-id]');
      if (copyButton) { void copyTicketId(copyButton.dataset.copyId); return; }
      const card = event.target.closest('[data-task-id]');
      if (card) selectTask(card.dataset.taskId, { restoreFocus: true });
    });

    els.taskList.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      if (isMobileView()) return;
      const card = event.target.closest('[data-task-id]');
      if (!card) return;
      const cards = Array.from(els.taskList.querySelectorAll('[data-task-id]'));
      const index = cards.indexOf(card);
      if (index < 0) return;
      const next = cards[index + (event.key === 'ArrowDown' ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      selectTask(next.dataset.taskId, { restoreFocus: true });
    });

    /* Detail interactions — every button maps to a real action or read-only view. */
    els.detail.addEventListener('click', event => {
      const copyButton = event.target.closest('[data-copy-id]');
      if (copyButton) { void copyTicketId(copyButton.dataset.copyId); return; }
      const correct = event.target.closest('[data-correct-task]');
      if (correct) { openCorrection(taskById[correct.dataset.correctTask]); return; }
      const switchTask = event.target.closest('[data-switch-task]');
      if (switchTask) { openCorrection(taskById[switchTask.dataset.switchTask], 'switch'); return; }
      const dispatch = event.target.closest('[data-dispatch]');
      if (dispatch) { void dispatchTask(dispatch.dataset.dispatch); return; }
      const bind = event.target.closest('[data-bind-session]');
      if (bind) { void bindSessionTask(bind.dataset.bindSession); return; }
      if (event.target.closest('[data-open-config]')) { openDrawer(event.target.closest('[data-open-config]')); return; }
      const openSession = event.target.closest('[data-open-session]');
      if (openSession) { openSelectedSession(openSession.dataset.openSession); return; }
      if (event.target.closest('#infoToggle')) { toggleInfo(); return; }
      if (event.target.closest('#backBtn')) { goBackToList(); return; }
      const action = event.target.closest('[data-action]');
      if (action) { void runTaskAction(action.dataset.action, currentTicketTask()); return; }
      const operation = event.target.closest('[data-op]');
      if (operation) {
        const kind = operation.dataset.op;
        if (kind === 'submit-hours') void submitHours();
        else if (kind === 'refresh-ticket') void refreshCurrentTicket();
        else if (kind === 'flow-preview') void flowPreview();
        else if (kind === 'flow-publish') void flowPublish();
        return;
      }
      const attachment = event.target.closest('[data-attachment-id]');
      if (attachment) {
        const task = currentTicketTask();
        const file = task?.attachments.find(item => String(item.id) === String(attachment.dataset.attachmentId));
        if (file) void openAttachment(task, file);
        return;
      }
      if (event.target.closest('[data-sync-attachments]')) {
        const task = currentTicketTask();
        if (task) void syncAttachments(task);
      }
    });

    els.detail.addEventListener('input', event => {
      const field = event.target.closest('[data-op-field]');
      if (!field) return;
      if (field.dataset.opField === 'hours') state.hoursInput = field.value;
      else if (field.dataset.opField === 'rate') state.rateInput = field.value;
      else if (field.dataset.opField === 'revise') state.reviseText = field.value;
      else if (field.dataset.opField === 'bind-session') {
        state.bindSessionText = field.value;
        if (state.bindSessionError) state.bindSessionError = '';
      }
    });

    els.detail.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !event.target.closest('[data-op-field="bind-session"]')) return;
      event.preventDefault();
      const task = currentTicketTask();
      if (task) void bindSessionTask(task.id);
    });

    els.detail.addEventListener('change', event => {
      const select = event.target.closest('select[data-op]');
      if (!select) return;
      const task = currentTicketTask();
      if (!task) return;
      if (select.dataset.op === 'reassign') { void reassignTask(task, select.value); return; }
      if (select.dataset.op === 'flow-target') {
        state.flowTarget = select.value;
        state.flowPreview = null;
        renderDetail(state.view || ensureSelection());
        focusDetail('[data-op="flow-target"]');
      }
    });

    els.detail.addEventListener('scroll', syncDetailHead, { passive: true });

    /* Drawer */
    els.drawerLayer.addEventListener('click', event => {
      if (event.target.closest('[data-open-full-config]')) {
        closeDrawer(false);
        if (typeof options.onOpenFullConfig === 'function') options.onOpenFullConfig('scene');
        return;
      }
      if (event.target.closest('#drawerCloseBtn') || event.target.closest('#drawerDoneBtn') || event.target.closest('#drawerScrim')) {
        closeDrawer(true);
        return;
      }
      const toggle = event.target.closest('[data-toggle-ws]');
      if (toggle) void toggleWorkspaceAuto(toggle.dataset.toggleWs);
    });

    els.drawerLayer.addEventListener('keydown', trapDrawerFocus);
    els.previewHost.addEventListener('click', event => {
      if (event.target.closest('[data-preview-close]') || event.target.matches('[data-preview-backdrop]')) { closePreview(); return; }
      const sheet = event.target.closest('[data-preview-sheet]');
      if (sheet) {
        state.previewSheet = Number(sheet.dataset.previewSheet) || 0;
        renderPreview();
        const activeTab = els.previewHost.querySelector('.xt-xlsx-tab.on');
        if (activeTab) activeTab.focus({ preventScroll: true });
        return;
      }
    if (event.target.closest('[data-preview-open]')) { void previewFileAction('open'); return; }
      if (event.target.closest('[data-preview-save]')) { void previewFileAction('save'); }
    });

    document.addEventListener('pointerdown', onDocumentPointerDown);
    document.addEventListener('keydown', onDocumentKeyDown);
  }

  function onCorrectionClick(event) {
    if (event.target.closest('[data-correct-close]')) { closeCorrection(); return; }
    if (event.target.closest('[data-correct-submit]')) { void submitCorrection(); }
    const pick = event.target.closest('[data-pick-existing]');
    if (pick && !state.actionBusy) {
      state.correctExistingInput = pick.dataset.pickExisting || '';
      state.correctError = '';
      renderCorrectionDialog();
      const input = els.correctHost.querySelector('[data-correct-existing-input]');
      if (input) input.focus({ preventScroll: true });
      return;
    }
  }

  function onCorrectionInput(event) {
    const field = event.target.closest('[data-correct-reason]');
    if (field) state.correctReason = field.value;
    const existing = event.target.closest('[data-correct-existing-input]');
    if (existing) {
      const caret = typeof existing.selectionStart === 'number' ? existing.selectionStart : existing.value.length;
      state.correctExistingInput = existing.value;
      state.correctError = '';
      // 输入框下方的“已选”提示与底部确认按钮的可用状态依赖完整 ID；同步重绘并保留焦点/光标。
      renderCorrectionDialog();
      const next = els.correctHost.querySelector('[data-correct-existing-input]');
      if (next) {
        next.focus({ preventScroll: true });
        try { next.setSelectionRange(caret, caret); } catch { /* 非文本输入或已分离节点无需恢复选区 */ }
      }
    }
  }

  function onCorrectionChange(event) {
    const mode = event.target.closest('input[name="xtaTargetMode"]');
    if (mode && !state.actionBusy) {
      state.correctTargetMode = mode.value === 'existing' ? 'existing' : 'new';
      state.correctError = '';
      renderCorrectionDialog();
      const next = els.correctHost.querySelector(`input[name="xtaTargetMode"][value="${state.correctTargetMode}"]`);
      if (next) next.focus({ preventScroll: true });
      return;
    }
    const field = event.target.closest('[data-correct-scene], [data-correct-redispatch]');
    if (!field || state.actionBusy === 'correct') return;
    if (field.matches('[data-correct-scene]')) state.correctSceneId = field.value;
    else if (field.matches('[data-correct-redispatch]')) state.correctRedispatch = field.checked;
    state.correctError = '';
    renderCorrectionDialog();
    const refocus = field.matches('[data-correct-scene]') ? '[data-correct-scene]' : '[data-correct-redispatch]';
    const next = els.correctHost.querySelector(refocus);
    if (next) next.focus({ preventScroll: true });
  }

  /* Keyboard-modal guard: Escape is handled globally; Tab cycles inside the dialog. */
  function onCorrectionKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeCorrection();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(els.correctHost.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])'));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }

  /* ------------------------------------------------------------------------
     Boot + lifecycle owned by the React slot.
     ------------------------------------------------------------------------ */

  function destroy() {
    if (disposed) return;
    disposed = true;
    window.clearTimeout(state.toastTimer);
    window.clearInterval(pollTimer);
    pendingTimers.forEach(id => window.clearTimeout(id));
    pendingTimers.clear();
    document.removeEventListener('pointerdown', onDocumentPointerDown);
    document.removeEventListener('keydown', onDocumentKeyDown);
    if (els.correctHost) {
      els.correctHost.removeEventListener('click', onCorrectionClick);
      els.correctHost.removeEventListener('input', onCorrectionInput);
      els.correctHost.removeEventListener('change', onCorrectionChange);
      els.correctHost.removeEventListener('keydown', onCorrectionKeyDown);
    }
    if (state.previewUrl) { try { URL.revokeObjectURL(state.previewUrl); } catch { /* ignore */ } }
    root.innerHTML = '';
  }

  function init() {
    root.innerHTML = WORKBENCH_MARKUP;
    els.previewHost = document.createElement('div');
    els.previewHost.className = 'xta-preview-host';
    root.appendChild(els.previewHost);
    els.correctHost = document.createElement('div');
    els.correctHost.className = 'xta-correct-host';
    root.appendChild(els.correctHost);
    const ids = [
      'app', 'overviewCard', 'wsList', 'configEntry', 'railToggle', 'railScrim',
      'taskCount', 'syncText', 'syncBtn', 'syncLabel', 'taskSearch', 'searchHint',
      'searchClear', 'filterRow', 'queryNote', 'queryNoteText', 'clearFilters',
      'taskList', 'detailPane', 'drawerLayer', 'drawerScrim', 'drawerContent', 'toast'
    ];
    ids.forEach(id => { els[id] = root.querySelector(`#${XTA}${id}`); });
    els.detail = els.detailPane;
    els.search = els.taskSearch;
    els.correctHost.addEventListener('click', onCorrectionClick);
    els.correctHost.addEventListener('input', onCorrectionInput);
    els.correctHost.addEventListener('change', onCorrectionChange);
    els.correctHost.addEventListener('keydown', onCorrectionKeyDown);
    bindEvents();
    updateSearchUI();
    void loadData();
    pollTimer = window.setInterval(() => { void autoRefresh(); }, 30_000);
    return destroy;
  }

  return init();
}
