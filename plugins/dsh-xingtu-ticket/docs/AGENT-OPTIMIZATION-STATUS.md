# 星图工单 Agent 优化：本轮实施状态（2026-12-16）

本文件只记录**已落地并可在仓库离线复验**的能力，不替代优化方案正文。真实桌面会话重载、真实星图回写和线上/网关缓存命中率**未验证、未改动**。

## 已落地

- Prompt：强制身份/标题/工作区/planId 非空校验；简单轨、规划、实施模板职责分离；实施阶段只追加方案 ID/版本、审批反馈和最小执行约束，并引导用只读上下文工具按需读取。
- 工具：`submit_modification_plan` 接受结构化证据、验证步骤和风险；`submit_result` 支持 COMPLETED/BLOCKED/FAILED、改动文件、验证和阻塞结果映射；新增只读 `xingtu_task_context`（overview/approved_plan/plan_history/context/decisions/result），结果/方案提交对已归档任务关闭写入，验收后不可重复提交。
- 资产：方案有不可变内容、planId、递增版本、SHA-256 内容指纹、approvalFeedback；人工决定、结果（含 BLOCKED/FAILED）写入独立存储表并记审计；批准/打回只作用于待审批方案，批准向原派单原执行会话热追加增量，不新开会话。
- 兼容迁移：首次打开域时把旧任务投影中的 `planMarkdown`/`resultSummary` 迁移成稳定 legacy 方案（v1/指纹）和 legacy 结果，并标记历史完成任务只读归档；不伪造批准/验收决定；已有结构化记录不改写。存储域版本仍为 v4（原字段可读，新表通过存储域打开创建）。
- 本地验收与归档：验收后本地 DONE 并写 archivedAt/archivedReason/acceptedAt/acceptedBy；不调用星图回写。归档任务禁止再提交方案/结果、审批、打回、验收、重派或纠正；自动同步遇到同工单旧归档不会重复创建任务，人工重做走显式重派/纠正/附件更新路径并只读保留旧资产。`resetData` 只清活跃业务数据，保留归档任务、方案、决定、结果、相关派单与审计；附件更新/同步移除保留旧资产原文并将旧方案按需标 superseded。来源不明的旧 DONE 数据不会被标成“本地已验收”。
- 查询与界面：Remote 新增只读 `getTaskArchive`、`readTaskContext`；关闭面板读取归档资产，按版本展示方案/证据/风险/审批反馈/决定/结果/验证；无结构化数据的旧任务回退展示旧 Markdown 且不伪造决定；归档面板不提供写操作按钮；界面主键改为 taskId，避免同一工单编号的归档任务和后续尝试互相覆盖。

## 验证

`scripts/verify.sh` 本轮运行通过：Host/Client 构建、语法检查、TypeScript（无输出）、静态审计与全部离线冒烟（含新增 `smoke-agent-optimization.mjs`、`smoke-archive-ui.mjs`、修复后的 `smoke-client.mjs`）。`scripts/check.py` 仅剩原有包名非 `@local/` 命名空间的警告。

## 尚未落地 / 需真实验证

- 未在真实桌面/浏览器会话中重载插件并检查实际界面、真实数据保留或旧会话追加；上述均为仓库/内存存储域离线验证。
- 没有真实网关 usage/缓存命中率、长间隔与冷暖恢复的 A/B 数据，不能宣称缓存已命中或成本下降。
- 自动冷恢复（另起恢复 segment / 重开会话）未接入；原会话失效时目前会如实报 session-retired，不静默丢上下文。上下文包构建函数已具备但只用作读取裁剪，不是自动冷重建。
- 宿主级规划阶段只读强制/文件越界检测与自动阻断、显式永久 purge、运行配置漂移阻断（当前只记录快照，未自动冻结模型或阻断漂移）未完整落地。
- 迁移把 legacy 资产写入后，旧投影字段不再实时双向同步；仅用于修复历史读取链，真实 profile 首次打开有写入 legacy 资产和归档标记的迁移副作用，升级前仍建议备份。

