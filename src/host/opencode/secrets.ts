/** Store OpenCode OAuth grants in the DSH credential service, never in account metadata. */
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
/** One rotated OpenCode Console grant for an account; a personal account may carry no workspace. */
export interface OpenCodeGrant {
  server: string
  access: string
  refresh: string
  expires: number
  orgID: string | null
  orgName: string | null
  email: string
}
export interface OpenCodeSecrets {
  read(id: string): Promise<OpenCodeGrant | undefined>
  write(id: string, grant: OpenCodeGrant): Promise<void>
  delete(id: string): Promise<void>
}
function optionalText(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 ? value : undefined
}
function parseGrant(value: unknown): OpenCodeGrant | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const data = value as Record<string, unknown>
  for (const key of ['server', 'access', 'refresh', 'email']) {
    if (typeof data[key] !== 'string' || !data[key] || (data[key] as string).length > 8192) return undefined
  }
  if (typeof data.expires !== 'number' || !Number.isSafeInteger(data.expires) || data.expires < 0) return undefined
  const orgID = optionalText(data.orgID), orgName = optionalText(data.orgName)
  // An account that never joined a workspace stores null; an unparseable value invalidates the grant.
  if (orgID === undefined || orgName === undefined) return undefined
  return { server: data.server as string, access: data.access as string, refresh: data.refresh as string,
    expires: data.expires, orgID, orgName, email: data.email as string }
}
export class DshOpenCodeSecrets implements OpenCodeSecrets {
  constructor(private readonly ctx: Context) {}
  private key(id: string) { return credentialKey('dsh-accounts', `opencode-${id.replace(/-/g, '')}`) }
  private get service() {
    const service = this.ctx.get('credentials')
    if (!service) throw new Error('DSH 凭据服务不可用，无法保存 OpenCode 登录')
    return service
  }
  async read(id: string): Promise<OpenCodeGrant | undefined> {
    const record = await this.service.readRecord(this.key(id))
    return record?.kind === 'grant' ? parseGrant(record.payload) : undefined
  }
  async write(id: string, grant: OpenCodeGrant): Promise<void> {
    await this.service.modifyRecord(this.key(id), async () => ({ kind: 'grant', payload: { ...grant } }))
  }
  async delete(id: string): Promise<void> { await this.service.deleteRecord(this.key(id)) }
}
