/** Own OpenCode Go accounts, official device sign-in, catalog and allowance refresh. */
import { join } from 'node:path'
import type { Config } from '../../config.js'
import type { OpenCodeAccountView, OpenCodeLoginView, OpenCodeModel, OpenCodeSnapshot } from '../../shared/opencode.js'
import { accountId, label } from '../private-files.js'
import { availableGoModels, fetchAccountProviders, OpenCodeConfigError } from './account-config.js'
import { fetchCatalog } from './catalog.js'
import type { Request } from './http.js'
import { consoleServer, OpenCodeAuthError, refreshTokens, signedIdentity, startDevice, waitForDevice,
  type DeviceAuthorization, type OpenCodeTokens } from './login.js'
import type { OpenCodeGrant, OpenCodeSecrets } from './secrets.js'
import { OpenCodeStore } from './store.js'
import { fetchBudgets, fetchGoUsage, OpenCodeQuotaError, OpenCodeStatus, type UsageLoad } from './usage.js'
export interface OpenCodeCapture {
  id: string
  label: string
  orgName: string
  token: string
  orgID: string
  signal: AbortSignal
}
export interface OpenCodeManagerOptions {
  secrets: OpenCodeSecrets
  request?: Request
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  changed?: () => void
}
interface ActiveLogin {
  view: OpenCodeLoginView
  authorization: DeviceAuthorization
  controller: AbortController
}
interface CapturedGrant {
  token: string
  refresh: string
  expires: number
  orgID: string
  orgName: string
}
const message = (error: unknown): string => error instanceof Error && error.message ? error.message.slice(0, 300) : 'OpenCode 操作失败'
const capturable = (grant: OpenCodeGrant): CapturedGrant => ({ token: grant.access, refresh: grant.refresh,
  expires: grant.expires, orgID: grant.orgID, orgName: grant.orgName })
