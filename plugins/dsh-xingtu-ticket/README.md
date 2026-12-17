# dsh-xingtu-ticket

把星图 BS DevOps 的事项同步成本地工单中心，并在 DSH 内完成跨工作区派单、执行回执、看门狗与受控回写。

星图同步只读；对星图的写操作（新建事项、答复、状态、完成率、工时）一律先预览再确认，提交后回读校验。
新建事项由插件调用 `/work/item/add` 后立即回读详情、写入本地工单并分诊建任务，不需要再手工调用脚本或二次同步。若在已完工的来源会话内调用创建，插件会把该会话自动绑定到新任务（复用原会话，不重新创建执行会话），来源会话可直接提交结果进入待验收。
对于尚未绑定会话的任务（待放行/排队中/无会话异常等），工单详情除「创建会话/手动派发」外，还提供「绑定现有会话」：粘贴已有会话 ID（`session-…`）即可复用原会话，不新建会话、不发送指令。已绑定会话的任务统一从「切换会话」选择「绑定现有会话」，按安全切换规则先处理旧绑定。
任务清单默认把「后台执行中 / 待执行」排在前面，`complete`、`tested` 等仅等待发起人复核关闭的结果终态归入「已出结果 · 待复核关闭」并排在最后；筛选栏新增「负责人」独立筛选（负责人是我 / 负责人非我）。负责人非我的任务不会自动绑定来源会话或自动派发，必须由人工在页面手动发起绑定/派发。

## 组成

| 半 | 位置 | 说明 |
|---|---|---|
| Host | `src/host/` → `dist/index.js` | 工单/派单/回执/看门狗/回写、存储域、工具与 Remote 服务 |
| Client | `src/client/index.js` + `workbench*.{js,css}` + `config-view.js` + `config.css` → `client.js` | 左侧栏入口 + `main`。v4「静默信号台」工作台由 `workbench.js`（React slot 适配）挂载 `workbench-runtime.js`（真实 RPC）；v4「配置中心」由 `config-view.js` + `config.css` 提供五分区真实配置界面。无自建 iframe，字体与样式打入 `client.js` |
| 显示资源 | `locale/*.json`、`icon.svg`、`docs/DETAIL.md` | 插件管理器的标题、描述、图标与详情页 |

Host 侧模块：

| 文件 | 职责 |
|---|---|
| `xingtu.ts` | 星图 HTTP 适配器：登录、项目、事项分页、详情、成员、附件、新建事项、起止时间、状态、完成率、正文、工时；对字符串/数字业务码统一判定，非 200 一律抛错 |
| `store.ts` | `ctx.storageDomain` 域声明（tickets / dispatches / scenes / rules / environments / sync_runs / audit / runtime_settings；域 v3 向后兼容 v1/v2） |
| `service.ts` | 工单事实源：同步、场景解析、派单、回执、验收、看门狗、导出、调度；执行配置校验、本地覆盖层水合、会话级模型固定 |
| `remote.ts` | 页面可调用的 `xingtuTicket/*` Remote 方法（`@Remote`） |
| `tools.ts` | 7 个 Agent 工具 |
| `config.ts` | Schemastery 配置（每日时间、阈值、并发、映射表） |

## 构建与校验

环境里没有独立的 `node`/`pnpm`；用安装包自带的 Electron 运行时（`ELECTRON_RUN_AS_NODE=1`），
本工作区已把该可执行文件导出为 `$BILLION_CONTEXT_NODE`。

```sh
bash scripts/verify.sh
```

它依次执行：Host 构建、Client 打包、语法检查、类型检查、`scripts/check.py` 静态清单检查，以及离线冒烟（包含新增的 `smoke-runtime-config.mjs`）。

单独运行：

