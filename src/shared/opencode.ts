/** Client-safe OpenCode Go account, catalog and official usage views; never carries credentials. */
export type OpenCodeApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai'
/** One chat model advertised by the official OpenCode Go endpoint. */
export interface OpenCodeModel {
  id: string
  name: string
  description: string
  api: OpenCodeApi
  /** Protocol root the official endpoint declares for this model. */
  baseUrl: string
  input: ('text' | 'image')[]
  /** Reasoning efforts the official catalog advertises; empty when thinking is unavailable. */
  efforts: string[]
  defaultEffort: string | null
  contextWindow: number
  maxTokens: number
  /** Dollars per million tokens, as the official catalog prices the model. */
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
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
  email: string | null
  orgName: string | null
  status: 'signed-in' | 'signed-out' | 'pending' | 'error'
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
/** One Console monthly spend budget covering the member. */
export interface OpenCodeBudgetView {
  id: string
  label: string
  limit: number
  spent: number
  resetsAt: number
  models: string[]
}
export interface OpenCodeUsageView {
  status: 'unavailable' | 'ready' | 'failed'
  checkedAt: number | null
  updatedAt: number | null
  go: OpenCodeGoView | null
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
  activeAccountId: string | null
  provider: string
  /** Models the signed-in workspace can use, derived from its official Console config. */
  models: OpenCodeModel[]
  modelsState: OpenCodeModelsState
  modelsError: string | null
  usage: Record<string, OpenCodeUsageView>
}
