/** Own independent account-query outcomes and idempotent user-requested quota resets. */
import type { AccountActivity, AccountLimits, CodexAccountStatus, QueryResult, ResetOutcome } from '../shared/account-status.js'
import type { Rpc } from './rpc.js'
import { parseActivity, parseLimits } from './account-status-protocol.js'
import { object } from './protocol-values.js'
import { StatusCache } from './status-cache.js'

const empty = <T>(): QueryResult<T> => ({ status: 'unavailable', checkedAt: null, updatedAt: null, value: null, error: null })
export class AccountStatus {
  private accounts = new Map<string, CodexAccountStatus>()
  private readonly intents = new Map<string, { creditId: string | null; outcome: ResetOutcome | null }>()
  private readonly pending = new Map<string, Promise<CodexAccountStatus>>()
  private readonly epochs = new Map<string, number>()
  private readonly limitRevisions = new Map<string, number>()
  private readonly cache: StatusCache
  constructor(path?: string) { this.cache = new StatusCache(path) }
  async open(ids: readonly string[]): Promise<void> { this.accounts = await this.cache.read(ids) }
  get(id: string): CodexAccountStatus {
    return structuredClone(this.accounts.get(id) ?? { limits: empty<AccountLimits>(), activity: empty<AccountActivity>(), reset: null })
  }
  private async query<T>(rpc: Rpc, method: string, parse: (value: unknown) => T, previous: QueryResult<T>, signal?: AbortSignal): Promise<QueryResult<T>> {
    try {
      const value = parse(await rpc.request(method, {}, signal)), now = Date.now()
      return { status: 'ready', checkedAt: now, updatedAt: now, value, error: null }
    } catch {
      return { ...previous, status: 'failed', checkedAt: Date.now(), error: '官方查询失败，请重试；保留上次成功结果。' }
    }
  }
  refresh(id: string, rpc: Rpc, signal?: AbortSignal): Promise<CodexAccountStatus> {
    const held = this.pending.get(id)
    if (held) return held
    const epoch = this.epochs.get(id) ?? 0, limitRevision = this.limitRevisions.get(id) ?? 0, previous = this.get(id)
    this.accounts.set(id, { ...previous, limits: { ...previous.limits, refreshing: true }, activity: { ...previous.activity, refreshing: true } })
    const commit = <T>(key: 'limits' | 'activity', result: QueryResult<T>) => {
      if ((this.epochs.get(id) ?? 0) !== epoch || signal?.aborted) return
      if (key === 'limits' && (this.limitRevisions.get(id) ?? 0) !== limitRevision) {
        const current = this.get(id)
        this.accounts.set(id, { ...current, limits: { ...current.limits, refreshing: false } })
        this.cache.save(this.accounts)
        return
      }
      this.accounts.set(id, { ...this.get(id), [key]: { ...result, refreshing: false } })
      this.cache.save(this.accounts)
    }
    const work = Promise.all([
      this.query(rpc, 'account/rateLimits/read', parseLimits, previous.limits, signal).then(value => commit('limits', value)),
      this.query(rpc, 'account/usage/read', parseActivity, previous.activity, signal).then(value => commit('activity', value)),
    ]).then(() => this.get(id)).finally(() => { if (this.pending.get(id) === work) this.pending.delete(id) })
    this.pending.set(id, work)
    return work
  }
  updateLimits(id: string, value: unknown): string | null {
    const parsed = parseLimits(value), now = Date.now(), state = this.get(id)
    this.limitRevisions.set(id, (this.limitRevisions.get(id) ?? 0) + 1)
    if (!Object.hasOwn(object(value), 'rateLimitResetCredits')) parsed.resetCredits = state.limits.value?.resetCredits ?? null
    const buckets = new Map(state.limits.value?.buckets.map(bucket => [bucket.id, bucket]) ?? [])
    for (const bucket of parsed.buckets) buckets.set(bucket.id, bucket)
    parsed.buckets = [...buckets.values()]
    this.accounts.set(id, { ...state, limits: { status: 'ready', checkedAt: now, updatedAt: now, value: parsed, error: null } })
    this.cache.save(this.accounts)
    return parsed.buckets.find(bucket => bucket.id === 'codex')?.plan ?? null
  }
  async consume(id: string, rpc: Rpc, key: string, creditId: string | null, signal?: AbortSignal): Promise<ResetOutcome> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key)) throw new Error('重置操作标识无效')
    if (creditId !== null && (!creditId.trim() || creditId.length > 4096)) throw new Error('重置卡标识无效')
    const intentKey = `${id}:${key}`, held = this.intents.get(intentKey)
    if (held && held.creditId !== creditId) throw new Error('不能更改同一次重置操作的卡')
    if (held?.outcome) { await this.refresh(id, rpc, signal); return held.outcome }
    if (!held) {
      await this.refresh(id, rpc, signal)
      const state = this.get(id), cards = state.limits.value?.resetCredits
      if (state.limits.status !== 'ready' || !cards || cards.availableCount < 1) throw new Error('未查到可用的重置卡')
      if (creditId !== null && !cards.credits?.some(card => card.id === creditId && card.status === 'available'
        && card.resetType === 'codexRateLimits' && (card.expiresAt === null || card.expiresAt * 1000 > Date.now()))) throw new Error('重置卡不属于该账号或已不可用')
      this.intents.set(intentKey, { creditId, outcome: null })
    }
    const result = object(await rpc.request('account/rateLimitResetCredit/consume', {
      idempotencyKey: key, ...(creditId === null ? {} : { creditId }),
    }, signal))
    if (!['reset', 'alreadyRedeemed', 'nothingToReset', 'noCredit'].includes(String(result.outcome))) throw new Error('官方重置结果无效')
    const outcome = result.outcome as ResetOutcome
    this.intents.set(intentKey, { creditId, outcome })
    const current = this.get(id)
    this.accounts.set(id, { ...current, reset: { outcome, at: Date.now() } })
    await this.refresh(id, rpc, signal)
    return outcome
  }
  clear(id: string): void {
    this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1)
    this.accounts.delete(id)
    this.cache.save(this.accounts)
    for (const key of this.intents.keys()) if (key.startsWith(id + ':')) this.intents.delete(key)
  }
  async close(): Promise<void> { await Promise.allSettled(this.pending.values()); await this.cache.drain() }
}
