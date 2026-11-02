/** Store OpenCode OAuth grants in the DSH credential service, never in account metadata. */
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
/** One rotated OpenCode Console grant for an account. */
export interface OpenCodeGrant {
  server: string
  access: string
  refresh: string
  expires: number
  orgID: string
  orgName: string
  email: string
}
export interface OpenCodeSecrets {
  read(id: string): Promise<OpenCodeGrant | undefined>
  write(id: string, grant: OpenCodeGrant): Promise<void>
  delete(id: string): Promise<void>
}
function parseGrant(value: unknown): OpenCodeGrant | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const data = value as Record<string, unknown>
  const keys = ['server', 'access', 'refresh', 'orgID', 'orgName', 'email'] as const
  for (const key of keys) if (typeof data[key] !== 'string' || !data[key]) return undefined
  if (typeof data.expires !== 'number' || !Number.isSafeInteger(data.expires) || data.expires < 0) return undefined
  return { server: data.server as string, access: data.access as string, refresh: data.refresh as string,
    expires: data.expires, orgID: data.orgID as string, orgName: data.orgName as string, email: data.email as string }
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
