/** Safe public account and catalog values; never carry OAuth credentials. */
export interface CodexModel {
  id: string
  name: string
  description: string
  input: ('text' | 'image')[]
  efforts: string[]
  defaultEffort: string | null
  isDefault: boolean
}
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
  email: string | null
  plan: string | null
  status: 'signed-in' | 'signed-out' | 'pending' | 'error'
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
}
