/** Store only validated public official-query snapshots, never login credentials. */
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AccountActivity, AccountLimits, CodexAccountStatus, QueryResult } from '../shared/account-status.js'
import { privateDirectory } from './private-files.js'
import { parseActivity, parseLimits } from './account-status-protocol.js'
import { object } from './protocol-values.js'
import { quarantine } from './recovery.js'

function limits(value: unknown): AccountLimits {
  const data = object(value)
  if (!Array.isArray(data.buckets)) throw new Error('额度缓存无效')
  const window = (value: unknown) => {
    if (value == null) return null
    const row = object(value)
    return { usedPercent: row.usedPercent, windowDurationMins: row.durationMinutes, resetsAt: row.resetsAt }
  }
  return parseLimits({ rateLimitsByLimitId: Object.fromEntries(data.buckets.map(value => {
    const row = object(value)
    if (typeof row.id !== 'string') throw new Error('额度缓存无效')
    return [row.id, { limitId: row.id, limitName: row.name, planType: row.plan, credits: row.credits,
      primary: window(row.primary), secondary: window(row.secondary) }]
  })), rateLimitResetCredits: data.resetCredits })
}
function activity(value: unknown): AccountActivity {
  const row = object(value)
  if (row.daily != null && !Array.isArray(row.daily)) throw new Error('活动缓存无效')
  return parseActivity({ summary: row, dailyUsageBuckets: row.daily == null ? null : row.daily.map(value => {
    const day = object(value); return { startDate: day.date, tokens: day.tokens }
  }) })
}
function query<T>(value: unknown, parse: (value: unknown) => T): QueryResult<T> {
  const row = object(value)
  if (typeof row.updatedAt !== 'number' || !Number.isSafeInteger(row.updatedAt) || row.updatedAt < 0 || row.value == null) {
    return { status: 'unavailable', checkedAt: null, updatedAt: null, value: null, error: null }
  }
  return { status: 'ready', checkedAt: row.updatedAt, updatedAt: row.updatedAt, value: parse(row.value), error: null, cached: true }
}
export class StatusCache {
  private queue: Promise<void> = Promise.resolve()
  constructor(private readonly path?: string) {}
  async read(ids: readonly string[]): Promise<Map<string, CodexAccountStatus>> {
    const result = new Map<string, CodexAccountStatus>()
    if (!this.path) return result
    try {
      const info = await lstat(this.path)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 16777216) throw new Error('额度缓存文件无效')
      const data = object(JSON.parse(await readFile(this.path, 'utf8')))
      if (data.version !== 1) return result
      const rows = object(data.accounts)
      for (const id of ids) if (rows[id]) {
        const row = object(rows[id])
        result.set(id, { limits: query(row.limits, limits), activity: query(row.activity, activity), reset: null })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') await quarantine(this.path, error)
    }
    return result
  }
  save(accounts: ReadonlyMap<string, CodexAccountStatus>): void {
    if (!this.path) return
    const path = this.path
    const data = JSON.stringify({ version: 1, accounts: Object.fromEntries([...accounts].map(([id, state]) => [id,
      { limits: state.limits, activity: state.activity }])) })
    this.queue = this.queue.then(async () => {
      await privateDirectory(dirname(path))
      const temporary = `${path}.${randomUUID()}.tmp`
      try { await writeFile(temporary, data, { mode: 0o600, flag: 'wx' }); await rename(temporary, path) }
      finally { await rm(temporary, { force: true }) }
    }).catch(() => { process.emitWarning('账号额度缓存未能保存；当前查询结果仍可使用。') })
  }
  async drain(): Promise<void> { await this.queue }
}
