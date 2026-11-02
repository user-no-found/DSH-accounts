/** Official OpenCode Go allowance and Console budget queries with last-success caching. */
import { randomUUID } from 'node:crypto'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { OpenCodeBudgetView, OpenCodeGoView, OpenCodeMeterView, OpenCodeUsageView } from '../../shared/opencode.js'
import { privateDirectory } from '../private-files.js'
import { object } from '../protocol-values.js'
import { requestJson, type Request } from './http.js'
/** A quota query failure the account layer must react to. */
export class OpenCodeQuotaError extends Error {
  constructor(readonly kind: 'unauthorized' | 'not-subscribed' | 'failed', message: string) { super(message) }
}
function meter(value: unknown, name: string): OpenCodeMeterView {
  const row = object(value)
  const percent = row.percent
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error(`${name}百分比无效`)
  }
  if (row.status !== 'ok' && row.status !== 'rate-limited') throw new Error(`${name}状态无效`)
  const resetsAt = typeof row.resetsAt === 'string' ? Date.parse(row.resetsAt) : Number.NaN
  if (!Number.isFinite(resetsAt)) throw new Error(`${name}重置时间无效`)
  return { percent, limited: row.status === 'rate-limited', resetsAt }
}
/** Parse the official Go usage payload into the three allowance windows. */
export function parseGoUsage(value: unknown): OpenCodeGoView {
  const usage = object(object(value).usage)
  return { rolling: meter(usage.rolling, 'OpenCode Go 5 小时额度'),
    weekly: meter(usage.weekly, 'OpenCode Go 每周额度'),
    monthly: meter(usage.monthly, 'OpenCode Go 每月额度') }
}
/** Parse the Console monthly budgets covering the member. */
export function parseBudgets(value: unknown): OpenCodeBudgetView[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('OpenCode Console 预算格式无效')
  return value.map(raw => {
    const row = object(raw)
    const id = row.ruleID, limit = row.limitDollars, spent = row.spentDollars
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('OpenCode Console 预算标识无效')
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0 || limit > 10_000_000) {
      throw new Error('OpenCode Console 预算上限无效')
    }
    if (typeof spent !== 'number' || !Number.isFinite(spent) || spent < 0 || spent > 10_000_000) {
      throw new Error('OpenCode Console 预算已用金额无效')
    }
    const resetsAt = typeof row.resetsAt === 'string' ? Date.parse(row.resetsAt) : Number.NaN
    if (!Number.isFinite(resetsAt)) throw new Error('OpenCode Console 预算重置时间无效')
    const models = Array.isArray(row.models)
      ? row.models.flatMap(item => { const name = object(item).name; return typeof name === 'string' && name ? [name] : [] }) : []
    const vendors = Array.isArray(row.vendors)
      ? row.vendors.flatMap(item => { const name = object(item).name; return typeof name === 'string' && name ? [name] : [] }) : []
    const label = row.coverage === 'all' ? '全部模型' : models.length ? models.join('、') : vendors.length ? vendors.join('、') : '月度预算'
    return { id, label, limit, spent, resetsAt, models }
  })
}
/** Fetch the member's Go allowance through the official usage endpoint. */
export async function fetchGoUsage(server: string, access: string, orgID: string, request: Request, signal?: AbortSignal): Promise<OpenCodeGoView> {
  const answer = await requestJson(request, new URL('/zen/go/v1/usage', server).href,
    { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${access}`, 'x-opencode-org-id': orgID } }, signal)
  if (answer.status === 401) throw new OpenCodeQuotaError('unauthorized', 'OpenCode 登录已失效，请重新登录')
  if (answer.status === 403) throw new OpenCodeQuotaError('not-subscribed', '当前 workspace 未开通 OpenCode Go 订阅')
  if (answer.status !== 200) throw new OpenCodeQuotaError('failed', `官方额度查询失败（HTTP ${answer.status}）`)
  return parseGoUsage(answer.body)
}
/** Fetch the Console monthly budgets; a service account has none, which the Console reports as 403. */
export async function fetchBudgets(server: string, access: string, orgID: string, request: Request, signal?: AbortSignal): Promise<OpenCodeBudgetView[]> {
  const answer = await requestJson(request, `${server}/api/policies/current-budgets`,
    { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${access}`, 'x-org-id': orgID } }, signal)
  if (answer.status === 401) throw new OpenCodeQuotaError('unauthorized', 'OpenCode 登录已失效，请重新登录')
  if (answer.status === 403) return []
  if (answer.status !== 200) throw new OpenCodeQuotaError('failed', `OpenCode Console 预算查询失败（HTTP ${answer.status}）`)
  return parseBudgets(answer.body)
}
const empty = (): OpenCodeUsageView => ({ status: 'unavailable', checkedAt: null, updatedAt: null, go: null,
  budgets: null, error: null, budgetError: null })
