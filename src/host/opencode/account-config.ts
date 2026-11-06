/** Read the signed-in workspace's official Console config and derive its usable Go models. */
import { object } from '../protocol-values.js'
import { requestJson, type Request } from './http.js'
/** A Console config failure the account layer must distinguish. */
export class OpenCodeConfigError extends Error {
  constructor(readonly kind: 'signed-out' | 'failed' | 'sso', message: string, readonly url?: string) { super(message) }
}
export interface AccountProviders {
  providers: Record<string, unknown>
  policies: unknown[]
  /** The Console answered 404: no Console config exists, so the model catalog stays unrestricted. */
  absent?: boolean
}
export interface AvailableGoModels {
  providerID: string | null
  /** `null` means the provider keeps the installed official catalog. */
  ids: string[] | null
  /** The workspace policy denies the Go provider entirely. */
  denied: boolean
  /** No Console config was available; the complete catalog remains usable. */
  absent?: boolean
}
const text = (value: unknown): string | undefined => typeof value === 'string' && value && value.length <= 4096 ? value : undefined
/** Console headers: the OAuth bearer plus the workspace, which org-less accounts do not have. */
export function consoleHeaders(access: string, orgID: string | null): Record<string, string> {
  return { accept: 'application/json', authorization: `Bearer ${access}`, ...(orgID === null ? {} : { 'x-org-id': orgID }) }
}
/** The Console SSO entry point for a workspace that requires a fresh SSO proof. */
export function ssoUrl(server: string, connectionID: string): string {
  const base = server.replace(/\/+$/, ''), redirectTo = `${new URL(base).pathname.replace(/\/+$/, '')}/`
  return `${base}/auth/sso/${encodeURIComponent(connectionID)}/start?redirectTo=${encodeURIComponent(redirectTo)}`
}
/** Fetch `/api/v2/config`; the Go/provider availability is scoped to the signed-in workspace. */
export async function fetchAccountProviders(server: string, access: string, orgID: string | null, request: Request,
  signal?: AbortSignal): Promise<AccountProviders> {
  const answer = await requestJson(request, `${server}/api/v2/config`,
    { method: 'GET', headers: consoleHeaders(access, orgID) }, signal)
  // The official client treats a missing Console document as "no config", not as a connection failure.
  if (answer.status === 404) return { providers: {}, policies: [], absent: true }
  if (answer.status === 401) throw new OpenCodeConfigError('signed-out', 'OpenCode 登录已失效，请重新登录')
  if (answer.status === 403) {
    const body = answer.body === undefined ? {} : object(answer.body)
    if (body._tag === 'SsoRequired' && typeof body.connectionId === 'string' && body.connectionId.length <= 512) {
      const url = ssoUrl(server, body.connectionId)
      throw new OpenCodeConfigError('sso', `OpenCode Console 需要重新进行 SSO 登录：${url}`, url)
    }
    throw new OpenCodeConfigError('failed', 'OpenCode Console 需要重新进行 SSO 登录；请在 Console 重新授权后重试')
  }
  if (answer.status !== 200) throw new OpenCodeConfigError('failed', `OpenCode Console 账号配置不可用（HTTP ${answer.status}）`)
  const data = object(answer.body)
  if (data.providers !== undefined && (typeof data.providers !== 'object' || data.providers === null || Array.isArray(data.providers))) {
    throw new OpenCodeConfigError('failed', 'OpenCode Console 账号配置格式无效')
  }
  if (data.policies !== undefined && !Array.isArray(data.policies)) {
    throw new OpenCodeConfigError('failed', 'OpenCode Console 策略格式无效')
  }
  return { providers: (data.providers ?? {}) as Record<string, unknown>,
    policies: (data.policies ?? []) as unknown[] }
}
/** Request defaults the Console document declares for a provider or one model. */
export interface OpenCodeModelOverlay {
  settings?: Record<string, unknown>
  headers?: Record<string, string>
  body?: Record<string, unknown>
}
/** Console request defaults for one model, including the named variants a member may select. */
export interface OpenCodeConsoleModel extends OpenCodeModelOverlay {
  variants: Record<string, OpenCodeModelOverlay>
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
function overlay(value: Record<string, unknown>): OpenCodeModelOverlay {
  const result: OpenCodeModelOverlay = {}
  if (isRecord(value.settings)) result.settings = { ...value.settings }
  if (isRecord(value.headers)) {
    const headers = Object.fromEntries(Object.entries(value.headers)
      .flatMap(([name, header]) => typeof header === 'string' ? [[name, header]] : []))
    if (Object.keys(headers).length) result.headers = headers
  }
  if (isRecord(value.body)) result.body = { ...value.body }
  return result
}
/** Merge request defaults field by field; the later overlay wins. */
export function mergeOverlay(base: OpenCodeModelOverlay, extra: OpenCodeModelOverlay | undefined): OpenCodeModelOverlay {
  if (!extra) return base
  return {
    ...(base.settings === undefined && extra.settings === undefined ? {} : { settings: { ...base.settings, ...extra.settings } }),
    ...(base.headers === undefined && extra.headers === undefined ? {} : { headers: { ...base.headers, ...extra.headers } }),
    ...(base.body === undefined && extra.body === undefined ? {} : { body: { ...base.body, ...extra.body } }),
  }
}
/** Console request defaults per exposed model id; variants are selected later by thinking level. */
export function consoleModelConfigs(config: AccountProviders): Record<string, OpenCodeConsoleModel> {
  const result: Record<string, OpenCodeConsoleModel> = {}
  if (config.absent) return result
  for (const raw of Object.values(config.providers)) {
    if (!isRecord(raw)) continue
    const provider = overlay(raw)
    if (!isRecord(raw.models)) continue
    for (const [key, rawModel] of Object.entries(raw.models)) {
      if (!isRecord(rawModel)) continue
      const modelID = typeof rawModel.modelID === 'string' && rawModel.modelID ? rawModel.modelID : key
      if (!modelID || modelID.length > 200) continue
      const variants: Record<string, OpenCodeModelOverlay> = {}
      if (Array.isArray(rawModel.variants)) for (const entry of rawModel.variants) {
        if (!isRecord(entry) || typeof entry.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(entry.id)) continue
        variants[entry.id] = overlay(entry)
      }
      result[modelID] = { ...mergeOverlay(provider, overlay(rawModel)), variants }
    }
  }
  return result
}
function providerBaseURL(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const settings = object(value).settings
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return undefined
  const base = object(settings).baseURL
  return typeof base === 'string' ? base : undefined
}
function pattern(value: string): RegExp {
  return new RegExp(`^${value.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
}
/** Last matching `provider.use` statement wins, matching the official policy plugin. */
function policyAllows(policies: unknown[], providerID: string): boolean {
  let allowed = true
  for (const raw of policies) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
    const statement = raw as Record<string, unknown>
    if (statement.action !== 'provider.use' || typeof statement.resource !== 'string') continue
    if (!pattern(statement.resource).test(providerID)) continue
    if (statement.effect === 'deny') allowed = false
    else if (statement.effect === 'allow') allowed = true
  }
  return allowed
}
/** Extract the Go provider and the model IDs its workspace config exposes. */
export function availableGoModels(config: AccountProviders): AvailableGoModels {
  // A 404 means there is no Console document at all; the full official catalog remains usable.
  if (config.absent) return { providerID: null, ids: null, denied: false, absent: true }
  const candidates = Object.entries(config.providers)
  const explicit = candidates.find(([id]) => id === 'opencode-go')
  const byGateway = candidates.find(([, value]) => {
    const base = providerBaseURL(value)
    return base !== undefined && base.includes('/inference/go')
  })
  const selected = explicit ?? byGateway
  if (!selected) return { providerID: null, ids: [], denied: false }
  const [providerID, value] = selected
  if (!policyAllows(config.policies, providerID)) return { providerID, ids: [], denied: true }
  const entry = object(value), models = entry.models
  if (models === undefined) return { providerID, ids: null, denied: false }
  if (typeof models !== 'object' || models === null || Array.isArray(models)) {
    throw new OpenCodeConfigError('failed', 'OpenCode Console 模型配置格式无效')
  }
  if (Object.keys(models).length === 0) return { providerID, ids: null, denied: false }
  const ids = new Set<string>()
  for (const [key, raw] of Object.entries(models)) {
    const model = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? object(raw) : {}
    if (model.disabled === true) continue
    const id = text(model.modelID) ?? (key.length <= 200 ? key : undefined)
    if (id) ids.add(id)
  }
  return { providerID, ids: [...ids], denied: false }
}
