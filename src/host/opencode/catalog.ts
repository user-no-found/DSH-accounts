/** Validate and paginate the official OpenCode Go model catalog. */
import type { OpenCodeApi, OpenCodeCompatibility, OpenCodeCostMultiplier, OpenCodeCostTier,
  OpenCodeInputLimits, OpenCodeModel, OpenCodeModelCost } from '../../shared/opencode.js'
import { object } from '../protocol-values.js'
import { requestJson, type Request } from './http.js'
const API_FAMILIES: Record<string, OpenCodeApi> = {
  'chat-completions': 'openai-completions',
  responses: 'openai-responses',
  messages: 'anthropic-messages',
  'generate-content': 'google-generative-ai',
}
const MAX_MODELS = 200
const MAX_LIMIT = 20_000_000
function positive(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`OpenCode ${field}无效`)
  }
  return value
}
function dollars(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
    throw new Error(`OpenCode ${field}无效`)
  }
  return value
}
function baseUrl(value: unknown, host: string): string {
  const raw = object(value).base_url
  if (typeof raw !== 'string') throw new Error('OpenCode 模型协议地址无效')
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('OpenCode 模型协议地址无效') }
  if (url.protocol !== 'https:' || url.hostname !== host || url.username || url.password || url.search || url.hash) {
    throw new Error('OpenCode 模型协议地址不属于官方网关')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}
