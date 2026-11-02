/** Validate and paginate the official OpenCode Go model catalog. */
import type { OpenCodeApi, OpenCodeModel } from '../../shared/opencode.js'
import { object } from '../protocol-values.js'
import { requestJson, type Request } from './http.js'
const API_FAMILIES: Record<string, OpenCodeApi> = {
  'chat-completions': 'openai-completions',
  responses: 'openai-responses',
  messages: 'anthropic-messages',
  'generate-content': 'google-generative-ai',
}
const MAX_MODELS = 200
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
function efforts(value: unknown): string[] {
  const reasoning = value === undefined ? undefined : object(value)
  if (reasoning === undefined) return []
  if (reasoning.supported === false) return []
  const list = reasoning.effort
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new Error('OpenCode 模型思考档位无效')
  const result: string[] = []
  for (const item of list) {
    if (typeof item !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(item) || result.includes(item)) {
      throw new Error('OpenCode 模型思考档位无效')
    }
    result.push(item)
  }
  return result
}
/** Convert the official `/inference/go/v1/models` payload into the public catalog. */
export function parseCatalog(value: unknown, options: { includeFree: boolean; host: string }): OpenCodeModel[] {
  const data = object(value).data
  if (!Array.isArray(data) || data.length > MAX_MODELS) throw new Error('OpenCode 模型目录格式无效')
  const models = new Map<string, OpenCodeModel>()
  for (const raw of data) {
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
    const cost = entry.cost === undefined ? undefined : object(entry.cost)
    const textCost = cost?.text === undefined ? undefined : object(cost.text)
    const inputPrice = textCost?.input === undefined ? undefined : object(textCost.input)
    const outputPrice = textCost?.output === undefined ? undefined : object(textCost.output)
    const cache = inputPrice?.cache === undefined ? undefined : object(inputPrice.cache)
    const pricing = {
      input: inputPrice?.price === undefined ? 0 : dollars(inputPrice.price, '模型输入价格'),
      output: outputPrice?.price === undefined ? 0 : dollars(outputPrice.price, '模型输出价格'),
      cacheRead: cache?.read === undefined ? 0 : dollars(cache.read, '模型缓存读取价格'),
      cacheWrite: cache?.write === undefined ? 0 : dollars(cache.write, '模型缓存写入价格'),
    }
    const model: OpenCodeModel = {
      id, name, description: typeof entry.description === 'string' ? entry.description.slice(0, 2000) : '',
      api: API_FAMILIES[family], baseUrl: baseUrl(endpoint, options.host), input, efforts: efforts(entry.capabilities === undefined ? undefined
        : object(entry.capabilities).reasoning), defaultEffort: null,
      contextWindow: positive(limit.context, '模型上下文长度', 20_000_000),
      maxTokens: positive(limit.output, '模型输出上限', 4_000_000),
      cost: pricing, free: textCost !== undefined && pricing.input === 0 && pricing.output === 0,
    }
    if (!options.includeFree && model.free) continue
    if (!models.has(id)) models.set(id, model)
  }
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
