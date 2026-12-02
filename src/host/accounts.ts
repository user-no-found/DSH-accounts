/** Own per-account login, refresh, selection and official process lifetimes. */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Config } from '../config.js'
import type { AccountView, CodexModel, ModelPreference, Snapshot } from '../shared/contracts.js'
import { fetchModels } from './catalog.js'
import { object } from './protocol-values.js'
import { PublicError } from './public-error.js'
import { AccountStatus } from './account-status.js'
import { AccountStore } from './store.js'
import { label, privateDirectory } from './private-files.js'
import { CodexRpc, codexPackage, type Rpc } from './rpc.js'
import { SettingsStore, validateSettings } from './settings.js'

export interface AccountCapture {
  id: string
  label: string
  token: string
  models: CodexModel[]
  signal: AbortSignal
  settings: ModelPreference[]
}
/** Placeholder for an account the user added without a name; login replaces it with the email. */
function defaultLabel(accounts: readonly AccountView[]): string {
  const taken = new Set(accounts.map(item => item.label))
  let index = accounts.length + 1
  while (taken.has(`Codex 账号 ${index}`)) index++
  return `Codex 账号 ${index}`
}
export class AccountManager {
  readonly store: AccountStore
  readonly codexVersion: string
  private readonly settings: SettingsStore
  private readonly rpcs = new Map<string, Rpc>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly lifetimes = new Map<string, AbortController>()
  private readonly fetched = new Map<string, number>()
  private readonly usage: AccountStatus
  private readonly refreshes = new Map<string, Promise<void>>()
  private readonly checking = new Set<string>()
  private readonly lastPoll = new Map<string, number>()
  private refreshTimer: ReturnType<typeof setInterval> | undefined
  private closed = false
  constructor(readonly config: Config, private readonly changed: () => void = () => undefined,
    private readonly factory: (home: string) => Rpc = home => new CodexRpc(home, config.rpcTimeoutSeconds * 1000,
      JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version),
    version?: string) {
    this.store = new AccountStore(config.dataDirectory)
    this.settings = new SettingsStore(join(config.dataDirectory, 'model-settings.json'))
    this.usage = new AccountStatus(join(config.dataDirectory, 'official-status.json'))
    this.codexVersion = version ?? codexPackage().version
  }
  async open(): Promise<void> {
    await this.store.open(); await this.settings.open()
    await this.usage.open(this.store.snapshot().accounts.filter(account => account.status === 'signed-in').map(account => account.id))
    this.refreshTimer = setInterval(() => this.poll(), this.config.accountRefreshSeconds * 1000)
    this.refreshTimer.unref()
  }
  snapshot(): Snapshot {
    const snapshot = this.store.snapshot()
    return { ...snapshot, provider: this.config.provider, codexVersion: this.codexVersion, settings: this.settings.snapshot(),
      usage: Object.fromEntries(snapshot.accounts.map(account => [account.id, this.usage.get(account.id)])) }
  }
  poll(): void {
    for (const account of this.store.snapshot().accounts) {
      const checked = Math.max(this.usage.get(account.id).limits.checkedAt ?? 0, this.lastPoll.get(account.id) ?? 0)
      if (account.paused || account.status !== 'signed-in' || this.queues.has(account.id) || this.checking.has(account.id) || Date.now() - checked < this.config.accountRefreshSeconds * 1000) continue
      this.checking.add(account.id)
      this.lastPoll.set(account.id, Date.now())
      void (async () => {
        if (this.store.get(account.id).status !== 'signed-in') return
        const signal = this.lifetime(account.id).signal
        const usage = await this.usage.refresh(account.id, await this.rpc(account.id), signal)
        if (signal.aborted || this.store.get(account.id).status !== 'signed-in') return
        const plan = usage.limits.status === 'ready' ? usage.limits.value?.buckets.find(bucket => bucket.id === 'codex')?.plan : null
        if (plan && plan !== 'unknown') await this.store.edit(account.id, value => { value.plan = plan })
        this.changed()
      })().catch(() => undefined).finally(() => this.checking.delete(account.id))
    }
  }
  private sequence<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.store.get(id)
    const result = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(() => {
      if (this.closed) throw new Error('Codex 插件已关闭')
      return work()
    })
    this.queues.set(id, result)
    void result.finally(() => { if (this.queues.get(id) === result) this.queues.delete(id) }).catch(() => undefined)
    return result
  }
  private lifetime(id: string): AbortController {
    let controller = this.lifetimes.get(id)
    if (!controller || controller.signal.aborted) { controller = new AbortController(); this.lifetimes.set(id, controller) }
    return controller
  }
  private async rpc(id: string): Promise<Rpc> {
    if (this.closed) throw new Error('Codex 插件已关闭')
    const held = this.rpcs.get(id)
    if (held) return held
    const home = this.store.home(id)
    await privateDirectory(home)
    if (this.closed) throw new Error('Codex 插件已关闭')
    const existing = this.rpcs.get(id)
    if (existing) return existing
    const rpc = this.factory(home)
    // A crashed official process must not stay cached, or logout/remove could never reach a live one.
    rpc.onClose?.(() => {
      if (this.rpcs.get(id) === rpc) this.rpcs.delete(id)
      this.fetched.delete(id)
    })
    rpc.onNotification((method, params) => {
      if (this.closed) return
      if (method === 'account/rateLimits/updated') {
        void this.sequence(id, async () => {
          if (this.store.get(id).status !== 'signed-in') return
          const plan = this.usage.updateLimits(id, params)
          if (plan && plan !== 'unknown') await this.store.edit(id, account => { account.plan = plan })
          this.changed()
        }).catch(() => undefined)
        return
      }
      if (method !== 'account/login/completed' || this.closed) return
      let event: Record<string, unknown>
      try { event = object(params) } catch { return }
      void this.sequence(id, async () => {
        const current = this.store.get(id)
        if (!current.login || event.loginId !== current.login.loginId) return
        this.clearTimer(id)
        if (event.success === true) {
          await this.refreshLocked(id, rpc)
          await this.store.update(draft => { draft.activeAccountId ??= id })
        } else {
          await this.store.edit(id, account => {
            account.login = null; account.status = 'signed-out'; account.error = '登录未完成，请重试或使用另一种登录方式'
          })
        }
        this.changed()
      }).catch(async () => {
        if (this.closed) return
        await this.store.edit(id, account => {
          account.login = null; account.status = 'error'; account.error = '无法确认登录结果，请刷新账号状态'
        }).catch(() => undefined)
        this.changed()
      })
    })
    this.rpcs.set(id, rpc)
    return rpc
  }
  async create(name: unknown): Promise<AccountView> {
    const text = name === undefined || name === null || (typeof name === 'string' && !name.trim()) ? null : label(name)
    const id = randomUUID()
    await this.store.update(draft => {
      if (this.closed) throw new Error('Codex 插件已关闭')
      if (draft.accounts.length >= this.config.maxAccounts) throw new PublicError('已达到账号数量上限')
      draft.accounts.push({ id, label: text ?? defaultLabel(draft.accounts), autoLabel: text === null,
        email: null, plan: null, createdAt: Date.now(), status: 'signed-out', error: null, login: null, models: [], paused: false })
    })
    this.changed()
    return this.store.get(id)
  }
  async rename(id: string, name: unknown): Promise<void> {
    const text = label(name)
    await this.store.edit(id, account => { account.label = text; account.autoLabel = false }); this.changed()
  }
  async select(id: string): Promise<void> {
    await this.sequence(id, async () => {
      if (this.store.get(id).status !== 'signed-in') throw new PublicError('请先登录该账号')
      if (this.store.get(id).paused) throw new PublicError('该账号已暂停使用，请先恢复')
      await this.store.update(draft => { draft.activeAccountId = id }); this.changed()
    })
  }
  async configureModel(id: string, model: unknown, value: unknown): Promise<void> {
    await this.sequence(id, async () => {
      const account = this.store.get(id)
      if (account.status !== 'signed-in') throw new Error('请先登录账号')
      const entry = account.models.find(item => item.id === model)
      if (!entry) throw new PublicError('模型不属于当前账号目录')
      await this.settings.save(id, entry.id, validateSettings(value, entry)); this.changed()
    })
  }
  async login(id: string, method: unknown): Promise<void> {
    if (method !== 'device' && method !== 'browser') throw new PublicError('登录方式无效')
    await this.sequence(id, async () => {
      const account = this.store.get(id)
      if (account.login || account.status === 'signed-in') throw new PublicError('请先取消当前登录或退出该账号')
      const rpc = await this.rpc(id)
      let result: Record<string, unknown>
      try { result = object(await rpc.request('account/login/start', { type: method === 'device' ? 'chatgptDeviceCode' : 'chatgpt' })) }
      catch {
        await rpc.close(); this.rpcs.delete(id)
        throw new Error('无法开始 Codex 登录，请检查网络或尝试另一种登录方式')
      }
      if (typeof result.loginId !== 'string') throw new Error('Codex 登录会话格式无效')
      const url = method === 'device' ? result.verificationUrl : result.authUrl
      if (typeof url !== 'string') throw new Error('Codex 登录地址无效')
      const parsed = new URL(url)
      if (parsed.protocol !== 'https:' || !['auth.openai.com', 'chatgpt.com', 'auth0.openai.com'].includes(parsed.hostname)) throw new Error('Codex 未返回官方登录地址')
      if (method === 'device' && typeof result.userCode !== 'string') throw new Error('Codex 设备码无效')
      const expiresAt = Date.now() + this.config.loginTimeoutSeconds * 1000
      await this.store.edit(id, value => {
        value.status = 'pending'; value.error = null
        value.login = { loginId: result.loginId as string, method, url, code: method === 'device' ? result.userCode as string : null, expiresAt }
      })
      this.timers.set(id, setTimeout(() => { void this.cancel(id).catch(() => undefined) }, this.config.loginTimeoutSeconds * 1000))
      this.changed()
    })
  }
  private clearTimer(id: string): void { clearTimeout(this.timers.get(id)); this.timers.delete(id) }
  async cancel(id: string): Promise<void> {
    await this.sequence(id, async () => {
      const login = this.store.get(id).login
      if (!login) return
      this.clearTimer(id)
      await this.store.edit(id, account => { account.login = null; account.status = 'signed-out' })
      const rpc = this.rpcs.get(id)
      try { await rpc?.request('account/login/cancel', { loginId: login.loginId }) }
      finally {
        await rpc?.close(); this.rpcs.delete(id); this.changed()
      }
    })
  }
  private async refreshLocked(id: string, rpc: Rpc, force = false, signal?: AbortSignal, withUsage = true): Promise<void> {
    const result = object(await rpc.request('account/read', { refreshToken: force }, signal))
    const account = result.account === null ? null : object(result.account)
    if (!account || account.type !== 'chatgpt') {
      this.lifetimes.get(id)?.abort()
      await this.store.update(draft => {
        const value = draft.accounts.find(account => account.id === id)!
        value.status = 'signed-out'; value.login = null; value.models = []; value.email = null; value.plan = null
        if (draft.activeAccountId === id) draft.activeAccountId = null
      })
      this.usage.clear(id)
      throw new Error('请先登录 Codex 账号')
    }
    await this.store.edit(id, value => {
      value.status = 'signed-in'; value.login = null; value.error = null
      value.email = typeof account.email === 'string' ? account.email : null
      value.plan = typeof account.planType === 'string' ? account.planType : null
      if (value.autoLabel && value.email) value.label = value.email
    })
    const statusTask = withUsage ? this.usage.refresh(id, rpc, signal) : undefined
    let catalogFailed = false
    try {
      const models = await fetchModels(rpc, signal)
      await this.store.edit(id, value => { value.models = models })
      this.fetched.set(id, Date.now())
    } catch {
      catalogFailed = true
      await this.store.edit(id, value => { value.error = '账号已登录，模型目录刷新失败，请重试' })
    }
    const usage = await statusTask
    const plan = usage?.limits.status === 'ready' ? usage.limits.value?.buckets.find(bucket => bucket.id === 'codex')?.plan : null
    if (plan && plan !== 'unknown') await this.store.edit(id, value => { value.plan = plan })
    if (catalogFailed) throw new Error('模型目录刷新失败，请检查网络后重试')
  }
  async refresh(id: string, signal?: AbortSignal, force = true, withUsage = true): Promise<void> {
    const key = `${id}:${force}:${withUsage}`, held = this.refreshes.get(key)
    if (held) return held
    const work = this.sequence(id, async () => {
      if (this.store.get(id).paused) throw new Error('账号已暂停使用，请先恢复')
      if (this.store.get(id).login) throw new Error('登录进行中，请先完成或取消')
      try { await this.refreshLocked(id, await this.rpc(id), force, signal, withUsage) }
      catch {
        await this.store.edit(id, account => { account.error = '无法完成官方刷新，请检查网络或重新登录；现有信息可能已过期。' })
        throw new Error('无法刷新 Codex 账号，请检查网络或重新登录')
      }
      finally { this.changed() }
    })
    this.refreshes.set(key, work)
    try { await work } finally { if (this.refreshes.get(key) === work) this.refreshes.delete(key) }
  }
  async refreshAll(signal?: AbortSignal): Promise<void> {
    const signedIn = this.store.snapshot().accounts.filter(account => account.status === 'signed-in' && !account.paused)
    const result = await Promise.allSettled(signedIn.map(account => this.refresh(account.id, signal)))
    if (result.some(item => item.status === 'rejected')) throw new Error('部分账号刷新失败，请查看账号状态')
  }
  async resetQuota(id: string, key: unknown, creditId: unknown, confirmed: unknown, signal?: AbortSignal): Promise<void> {
    if (confirmed !== true || typeof key !== 'string' || creditId != null && typeof creditId !== 'string') throw new PublicError('请先确认重置操作')
    await this.sequence(id, async () => {
      if (this.store.get(id).status !== 'signed-in') throw new PublicError('请先登录该账号')
      await this.usage.consume(id, await this.rpc(id), key, typeof creditId === 'string' ? creditId : null, signal)
      this.changed()
    })
  }
  private activeUsable(): string | null {
    const snapshot = this.store.snapshot()
    const current = snapshot.accounts.find(account => account.id === snapshot.activeAccountId)
    if (!current) return null
    if (current.status === 'signed-in' && !current.paused) return current.id
    return current.paused ? snapshot.accounts.find(account => account.id !== current.id && account.status === 'signed-in' && !account.paused)?.id ?? null : null
  }
  async pause(id: string, paused: unknown): Promise<void> {
    if (typeof paused !== 'boolean') throw new PublicError('暂停状态无效')
    await this.sequence(id, async () => {
      const before = this.store.get(id)
      if (before.status !== 'signed-in' && before.status !== 'signed-out' && before.status !== 'error') throw new PublicError('当前账号不能暂停')
      await this.store.edit(id, account => { account.paused = paused })
      if (paused) {
        this.lifetimes.get(id)?.abort(); this.lifetimes.delete(id)
      }
      const snapshot = this.store.snapshot()
      if (paused && snapshot.activeAccountId === id) {
        const next = snapshot.accounts.find(account => account.id !== id && account.status === 'signed-in' && !account.paused)
        await this.store.update(draft => { draft.activeAccountId = next?.id ?? null })
      } else if (!paused && !snapshot.activeAccountId) {
        await this.store.update(draft => { draft.activeAccountId = id })
      }
      this.changed()
    })
  }
  async capture(signal?: AbortSignal): Promise<AccountCapture> {
    const id = this.activeUsable()
    if (!id) throw new PublicError('请先登录并选择一个未暂停的 Codex 账号')
    return this.sequence(id, async () => {
      if (this.store.get(id).status !== 'signed-in') throw new PublicError('当前 Codex 账号需要重新登录')
      const rpc = await this.rpc(id)
      if (Date.now() - (this.fetched.get(id) ?? 0) >= this.config.modelCacheSeconds * 1000) await this.refreshLocked(id, rpc, false, signal, false)
      let credentials = await this.store.credentials(id)
      if (credentials.expiresAt < Date.now() + 60000) {
        await this.refreshLocked(id, rpc, true, signal, false)
        credentials = await this.store.credentials(id)
      }
      if (credentials.expiresAt <= Date.now()) throw new Error('Codex 登录已过期，请重新登录')
      const account = this.store.get(id)
      return { id, label: account.label, token: credentials.token, models: account.models, signal: this.lifetime(id).signal,
        settings: this.settings.snapshot().filter(item => item.accountId === id) }
    })
  }
  async models(signal?: AbortSignal): Promise<CodexModel[]> {
    const id = this.activeUsable()
    if (!id || this.store.get(id).status !== 'signed-in' || this.store.get(id).paused) return []
    if (Date.now() - (this.fetched.get(id) ?? 0) >= this.config.modelCacheSeconds * 1000) await this.refresh(id, signal, false, false)
    return this.store.get(id).models
  }
  private async logoutLocked(id: string): Promise<void> {
    this.lifetimes.get(id)?.abort(); this.clearTimer(id)
    const rpc = await this.rpc(id)
    const login = this.store.get(id).login
    if (login) await rpc.request('account/login/cancel', { loginId: login.loginId }).catch(() => undefined)
    // Official logout owns credential removal/revocation; metadata changes only after it succeeds.
    await rpc.request('account/logout')
    await rpc.close(); this.rpcs.delete(id); this.fetched.delete(id)
    this.usage.clear(id)
    await this.store.update(draft => {
      const account = draft.accounts.find(value => value.id === id)!
      account.login = null; account.status = 'signed-out'; account.email = null; account.plan = null; account.error = null; account.models = []
      if (draft.activeAccountId === id) draft.activeAccountId = null
    })
    this.changed()
  }
  async logout(id: string): Promise<void> { await this.sequence(id, () => this.logoutLocked(id)) }
  async remove(id: string): Promise<void> {
    await this.sequence(id, async () => {
      await this.logoutLocked(id)
      await this.settings.remove(id)
      await rm(this.store.home(id), { recursive: true, force: true })
      await this.store.update(draft => { draft.accounts = draft.accounts.filter(value => value.id !== id) })
      this.changed()
    })
  }
  async close(): Promise<void> {
    this.closed = true
    clearInterval(this.refreshTimer)
    for (const id of this.timers.keys()) this.clearTimer(id)
    for (const controller of this.lifetimes.values()) controller.abort()
    await Promise.allSettled([...this.rpcs.values()].map(rpc => rpc.close()))
    await Promise.allSettled([...this.queues.values()]); await this.store.drain(); await this.settings.drain()
    await this.usage.close()
    this.rpcs.clear()
  }
}
