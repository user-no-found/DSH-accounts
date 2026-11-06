/** Recover from unreadable private metadata without losing the original file. */
import { rename } from 'node:fs/promises'
/** Move a corrupt metadata file aside so the owning service can start from empty state. */
export async function quarantine(file: string, cause: unknown): Promise<void> {
  const backup = `${file}.corrupt-${Date.now()}`
  try { await rename(file, backup) } catch { throw cause }
  process.emitWarning(`${file} 无法解析，已备份为 ${backup}；将以空状态继续。`)
}
