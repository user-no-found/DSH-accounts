/** Bind OpenCode Go accounts to the public Harness message/stream adapter. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { LlmAdapter, LlmError, ReasoningEffortId, resolveRetryPolicy, type GenerateOptions,
  type LlmResolvedModelInfo, type PreparedAdapterCall, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { opencodeProvider } from '@earendil-works/pi-ai/providers/opencode'
import type { ClientIdentity, Model, ModelThinkingLevel, Provider, SimpleStreamOptions, ThinkingBudgets, ThinkingLevelMap } from '@earendil-works/pi-ai'
import type { Config } from '../../config.js'
import type { OpenCodeApi, OpenCodeModel } from '../../shared/opencode.js'
import { mergeOverlay, type OpenCodeConsoleModel, type OpenCodeModelOverlay } from './account-config.js'
import { effortId } from '../request-options.js'
import { requestImageTarget } from '../image-target.js'
import type { OpenCodeCapture, OpenCodeManager } from './accounts.js'
const levels: ModelThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
/** Identifies the calling harness to the official gateway; the CLI sends its own app name here. */
const CLIENT_NAME = 'fndsh-accounts'
const CLIENT_URL = 'https://github.com/user-no-found/DSH-accounts'
type BoundCapture = OpenCodeCapture & { signal: AbortSignal }
/** pi thinking levels the catalog entry supports; `off` only when thinking can be switched off. */
export function supportedLevels(model: OpenCodeModel): ModelThinkingLevel[] {
  const result: ModelThinkingLevel[] = []
  for (const level of levels) {
    if (level === 'off') {
      if (model.toggle || model.efforts.includes('none')) result.push(level)
      continue
    }
    if (model.efforts.includes(level)) { result.push(level); continue }
    // pi expresses budget-based thinking through token budgets and accepts high/max for it.
    if (model.budget && (level === 'high' || level === 'max')) { result.push(level); continue }
    // A toggle-only entry has no effort scale: pi can still switch thinking on for one level.
    if (model.toggle && !model.efforts.length && !model.budget && level === 'high') result.push(level)
  }
  return result
}
/** The catalog's default thinking level, in pi level terms. */
function defaultLevel(model: OpenCodeModel): ModelThinkingLevel | undefined {
  if (model.defaultEffort) return (model.defaultEffort === 'none' ? 'off' : model.defaultEffort) as ModelThinkingLevel
  if (model.defaultEnabled !== null) return model.defaultEnabled ? 'high' : 'off'
  if (model.budget) return 'high'
  return undefined
}
function thinkingLevelMap(model: OpenCodeModel): ThinkingLevelMap {
  const supported = new Set(supportedLevels(model))
  const map: ThinkingLevelMap = {}
  for (const level of levels) map[level] = supported.has(level) ? (level === 'off' ? 'none' : level) : null
  return map
}
/** Token budgets for budget-based thinking; pi's level set tops out at `high`, so `max` shares it. */
function thinkingBudgets(model: OpenCodeModel): ThinkingBudgets | undefined {
  if (!model.budget) return undefined
  const max = model.budget.max ?? Math.min(model.maxTokens, 64_000)
  const min = model.budget.min ?? 1_024
  if (max <= min) return { high: max }
  return { minimal: min, low: Math.min(max, min * 2), medium: Math.round((min + max) / 2), high: max }
}
/** Map the catalog's protocol compatibility onto pi's OpenAI-completions switches. */
function completionsCompat(model: OpenCodeModel): Record<string, unknown> | undefined {
  if (model.api !== 'openai-completions') return undefined
  const compat: Record<string, unknown> = {}
  if (model.compatibility?.maxTokensField) compat.maxTokensField = model.compatibility.maxTokensField
  if (model.compatibility?.reasoningField === 'reasoning_content') {
    // DeepSeek-style hosts expect reasoning content on assistant history and switch thinking with `thinking`.
    compat.requiresReasoningContentOnAssistantMessages = true
  }
  if (model.toggle) {
    compat.thinkingFormat = model.compatibility?.reasoningField === 'reasoning_content' ? 'deepseek' : 'chat-template'
    if (compat.thinkingFormat === 'chat-template') compat.chatTemplateKwargs = { enable_thinking: { $var: 'thinking.enabled' } }
  }
  if (model.efforts.length) compat.supportsReasoningEffort = true
  return Object.keys(compat).length ? compat : undefined
}
function inputLimits(model: OpenCodeModel): Model<OpenCodeApi>['inputLimits'] | undefined {
  const limits = model.inputLimits
  if (!limits) return undefined
  return { ...(limits.maxRequestBytes === undefined ? {} : { maxRequestBytes: limits.maxRequestBytes }),
    ...(limits.images === undefined ? {} : { images: { ...limits.images } }) }
}
function toPiModel(model: OpenCodeModel, provider: string): Model<OpenCodeApi> {
  const supported = supportedLevels(model)
  const model_: Model<OpenCodeApi> = {
    id: model.id, name: model.name, api: model.api, provider, baseUrl: model.baseUrl, input: model.input,
    reasoning: supported.some(level => level !== 'off'),
    contextWindow: model.contextWindow, maxTokens: model.maxTokens,
    cost: { ...model.cost, ...(model.costTiers.length === 0 ? {} : { tiers: model.costTiers }) },
    headers: { 'x-opencode-client': CLIENT_NAME },
    thinkingLevelMap: thinkingLevelMap(model),
  }
  const limits = inputLimits(model)
  if (limits) model_.inputLimits = limits
  const compat = completionsCompat(model)
  if (compat) model_.compat = compat as Model<OpenCodeApi>['compat']
  return model_
}
/** Attribution the gateway reads as the OpenCode client; harness attribution still owns the User-Agent. */
function requestIdentity(current: ClientIdentity | undefined): ClientIdentity {
  return {
    userAgent: { custom: `${CLIENT_NAME} (fnOS DSH accounts plugin)` },
    ...current,
    attribution: { name: CLIENT_NAME, url: CLIENT_URL, ...current?.attribution },
  }
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
/** The Console defaults for one request: the model overlay plus the variant its thinking level selects. */
export function consoleOverlayFor(model: OpenCodeConsoleModel | undefined,
  level: ModelThinkingLevel | undefined): OpenCodeModelOverlay | undefined {
  if (!model) return undefined
  const variant = level === undefined ? undefined : model.variants[level === 'off' ? 'none' : level]
  const merged = mergeOverlay({ ...(model.settings === undefined ? {} : { settings: model.settings }),
    ...(model.headers === undefined ? {} : { headers: model.headers }),
    ...(model.body === undefined ? {} : { body: model.body }) }, variant)
  return Object.keys(merged).length ? merged : undefined
}
/** Fill Console defaults where the request does not state its own value; the request always wins. */
export function mergeRequestDefaults(payload: Record<string, unknown>, defaults: Record<string, unknown>): Record<string, unknown> {
  const result = { ...payload }
  for (const [key, value] of Object.entries(defaults)) {
    if (result[key] === undefined) { result[key] = structuredClone(value); continue }
    if (isRecord(result[key]) && isRecord(value)) result[key] = mergeRequestDefaults(result[key], value)
  }
  return result
}
/**
 * Apply Console model/variant defaults to one pi request. Settings the official client maps itself stay
 * defaults for pi's named options; every other setting is merged into the request body under Console values.
 */
export function withConsoleDefaults(options: SimpleStreamOptions | undefined,
  overlay: OpenCodeModelOverlay | undefined): SimpleStreamOptions | undefined {
  if (!overlay) return options
  const settings = overlay.settings ?? {}
  const { reasoningEffort, temperature, maxTokens, ...bodySettings } = settings
  const defaults = { ...bodySettings, ...(overlay.body ?? {}) }
  const previous = options?.onPayload
  const onPayload = Object.keys(defaults).length === 0 ? previous
    : async (payload: unknown, model: Parameters<NonNullable<SimpleStreamOptions['onPayload']>>[1]) => {
      const current = previous === undefined ? payload : await previous(payload, model)
      return mergeRequestDefaults(isRecord(current) ? current : {}, defaults)
    }
  const level = typeof reasoningEffort === 'string' && (levels as readonly string[]).includes(reasoningEffort)
    ? reasoningEffort as ModelThinkingLevel : undefined
  const reasoning = level === 'off' ? undefined : level
  return { ...options,
    headers: { ...overlay.headers, ...options?.headers },
    ...options?.temperature === undefined && typeof temperature === 'number' ? { temperature } : {},
    ...options?.maxTokens === undefined && typeof maxTokens === 'number' ? { maxTokens } : {},
    ...options?.reasoning === undefined && reasoning !== undefined ? { reasoning } : {},
    ...onPayload === undefined ? {} : { onPayload } }
}

/** Per-request transport options: session routing headers, client attribution and budget mapping. */
export function opencodeStreamOptions(model: OpenCodeModel, options: {
  sessionId?: string | null
  headers?: Record<string, string | null>
  identity?: ClientIdentity
  thinkingBudgets?: ThinkingBudgets
} | undefined, fallbackSession: string): {
  sessionId: string
  headers: Record<string, string | null>
  identity: ClientIdentity
  thinkingBudgets?: ThinkingBudgets
} {
  const sessionId = options?.sessionId ? String(options.sessionId) : fallbackSession
  return {
    sessionId,
    headers: { ...options?.headers, 'x-opencode-client': CLIENT_NAME, 'x-opencode-session-id': sessionId },
    identity: requestIdentity(options?.identity),
    ...(model.budget ? { thinkingBudgets: options?.thinkingBudgets ?? thinkingBudgets(model) } : {}),
  }
}
/** Build the immutable provider snapshots used by one account capture. */
export function opencodeProfile(config: Config, capture: OpenCodeCapture, catalog: OpenCodeModel[],
  provider: string = config.opencodeProvider,
  fallbackSession: string = `fndsh-opencode-${randomUUID()}`,
  consoleModels?: (modelId: string) => OpenCodeConsoleModel | undefined): ResolvedPiAiProviderProfile {
  const base = opencodeProvider(), providerName = `OpenCode Go · ${capture.label}`
  const models = catalog.map(model => toPiModel(model, provider))
  const piProvider: Provider = { ...base, id: provider, name: providerName, getModels: () => models,
    streamSimple: (model, context, options) => {
      const target = models.find(item => item.id === model.id), source = catalog.find(item => item.id === model.id)
      if (!target || !source) throw new LlmError('OpenCode 模型不属于当前账号目录', 'UNKNOWN_MODEL')
      const overlay = consoleOverlayFor(consoleModels?.(source.id), options?.reasoning)
      const merged = withConsoleDefaults(options, overlay) ?? options
      return base.streamSimple(target, context, { ...merged, ...opencodeStreamOptions(source, merged, fallbackSession) })
    },
    auth: { apiKey: { name: 'OpenCode Go 账号', resolve: async () => ({ auth: { apiKey: capture.token },
      source: 'OpenCode Go' }) } } }
  return { provider, displayName: providerName, transport: 'sse',
    streamIdleTimeoutMs: config.streamIdleTimeoutSeconds * 1000,
    maxRequestImageBytes: config.maxRequestImageBytes, maxRequestImages: config.maxRequestImages,
    imageOffloadCountQuantum: config.imageOffloadCountQuantum, requestImagePixelBudget: config.requestImagePixelBudget,
    maxImageBytes: config.requestImageMaxBytes, requestImageBudgetCount: config.requestImageBudgetCount,
    retryPolicy: resolveRetryPolicy(undefined, 'opencode-go.retryPolicy'),
    piProvider, modelErrors: new Map(), configuredMaxTokens: new Map() }
}
function describeModel(info: LlmResolvedModelInfo, model: OpenCodeModel): LlmResolvedModelInfo {
  const supported = supportedLevels(model)
  if (supported.length === 0) return { ...info, reasoning: undefined }
  const selected = defaultLevel(model)
  return { ...info, reasoning: {
    efforts: supported.map(level => ({ id: ReasoningEffortId(effortId(level === 'off' ? 'none' : level)),
      name: level === 'off' ? '关闭思考' : level })),
    ...selected === undefined ? {} : { defaultEffort: ReasoningEffortId(effortId(selected === 'off' ? 'none' : selected)) },
  } }
}
export class OpenCodeAdapter extends LlmAdapter {
  /** Stable conversation id for callers that send no session identity; never derived from the account. */
  private readonly fallbackSession = `fndsh-opencode-${randomUUID()}`
  constructor(private readonly config: Config, private readonly accounts: OpenCodeManager, private readonly ctx?: Context) {
    super()
  }
  override providerInfo(provider: string) {
    const account = this.accounts.accountForProvider(provider)
    return { id: provider, name: account ? `OpenCode Go · ${account.label}` : 'OpenCode Go' }
  }
  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef) {
    return requestImageTarget(this.config, image)
  }
  override async listModels(provider: string) {
    const account = this.accounts.accountForProvider(provider)
    if (!account) return []
    return (await this.accounts.models(account.id)).map(model => ({ provider, id: model.id, name: model.name,
      inputModalities: model.input }))
  }
  private async catalog(accountId: string): Promise<OpenCodeModel[]> {
    const models = await this.accounts.models(accountId)
    if (models.length === 0 && this.accounts.snapshot().modelsState === 'failed') {
      throw new LlmError(this.accounts.snapshot().modelsError ?? 'OpenCode 账号模型目录不可用', 'DISCOVERY_FAILED')
    }
    return models
  }
  private account(provider: string): { id: string } {
    const account = this.accounts.accountForProvider(provider)
    if (!account) throw new LlmError('OpenCode 账号不可用，请在账号面板登录并确认账号未暂停', 'ACCOUNT_SIGN_IN_REQUIRED')
    return account
  }
  private async capture(accountId: string, signal?: AbortSignal): Promise<BoundCapture> {
    let capture
    try { capture = await this.accounts.capture(accountId) }
    catch { throw new LlmError('OpenCode 账号不可用，请在账号面板登录或刷新额度', 'ACCOUNT_SIGN_IN_REQUIRED') }
    return { ...capture, signal: signal ? AbortSignal.any([signal, capture.signal]) : capture.signal }
  }
  private adapter(provider: string, accountId: string, capture: BoundCapture, catalog: OpenCodeModel[]): PiAiAdapter {
    const profiles = new Map([[provider,
      opencodeProfile(this.config, capture, catalog, provider, this.fallbackSession,
        modelId => this.accounts.consoleModelOverlay(modelId, accountId))]])
    return new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => capture.token,
      auth: { credentials: { read: async () => undefined, list: async () => [],
        modify: async () => { throw new Error('OpenCode 登录由插件的账号面板管理') },
        delete: async () => { throw new Error('请使用 OpenCode 账号面板退出登录') } },
        authContext: { env: async () => undefined, fileExists: async () => false } },
      resolveAttachments: () => this.ctx?.get('attachments') })
  }
  override async resolveModel(provider: string, model: string, signal?: AbortSignal) {
    const account = this.account(provider)
    const capture = await this.capture(account.id, signal), catalog = await this.catalog(account.id)
    const item = catalog.find(value => value.id === model)
    if (!item) throw new LlmError('OpenCode 模型不属于当前账号目录', 'UNKNOWN_MODEL')
    const info = await this.adapter(provider, account.id, capture, catalog).resolveModel(provider, model, signal)
    return describeModel(info, item)
  }
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const account = this.account(provider)
    const capture = await this.capture(account.id, signal), catalog = await this.catalog(account.id)
    const item = catalog.find(value => value.id === model)
    if (!item) throw new LlmError('OpenCode 模型不属于当前账号目录', 'UNKNOWN_MODEL')
    const bound = await this.adapter(provider, account.id, capture, catalog).prepareCall(provider, model, signal)
    return { model: describeModel(bound.model, item), stream: options => {
      if (options.provider !== provider || options.model !== model) {
        throw new LlmError('OpenCode 请求与已准备模型不一致', 'INVALID_REQUEST')
      }
      return this.adapter(provider, account.id, capture, catalog).stream({ ...options,
        signal: options.signal ? AbortSignal.any([options.signal, capture.signal]) : capture.signal })
    } }
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const bound = await this.prepareCall(options.provider, options.model, options.signal)
    yield* bound.stream(options)
  }
}
