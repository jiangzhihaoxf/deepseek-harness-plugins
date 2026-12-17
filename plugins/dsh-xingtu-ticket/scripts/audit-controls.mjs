/**
 * 静态审计页面里的可交互元素：每个 button/input/select/textarea 必须有绑定，
 * 不允许出现「看着能点、其实没反应」的控件。
 */
import { readFile } from 'node:fs/promises'

const source = await readFile('src/client/index.js', 'utf8')
const problems = []
const problems2 = []

// 抓每一次 h('tag', props... 的调用，检查交互标签是否带处理器。
const pattern = /h\('(button|input|select|textarea|a)',\s*\{/g
let match
let count = 0
const offenders = []

while ((match = pattern.exec(source)) !== null) {
  const tag = match[1]
  const start = match.index
  // 从 { 开始做括号配平，取出 props 对象源码
  let i = source.indexOf('{', start + match[0].length - 1)
  let depth = 0
  let end = i
  for (; end < source.length; end++) {
    if (source[end] === '{') depth++
    else if (source[end] === '}') {
      depth--
      if (depth === 0) { end++; break }
    }
  }
  const props = source.slice(i, end)
  count++

  const hasHandler =
    /onClick\s*:/.test(props) || /onChange\s*:/.test(props) || /onKeyDown\s*:/.test(props)
  if (!hasHandler) {
    const line = source.slice(0, start).split('\n').length
    offenders.push(`${line}: <${tag}> 没有 onClick/onChange/onKeyDown`)
  }
  if (tag === 'a') {
    offenders.push(`${source.slice(0, start).split('\n').length}: 使用了 <a> 标签（插件里应改用 button，避免死链）`)
  }
}

console.log(`interactive elements scanned: ${count}`)

// 组件必须用 h(Component, props) 渲染，不能直接 Component(props) 调用：
// 直接调用会把子组件的 hooks 塞进父组件的 hook 序列，
// 视图切换时父组件 hook 数量变化 -> React 报
// "Rendered more hooks than during the previous render" -> 整个 slot 白屏。
{
  const declared = [...source.matchAll(/function\s+([A-Z][A-Za-z0-9_]*)\s*\(/g)].map(m => m[1])
  const componentNames = [...new Set(declared)]
  for (const name of componentNames) {
    // 排除声明本身与 h(Name, ...) 的合法用法
    const direct = new RegExp(`(?<!function\\s)(?<!h\\()\\b${name}\\(\\{`, 'g')
    const withoutH = source.replace(new RegExp(`h\\(${name}\\b`, 'g'), '__H__')
    const matches = [...withoutH.matchAll(new RegExp(`\\b${name}\\(\\s*\\{`, 'g'))]
    const offender = matches.find(m => {
      const before = withoutH.slice(Math.max(0, m.index - 20), m.index)
      return !/function\s*$/.test(before) && !/__H__/.test(before)
    })
    if (offender) {
      const line = withoutH.slice(0, offender.index).split('\n').length
      problems2.push(`${line}: ${name} 被当作普通函数直接调用（应改写成 h(${name}, props)）`)
    }
  }
}

if (problems2.length) {
  console.error('\nCOMPONENT INVOCATION PROBLEMS:')
  for (const item of problems2) console.error(' -', item)
  process.exit(1)
}
console.log('NO DIRECT COMPONENT CALLS')
if (offenders.length) {
  console.error('\nDEAD CONTROLS:')
  for (const item of offenders) console.error(' -', item)
  process.exit(1)
}
console.log('NO DEAD CONTROLS')
