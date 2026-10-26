/** Persist balance observations keyed by credential fingerprint without copying DSH secrets. */
import { chmod, lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { DeepSeekKey } from '../shared/deepseek.js'
import { accountId, label, privateDirectory } from './private-files.js'
import { object } from './protocol-values.js'

interface StoredKey extends DeepSeekKey { fingerprint: string }
interface Registry { version: 1; keys: StoredKey[] }
export class DeepSeekStore {
  private registry: Registry = { version: 1, keys: [] }
  private queue: Promise<unknown> = Promise.resolve()
  constructor(readonly root: string) {}
  async open(): Promise<void> {
    await privateDirectory(this.root)
    try {
      const info = await lstat(join(this.root, 'balances.json'))
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('DeepSeek 数据文件无效')
      await chmod(join(this.root, 'balances.json'), 0o600)
      const raw = object(JSON.parse(await readFile(join(this.root, 'balances.json'), 'utf8')))
      if (raw.version !== 1 || !Array.isArray(raw.keys)) throw new Error('DeepSeek 数据格式无效')
      const ids = new Set<string>()
      for (const value of raw.keys) {
        const row = object(value), id = accountId(row.id)
        label(row.label)
        if (ids.has(id) || typeof row.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(row.fingerprint)
          || typeof row.maskedKey !== 'string' || !Array.isArray(row.wallets) || !Array.isArray(row.history)
          || !['ready', 'failed', 'unavailable'].includes(String(row.status))) throw new Error('DeepSeek Key 元数据无效')
        ids.add(id)
      }
      this.registry = raw as unknown as Registry
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
  snapshot(): DeepSeekKey[] {
    return this.registry.keys.map(key => structuredClone({ id: key.id, label: key.label, maskedKey: key.maskedKey,
      createdAt: key.createdAt, status: key.status, error: key.error, checkedAt: key.checkedAt,
      updatedAt: key.updatedAt, available: key.available, wallets: key.wallets, history: key.history }))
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
        available: null, wallets: [], history: [] })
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
