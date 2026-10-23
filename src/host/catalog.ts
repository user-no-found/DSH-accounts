/** Validate and paginate the official catalog without substituting a model list. */
import type { CodexModel } from '../shared/contracts.js'
import type { Rpc } from './rpc.js'
export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('官方 Codex 返回数据格式无效')
  return value as Record<string, unknown>
}
export function parseModels(value: unknown): { models: CodexModel[]; cursor: string | null } {
  const page = object(value)
  if (!Array.isArray(page.data) || !(page.nextCursor === null || page.nextCursor === undefined || typeof page.nextCursor === 'string')) throw new Error('Codex 模型目录格式无效')
  const models: CodexModel[] = page.data.map(raw => {
    const entry = object(raw)
    if (typeof entry.model !== 'string' || !entry.model || typeof entry.displayName !== 'string' || !Array.isArray(entry.supportedReasoningEfforts)) throw new Error('Codex 模型条目格式无效')
    const efforts = entry.supportedReasoningEfforts.map(raw => {
      const effort = object(raw).reasoningEffort
      if (typeof effort !== 'string') throw new Error('Codex 思考强度格式无效')
      return effort
    })
    const input = entry.inputModalities ?? ['text', 'image']
    if (!Array.isArray(input) || !input.includes('text') || input.some(value => value !== 'text' && value !== 'image')) throw new Error('Codex 输入类型尚不受支持')
    const tiers = entry.serviceTiers ?? []
    if (!Array.isArray(tiers)) throw new Error('Codex 速度档位格式无效')
    const serviceTiers = tiers.map(raw => {
      const tier = object(raw)
      if (typeof tier.id !== 'string' || !tier.id || typeof tier.name !== 'string') throw new Error('Codex 速度档位无效')
      return { id: tier.id, name: tier.name, description: typeof tier.description === 'string' ? tier.description : '' }
    })
    return { id: entry.model, name: entry.displayName, description: typeof entry.description === 'string' ? entry.description : '',
      input, efforts, defaultEffort: typeof entry.defaultReasoningEffort === 'string' ? entry.defaultReasoningEffort : null,
      isDefault: entry.isDefault === true, serviceTiers, defaultServiceTier: typeof entry.defaultServiceTier === 'string' ? entry.defaultServiceTier : null }
  })
  return { models, cursor: typeof page.nextCursor === 'string' ? page.nextCursor : null }
}
export async function fetchModels(rpc: Rpc, signal?: AbortSignal): Promise<CodexModel[]> {
  const models = new Map<string, CodexModel>(), seen = new Set<string>()
  let cursor: string | null = null
  do {
    const page = parseModels(await rpc.request('model/list', { limit: 100, includeHidden: false, cursor }, signal))
    for (const model of page.models) models.set(model.id, model)
    cursor = page.cursor
    if (cursor !== null) {
      if (seen.has(cursor) || seen.size > 99) throw new Error('Codex 模型目录分页无效')
      seen.add(cursor)
    }
  } while (cursor !== null)
  return [...models.values()]
}
