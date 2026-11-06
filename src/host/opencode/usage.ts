/** Official OpenCode Go allowance and Console budget queries with last-success caching. */
import { randomUUID } from 'node:crypto'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { OpenCodeBudgetView, OpenCodeGoUnavailable, OpenCodeGoView, OpenCodeMeterView, OpenCodeUsageView } from '../../shared/opencode.js'
import { privateDirectory } from '../private-files.js'
import { object } from '../protocol-values.js'
import { quarantine } from '../recovery.js'
import { requestJson, type Request } from './http.js'
/** A quota query failure the account layer must react to. */
export class OpenCodeQuotaError extends Error {
  constructor(readonly kind: 'unauthorized' | 'failed', message: string) { super(message) }
}
function consoleHeaders(access: string, orgID: string | null): Record<string, string> {
  return { accept: 'application/json', authorization: `Bearer ${access}`,
    ...(orgID === null ? {} : { 'x-org-id': orgID }) }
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
const money = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10_000_000) {
    throw new Error(`OpenCode Console ${field}无效`)
  }
  return value
}
/** Parse the Console monthly budgets covering the member, including scope, coverage and per-model spend. */
export function parseBudgets(value: unknown): OpenCodeBudgetView[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('OpenCode Console 预算格式无效')
  return value.map(raw => {
    const row = object(raw)
    const id = row.ruleID, limit = money(row.limitDollars, '预算上限'), spent = money(row.spentDollars, '预算已用金额')
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('OpenCode Console 预算标识无效')
    const resetsAt = typeof row.resetsAt === 'string' ? Date.parse(row.resetsAt) : Number.NaN
    if (!Number.isFinite(resetsAt)) throw new Error('OpenCode Console 预算重置时间无效')
    const models: string[] = [], modelSpend: OpenCodeBudgetView['modelSpend'] = []
    if (row.models !== undefined && !Array.isArray(row.models)) throw new Error('OpenCode Console 预算模型列表无效')
    for (const item of Array.isArray(row.models) ? row.models : []) {
      const model = object(item)
      const providerID = model.providerID, modelID = model.modelID, name = model.name
      if (typeof providerID !== 'string' || !providerID || typeof modelID !== 'string' || !modelID
        || typeof name !== 'string' || !name) throw new Error('OpenCode Console 预算模型无效')
      models.push(name)
      modelSpend.push({ providerID, modelID, name,
        spent: model.spentDollars === undefined ? null : money(model.spentDollars, '预算模型花费') })
    }
    const vendors: string[] = [], vendorIDs: string[] = []
    if (row.vendors !== undefined && !Array.isArray(row.vendors)) throw new Error('OpenCode Console 预算厂商列表无效')
    for (const item of Array.isArray(row.vendors) ? row.vendors : []) {
      const vendor = object(item), name = vendor.name, vendorID = vendor.id
      if (typeof name !== 'string' || !name || typeof vendorID !== 'string' || !vendorID) {
        throw new Error('OpenCode Console 预算厂商无效')
      }
      vendors.push(name); vendorIDs.push(vendorID)
    }
    const scope = row.scope === undefined ? 'each' : row.scope
    const per = row.per === undefined ? 'set' : row.per
    const coverage = row.coverage === undefined ? models.length ? 'models' : 'all' : row.coverage
    if (scope !== 'each' && scope !== 'combined') throw new Error('OpenCode Console 预算范围无效')
    if (per !== 'set' && per !== 'model') throw new Error('OpenCode Console 预算计量方式无效')
    if (coverage !== 'all' && coverage !== 'models') throw new Error('OpenCode Console 预算覆盖范围无效')
    const inputPriceAtLeast = row.inputPriceAtLeast === undefined ? null : money(row.inputPriceAtLeast, '预算起始输入价')
    const label = coverage === 'all' ? '全部模型' : models.length ? models.join('、') : vendors.length ? vendors.join('、') : '月度预算'
    return { id, label, limit, spent, resetsAt, models, scope, per, coverage, vendors, vendorIDs,
      inputPriceAtLeast, picked: row.picked === true, shared: row.shared === true, modelSpend }
  })
}
/** Fetch the member's Go allowance; a workspace the member does not subscribe to Go in has none. */
export async function fetchGoUsage(server: string, access: string, orgID: string, request: Request, signal?: AbortSignal): Promise<OpenCodeGoView | null> {
  const answer = await requestJson(request, new URL('/zen/go/v1/usage', server).href,
    { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${access}`, 'x-opencode-org-id': orgID } }, signal)
  if (answer.status === 401) throw new OpenCodeQuotaError('unauthorized', 'OpenCode 登录已失效，请重新登录')
  // Matches the official client: 403 means "no Go subscription", which is a normal state, not a query failure.
  if (answer.status === 403) return null
  if (answer.status !== 200) throw new OpenCodeQuotaError('failed', `官方额度查询失败（HTTP ${answer.status}）`)
  return parseGoUsage(answer.body)
}
/** Fetch the Console monthly budgets; a service account has none, which the Console reports as 403. */
export async function fetchBudgets(server: string, access: string, orgID: string | null, request: Request, signal?: AbortSignal): Promise<OpenCodeBudgetView[]> {
  const answer = await requestJson(request, `${server}/api/policies/current-budgets`,
    { method: 'GET', headers: consoleHeaders(access, orgID) }, signal)
  if (answer.status === 401) throw new OpenCodeQuotaError('unauthorized', 'OpenCode 登录已失效，请重新登录')
  if (answer.status === 403) return []
  if (answer.status !== 200) throw new OpenCodeQuotaError('failed', `OpenCode Console 预算查询失败（HTTP ${answer.status}）`)
  return parseBudgets(answer.body)
}
const empty = (): OpenCodeUsageView => ({ status: 'unavailable', checkedAt: null, updatedAt: null, go: null,
  goUnavailable: null, budgets: null, error: null, budgetError: null })
export interface UsageLoad {
  updatedAt?: number
  go: OpenCodeGoView | null
  goUnavailable?: OpenCodeGoUnavailable | null
  budgets: OpenCodeBudgetView[] | null
  budgetError?: string | null
}
interface CacheEntry {
  go: OpenCodeGoView | null
  goUnavailable: OpenCodeGoUnavailable | null
  budgets: OpenCodeBudgetView[] | null
  updatedAt: number | null
}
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
    && (row.scope === "each" || row.scope === "combined") && (row.per === "set" || row.per === "model")
    && (row.coverage === "all" || row.coverage === "models")
    && Array.isArray(row.vendors) && row.vendors.every(item => typeof item === "string")
    && Array.isArray(row.vendorIDs) && row.vendorIDs.every(item => typeof item === "string")
    && (row.inputPriceAtLeast === null || typeof row.inputPriceAtLeast === "number")
    && typeof row.picked === "boolean" && typeof row.shared === "boolean"
    && Array.isArray(row.modelSpend) && row.modelSpend.every(item => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return false
      const model = item as Record<string, unknown>
      return typeof model.providerID === "string" && typeof model.modelID === "string"
        && typeof model.name === "string" && (model.spent === null || typeof model.spent === "number")
    })
}
function unavailableView(value: unknown): OpenCodeGoUnavailable | null {
  return value === 'not-subscribed' || value === 'no-workspace' ? value : null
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
  return { go, goUnavailable: unavailableView(row.goUnavailable), budgets,
    updatedAt: (updatedAt ?? null) as number | null }
}
/** Per-account official usage cache: failures keep the last success, stale results are dropped. */
export class OpenCodeStatus {
  private readonly views = new Map<string, OpenCodeUsageView>()
  private readonly pending = new Map<string, { epoch: number; work: Promise<void> }>()
  private readonly epochs = new Map<string, number>()
  private queue: Promise<void> = Promise.resolve()
  constructor(private readonly path?: string) {}
  async open(ids: readonly string[]): Promise<void> {
    if (!this.path) return
    const path = this.path
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4 * 1024 * 1024) throw new Error('OpenCode 额度缓存文件无效')
      const data = object(JSON.parse(await readFile(path, 'utf8')))
      if (data.version !== 1) return
      const rows = object(data.accounts)
      for (const id of ids) {
        const entry = cachedEntry(rows[id])
        // A cache entry without any observed data would present an empty "ready" state after restart.
        if (!entry || entry.go === null && entry.budgets === null && entry.goUnavailable === null) continue
        this.views.set(id, { status: 'ready', checkedAt: entry.updatedAt, updatedAt: entry.updatedAt, go: entry.go,
          goUnavailable: entry.goUnavailable, budgets: entry.budgets, error: null, budgetError: null, cached: true })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') await quarantine(path, error)
    }
  }
  get(id: string): OpenCodeUsageView { return structuredClone(this.views.get(id) ?? empty()) }
  refresh(id: string, load: () => Promise<UsageLoad>): Promise<void> {
    const epoch = this.epochs.get(id) ?? 0
    const held = this.pending.get(id)
    if (held && held.epoch === epoch) return held.work
    const previous = this.get(id), now = Date.now()
    this.views.set(id, { ...previous, refreshing: true })
    const work = (async () => {
      try {
        const result = await load()
        if ((this.epochs.get(id) ?? 0) !== epoch) return
        this.views.set(id, { status: 'ready', checkedAt: now, updatedAt: result.updatedAt ?? now,
          go: result.go, goUnavailable: result.goUnavailable ?? null,
          budgets: result.budgets ?? previous.budgets, error: null,
          budgetError: result.budgetError ?? null, refreshing: false, cached: false })
      } catch (error) {
        if ((this.epochs.get(id) ?? 0) !== epoch) return
        this.views.set(id, { ...previous, status: 'failed', checkedAt: now, error: errorText(error), refreshing: false })
        this.save()
        throw error
      }
      this.save()
    })().finally(() => {
      const current = this.pending.get(id)
      if (current?.work === work) this.pending.delete(id)
    })
    this.pending.set(id, { epoch, work })
    return work
  }
  /** Drop the cached allowance and invalidate any in-flight query for the account. */
  clear(id: string): void {
    this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1)
    this.views.delete(id)
    this.save()
  }
  private save(): void {
    if (!this.path) return
    const path = this.path
    const data = JSON.stringify({ version: 1, accounts: Object.fromEntries([...this.views].map(([id, view]) =>
      [id, { go: view.go, goUnavailable: view.goUnavailable ?? null, budgets: view.budgets, updatedAt: view.updatedAt }])) })
    this.queue = this.queue.then(async () => {
      await privateDirectory(dirname(path))
      const temporary = `${path}.${randomUUID()}.tmp`
      try { await writeFile(temporary, data, { mode: 0o600, flag: 'wx' }); await rename(temporary, path) }
      finally { await rm(temporary, { force: true }) }
    }).catch(() => { process.emitWarning('OpenCode 额度缓存未能保存；当前结果仍可使用。') })
  }
  async close(): Promise<void> {
    await Promise.allSettled([...this.pending.values()].map(entry => entry.work))
    await this.queue
  }
}
