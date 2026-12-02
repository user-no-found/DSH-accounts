/** Safe public account and catalog values; never carry OAuth credentials. */
import type { CodexAccountStatus } from './account-status.js'
export interface CodexModel {
  id: string
  name: string
  description: string
  input: ('text' | 'image')[]
  efforts: string[]
  defaultEffort: string | null
  isDefault: boolean
  serviceTiers?: { id: string; name: string; description: string }[]
  defaultServiceTier?: string | null
}
export interface ModelSettings {
  reasoningEffort: string
  serviceTier: string
  reasoningSummary: 'auto' | 'concise' | 'detailed' | 'none'
}
export interface ModelPreference extends ModelSettings { accountId: string; model: string }
export interface LoginView {
  loginId: string
  method: 'device' | 'browser'
  url: string
  code: string | null
  expiresAt: number
}
export interface AccountView {
  id: string
  label: string
  /** The label is a generated default; a successful login replaces it with the account email. */
  autoLabel: boolean
  email: string | null
  plan: string | null
  status: 'signed-in' | 'signed-out' | 'pending' | 'error'
  paused: boolean
  error: string | null
  createdAt: number
  login: LoginView | null
  models: CodexModel[]
}
export interface Snapshot {
  accounts: AccountView[]
  activeAccountId: string | null
  provider: string
  codexVersion: string
  settings: ModelPreference[]
  usage: Record<string, CodexAccountStatus>
}
