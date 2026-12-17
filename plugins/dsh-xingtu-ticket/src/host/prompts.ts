// 职责：A/B 轨两阶段 Prompt 模板纯函数模块。
//
// 设计原则（很重要）：Prompt 只放「工单身份 + 怎么自助读工单 + 产出规范」，
// 不要把工单正文、附件内容、项目记忆、整篇方案塞进来——这些东西 agent 自己调工具就能拿到，
// 塞进 Prompt 只会把上下文撑爆，还容易和真实数据不一致。
//
// 模板使用强校验渲染：任何必填身份字段为空都直接报错，不允许把空标题/空工作区悄悄发给模型。

export interface PromptTicket {
  /** 任务 id，用于工具读写绑定与归档查询。 */
  taskId: string
  /** 星图事项编号，例如 XT-EXAMPLE-ID。 */
  identifier: string
  title: string
  projectName: string
  /** 本地工单 id（含环境前缀），用于查详情/附件。 */
  ticketId: string
  /** 执行会话所在工作区绝对路径。 */
  workspacePath: string
}

type PromptVars = Record<string, string>

function requiredValue(vars: PromptVars, key: string): string {
  const value = String(vars[key] ?? '').trim()
  if (!value) throw new Error(`Prompt 模板字段 ${key} 不能为空，已拒绝生成执行指令`)
  return value
}

/** 强校验占位符渲染：{{name}} 缺失或为空时抛错，不产生半成品 Prompt。 */
export function renderPromptTemplate(template: string, vars: PromptVars): string {
  const rendered = template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, name: string) => requiredValue(vars, name))
  const missing = [...rendered.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g)].map(m => m[1])
  if (missing.length) throw new Error(`Prompt 模板包含无法解析的占位符：${missing.join('、')}`)
  return rendered
}

function ticketVars(ticket: PromptTicket): PromptVars {
  const raw: PromptVars = {
    taskId: ticket.taskId,
    identifier: ticket.identifier,
    ticketId: ticket.ticketId,
    title: ticket.title,
    projectName: ticket.projectName,
    workspacePath: ticket.workspacePath,
  }
  for (const key of Object.keys(raw)) requiredValue(raw, key)
  return raw
}

/** 所有模板的入口都先过这里：空身份/空标题/空工作区直接报错，不生成半成品 Prompt。 */
function checkedTicket(ticket: PromptTicket): PromptTicket {
  ticketVars(ticket)
  return ticket
}

/** 三段式「怎么读工单」说明，三条 Prompt 共用。 */
function readTicketGuide(ticket: PromptTicket): string {
  return `【怎么读工单（自己查，不要等别人喂）】
- 工单详情：xingtu_ticket_query({ scope: "detail", ticketId: "${ticket.ticketId}" })
- 附件清单：xingtu_ticket_attachment({ action: "list", ticketId: "${ticket.ticketId}" })
- 附件本地路径：xingtu_ticket_attachment({ action: "download", ticketId: "${ticket.ticketId}", annexId: <清单里的 id> })
  附件已经缓存到本地，拿到路径直接 read，不要重复下载。`
}

function ticketHeader(ticket: PromptTicket): string {
  return `【工单】
- 任务：${ticket.taskId}
- 编号：${ticket.identifier}
- 标题：${ticket.title}
- 项目：${ticket.projectName}
- 工作区：${ticket.workspacePath}`
}

