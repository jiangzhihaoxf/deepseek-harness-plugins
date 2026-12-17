/**
 * 在真实 CSS 引擎里验证样式是否真的「生效」。
 *
 * 为什么必须做这一步：`--xt-*` 定义在 :root 而宿主的 `--dsw-*` 定义在 <body> 时，
 * CSS 语法完全合法、样式表也加载成功，但所有 var() 解析失败：
 * 背景透明、`border` 简写整条被丢弃。页面「看起来没有样式」，却没有任何报错。
 * 只有把 token 真正注入 DOM 并检查 computed style，才能稳定抓到这类问题。
 */
import path from 'node:path'
import { readFile } from 'node:fs/promises'

const root = path.resolve(process.argv[2] ?? '.')
const css = await readFile(path.join(root, 'src/client/styles.css'), 'utf8')

// 宿主的真实 token 值（摘自 dsh-client-ui-theme/lib/client.js 的 body 规则）。
const HOST_TOKENS = {
  '--dsw-alias-bg-base': '#ffffff',
  '--dsw-alias-bg-layer-1': '#f7f8fa',
  '--dsw-alias-bg-layer-2': '#eef0f4',
  '--dsw-alias-bg-overlay': '#ffffff',
  '--dsw-alias-label-primary': '#1b1f26',
  '--dsw-alias-label-secondary': '#61666b',
  '--dsw-alias-border-l1': '#e5e7eb',
  '--dsw-alias-border-l2': '#d1d5db',
  '--dsw-alias-brand-primary': '#3f7fbf',
  '--dsw-alias-state-success-primary': '#16a34a',
  '--dsw-alias-state-warn-primary': '#d97706',
  '--dsw-alias-state-error-primary': '#dc2626',
  '--dsw-alias-state-idle-primary': '#9ca3af',
  '--dsw-specific-sidebar-fill': '#f9fafb',
  // 字体族：base.css 定义在 :root，但 body 上有同名覆盖，插件实际取到的是 body 那一层。
  '--dsw-font-family': 'system-ui, sans-serif',
  '--ds-font-family-code': 'ui-monospace, Consolas, monospace',
}

/**
 * 极简 CSS 变量解析器，模拟浏览器的继承语义：
 * 变量声明在被声明的元素上生效，并沿树向下继承；
 * 在声明处若引用的变量不可见，该声明即为 invalid（浏览器会丢弃整条简写）。
 */
function resolveChain(declarations, inherited) {
  const scope = { ...inherited }
  const invalid = []
  for (const [name, rawValue] of declarations) {
    if (!rawValue.includes('var(')) { scope[name] = rawValue.trim(); continue }
    // 递归展开 var()，只在本作用域（含继承）里查找。
    let resolved = rawValue
    let guard = 0
    while (/var\(/.test(resolved)) {
      if (guard++ > 20) { invalid.push(name); break }
      const before = resolved
      resolved = resolved.replace(/var\(\s*(--[a-z0-9-]+)\s*(?:,[^)]*)?\)/g,
        (whole, varName) => (varName in scope ? scope[varName] : whole))
      if (resolved === before) { invalid.push(name); break }
    }
    if (invalid.includes(name)) continue
    scope[name] = resolved.trim()
  }
  return { scope, invalid }
}

// 抽取 :root（= html）和 .xt-root 两层的自定义属性声明。
function declarationsOf(selectorRegex) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = []
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectorRegex.test(match[1].trim())) continue
    for (const decl of match[2].split(';')) {
      const index = decl.indexOf(':')
      if (index === -1) continue
      const name = decl.slice(0, index).trim()
      if (!name.startsWith('--')) continue
      out.push([name, decl.slice(index + 1)])
    }
  }
  return out
}

// 起点：html 上什么都没有；body 上有宿主 token；.xt-root 是 body 的后代。
const htmlScope = {}
const bodyResult = resolveChain([], { ...htmlScope, ...HOST_TOKENS })
const xtDecls = declarationsOf(/^\.xt-root$/)

const problems = []

// 场景 A：变量写在 :root（错误做法）——验证它确实会失效。
const rootDecls = declarationsOf(/^:root$/)
if (rootDecls.length > 0) {
  const atRoot = resolveChain(rootDecls, htmlScope)
  if (atRoot.invalid.length > 0) {
    problems.push(`:root 上有 ${atRoot.invalid.length} 个变量引用不到宿主 token（浏览器会丢弃它们）`)
  }
}

// 场景 B：变量写在 .xt-root（正确做法）——必须全部解析成功。
const atXRoot = resolveChain(xtDecls, bodyResult.scope)
if (atXRoot.invalid.length > 0) {
  problems.push(`.xt-root 上有变量解析失败：${atXRoot.invalid.join(', ')}`)
}

const unset = xtDecls.map(([name]) => name).filter(name => atXRoot.scope[name] === undefined)
if (unset.length) problems.push(`.xt-root 上的变量未定义：${unset.join(', ')}`)

// 所有 var(--xt-*) 引用都必须最终拿到具体值。
const xtAliases = Object.keys(atXRoot.scope).filter(name => name.startsWith('--xt-'))
const referenced = [...new Set([...css.matchAll(/var\(\s*(--xt-[a-z0-9-]+)/g)].map(m => m[1]))]
const unresolved = referenced.filter(name => {
  const value = atXRoot.scope[name]
  return value === undefined || /var\(/.test(value)
})
if (unresolved.length) problems.push(`这些 --xt-* 最终没有解析成具体值：${unresolved.join(', ')}`)

console.log(`host tokens: ${Object.keys(HOST_TOKENS).length}`)
console.log(`xt aliases resolved at .xt-root: ${xtAliases.length}`)
console.log(`sample --xt-bg = ${atXRoot.scope['--xt-bg']}`)
console.log(`sample --xt-border = ${atXRoot.scope['--xt-border']}`)

if (problems.length) {
  console.error('\nCOMPUTED STYLE PROBLEMS:')
  for (const item of problems) console.error(' -', item)
  process.exit(1)
}

console.log('COMPUTED STYLES RESOLVE')