## 补充修复（2026-12-16：新建事项流转失败）

- **现象**：会话完成任务后按旧流程调用 `tek xt add` 新建星图事项 `XT-EXAMPLE-ID`，工单插件同步成功；在工单页把状态流转到「完成」时提示成功，但星图仍为 `toBeStart`，本地也仍是「尚未执行」。
- **根因 1（技能创建侧）**：`xt_add.py` 新建事项未写 `startTime`；星图 `handleProcessStatus` 要求先有开始时间，否则 HTTP 200 + `code:"-2"`「请先设置开始时间」。`xt_status.py` 原先也不会补齐起止时间、未检查回执是否成功；`xt_add.py` 还用数字 `200` 比较字符串 `"200"`，会把创建成功误报为失败。已同步修复测试环境技能脚本。
- **根因 2（插件回写侧）**：`XingtuAdapter.request` 只在 `typeof code === 'number'` 时判错，字符串 `"-2"` 被当成成功；`publish` 不校验回读状态就更新本地并记 `publish.submitted`「已回读星图确认」。现已按字符串比较业务码、非 `200` 抛出服务端原文；`publishPreview` 对缺少起止时间的目标状态列出 `editStartTime/editEndTime` 前置步骤，`publish` 执行后回读校验状态/完成率/起止时间，失败记 `publish.failed` 并抛 `ticket/publish-failed`。
- **插件新建事项**：`xingtu_ticket_publish` 新增真实 `create-preview → create(confirm=true)`（Remote 方法 `createItemPreview/createItem`）：调用 `/work/item/add` 后立即回读 `itemDetail`、写入本地工单并自动分诊建任务；类型/项目/时间等前置校验，创建接口无幂等，远端已建但本地同步失败时错误携带新 id 且不自动重试。`xingtu` 技能已改为新建事项优先调用插件，旧脚本仅作回退。
- **离线验证**：新增 `scripts/smoke-xingtu-publish-create.mjs`（65 项断言）并接入 `scripts/verify.sh`，全部通过；真实星图 XT-EXAMPLE-ID 已补齐起止时间并流转 `complete` / 完成率 100%，插件同步后本地工单为「已完成」、任务归档 `DONE`。

## 补充修复（2026-12-16 晚：来源会话自动绑定）

- **场景**：用户在普通会话里先完成任务，再由该会话调用 `xingtu_ticket_publish(action:"create")` 生成星图工单；此前插件建的任务落为 `QUEUED`、无 `sessionId`，页面提示「尚未执行/等待人工放行」，若派发会重复创建会话。
- **修复**：`xingtu_ticket_publish` 的 `create` 把工具执行上下文里的 `exec.agent.id` 作为来源会话传给 `createXingtuItem`；插件建任务后直接 `bindTaskSession`，生成 `origin:"attached"` 的派单记录，任务置为 `IMPLEMENTING`（简单轨 `AUTO_RUNNING`），本地工单进「执行中」，**不调用 `sessionController.create/prompt`、不新建会话**。来源会话可直接 `submit_task_result` 进入待验收，其他会话提交被拒绝。
- **生命周期隔离**：`attached` 派单不参与看门狗停滞/超时判定与 `agent/disposed` 中断标记；任务不计入自动派发并发上限；暂停/纠正只解除绑定，不取消、不归档用户来源会话；客户端展示「来源会话已绑定 / 打开来源会话」，不显示会归档原会话的纠正入口。非会话来源（UI/Remote）创建保持原自动分诊/派发行为。
- **补绑入口**：`xingtu_task_drive(action="bind", taskId, sessionId)` 与 Remote `bindTaskSession` 可把已有任务幂等绑定到来源会话；已绑定到其他会话时拒绝静默改绑。
- **真实数据修复**：工单 `XT-EXAMPLE-ID` 对应任务 `task_229c69b4` 已补绑到 `session-a3cd1ed2-5b6a-4626-927a-c1b010f379d8`（`sessionOrigin:"attached"`、状态 `IMPLEMENTING`），本地工单 `executionStatus=执行中`；新增离线冒烟 `scripts/smoke-session-binding.mjs` 并接入 `verify.sh`，全量通过。