| 脚本 | 验证内容 |
|---|---|
| `scripts/build-host.mjs` | 把 `src/index.ts` 编译成 `dist/index.js`（esbuild） |
| `scripts/build-client.mjs` | 把 `src/client/index.js`、v4 `workbench*.js`、`config-view.js`、内嵌字体、工作台与配置中心 CSS（以及附件预览兼容样式）打成浏览器 `client.js` |
| `scripts/smoke.mjs` | 入口导出、Config 默认值、模块可加载 |
| `scripts/smoke-remote.mjs` | Remote 服务以 `xingtuTicket` 命名空间注册为 Cordis service，方法标记齐全 |
| `scripts/smoke-src-signature.mjs` | 每个 Remote 方法的参数名符合 Gateway 的 SRC 契约（单对象 + 可选末尾 `signal`） |
| `scripts/smoke-wiring.mjs` | 按真实 `apply` → `ctx.plugin` 路径装配，断言 `state()` 的 config 存在（防止构造参数丢失） |
| `scripts/smoke-client.mjs` | 用替身模块表执行 `client.js`：工厂注册、两个 slot、递归渲染、`/api` RPC 接线、**wire 形状（无参 `{}` / 其余 `{request}`）**、清理函数 |
| `scripts/smoke-logic.mjs` | 服务约束：本地字段不被覆盖、回执绑定与幂等、待验收不可回退、看门狗阈值、统计口径、凭据隔离、调度幂等、存储域句柄回收 |
| `scripts/smoke-runtime-config.mjs` | **纯内存、不碰真实配置**：运行配置保存/读回/恢复与校验；重开会话读回覆盖层；新任务在首个 prompt 前通过 `agent.model.select` 固定到该会话；并发上限与 preset 即时生效；旧版派发兜底与幂等恢复。可用 `node scripts/smoke-runtime-config.mjs .` 单独运行 |
| `scripts/smoke-dispatch-slots.mjs` | **纯内存、不访问真实宿主**：旧失败派单/旧来源会话绑定会假占并发名额的回归；验证只数未结束插件派单、来源会话不被误判/误归档、释放后的任务可人工重派、容量上限和中断对账。 |

> 构建用 esbuild 而不是 tsdown：DSH 的 `@Remote` 是标准 TC39 方法装饰器，
> esbuild 会编译成运行时初始器；tsdown/rolldown 当前原样透传，产物在 Node 里会直接语法报错。

