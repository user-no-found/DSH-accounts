/** Expose free-pi's OpenAI-compatible sponsored proxy as an experimental DSH model provider. */
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, LlmError, resolveRetryPolicy, type GenerateOptions, type LlmResolvedModelInfo,
  type PreparedAdapterCall, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek'
import type { Model } from '@earendil-works/pi-ai'
import type { Config } from '../config.js'
import type { FreePiManager } from './freepi.js'

export const FREEPI_PROVIDER = 'free-pi'
const BASE_URL = 'https://api.freepi.ai/v1'

function piModels(capture: ReturnType<FreePiManager['capture']>): Model<'openai-completions'>[] {
  return capture.models.map(model => ({
    id: model.id, name: model.name, api: 'openai-completions', provider: FREEPI_PROVIDER, baseUrl: BASE_URL,
    input: ['text', 'image'], reasoning: true, compat: { supportsDeveloperRole: false },
    contextWindow: 1_048_576, maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    headers: { 'x-session-id': capture.sessionId, 'x-client-version': capture.clientVersion },
  }))
}

/** Build the temporary provider profile from one authenticated manager snapshot. */
export function freepiProfile(config: Config, capture: ReturnType<FreePiManager['capture']>): ResolvedPiAiProviderProfile {
  const base = deepseekProvider(), models = piModels(capture)
  return {
    provider: FREEPI_PROVIDER, displayName: 'Free Pi · sponsored proxy', transport: 'sse',
    streamIdleTimeoutMs: config.streamIdleTimeoutSeconds * 1000,
    maxRequestImageBytes: config.maxRequestImageBytes, maxRequestImages: config.maxRequestImages,
    imageOffloadCountQuantum: config.imageOffloadCountQuantum,
    requestImagePixelBudget: config.requestImagePixelBudget, requestImageMaxBytes: config.requestImageMaxBytes,
    retryPolicy: resolveRetryPolicy(undefined, 'freepi.retryPolicy'),
    piProvider: {
      ...base, id: FREEPI_PROVIDER, name: 'Free Pi', baseUrl: BASE_URL,
      getModels: () => models,
      streamSimple: (model, context, options) => {
        const target = models.find(item => item.id === model.id)
        if (!target) throw new LlmError('Free Pi 模型不属于当前目录', 'MODEL_NOT_FOUND')
        // free-pi groups traces and enforces its session lease by x-session-id, so send the
        // DSH session identity when the harness supplies one instead of one id for the plugin.
        const sessionId = options?.sessionId ? String(options.sessionId) : capture.sessionId
        return base.streamSimple(target, context, { ...options, headers: { ...options?.headers, 'x-session-id': sessionId } })
      },
      auth: { apiKey: { name: 'Free Pi JWT', resolve: async () => ({ auth: { apiKey: capture.token }, source: 'Free Pi GitHub login' }) } },
    },
    modelErrors: new Map(), configuredMaxTokens: new Map(),
  }
}

export class FreePiAdapter extends LlmAdapter {
  constructor(private readonly config: Config, private readonly manager: FreePiManager, private readonly ctx?: Context) { super() }
  override providerInfo(provider: string) { return { id: provider, name: 'Free Pi · GitHub' } }
  override async listModels(provider: string) {
    // The catalog is public, but offering models before a GitHub login only produces
    // requests that fail with ACCOUNT_SIGN_IN_REQUIRED.
    return this.manager.selectableModels().map(model => ({ provider, id: model.id, name: model.name, inputModalities: ['text', 'image'] as const }))
  }
  private capture(): ReturnType<FreePiManager['capture']> {
    try { return this.manager.capture() } catch { throw new LlmError('free-pi 尚未登录，请先在账号面板完成 GitHub 授权', 'ACCOUNT_SIGN_IN_REQUIRED') }
  }
  private adapter(capture: ReturnType<FreePiManager['capture']>): PiAiAdapter {
    const profiles = new Map([[FREEPI_PROVIDER, freepiProfile(this.config, capture)]])
    return new PiAiAdapter({
      profiles: () => profiles,
      resolveApiKey: async () => capture.token,
      auth: { credentials: { read: async () => undefined, list: async () => [],
        modify: async () => { throw new Error('Free Pi 登录由插件管理') }, delete: async () => { throw new Error('请使用 Free Pi 退出登录') } },
        authContext: { env: async () => undefined, fileExists: async () => false } },
      resolveAttachments: () => this.ctx?.get('attachments'),
    })
  }
  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    const capture = this.capture()
    if (!capture.models.some(item => item.id === model)) throw new LlmError('Free Pi 模型不属于当前目录', 'MODEL_NOT_FOUND')
    return await this.adapter(capture).resolveModel(provider, model, signal)
  }
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const capture = this.capture()
    if (!capture.models.some(item => item.id === model)) throw new LlmError('Free Pi 模型不属于当前目录', 'MODEL_NOT_FOUND')
    return await this.adapter(capture).prepareCall(provider, model, signal)
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const bound = await this.prepareCall(options.provider, options.model, options.signal)
    yield* bound.stream(options)
  }
}
