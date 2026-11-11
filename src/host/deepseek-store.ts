/** Persist balance observations keyed by credential fingerprint without copying DSH secrets. */
import { chmod, lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BalanceSample, DeepSeekKey, DeepSeekWallet } from '../shared/deepseek.js'
import { accountId, label, privateDirectory } from './private-files.js'
import { normalizedMoney } from './money.js'
import { object } from './protocol-values.js'
import { quarantine } from './recovery.js'

interface StoredKey extends DeepSeekKey { fingerprint: string }
interface Registry { version: 1; keys: StoredKey[] }
const MAX_HISTORY = 10000
const MAX_TEXT = 4096
const decimal = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value || value.length > 100) return null
  try { normalizedMoney(value); return value } catch { return null }
}
const wallet = (value: unknown): DeepSeekWallet | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>, currency = row.currency
  if (currency !== 'CNY' && currency !== 'USD') return null
  const total = decimal(row.total), granted = decimal(row.granted), toppedUp = decimal(row.toppedUp)
  return total === null || granted === null || toppedUp === null ? null : { currency, total, granted, toppedUp }
}
/** Keep only well-formed wallets; a corrupt entry is dropped instead of failing the whole file. */
function wallets(value: unknown): DeepSeekWallet[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>(), result: DeepSeekWallet[] = []
  for (const item of value) {
    const parsed = wallet(item)
    if (!parsed || seen.has(parsed.currency)) continue
    seen.add(parsed.currency); result.push(parsed)
  }
  return result
}
function sample(value: unknown): BalanceSample | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>, at = row.at, entries = wallets(row.wallets)
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 || entries.length === 0) return null
  return { at, wallets: entries }
}
function optionalInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}
function optionalFlag(value: unknown): boolean | null { return typeof value === 'boolean' ? value : null }
function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_TEXT ? value : null
}
export class DeepSeekStore {
  private registry: Registry = { version: 1, keys: [] }
  private queue: Promise<unknown> = Promise.resolve()
  constructor(readonly root: string) {}
  async open(): Promise<void> {
    await privateDirectory(this.root)
    const file = join(this.root, 'balances.json')
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('DeepSeek 数据文件无效')
      await chmod(file, 0o600)
      this.registry = this.parse(JSON.parse(await readFile(file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') await quarantine(file, error)
    }
  }
  /** Validate the registry field by field; unreadable Key entries are dropped with a warning. */
  private parse(value: unknown): Registry {
    const raw = object(value)
    if (raw.version !== 1 || !Array.isArray(raw.keys)) throw new Error('DeepSeek 数据格式无效')
    const ids = new Set<string>(), keys: StoredKey[] = []
    let dropped = 0
    for (const value of raw.keys) {
      try {
        const row = object(value), id = accountId(row.id), name = label(row.label)
        if (ids.has(id) || typeof row.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(row.fingerprint)
          || typeof row.maskedKey !== 'string' || row.maskedKey.length > 64) throw new Error('DeepSeek Key 元数据无效')
        ids.add(id)
        const status = ['ready', 'failed', 'unavailable'].includes(String(row.status)) ? row.status as DeepSeekKey['status'] : 'unavailable'
        const createdAt = optionalInteger(row.createdAt) ?? 0
        const history = Array.isArray(row.history)
          ? row.history.flatMap(item => { const parsed = sample(item); return parsed ? [parsed] : [] }).slice(-MAX_HISTORY) : []
        keys.push({ id, label: name, fingerprint: row.fingerprint, maskedKey: row.maskedKey, createdAt, status,
          error: optionalText(row.error), checkedAt: optionalInteger(row.checkedAt), updatedAt: optionalInteger(row.updatedAt),
          available: optionalFlag(row.available), wallets: wallets(row.wallets), history, paused: row.paused === true })
      } catch { dropped++ }
    }
    if (dropped) process.emitWarning(`DeepSeek 元数据中有 ${dropped} 个 Key 条目无效，已丢弃。`)
    return { version: 1, keys }
  }
  snapshot(): DeepSeekKey[] {
    return this.registry.keys.map(key => structuredClone({ id: key.id, label: key.label, maskedKey: key.maskedKey,
      createdAt: key.createdAt, status: key.status, error: key.error, checkedAt: key.checkedAt,
      updatedAt: key.updatedAt, available: key.available, wallets: key.wallets, history: key.history, paused: key.paused === true }))
  }
  get(id: string): DeepSeekKey {
    const row = this.snapshot().find(key => key.id === accountId(id))
    if (!row) throw new Error('DeepSeek Key 不存在')
    return row
  }
  private async transaction<T>(work: (draft: Registry) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const draft = structuredClone(this.registry), value = await work(draft)
      const file = join(this.root, `.balances-${randomUUID()}.tmp`)
      try {
        await writeFile(file, JSON.stringify(draft, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(file, join(this.root, 'balances.json')); this.registry = draft
      } finally { await rm(file, { force: true }) }
      return value
    })
    this.queue = result.catch(() => undefined)
    return result
  }
  async bind(name: string, secret: string): Promise<string> {
    const text = label(name.trim().slice(0, 80) || 'DeepSeek')
    const fingerprint = createHash('sha256').update(secret).digest('hex')
    const held = this.registry.keys.find(key => key.fingerprint === fingerprint)
    if (held?.label === text) return held.id
    return this.transaction(async draft => {
      const current = draft.keys.find(key => key.fingerprint === fingerprint)
      if (current) { current.label = text; return current.id }
      const id = randomUUID()
      draft.keys.push({ id, label: text, fingerprint, maskedKey: `${secret.slice(0, 3)}••••${secret.slice(-4)}`,
        createdAt: Date.now(), status: 'unavailable', error: null, checkedAt: null, updatedAt: null,
        available: null, wallets: [], history: [], paused: false })
      return id
    })
  }
  async edit(id: string, change: (value: DeepSeekKey) => void): Promise<void> {
    await this.transaction(async draft => {
      const row = draft.keys.find(key => key.id === accountId(id))
      if (!row) throw new Error('DeepSeek Key 不存在')
      change(row)
    })
  }
  async drain(): Promise<void> { await this.queue }
}
