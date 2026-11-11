/** Own OpenCode Go accounts, official device sign-in, catalog and allowance refresh. */
import { join } from 'node:path'
import type { Config } from '../../config.js'
import type { OpenCodeAccountView, OpenCodeLoginView, OpenCodeModel, OpenCodeSnapshot } from '../../shared/opencode.js'
import { accountId, label } from '../private-files.js'
import { PublicError } from '../public-error.js'
import { AccountQueue } from '../sequencer.js'
import { fetchCatalog } from './catalog.js'
import { GrantKeeper, type CapturedGrant } from './grant.js'
import { OpenCodeAvailability } from './availability.js'
import type { OpenCodeConsoleModel } from './account-config.js'
import type { Request } from './http.js'
import { consoleServer, OpenCodeAuthError, signedIdentity, startDevice, waitForDevice,
  type DeviceAuthorization } from './login.js'
import type { OpenCodeSecrets } from './secrets.js'
import { OpenCodeStore } from './store.js'
import { fetchBudgets, fetchGoUsage, OpenCodeQuotaError, OpenCodeStatus, type UsageLoad } from './usage.js'
export interface OpenCodeCapture {
  id: string
  label: string
  orgName: string
  token: string
  orgID: string | null
  signal: AbortSignal
}
export interface OpenCodeManagerOptions {
  secrets: OpenCodeSecrets
  request?: Request
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  changed?: () => void
  /** Combined deadline of one budgets + Go allowance refresh; the official Console client uses 15s. */
  usageTimeoutMs?: number
}
interface ActiveLogin {
  view: OpenCodeLoginView
  authorization: DeviceAuthorization
  controller: AbortController
}
const message = (error: unknown): string => error instanceof Error && error.message ? error.message.slice(0, 300) : 'OpenCode 操作失败'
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
  private readonly grants: GrantKeeper
  private readonly availability: OpenCodeAvailability
  private readonly usageTimeoutMs: number
  private readonly consoleModels = new Map<string, Record<string, OpenCodeConsoleModel>>()
  private readonly queue = new AccountQueue()
  private readonly catalog = { models: [] as OpenCodeModel[], error: null as string | null, fetchedAt: 0 }
  private catalogTask: Promise<void> | undefined
  private readonly logins = new Map<string, ActiveLogin>()
  private readonly refreshing = new Set<string>()
  private readonly lifetimes = new Map<string, AbortController>()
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
    this.usageTimeoutMs = options.usageTimeoutMs ?? 15_000
    this.grants = new GrantKeeper(this.server, this.clientId, this.secrets, this.request, this.now,
      (id, text) => this.signOut(id, text))
    this.availability = new OpenCodeAvailability(this.grants, this.request, this.now, config.opencodeModelCacheSeconds,
      () => this.catalog, () => { void this.refreshCatalog().catch(() => undefined) },
      (id, text) => this.signOut(id, text), this.changedBy,
      (id, values) => { this.consoleModels.set(id, values) })
  }
  private assertOpen(): void { if (this.closed) throw new Error('OpenCode 插件已关闭') }
  private sequence<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.assertOpen()
    return this.queue.run(id, () => work())
  }
  async open(): Promise<void> {
    await this.store.open()
    await this.status.open(this.store.snapshot().accounts.filter(account => account.status === 'signed-in').map(account => account.id))
    this.timer = setInterval(() => this.poll(), Math.min(60, this.config.opencodeRefreshSeconds) * 1000)
    this.timer.unref()
    void this.refreshCatalog().catch(() => undefined)
    const active = this.activeAccount()
    if (active?.status === 'signed-in') void this.availability.refresh(active.id).catch(() => undefined)
  }
  poll(): void {
    if (this.closed) return
    for (const account of this.store.snapshot().accounts) {
      if (account.paused || account.status !== 'signed-in' || this.refreshing.has(account.id) || this.logins.has(account.id)) continue
      const checked = this.status.get(account.id).checkedAt ?? 0
      if (this.now() - checked < this.config.opencodeRefreshSeconds * 1000) continue
      void this.refreshUsage(account.id).catch(() => undefined)
    }
  }
  activeAccount(): OpenCodeAccountView | null {
    const snapshot = this.store.snapshot(), id = snapshot.activeAccountId
    const current = id === null ? null : snapshot.accounts.find(account => account.id === id) ?? null
    if (!current) return null
    if (current.status === 'signed-in' && !current.paused) return current
    return current.paused ? snapshot.accounts.find(account => account.id !== current.id && account.status === 'signed-in' && !account.paused) ?? null : null
  }
  async pause(id: string, paused: unknown): Promise<void> {
    if (typeof paused !== 'boolean') throw new PublicError('暂停状态无效')
    this.assertOpen(); id = accountId(id)
    await this.sequence(id, async () => {
      const account = this.store.get(id)
      if (account.status !== 'signed-in' && account.status !== 'signed-out' && account.status !== 'error') throw new PublicError('当前账号不能暂停')
      await this.store.edit(id, value => { value.paused = paused })
      if (paused) { this.lifetimes.get(id)?.abort(); this.lifetimes.delete(id); this.availability.invalidate(id) }
      const snapshot = this.store.snapshot()
      if (paused && snapshot.activeAccountId === id) {
        const next = snapshot.accounts.find(value => value.id !== id && value.status === 'signed-in' && !value.paused)
        await this.store.update(draft => { draft.activeAccountId = next?.id ?? null })
      } else if (!paused && !snapshot.activeAccountId) {
        await this.store.update(draft => { draft.activeAccountId = id })
      }
      this.changed()
    })
  }
  snapshot(): OpenCodeSnapshot {
    const current = this.store.snapshot()
    const usage: OpenCodeSnapshot['usage'] = {}
    const accounts = current.accounts.map(account => {
      usage[account.id] = this.status.get(account.id)
      return { ...account, login: this.logins.get(account.id)?.view ?? null }
    })
    const active = this.activeAccount(), visible = this.availability.view(active)
    return { accounts, activeAccountId: current.activeAccountId, provider: this.config.opencodeProvider,
      models: visible.models, modelsState: visible.state,
      modelsError: visible.error ?? (visible.state === 'ready' ? this.catalog.error : null),
      modelsErrorURL: visible.errorURL,
      usageURL: active?.status === 'signed-in' && active.orgID
        ? `${this.server}/${encodeURIComponent(active.orgID)}/activity/overview` : null,
      usage }
  }
  async create(name: unknown): Promise<void> {
    this.assertOpen()
    await this.store.create(name, this.config.maxAccounts)
    this.changed()
  }
  async rename(id: string, name: unknown): Promise<void> {
    this.assertOpen()
    id = accountId(id)
    await this.sequence(id, async () => {
      await this.store.edit(id, account => { account.label = label(name) })
      this.changed()
    })
  }
  async select(id: string): Promise<void> {
    this.assertOpen()
    id = accountId(id)
    await this.sequence(id, async () => {
      if (this.store.get(id).status !== 'signed-in') throw new PublicError('请先登录该 OpenCode 账号')
      if (this.store.get(id).paused) throw new PublicError('该账号已暂停使用，请先恢复')
      await this.store.update(draft => { draft.activeAccountId = id })
      this.changed()
    })
  }
  async login(id: string): Promise<void> {
    this.assertOpen()
    id = accountId(id)
    const started = await this.sequence(id, async () => {
      if (this.logins.has(id)) throw new PublicError('OpenCode 登录进行中，请完成或取消')
      if (this.store.get(id).status === 'signed-in') throw new PublicError('请先退出当前 OpenCode 账号')
      await this.store.edit(id, account => { account.status = 'pending'; account.error = null })
      let authorization: DeviceAuthorization
      try { authorization = await startDevice(this.server, this.clientId, this.request, this.now) }
      catch (error) {
        await this.store.edit(id, account => { account.status = 'error'; account.error = message(error) })
        this.changed()
        throw new PublicError(message(error))
      }
      const controller = new AbortController()
      this.logins.set(id, { authorization, controller, view: { userCode: authorization.userCode,
        url: authorization.url, expiresAt: authorization.expiresAt } })
      this.changed()
      return { authorization, signal: controller.signal }
    })
    void this.completeLogin(id, started.authorization, started.signal)
  }
  /** A continuation is live only while its own registration and abort signal are current. */
  private liveLogin(id: string, signal: AbortSignal): boolean {
    const login = this.logins.get(id)
    return !this.closed && !signal.aborted && login !== undefined && login.controller.signal === signal
  }
  private async completeLogin(id: string, authorization: DeviceAuthorization, signal: AbortSignal): Promise<void> {
    let tokens
    try {
      tokens = await waitForDevice(this.server, this.clientId, authorization, this.request,
        { now: this.now, ...(this.sleep ? { sleep: this.sleep } : {}) }, signal)
      if (!this.liveLogin(id, signal)) return
    } catch (error) {
      if (this.liveLogin(id, signal)) await this.failLogin(id, error)
      return
    }
    const access = tokens.access, refresh = tokens.refresh, expires = tokens.expires, orgID = tokens.orgID
    let identity
    try {
      identity = await signedIdentity(this.server, access, orgID, this.request, signal)
      if (!this.liveLogin(id, signal)) return
    } catch (error) {
      if (this.liveLogin(id, signal)) await this.failLogin(id, error)
      return
    }
    const committed = await this.sequence(id, async () => {
      if (!this.liveLogin(id, signal)) return false
      await this.secrets.write(id, { server: this.server, access, refresh, expires, orgID: identity.orgID,
        orgName: identity.orgName, email: identity.email })
      this.logins.delete(id)
      await this.store.edit(id, account => {
        account.status = 'signed-in'; account.email = identity.email; account.orgID = identity.orgID
        account.orgName = identity.orgName; account.error = null
      })
      await this.store.update(draft => { draft.activeAccountId ??= id })
      return true
    }).catch(async error => { await this.failLogin(id, error).catch(() => undefined); return false })
    if (!committed) return
    this.changed()
    void this.refreshCatalog(true).catch(() => undefined)
    await this.availability.refresh(id, true).catch(() => undefined)
    this.refreshUsage(id).catch(() => undefined)
  }
  private async failLogin(id: string, error: unknown): Promise<void> {
    this.logins.delete(id)
    const text = message(error), signedOut = error instanceof OpenCodeAuthError && error.kind === 'signed-out'
    await this.store.edit(id, account => {
      if (account.status !== 'pending') return
      account.status = signedOut ? 'signed-out' : 'error'
      account.error = text
    }).catch(() => undefined)
    this.changed()
  }
  /** Abort and forget the current login attempt, invalidating its continuation. */
  private endLogin(id: string): void {
    const login = this.logins.get(id)
    login?.controller.abort()
    this.logins.delete(id)
  }
  async cancel(id: string): Promise<void> {
    this.assertOpen()
    id = accountId(id)
    await this.sequence(id, async () => {
      if (!this.logins.has(id)) return
      this.endLogin(id)
      await this.store.edit(id, account => { account.status = 'signed-out'; account.error = null })
      this.changed()
    })
  }
  async logout(id: string): Promise<void> {
    this.assertOpen()
    id = accountId(id)
    await this.sequence(id, async () => {
      this.endLogin(id)
      try { await this.secrets.delete(id) } catch { throw new PublicError('无法清除 OpenCode 登录凭据，请重试') }
      this.status.clear(id)
      this.availability.invalidate(id)
      this.lifetimes.get(id)?.abort()
      this.lifetimes.delete(id)
      this.consoleModels.delete(id)
      await this.store.edit(id, account => {
        account.status = 'signed-out'; account.email = null; account.orgID = null; account.orgName = null; account.error = null
      })
      await this.store.update(draft => { if (draft.activeAccountId === id) draft.activeAccountId = null })
      this.changed()
    })
  }
  async remove(id: string): Promise<void> {
    this.assertOpen()
    id = accountId(id)
    await this.sequence(id, async () => {
      this.endLogin(id)
      try { await this.secrets.delete(id) } catch { throw new PublicError('无法清除 OpenCode 登录凭据，请重试') }
      this.status.clear(id)
      this.availability.invalidate(id)
      this.lifetimes.get(id)?.abort()
      this.lifetimes.delete(id)
      this.consoleModels.delete(id)
      await this.store.remove(id)
      this.changed()
    })
  }
  /** Console request defaults for the active account's model, including named variants. */
  consoleModelOverlay(modelId: string): OpenCodeConsoleModel | undefined {
    const active = this.store.snapshot().activeAccountId
    return active === null ? undefined : this.consoleModels.get(active)?.[modelId]
  }
  private lifetime(id: string): AbortSignal {
    let controller = this.lifetimes.get(id)
    if (!controller) { controller = new AbortController(); this.lifetimes.set(id, controller) }
    return controller.signal
  }
  async capture(): Promise<OpenCodeCapture> {
    this.assertOpen()
    const account = this.activeAccount()
    if (!account) throw new PublicError('请在 OpenCode 账号面板登录并选择一个账号')
    if (account.status !== 'signed-in') throw new PublicError('当前 OpenCode 账号需要重新登录')
    const grant = await this.sequence(account.id, () => this.grants.read(account.id))
    return { id: account.id, label: account.label, orgName: account.orgName ?? '', token: grant.token,
      orgID: grant.orgID, signal: this.lifetime(account.id) }
  }
  private async signOut(id: string, text: string): Promise<void> {
    this.endLogin(id)
    this.lifetimes.get(id)?.abort()
    this.lifetimes.delete(id)
    await this.secrets.delete(id).catch(() => undefined)
    this.status.clear(id)
    this.availability.invalidate(id)
    this.consoleModels.delete(id)
    await this.store.edit(id, account => {
      account.status = 'signed-out'; account.email = null; account.orgID = null; account.orgName = null; account.error = text
    }).catch(() => undefined)
    await this.store.update(draft => { if (draft.activeAccountId === id) draft.activeAccountId = null }).catch(() => undefined)
    this.changed()
  }
  async refreshUsage(id: string): Promise<void> {
    id = accountId(id)
    this.assertOpen()
    if (this.store.get(id).status !== 'signed-in') throw new PublicError('请先登录该 OpenCode 账号')
    if (this.store.get(id).paused) throw new PublicError('账号已暂停使用，请先恢复')
    if (this.refreshing.has(id)) return
    this.refreshing.add(id)
    try {
      await this.sequence(id, async () => {
        if (this.store.get(id).status !== 'signed-in') throw new PublicError('请先登录该 OpenCode 账号')
        await this.status.refresh(id, () => this.loadUsage(id))
      })
      await this.availability.refresh(id).catch(() => undefined)
    } catch (error) {
      if (error instanceof OpenCodeAuthError && error.kind === 'signed-out') { await this.signOut(id, error.message); return }
      throw new PublicError(message(error))
    } finally { this.refreshing.delete(id) }
  }
  private async loadUsage(id: string): Promise<UsageLoad> {
    // One combined deadline covers the grant, the Go allowance and the budgets, as the official client does.
    const deadline = AbortSignal.timeout(this.usageTimeoutMs)
    try {
      const grant = await this.grants.read(id, deadline)
      if (grant.orgID === null) {
        // A personal account outside every workspace has no Console usage or Go allowance to query.
        return { go: null, goUnavailable: 'no-workspace', budgets: null, budgetError: null }
      }
      const [go, budgets] = await Promise.all([
        this.goUsage(id, grant, grant.orgID, deadline),
        fetchBudgets(this.server, grant.token, grant.orgID, this.request, deadline),
      ])
      return { go, goUnavailable: go === null ? 'not-subscribed' : null, budgets, budgetError: null }
    } catch (error) {
      if (deadline.aborted || error instanceof Error && error.name === 'TimeoutError') {
        throw new OpenCodeQuotaError('failed', 'OpenCode Console 用量查询超时')
      }
      throw error
    }
  }
  /** One Go allowance read, rotating the grant once when the Console rejects the access token. */
  private async goUsage(id: string, grant: CapturedGrant, orgID: string, signal?: AbortSignal) {
    try { return await fetchGoUsage(this.server, grant.token, orgID, this.request, signal) }
    catch (error) {
      if (!(error instanceof OpenCodeQuotaError) || error.kind !== 'unauthorized') throw error
      const stored = await this.secrets.read(id)
      if (!stored) throw new OpenCodeAuthError('signed-out', 'OpenCode 账号需要重新登录')
      const rotated = await this.grants.read(id, signal)
      return rotated.orgID === null ? null : fetchGoUsage(this.server, rotated.token, rotated.orgID, this.request, signal)
    }
  }
  async refreshAll(): Promise<void> {
    this.assertOpen()
    const signedIn = this.store.snapshot().accounts.filter(account => account.status === 'signed-in' && !account.paused)
    const result = await Promise.allSettled(signedIn.map(account => this.refreshUsage(account.id)))
    if (result.some(item => item.status === 'rejected')) throw new PublicError('部分 OpenCode 账号刷新失败，请查看账号状态')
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
      await this.availability.refresh(active.id).catch(() => undefined)
    }
    return this.availability.view(this.activeAccount()).models
  }
  async close(): Promise<void> {
    this.closed = true
    clearInterval(this.timer)
    for (const login of this.logins.values()) login.controller.abort()
    this.logins.clear()
    for (const controller of this.lifetimes.values()) controller.abort()
    this.lifetimes.clear()
    await this.queue.drain()
    await this.store.drain()
    await this.status.close()
  }
  private changed(): void { this.changedBy() }
}
