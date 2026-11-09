/** Validate profile-owned deployment settings once at the Host boundary. */
import { homedir } from 'node:os'
import { consoleServer } from './host/opencode/login.js'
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
  deepseekTopUpUnit: number
  streamIdleTimeoutSeconds: number
  fallbackContextWindow: number
  fallbackMaxOutputTokens: number
  opencodeProvider: string
  opencodeServer: string
  opencodeClientId: string
  opencodeRefreshSeconds: number
  opencodeModelCacheSeconds: number
  opencodeIncludeFreeModels: boolean
  freePiEnabled: boolean
  freePiAds: boolean
  maxRequestImageBytes: number
  requestImagePixelBudget: number
  requestImageMaxBytes: number
  maxRequestImages: number
  imageOffloadCountQuantum: number
}
export function resolveConfig(value: unknown): Config {
  if (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value))) throw new Error('账号插件 config: 必须为对象')
  const input = (value ?? {}) as Record<string, unknown>
  const allowed = new Set(['provider', 'dataDirectory', 'rpcTimeoutSeconds', 'loginTimeoutSeconds', 'maxAccounts',
    'modelCacheSeconds', 'accountRefreshSeconds', 'deepseekRefreshSeconds', 'deepseekTimeoutSeconds',
    'balanceHistoryDays', 'deepseekTopUpUnit', 'streamIdleTimeoutSeconds', 'fallbackContextWindow',
    'fallbackMaxOutputTokens', 'opencodeProvider', 'opencodeServer', 'opencodeClientId', 'opencodeRefreshSeconds',
    'opencodeModelCacheSeconds', 'opencodeIncludeFreeModels', 'freePiEnabled', 'freePiAds', 'maxRequestImageBytes',
    'requestImagePixelBudget', 'requestImageMaxBytes', 'maxRequestImages', 'imageOffloadCountQuantum'])
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`账号插件 config.${key}: 不支持的配置项`)
  const number = (key: string, fallback: number, min: number, max: number): number => {
    const v = input[key] ?? fallback
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw new Error(`账号插件 config.${key}: 需要 ${min}–${max} 的整数`)
    return v
  }
  const provider = input.provider ?? 'codex'
  if (typeof provider !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(provider)) throw new Error('账号插件 config.provider: 无效提供方标识')
  if (number('imageOffloadCountQuantum', 10, 1, 1000) > number('maxRequestImages', 50, 1, 1000)) {
    throw new Error('账号插件 config.imageOffloadCountQuantum: 不能大于 maxRequestImages')
  }
  const opencodeProvider = input.opencodeProvider ?? 'opencode-go-account'
  if (typeof opencodeProvider !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(opencodeProvider)) throw new Error('账号插件 config.opencodeProvider: 无效提供方标识')
  if (opencodeProvider === provider) throw new Error('账号插件 config.opencodeProvider: 不能与 provider 相同')
  const opencodeClientId = input.opencodeClientId ?? 'opencode-cli'
  if (typeof opencodeClientId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(opencodeClientId)) throw new Error('账号插件 config.opencodeClientId: 无效客户端标识')
  const includeFree = input.opencodeIncludeFreeModels ?? false
  if (typeof includeFree !== 'boolean') throw new Error('账号插件 config.opencodeIncludeFreeModels: 需要布尔值')
  const freePiEnabled = input.freePiEnabled ?? true
  if (typeof freePiEnabled !== 'boolean') throw new Error('账号插件 config.freePiEnabled: 需要布尔值')
  const freePiAds = input.freePiAds ?? true
  if (typeof freePiAds !== 'boolean') throw new Error('账号插件 config.freePiAds: 需要布尔值')
  const serverValue = input.opencodeServer ?? 'https://opencode.ai/console'
  if (typeof serverValue !== 'string') throw new Error('账号插件 config.opencodeServer: 需要字符串')
  const opencodeServer = consoleServer(serverValue)
  const dataDirectory = input.dataDirectory ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugins', 'accounts')
  if (typeof dataDirectory !== 'string' || !isAbsolute(dataDirectory)) throw new Error('账号插件 config.dataDirectory: 需要绝对路径')
  return { provider, dataDirectory: resolve(dataDirectory),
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
    maxRequestImages: number('maxRequestImages', 50, 1, 1000),
    imageOffloadCountQuantum: number('imageOffloadCountQuantum', 10, 1, 1000),
    opencodeProvider,
    opencodeServer,
    opencodeClientId,
    opencodeRefreshSeconds: number('opencodeRefreshSeconds', 300, 30, 86400),
    opencodeModelCacheSeconds: number('opencodeModelCacheSeconds', 60, 0, 86400),
    opencodeIncludeFreeModels: includeFree,
    freePiEnabled,
    freePiAds,
  }
}
