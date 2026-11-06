/** Read and rotate official OpenCode grants without losing a concurrent rotation. */
import { OpenCodeAuthError, refreshTokens, type OpenCodeTokens } from './login.js'
import type { Request } from './http.js'
import type { OpenCodeGrant, OpenCodeSecrets } from './secrets.js'
/** One account's current official access grant, safe to hand to the adapter. */
export interface CapturedGrant {
  token: string
  refresh: string
  expires: number
  orgID: string | null
  orgName: string
}
const capturable = (grant: OpenCodeGrant): CapturedGrant => ({ token: grant.access, refresh: grant.refresh,
  expires: grant.expires, orgID: grant.orgID, orgName: grant.orgName ?? '' })
export class GrantKeeper {
  constructor(readonly server: string, private readonly clientId: string, private readonly secrets: OpenCodeSecrets,
    private readonly request: Request, private readonly now: () => number,
    private readonly signedOut: (id: string, text: string) => Promise<void>) {}
  /** Return a usable access grant, rotating it through the official refresh grant when it is near expiry. */
  async read(id: string, signal?: AbortSignal): Promise<CapturedGrant> {
    const grant = await this.secrets.read(id)
    if (!grant) throw new OpenCodeAuthError('signed-out', 'OpenCode 账号需要重新登录')
    if (grant.server !== this.server) {
      const text = 'OpenCode Console 地址已变更，请重新登录'
      await this.signedOut(id, text)
      throw new OpenCodeAuthError('signed-out', text)
    }
    if (grant.expires > this.now() + 60_000) return capturable(grant)
    return this.rotate(id, grant, false, signal)
  }
  private async rotate(id: string, grant: OpenCodeGrant, retried: boolean, signal?: AbortSignal): Promise<CapturedGrant> {
    let tokens: OpenCodeTokens
    try { tokens = await refreshTokens(this.server, this.clientId, grant.refresh, this.request, { now: this.now }, signal) }
    catch (error) {
      if (!(error instanceof OpenCodeAuthError) || error.kind !== 'signed-out') throw error
      const stored = await this.secrets.read(id).catch(() => undefined)
      // A concurrent rotation stored a newer grant: reuse it instead of signing the account out.
      if (stored && stored.refresh !== grant.refresh) {
        if (stored.server === this.server && stored.expires > this.now() + 60_000) return capturable(stored)
        if (!retried) return this.rotate(id, stored, true, signal)
      }
      await this.signedOut(id, error.message)
      throw error
    }
    const next: OpenCodeGrant = { ...grant, access: tokens.access, refresh: tokens.refresh,
      expires: tokens.expires, orgID: tokens.orgID ?? grant.orgID }
    await this.secrets.write(id, next)
    return capturable(next)
  }
}
