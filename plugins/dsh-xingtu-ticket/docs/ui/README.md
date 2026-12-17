# 决策台界面：视觉约定与已知坑

三栏结构固定不变：**左「工作空间」／中「任务清单」／右「详情 + 会话」**。
这里记录的是「样式为什么这样写」，改动前先读一遍，可以少踩几个不会报错、只会变丑的坑。

## 一、宿主 token 的四个事实（决定样式能否生效）

这些是读 `dsh-client-ui-theme` 的 `base.css` / `design-platform.css` 后核实的，不是猜的：

| 事实 | 后果 | 本插件的做法 |
|---|---|---|
| `--dsw-*` 定义在 **`<body>`**，不是 `:root` | 在 `:root` 上引用会 invalid at computed-value time，整条 `var()` 失效（背景透明、`border` 简写被丢弃） | 所有 `--xt-*` 只挂在 `.xt-root` 上 |
| `--font-sans` / `--font-mono` **宿主从未定义** | `var(--font-mono, monospace)` 永远走兜底，插件字体和旁边宿主页面不是一套 | 改用 `--dsw-font-family` / `--ds-font-family-code` |
| 浅色主题 `bg-base` = `bg-layer-1` = `bg-layer-2` **都是纯白** | 「灰底白卡」的层次在真机上完全消失，看起来白花花一片 | 层次从文字色推导：`color-mix(in srgb, var(--xt-text) 2.5%, var(--xt-bg))` |
| `ease-out-quart` **不是合法 CSS 时间函数** | `transition` / `animation` 整条声明无效，过渡与脉冲全都不生效 | 用等价贝塞尔 `--xt-ease: cubic-bezier(.25, 1, .5, 1)` |

另外两个可继承的事实：`--dsh-content-font-size`（正文字号设置）和 `--dsh-hairline-width`（DPR 发丝线）都在 `body` / `:root` 上，可以在 `.xt-root` 里直接读。

## 二、三栏比例

```css
grid-template-columns:
  clamp(212px, 16.5%, 248px)   /* 左：工作空间 */
  clamp(360px, 30%,   520px)   /* 中：任务清单，吃掉宽屏余量 */
  minmax(0, 1fr);              /* 右：详情 + 会话 */
```

中栏用 `clamp` 而不是写死 px：1600px 宽下能拿到 ~480px，卡片标题基本一行放完；窄屏自动收到 360px，右侧详情不会被挤成一条缝。

## 三、视觉层级（改样式时保持这三条）

1. **卡片三行各有固定角色**：编号行 10.5px 等宽、只做识别；标题 13px / 600，是唯一需要「读」的东西；元信息 10.5px，最弱。
2. **左侧 2px 状态色条**由 `.xt-inbox-card.tone-{plan|review|run|idle}` 决定。它只是视觉，不参与数据或交互。
3. **完成率是卡片底边的一条进度线**，不是分隔线。轨道透明、只留填充，宽度即进度。

## 四、右栏「手动处理」

这是整张详情卡里唯一会写星图的地方，所以压在卡片底部并给了一条顶部分隔 + 浅底，读作「操作区」而不是「还没填完的表单」。

两个必须一起满足的约束：

- `.xt-ticket` 上有 `overflow: hidden`，**不能用 `position: sticky`** —— 它会变成最近的滚动容器，sticky 静默失效。
- 操作行里的标签 / 单位 / 按钮必须显式 `white-space: nowrap`。`.xt-ticket-oplabel` 改成 `width: auto` 之后，flex 收缩会让「完成率」竖着断成两行。

## 五、高度链：左栏配置入口消失的根因

`.xt-inbox-root` 是 grid，但只声明了列、没有声明行。**行是隐式的 `auto`**，高度由内容决定：
工作空间一多，网格行就长得比容器高，`.xt-root` 的 `overflow: hidden` 把超出的部分裁掉。
表现就是「左栏底部的配置入口、右栏底部的操作条突然不见了」，而且控制台没有任何报错。

修法三层缺一不可：

```css
.xt-inbox-root  { grid-template-rows: minmax(0, 1fr); }  /* 轨道可收缩 */
.xt-inbox-rail,
.xt-inbox-mid,
.xt-inbox-canvas { min-height: 0; }                       /* 子项允许被压 */
.xt-inbox-ws    { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.xt-inbox-foot  { flex: none; }                            /* 底栏不参与收缩 */
```

只加 `overflow-y: auto` 不够——父级的行没被钉住，滚动容器永远拿不到有限高度。
回归验证用 1280×560 的矮窗口截图（`inbox-short-rail.png`），这个尺寸最容易暴露问题。

