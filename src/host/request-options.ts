/** Translate account-owned choices through pi-ai's public payload hook. */
import { LlmError, ReasoningEffortId, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { CodexModel, ModelSettings } from '../shared/contracts.js'
import { object } from './protocol-values.js'
import { defaults, validateSettings } from './settings.js'
import type { AccountCapture } from './accounts.js'

export const effortId = (value: string): string => value === 'none' ? 'off' : value
export function modelSettings(capture: AccountCapture, model: CodexModel): ModelSettings {
  const saved = capture.settings?.find(item => item.model === model.id)
  const selected = saved ? { reasoningEffort: saved.reasoningEffort, serviceTier: saved.serviceTier, reasoningSummary: saved.reasoningSummary } : defaults()
  try { return validateSettings(selected, model) }
  catch { throw new LlmError('已保存的 Codex 请求设置不再适用于当前模型，请同步目录并重新保存', 'CODEX_SETTINGS_UNAVAILABLE') }
}
export function defaultEffort(model: CodexModel, settings: ModelSettings): string | undefined {
  const selected = settings.reasoningEffort === 'default' ? model.defaultEffort : settings.reasoningEffort
  return selected && model.efforts.includes(selected) ? selected : undefined
}
export function describeModel(info: LlmResolvedModelInfo, model: CodexModel, settings: ModelSettings): LlmResolvedModelInfo {
  if (!model.efforts.length) return { ...info, reasoning: undefined }
  const selected = defaultEffort(model, settings)
  return { ...info, reasoning: {
    efforts: model.efforts.map(value => ({ id: ReasoningEffortId(effortId(value)), name: value === 'none' ? '关闭思考' : value })),
    ...selected ? { defaultEffort: ReasoningEffortId(effortId(selected)) } : {},
  } }
}
export function requestEffort(model: CodexModel, settings: ModelSettings, requested: string | undefined): string | undefined {
  if (requested === undefined) return defaultEffort(model, settings)
  const wire = model.efforts.find(value => effortId(value) === requested)
  if (!wire) throw new LlmError('当前 Codex 模型不支持所选思考强度', 'UNSUPPORTED_REASONING_EFFORT')
  return wire
}
/** Only documented request controls change; messages/tools/images/auth remain SDK-owned. */
export function requestPayload(payload: unknown, model: CodexModel, settings: ModelSettings, effort?: string): Record<string, unknown> {
  const body = { ...object(payload) }
  const reasoning = body.reasoning ? { ...object(body.reasoning) } : {}
  if (effort !== undefined) reasoning.effort = effort
  else delete reasoning.effort
  if (model.efforts.length && effort !== 'none') {
    if (settings.reasoningSummary === 'none') delete reasoning.summary
    else reasoning.summary = settings.reasoningSummary
  } else delete reasoning.summary
  if (Object.keys(reasoning).length) body.reasoning = reasoning
  else delete body.reasoning
  // Standard is explicit so a cached/catalog Fast default cannot silently increase usage.
  body.service_tier = settings.serviceTier === 'default' ? 'default' : settings.serviceTier === 'fast' ? 'priority' : settings.serviceTier
  return body
}
