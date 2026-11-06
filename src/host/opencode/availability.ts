/** Derive the signed-in workspace's usable Go models from its official Console config. */
import type { OpenCodeAccountView, OpenCodeModel } from '../../shared/opencode.js'
import { availableGoModels, consoleModelConfigs, fetchAccountProviders, OpenCodeConfigError, type OpenCodeConsoleModel } from './account-config.js'
import type { GrantKeeper } from './grant.js'
import type { Request } from './http.js'
export interface AvailabilityView {
  models: OpenCodeModel[]
  state: 'signed-out' | 'loading' | 'ready' | 'failed'
  error: string | null
  /** Console SSO entry point when the failure asks the member to sign in again. */
  errorURL: string | null
}
interface Entry { ids: string[] | null; error: string | null; errorURL: string | null; fetchedAt: number }
const message = (error: unknown): string => error instanceof Error && error.message ? error.message.slice(0, 300) : 'OpenCode 操作失败'
export class OpenCodeAvailability {
  private readonly entries = new Map<string, Entry>()
  private readonly tasks = new Map<string, Promise<void>>()
  constructor(private readonly grants: GrantKeeper, private readonly request: Request, private readonly now: () => number,
    private readonly cacheSeconds: number, private readonly catalog: () => { models: OpenCodeModel[]; error: string | null },
    private readonly refreshCatalog: () => void, private readonly signOut: (id: string, text: string) => Promise<void>,
    private readonly changed: () => void,
    private readonly models: (id: string, values: Record<string, OpenCodeConsoleModel>) => void = () => undefined) {}
  /** Forget one account's derived availability after logout, removal or session rotation. */
  invalidate(id: string): void {
    this.entries.delete(id)
    this.tasks.delete(id)
  }
  async refresh(id: string, force = false): Promise<void> {
    const held = this.tasks.get(id)
    if (held) return held
    const current = this.entries.get(id)
    if (!force && current !== undefined && this.now() - current.fetchedAt < this.cacheSeconds * 1000) return
    let task: Promise<void> | undefined
    task = (async () => {
      try {
        const grant = await this.grants.read(id)
        const providers = await fetchAccountProviders(this.grants.server, grant.token, grant.orgID, this.request)
        const available = availableGoModels(providers)
        const error = available.denied ? '当前 OpenCode workspace 策略禁止使用 OpenCode Go'
          : available.ids !== null && available.ids.length === 0
            ? '当前 OpenCode 账号在 Console 中没有可用的 Go 模型，请确认订阅与 workspace 策略' : null
        this.entries.set(id, { ids: available.ids, error, errorURL: null, fetchedAt: this.now() })
        this.models(id, consoleModelConfigs(providers))
        this.refreshCatalog()
      } catch (failure) {
        const errorURL = failure instanceof OpenCodeConfigError && failure.kind === 'sso' ? failure.url ?? null : null
        this.entries.set(id, { ids: [], error: message(failure), errorURL, fetchedAt: this.now() })
        if (failure instanceof OpenCodeConfigError && failure.kind === 'signed-out') await this.signOut(id, failure.message)
        throw failure
      } finally {
        if (this.tasks.get(id) === task) this.tasks.delete(id)
      }
    })()
    this.tasks.set(id, task)
    this.changed()
    return task
  }
  view(active: OpenCodeAccountView | null): AvailabilityView {
    if (!active || active.status !== 'signed-in') return { models: [], state: 'signed-out', error: null, errorURL: null }
    const entry = this.entries.get(active.id)
    if (entry === undefined) {
      void this.refresh(active.id).catch(() => undefined)
      return { models: [], state: 'loading', error: null, errorURL: null }
    }
    if (entry.error !== null) return { models: [], state: 'failed', error: entry.error, errorURL: entry.errorURL }
    const catalog = this.catalog()
    if (catalog.models.length === 0) {
      if (catalog.error !== null) return { models: [], state: 'failed', error: catalog.error, errorURL: null }
      this.refreshCatalog()
      return { models: [], state: 'loading', error: null, errorURL: null }
    }
    const ids = entry.ids
    return { models: ids === null ? catalog.models : catalog.models.filter(model => ids.includes(model.id)),
      state: 'ready', error: null, errorURL: null }
  }
}
