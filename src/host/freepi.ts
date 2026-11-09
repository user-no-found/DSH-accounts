/**
 * Experimental free-pi account: GitHub device login, public catalog, sponsored proxy usage.
 *
 * This manager deliberately never calls free-pi's `/ads/*` endpoints and never stores ad
 * material: terminal ads belong to the official CLI's UI, and nothing here may reach the
 * conversation, the request payload, or the model context.
 */
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FreePiAdState, FreePiLogin, FreePiModel, FreePiSnapshot, FreePiUsage } from '../shared/freepi.js'

const BASE = 'https://api.freepi.ai'
const CONSENT = '4'
const JSON_HEADERS = { 'content-type': 'application/json' }
/** Device flow default when the server omits `interval`; GitHub's own floor is 5 s. */
const DEFAULT_POLL_MS = 5_000
/** One banner fetch per ten minutes, mirroring the official CLI's banner refresh. */
const AD_REFRESH_MS = 60 * 1000
const AD_TIMEOUT_MS = 5_000
type Fetch = typeof fetch
interface Options { dataDirectory: string; baseUrl?: string; fetchImpl?: Fetch; now?: () => number; changed?: () => void; ads?: boolean }
interface Device { sessionId: string; intervalMs: number; login: FreePiLogin }
interface ServedAd { adId: string; clickToken: string; clickUrl: string; impUrl?: string; creative: { headline: string; body: string; cta: string; accent: string }; source?: 'gravity' | 'own' }
interface Capture { token: string; models: FreePiModel[]; clientVersion: string; sessionId: string }
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const https = (value: string): boolean => { try { return new URL(value).protocol === 'https:' } catch { return false } }
/** Gravity's impression pixel may only be fired at their own hosts. */
const gravityPixel = (value: string): boolean => { try { const url = new URL(value); return url.protocol === 'https:' && /(^|\.)trygravity\.(ai|com)$/.test(url.hostname) } catch { return false } }
const accent = (value: unknown): string => typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : '#4a90d9'