## 六、视觉系统 v6（借鉴 ajiang.me「Vibe Coding UI」方法论）

参考文章给的是方法，不是模板；这里只借结构、信息密度与字体层级，配色和骨架保持宿主原生。落到代码上是五条硬约束：

### 1. 图标：只有一套线性图标

- 全部图标在 `index.js` 的 `ICONS`（24×24 viewBox 的 path 数组）+ `ico(h, name, size)` 一处定义。
  统一 `fill: none`、`stroke: currentColor`、`stroke-width: 1.7`、`stroke-linecap/linejoin: round`，**不要再用 emoji / 字符（💬 ✅ ⚙ ⟳ ⛁ ▶ ↩）当图标**。
- 加图标只改两处：`ICONS` 加一条 path、调用处 `ico(h, 'name', 13)`。尺寸只用 12 / 13 / 14 三档。
- 非图标的中文符号是文案，不是图标：`①②③④` 序号、`Ctrl/⌘ + Enter`、`→` 在说明句里、`→ 未定义日期` 保持原样。
- **预览坑**：`toHtml` 不会把 React 的驼峰 SVG 属性（`strokeWidth`、`strokeLinecap`…）翻成连字符形式，静态 HTML 里不翻就丢描边。
  新增 SVG 属性时同步补 `scripts/preview.mjs` 的 `SVG_ATTR` 表。

### 2. Token 阶梯：字号 6 档、圆角 5 档、时长 2 档

| 类别 | token | 值 | 用在哪 |
|---|---|---|---|
| 字号 | `--xt-fs-1` … `--xt-fs-6` | 11 / 12 / 13 / 14 / 16 / 20 px | 徽标与元信息 / 次级正文 / 列表正文 / 小节标题 / 卡片标题 / 大标题 |
| 圆角 | `--xt-r-xs` `--xt-r-sm` `--xt-r-md` `--xt-r-lg` `--xt-r-pill` | 4 / 6 / 10 / 12 / 999 px | 徽标 / 小控件 / 卡片与输入 / 大块面的面板 / 胶囊 |
| 时长 | `--xt-dur-fast` `--xt-dur` | .12s / .18s | 统一配 `--xt-ease` 贝塞尔曲线 |
| 焦点 | `--xt-ring` | 主题色双层环 | 所有键盘可达元素共用 |

旧规则里的 `font-size` / `border-radius` 字面量已批量换成上表 token（各 226 处与 75 处）。新写样式时**直接引 token，不要再写 px 字面量**；确实需要新档位，先加到 token 表。

### 3. 按钮与控件：完整状态机，不只写默认态

- 主按钮 `.xt-btn.primary`：hover 用 `color-mix(accent 88%, #000)` 压暗；**通用 hover 规则已加 `:not(.primary):not(.danger-solid)` 排除**，否则会把主按钮盖成浅底白字。
- 次按钮 `.xt-btn`：hover 为 surface-2 + 强边框；`.xt-btn.ghost` 之前代码里用了 8 处却没有 CSS 定义，本版补上（透明底、无边框、hover 才浮出 7% 文字色底），`.ghost.danger` 继承危险色。
- 按下 `:active` 给轻微位移 / 8% 文字色底；禁用 `:disabled` 统一 0.5 透明度、`cursor: not-allowed`。
- 键盘焦点：`btn / input / select / textarea / link / ticket-link / 附件项 / 弹窗关闭 / 手风琴行` 统一 `outline: 2px solid var(--xt-accent)`；输入控件改为边框变色 + 半透明外环（原生 outline 会与内阴影打架）。

### 4. 动效：克制，只挂在「状态或数据变化」上

- 同步中：`button:disabled > .xt-ico` 旋转（表达正在拉取）；
- 执行中：`.xt-run-live` 呼吸点（表达对话仍在跑）；
- 列表卡片进入：`xt-card-in` 淡入 3px 上移，一次性；
- 提示条：`xt-note-in` 从上方 3px 滑入。

除此之外没有常驻装饰动画。`@media (prefers-reduced-motion: reduce)` 把 `.xt-root` 下所有元素的 `animation-duration` / `transition-duration` 压到 .01ms、`iteration-count: 1`，并显式取消卡片入场与同步旋转。

### 5. 细节一致性

