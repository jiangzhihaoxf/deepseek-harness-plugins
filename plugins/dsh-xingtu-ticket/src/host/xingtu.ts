/**
 * 星图 BS DevOps HTTP 适配器。请求格式以现有 Python 脚本（xt_api.py）和回写记录为准；
 * 未实证的接口只做能力探测，不假定成功。
 */

export interface XingtuResponse<T = unknown> {
  /** 星图成功时 code 可能是数字 200，也可能是字符串 "200"；失败码也可能是字符串 "-2"。 */
  code?: number | string
  msg?: string
  message?: string
  data?: T
}

export interface Envelope<T> {
  ok: boolean
  code?: number
  message: string
  data?: T
}

/**
 * 从 Content-Disposition 里取文件名。
 * 星图附件列表接口不返回文件名，只有下载响应头带 `filename*=UTF-8''%E4%B8%AD.png` 或 `filename="x.png"`。
 */
export function filenameFromDisposition(value: string): string {
  if (!value) return ''
  const star = /filename\*\s*=\s*([^;]+)/i.exec(value)
  if (star) {
    const raw = star[1].trim().replace(/^["']|["']$/g, '')
    const encoded = raw.includes("''") ? raw.split("''").slice(1).join("''") : raw
    try { return decodeURIComponent(encoded) } catch { return encoded }
  }
  const plain = /filename\s*=\s*("([^"]*)"|([^;]+))/i.exec(value)
  const text = (plain?.[2] ?? plain?.[3] ?? '').trim()
  if (!text) return ''
  try { return decodeURIComponent(text) } catch { return text }
}

export class XingtuError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'XingtuError'
  }
}

export interface RawItem {
  id: string
  identifier?: string
  title?: string
  [key: string]: unknown
}

export class XingtuAdapter {
  private token = ''
  private loginPromise: Promise<void> | undefined