## 补充功能（2026-12-17：页面手动粘贴会话 ID 绑定）

- 工单详情在等待放行、排队中、未绑定会话的运行态/异常态面板新增「绑定现有会话」输入区：支持粘贴 `session-…` 会话 ID 后点击「绑定会话」或按回车，调用既有 Remote `bindTaskSession`；成功后任务进入执行中分组并展示「打开来源会话」，不再新建会话、不向来源会话发送指令。
- 输入做格式校验（必须为完整 `session-…`）与表单错误提示，失败保留输入并展示后端原因；已绑定会话的任务不显示该输入区，保留「打开执行会话/打开来源会话」入口。
- 新增 `scripts/smoke-bind-ui.mjs` 并接入 `scripts/verify.sh`，验证渲染、转义、RPC 接线与绑定入口显隐；全量 `verify.sh` 通过。

## 补充修复（2026-12-17：任务排序与负责人权限）

- **默认排序**：任务清单分组改为「后台执行中 → 待执行 → 待批方案 → 待验收结果 → 执行异常 → 人工跟进 → 已出结果待复核关闭 → 已关闭归档」。星图 `complete`/`tested`/`pass` 等结果终态（只是等待任务发起人复核关闭）统一移入「已出结果 · 待复核关闭」并排在活跃任务最后；已归档任务仍在最后只读组。
- **负责人非我**：默认排序在同状态组内负责人是我的任务优先、负责人非我的任务靠后；新增独立「负责人」筛选（`负责人是我` / `负责人非我` / 全部负责人）。后端 `listTickets` 与 `xingtu_ticket_query` 增加 `ownerScope: 'mine' | 'others' | 'all'`，默认排序同样把结果终态放最后、负责人非我放后。
- **自动绑定权限**：自动建任务时仅 `myRole=head`（负责人是我）的任务才自动进入执行态并自动派发/绑定来源会话；负责人非我的任务只建任务并停在 `QUEUED`，不自动绑定来源会话、不自动派发会话，创建流程写入 `task.session-bind-skipped` 审计并提示人工发起；人工通过页面粘贴会话 ID 或 `bindTaskSession` 仍可绑定执行。
- **离线验证**：扩展 `scripts/smoke-session-binding.mjs`（自动绑定跳过、人工绑定、列表筛选/排序）并新增 `scripts/smoke-task-sorting.mjs`，均接入 `verify.sh`，全量通过。

## 补充修复（2026-12-17：残留失败会话引用导致手动绑定被拒）

- **现象**：工单 `XT-EXAMPLE-ID` 的任务停在 `QUEUED`，但 `task.sessionId` 仍保留已失败派单的旧会话 `session-fcacabae-…`；页面粘贴新会话 ID 时被 `bindTaskSession` 以「任务已绑定会话，不能自动改绑」拒绝。
- **修复**：`bindTaskSessionNow` 先核对当前派单的真实状态。旧派单已 `failed/cancelled` 或缺失时视为失效引用，允许人工直接改绑新会话，生成新的 `attached` 派单并释放任务上的旧 `sessionId`；旧失败派单保留为历史记录。只有旧派单仍在进行中时才拒绝改绑，并提示先暂停或纠正派单。改绑审计记录释放的旧失效会话。
- **真实数据**：已把工单 `XT-EXAMPLE-ID`（任务 `task_bcedf91b`）绑定到 `session-40e03467-d5b5-4566-b023-b1d234db55a8`，任务 `IMPLEMENTING`、`sessionOrigin=attached`、本地工单「执行中」，新派单 `dsp_51d6e05f-6` 状态 `running`；两条旧失败派单保留。
- **离线验证**：`smoke-session-binding.mjs` 新增残留失败引用改绑用例，`verify.sh` 全量通过。
