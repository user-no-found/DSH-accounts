/** Client-safe OpenCode Go account, catalog and official usage views; never carries credentials. */
export type OpenCodeApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai'
/** One request price, USD per million tokens, as the official catalog states it. */
export interface OpenCodeModelCost { input: number; output: number; cacheRead: number; cacheWrite: number }
/** A context-tiered price the catalog applies above a prompt size. */
export interface OpenCodeCostTier extends OpenCodeModelCost { inputTokensAbove: number }
/** A peak/off-peak or promotional price factor and the text describing when it applies. */
export interface OpenCodeCostMultiplier { when: string; factor: number }
/** Protocol compatibility flags the catalog declares for the model's API. */
export interface OpenCodeCompatibility {
  reasoningField?: string
  maxTokensField?: 'max_completion_tokens' | 'max_tokens'
}
/** Request and image bounds the catalog declares for the model. */
export interface OpenCodeInputLimits {
  maxRequestBytes?: number
  images?: { maxPerMessage?: number; maxPerRequest?: number }
}
/** One chat model advertised by the official OpenCode Go endpoint. */
export interface OpenCodeModel {
  id: string
  name: string
  description: string
  api: OpenCodeApi
  /** Protocol root the official endpoint declares for this model. */
  baseUrl: string
  input: ('text' | 'image')[]
  /** Reasoning efforts the official catalog advertises; empty when it lists none. */
  efforts: string[]
  defaultEffort: string | null
  /** True when the catalog states thinking can be switched on and off. */
  toggle: boolean
  /** Token-budget bounds for budget-based thinking, when the catalog states them. */
  budget: { min: number | null; max: number | null } | null
  /** Catalog default for toggle-based thinking; null when it states none. */
  defaultEnabled: boolean | null
  contextWindow: number
  maxTokens: number
  /** Highest prompt size the catalog allows; null when it states none. */
  inputLimit: number | null
  /** Request and image bounds from the catalog's `limit` object. */
  inputLimits: OpenCodeInputLimits | null
  /** Dollars per million tokens, as the official catalog prices the model. */
  cost: OpenCodeModelCost
  /** Context-tiered prices that replace `cost` above the stated prompt size. */
  costTiers: OpenCodeCostTier[]
  /** Peak/off-peak and promotional factors that apply to one request. */
  costMultipliers: OpenCodeCostMultiplier[]
  /** Protocol compatibility the catalog declares for this model. */
  compatibility: OpenCodeCompatibility | null
  /** Free-tier models are refused to third-party harnesses; the catalog filters them by default. */
  free: boolean
}
/** The official device-code authorization waiting for the user. */
export interface OpenCodeLoginView {
  userCode: string
  url: string
  expiresAt: number
}
export interface OpenCodeAccountView {
  id: string
  label: string
  /** The label is a generated default; a successful login replaces it with the account email. */
  autoLabel: boolean
  email: string | null
  /** Console workspace id when the account is signed in to one; null for a personal account. */
  orgID: string | null
  orgName: string | null
  status: 'signed-in' | 'signed-out' | 'pending' | 'error'
  paused: boolean
  error: string | null
  createdAt: number
  login: OpenCodeLoginView | null
}
/** One Go allowance window; `percent` is the share of the allowance already used. */
export interface OpenCodeMeterView {
  percent: number
  limited: boolean
  resetsAt: number
}
export interface OpenCodeGoView {
  rolling: OpenCodeMeterView
  weekly: OpenCodeMeterView
  monthly: OpenCodeMeterView
}
/** One model a Console budget covers, as the Console identifies and bills it. */
export interface OpenCodeBudgetModelView {
  providerID: string
  modelID: string
  name: string
  /** The member's spend on this model this month, when the Console reports it. */
  spent: number | null
}
/** One Console monthly spend budget covering the member. */
export interface OpenCodeBudgetView {
  id: string
  label: string
  limit: number
  spent: number
  resetsAt: number
  /** Names of the models the budget covers, for compact display. */
  models: string[]
  /** Whether every member is limited separately or the workspace pools spend. */
  scope: 'each' | 'combined'
  /** Whether the limit counts the covered set together or each model separately. */
  per: 'set' | 'model'
  /** Whether the budget covers every billable service or only the listed models. */
  coverage: 'all' | 'models'
  /** Names of the vendors the budget counts. */
  vendors: string[]
  /** Ids of those vendors. */
  vendorIDs: string[]
  /** The input price per million tokens from which the budget counts a model. */
  inputPriceAtLeast: number | null
  /** The budget counts models picked one by one rather than by vendor or price. */
  picked: boolean
  /** Everyone in the workspace pools spend against it. */
  shared: boolean
  /** Per-model spend the Console reports for covered models. */
  modelSpend: OpenCodeBudgetModelView[]
}
/** Why the Go allowance is not shown although the account is signed in. */
export type OpenCodeGoUnavailable = 'not-subscribed' | 'no-workspace'
export interface OpenCodeUsageView {
  status: 'unavailable' | 'ready' | 'failed'
  checkedAt: number | null
  updatedAt: number | null
  go: OpenCodeGoView | null
  /** Set when the official answer is "no Go allowance" rather than a failed query. */
  goUnavailable?: OpenCodeGoUnavailable | null
  budgets: OpenCodeBudgetView[] | null
  error: string | null
  budgetError: string | null
  refreshing?: boolean
  cached?: boolean
}
/** Safe account state plus the shared public catalog and per-account official usage. */
export type OpenCodeModelsState = 'signed-out' | 'loading' | 'ready' | 'failed'
export interface OpenCodeSnapshot {
  accounts: OpenCodeAccountView[]
  /** Account that keeps the configured base provider id for older saved model selections. */
  primaryAccountId: string | null
  provider: string
  /** Signed-in accounts currently routed as separate model providers. */
  providers: { provider: string; accountId: string; label: string }[]
  /** Models the signed-in workspace can use, derived from its official Console config. */
  models: OpenCodeModel[]
  modelsState: OpenCodeModelsState
  modelsError: string | null
  /** Console SSO entry point when the catalog error asks the member to sign in again. */
  modelsErrorURL: string | null
  /** Console workspace usage page of the active account; null without a workspace. */
  usageURL: string | null
  usage: Record<string, OpenCodeUsageView>
}
