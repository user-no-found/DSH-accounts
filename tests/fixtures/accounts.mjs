/** Explicitly synthetic account/RPC fixture; never contacts OpenAI. */
import { writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
export const model = { id: 'fixture-model', model: 'fixture-model', displayName: '隔离测试模型', description: '仅供测试',
  supportedReasoningEfforts: [{ reasoningEffort: 'none' }, { reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }],
  defaultReasoningEffort: 'low', inputModalities: ['text', 'image'], isDefault: true,
  serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }], defaultServiceTier: null }
export function fakeToken(id, expires = Date.now() + 3600000) {
  return ['eyJhbGciOiJub25lIn0', Buffer.from(JSON.stringify({ exp: Math.floor(expires / 1000),
    'https://api.openai.com/auth': { chatgpt_account_id: `fixture-${id}` } })).toString('base64url'), 'synthetic-signature'].join('.')
}
export class FakeRpc {
  listeners = new Set()
  closeListeners = new Set()
  calls = []
  signedIn = false
  closed = false
  refreshes = 0
  loginId = null
  plan = 'plus'
  serverPlan = 'plus'
  resetOutcomes = new Map()
  constructor(home) { this.home = home }
  onNotification(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  onClose(listener) { this.closeListeners.add(listener); return () => this.closeListeners.delete(listener) }
  notify(method, params) { for (const listener of this.listeners) listener(method, params) }
  /** Simulate the official child process exiting on its own. */
  crash() {
    if (this.closed) return
    this.closed = true
    for (const listener of this.closeListeners) listener()
    this.closeListeners.clear()
  }
  async authorize(expiration) {
    this.signedIn = true
    await this.persist(expiration)
    this.notify('account/login/completed', { loginId: this.loginId, success: true })
  }
  async persist(expiration) {
    await writeFile(join(this.home, 'auth.json'), JSON.stringify({ tokens: { access_token: fakeToken(this.home.split('/').at(-1), expiration), refresh_token: 'synthetic-refresh-token' } }), { mode: 0o600 })
  }
  async request(method, params) {
    if (this.closed) throw new Error('fixture RPC closed')
    this.calls.push({ method, params })
    switch (method) {
      case 'account/login/start':
        this.loginId = crypto.randomUUID()
        return { type: params.type, loginId: this.loginId, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'TEST-ONLY', authUrl: 'https://auth.openai.com/oauth/authorize?state=fixture' }
      case 'account/read':
        if (this.signedIn && params.refreshToken) { this.refreshes++; this.plan = this.serverPlan; await this.persist() }
        return { account: this.signedIn ? { type: 'chatgpt', email: 'fixture@example.invalid', planType: this.plan } : null }
      case 'account/rateLimits/read': return { rateLimits: { limitId: 'codex', planType: this.serverPlan,
        primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 2000000000 },
        secondary: { usedPercent: 65, windowDurationMins: 10080, resetsAt: 2000500000 },
        credits: { hasCredits: false, unlimited: false, balance: '0' } },
        rateLimitResetCredits: { availableCount: this.resetOutcomes.size ? 0 : 1, credits: this.resetOutcomes.size ? [] : [{
          id: 'card-' + this.home.split('/').at(-1), status: 'available', resetType: 'codexRateLimits', grantedAt: 1700000000, expiresAt: null,
        }] } }
      case 'account/usage/read': return { summary: { lifetimeTokens: 1200, peakDailyTokens: null, currentStreakDays: 1, longestStreakDays: null }, dailyUsageBuckets: [{ startDate: '2026-10-25', tokens: 1200 }] }
      case 'account/rateLimitResetCredit/consume':
        if (this.resetOutcomes.has(params.idempotencyKey)) return { outcome: 'alreadyRedeemed' }
        this.resetOutcomes.set(params.idempotencyKey, 'reset'); return { outcome: 'reset' }
      case 'model/list': return { data: [model], nextCursor: null }
      case 'account/login/cancel':
        this.notify('account/login/completed', { loginId: this.loginId, success: false }); return {}
      case 'account/logout':
        this.signedIn = false; await rm(join(this.home, 'auth.json'), { force: true }); return {}
      default: throw new Error(`unknown fixture method ${method}`)
    }
  }
  async close() {
    if (!this.closed) this.crash()
    this.listeners.clear()
  }
}
export async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('fixture condition timed out')
}
