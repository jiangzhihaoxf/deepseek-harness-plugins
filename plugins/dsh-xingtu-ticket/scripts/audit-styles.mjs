/**
 * 核对页面里用到的每个类名，在 styles.css 里是否真的有样式规则。
 *
 * 为什么需要这个：布局类名写对了但外观类名漏写时，CSS 仍然「加载成功」，
 * 页面却只显示默认浏览器样式——看起来就是「没有样式、很丑」，而且很难靠肉眼定位到底是哪个类漏了。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? '.')
const source = await readFile(path.join(root, 'src/client/index.js'), 'utf8')
const css = await readFile(path.join(root, 'src/client/styles.css'), 'utf8')

// 1) 收集源码里出现的所有 xt-* 类名（含模板串里的动态拼接前缀）。
const used = new Map()
const patterns = [
  /className:\s*'([^']*)'/g,
  /className:\s*"([^"]*)"/g,
  /className:\s*`([^`]*)`/g,
]
for (const pattern of patterns) {
  for (const match of source.matchAll(pattern)) {
    const raw = match[1]
    // 模板串里的 ${...} 会拼出多个类名，拆掉插值后按空格取静态部分。
    const cleaned = raw.replace(/\$\{[^}]*\}/g, ' ').replace(/\s+/g, ' ')
    for (const token of cleaned.split(' ')) {
      const name = token.trim()
      if (!name || name.startsWith('xt-') === false) continue
      const line = source.slice(0, match.index).split('\n').length
      if (!used.has(name)) used.set(name, line)
    }
  }
}
// 2) 收集 CSS 里定义过的选择器。
const defined = new Set()
for (const match of css.matchAll(/\.(xt-[A-Za-z0-9_-]+)/g)) defined.add(match[1])

const missing = []
for (const [name, line] of used) {
  if (!defined.has(name)) missing.push(`${name}（首次出现 index.js:${line}）`)
}

// 3) 反向：CSS 里定义了但源码里没用到的（多半是改名后的残留，也值得清理）。
const unusedInSource = [...defined].filter(name => !used.has(name))

console.log(`classNames used: ${used.size}, defined in CSS: ${defined.size}`)

if (missing.length) {
  console.error(`\nUNSTYLED CLASSES (${missing.length}) — 这些元素只会有浏览器默认样式：`)
  for (const item of missing.sort()) console.error(' -', item)
  process.exit(1)
}

if (unusedInSource.length) {
  console.log(`\nnote: CSS 里有 ${unusedInSource.length} 个类没被用到：${unusedInSource.sort().join(', ')}`)
}

console.log('ALL RENDERED CLASSES STYLED')