export function autoTrackPrompt(input: PromptTicket): string {
  const ticket = checkedTicket(input)
  const guide = readTicketGuide(ticket)
  const initial = renderPromptTemplate(`你是星图工单「简单轨」执行代理。本单已由调度器派发，请直接在限定范围内做完并上报结果。

【工单】
- 任务：{{taskId}}
- 编号：{{identifier}}
- 标题：{{title}}
- 项目：{{projectName}}
- 工作区：{{workspacePath}}`, ticketVars(ticket))
  return `${initial}

${guide}

【规范】
1. 只处理本工单相关的工作，不扩展到无关模块、文件和功能；改动都留在上面的工作区内。
2. 涉及数据时只用只读工具；姓名、手机号、密钥、令牌、账户等敏感信息一律脱敏后再写入结果。
3. 动代码前先 read / grep 定位真实位置，改完跑对应的 lint / test 验证，不凭猜测改。
4. 严禁删除、移动文件或目录。

【完成】调用 submit_task_result 上报：传入 taskId（${ticket.taskId}）、xingtuId（${ticket.identifier}）、outcome="COMPLETED"、resultMarkdown（改动清单 + 验证结果）。
一旦判断本单超出简单轨能力（要跨模块重构、要方案设计、要人工决策），停止改动，用 submit_task_result 传 outcome="BLOCKED" 并说明「超纲，转人工」与原因。`
}

export function planningPrompt(input: PromptTicket): string {
  const ticket = checkedTicket(input)
  const header = ticketHeader(ticket)
  const guide = readTicketGuide(ticket)
  return `你是星图工单「复杂轨」方案规划代理。本轮只做调研、产出方案，禁止修改任何文件。

${header}

${guide}

【产出】
调研完成后调用 submit_modification_plan 提交结构化方案（参数以工具 schema 为准）：
- taskId=${ticket.taskId}、xingtuId=${ticket.identifier}
- summary：一句话概述
- evidence：调研证据数组（target 文件/附件、location 类/方法/SQL ID/行号、finding 客观事实）
- affectedFiles：预计修改文件路径
- steps：可执行的分步计划，只写怎么改
- verificationSteps：修改后的编译/检查/测试验证项
- risks：前置只读核对、业务分支与回退策略

提交后立即结束本轮，等待人工审批。

【规范】
1. 只读：不改文件、不装依赖、不执行会写盘的命令。
2. 方案里的文件路径、类名、函数名必须真实存在于工作区，拿不准先读代码确认。
3. 方案要能被直接执行，不要写「视情况而定」这类无法落地的步骤；无法确定的核对项写进 risks。`
}

/** 实施阶段热续接的最小增量指令：不再把整篇方案 Markdown 再次塞进 Prompt。 */
export function implementingPrompt(input: PromptTicket, planInput: { planId: string; version: number; approvalFeedback: string }): string {
  const ticket = checkedTicket(input)
  if (!String(planInput?.planId ?? '').trim() || !Number.isFinite(Number(planInput?.version)) || Number(planInput.version) < 1) {
    throw new Error('实施 Prompt 缺少有效的 planId/version')
  }
  const plan = {
    planId: String(planInput.planId).trim(),
    version: Number(planInput.version),
    approvalFeedback: String(planInput.approvalFeedback ?? '').trim(),
  }
  const header = ticketHeader(ticket)
  return `你是星图工单「复杂轨」实施代理。人工已批准方案，请按批准方案落地。

${header}

【已批准方案】planId=${plan.planId}，version=${plan.version}
先调用 xingtu_task_context 查看批准方案（view="approved_plan"，taskId="${ticket.taskId}"）、调研证据（view="context"）与审批批注（view="decisions"）。

【人工补充要求】
${plan.approvalFeedback.trim() || '（无补充意见，严格按批准方案执行）'}

【规范】
1. 严格按批准方案及补充要求实施，不擅自扩大或缩小范围。
2. 改动只在任务工作区内进行；按方案 affectedFiles 范围修改，不动无关文件，不删除、不移动文件或目录。
3. 每完成一块改动就运行对应的编译 / typecheck / lint / test，失败必须修好再继续。
4. 方案与真实代码或数据冲突、需要人类重新决策时，停止修改并调用 submit_task_result：outcome="BLOCKED" 说明原因与现场，不要擅自改方案。

【完成】调用 submit_task_result：taskId="${ticket.taskId}"、xingtuId="${ticket.identifier}"、outcome="COMPLETED"、changedFiles、verification 与 resultMarkdown（改动清单 + 验证结果）。`
}