- 全局 `::selection` 用主题色 22% 混合；`::placeholder` 用 `--xt-sub` 72%（占位文字不再比正文还抢眼）。
- 长列表滚动条统一 8px 细条、跟随主题（`scrollbar-width: thin` + `::-webkit-scrollbar` 两套都写）。
- 右栏顶部上下文条已显示 `编号 + 标题 + 工作空间 + 切换下拉`；展开后的 `xt-ticket-hero` **不再重复标题与编号**，只留一行徽标（优先级 / 逾期 / 状态）+ 出处（项目 · 类型 · 负责人 · 更新时间）。
- 上下文条里的标题允许换行（`flex: 1` + `text-wrap: balance`），窄屏 1280px 时不会只剩一个字孤行；收起态依赖它作为唯一标题，不能删。
- 空态 `.xt-empty p` 改 inline-flex 居中对齐，图标不再错位半行。
- 合法 DOM：`.xt-inbox-sync` 外层由 `span` 改 `div`（`span` 内嵌 `button` 不合法，React 会报 `validateDOMNesting` 警告）。

### 验收方式（不要只看桌面首屏）

- 1600×1000 明/暗两套（`inbox-light.png` / `inbox-dark.png`）；
- 1280×560 矮窗口验证左栏底部配置入口不被裁掉（`inbox-short-rail.png`）；
- 长标题看换行是否均匀（`text-wrap: balance`）；
- 全部 `node scripts/audit-*.mjs` / `check-computed-style.mjs` / `smoke-*.mjs` / `tsc --noEmit` 跑绿后再交。

## 七、改完必须跑的检查

```sh
node scripts/build-client.mjs                    # 重新打包 client.js
node scripts/audit-css-scope.mjs .               # --xt-* 是否都定义在能看到宿主 token 的元素上
node scripts/check-computed-style.mjs .          # var() 链是否真的解析成具体值
node scripts/audit-styles.mjs .                  # 源码用到的类名是否都有样式
node scripts/preview.mjs . .preview-out          # 生成静态预览，截图核对明暗两套
node scripts/preview.mjs . .preview-dark         # （配合 PREVIEW_DARK=1）
```

`check-computed-style.mjs` 是唯一能在「没有报错但页面很丑」时救场的检查：它按浏览器的继承语义重放 `var()` 链，能抓到 `:root` 放错位置、token 名写错这类静默失效。

## 八、配置台的结构与扩展方式

配置台是「左分区导航 + 右分区内容」，由两张登记表驱动，**加功能不用改渲染代码**：

- `CONFIG_SECTIONS`：分区列表（`key` / `title` / `hint` / `icon` / `desc`）。
  在 `index.js` 里加一行，左栏导航、页眉标题、说明、面包屑会自动跟上。
- `CONFIG_FIELDS`：只读运行参数（来自 `cordis.patch.yml` 的插件 config）。
  加一个阈值只需加一行 `{ section, label, key, unit?, kind?, mono?, fallback? }`，
  `readOnlyTiles(['a','b'])` 就会按同一套格式渲染成格子。

新增一个分区的最小步骤：

1. `CONFIG_SECTIONS` 加一项；
2. 写一个 `xxxSection()` 返回 `card(...)` 列表；
3. 在 `main` 的分区三元里加一跳。

所有卡片统一用 `card(key, title, hint, extra, body)`，抬头会自动带「说明 + 右侧计数/操作」。

## 九、预览脚本的两个坑

`scripts/preview.mjs` 是静态预览，不是浏览器，所以：

- **`<select>` 不认 `value`**：浏览器只看 `<option selected>`。`toHtml` 里已专门把选中项标出来，
  否则规则编辑器会永远显示第一个选项（「按项目」显示成「按编号」），核对时会被误导。
- **假数据必须与宿主同构**：`state` 的结构要和 `remote.ts` 的 `state()` 一致。
  假数据少字段时页面会出现 `undefined`，看起来像页面 bug，实际是预览数据缺项。

## 十、参考截图

| 文件 | 内容 |
|---|---|
| `inbox-light.png` | 决策台全景（1600×1000，v6 视觉系统） |
| `inbox-dark.png` | 决策台深色主题 |
| `inbox-short-rail.png` | 1280×560 矮窗口：验证左栏配置入口不被裁掉、长标题折行 |
| `config-env-light.png` | 配置台 · 星图对接 |
| `config-scene-light.png` / `config-scene-dark.png` | 配置台 · 场景与工作空间（明/暗） |
| `config-exec-light.png` | 配置台 · 执行子模型 |
| `config-sync-light.png` | 配置台 · 同步与调度 |
| `config-data-light.png` | 配置台 · 数据重置 |
| `before-after.png` | 决策台优化前后对比 |

> 这些是用 `scripts/preview.mjs` 生成静态 HTML 后截的图，用来核对视觉与两类主题；
> 真实宿主里的验收仍要在页面上看一遍（预览不会重现宿主的 hover / 焦点 / 缩放行为）。