const DAYS: Record<string, string> = { mon: '周一', tue: '周二', wed: '周三', thu: '周四', fri: '周五', sat: '周六', sun: '周日' }
/** Render one catalog `when` condition tree as the short text the panel shows beside a price factor. */
export function describeWhen(value: unknown): string {
  const row = object(value)
  const parts: string[] = []
  const days = row.utc_days
  if (typeof days === 'object' && days !== null && !Array.isArray(days)) {
    const list = object(days).in
    if (Array.isArray(list) && list.length && list.every(day => typeof day === 'string')) {
      parts.push(list.map(day => DAYS[day] ?? day).join('、'))
    }
  }
  if (typeof row.utc_hours === 'object' && row.utc_hours !== null && !Array.isArray(row.utc_hours)) {
    const gate = object(row.utc_hours)
    if (typeof gate.gte === 'string' && typeof gate.lt === 'string') parts.push(`UTC ${gate.gte}–${gate.lt}`)
    else if (typeof gate.gte === 'string') parts.push(`UTC ${gate.gte} 起`)
    else if (typeof gate.lt === 'string') parts.push(`UTC ${gate.lt} 前`)
  }
  if (typeof row.date === 'object' && row.date !== null && !Array.isArray(row.date)) {
    const gate = object(row.date)
    if (typeof gate.gte === 'string') parts.push(`${gate.gte} 起`)
    if (typeof gate.lt === 'string') parts.push(`${gate.lt} 前`)
  }
  if (typeof row.context === 'object' && row.context !== null && !Array.isArray(row.context)) {
    const gate = object(row.context), from = gate.gt ?? gate.gte
    if (typeof from === 'number' && Number.isFinite(from)) parts.push(`>${Math.round(from / 1000)}K 上下文`)
  }
  if (Array.isArray(row.any)) {
    const items = row.any.map(describeWhen).filter(Boolean)
    if (items.length) parts.push(items.join(' 或 '))
  }
  if (Array.isArray(row.all)) {
    // The official catalog splits a UTC window into a lower and an upper bound; render it as one range.
    const gates = row.all.map(item => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return null
      const hours = object(item).utc_hours
      return typeof hours === 'object' && hours !== null && !Array.isArray(hours) ? object(hours) : null
    })
    const lower = gates.find(gate => gate !== null && typeof gate.gte === 'string')
    const upper = gates.find(gate => gate !== null && typeof gate.lt === 'string')
    if (gates.length === 2 && gates.every(Boolean) && lower && upper) parts.push(`UTC ${lower.gte}–${upper.lt}`)
    else {
      const items = row.all.map(describeWhen).filter(Boolean)
      if (items.length) parts.push(items.join(' 且 '))
    }
  }
  if (row.not !== undefined) {
    const item = describeWhen(row.not)
    if (item) parts.push(`非 ${item}`)
  }
  return parts.join('；')
}
function cost(value: unknown): OpenCodeModelCost {
  const text = value === undefined ? {} : object(value).text
  if (text === undefined) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const row = object(text)
  const inputPrice = row.input === undefined ? undefined : object(row.input)
  const outputPrice = row.output === undefined ? undefined : object(row.output)
  const cache = inputPrice?.cache === undefined ? undefined : object(inputPrice.cache)
  return {
    input: inputPrice?.price === undefined ? 0 : dollars(inputPrice.price, '模型输入价格'),
    output: outputPrice?.price === undefined ? 0 : dollars(outputPrice.price, '模型输出价格'),
    cacheRead: cache?.read === undefined ? 0 : dollars(cache.read, '模型缓存读取价格'),
    cacheWrite: typeof cache?.write === 'number' ? dollars(cache.write, '模型缓存写入价格') : 0,
  }
}
/** Context-tier overrides, from the v2 `overrides` list or a v1-style `tiers` list. */
function costTiers(value: unknown, base: OpenCodeModelCost): OpenCodeCostTier[] {
  if (value === undefined) return []
  const row = object(value), tiers: OpenCodeCostTier[] = []
  const amount = (candidate: unknown, fallback: number) => typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0 ? candidate : fallback
  if (Array.isArray(row.tiers)) {
    for (const raw of row.tiers) {
      const tier = object(raw)
      tiers.push({ inputTokensAbove: positive(tier.inputTokensAbove, '模型价格分层', MAX_LIMIT),
        input: amount(tier.input, base.input), output: amount(tier.output, base.output),
        cacheRead: amount(tier.cacheRead, base.cacheRead), cacheWrite: amount(tier.cacheWrite, base.cacheWrite) })
    }
  }
  const text = row.text === undefined ? undefined : object(row.text)
  const input = text?.input === undefined ? undefined : object(text.input)
  const output = text?.output === undefined ? undefined : object(text.output)
  const merge = (raw: unknown, kind: 'input' | 'output') => {
    const override = object(raw), when = override.when === undefined ? undefined : object(override.when)
    const gate = when?.context === undefined ? undefined : object(when.context)
    const above = gate?.gt ?? gate?.gte
    if (typeof above !== 'number' || !Number.isSafeInteger(above) || above < 0 || above > MAX_LIMIT) return
    const existing = tiers.find(tier => tier.inputTokensAbove === above)
    if (kind === 'input') {
      const cache = override.cache === undefined ? undefined : object(override.cache)
      const next = { inputTokensAbove: above, input: amount(override.price, base.input), output: base.output,
        cacheRead: amount(cache?.read, base.cacheRead), cacheWrite: amount(cache?.write, base.cacheWrite) }
      if (existing) Object.assign(existing, next)
      else tiers.push(next)
      return
    }
    if (existing) existing.output = amount(override.price, base.output)
    else tiers.push({ inputTokensAbove: above, input: base.input, output: amount(override.price, base.output),
      cacheRead: base.cacheRead, cacheWrite: base.cacheWrite })
  }
  for (const raw of Array.isArray(input?.overrides) ? input.overrides : []) merge(raw, 'input')
  for (const raw of Array.isArray(output?.overrides) ? output.overrides : []) merge(raw, 'output')
  return tiers.sort((left, right) => left.inputTokensAbove - right.inputTokensAbove)
}
/** Peak/off-peak and promotional factors; object factors are kept only when they name a single number. */
function costMultipliers(value: unknown): OpenCodeCostMultiplier[] {
  if (value === undefined) return []
  const row = object(value)
  if (!Array.isArray(row.multipliers)) return []
  return row.multipliers.flatMap(raw => {
    const item = object(raw)
    const factor = typeof item.factor === 'number' && Number.isFinite(item.factor) && item.factor > 0 ? item.factor : null
    const when = item.when === undefined ? '' : describeWhen(item.when)
    return factor !== null && when ? [{ when, factor }] : []
  })
}
function compatibility(value: unknown): OpenCodeCompatibility | null {
  if (value === undefined) return null
  const row = object(value), result: OpenCodeCompatibility = {}
  if (typeof row.reasoning_field === 'string' && row.reasoning_field.length <= 100) result.reasoningField = row.reasoning_field
  if (row.max_tokens_field === 'max_completion_tokens' || row.max_tokens_field === 'max_tokens') result.maxTokensField = row.max_tokens_field
  return Object.keys(result).length ? result : null
}
/** The model's declared input bounds; pi-ai only consumes the image/request-byte half. */
function inputLimits(limit: unknown): { inputLimit: number | null; inputLimits: OpenCodeInputLimits | null } {
  const row = object(limit)
  const inputLimit = row.input === undefined ? null : positive(row.input, '模型输入上限', MAX_LIMIT)
  const limits: OpenCodeInputLimits = {}
  if (row.request_bytes !== undefined) limits.maxRequestBytes = positive(row.request_bytes, '模型请求字节上限', 1024 * 1024 * 1024)
  if (row.image !== undefined) {
    const image = object(row.image), images: NonNullable<OpenCodeInputLimits['images']> = {}
    if (image.max_per_message !== undefined) images.maxPerMessage = positive(image.max_per_message, '单条消息图片上限', 1000)
    if (image.max_per_request !== undefined) images.maxPerRequest = positive(image.max_per_request, '单次请求图片上限', 1000)
    if (Object.keys(images).length) limits.images = images
  }
  return { inputLimit, inputLimits: Object.keys(limits).length ? limits : null }
}
interface ReasoningInfo {
  efforts: string[]
  toggle: boolean
  budget: { min: number | null; max: number | null } | null
  defaultEffort: string | null
  defaultEnabled: boolean | null
}
const noReasoning = (): ReasoningInfo => ({ efforts: [], toggle: false, budget: null, defaultEffort: null, defaultEnabled: null })
/** Read the catalog's reasoning controls (models.dev v2 shape): effort values, toggle, budget and default. */
function reasoning(value: unknown): ReasoningInfo {
  if (value === undefined) return noReasoning()
  const row = object(value)
  if (row.supported === false) return noReasoning()
  if (row.supported !== undefined && typeof row.supported !== 'boolean') throw new Error('OpenCode 模型思考支持标记无效')
  const efforts: string[] = []
  if (row.effort !== undefined) {
    if (!Array.isArray(row.effort)) throw new Error('OpenCode 模型思考档位无效')
    for (const item of row.effort) {
      if (typeof item !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(item)) throw new Error('OpenCode 模型思考档位无效')
      if (item !== 'default' && !efforts.includes(item)) efforts.push(item)
    }
  }
  if (row.toggle !== undefined && typeof row.toggle !== 'boolean') throw new Error('OpenCode 模型思考开关无效')
  let budget: ReasoningInfo['budget'] = null
  if (row.budget !== undefined) {
    const raw = object(row.budget)
    const min = raw.min === undefined ? null : positive(raw.min, '思考预算下限', 4_000_000)
    const max = raw.max === undefined ? null : positive(raw.max, '思考预算上限', 4_000_000)
    if (min !== null && max !== null && min > max) throw new Error('OpenCode 模型思考预算范围无效')
    budget = { min, max }
  }
  const info = { efforts, toggle: row.toggle === true, budget, defaultEffort: null as string | null, defaultEnabled: null as boolean | null }
  if (row.default !== undefined) {
    const value = object(row.default)
    if (value.type === 'effort') {
      if (typeof value.value !== 'string') throw new Error('OpenCode 模型默认思考档位无效')
      // `default` means the provider default, which the request layer already applies.
      if (value.value !== 'default' && !efforts.includes(value.value)) throw new Error('OpenCode 模型默认思考档位无效')
      info.defaultEffort = value.value === 'default' ? null : value.value
    } else if (value.type === 'toggle') {
      if (typeof value.value !== 'boolean') throw new Error('OpenCode 模型默认思考开关无效')
      info.defaultEnabled = value.value
    } else if (value.type === 'budget') {
      // Budget defaults are expressed as the closest pi thinking level; the adapter maps that level to tokens.
      if (typeof value.value !== 'number' || !Number.isFinite(value.value) || value.value < 0) {
        throw new Error('OpenCode 模型默认思考预算无效')
      }
      info.defaultEffort = 'high'
    } else throw new Error('OpenCode 模型默认思考类型无效')
  }
  return info
}
/** Convert the official `/inference/go/v1/models` payload into the public catalog. */
export function parseCatalog(value: unknown, options: { includeFree: boolean; host: string }): OpenCodeModel[] {
  const data = object(value).data
  if (!Array.isArray(data) || data.length > MAX_MODELS) throw new Error('OpenCode 模型目录格式无效')
  const models = new Map<string, OpenCodeModel>()
  let parsed = 0
  const failures: string[] = []
  for (const raw of data) {
    try {
      const entry = object(raw)
      if (entry.type !== undefined && entry.type !== 'chat') continue
      const id = entry.id, name = entry.name
      if (typeof id !== 'string' || !id || id.length > 200 || typeof name !== 'string' || !name || name.length > 200) {
        throw new Error('OpenCode 模型条目格式无效')
      }
      const api = object(entry.api)
      const family = Object.keys(API_FAMILIES).find(key => api[key] !== undefined)
      if (family === undefined) continue
      const endpoint = object(api[family])
      const limit = object(entry.limit)
      const modalities = object(entry.modalities).input
      if (!Array.isArray(modalities) || !modalities.includes('text')) throw new Error('OpenCode 模型输入类型无效')
      const input: ('text' | 'image')[] = ['text']
      if (modalities.some(value => typeof value === 'string' && value.startsWith('image/'))) input.push('image')
      const base = cost(entry.cost), priced = entry.cost === undefined ? undefined : object(entry.cost).text
      const info = reasoning(entry.capabilities === undefined ? undefined : object(entry.capabilities).reasoning)
      const bounds = inputLimits(limit)
      const model: OpenCodeModel = {
        id, name, description: typeof entry.description === 'string' ? entry.description.slice(0, 2000) : '',
        api: API_FAMILIES[family], baseUrl: baseUrl(endpoint, options.host), input,
        efforts: info.efforts, defaultEffort: info.defaultEffort,
        toggle: info.toggle, budget: info.budget, defaultEnabled: info.defaultEnabled,
        contextWindow: positive(limit.context, '模型上下文长度', MAX_LIMIT),
        maxTokens: positive(limit.output, '模型输出上限', MAX_LIMIT),
        inputLimit: bounds.inputLimit, inputLimits: bounds.inputLimits,
        cost: base, costTiers: costTiers(entry.cost, base), costMultipliers: costMultipliers(entry.cost),
        compatibility: compatibility(endpoint.compatibility),
        // Only entries that declare a text price can be classified; an unpriced entry stays selectable.
        free: priced !== undefined && base.input === 0 && base.output === 0,
      }
      parsed++
      if (!options.includeFree && model.free) continue
      if (!models.has(id)) models.set(id, model)
    } catch (error) { failures.push(error instanceof Error ? error.message : String(error)) }
  }
  // One unreadable entry must not hide every model the Console still serves; report it only when none parsed.
  if (parsed === 0 && failures.length > 0) throw new Error(failures[0])
  return [...models.values()]
}
/** The catalog is served from the inference origin shared with the Console. */
export function modelsUrl(server: string): string { return new URL('/inference/go/v1/models', server).href }
/** Fetch the live official Go catalog; the free-tier filter is applied locally. */
export async function fetchCatalog(server: string, includeFree: boolean, request: Request, signal?: AbortSignal): Promise<OpenCodeModel[]> {
  const url = modelsUrl(server)
  const answer = await requestJson(request, url, { method: 'GET', headers: { accept: 'application/json' } }, signal)
  if (answer.status !== 200) throw new Error(`OpenCode 模型目录不可用（HTTP ${answer.status}）`)
  return parseCatalog(answer.body, { includeFree, host: new URL(url).hostname })
}
