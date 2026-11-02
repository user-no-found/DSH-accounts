/** Bind OpenCode Go accounts to the public Harness message/stream adapter. */
import type { Context } from '@deepseek-ai/cordis'
import { requestImageDimensions, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { LlmAdapter, LlmError, ReasoningEffortId, resolveRetryPolicy, type GenerateOptions,
  type LlmResolvedModelInfo, type PreparedAdapterCall, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { opencodeProvider } from '@earendil-works/pi-ai/providers/opencode'
import type { Model, ModelThinkingLevel, Provider } from '@earendil-works/pi-ai'
import type { Config } from '../../config.js'
import type { OpenCodeApi, OpenCodeModel } from '../../shared/opencode.js'
import type { OpenCodeCapture, OpenCodeManager } from './accounts.js'
const levels: ModelThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const effortId = (value: string): string => value === 'none' ? 'off' : value
type BoundCapture = OpenCodeCapture & { signal: AbortSignal }
function thinkingLevels(model: OpenCodeModel): Partial<Record<ModelThinkingLevel, string | null>> {
  return Object.fromEntries(levels.map(level => [level, level === 'off'
    ? model.efforts.includes('none') ? 'none' : null
    : model.efforts.includes(level) ? level : null]))
}
function toPiModel(model: OpenCodeModel, provider: string): Model<OpenCodeApi> {
  return { id: model.id, name: model.name, api: model.api, provider, baseUrl: model.baseUrl, input: model.input,
    reasoning: model.efforts.length > 0, contextWindow: model.contextWindow, maxTokens: model.maxTokens,
    cost: model.cost, thinkingLevelMap: thinkingLevels(model) }
}
/** Build the immutable provider snapshots used by one account capture. */
export function opencodeProfile(config: Config, capture: OpenCodeCapture, catalog: OpenCodeModel[]): ResolvedPiAiProviderProfile {
  const base = opencodeProvider(), providerName = `OpenCode Go · ${capture.label}`
  const models = catalog.map(model => toPiModel(model, config.opencodeProvider))
  const piProvider: Provider = { ...base, id: config.opencodeProvider, name: providerName, getModels: () => models,
    streamSimple: (model, context, options) => {
      const target = models.find(item => item.id === model.id)
      if (!target) throw new LlmError('OpenCode 模型不属于当前账号目录', 'MODEL_NOT_FOUND')
      return base.streamSimple(target, context, { ...options, sessionId: options?.sessionId ?? `opencode-${capture.id}` })
    },
    auth: { apiKey: { name: 'OpenCode Go 账号', resolve: async () => ({ auth: { apiKey: capture.token },
      source: 'OpenCode Go' }) } } }
  return { provider: config.opencodeProvider, displayName: providerName, transport: 'sse',
    streamIdleTimeoutMs: config.streamIdleTimeoutSeconds * 1000,
    maxRequestImageBytes: config.maxRequestImageBytes, requestImagePixelBudget: config.requestImagePixelBudget,
    requestImageMaxBytes: config.requestImageMaxBytes, retryPolicy: resolveRetryPolicy(undefined, 'opencode-go.retryPolicy'),
    piProvider, modelErrors: new Map(), configuredMaxTokens: new Map() }
}
function describeModel(info: LlmResolvedModelInfo, model: OpenCodeModel): LlmResolvedModelInfo {
  if (!model.efforts.length) return { ...info, reasoning: undefined }
  return { ...info, reasoning: { efforts: model.efforts.map(value => ({ id: ReasoningEffortId(effortId(value)),
    name: value === 'none' ? '关闭思考' : value })) } }
}
export class OpenCodeAdapter extends LlmAdapter {
  constructor(private readonly config: Config, private readonly accounts: OpenCodeManager, private readonly ctx?: Context) {
    super()
  }
  override providerInfo(provider: string) {
    const account = this.accounts.activeAccount()
    return { id: provider, name: account ? `OpenCode Go · ${account.label}` : 'OpenCode Go' }
  }
  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef) {
    return { ...requestImageDimensions(image.width, image.height, this.config.requestImagePixelBudget),
      maxBytes: this.config.requestImageMaxBytes }
  }
  override async listModels(provider: string) {
    if (!this.accounts.activeAccount()) return []
    return (await this.accounts.models()).map(model => ({ provider, id: model.id, name: model.name,
      inputModalities: model.input }))
  }
  private async catalog(): Promise<OpenCodeModel[]> {
    const models = await this.accounts.models()
    if (models.length === 0 && this.accounts.snapshot().modelsState === 'failed') {
      throw new LlmError(this.accounts.snapshot().modelsError ?? 'OpenCode 账号模型目录不可用', 'ACCOUNT_MODELS_UNAVAILABLE')
    }
    return models
  }
  private async capture(signal?: AbortSignal): Promise<BoundCapture> {
    let capture
    try { capture = await this.accounts.capture() }
    catch { throw new LlmError('OpenCode 账号不可用，请在账号面板登录或刷新额度', 'ACCOUNT_SIGN_IN_REQUIRED') }
    return { ...capture, signal: signal ? AbortSignal.any([signal, capture.signal]) : capture.signal }
  }
  private adapter(capture: BoundCapture, catalog: OpenCodeModel[]): PiAiAdapter {
    const profiles = new Map([[this.config.opencodeProvider, opencodeProfile(this.config, capture, catalog)]])
    return new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => capture.token,
      auth: { credentials: { read: async () => undefined, list: async () => [],
        modify: async () => { throw new Error('OpenCode 登录由插件的账号面板管理') },
        delete: async () => { throw new Error('请使用 OpenCode 账号面板退出登录') } },
        authContext: { env: async () => undefined, fileExists: async () => false } },
      resolveAttachments: () => this.ctx?.get('attachments') })
  }
  override async resolveModel(provider: string, model: string, signal?: AbortSignal) {
    const capture = await this.capture(signal), catalog = await this.catalog()
    const item = catalog.find(value => value.id === model)
    if (!item) throw new LlmError('OpenCode 模型不属于当前账号目录', 'MODEL_NOT_FOUND')
    const info = await this.adapter(capture, catalog).resolveModel(provider, model, signal)
    return describeModel(info, item)
  }
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const capture = await this.capture(signal), catalog = await this.catalog()
    const item = catalog.find(value => value.id === model)
    if (!item) throw new LlmError('OpenCode 模型不属于当前账号目录', 'MODEL_NOT_FOUND')
    const bound = await this.adapter(capture, catalog).prepareCall(provider, model, signal)
    return { model: describeModel(bound.model, item), stream: options => {
      if (options.provider !== provider || options.model !== model) {
        throw new LlmError('OpenCode 请求与已准备模型不一致', 'MODEL_MISMATCH')
      }
      return this.adapter(capture, catalog).stream({ ...options,
        signal: options.signal ? AbortSignal.any([options.signal, capture.signal]) : capture.signal })
    } }
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const bound = await this.prepareCall(options.provider, options.model, options.signal)
    yield* bound.stream(options)
  }
}