> **v4 说明**：默认 Inbox 已替换为「静默信号台」三栏工作台；配置页也已重做为同视觉语言的五分区「配置中心」（环境、场景、执行、同步、数据），旧配置渲染器已移除。旧 `scripts/audit-*`、`smoke-client.mjs`、`preview.mjs` 等仍含 v3 DOM 的专项断言，不代表 v4 验收；Host、Remote 与纯逻辑冒烟仍适用。v4 设计、字段/ RPC 契约、配置中心与编译产物验证记录见仓库根 [`DESIGN.md`](../../DESIGN.md) 第 8.5、8.6、10、11 节。
>
> **v1.3 状态语义修正**：`MANUAL_ONLY` 只是不交给 Agent 的轨道，不是流程状态。工作台现将其显示为「人工跟进 · 不派单」，卡片、工单信息与详情统一展示星图真实 `processStatus`：例如 `tested` 显示绿色「通过」，并说明后续由项目负责人收尾、等项目经理完结，不再误标为「仅填工时」。此改动仅涉及客户端展示，未修改 Host、真实星图或本地任务数据；映射、边界与验收见 [`DESIGN.md`](../../DESIGN.md) 第 8.7、12 节。
>
> **v1.4 执行子模型可配置**：配置中心「03 执行子模型」现在可以修改并保存 Provider、执行模型、执行 preset、旧版派发兜底 preset、并发上限与三项看门狗阈值，不再是只读快照。保存写入插件 storage-domain 的 `runtime_settings/execution` 覆盖层，重启后读回，优先于 `cordis.patch.yml` 的启动值；「恢复宿主启动值」只删除该覆盖层，不改写 YAML。新执行会话创建后、首个 prompt 前用会话级 `agent.model.select` 固定到所选路由，不改 DSH 全局默认模型、不切换已在运行的会话；自动派发与分诊兜底仍是只读宿主策略。新增 Remote `saveExecutionConfig(request)` / `resetExecutionConfig()`。合同、信任边界与验收见 [`DESIGN.md`](../../DESIGN.md) 第 8.8、13 节。
>
> **v1.5 工单编号可复制**：工作台任务清单每张卡右上新增独立的复制编号按钮，点击不会改变当前选中的任务；详情顶部将编号升级为带「工单编号」标签的浅松绿信息胶囊，编号文字可点击整段选中，旁边提供带图标与「复制」文字的按钮。成功复制调用系统剪贴板（不可用时回退到临时只读文本框），两处同编号按钮同步显示勾选/「已复制」约 1.8 秒并弹出「已复制工单编号 …」提示；失败只提示原因、不假报成功。该改动仅涉及客户端运行时与样式，不改 Host、RPC、编号值或数据；合同与验收见 [`DESIGN.md`](../../DESIGN.md) 第 8.9、14 节。
>
> **v1.6 同步项目多选**：配置中心「同步与调度 → 手动同步」的项目范围由关键字文本框改为可多选下拉，选项来自新增的只读 Remote `listSyncProjects()`（启用环境的 `adapter.myProjects()`，与同步使用同一参与项目口径；去空白、去重、中文排序，不写业务表）。不勾选任何项目时显示「全部项目 / 默认」，手动同步仍发 `{}` 全量；勾选后发 `{kind:'manual',projectNames:[...]}`。支持连续多选、清空恢复全部、点击外部/失焦/Escape 收起、方向键/Home/End 导航、读取中与失败重试，目录失败时仍可同步全部。「数据重置 → 清空并重新拉取」的范围也复用该选择器，并在确认框列出所选项目；仅清空不使用范围。此选择只存于当前配置页内存，不写宿主配置；新增 RPC，未改变同步匹配与重置逻辑。详见 [`DESIGN.md`](../../DESIGN.md) 第 8.10、15 节。
>
> **v1.7 详情标题字号收敛**：工作台任务详情标题由 `28–34px / 760 / 1.27` 调整为 `clamp(23px, 1.7vw, 27px) / 730 / 1.42`，字距从 -0.032em 收敛到 -0.018em；≤600px 固定 23px、行高 1.45。仅改 `workbench.css` 的详情标题层级，编号胶囊、信息条、执行面板及配置中心不变，无 Host/RPC/数据改动。验收见 [`DESIGN.md`](../../DESIGN.md) 第 8.11、16 节。

## 安装

```sh
dsh plugin --profile desktop add <本插件目录的绝对路径>
```

或在界面的 **Plugins → Add plugin** 选择本地目录；也可以让 Agent 用 `plugin_manager`
的 `install_bundle` 指向插件目录。不要手写 profile 的 `package.json` / `cordis.patch.yml`。

首次安装后到 **Plugins** 确认标题、描述、图标与详情页；到左侧栏点 **星图工单** 打开页面。

## 配置

`cordis.patch.yml` 的插件行可覆盖全部字段：

