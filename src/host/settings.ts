/** Private per-account/model preferences, validated against the account's current catalog. */
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { CodexModel, ModelPreference, ModelSettings } from '../shared/contracts.js'
import { object } from './protocol-values.js'
import { accountId } from './private-files.js'
import { quarantine } from './recovery.js'

export const defaults = (): ModelSettings => ({ reasoningEffort: 'default', serviceTier: 'default', reasoningSummary: 'auto' })
function parse(value: unknown): ModelSettings {
  const data = object(value)
  const summary = data.reasoningSummary
  if (Object.keys(data).some(key => !['reasoningEffort', 'serviceTier', 'reasoningSummary'].includes(key))
    || typeof data.reasoningEffort !== 'string' || !data.reasoningEffort || data.reasoningEffort.length > 100
    || typeof data.serviceTier !== 'string' || !data.serviceTier || data.serviceTier.length > 100
    || summary !== 'auto' && summary !== 'concise' && summary !== 'detailed' && summary !== 'none') throw new Error('模型请求设置无效')
  return { reasoningEffort: data.reasoningEffort, serviceTier: data.serviceTier, reasoningSummary: summary }
}
export function validateSettings(value: unknown, model: CodexModel): ModelSettings {
  const settings = parse(value)
  if (settings.reasoningEffort !== 'default' && !model.efforts.includes(settings.reasoningEffort)) throw new Error('模型不支持此思考强度')
  if (settings.serviceTier !== 'default' && !model.serviceTiers?.some(tier => tier.id === settings.serviceTier)) throw new Error('模型目录未提供此速度档位，请先同步模型')
  return settings
}
export class SettingsStore {
  private records: ModelPreference[] = []
  private queue: Promise<void> = Promise.resolve()
  constructor(private readonly file: string) {}
  async open(): Promise<void> {
    try {
      const info = await lstat(this.file)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('模型设置文件无效')
      const data = object(JSON.parse(await readFile(this.file, 'utf8')))
      if (data.version !== 1 || !Array.isArray(data.settings)) throw new Error('模型设置文件格式无效')
      this.records = data.settings.map(raw => {
        const item = object(raw), { accountId: id, model, ...settings } = item
        if (typeof model !== 'string' || !model || model.length > 512) throw new Error('模型标识无效')
        return { accountId: accountId(id), model, ...parse(settings) }
      })
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') await quarantine(this.file, error) }
  }
  snapshot(): ModelPreference[] { return structuredClone(this.records) }
  get(accountId: string, model: string): ModelSettings {
    const item = this.records.find(item => item.accountId === accountId && item.model === model)
    return item ? { reasoningEffort: item.reasoningEffort, serviceTier: item.serviceTier, reasoningSummary: item.reasoningSummary } : defaults()
  }
  async save(accountId: string, model: string, settings: ModelSettings): Promise<void> {
    return this.edit(records => [...records.filter(item => item.accountId !== accountId || item.model !== model), { accountId, model, ...settings }])
  }
  async remove(accountId: string): Promise<void> { return this.edit(records => records.filter(item => item.accountId !== accountId)) }
  private edit(action: (records: ModelPreference[]) => ModelPreference[]): Promise<void> {
    const task = this.queue.then(async () => {
      const records = action(this.snapshot()), temporary = `${this.file}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify({ version: 1, settings: records }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(temporary, this.file); this.records = records
      } finally { await rm(temporary, { force: true }) }
    })
    this.queue = task.catch(() => undefined)
    return task
  }
  async drain(): Promise<void> { await this.queue }
}
