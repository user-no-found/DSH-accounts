/** Public balance snapshots identify a DSH-configured Key, never expose its secret. */
export interface DeepSeekWallet {
  currency: 'CNY' | 'USD'; total: string; granted: string; toppedUp: string
}
export interface BalanceSample { at: number; wallets: DeepSeekWallet[] }
export interface DeepSeekKey {
  id: string; label: string; maskedKey: string; createdAt: number
  status: 'unavailable' | 'ready' | 'failed'; error: string | null; paused: boolean
  checkedAt: number | null; updatedAt: number | null; available: boolean | null
  wallets: DeepSeekWallet[]; history: BalanceSample[]
}
export interface BalanceChange {
  from: number; at: number; currency: 'CNY' | 'USD'
  previous: string; current: string; change: string
  topUp: string; grantIncrease: string; spent: string; crossesDay: boolean
}
export interface DailyWallet {
  currency: 'CNY' | 'USD'; spent: string; topUp: string; grantIncrease: string
}
export interface DeepSeekKeyView extends DeepSeekKey {
  sources: string[]
  today: { date: string; timezone: string; observedSince: number | null; wallets: DailyWallet[]; changes: BalanceChange[] }
}
export interface DeepSeekSnapshot { keys: DeepSeekKeyView[]; refreshSeconds: number; timezone: string; topUpUnit: number; sourceError: string | null }
