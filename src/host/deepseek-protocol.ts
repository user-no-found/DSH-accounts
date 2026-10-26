/** Query the documented official balance endpoint without inference or redirects. */
import type { DeepSeekWallet } from '../shared/deepseek.js'
import { object } from './protocol-values.js'
import { normalizedMoney } from './money.js'

export function decimal(value: unknown): string {
  if (typeof value !== 'string') throw new Error('DeepSeek 返回的余额格式无效')
  normalizedMoney(value)
  return value
}
export function parseBalance(value: unknown): { available: boolean; wallets: DeepSeekWallet[] } {
  const row = object(value)
  if (typeof row.is_available !== 'boolean' || !Array.isArray(row.balance_infos)) throw new Error('DeepSeek 返回的余额数据无效')
  const seen = new Set<string>()
  const wallets = row.balance_infos.map(value => {
    const wallet = object(value)
    if (!['CNY', 'USD'].includes(String(wallet.currency)) || seen.has(String(wallet.currency))) throw new Error('DeepSeek 返回的币种无效')
    const currency = wallet.currency as 'CNY' | 'USD'
    seen.add(currency)
    return { currency, total: decimal(wallet.total_balance), granted: decimal(wallet.granted_balance), toppedUp: decimal(wallet.topped_up_balance) }
  })
  return { available: row.is_available, wallets }
}
export async function fetchBalance(key: string, timeoutSeconds: number, signal?: AbortSignal,
  request: typeof fetch = fetch): Promise<{ available: boolean; wallets: DeepSeekWallet[] }> {
  const abort = AbortSignal.timeout(timeoutSeconds * 1000)
  const response = await request('https://api.deepseek.com/user/balance', {
    method: 'GET', headers: { authorization: `Bearer ${key}` }, redirect: 'error',
    signal: signal ? AbortSignal.any([signal, abort]) : abort,
  })
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error('DeepSeek 拒绝此 API Key，请检查 Key 是否有效')
    if (response.status === 429) throw new Error('DeepSeek 查询频率受限，请稍后重试')
    throw new Error('DeepSeek 暂时无法返回余额，请稍后重试')
  }
  const text = await response.text()
  if (text.length > 65536) throw new Error('DeepSeek 余额响应过大')
  return parseBalance(JSON.parse(text))
}