```yaml
- insert:
    - id: xingtu-ticket
      name: dsh-xingtu-ticket
      config:
        dailySyncEnabled: true
        dailySyncTime: "05:00"
        timeZone: Asia/Shanghai
        stallMinutes: 10
        timeoutMinutes: 120
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `dailySyncEnabled` | `true` | 是否登记每日同步任务 |
| `dailySyncTime` | `05:00` | 每日同步时间（`HH:mm`） |
| `timeZone` | `Asia/Shanghai` | 调度时区 |
| `memberCheckEnabled` | `true` | 是否按工作成员口径收录；接口不可用时降级并标注 |
| `priorityMap` | `{1:P0,2:P1,3:P2}` | 星图优先级 → 本地紧急度（仅首次映射） |
| `acceptTimeoutMinutes` | `2` | 接单超时（分钟）；保存运行时接受 1–1440 的整数 |
| `stallMinutes` | `10` | 心跳停滞阈值（分钟）；保存运行时接受 1–1440 的整数 |
| `timeoutMinutes` | `120` | 总执行超时（分钟）；保存运行时接受 5–10080 的整数 |
| `detailConcurrency` | `4` | 事项详情并发 |
| `execProvider` | `xdpool-gateway-company` | 新执行会话的 Provider；与 `execModel` 同时留空则跟随 DSH 默认路由 |
| `execModel` | `deepseek-v4.1-flash` | 新执行会话的模型，在首个 prompt 前会话级固定；不影响全局默认模型 |
| `execAgentPreset` | `''` | 新任务会话的 preset；空则跟随宿主默认 preset |
| `defaultAgentPreset` | `''` | 旧版派发（场景无 preset）时的兜底 preset |
| `maxConcurrent` | `3` | 并发执行任务上限；保存运行时接受 1–8 的整数 |
| `requestTimeoutMs` | `60000` | 星图单请求超时 |

星图账号密码保存在 `ctx.credentials`，不进入 config、日志、审计或导出。

### 运行配置覆盖层（v1.4）

配置中心 → **执行子模型** 可直接编辑并保存 `execProvider / execModel / execAgentPreset / defaultAgentPreset / maxConcurrent / acceptTimeoutMinutes / stallMinutes / timeoutMinutes`。保存值存于 `xingtu_ticket` 域的 `runtime_settings` 表（键 `execution`），重启后由 `TicketService.ready()` 读回，**优先于上表的宿主启动值**；保存与恢复不改写 `cordis.patch.yml`。页面「恢复宿主启动值」只删除覆盖层并回到启动基线。

- **模型真实生效**：新任务会话及旧版派发先解析实时路由，创建会话后、首个 prompt 前调用该会话的 `agent.model.select({provider,model})`，不会调用修改 DSH 全局默认的 `sessionController.selectModel`；已运行会话不改。显式路由每次派发前会再次校验，宿主目录消失时新会话失败而非静默换模型。
- **并发、preset、阈值**：保存会更新服务 effective config 并在下一次派发/分诊重建 orchestrator；看门狗下一轮读取新阈值。`maxConcurrent` 只统计任务处于执行中轨道且其**当前派单仍未结束的插件派单**；没有会话的排队任务、来源会话绑定（含旧记录缺 `origin` 的显式来源绑定 note）以及已 `failed/cancelled` 的派单都不占名额。主机异常中断标记当前派单失败后，对账会清掉那条仍指向失败派单的残留执行绑定，任务退回「排队中」、本地工单退回「待派单」，保留派单与方案历史只读，不自动新建会话、重试或派发；定时看门狗（每 60 秒）和下次启动也会做同一幂等对账。`autoTrackEnabled` 与 `triageFallbackComplex` 仍是宿主安全策略，界面只读，不随「保存并应用」改变。
- **校验和留痕**：Route 成对；Provider/模型/改动的 preset 须在宿主实时目录中；数值须为范围内整数。非法请求不写入；成功/恢复写审计 `execution.settings.updated / execution.settings.reset`。
- **升级与测试**：域版本 v3 仅新增表并兼容 v1/v2，旧记录不改写。`scripts/smoke-runtime-config.mjs` 使用内存 domain 与假 Agent，不会读写真实配置；本次交付的自动化验收没有向真实存储保存运行配置，桌面需刷新或重开以加载新 Host/Client。

## 与宿主对接的约定（改代码前先看）

### 组件必须用 h() 渲染

插件里的每个函数组件都只能**渲染**，不能直接调用：

```js
// 正确
h(SettingsView, { h, React, state, rpc })
// 错误：会把 SettingsView 的 hooks 塞进父组件，切换视图时 hook 数量变化
SettingsView({ h, React, state, rpc })
```

直接调用会触发 React 的 *Rendered more hooks than during the previous render*，
表现为**整块页面空白**（宿主日志 `slot entry crashed in 'main'`）。
`scripts/audit-controls.mjs` 会静态拦住这种写法，
`scripts/smoke-client.mjs` 会逐个导航视图验证确实渲染了目标组件。


页面与宿主之间有两条硬约定，任何一条破了都会表现为「页面报错 / 所有按钮没反应」：

1. **Remote 注册**：`ctx.plugin(Class, arg)` 只传一个 config 参数。所以 `TicketRemoteService`
   的依赖必须合并成单个对象：`ctx.plugin(TicketRemoteService, { tickets, config })`。
   拆成多个构造参数时，第二个起永远是 `undefined`，`state()` 会在宿主里抛错。
2. **RPC args 形状**：Gateway 按「具名参数」校验。本插件每个方法最多一个业务参数 `request`，
   因此客户端必须发 `{args:{request:{...}}}`；零业务参数的方法（`state`/`listDispatches`/`exportJson`）
   发 `{args:{}}`。平铺字段会被判 `unexpected "xxx"` 而整体失败。
   `scripts/smoke-src-signature.mjs` 会交叉核对客户端 `NO_ARG_METHODS` 与真实方法签名。

另外：**跳转执行会话要用 `uiWorkspace.openSession(sessionId)`**，不要用 `#/session/...`；
宿主没有这条 hash 路由，点了不会有任何反应。

