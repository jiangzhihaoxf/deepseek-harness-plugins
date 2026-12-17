/**
 * 复刻 Gateway 的 SRC 参数名提取与 descriptor 校验，验证本插件的方法签名
 * 在未生成 strict codec 的情况下也能被 Gateway 接受（否则页面调用会 404/参数错误）。
 * 逻辑来源：dsh-api-gateway/lib/index.js 的 srcDescriptor + methodParameterNames。
 */
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'

const root = path.resolve(process.argv[2] ?? '.')
const { TicketRemoteService } = await import(pathToFileURL(path.join(root, 'dist/index.js')).href)
const { remoteMethods } = await import('@deepseek-ai/dsh-typert-protocol')

const fake = {
  listEnvironments: async () => [], listScenes: async () => [], listRules: async () => [],
  listSyncRuns: async () => [], isSyncing: async () => false, ensureSchedule: async () => ({ scheduleId: '', enabled: false }),
  listTickets: async () => ({ items: [], total: 0 }), listDispatches: async () => [], listAudit: async () => [],
}
const ctx = new Context()
const service = new TicketRemoteService(ctx, { tickets: fake, config: {} })
const original = service

function methodParameterNames(receiver, method) {
  let prototype = Object.getPrototypeOf(receiver)
  let implementation
  while (prototype !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, method)
    if (descriptor !== undefined) {
      if ('value' in descriptor && typeof descriptor.value === 'function') implementation = descriptor.value
      break
    }
    prototype = Object.getPrototypeOf(prototype)
  }
  if (implementation === undefined) return { error: `no prototype method ${method}` }
  const source = Function.prototype.toString.call(implementation)
  const open = source.indexOf('(')
  const close = source.indexOf(')', open + 1)
  if (open < 0 || close < 0) return { error: `${method} has no parameter list` }
  return {
    names: source.slice(open + 1, close).split(',').map(part => part.trim()).filter(Boolean),
  }
}

const problems = []
const seenWires = new Map()
const seenBusinessNames = new Map()

for (const marker of remoteMethods(original)) {
  const method = marker.method
  const exportName = marker.exportName ?? method
  const parsed = methodParameterNames(original, method)
  if (parsed.error) {
    problems.push(`${exportName}: ${parsed.error}`)
    continue
  }
  // Gateway 的 SRC 模式（typert gateway: gateway/signature-invalid）要求参数是
  // 「唯一标识符，不能有解构、默认值或 rest」：`request = {}` 会被直接拒绝。
  // 所以这里保留原始文本，下面的正则校验会把带默认值的写法判为错误。
  const names = parsed.names.map(raw => String(raw).trim())
  const signalIndex = names.indexOf('signal')
  if (signalIndex >= 0 && signalIndex !== names.length - 1) {
    problems.push(`${exportName}: signal 必须是最后一个参数`)
    continue
  }
  const business = signalIndex >= 0 ? names.slice(0, -1) : names
  console.log(`${exportName}(${business.join(', ')})${signalIndex >= 0 ? ' + signal' : ''}`)

  // Gateway 要求 wire 字段唯一；参数名即 wire 名。
  const wires = new Set()
  for (const name of business) {
    if (wires.has(name)) problems.push(`${exportName}: 重复 wire 字段 ${name}`)
    wires.add(name)
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*\??$/.test(name)) {
      const why = name.includes('=')
        ? '带默认值（Gateway 不允许）'
        : name.includes('...')
          ? '使用 rest（Gateway 不允许）'
          : name.startsWith('{') || name.startsWith('[')
            ? '使用解构（Gateway 不允许）'
            : '不是合法标识符'
      problems.push(`${exportName}: 参数 ${name} ${why}`)
    }
  }
  seenWires.set(exportName, [...wires])
  seenBusinessNames.set(exportName, business)

  // 页面按 {request:{...}} 传参的方法，必须真的只声明一个对象参数。
  if (business.length > 1) {
    problems.push(`${exportName}: 页面按单对象传参，但方法声明了 ${business.length} 个业务参数`)
  }
}

// 客户端必须把「零业务参数」的方法发成 {args:{}}，其余发 {args:{request}}。
// 两边一旦不一致，页面会在运行时被判 unexpected/missing 而全部按钮失效。
const clientSrc = await readFile(path.join(root, 'client.js'), 'utf8')
const setMatch = clientSrc.match(/NO_ARG_METHODS\s*=\s*(?:\/\*[^*]*\*\/\s*)?new Set\(\[([^\]]*)\]\)/)
if (!setMatch) {
  problems.push('client.js 里找不到 NO_ARG_METHODS，无法核对无参方法列表')
} else {
  const declared = [...setMatch[1].matchAll(/["']([^"']+)["']/g)].map(m => m[1]).sort()
  const actual = [...seenBusinessNames.entries()].filter(([, names]) => names.length === 0).map(([name]) => name).sort()
  console.log('\nclient NO_ARG_METHODS:', declared.join(', ') || '(none)')
  console.log('actual zero-arg methods:', actual.join(', ') || '(none)')
  for (const name of actual) if (!declared.includes(name)) problems.push(`无参方法 ${name} 不在客户端 NO_ARG_METHODS 里（会被发成 request，导致参数校验失败）`)
  for (const name of declared) if (!actual.includes(name)) problems.push(`NO_ARG_METHODS 含 ${name}，但它其实有参数（页面会漏传 request）`)
}

if (problems.length) {
  console.error('\nSRC SIGNATURE PROBLEMS:')
  for (const problem of problems) console.error(' -', problem)
  process.exit(1)
}
console.log('\nSRC SIGNATURES OK')
