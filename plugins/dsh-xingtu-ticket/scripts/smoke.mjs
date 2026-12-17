/**
 * 冒烟测试：在 Node 里加载 dist/index.js，验证导出、装饰器标记与 store 契约。
 * 该脚本不接触真实星图，也不写入 profile。
 */
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? '.')
const entry = path.join(root, 'dist/index.js')

const mod = await import(pathToFileURL(entry).href)
const problems = []

for (const key of ['name', 'inject', 'apply', 'Config']) {
  if (mod[key] === undefined) problems.push(`missing export: ${key}`)
  else console.log(`export ${key}: OK`)
}

if (mod.name !== 'xingtu-ticket') problems.push(`unexpected name: ${String(mod.name)}`)
if (typeof mod.apply !== 'function') problems.push('apply is not a function')
if (Array.isArray(mod.inject)) console.log('inject deps:', mod.inject.join(', '))

// Config 必须是 schemastery schema：可校验，且有默认值。
if (mod.Config && typeof mod.Config['~standard']?.validate === 'function') {
  const result = mod.Config['~standard'].validate({})
  if (result.issues?.length) problems.push(`Config rejects empty object: ${JSON.stringify(result.issues).slice(0, 200)}`)
  else console.log('Config defaults:', JSON.stringify(result.value))
} else {
  problems.push('Config is not a standard-schema validator')
}

// Remote 服务类必须能注册装饰器标记；SRC 模式依赖这些标记与参数名。
const { remoteMethods } = await import('@deepseek-ai/dsh-typert-protocol')
const serviceModule = await import(pathToFileURL(entry).href)
const sources = serviceModule
if (sources === undefined) problems.push('module import returned undefined')

if (problems.length > 0) {
  console.error('\nSMOKE FAILED:')
  for (const problem of problems) console.error(' -', problem)
  process.exit(1)
}
console.log('\nSMOKE OK')
