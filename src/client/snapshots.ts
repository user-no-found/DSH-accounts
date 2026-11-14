/** Keep public views across panel mounts and run one cancellable poll at a time. */
import { useEffect, useRef, useState } from 'react'
import type { Command } from './commands.js'
const views = new Map<string, unknown>()
export function clearSnapshots(): void { views.clear() }
export function useSnapshot<T>(path: string, parse: (value: unknown) => T, milliseconds: number) {
  const cacheKey = new URL(path, document.baseURI).href
  const [snapshot, setSnapshot] = useState<T | null>(() => views.get(cacheKey) as T | undefined ?? null)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const alive = useRef(false), pending = useRef(false), revision = useRef(0)
  const operationError = useRef(false)
  const read = useRef(parse), reload = useRef(() => {}), controller = useRef<AbortController | null>(null)
  read.current = parse
  const commit = (value: T) => { views.set(cacheKey, value); setSnapshot(value) }
  useEffect(() => {
    alive.current = true
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      clearTimeout(timer)
      if (disposed || controller.current || document.hidden) return
      const abort = new AbortController(), request = ++revision.current
      controller.current = abort
      try {
        const response = await fetch(path, { cache: 'no-store', signal: abort.signal })
        if (!response.ok) throw new Error('无法读取数据，请检查与 DSH 的连接')
        const value = read.current(await response.json())
        if (!disposed && request === revision.current) { commit(value); if (!operationError.current) setError('') }
      } catch (failure) {
        if (!disposed && !abort.signal.aborted && !operationError.current) setError(failure instanceof Error ? failure.message : '读取失败')
      } finally {
        if (controller.current === abort) controller.current = null
        if (!disposed && !document.hidden) timer = setTimeout(() => void poll(), milliseconds)
      }
    }
    reload.current = () => { clearTimeout(timer); timer = setTimeout(() => void poll(), 0) }
    const visibility = () => {
      if (document.hidden) { clearTimeout(timer); controller.current?.abort() }
      else reload.current()
    }
    document.addEventListener('visibilitychange', visibility)
    void poll()
    return () => { disposed = true; alive.current = false; revision.current++; clearTimeout(timer); controller.current?.abort();
      document.removeEventListener('visibilitychange', visibility) }
  }, [path, cacheKey, milliseconds])
  const command: Command = async (action, values = {}) => {
    if (pending.current) return false
    pending.current = true; operationError.current = false; revision.current++; controller.current?.abort(); setBusy(true); setError('')
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...values }) })
      const value = await response.json()
      if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error
        : typeof value.message === 'string' ? value.message : '操作失败')
      if (alive.current) { revision.current++; controller.current?.abort(); commit(read.current(value)) }
      return true
    } catch (failure) { if (alive.current) { operationError.current = true; setError(failure instanceof Error ? failure.message : '操作失败') }; return false }
    finally { pending.current = false; if (alive.current) { setBusy(false); reload.current() } }
  }
  return { snapshot, error, busy, command }
}
