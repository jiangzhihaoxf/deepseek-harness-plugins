// 分诊器：规则优先（零成本拦掉大部分）+ LLM 兜底（仅规则返回 null 时调用）。
// 纯函数，不调 LLM、不做 IO；LLM 兜底由编排器注入结果后经 fallbackTriage 收敛。
import type { TaskTrack } from './types.js'

/** 分诊入参的最小契约（取自 Ticket 的可读字段）。 */
export interface TriageInput {
  title: string
  type?: string
  myRole?: 'head' | 'testHead' | 'member' | 'none'
}

/**
 * 确定性规则：能明确判定的直接返回轨道，拿不准返回 null 交给 LLM 兜底。
 * 设计目标：用零成本规则拦掉 ~80% 的明确单据。
 */
export function ruleBasedTriage(input: TriageInput): TaskTrack | null {
  const title = (input.title ?? '').trim()
  const type = (input.type ?? '').trim()

  // 1. 强降噪：非主责（不是负责人/测试负责人）的协作/填工时单不进决策流。
  //    但若标题本身是明确的开发/查询特征，仍按内容判（避免误伤被转派的开发单）。
  const devLike = /(删除.*注释|修改文案|错别字|默认.*文本|调整.*提示语|配置微调|^【数据查询】|^【需求】|接入|支付|代扣|黑名单|重构|接口|适配|新增|多端|小程序|H5|App|免密)/.test(title)
  if (!devLike && input.myRole && input.myRole !== 'head' && input.myRole !== 'testHead') {
    return 'MANUAL_ONLY'
  }

  // 2. 会议/沟通/协调/发版申请 → 纯人工（不进决策流）。
  if (/^【(会议|沟通|协调|发版申请)】/.test(title)) return 'MANUAL_ONLY'

  // 3. 明确简单轨：只读查询、注释/文案/配置微调。
  if (/^【数据查询】/.test(title)) return 'SIMPLE_AUTO'
  if (/(删除.*注释|修改文案|错别字|默认.*文本|调整.*提示语|配置微调)/.test(title)) return 'SIMPLE_AUTO'

  // 4. 明确复杂轨：需求、以及接入/支付/黑名单/重构等高风险关键词。
  if (/^【需求】/.test(title)) return 'COMPLEX_PLAN'
  if (/(接入|支付|代扣|黑名单|重构|接口|适配|新增|多端|小程序|H5|App|免密)/.test(title)) return 'COMPLEX_PLAN'

  // 5. 缺陷类默认走复杂轨（BUG 需先定位再定方案，风险不可低估），除非能明确判简单。
  if (type === 'bug' || type === '缺陷') return 'COMPLEX_PLAN'

  // 6. 无法确定 → 交 LLM 兜底。
  return null
}

/**
 * 收敛分诊结果：规则命中直接采用；规则返回 null 且 LLM 兜底失败时，
 * 按 config.triageFallbackComplex 保守落轨（默认 COMPLEX_PLAN：宁可出方案，不自动改代码）。
 */
export function fallbackTriage(
  track: TaskTrack | null,
  reason: string,
  config: { triageFallbackComplex: boolean },
): { track: TaskTrack; reason: string } {
  if (track) return { track, reason: reason || 'rule' }
  if (config.triageFallbackComplex) {
    return { track: 'COMPLEX_PLAN', reason: `LLM 兜底失败，保守判复杂轨：${reason || '未知原因'}` }
  }
  return { track: 'SIMPLE_AUTO', reason: reason || 'LLM 兜底失败，回退简单轨' }
}
