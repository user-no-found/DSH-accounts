/** Durable OpenCode account metadata; credentials live in the DSH credential store. */
import { randomUUID } from 'node:crypto'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OpenCodeAccountView } from '../../shared/opencode.js'
import { accountId, label, privateDirectory } from '../private-files.js'
import { quarantine } from '../recovery.js'
export type StoredStatus = 'signed-in' | 'signed-out' | 'error' | 'pending'
interface StoredAccount {
  id: string
  label: string
  /** The label is a generated default; a successful login replaces it with the account email. */
  autoLabel: boolean
  email: string | null
  /** Console workspace id; null for a personal account, and absent in files written before it was stored. */
  orgID: string | null
  orgName: string | null
  status: StoredStatus
  error: string | null
  createdAt: number
  paused?: boolean
}
interface Registry {
  version: 1
  activeAccountId: string | null
  /** Account that keeps the configured base provider id for sessions recorded before per-account providers. */
  primaryAccountId: string | null
  accounts: StoredAccount[]
}
const empty = (): Registry => ({ version: 1, activeAccountId: null, primaryAccountId: null, accounts: [] })
function oldest(accounts: readonly { id: string; createdAt: number }[]): string | null {
  let best: { id: string; createdAt: number } | undefined
  for (const account of accounts) {
    if (best === undefined || account.createdAt < best.createdAt
      || account.createdAt === best.createdAt && account.id < best.id) best = account
  }
  return best?.id ?? null
}
const statuses: readonly StoredStatus[] = ['signed-in', 'signed-out', 'error', 'pending']
/** Placeholder for an account the user added without a name; login replaces it with the email. */
function defaultLabel(accounts: readonly StoredAccount[]): string {
  const taken = new Set(accounts.map(item => item.label))
  let index = accounts.length + 1
  while (taken.has(`OpenCode 账号 ${index}`)) index++
  return `OpenCode 账号 ${index}`
}
function parse(value: unknown): Registry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('OpenCode 账号文件格式无效')
  const data = value as Record<string, unknown>
  if (data.version !== 1 || !Array.isArray(data.accounts)) throw new Error('OpenCode 账号文件格式无效')
  const ids = new Set<string>()
  const accounts = data.accounts.map(raw => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('OpenCode 账号条目格式无效')
    const row = raw as Record<string, unknown>
    const id = accountId(row.id), name = label(row.label)
    if (row.autoLabel !== undefined && typeof row.autoLabel !== 'boolean') throw new Error('OpenCode 账号字段无效')
    if (ids.has(id)) throw new Error('OpenCode 账号条目重复')
    ids.add(id)
    if (!statuses.includes(row.status as StoredStatus)) throw new Error('OpenCode 账号状态无效')
    if (typeof row.createdAt !== 'number' || !Number.isSafeInteger(row.createdAt) || row.createdAt < 0) {
      throw new Error('OpenCode 账号创建时间无效')
    }
    for (const field of ['email', 'orgName', 'error']) {
      if (row[field] !== null && (typeof row[field] !== 'string' || (row[field] as string).length > 4096)) {
        throw new Error('OpenCode 账号字段无效')
      }
    }
    if (row.orgID !== undefined && row.orgID !== null
      && (typeof row.orgID !== 'string' || !row.orgID || row.orgID.length > 4096)) {
      throw new Error('OpenCode 账号字段无效')
    }
    return { id, label: name, autoLabel: row.autoLabel === true, email: row.email as string | null, orgID: (row.orgID as string | null | undefined) ?? null,
      orgName: row.orgName as string | null,
      status: row.status as StoredStatus, error: row.error as string | null, createdAt: row.createdAt,
      paused: row.paused === true }
  })
  const active = data.activeAccountId
  if (active !== null && (typeof active !== 'string' || !ids.has(active))) throw new Error('OpenCode 当前账号引用无效')
  const primary = data.primaryAccountId
  if (primary !== undefined && primary !== null && (typeof primary !== 'string' || !ids.has(primary))) {
    throw new Error('OpenCode 主提供方账号引用无效')
  }
  return { version: 1, activeAccountId: active as string | null,
    primaryAccountId: primary === undefined ? (active as string | null) ?? oldest(accounts) : primary as string | null, accounts }
}
export class OpenCodeStore {
  private registry = empty()
  private queue: Promise<unknown> = Promise.resolve()
  constructor(readonly root: string) {}
  async open(): Promise<void> {
    await privateDirectory(this.root)
    const file = join(this.root, 'accounts.json')
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('OpenCode 账号文件无效')
      this.registry = parse(JSON.parse(await readFile(file, 'utf8')))
      for (const account of this.registry.accounts) {
        if (account.status !== 'pending') continue
        account.status = 'signed-out'
        account.error = '上次 OpenCode 登录已中断，请重新登录'
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') await quarantine(file, error) }
  }
  snapshot(): { accounts: OpenCodeAccountView[]; activeAccountId: string | null; primaryAccountId: string | null } {
    return { accounts: this.registry.accounts.map(account => ({ ...account, autoLabel: account.autoLabel === true, login: null, paused: account.paused === true })),
      activeAccountId: this.registry.activeAccountId, primaryAccountId: this.registry.primaryAccountId }
  }
  get(id: string): StoredAccount {
    const account = this.registry.accounts.find(item => item.id === id)
    if (!account) throw new Error('OpenCode 账号不存在')
    return { ...account, autoLabel: account.autoLabel === true, paused: account.paused === true }
  }
  async create(name: unknown, maxAccounts: number): Promise<OpenCodeAccountView> {
    const text = name === undefined || name === null || (typeof name === 'string' && !name.trim()) ? null : label(name)
    const id = randomUUID()
    await this.update(draft => {
      if (draft.accounts.length >= maxAccounts) throw new Error('已达到账号数量上限')
      draft.accounts.push({ id, label: text ?? defaultLabel(draft.accounts), autoLabel: text === null,
        email: null, orgID: null, orgName: null, status: 'signed-out', error: null, createdAt: Date.now(), paused: false })
      draft.primaryAccountId ??= id
    })
    return { ...this.get(id), paused: this.get(id).paused === true, login: null }
  }
  async edit(id: string, edit: (account: StoredAccount) => void): Promise<void> {
    this.get(id)
    await this.update(draft => edit(draft.accounts.find(account => account.id === id)!))
  }
  async remove(id: string): Promise<void> {
    this.get(id)
    await this.update(draft => {
      draft.accounts = draft.accounts.filter(account => account.id !== id)
      if (draft.activeAccountId === id) draft.activeAccountId = null
      if (draft.primaryAccountId === id) draft.primaryAccountId = null
    })
  }
  async update(edit: (draft: Registry) => void): Promise<void> {
    const work = this.queue.then(async () => {
      const draft = structuredClone(this.registry)
      edit(draft)
      const temporary = join(this.root, `.accounts-${randomUUID()}.tmp`)
      try {
        await writeFile(temporary, JSON.stringify(draft, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(temporary, join(this.root, 'accounts.json'))
        this.registry = draft
      } finally { await rm(temporary, { force: true }) }
    })
    this.queue = work.catch(() => undefined)
    await work
  }
  async drain(): Promise<void> { await this.queue }
}
