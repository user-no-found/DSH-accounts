/** Read the signed-in workspace's official Console config and derive its usable Go models. */
import { object } from '../protocol-values.js'
import { requestJson, type Request } from './http.js'
/** A Console config failure the account layer must distinguish. */
export class OpenCodeConfigError extends Error {
  constructor(readonly kind: 'signed-out' | 'failed', message: string) { super(message) }
}
export interface AccountProviders {
  providers: Record<string, unknown>
  policies: unknown[]
}
export interface AvailableGoModels {
  providerID: string | null
  /** `null` means the provider keeps the installed official catalog. */
  ids: string[] | null
  /** The workspace policy denies the Go provider entirely. */
  denied: boolean
}
const text = (value: unknown): string | undefined => typeof value === 'string' && value && value.length <= 4096 ? value : undefined
/** Fetch `/api/v2/config`; the Go/provider availability is scoped to the signed-in workspace. */
export async function fetchAccountProviders(server: string, access: string, orgID: string, request: Request,
  signal?: AbortSignal): Promise<AccountProviders> {
  const answer = await requestJson(request, `${server}/api/v2/config`,
    { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${access}`, 'x-org-id': orgID } }, signal)
  if (answer.status === 404) throw new OpenCodeConfigError('failed', '无法读取 OpenCode Console 账号配置（HTTP 404）')
  if (answer.status === 401) throw new OpenCodeConfigError('signed-out', 'OpenCode 登录已失效，请重新登录')
  if (answer.status === 403) throw new OpenCodeConfigError('failed', 'OpenCode Console 需要重新进行 SSO 登录；请在 Console 重新授权后重试')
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
