/** Public shapes for the experimental free-pi account (GitHub device login, sponsored proxy). */
export interface FreePiModel { id: string; name: string }
export interface FreePiUsage {
  tier?: string
  remainingCreditsToday?: number
  allowanceCredits?: number
  creditCredits?: number
  refillAt?: string | null
  promptTokensToday?: number
  completionTokensToday?: number
}
/** One ad card served by free-pi for the account panel; never part of the conversation. */
export interface FreePiAd {
  id: string
  headline: string
  body: string
  cta: string
  accent: string
  clickUrl: string
  source?: 'gravity' | 'own'
}
export type FreePiAdState = 'idle' | 'served' | 'empty' | 'error'
export interface FreePiLogin { url: string; userCode: string; expiresAt: number }
export type FreePiState = 'signed-out' | 'pending' | 'ready' | 'error' | 'disabled'
export interface FreePiSnapshot {
  state: FreePiState
  models: FreePiModel[]
  usage?: FreePiUsage
  ad?: FreePiAd
  adState?: FreePiAdState
  login?: FreePiLogin
  error?: string
  clientVersion: string
}
