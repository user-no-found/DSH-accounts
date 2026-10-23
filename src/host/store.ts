/** Atomic metadata storage and private per-account Codex homes. */
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AccountView } from '../shared/contracts.js'
export interface Registry { version: 1; activeAccountId: string | null; accounts: AccountView[] }
export function accountId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) throw new Error('账号标识无效')
  return value
}
export function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\x00-\x1f]/.test(value)) throw new Error('账号名称需要 1–80 个可显示字符')
  return value.trim()
}
export async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('账号目录必须为实际目录')
  await chmod(path, 0o700)
}
export class AccountStore {
  private queue: Promise<unknown> = Promise.resolve()
  private registry: Registry = { version: 1, activeAccountId: null, accounts: [] }
  constructor(readonly root: string) {}
  async open(): Promise<void> {
    await privateDirectory(this.root)
    try {
      const value = JSON.parse(await readFile(join(this.root, 'accounts.json'), 'utf8')) as Registry
      if (value.version !== 1 || !Array.isArray(value.accounts)) throw new Error('账号元数据格式无效')
      const ids = new Set<string>()
      for (const item of value.accounts) {
        accountId(item.id); label(item.label)
        if (ids.has(item.id) || !['signed-in', 'signed-out', 'pending', 'error'].includes(item.status) || !Array.isArray(item.models)) throw new Error('账号元数据格式无效')
        ids.add(item.id)
        item.login = null
        if (item.status === 'pending') { item.status = 'signed-out'; item.error = '上次登录已中断，请重新登录' }
      }
      if (value.activeAccountId !== null && !ids.has(value.activeAccountId)) throw new Error('当前账号引用无效')
      this.registry = value
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  snapshot(): Registry { return structuredClone(this.registry) }
  get(id: string): AccountView {
    const item = this.registry.accounts.find(item => item.id === accountId(id))
    if (!item) throw new Error('账号不存在')
    return structuredClone(item)
  }
  home(id: string): string { this.get(id); return join(this.root, accountId(id)) }
  async update(edit: (draft: Registry) => void): Promise<void> {
    const work = this.queue.then(async () => {
      const draft = this.snapshot(); edit(draft)
      const durable = structuredClone(draft)
      for (const account of durable.accounts) account.login = null
      const temporary = join(this.root, `.accounts-${randomUUID()}.tmp`)
      try {
        await writeFile(temporary, JSON.stringify(durable, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(temporary, join(this.root, 'accounts.json'))
        this.registry = draft
      } finally { await rm(temporary, { force: true }) }
    })
    this.queue = work.catch(() => undefined)
    await work
  }
  async edit(id: string, edit: (account: AccountView) => void): Promise<void> {
    await this.update(draft => {
      const account = draft.accounts.find(item => item.id === accountId(id))
      if (!account) throw new Error('账号不存在')
      edit(account)
    })
  }
  async credentials(id: string): Promise<{ token: string; expiresAt: number }> {
    const file = join(this.home(id), 'auth.json')
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('登录凭据文件无效')
    await chmod(file, 0o600)
    const value = JSON.parse(await readFile(file, 'utf8'))
    const token: unknown = value.tokens?.access_token
    if (typeof token !== 'string' || token.length < 20) throw new Error('请先通过官方页面登录 Codex')
    let claims: Record<string, unknown>
    try { claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) }
    catch { throw new Error('Codex 登录凭据格式无效') }
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) throw new Error('Codex 登录凭据没有有效期')
    return { token, expiresAt: claims.exp * 1000 }
  }
  async drain(): Promise<void> { await this.queue }
}