export class OpenCodeManager {
  readonly store: OpenCodeStore
  private readonly status: OpenCodeStatus
  private readonly secrets: OpenCodeSecrets
  private readonly request: Request
  private readonly now: () => number
  private readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly changedBy: () => void
  private readonly server: string
  private readonly clientId: string
  private readonly catalog = { models: [] as OpenCodeModel[], error: null as string | null, fetchedAt: 0 }
  private catalogTask: Promise<void> | undefined
  private readonly logins = new Map<string, ActiveLogin>()
  private readonly refreshing = new Set<string>()
  private readonly lifetimes = new Map<string, AbortController>()
  private readonly availability = new Map<string, { ids: string[] | null; error: string | null; fetchedAt: number }>()
  private readonly availabilityTasks = new Map<string, Promise<void>>()
  private timer: ReturnType<typeof setInterval> | undefined
  private closed = false
  constructor(private readonly config: Config, options: OpenCodeManagerOptions) {
    this.store = new OpenCodeStore(join(config.dataDirectory, 'opencode'))
    this.status = new OpenCodeStatus(join(config.dataDirectory, 'opencode', 'usage.json'))
    this.secrets = options.secrets
    this.request = options.request ?? fetch
    this.now = options.now ?? Date.now
    this.sleep = options.sleep
    this.changedBy = options.changed ?? (() => undefined)
    this.server = consoleServer(config.opencodeServer)
    this.clientId = config.opencodeClientId
  }
  async open(): Promise<void> {
    await this.store.open()
    await this.status.open(this.store.snapshot().accounts.filter(account => account.status === 'signed-in').map(account => account.id))
    this.timer = setInterval(() => this.poll(), Math.min(60, this.config.opencodeRefreshSeconds) * 1000)
    this.timer.unref()
    void this.refreshCatalog().catch(() => undefined)
    const active = this.activeAccount()
    if (active?.status === 'signed-in') void this.refreshAvailability(active.id).catch(() => undefined)
  }
  poll(): void {
    if (this.closed) return
    for (const account of this.store.snapshot().accounts) {
      if (account.status !== 'signed-in' || this.refreshing.has(account.id) || this.logins.has(account.id)) continue
      const checked = this.status.get(account.id).checkedAt ?? 0
      if (this.now() - checked < this.config.opencodeRefreshSeconds * 1000) continue
      void this.refreshUsage(account.id).catch(() => undefined)
    }
  }
  activeAccount(): OpenCodeAccountView | null {
    const snapshot = this.store.snapshot(), id = snapshot.activeAccountId
    return id === null ? null : snapshot.accounts.find(account => account.id === id) ?? null
  }
  snapshot(): OpenCodeSnapshot {
    const current = this.store.snapshot()
    const usage: OpenCodeSnapshot['usage'] = {}
    const accounts = current.accounts.map(account => {
      usage[account.id] = this.status.get(account.id)
      return { ...account, login: this.logins.get(account.id)?.view ?? null }
    })
    const visible = this.visibleModels()
    return { accounts, activeAccountId: current.activeAccountId, provider: this.config.opencodeProvider,
      models: visible.models, modelsState: visible.state,
      modelsError: visible.error ?? (visible.state === 'ready' ? this.catalog.error : null), usage }
  }
  async create(name: unknown): Promise<void> {
    await this.store.create(name, this.config.maxAccounts)
    this.changed()
  }
  async rename(id: string, name: unknown): Promise<void> {
    id = accountId(id)
    await this.store.edit(id, account => { account.label = label(name) })
    this.changed()
  }
  async select(id: string): Promise<void> {
    id = accountId(id)
    if (this.store.get(id).status !== 'signed-in') throw new Error('请先登录该 OpenCode 账号')
    await this.store.update(draft => { draft.activeAccountId = id })
    this.changed()
  }
  async login(id: string): Promise<void> {
    id = accountId(id)
    if (this.logins.has(id)) throw new Error('OpenCode 登录进行中，请完成或取消')
    if (this.store.get(id).status === 'signed-in') throw new Error('请先退出当前 OpenCode 账号')
    await this.store.edit(id, account => { account.status = 'pending'; account.error = null })
    let authorization: DeviceAuthorization
    try { authorization = await startDevice(this.server, this.clientId, this.request, this.now) }
    catch (error) {
      await this.store.edit(id, account => { account.status = 'error'; account.error = message(error) })
      this.changed()
      throw new Error(message(error))
    }
    const controller = new AbortController()
    this.logins.set(id, { authorization, controller, view: { userCode: authorization.userCode,
      url: authorization.url, expiresAt: authorization.expiresAt } })
    this.changed()
    void this.completeLogin(id, authorization, controller.signal)
  }
  private async completeLogin(id: string, authorization: DeviceAuthorization, signal: AbortSignal): Promise<void> {
    try {
      const tokens = await waitForDevice(this.server, this.clientId, authorization, this.request,
        { now: this.now, ...(this.sleep ? { sleep: this.sleep } : {}) }, signal)
      const identity = await signedIdentity(this.server, tokens.access, tokens.orgID, this.request, signal)
      await this.secrets.write(id, { server: this.server, access: tokens.access, refresh: tokens.refresh,
        expires: tokens.expires, orgID: identity.orgID, orgName: identity.orgName, email: identity.email })
      this.logins.delete(id)
      await this.store.edit(id, account => {
        account.status = 'signed-in'; account.email = identity.email; account.orgName = identity.orgName; account.error = null
      })
      await this.store.update(draft => { draft.activeAccountId ??= id })
      this.changed()
      void this.refreshCatalog(true).catch(() => undefined)
      await this.refreshAvailability(id, true).catch(() => undefined)
      await this.refreshUsage(id).catch(() => undefined)
    } catch (error) {
      if (!this.logins.has(id)) return
      this.logins.delete(id)
      const text = message(error), signedOut = error instanceof OpenCodeAuthError && error.kind === 'signed-out'
      await this.store.edit(id, account => {
        if (account.status !== 'pending') return
        account.status = signedOut ? 'signed-out' : 'error'
        account.error = text
      }).catch(() => undefined)
      this.changed()
    }
  }
  async cancel(id: string): Promise<void> {
    id = accountId(id)
    const login = this.logins.get(id)
    if (!login) return
    login.controller.abort()
    this.logins.delete(id)
    await this.store.edit(id, account => { account.status = 'signed-out'; account.error = null })
    this.changed()
  }
  async logout(id: string): Promise<void> {
    id = accountId(id)
    this.logins.get(id)?.controller.abort()
    this.logins.delete(id)
    try { await this.secrets.delete(id) } catch { throw new Error('无法清除 OpenCode 登录凭据，请重试') }
    this.status.clear(id)
    this.availability.delete(id)
    this.availabilityTasks.delete(id)
    this.lifetimes.get(id)?.abort()
    this.lifetimes.delete(id)
    await this.store.edit(id, account => {
      account.status = 'signed-out'; account.email = null; account.orgName = null; account.error = null
    })
    await this.store.update(draft => { if (draft.activeAccountId === id) draft.activeAccountId = null })
    this.changed()
  }
  async remove(id: string): Promise<void> {
    await this.logout(id)
    await this.store.remove(id)
    this.changed()
  }
  private lifetime(id: string): AbortSignal {
    let controller = this.lifetimes.get(id)
    if (!controller) { controller = new AbortController(); this.lifetimes.set(id, controller) }
    return controller.signal
  }
  private async readGrant(id: string): Promise<CapturedGrant> {
    const grant = await this.secrets.read(id)
    if (!grant) throw new OpenCodeAuthError('signed-out', 'OpenCode 账号需要重新登录')
    if (grant.expires > this.now() + 60_000) return capturable(grant)
    return this.rotate(id, grant)
  }
  private async rotate(id: string, grant: OpenCodeGrant): Promise<CapturedGrant> {
    let tokens: OpenCodeTokens
    try { tokens = await refreshTokens(this.server, this.clientId, grant.refresh, this.request, { now: this.now }) }
    catch (error) {
      if (error instanceof OpenCodeAuthError && error.kind === 'signed-out') await this.signOut(id, error.message)
      throw error
    }
    const next: OpenCodeGrant = { ...grant, access: tokens.access, refresh: tokens.refresh,
      expires: tokens.expires, orgID: tokens.orgID ?? grant.orgID }
    await this.secrets.write(id, next)
    return capturable(next)
  }
  async capture(): Promise<OpenCodeCapture> {
    const account = this.activeAccount()
    if (!account) throw new Error('请在 OpenCode 账号面板登录并选择一个账号')
    if (account.status !== 'signed-in') throw new Error('当前 OpenCode 账号需要重新登录')
    const grant = await this.readGrant(account.id)
    return { id: account.id, label: account.label, orgName: account.orgName ?? '', token: grant.token,
      orgID: grant.orgID, signal: this.lifetime(account.id) }
  }
  private async signOut(id: string, text: string): Promise<void> {
    this.lifetimes.get(id)?.abort()
    this.lifetimes.delete(id)
    this.logins.get(id)?.controller.abort()
    this.logins.delete(id)
    await this.secrets.delete(id).catch(() => undefined)
    this.status.clear(id)
    this.availability.delete(id)
    this.availabilityTasks.delete(id)
    await this.store.edit(id, account => {
      account.status = 'signed-out'; account.email = null; account.orgName = null; account.error = text
    }).catch(() => undefined)
    await this.store.update(draft => { if (draft.activeAccountId === id) draft.activeAccountId = null }).catch(() => undefined)
    this.changed()
  }
  async refreshUsage(id: string): Promise<void> {
    id = accountId(id)
    if (this.closed) return
    const account = this.store.get(id)
    if (account.status !== 'signed-in') throw new Error('请先登录该 OpenCode 账号')
    if (this.refreshing.has(id)) return
    this.refreshing.add(id)
    try {
      await this.status.refresh(id, () => this.loadUsage(id))
      await this.refreshAvailability(id).catch(() => undefined)
    } catch (error) {
      if (error instanceof OpenCodeAuthError && error.kind === 'signed-out') await this.signOut(id, error.message)
    } finally { this.refreshing.delete(id) }
  }
  private async loadUsage(id: string): Promise<UsageLoad> {
    let grant = await this.readGrant(id)
    let go
    try { go = await fetchGoUsage(this.server, grant.token, grant.orgID, this.request) }
    catch (error) {
      if (!(error instanceof OpenCodeQuotaError) || error.kind !== 'unauthorized') throw error
      const stored = await this.secrets.read(id)
      if (!stored) throw new OpenCodeAuthError('signed-out', 'OpenCode 账号需要重新登录')
      grant = await this.rotate(id, stored)
      go = await fetchGoUsage(this.server, grant.token, grant.orgID, this.request)
    }
    let budgets = null, budgetError: string | null = null
    try { budgets = await fetchBudgets(this.server, grant.token, grant.orgID, this.request) }
    catch (error) { budgetError = message(error) }
    return { go, budgets, budgetError }
  }
  async refreshAll(): Promise<void> {
    const signedIn = this.store.snapshot().accounts.filter(account => account.status === 'signed-in')
    await Promise.allSettled(signedIn.map(account => this.refreshUsage(account.id)))
  }
  async refreshCatalog(force = false): Promise<void> {
    if (this.catalogTask) return this.catalogTask
    if (!force && this.catalog.models.length > 0
      && this.now() - this.catalog.fetchedAt < this.config.opencodeModelCacheSeconds * 1000) return
    const work = (async () => {
      try {
        const models = await fetchCatalog(this.server, this.config.opencodeIncludeFreeModels, this.request)
        this.catalog.models = models; this.catalog.error = null; this.catalog.fetchedAt = this.now()
      } catch (error) { this.catalog.error = message(error) }
      this.changed()
    })().finally(() => { if (this.catalogTask === work) this.catalogTask = undefined })
    this.catalogTask = work
    return work
  }
  async models(): Promise<OpenCodeModel[]> {
    const active = this.activeAccount()
    if (active?.status === 'signed-in') {
      await this.refreshCatalog().catch(() => undefined)
      await this.refreshAvailability(active.id).catch(() => undefined)
    }
    return this.visibleModels().models
  }
  private async refreshAvailability(id: string, force = false): Promise<void> {
    const held = this.availabilityTasks.get(id)
    if (held) return held
    const current = this.availability.get(id)
    if (!force && current !== undefined
      && this.now() - current.fetchedAt < this.config.opencodeModelCacheSeconds * 1000) return
    let work: Promise<void> | undefined
    work = (async () => {
      try {
        const grant = await this.readGrant(id)
        const available = availableGoModels(await fetchAccountProviders(this.server, grant.token, grant.orgID, this.request))
        const error = available.denied ? '当前 OpenCode workspace 策略禁止使用 OpenCode Go'
          : available.ids !== null && available.ids.length === 0
            ? '当前 OpenCode 账号在 Console 中没有可用的 Go 模型，请确认订阅与 workspace 策略' : null
        this.availability.set(id, { ids: available.ids, error, fetchedAt: this.now() })
        void this.refreshCatalog().catch(() => undefined)
      } catch (failure) {
        this.availability.set(id, { ids: [], error: message(failure), fetchedAt: this.now() })
        if (failure instanceof OpenCodeConfigError && failure.kind === 'signed-out') await this.signOut(id, failure.message)
        throw failure
      } finally {
        if (this.availabilityTasks.get(id) === work) this.availabilityTasks.delete(id)
      }
    })()
    this.availabilityTasks.set(id, work!)
    this.changed()
    return work!
  }
  private visibleModels(): { models: OpenCodeModel[]; state: 'signed-out' | 'loading' | 'ready' | 'failed'; error: string | null } {
    const active = this.activeAccount()
    if (!active || active.status !== 'signed-in') return { models: [], state: 'signed-out', error: null }
    const entry = this.availability.get(active.id)
    if (entry === undefined) {
      void this.refreshAvailability(active.id).catch(() => undefined)
      return { models: [], state: 'loading', error: null }
    }
    if (entry.error !== null) return { models: [], state: 'failed', error: entry.error }
    if (this.catalog.models.length === 0) {
      if (this.catalog.error !== null) return { models: [], state: 'failed', error: this.catalog.error }
      void this.refreshCatalog().catch(() => undefined)
      return { models: [], state: 'loading', error: null }
    }
    const models = entry.ids === null ? this.catalog.models : this.catalog.models.filter(model => entry.ids!.includes(model.id))
    return { models, state: 'ready', error: null }
  }
  async close(): Promise<void> {
    this.closed = true
    clearInterval(this.timer)
    for (const login of this.logins.values()) login.controller.abort()
    this.logins.clear()
    for (const controller of this.lifetimes.values()) controller.abort()
    this.lifetimes.clear()
    await this.store.drain()
    await this.status.close()
  }
  private changed(): void { this.changedBy() }
}
