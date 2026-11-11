/** Schedule official wallet reads using credentials discovered in DSH configuration. */
import { join } from 'node:path'
import type { Config } from '../config.js'
import type { DeepSeekSnapshot } from '../shared/deepseek.js'
import type { DeepSeekSource } from '../shared/deepseek-source.js'
import { DeepSeekStore } from './deepseek-store.js'
import { fetchBalance } from './deepseek-protocol.js'
import { dailyLedger } from './balance-ledger.js'
import { TIME_ZONE } from '../shared/time.js'

export class DeepSeekManager {
  readonly store: DeepSeekStore
  private readonly tasks = new Map<string, Promise<void>>()
  private readonly abort = new AbortController()
  private timer: ReturnType<typeof setInterval> | undefined
  private sources = new Map<string, { secret: string; names: string[] }>()
  private syncing: Promise<void> | undefined
  private sourceError: string | null = null
  constructor(private readonly config: Config, private readonly discover: () => Promise<DeepSeekSource[]>,
    private readonly request: typeof fetch = fetch) {
    this.store = new DeepSeekStore(join(config.dataDirectory, 'deepseek'))
  }
  async open(): Promise<void> {
    await this.store.open()
    await this.sync()
    this.timer = setInterval(() => { void this.poll() }, Math.min(60, this.config.deepseekRefreshSeconds) * 1000)
    this.timer.unref()
    void this.poll()
  }
  snapshot(): DeepSeekSnapshot {
    const now = Date.now(), timezone = TIME_ZONE
    return { keys: this.store.snapshot().filter(key => this.sources.has(key.id)).map(key => ({ ...key,
      sources: [...this.sources.get(key.id)!.names], history: key.history.slice(-48),
      today: dailyLedger(key.history, now, timezone, this.config.deepseekTopUpUnit) })),
      refreshSeconds: this.config.deepseekRefreshSeconds, timezone, topUpUnit: this.config.deepseekTopUpUnit, sourceError: this.sourceError }
  }
  async sync(): Promise<void> {
    if (this.abort.signal.aborted) return
    if (this.syncing) return this.syncing
    const work = (async () => {
      try {
        const found = await this.discover(), grouped = new Map<string, { label: string; names: string[] }>()
        for (const source of found) {
          const name = `${source.label} · ${source.provider}`
          const existing = grouped.get(source.secret)
          if (existing) existing.names.push(name)
          else grouped.set(source.secret, { label: source.label, names: [name] })
        }
        const next = new Map<string, { secret: string; names: string[] }>()
        for (const [secret, source] of grouped) {
          const id = await this.store.bind(source.label, secret)
          next.set(id, { secret, names: source.names })
        }
        if (!this.abort.signal.aborted) { this.sources = next; this.sourceError = null }
      } catch {
        this.sources.clear()
        this.sourceError = '无法读取 DSH 的 DeepSeek API 配置，请检查模型配置与凭据服务。'
      }
    })()
    this.syncing = work
    try { await work } finally { this.syncing = undefined }
  }
  async poll(): Promise<void> {
    if (this.abort.signal.aborted) return
    await this.sync()
    for (const key of this.snapshot().keys) {
      if (!key.paused && Date.now() - (key.checkedAt ?? 0) >= this.config.deepseekRefreshSeconds * 1000) void this.refresh(key.id).catch(() => undefined)
    }
  }
  async refresh(id: string): Promise<void> {
    if (this.abort.signal.aborted) throw new Error('余额插件已关闭')
    if (this.store.get(id).paused) throw new Error('该余额账号已暂停查询，请先恢复')
    const held = this.tasks.get(id)
    if (held) return held
    const source = this.sources.get(id)
    if (!source) throw new Error('DSH 中的 DeepSeek API 已移除或变更')
    const work = (async () => {
      try {
        const value = await fetchBalance(source.secret, this.config.deepseekTimeoutSeconds, this.abort.signal, this.request)
        const now = Date.now(), cutoff = now - this.config.balanceHistoryDays * 86400000
        await this.store.edit(id, row => {
          row.status = 'ready'; row.error = null; row.checkedAt = now; row.updatedAt = now
          row.available = value.available; row.wallets = value.wallets
          row.history = [...row.history.filter(sample => sample.at >= cutoff), { at: now, wallets: value.wallets }]
        })
      } catch {
        await this.store.edit(id, row => {
          row.status = 'failed'; row.checkedAt = Date.now()
          row.error = '余额查询失败，请检查 API Key 和网络；保留上次成功结果。'
        })
      }
    })()
    this.tasks.set(id, work)
    try { await work } finally { this.tasks.delete(id) }
  }
  async pause(id: string, paused: unknown): Promise<void> {
    if (typeof paused !== 'boolean') throw new Error('暂停状态无效')
    this.store.get(id)
    await this.store.edit(id, row => { row.paused = paused })
  }
  async refreshAll(): Promise<void> { await Promise.all([...this.sources.keys()].filter(id => !this.store.get(id).paused).map(id => this.refresh(id))) }
  async close(): Promise<void> {
    clearInterval(this.timer); this.abort.abort()
    await this.syncing
    await Promise.allSettled(this.tasks.values()); this.sources.clear(); await this.store.drain()
  }
}
