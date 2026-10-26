/** Client-safe results of official account queries; absent values remain unknown. */
export interface QueryResult<T> {
  status: 'unavailable' | 'ready' | 'failed'
  checkedAt: number | null
  updatedAt: number | null
  value: T | null
  error: string | null
  cached?: boolean
  refreshing?: boolean
}
export interface LimitWindow {
  usedPercent: number
  remainingPercent: number
  durationMinutes: number | null
  resetsAt: number | null
}
export interface CreditBalance { hasCredits: boolean; unlimited: boolean; balance: string | null }
export interface LimitBucket {
  id: string; name: string | null; plan: string | null
  primary: LimitWindow | null; secondary: LimitWindow | null
  credits: CreditBalance | null
}
export interface ResetCredit {
  id: string; title: string | null; description: string | null
  status: string; resetType: string; grantedAt: number; expiresAt: number | null
}
export interface AccountLimits {
  buckets: LimitBucket[]
  resetCredits: { availableCount: number; credits: ResetCredit[] | null } | null
}
export interface AccountActivity {
  lifetimeTokens: number | null; peakDailyTokens: number | null
  currentStreakDays: number | null; longestStreakDays: number | null
  daily: { date: string; tokens: number }[] | null
}
export type ResetOutcome = 'reset' | 'alreadyRedeemed' | 'nothingToReset' | 'noCredit'
export interface CodexAccountStatus {
  limits: QueryResult<AccountLimits>
  activity: QueryResult<AccountActivity>
  reset: { outcome: ResetOutcome; at: number } | null
}