## 使用要点

1. **设置 → 星图连接**：填写地址、账号、密码，用「测试连接」只做登录与只读项目查询。
2. **立即同步**：按“负责人 / 测试负责人 / 工作成员”三项口径收录；本地紧急度首次映射后不再被同步覆盖。
   同步时若发现本地同步工单已不在星图可见事项列表、或已不在负责人/测试负责人/工作成员范围内，会移除本地工单及关联任务/方案/派单并留审计（`ticket.removed`）；`source=manual` 的手动拉取工单不自动清理。
   **单工单刷新**：详情「刷新本工单」只调用 `refreshTicket({ ticketId })`，只读取这一条的星图事项详情、本工单成员与附件；不调用整项目 `sync`，不列项目、不拉取或改写同项目其他工单。标题/正文、类型、优先级、严重性、流程/关闭状态、完成率、负责人/测试负责人及姓名、创建人、起止时间、项目/模块/版本、成员名单与附件都按远端回包更新；本地紧急度、场景、草稿、执行状态和任务绑定保留。接口未返回的可选字段不会覆盖本地已知值，版本比较使用归一后的完整远端字段。页面的「立即同步」仍可按项目范围整批同步。
3. **场景**：未分配场景的工单可以查看和编辑，但派单会被拒绝并提示先配置场景。
4. **派单**：创建独立执行会话并投递任务；返回「已接受」只表示进入会话收件箱，不代表执行成功。
5. **回执**：执行会话调用 `xingtu_ticket_report`；`final` 后进入「待验收」，此后再来的回执只按幂等忽略，不会把状态退回去。
6. **验收**：验收通过只完成本地工单；星图收尾（答复/状态/完成率/工时）是独立操作。

### 纠正派错单工作空间

场景目录配置有误时，旧会话不会自动跟随场景修正，因此工作台的运行中/待批/待验收/异常任务详情提供「纠正派单」。该流程是显式的人工确认操作：

1. 读取当前派单证据并让你确认修正后的场景/工作空间（不猜一个目录）；
2. 用 `SessionController.cancel` 取消旧轮次，再调用 `WorkspaceRegistry.archiveSession(sessionId, { stopActivity: true })` 停止旧会话的轮次、子代理、任务与计划并归档它；宿主的会话文件保留作历史，不是物理删除；
3. 将旧派单标为 `cancelled`（保存结束时间、原因），保留历史派单与原审计；
4. 本地工单和任务的 `sceneId` 一起修正，清除旧 `sessionId/dispatchId` 指针，旧会话迟到的回执、`submit_task_result`/`submit_modification_plan`/人工审批都会被拒绝；
5. 按修正后的场景重新解析 `workspaceId/cwd`，创建新会话并用新的 `attemptNo` 与唯一 `idempotencyKey` 派发。旧会话和/或旧工作区文件不删；不写星图远端。

同一任务的派发、暂停、纠正串行执行；已有未结束派单时再派会被拒绝，防止叠加会话。纠正或重派的归档/建会话步骤失败时给出明确错误；不能安全停用旧会话时不会先清空指针。工具入口：`xingtu_task_drive(action="correct", taskId, sceneId?, expectedDispatchId?, redispatch?, reason?)`；Remote：`xingtuTicket.correctTaskDispatch`。`redispatch=false` 仅停用旧会话并将任务退回排队。

