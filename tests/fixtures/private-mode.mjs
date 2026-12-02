/** Private-file permission checks; Windows exposes only the read-only attribute. */
import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
export async function assertPrivateMode(path, mode) {
  if (process.platform === 'win32') return
  assert.equal((await stat(path)).mode & 0o777, mode)
}
