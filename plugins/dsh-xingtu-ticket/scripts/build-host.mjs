/**
 * 把 src/index.ts 及其 host 模块编译成 dist/index.js（ESM）。
 *
 * 用 esbuild 而不是 tsdown：DSH 的 `@Remote` 是标准 TC39 方法装饰器，
 * esbuild 会把它编译成运行时初始器；tsdown/rolldown 当前会原样透传，
 * 生成的代码在 Node 里会直接抛语法错误。
 */
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { build } from 'esbuild'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

await build({
  entryPoints: [path.join(root, 'src/index.ts')],
  outdir: path.join(root, 'dist'),
  entryNames: 'index',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['es2022'],
  sourcemap: false,
  // 宿主提供的服务与库保持外部依赖，避免打进来的第二份实例。
  external: ['@deepseek-ai/*', 'zod', 'node:*'],
  logLevel: 'info',
})

console.log('dist/index.js built')
