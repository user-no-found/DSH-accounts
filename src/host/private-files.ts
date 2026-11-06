/** Shared private filesystem boundaries for account-owned metadata and secrets. */
import { chmod, lstat, mkdir } from 'node:fs/promises'
import { PublicError } from './public-error.js'
export function accountId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) throw new PublicError('账号标识无效')
  return value
}
export function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\x00-\x1f]/.test(value)) throw new PublicError('账号名称需要 1–80 个可显示字符')
  return value.trim()
}
export async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('账号目录必须为实际目录')
  await chmod(path, 0o700)
}