export interface UsageLoad {
  updatedAt?: number
  go: OpenCodeGoView
  budgets: OpenCodeBudgetView[] | null
  budgetError?: string | null
}
interface CacheEntry { go: OpenCodeGoView | null; budgets: OpenCodeBudgetView[] | null; updatedAt: number | null }
function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message.slice(0, 300) : '官方额度查询失败，请重试'
}
function meterView(value: unknown): value is OpenCodeMeterView {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.percent === "number" && row.percent >= 0 && row.percent <= 100
    && typeof row.limited === "boolean" && typeof row.resetsAt === "number" && Number.isFinite(row.resetsAt)
}
function goView(value: unknown): value is OpenCodeGoView {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return meterView(row.rolling) && meterView(row.weekly) && meterView(row.monthly)
}
function budgetView(value: unknown): value is OpenCodeBudgetView {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.id === "string" && typeof row.label === "string"
    && typeof row.limit === "number" && row.limit >= 0 && typeof row.spent === "number" && row.spent >= 0
    && typeof row.resetsAt === "number" && Number.isFinite(row.resetsAt)
    && Array.isArray(row.models) && row.models.every(item => typeof item === "string")
}
function cachedEntry(value: unknown): CacheEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  const updatedAt = row.updatedAt
  if (updatedAt !== null && (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt))) return undefined
  const go = row.go ?? null
  if (go !== null && !goView(go)) return undefined
  const budgets = row.budgets ?? null
  if (budgets !== null && (!Array.isArray(budgets) || budgets.length > 100 || !budgets.every(budgetView))) return undefined
  return { go, budgets, updatedAt: (updatedAt ?? null) as number | null }
}
/** Per-account official usage cache: failures retain the last successful allowance. */
export class OpenCodeStatus {
  private views = new Map<string, OpenCodeUsageView>()
  private pending = new Map<string, Promise<void>>()
  private queue: Promise<void> = Promise.resolve()
  constructor(private readonly path?: string) {}
  async open(ids: readonly string[]): Promise<void> {
    if (!this.path) return
    try {
      const info = await lstat(this.path)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4 * 1024 * 1024) throw new Error('OpenCode 额度缓存文件无效')
      const data = object(JSON.parse(await readFile(this.path, 'utf8')))
      if (data.version !== 1) return
      const rows = object(data.accounts)
      for (const id of ids) {
        const entry = cachedEntry(rows[id])
        if (!entry) continue
        this.views.set(id, { status: 'ready', checkedAt: entry.updatedAt, updatedAt: entry.updatedAt, go: entry.go,
          budgets: entry.budgets, error: null, budgetError: null, cached: true })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') process.emitWarning('OpenCode 额度缓存不可读，后台将重新查询。')
    }
  }
  get(id: string): OpenCodeUsageView { return structuredClone(this.views.get(id) ?? empty()) }
  refresh(id: string, load: () => Promise<UsageLoad>): Promise<void> {
    const held = this.pending.get(id)
    if (held) return held
    const previous = this.get(id), now = Date.now()
    this.views.set(id, { ...previous, refreshing: true })
    const work = (async () => {
      try {
        const result = await load()
        this.views.set(id, { status: 'ready', checkedAt: now, updatedAt: result.updatedAt ?? now,
          go: result.go, budgets: result.budgets ?? previous.budgets, error: null,
          budgetError: result.budgetError ?? null, refreshing: false, cached: false })
      } catch (error) {
        this.views.set(id, { ...previous, status: 'failed', checkedAt: now, error: errorText(error), refreshing: false })
        this.save()
        throw error
      }
      this.save()
    })().finally(() => { if (this.pending.get(id) === work) this.pending.delete(id) })
    this.pending.set(id, work)
    return work
  }
  clear(id: string): void { this.views.delete(id); this.save() }
  private save(): void {
    if (!this.path) return
    const path = this.path
    const data = JSON.stringify({ version: 1, accounts: Object.fromEntries([...this.views].map(([id, view]) =>
      [id, { go: view.go, budgets: view.budgets, updatedAt: view.updatedAt }])) })
    this.queue = this.queue.then(async () => {
      await privateDirectory(dirname(path))
      const temporary = `${path}.${randomUUID()}.tmp`
      try { await writeFile(temporary, data, { mode: 0o600, flag: 'wx' }); await rename(temporary, path) }
      finally { await rm(temporary, { force: true }) }
    }).catch(() => { process.emitWarning('OpenCode 额度缓存未能保存；当前结果仍可使用。') })
  }
  async close(): Promise<void> { await Promise.allSettled(this.pending.values()); await this.queue }
}
