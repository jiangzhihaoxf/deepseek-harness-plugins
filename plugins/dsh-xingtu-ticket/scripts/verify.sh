#!/usr/bin/env bash
# 构建并不碰宿主的全部校验：Host 编译、Client 打包、类型检查、静态检查与三组离线冒烟测试。
# 用法：bash scripts/verify.sh   （在插件目录或任意目录执行均可）
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
plugin="$(dirname "$here")"
NODE="${BILLION_CONTEXT_NODE:-node}"

cd "$plugin"

echo "== 1/6 Host 构建 =="
"$NODE" scripts/build-host.mjs

echo "== 2/6 Client 构建 =="
"$NODE" scripts/build-client.mjs

echo "== 3/6 语法检查 =="
for file in dist/index.js client.js; do
  "$NODE" --check "$file"
  echo "   $file OK"
done

echo "== 4/6 类型检查 =="
NODE_OPTIONS=--max-old-space-size=8192 "$NODE" node_modules/typescript/bin/tsc --noEmit
echo "   tsc OK"

echo "== 5/6 静态清单检查 =="
python "$plugin/../../scripts/check.py" "$plugin"

echo "== 6/6 静态审计 + 离线冒烟 =="
"$NODE" scripts/audit-controls.mjs
"$NODE" scripts/audit-styles.mjs
"$NODE" scripts/audit-css-scope.mjs
"$NODE" scripts/check-computed-style.mjs
"$NODE" scripts/smoke.mjs .
"$NODE" scripts/smoke-remote.mjs .
"$NODE" scripts/smoke-src-signature.mjs .
"$NODE" scripts/smoke-wiring.mjs .
"$NODE" scripts/smoke-client.mjs .
"$NODE" scripts/smoke-status.mjs .
"$NODE" scripts/smoke-logic.mjs .
"$NODE" scripts/smoke-removal.mjs .
"$NODE" scripts/smoke-runtime-config.mjs .
"$NODE" scripts/smoke-correction.mjs .
"$NODE" scripts/smoke-workbench-titles.mjs .
"$NODE" scripts/smoke-agent-optimization.mjs .
"$NODE" scripts/smoke-archive-ui.mjs .
"$NODE" scripts/smoke-xingtu-publish-create.mjs .
"$NODE" scripts/smoke-session-binding.mjs .
"$NODE" scripts/smoke-bind-ui.mjs .
"$NODE" scripts/smoke-task-sorting.mjs .
"$NODE" scripts/smoke-sync-project-status.mjs .
"$NODE" scripts/smoke-switch-session.mjs .

echo
echo "ALL CHECKS PASSED"
