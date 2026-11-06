/** Official OpenCode Console device-code sign-in and token rotation. */
import { object } from '../protocol-values.js'
import { errorCode, requestJson, type Request } from './http.js'
const MAX_TOKEN_LENGTH = 8192
/** A device authorization the user completes in the OpenCode Console. */
export interface DeviceAuthorization {
  deviceCode: string
  userCode: string
  url: string
  expiresAt: number
  intervalMs: number
}
export interface OpenCodeTokens {
  access: string
  refresh: string
  expires: number
  orgID: string | null
}
export interface OpenCodeIdentity {
  email: string
  /** Null for a personal account that belongs to no workspace. */
  orgID: string | null
  orgName: string | null
}
/** The difference between a retryable wait and an authorization that needs the user again. */
export class OpenCodeAuthError extends Error {
  constructor(readonly kind: 'signed-out' | 'failed', message: string) { super(message) }
}
/** Normalize and validate the Console base URL the plugin talks to. */
export function consoleServer(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new Error('OpenCode Console 地址无效') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('OpenCode Console 地址必须是无凭据、查询参数和片段的 HTTPS 地址')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value || value.length > MAX_TOKEN_LENGTH) throw new Error(`OpenCode ${field} 无效`)
  return value
}
function tokens(body: unknown, now: number): OpenCodeTokens {
  const data = object(body)
  const expiresIn = data.expires_in
  // Console grants long-lived access tokens; official clients accept any positive seconds value.
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 315_360_000) {
    const shown = typeof expiresIn === 'number' ? String(expiresIn) : typeof expiresIn
    throw new Error(`OpenCode 登录响应缺少有效的有效期（expires_in=${shown}）`)
  }
  const orgID = data.org_id
  if (orgID !== undefined && orgID !== null && typeof orgID !== 'string') throw new Error('OpenCode workspace 标识无效')
  return { access: text(data.access_token, 'access token'), refresh: text(data.refresh_token, 'refresh token'),
    expires: now + expiresIn * 1000, orgID: typeof orgID === 'string' && orgID ? orgID : null }
}
const tolerant = (value: unknown): string | undefined => typeof value === 'string' && value.length <= 4096 ? value : undefined
async function signIn(server: string, request: Request, path: string, body: unknown, signal?: AbortSignal) {
  const answer = await requestJson(request, `${server}${path}`, { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }, signal)
  return { status: answer.status, body: answer.body }
}
/** Start the official device authorization; the returned URL waits for the user's browser. */
export async function startDevice(server: string, clientId: string, request: Request, now = Date.now): Promise<DeviceAuthorization> {
  const answer = await signIn(server, request, '/auth/device/code',
    { client_id: clientId, supports_org_scope: true })
  if (answer.status !== 200) {
    const code = errorCode(answer.body), tag = tolerant(object(answer.body)._tag)
    throw new OpenCodeAuthError('failed', `无法开始 OpenCode 登录（HTTP ${answer.status}${code ? ` ${code}` : tag ? ` ${tag}` : ''}）`)
  }
  const data = object(answer.body)
  const deviceCode = text(data.device_code, '设备码')
  const userCode = text(data.user_code, '用户码')
  const verification = tolerant(data.verification_uri_complete) ?? tolerant(data.verification_uri)
  if (!verification) throw new OpenCodeAuthError('failed', 'OpenCode 未返回登录地址')
  let url: URL
  try { url = new URL(verification, `${server}/`) } catch { throw new OpenCodeAuthError('failed', 'OpenCode 登录地址无效') }
  if (url.protocol !== 'https:') throw new OpenCodeAuthError('failed', 'OpenCode 登录地址必须为 HTTPS')
  const expiresIn = data.expires_in, interval = data.interval
  if (typeof expiresIn !== 'number' || !Number.isSafeInteger(expiresIn) || expiresIn < 1 || expiresIn > 3600) {
    throw new OpenCodeAuthError('failed', 'OpenCode 设备码有效期无效')
  }
  if (typeof interval !== 'number' || !Number.isSafeInteger(interval) || interval < 1 || interval > 300) {
    throw new OpenCodeAuthError('failed', 'OpenCode 设备码轮询间隔无效')
  }
  return { deviceCode, userCode, url: url.href, expiresAt: now() + expiresIn * 1000, intervalMs: interval * 1000 }
}
/** Wait for the user to authorize the device code, polling at the official interval. */
export async function waitForDevice(server: string, clientId: string, authorization: DeviceAuthorization,
  request: Request, options: { now?: () => number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> } = {},
  signal?: AbortSignal): Promise<OpenCodeTokens> {
  const now = options.now ?? Date.now, sleep = options.sleep ?? defaultSleep
  let interval = authorization.intervalMs
  for (;;) {
    if (signal?.aborted) throw new OpenCodeAuthError('failed', 'OpenCode 登录已取消')
    if (now() >= authorization.expiresAt) throw new OpenCodeAuthError('failed', 'OpenCode 登录已超时，请重新发起')
    await sleep(interval, signal)
    const answer = await signIn(server, request, '/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: authorization.deviceCode, client_id: clientId }, signal)
    const data = object(answer.body), tag = tolerant(data._tag)
    if (answer.status === 200 && data.access_token !== undefined) return tokens(answer.body, now())
    const code = errorCode(answer.body)
    if (code === 'authorization_pending') continue
    if (code === 'slow_down') { interval += 5000; continue }
    if (code === 'expired_token' || code === 'access_denied') {
      throw new OpenCodeAuthError('failed', code === 'expired_token' ? 'OpenCode 设备码已过期，请重新发起' : 'OpenCode 授权已被拒绝')
    }
    if (tag === 'SsoRequired') {
      throw new OpenCodeAuthError('failed', 'OpenCode workspace 要求 SSO 登录；请先在浏览器完成 SSO，再重新发起设备码登录')
    }
    if (answer.status === 401 || tag === 'Unauthorized') {
      throw new OpenCodeAuthError('signed-out', 'OpenCode 授权已失效，请重新发起设备登录')
    }
    throw new OpenCodeAuthError('failed', `OpenCode 登录失败（HTTP ${answer.status}${code ? ` ${code}` : tag ? ` ${tag}` : ''}）`)
  }
}
/** Rotate the refresh token exactly as the official CLI does. */
export async function refreshTokens(server: string, clientId: string, refresh: string, request: Request,
  options: { now?: () => number } = {}, signal?: AbortSignal): Promise<OpenCodeTokens> {
  const now = options.now ?? Date.now
  const answer = await signIn(server, request, '/auth/device/token',
    { grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId }, signal)
  const data = object(answer.body), tag = tolerant(data._tag)
  if (answer.status === 200) {
    if (data.access_token !== undefined) return tokens(answer.body, now())
    throw new OpenCodeAuthError('failed', 'OpenCode 刷新响应缺少令牌，请重新登录')
  }
  if (errorCode(answer.body) === 'invalid_grant') throw new OpenCodeAuthError('signed-out', 'OpenCode 登录已失效，请重新登录')
  if (answer.status === 401 || tag === 'Unauthorized') throw new OpenCodeAuthError('signed-out', 'OpenCode 登录已失效，请重新登录')
  throw new OpenCodeAuthError('failed', `无法刷新 OpenCode 登录（HTTP ${answer.status}${tag ? ` ${tag}` : ''}）`)
}
/** Read the member identity and the workspace they signed in to. */
export async function signedIdentity(server: string, access: string, orgID: string | null, request: Request,
  signal?: AbortSignal): Promise<OpenCodeIdentity> {
  const headers = { authorization: `Bearer ${access}`, accept: 'application/json' }
  const fetchJson = async (path: string): Promise<unknown> => {
    const answer = await requestJson(request, `${server}${path}`, { method: 'GET', headers }, signal)
    if (answer.status === 401) throw new OpenCodeAuthError('signed-out', 'OpenCode 登录已失效，请重新登录')
    if (answer.status !== 200) throw new OpenCodeAuthError('failed', '无法读取 OpenCode 账号信息，请重试')
    return answer.body
  }
  const [user, orgs] = await Promise.all([fetchJson('/api/user'), fetchJson('/api/orgs')])
  const email = text(object(user).email, '账号邮箱')
  if (!Array.isArray(orgs)) throw new OpenCodeAuthError('failed', 'OpenCode workspace 列表格式无效')
  const rows = orgs.map(value => {
    const row = object(value)
    const id = text(row.id, 'workspace 标识'), name = tolerant(row.name) ?? id
    return { id, name }
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  if (orgID === null) {
    // A personal account may belong to no workspace; signing in stays valid, usage is simply unavailable.
    const first = rows[0]
    return { email, orgID: first?.id ?? null, orgName: first?.name ?? null }
  }
  const org = rows.find(value => value.id === orgID)
  if (!org) throw new OpenCodeAuthError('failed', 'OpenCode workspace 不属于当前账号，请重新登录')
  return { email, orgID: org.id, orgName: org.name }
}
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    const abort = () => { clearTimeout(timer); reject(new OpenCodeAuthError('failed', 'OpenCode 登录已取消')) }
    signal?.addEventListener('abort', abort, { once: true })
  })
}