当前会话已失效时，任务详情另提供仅人工页面可用的「切换会话」。确认框中有两种切换方式：

- **新开一个执行会话**（默认）：保持当前场景与执行轨道不变，为这条任务创建新会话并重新发送该轨道起始指令。
- **绑定现有会话**：读取当前账号可见的会话摘要供选择，也可粘贴完整 `session-…` ID。宿主在改动旧绑定前校验目标必须是存在、可见、未归档的普通会话，未被其他未结束任务/派单占用，也不能是当前已绑定的同一会话。校验通过后停用旧派单，把目标会话作为 `origin=attached` 的新派单直接绑定到当前任务并恢复执行中；**不创建会话、不发送任何指令、不修改目标会话的模型配置、工作目录或历史**。沿用任务轨道；旧方案/审批不继承。目标会话保留它自己的工作目录，新派单记录的场景目录仅作归属留痕。`listTaskSessionCandidates` Remote 只读列出候选项。

两种方式对旧绑定的处理相同：来源会话（`sessionOrigin=attached`）只解除插件绑定，不取消、不归档；插件创建的旧会话则先取消再归档，若明确已不存在则跳过并记录原因，真实归档失败时中止且不改任务绑定。旧派单标记 `cancelled` 只读保留，旧方案/结果仍只读可查。绑定现有会话时若写入未提交的新派单失败，会删除该未提交记录并提示刷新核对。

以上操作复用页面 Remote `xingtuTicket.correctTaskDispatch`，由人工确认框显式发送 `mode:"switch"`、旧派单/旧会话乐观锁；绑定现有会话另传 `targetSessionId`；**不注册为 Agent 工具或技能**。已归档、结果终态（如 `tested` / `complete`）或没有绑定的任务不提供切换入口。新宿主在 `state` 中声明 `capabilities.taskSessionSwitch=true` 与 `capabilities.taskSessionExistingBind=true`，客户端只有看到相应声明才启用对应能力；旧宿主缺少声明时按钮禁用或选项不可用，不会把 `mode:"switch"` / `targetSessionId` 盲发给会忽略它们的旧进程。更新客户端/宿主后需完整重启 DSH 桌面应用才能加载新宿主逻辑。

## 已知限制

- **附件只支持下载**：上报接口结构尚未实证，界面不出现上传按钮。
- **创建星图事项无幂等键**：`xingtu_ticket_publish(action="create-preview")` 只做只读预览，`action="create" + confirm=true` 才真实创建并回读同步本地工单/任务；若远端已创建但本地同步失败，错误会带新事项 id，请勿盲目重试创建。
- **状态流转自动补齐起止时间**：新建事项 `startTime` 为空时星图会以 `code="-2"`「请先设置开始时间」拒绝 progress/complete；预览会把 `editStartTime` / `editEndTime` 作为显式前置步骤列出，执行后回读确认目标状态/完成率，未生效会报错并记 `publish.failed`。
- **星图答复**在没有独立答复接口时，按「最新标题 + 正文」追加答复段，不覆盖旧正文。
- **工时**按当日整体覆盖语义处理：先读当日全部记录，合并后一次提交。
- **看门狗不自动动作**：不自动 kill、不自动重派、不自动关闭星图。
- **授权**：需在执行会话内完成原生授权，插件不代为批准。
- **调度依赖宿主运行**：DSH 未运行时不会执行；重启后只补最近一次错过时点。

## 兼容性

| 插件版本 | dsh 版本 |
|---|---|
| 0.1.x | >=0.2.2-rc.5 <0.3.0 |

## 卸载

```sh
dsh plugin --profile desktop remove dsh-xingtu-ticket
```

卸载不会删除 `~/.dsh/storages/xingtu_ticket.json`；插件在卸载时会关闭自己的存储域句柄，
使重新安装后能再次打开同一份数据。
