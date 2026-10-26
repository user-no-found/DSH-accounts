/** Read official DeepSeek credentials from live DSH provider configuration. */
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef, isCredentialKeySegment } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import type {} from '@deepseek-ai/dsh-settings'
import type { DeepSeekSource } from '../shared/deepseek-source.js'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function official(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.origin === 'https://api.deepseek.com' && !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}

export async function deepseekSources(ctx: Context): Promise<DeepSeekSource[]> {
  const settings = ctx.get('settings')
  if (!settings) throw new Error('DSH 配置服务不可用')
  const sections = new Map(settings.describe().map(section => [String(section.ns), section.value]))
  const active = new Set(ctx.llm.listProviders().map(provider => provider.id))
  const credentials = ctx.get('credentials'), environment = launchEnvironmentOf(ctx)
  const resolve = async (name: string): Promise<string | undefined> => credentials
    ? (await credentials.resolve(credentialRef(name)))?.value : environment.get(name)?.value
  const result: DeepSeekSource[] = []
  for (const route of ctx.llm.listConfigurableProviders()) {
    if (!active.has(route.provider)) continue
    const native = route.provider === 'deepseek-official' && route.settingsPath.length === 0
    const pi = route.declared !== undefined && route.settingsPath.length === 2
      && route.settingsPath[0] === 'providers' && route.settingsPath[1] === route.provider
    if (!native && !pi) continue
    let section = sections.get(route.settingsNs)
    for (const part of route.settingsPath) section = record(section)?.[part]
    const profile = record(section)
    if (!profile) continue
    const endpoint = profile.baseURL ?? (native
      ? environment.get('DEEPSEEK_BASE_URL')?.value ?? 'https://api.deepseek.com/anthropic'
      : route.defaultBaseURL)
    if (!official(endpoint)) continue
    let secret: string | undefined
    if (native || profile.apiKeyEnv !== undefined) {
      if (profile.apiKeyEnv !== undefined && typeof profile.apiKeyEnv !== 'string') continue
      secret = await resolve(String(profile.apiKeyEnv ?? 'DEEPSEEK_API_KEY'))
    } else {
      const stored = isCredentialKeySegment(route.provider)
        ? await credentials?.readRecord(credentialKey('llm-pi-ai', route.provider)) : undefined
      if (stored?.kind === 'grant') continue
      secret = stored?.key
      if (!secret) for (const name of route.nativeAuth?.env ?? []) {
        secret = await resolve(name) ?? environment.get(name)?.value
        if (secret) break
      }
    }
    if (!secret) continue
    if (secret.length < 10 || secret.length > 4096 || /[^\x21-\x7e]/.test(secret)) throw new Error('DSH DeepSeek 凭据无效')
    result.push({ label: route.displayName, provider: route.provider, secret })
  }
  return result
}
