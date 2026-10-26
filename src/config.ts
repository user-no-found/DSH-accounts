/** Validate profile-owned deployment settings once at the Host boundary. */
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
export interface Config {
  provider: string
  dataDirectory: string
  rpcTimeoutSeconds: number
  loginTimeoutSeconds: number
  maxAccounts: number
  modelCacheSeconds: number
  accountRefreshSeconds: number
  deepseekRefreshSeconds: number
  deepseekTimeoutSeconds: number
  balanceHistoryDays: number
  balanceTimezone: string
  deepseekTopUpUnit: number
  streamIdleTimeoutSeconds: number
  fallbackContextWindow: number
  fallbackMaxOutputTokens: number
  maxRequestImageBytes: number
  requestImagePixelBudget: number
  requestImageMaxBytes: number
}
export function resolveConfig(value: unknown): Config {
  if (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value))) throw new Error('codex config: 必须为对象')
  const input = (value ?? {}) as Record<string, unknown>
  const number = (key: string, fallback: number, min: number, max: number): number => {
    const v = input[key] ?? fallback
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw new Error(`codex config.${key}: 需要 ${min}–${max} 的整数`)
    return v
  }
  const provider = input.provider ?? 'codex'
  if (typeof provider !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(provider)) throw new Error('codex config.provider: 无效提供方标识')
  const dataDirectory = input.dataDirectory ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugins', 'codex')
  if (typeof dataDirectory !== 'string' || !isAbsolute(dataDirectory)) throw new Error('codex config.dataDirectory: 需要绝对路径')
  const balanceTimezone = input.balanceTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  if (typeof balanceTimezone !== 'string' || !balanceTimezone) throw new Error('codex config.balanceTimezone: 需要 IANA 时区')
  try { new Intl.DateTimeFormat('en', { timeZone: balanceTimezone }).format() }
  catch { throw new Error('codex config.balanceTimezone: 无效时区') }
  return { provider, dataDirectory: resolve(dataDirectory), balanceTimezone,
    rpcTimeoutSeconds: number('rpcTimeoutSeconds', 45, 1, 300),
    loginTimeoutSeconds: number('loginTimeoutSeconds', 900, 60, 3600),
    maxAccounts: number('maxAccounts', 20, 1, 100),
    modelCacheSeconds: number('modelCacheSeconds', 300, 0, 86400),
    accountRefreshSeconds: number('accountRefreshSeconds', 300, 30, 86400),
    deepseekRefreshSeconds: number('deepseekRefreshSeconds', 3600, 60, 86400),
    deepseekTimeoutSeconds: number('deepseekTimeoutSeconds', 20, 1, 120),
    balanceHistoryDays: number('balanceHistoryDays', 90, 1, 3660),
    deepseekTopUpUnit: number('deepseekTopUpUnit', 10, 1, 1000000),
    streamIdleTimeoutSeconds: number('streamIdleTimeoutSeconds', 180, 5, 3600),
    fallbackContextWindow: number('fallbackContextWindow', 262144, 1024, 10000000),
    fallbackMaxOutputTokens: number('fallbackMaxOutputTokens', 32768, 1, 1000000),
    maxRequestImageBytes: number('maxRequestImageBytes', 20971520, 1024, 104857600),
    requestImagePixelBudget: number('requestImagePixelBudget', 4194304, 65536, 16777216),
    requestImageMaxBytes: number('requestImageMaxBytes', 1048576, 1024, 20971520),
  }
}
