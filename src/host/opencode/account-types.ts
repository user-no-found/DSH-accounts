/** OpenCode manager contracts shared by the host adapter and account tests. */
import type { OpenCodeLoginView } from '../../shared/opencode.js'
import type { Request } from './http.js'
import type { DeviceAuthorization } from './login.js'
import type { OpenCodeSecrets } from './secrets.js'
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
export interface ActiveLogin {
  view: OpenCodeLoginView
  authorization: DeviceAuthorization
  controller: AbortController
}
