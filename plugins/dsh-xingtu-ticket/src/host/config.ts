import Schema from '@deepseek-ai/schemastery'

export interface Config {
  dailySyncEnabled: boolean
  dailySyncTime: string
  timeZone: string
  memberCheckEnabled: boolean
  priorityMap: Record<string, string>
  acceptTimeoutMinutes: number
  stallMinutes: number
  timeoutMinutes: number
  detailConcurrency: number
  defaultAgentPreset: string
  requestTimeoutMs: number
  // ==== v3 双轨（新增）====
  /** 自动轨是否开启：false 时所有任务只分诊、不自动派会话（先人工触发）。 */
  autoTrackEnabled: boolean
  /** 同时运行的任务会话上限（并发熔断）。 */
  maxConcurrent: number
  /** 复杂任务 LLM 兜底失败时保守判 COMPLEX_PLAN（恒真更安全，保留开关）。 */
  triageFallbackComplex: boolean
  /** 项目名 -> 场景/工作空间 id 的映射表（「任务归属场景与工作空间映射」配置）。 */
  projectSceneMap: Record<string, string>
  /** 执行子模型 provider（默认 xdpool-gateway-company）。 */
  execProvider: string
  /** 执行子模型 id（默认 deepseek-v4.1-flash）。 */
  execModel: string
  /** 新任务会话的 agentPreset；为空则跟随宿主默认。defaultAgentPreset 仅作为旧版 dispatch 的兜底。 */
  execAgentPreset: string
}

// 必须是 Schemastery Schema；可调参数都放在这里，可在 cordis.patch.yml 中覆盖。
export const Config: Schema<Config> = Schema.object({
  dailySyncEnabled: Schema.boolean().default(true),
  dailySyncTime: Schema.string().pattern(/^\d{2}:\d{2}$/).default('05:00'),
  timeZone: Schema.string().default('Asia/Shanghai'),
  memberCheckEnabled: Schema.boolean().default(true),
  priorityMap: Schema.dict(Schema.string()).default({ 1: 'P0', 2: 'P1', 3: 'P2' }),
  acceptTimeoutMinutes: Schema.number().min(1).default(2),
  stallMinutes: Schema.number().min(1).default(10),
  timeoutMinutes: Schema.number().min(5).default(120),
  detailConcurrency: Schema.number().min(1).max(8).default(4),
  defaultAgentPreset: Schema.string().default(''),
  requestTimeoutMs: Schema.number().min(5000).default(60000),
  autoTrackEnabled: Schema.boolean().default(true),
  maxConcurrent: Schema.number().min(1).max(8).default(3),
  triageFallbackComplex: Schema.boolean().default(true),
  projectSceneMap: Schema.dict(Schema.string()).default({}),
  execProvider: Schema.string().default('xdpool-gateway-company'),
  execModel: Schema.string().default('deepseek-v4.1-flash'),
  execAgentPreset: Schema.string().default(''),
})
