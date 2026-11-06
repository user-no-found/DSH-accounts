/** Bind official account snapshots to the public Harness message/stream adapter. */
import type { Context } from '@deepseek-ai/cordis'
import { requestImageDimensions, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { LlmAdapter, LlmError, resolveRetryPolicy, type GenerateOptions, type PreparedAdapterCall, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import type { Model, ModelThinkingLevel, ThinkingLevelMap } from '@earendil-works/pi-ai'
import type { Config } from '../config.js'
import type { AccountManager, AccountCapture } from './accounts.js'
import { defaultEffort, describeModel, modelSettings, requestEffort, requestPayload } from './request-options.js'

const levels: ModelThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
/** Build only models actually returned by the official account catalog. */
export function accountProfile(config: Config, capture: AccountCapture, controls?: { model: string; effort?: string }): ResolvedPiAiProviderProfile {
  const base = openaiCodexProvider()
  const known = new Map(base.getModels().map(model => [model.id, model]))
  const models: Model<'openai-codex-responses'>[] = capture.models.map(item => {
    const seed = known.get(item.id)
    const thinkingLevelMap: ThinkingLevelMap = Object.fromEntries(levels.map(level => [level, level === 'off' ? item.efforts.includes('none') ? 'none' : null : item.efforts.includes(level) ? level : null]))
    return {
      ...seed, id: item.id, name: item.name, api: 'openai-codex-responses', provider: config.provider,
      baseUrl: 'https://chatgpt.com/backend-api', input: item.input, reasoning: item.efforts.length > 0,
      contextWindow: seed?.contextWindow ?? config.fallbackContextWindow,
      maxTokens: seed?.maxTokens ?? config.fallbackMaxOutputTokens,
      cost: seed?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, thinkingLevelMap,
    }
  })
  return {
    provider: config.provider, displayName: `Codex · ${capture.label}`, transport: 'sse',
    streamIdleTimeoutMs: config.streamIdleTimeoutSeconds * 1000,
    maxRequestImageBytes: config.maxRequestImageBytes, maxRequestImages: config.maxRequestImages,
    imageOffloadCountQuantum: config.imageOffloadCountQuantum, requestImagePixelBudget: config.requestImagePixelBudget,
    requestImageMaxBytes: config.requestImageMaxBytes, retryPolicy: resolveRetryPolicy(undefined, 'codex.retryPolicy'),
    piProvider: { ...base, id: config.provider, name: `Codex · ${capture.label}`, getModels: () => models,
      streamSimple: (model, context, options) => {
        const target = models.find(item => item.id === model.id)
        if (!target) throw new LlmError('Codex 模型不属于当前账号', 'MODEL_NOT_FOUND')
        return base.streamSimple(target, context, { ...options, onPayload: payload => {
        const item = capture.models.find(item => item.id === model.id)
        if (!item) throw new LlmError('Codex 模型不属于当前账号', 'MODEL_NOT_FOUND')
        const settings = modelSettings(capture, item)
        return requestPayload(payload, item, settings, controls?.model === item.id ? controls.effort : defaultEffort(item, settings))
        } })
      },
      // pi-ai calls its request-token slot apiKey even for a Codex OAuth bearer.
      auth: { apiKey: { name: 'Official Codex OAuth', resolve: async () => ({ auth: { apiKey: capture.token }, source: 'Codex OAuth' }) } } },
    modelErrors: new Map(), configuredMaxTokens: new Map(),
  }
}
export class CodexAdapter extends LlmAdapter {
  constructor(private readonly config: Config, private readonly accounts: AccountManager, private readonly ctx?: Context) { super() }
  override providerInfo(provider: string) {
    const snapshot = this.accounts.snapshot()
    const account = snapshot.accounts.find(value => value.id === snapshot.activeAccountId)
    return { id: provider, name: account ? `Codex · ${account.label}` : 'Codex 账号' }
  }
  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef) {
    return { ...requestImageDimensions(image.width, image.height, this.config.requestImagePixelBudget), maxBytes: this.config.requestImageMaxBytes }
  }
  override async listModels(provider: string) {
    return (await this.accounts.models()).map(model => ({ provider, id: model.id, name: model.name, inputModalities: model.input }))
  }
  private adapter(capture: AccountCapture, controls?: { model: string; effort?: string }): PiAiAdapter {
    const profiles = new Map([[this.config.provider, accountProfile(this.config, capture, controls)]])
    return new PiAiAdapter({
      profiles: () => profiles,
      resolveApiKey: async () => capture.token,
      // Official Codex owns credentials. Deny ambient discovery and secondary writes.
      auth: {
        credentials: { read: async () => undefined, list: async () => [],
          modify: async () => { throw new Error('Codex 登录由官方进程管理') }, delete: async () => { throw new Error('请使用 Codex 退出登录') } },
        authContext: { env: async () => undefined, fileExists: async () => false },
      },
      resolveAttachments: () => this.ctx?.get('attachments'),
    })
  }
  private async capture(signal?: AbortSignal): Promise<AccountCapture> {
    try { return await this.accounts.capture(signal) }
    catch { throw new LlmError('Codex 账号不可用，请在 Codex 账号面板刷新状态或重新登录', 'ACCOUNT_SIGN_IN_REQUIRED') }
  }
  override async resolveModel(provider: string, model: string, signal?: AbortSignal) {
    const capture = await this.capture(signal)
    const info = await this.adapter(capture).resolveModel(provider, model, signal)
    const item = capture.models.find(value => value.id === model)
    if (!item) throw new LlmError('Codex 模型不属于当前账号', 'MODEL_NOT_FOUND')
    return describeModel(info, item, modelSettings(capture, item))
  }
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const capture = await this.capture(signal)
    const bound = await this.adapter(capture).prepareCall(provider, model, signal)
    const item = capture.models.find(value => value.id === model)
    if (!item) throw new LlmError('Codex 模型不属于当前账号', 'MODEL_NOT_FOUND')
    const settings = modelSettings(capture, item)
    return { model: describeModel(bound.model, item, settings), stream: options => {
      if (options.provider !== provider || options.model !== model) throw new LlmError('Codex 请求与已准备模型不一致', 'MODEL_MISMATCH')
      const effort = requestEffort(item, settings, options.reasoningEffort)
      return this.adapter(capture, { model, ...effort ? { effort } : {} }).stream({ ...options, reasoningEffort: undefined,
        signal: options.signal ? AbortSignal.any([options.signal, capture.signal]) : capture.signal })
    } }
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const bound = await this.prepareCall(options.provider, options.model, options.signal)
    yield* bound.stream(options)
  }
}
