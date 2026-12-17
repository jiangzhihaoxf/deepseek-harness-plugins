/**
 * 校验 CSS 里每个 --xt-* 别名都定义在「能看到宿主 token 的元素」上。
 *
 * 宿主把 --dsw-alias-* 定义在 <body>：body{--dsw-alias-bg-base:...}
 * 自定义属性沿 DOM 继承，所以在 :root(=html，body 的祖先) 上引用它们会解析失败，
 * 该属性变成 invalid at computed-value time，所有 var(--xt-*) 一起失效：
 * 背景透明、`border` 简写整条被丢弃 —— 页面看起来「完全没样式」。
 * 这个 bug 不会报错，只会让页面变丑，所以必须靠静态检查兜住。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? '.')
const css = await readFile(path.join(root, 'src/client/styles.css'), 'utf8')

const problems = []

// 1) 去掉注释，避免把说明文字当成规则。
const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')

// 2) 找出所有「选择器 { ... }」块，检查里面定义的自定义属性。
//    声明 --xt-*: var(--dsw-*) 的块不能是 :root / html。
const blockPattern = /([^{}]+)\{([^{}]*)\}/g
for (const match of stripped.matchAll(blockPattern)) {
  const selector = match[1].trim()
  const body = match[2]
  const declaresAlias = /--xt-[a-z0-9-]+\s*:/.test(body)
  if (!declaresAlias) continue

  const referencesHostToken = /--dsw-[a-z0-9-]+/.test(body)
  if (!referencesHostToken) continue

  const isAncestorOfBody = /(^|,)\s*(:root|html)\s*(,|$)/.test(selector)
  if (isAncestorOfBody) {
    problems.push(
      `选择器 "${selector.slice(0, 40)}" 在 <body> 的祖先上引用了宿主 token；`
      + '应改到 .xt-root（或 body）上定义，否则变量会失效导致页面没有样式',
    )
  }
}

// 3) 每个 var(--xt-*) 都必须在某个以 .xt- 开头的选择器里被定义过。
const defined = new Set()
for (const match of stripped.matchAll(/(--xt-[a-z0-9-]+)\s*:/g)) defined.add(match[1])

const used = new Set()
for (const match of stripped.matchAll(/var\(\s*(--xt-[a-z0-9-]+)/g)) used.add(match[1])

const undefinedVars = [...used].filter(name => !defined.has(name))
if (undefinedVars.length) {
  problems.push(`这些 --xt-* 被使用但从未定义：${undefinedVars.join(', ')}`)
}

// 4) 关键属性不能悄悄退化：确认关键规则真的写了颜色/边框。
const requiredRules = [
  ['.xt-root {', 'background'],
  ['.xt-side {', 'border-right'],
  ['.xt-card {', 'background'],
]
for (const [needle, property] of requiredRules) {
  const index = stripped.indexOf(needle)
  if (index === -1) {
    problems.push(`找不到规则 ${needle}`)
    continue
  }
  const block = stripped.slice(index, stripped.indexOf('}', index))
  if (!block.includes(property)) problems.push(`${needle} 缺少 ${property}`)
}

console.log(`css aliases defined: ${defined.size}, referenced: ${used.size}`)

if (problems.length) {
  console.error('\nCSS SCOPE PROBLEMS:')
  for (const item of problems) console.error(' -', item)
  process.exit(1)
}

console.log('CSS TOKEN SCOPE OK')