  constructor(
    public readonly baseUrl: string,
    private readonly account: string,
    private readonly password: string,
    private readonly timeoutMs = 60_000,
  ) {
    if (!/^https?:\/\//.test(baseUrl)) throw new XingtuError('xingtu/base-url-invalid', '星图地址必须以 http:// 或 https:// 开头')
  }

  private url(path: string): string {
    return this.baseUrl.replace(/\/+$/, '') + path
  }

  private async request<T>(method: 'GET' | 'POST', path: string, payload?: unknown, raw = false, auth = true): Promise<T> {
    const headers: Record<string, string> = {}
    if (auth && this.token) headers.Authorization = this.token
    if (payload !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(this.url(path), {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!res.ok) throw new XingtuError(`xingtu/http-${res.status}`, `${method} ${path} 返回 HTTP ${res.status}`)
    if (raw) return (await res.arrayBuffer()) as T
    const body = (await res.json()) as XingtuResponse<T>
    // 星图的业务码不一定是 number：实测登录/流转/新建返回 "200"，失败返回 "-2"。
    // 旧实现只判断 `typeof code === 'number'`，会把字符串失败码当成成功吞掉，
    // 导致「请先设置开始时间」被忽略、页面却提示已回写星图。
    const code = body?.code
    if (code !== undefined && code !== null && String(code) !== '200') {
      throw new XingtuError(`xingtu/${String(code)}`, `${method} ${path} 失败：${body.msg ?? body.message ?? String(code)}`)
    }
    return body?.data as T
  }

  /**
   * 登录并缓存令牌。
   *
   * 同一适配器上可能有并发调用（例如 sync() 里 `Promise.all([resolveUserId(),
   * myProjects()])`，两个请求在 token 还空着时同时触发登录）。每个请求都会在
   * 收到 401 后各自登录一次，后一次登录会把先一次的令牌顶掉，先一次拿到 401，
   * 于是出现「当前账号没有参与任何星图项目」这类误报。
   * 这里用 in-flight 去重：并发登录共享同一个 Promise，只真正登录一次。
   */
  async login(): Promise<void> {
    if (this.loginPromise) return this.loginPromise
    this.loginPromise = (async () => {
      const data = await this.request<{ accessToken?: { value?: string } }>(
        'POST',
        '/login',
        { account: this.account, password: this.password },
        false,
        false,
      )
      const token = data?.accessToken?.value
      if (!token) throw new XingtuError('xingtu/login-failed', '登录响应中没有 accessToken，请检查地址、账号和密码')
      this.token = token
    })().finally(() => { this.loginPromise = undefined })
    return this.loginPromise
  }

  private async call<T>(method: 'GET' | 'POST', path: string, payload?: unknown, raw = false): Promise<T> {
    // 首次调用（或令牌被 resetAdapter 清空后）先在并发安全的 login() 里拿一次令牌，
    // 这样 Promise.all 里的多个请求不会各自触发登录、互相把对方的令牌顶掉。
    if (!this.token) await this.login()
    try {
      return await this.request<T>(method, path, payload, raw)
    } catch (error) {
      // 未登录或令牌失效时重新登录一次；其余错误原样抛出。
      if (error instanceof XingtuError && error.code.startsWith('xingtu/http-40')) {
        const stale = this.token
        this.token = ''
        await this.login()
        if (this.token && this.token !== stale) return this.request<T>(method, path, payload, raw)
      }
      throw error
    }
  }

  /** 测试连接：只执行登录与一次只读项目查询。 */
  async probe(): Promise<{ projects: number }> {
    await this.login()
    const projects = await this.call<{ id: string; projectName: string }[]>('GET', '/project/list')
    return { projects: Array.isArray(projects) ? projects.length : 0 }
  }

  async myProjects(): Promise<Array<{ id: string; name: string }>> {
    const list = await this.call<Array<Record<string, unknown>>>('GET', '/project/list')
    const out: Array<{ id: string; name: string }> = []
    for (const project of Array.isArray(list) ? list : []) {
      const roles = ['pms', 'maintainers', 'tests', 'devs'] as const
      const involved = roles.some(role => {
        const users = project[role]
        return Array.isArray(users) && users.some(u => u && typeof u === 'object' && (u as Record<string, unknown>).userName === this.account)
      })
      if (involved && typeof project.id === 'string') {
        out.push({ id: project.id, name: String(project.projectName ?? project.id) })
      }
    }
    return out
  }

  /** 从项目成员中找出当前账号的用户 id；找不到时返回空串。 */
  async resolveUserId(): Promise<string> {
    const list = await this.call<Array<Record<string, unknown>>>('GET', '/project/list')
    for (const project of Array.isArray(list) ? list : []) {
      for (const role of ['pms', 'maintainers', 'tests', 'devs']) {
        const users = project[role]
        if (!Array.isArray(users)) continue
        for (const u of users) {
          if (u && typeof u === 'object' && (u as Record<string, unknown>).userName === this.account) {
            const id = (u as Record<string, unknown>).id
            if (typeof id === 'string' && id) return id
          }
        }
      }
    }
    return ''
  }

  async projectItems(projectId: string): Promise<RawItem[]> {
    const items: RawItem[] = []
    for (let page = 1; page < 1000; page++) {
      const data = await this.call<{ records?: RawItem[]; pages?: number } | null>('POST', '/work/item/pageList', {
        current: page,
        size: 200,
        projectId,
      })
      const records = data?.records ?? []
      items.push(...records.filter(r => r && typeof r.id === 'string'))
      const pages = Number(data?.pages ?? 1)
      if (records.length === 0 || page >= (Number.isFinite(pages) ? pages : 1)) break
    }
    return items
  }

  async itemDetail(itemId: string): Promise<Record<string, unknown>> {
    const data = await this.call<Record<string, unknown> | null>('GET', `/work/item/getById?id=${encodeURIComponent(itemId)}`)
    if (!data) throw new XingtuError('xingtu/item-missing', `事项 ${itemId} 不存在或已被删除`)
    // 有些环境的 getById 把项目名/模块/版本放在嵌套的 project 里，而不是平铺字段。
    // 只取目录元数据作缺失时的别名，保留原字段；嵌套对象里可能还有完整项目成员列表，不能整包存入工单。
    const nested = data.project && typeof data.project === 'object' && !Array.isArray(data.project)
      ? data.project as Record<string, unknown> : undefined
    const metadata: Record<string, unknown> = {}
    if (nested) {
      for (const [from, to] of [
        ['id', 'projectId'], ['projectId', 'projectId'], ['projectName', 'projectName'],
        ['projectModuleName', 'projectModuleName'], ['moduleName', 'projectModuleName'],
        ['projectVersionName', 'projectVersionName'], ['versionName', 'projectVersionName'],
      ] as const) {
        if (metadata[to] === undefined && typeof nested[from] === 'string') metadata[to] = nested[from]
      }
    }
    const { project: _nestedProject, ...flat } = data
    return { ...metadata, ...flat }
  }

  /** 工作成员用户 id。接口尚未实证，失败时由调用方降级。 */
  async memberUserIds(itemId: string): Promise<string[]> {
    const data = await this.call<unknown>('GET', `/work/item/listMemberUserIds?id=${encodeURIComponent(itemId)}`)
    if (!Array.isArray(data)) throw new XingtuError('xingtu/member-shape', 'listMemberUserIds 返回结构不是数组')
    return data.map(v => (typeof v === 'string' ? v : String((v as Record<string, unknown>)?.id ?? ''))).filter(Boolean)
  }

  /** 成员姓名，与成员 id 分属星图的两个只读接口；返回 id → 姓名的映射。 */
  async memberUserNames(itemId: string, memberIds: string[] = []): Promise<Record<string, string>> {
    const data = await this.call<unknown>('GET', `/work/item/listMemberUserNames?id=${encodeURIComponent(itemId)}`)
    const names: Record<string, string> = {}
    if (Array.isArray(data)) {
      data.forEach((member, index) => {
        if (typeof member === 'string') {
          // 有些环境只返回与 id 列表同序的姓名数组，缺少 id 时不能按姓名当键。
          if (memberIds[index]) names[memberIds[index]] = member
        } else if (member && typeof member === 'object') {
          const entry = member as Record<string, unknown>
          const id = String(entry.id ?? entry.userId ?? memberIds[index] ?? '')
          if (id) names[id] = String(entry.userName ?? entry.name ?? entry.nickName ?? entry.realName ?? '')
        }
      })
    } else if (data && typeof data === 'object') {
      for (const [id, name] of Object.entries(data as Record<string, unknown>)) {
        if (typeof name === 'string') names[id] = name
        else if (name && typeof name === 'object') {
          const entry = name as Record<string, unknown>
          names[id] = String(entry.userName ?? entry.name ?? entry.nickName ?? entry.realName ?? '')
        }
      }
    } else {
      throw new XingtuError('xingtu/member-shape', 'listMemberUserNames 返回结构无法识别')
    }
    return names
  }

  /**
   * 附件列表。星图的 /biz/annex/listByBiz 只返回 { id, fileId, bizId, bizType }，
   * 没有文件名和大小；名字只能从下载响应的 Content-Disposition 里拿，所以这里 name 留空，
   * 由下载/预览时回填。
   */
  async annexes(itemId: string): Promise<Array<{ id: string; fileId: string; name: string; size: number; time: string }>> {
    const data = await this.call<Array<Record<string, unknown>> | null>('GET', `/biz/annex/listByBiz?bizId=${encodeURIComponent(itemId)}&bizType=4`)
    return (data ?? []).map(annex => ({
      id: String(annex.id ?? ''),
      fileId: String(annex.fileId ?? ''),
      name: '',
      size: 0,
      // 星图附件记录自带 updateTime/createTime；用它做「有没有动过」的廉价信号。
      time: String(annex.updateTime ?? annex.createTime ?? ''),
    }))
  }

  /** 下载附件，并把响应头里的文件名/类型带回来（附件列表接口不返回这些）。 */
  async downloadAnnex(fileId: string): Promise<{ bytes: ArrayBuffer; filename: string; mime: string }> {
    if (!this.token) await this.login()
    const res = await fetch(this.url('/file/handle/downloadOneFile'), {
      method: 'POST',
      headers: { Authorization: this.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: fileId }),
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!res.ok) throw new XingtuError(`xingtu/http-${res.status}`, `下载附件返回 HTTP ${res.status}`)
    const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    return {
      bytes: await res.arrayBuffer(),
      filename: filenameFromDisposition(res.headers.get('content-disposition') ?? ''),
      mime: mime === 'application/octet-stream' ? '' : mime,
    }
  }

  async subsequentStatuses(itemId: string): Promise<Array<{ code: string; name: string }>> {
    const data = await this.call<Array<Record<string, unknown>> | null>('GET', `/work/item/listSubsequentProcessStatus?id=${encodeURIComponent(itemId)}`)
    return (data ?? []).map(s => ({ code: String(s.code ?? s.value ?? ''), name: String(s.name ?? s.label ?? s.code ?? '') }))
  }

  async setProcessStatus(itemId: string, processStatus: string): Promise<unknown> {
    return this.call('POST', '/work/item/handleProcessStatus', { id: String(itemId), processStatus })
  }

  /** 设置开始时间。新建事项的 startTime 为空时，直接 progress/complete 会被服务端以 -2 拒绝。 */
  async editStartTime(itemId: string, startTime: string): Promise<unknown> {
    return this.call('POST', '/work/item/editStartTime', { id: String(itemId), startTime })
  }

  /** 设置结束时间。结束类流转前补齐，避免服务端再次拒绝。 */
  async editEndTime(itemId: string, endTime: string): Promise<unknown> {
    return this.call('POST', '/work/item/editEndTime', { id: String(itemId), endTime })
  }

  async setCompleteRate(itemId: string, completeRate: number): Promise<unknown> {
    return this.call('POST', '/work/item/editCompleteRate', { id: String(itemId), completeRate })
  }

  /** editContent 必须同时携带最新 title 与 content。 */
  async editContent(itemId: string, title: string, content: string): Promise<unknown> {
    return this.call('POST', '/work/item/editContent', { id: String(itemId), title, content })
  }

  async hoursByDate(date: string): Promise<Array<Record<string, unknown>>> {
    const data = await this.call<Array<Record<string, unknown>> | null>('GET', `/work/hours/listByUserAndDate?date=${encodeURIComponent(date)}`)
    return data ?? []
  }

  /** addMy 是当日整体覆盖：调用方必须先读取当日全部记录并合并后一次提交。 */
  async reportHours(date: string, items: Array<Record<string, unknown>>): Promise<unknown> {
    return this.call('POST', '/work/hours/addMy', { reportDate: `${date} 00:00:00`, items })
  }

  /**
   * 新建星图事项。接口无 dry-run：调用即真实创建。
   * 实测成功响应 `{ code: "200", data: "<新事项id>" }`，也兼容 data 为对象（含 id）。
   */
  async addItem(payload: Record<string, unknown>): Promise<{ id: string; raw?: Record<string, unknown> }> {
    const data = await this.call<unknown>('POST', '/work/item/add', payload)
    if (typeof data === 'string' && data.trim()) return { id: data.trim() }
    if (typeof data === 'number' && Number.isFinite(data)) return { id: String(data) }
    if (data && typeof data === 'object') {
      const record = data as Record<string, unknown>
      if (typeof record.id === 'string' && record.id) return { id: record.id, raw: record }
      if (typeof record.id === 'number' && Number.isFinite(record.id)) return { id: String(record.id), raw: record }
    }
    throw new XingtuError('xingtu/create-no-id', '星图新建事项响应中没有事项 id，无法确认是否创建成功')
  }
}

export function localDate(date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 星图 editStartTime/editEndTime 使用服务器本地时间格式 `yyyy-MM-dd HH:mm:ss`。 */
export function localDateTime(date = new Date()): string {
  const h = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  const s = String(date.getSeconds()).padStart(2, '0')
  return `${localDate(date)} ${h}:${mi}:${s}`
}
