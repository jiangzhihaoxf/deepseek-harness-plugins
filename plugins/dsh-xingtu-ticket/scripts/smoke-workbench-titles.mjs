/**
 * 决策台标题回归：任务只带 ticketId，标题必须从完整的工单列表里 join 出来。
 *
 * 星图事项一多，宿主 listTickets 默认只回前 50 条；前端若只请求一页，
 * 没命中的任务会拿 projectName 当标题，出现一长列同名项目。
 * 这里直接对 workbench-runtime 的纯函数 + 分页逻辑做离线校验，不碰真实星图。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] ?? '.')
const mod = await import(pathToFileURL(path.join(root, 'src/client/workbench-runtime.js')).href)
const { loadAllTickets, taskTitleOf } = mod

const problems = []
const check = (condition, message) => {
  if (condition) console.log(`  ok: ${message}`)
  else { problems.push(message); console.error(`  FAIL: ${message}`) }
}

// 与宿主 listTickets 同形：不传 limit 默认 50，按 offset 切片，includeClosed 控制关闭项。
const PROJECT = '莆田市惠民宝升级改造项目（二期）'
const allTickets = Array.from({ length: 129 }, (_, i) => ({
  ticketId: `env_1:item_${i}`,
  identifier: `2607${String(i).padStart(4, '0')}`,
  title: `第 ${i + 1} 条事项的真实标题`,
  projectName: PROJECT,
  remoteClosed: i >= 100,
}))
const makeRpc = (options = {}) => {
  const calls = []
  const rpc = async (method, args = {}) => {
    calls.push({ method, args })
    if (method !== 'listTickets') return { ok: true, value: null }
    if (options.failAt !== undefined && calls.length === options.failAt) {
      return { ok: false, error: { code: 'gateway/internal', message: '第 2 页读取失败' } }
    }
    const pool = args.includeClosed ? allTickets : allTickets.filter(t => !t.remoteClosed)
    const start = args.offset ?? 0
    const limit = options.ignoreLimit ? 50 : (args.limit ?? 50)
    return { ok: true, value: { items: pool.slice(start, start + limit), total: pool.length } }
  }
  return { rpc, calls }
}

// 1) 单页 50 条会漏掉一半，真实标题就 join 不到；现在按 total 翻页收齐。
{
  const { rpc, calls } = makeRpc()
  const res = await loadAllTickets(rpc, { includeClosed: true, pageSize: 50 })
  check(res.ok && res.value.items.length === 129, '129 条工单（含已关闭）全部取回')
  check(calls.length === 3, '按 offset 翻页直到 total，不依赖一页返回全部')
  check(calls.every(call => call.method === 'listTickets'), '只读调用 listTickets，不写星图')
  const byId = new Map(res.value.items.map(t => [t.ticketId, t]))
  const taskIds = ['env_1:item_0', 'env_1:item_55', 'env_1:item_128']
  const titles = taskIds.map(ticketId => taskTitleOf({ identifier: 'x', projectName: PROJECT }, byId.get(ticketId)))
  check(titles.every(title => title !== PROJECT && title.includes('真实标题')), '前 50 条之外的事项也拿到真实标题，不回退项目名')
  check(titles[1] === '第 56 条事项的真实标题', '标题按 ticketId join 到对应工单，不串行')
  check(titles[2] === '第 129 条事项的真实标题', '已关闭工单也参与 join（归档任务仍有标题）')
}

// 2) 宿主若不认 offset（重复返回第一页），不能死循环，必须明确报不完整。
{
  let calls = 0
  const rpc = async (_method, args = {}) => {
    calls += 1
    return { ok: true, value: { items: allTickets.slice(0, args.limit ?? 50), total: allTickets.length } }
  }
  const res = await loadAllTickets(rpc, { includeClosed: true, pageSize: 100 })
  check(calls <= 3, '宿主忽略 offset 时不会无限翻页')
  check(!res.ok && /未加载完整/.test(res.error.message), '宿主分页异常时返回「不完整」错误，不再用项目名伪装标题')
}

// 3) 任一页读取失败都不能静默缺标题。
{
  const { rpc } = makeRpc({ failAt: 2 })
  const res = await loadAllTickets(rpc, { includeClosed: true, pageSize: 60 })
  check(!res.ok && res.error.message === '第 2 页读取失败', '翻页中途失败原样返回错误，由页面显示加载失败')
}

// 4) 单页总数恰好命中时不多请求；不传 limit 的宿主也按默认 50 条继续翻。
{
  const { rpc, calls } = makeRpc({ ignoreLimit: true })
  const res = await loadAllTickets(rpc, { includeClosed: true, pageSize: 500 })
  check(res.ok && res.value.items.length === 129 && calls.length === 3, '即使宿主一页只给 50 条也能根据 total 翻完')
}

// 5) 只有真的找不到工单时，才用事项编号兜底；项目名绝不能冒充事项标题。
{
  const task = { identifier: 'XT-EXAMPLE-ID', projectName: PROJECT }
  check(taskTitleOf(task, undefined) === 'XT-EXAMPLE-ID', '缺工单时回退事项编号')
  check(taskTitleOf(task, { title: '   ' }) === 'XT-EXAMPLE-ID', '空标题不用项目名兜底')
  check(taskTitleOf(task, { title: '公交套票H5页面适配挂惠民宝app' }) === '公交套票H5页面适配挂惠民宝app', '有工单标题时优先使用真实标题')
  check(taskTitleOf({ identifier: '', projectName: PROJECT }, { identifier: 'XT-EXAMPLE-ID', title: '' }) === 'XT-EXAMPLE-ID', '任务编号缺失时可用工单编号兜底')
}

if (problems.length) {
  console.error('\nWORKBENCH TITLE REGRESSION FAILED:')
  for (const problem of problems) console.error(' -', problem)
  process.exit(1)
}
console.log('\nWORKBENCH TITLE REGRESSION OK')