/** One local free-pi identity; the JWT stays in the plugin's private data directory. */
export class FreePiManager {
  private readonly dir: string
  private readonly baseUrl: string
  private readonly doFetch: Fetch
  private readonly now: () => number
  private readonly changed?: () => void
  private readonly adsEnabled: boolean
  private token: string | null = null
  private models: FreePiModel[] = []
  private modelsSignature = ''
  private clientVersion = '0.6.14'
  private usage: FreePiUsage | undefined
  private device: Device | undefined
  private lastError: string | undefined
  private modelsAt = 0
  private usageAt = 0
  private modelsInFlight: Promise<void> | undefined
  private usageInFlight: Promise<void> | undefined
  private adInFlight: Promise<void> | undefined
  private served: ServedAd | undefined
  private adState: FreePiAdState = 'idle'
  private adAt = 0
  private readonly reportedTokens = new Set<string>()
  /** Earliest time the next `/auth/token` poll may run; honors `interval` and `retry_after`. */
  private pollAt = 0
  private pollIntervalMs = DEFAULT_POLL_MS
  private readonly sessionId = crypto.randomUUID()
  constructor(options: Options) {
    this.dir = join(options.dataDirectory, 'freepi')
    this.baseUrl = (options.baseUrl ?? BASE).replace(/\/+$/, '')
    this.doFetch = options.fetchImpl ?? fetch
    this.now = options.now ?? Date.now
    this.changed = options.changed
    this.adsEnabled = options.ads ?? true
  }
  private get credentialsPath(): string { return join(this.dir, 'credentials.json') }
  async open(): Promise<void> {
    try {
      const value = JSON.parse(await readFile(this.credentialsPath, 'utf8')) as { token?: unknown }
      if (typeof value.token === 'string' && value.token) this.token = value.token
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.lastError = '无法读取 free-pi 登录凭据' }
    // Never block plugin activation on api.freepi.ai: the catalog and usage land in the
    // background, and the native selector is told through `changed` once models arrive.
    void this.loadModels(true)
    if (this.token) void this.loadUsage(true)
  }
  private async request(path: string, init: RequestInit = {}, timeout = 12_000): Promise<Response> {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout)
    try { return await this.doFetch(new URL(path, this.baseUrl), { ...init, signal: controller.signal }) }
    finally { clearTimeout(timer) }
  }
  private async json(path: string, init: RequestInit = {}, timeout?: number): Promise<{ response: Response; body: unknown }> {
    const response = await this.request(path, init, timeout)
    const body = await response.json().catch(() => undefined)
    return { response, body }
  }
  private async save(token: string): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await chmod(this.dir, 0o700)
    await writeFile(this.credentialsPath, JSON.stringify({ token }), { mode: 0o600 })
    await chmod(this.credentialsPath, 0o600)
    this.token = token
  }
  private loadModels(force = false): Promise<void> {
    if (this.modelsInFlight) return this.modelsInFlight
    if (!force && this.models.length && this.now() - this.modelsAt < 60_000) return Promise.resolve()
    const run = this.fetchModels().finally(() => { if (this.modelsInFlight === run) this.modelsInFlight = undefined })
    this.modelsInFlight = run
    return run
  }
  private async fetchModels(): Promise<void> {
    try {
      const { response, body } = await this.json('/client-version', {}, 8_000)
      if (!response.ok || !record(body)) return
      const list = Array.isArray(body.models) ? body.models : []
      const models = list.flatMap(item => {
        if (!record(item)) return []
        const id = text(item.id), name = text(item.name)
        return id && name ? [{ id, name }] : []
      })
      const latest = text(body.latest)
      const signature = models.map(item => `${item.id}\u0000${item.name}`).join('\u0001')
      const modelsChanged = models.length > 0 && signature !== this.modelsSignature
      const versionChanged = Boolean(latest && latest !== this.clientVersion)
      if (models.length) { this.models = models; this.modelsAt = this.now(); this.modelsSignature = signature }
      if (latest) this.clientVersion = latest
      if (modelsChanged || versionChanged) this.changed?.()
    } catch { /* catalog is optional; login/usage still work */ }
  }
  private loadUsage(force = false): Promise<void> {
    if (this.usageInFlight) return this.usageInFlight
    if (!this.token) { this.usage = undefined; return Promise.resolve() }
    if (!force && this.usage && this.now() - this.usageAt < 30_000) return Promise.resolve()
    const run = this.fetchUsage().finally(() => { if (this.usageInFlight === run) this.usageInFlight = undefined })
    this.usageInFlight = run
    return run
  }
  private async fetchUsage(): Promise<void> {
    const token = this.token
    if (!token) return
    try {
      const { response, body } = await this.json('/me/stats', { headers: { authorization: `Bearer ${token}` } }, 8_000)
      if (this.token !== token) return
      if (response.status === 401) { await this.clearToken(); this.changed?.(); return }
      if (!response.ok || !record(body)) return
      this.usage = {
        ...(text(body.tier) ? { tier: text(body.tier) } : {}),
        ...(number(body.remaining_credits_today) !== undefined ? { remainingCreditsToday: number(body.remaining_credits_today) } : {}),
        ...(number(body.allowance_credits) !== undefined ? { allowanceCredits: number(body.allowance_credits) } : {}),
        ...(number(body.credit_credits) !== undefined ? { creditCredits: number(body.credit_credits) } : {}),
        ...(typeof body.refill_at === 'string' || body.refill_at === null ? { refillAt: body.refill_at as string | null } : {}),
        ...(number(body.prompt_tokens_today) !== undefined ? { promptTokensToday: number(body.prompt_tokens_today) } : {}),
        ...(number(body.completion_tokens_today) !== undefined ? { completionTokensToday: number(body.completion_tokens_today) } : {}),
      }
      this.usageAt = this.now()
    } catch { /* keep the last known usage */ }
  }
  private async clearToken(): Promise<void> {
    // Delete first: a concurrent view() must still see the old token and await this call,
    // instead of returning a signed-out snapshot while the file is still on disk.
    await rm(this.credentialsPath, { force: true }).catch(() => undefined)
    this.token = null; this.usage = undefined; this.served = undefined; this.adAt = 0
  }
  private loadAd(): Promise<void> {
    if (!this.adsEnabled || !this.token) { this.served = undefined; return Promise.resolve() }
    if (this.now() - this.adAt < AD_REFRESH_MS) return Promise.resolve()
    if (this.adInFlight) return this.adInFlight
    const run = this.fetchAd().finally(() => { if (this.adInFlight === run) this.adInFlight = undefined })
    this.adInFlight = run
    return run
  }
  private async fetchAd(): Promise<void> {
    const token = this.token
    if (!token) return
    // Throttle on the attempt, not just on success: a failing ad server must not be polled
    // every time the panel refreshes.
    this.adAt = this.now()
    try {
      const { response, body } = await this.json('/ads/next?slot=banner',
        { headers: { authorization: `Bearer ${token}`, 'x-session-id': this.sessionId } }, AD_TIMEOUT_MS)
      if (this.token !== token) return
      if (response.status === 401) { await this.clearToken(); this.changed?.(); return }
      if (response.status === 204) { this.adState = 'empty'; return }
      if (!response.ok || !record(body) || !record(body.creative)) { this.adState = 'error'; return }
      const adId = text(body.ad_id), clickToken = text(body.click_token), clickUrl = text(body.click_url)
      const creative = body.creative
      const headline = text(creative.headline), bodyText = text(creative.body), cta = text(creative.cta)
      if (!adId || !clickToken || !clickUrl || !headline || !bodyText || !cta || !https(clickUrl)) return
      const impUrl = text(body.imp_url)
      const source = body.source === 'gravity' || body.source === 'own' ? body.source : undefined
      this.served = { adId, clickToken, clickUrl, ...(impUrl ? { impUrl } : {}),
        creative: { headline, body: bodyText, cta, accent: accent(creative.accent) }, ...(source ? { source } : {}) }
      this.adState = 'served'
    } catch { this.adState = 'error' /* ads are best-effort and never block the panel */ }
  }
  /** Report that the served card was actually displayed; the panel only calls this when visible. */
  async reportAd(): Promise<FreePiSnapshot> {
    const ad = this.served, token = this.token
    this.adState = ad ? 'served' : 'idle'
    if (!ad || !token || this.reportedTokens.has(ad.clickToken)) return this.snapshot()
    this.reportedTokens.add(ad.clickToken)
    if (this.reportedTokens.size > 500) this.reportedTokens.clear()
    const impFired = this.firePixel(ad.impUrl)
    try {
      await this.json('/ads/impression', { method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-session-id': this.sessionId },
        body: JSON.stringify({ ad_id: ad.adId, click_token: ad.clickToken, ...(impFired ? { imp_fired: true } : {}) }) }, AD_TIMEOUT_MS)
    } catch { /* best-effort, like the official client */ }
    return this.snapshot()
  }
  private firePixel(url: string | undefined): boolean {
    if (!url || !gravityPixel(url)) return false
    try { void this.doFetch(url, { signal: AbortSignal.timeout(3_000) }).catch(() => undefined) } catch { /* sync failure still counts as attempted */ }
    return true
  }
  async view(poll = false, force = false): Promise<FreePiSnapshot> {
    if (poll && this.device) await this.pollLogin()
    await this.loadModels(force)
    if (this.token) { await this.loadUsage(force); await this.loadAd() }
    return this.snapshot()
  }
  snapshot(): FreePiSnapshot {
    const state = this.device && this.device.login.expiresAt > this.now() ? 'pending' : this.token ? 'ready' : this.lastError ? 'error' : 'signed-out'
    return { state, models: [...this.models], clientVersion: this.clientVersion,
      ...(this.usage ? { usage: { ...this.usage } } : {}),
      ...(this.served ? { ad: { id: this.served.adId, ...this.served.creative, clickUrl: this.served.clickUrl,
        ...(this.served.source ? { source: this.served.source } : {}) } } : {}),
      ...(this.adsEnabled ? { adState: this.served ? 'served' as const : this.adState } : {}),
      ...(state === 'pending' && this.device ? { login: { ...this.device.login } } : {}),
      ...(this.lastError ? { error: this.lastError } : {}) }
  }
  /** Catalog entries the native selector may show; empty until a GitHub login exists. */
  selectableModels(): FreePiModel[] {
    return this.token ? [...this.models] : []
  }
  async startLogin(): Promise<FreePiSnapshot> {
    this.lastError = undefined
    const { response, body } = await this.json('/auth/github/device', { method: 'POST', headers: JSON_HEADERS, body: '{}' })
    if (!response.ok || !record(body)) throw new Error(`free-pi 设备登录失败（HTTP ${response.status}）`)
    const sessionId = text(body.session_id), url = text(body.verification_uri), userCode = text(body.user_code)
    const expiresIn = number(body.expires_in) ?? 900
    const interval = number(body.interval)
    if (!sessionId || !url || !userCode) throw new Error('free-pi 设备登录响应不完整')
    const consent = await this.json('/auth/consent', { method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ session_id: sessionId, consent_version: CONSENT }) })
    if (!consent.response.ok) throw new Error(`free-pi 授权同意失败（HTTP ${consent.response.status}）`)
    this.pollIntervalMs = Math.min(Math.max((interval ?? 5) * 1000, 2_000), 60_000)
    this.device = { sessionId, intervalMs: this.pollIntervalMs, login: { url, userCode, expiresAt: this.now() + expiresIn * 1000 } }
    this.pollAt = this.now() + this.pollIntervalMs
    // A new login replaces the old identity: drop the previous JWT instead of leaving it on disk.
    await this.clearToken()
    await this.loadModels(true)
    this.changed?.()
    return this.snapshot()
  }
  async pollLogin(): Promise<FreePiSnapshot> {
    const device = this.device
    if (!device) return this.snapshot()
    if (device.login.expiresAt <= this.now()) {
      this.device = undefined; this.pollAt = 0
      this.lastError = 'GitHub 授权已过期，请重新登录'
      return this.snapshot()
    }
    // The panel may poll faster than GitHub allows; the device flow's interval and the
    // server's `retry_after` (slow_down) win over the UI cadence.
    if (this.now() < this.pollAt) return this.snapshot()
    try {
      const { response, body } = await this.json('/auth/token', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ session_id: device.sessionId }) })
      this.pollAt = this.now() + device.intervalMs
      if (response.status === 403) {
        const code = record(body) ? text(body.code) : undefined
        this.device = undefined; this.pollAt = 0
        this.lastError = code === 'consent_required'
          ? 'free-pi 未记录授权同意（consent_required），请重新登录'
          : `free-pi 授权轮询被拒绝（HTTP 403）`
        return this.snapshot()
      }
      if (!response.ok || !record(body)) {
        if (response.status >= 400) this.lastError = `free-pi 授权轮询失败（HTTP ${response.status}）`
        return this.snapshot()
      }
      const token = text(body.token)
      if (!token) {
        const status = text(body.status)
        if (status === 'pending') {
          const retry = number(body.retry_after)
          if (retry !== undefined) this.pollAt = this.now() + Math.max(device.intervalMs, retry * 1000)
          return this.snapshot()
        }
        this.lastError = status ? `free-pi 授权状态异常：${status}` : 'free-pi 授权响应缺少 token'
        return this.snapshot()
      }
      await this.save(token)
      this.device = undefined; this.pollAt = 0; this.lastError = undefined; this.usageAt = 0
      await this.loadUsage(true)
      this.changed?.()
      return this.snapshot()
    } catch {
      // A network blip must not kill a login the user is completing in a browser; keep the
      // device session and let the next poll retry until it expires.
      this.pollAt = this.now() + device.intervalMs
      return this.snapshot()
    }
  }
  async logout(): Promise<FreePiSnapshot> {
    this.device = undefined; this.lastError = undefined; this.pollAt = 0
    await this.clearToken()
    this.changed?.()
    return this.snapshot()
  }
  async cancelLogin(): Promise<FreePiSnapshot> {
    this.device = undefined; this.lastError = undefined; this.pollAt = 0
    return this.snapshot()
  }
  async refresh(): Promise<FreePiSnapshot> { const value = await this.view(false, true); this.changed?.(); return value }
  capture(): Capture {
    if (!this.token) throw new Error('free-pi 尚未登录')
    return { token: this.token, models: [...this.models], clientVersion: this.clientVersion, sessionId: this.sessionId }
  }
}
