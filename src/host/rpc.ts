/** Bounded JSON-RPC transport to the package-local official Codex executable. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { readFileSync } from 'node:fs'

export interface Rpc {
  request(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown>
  onNotification(listener: (method: string, params: unknown) => void): () => void
  /** Observe transport teardown so the owner can drop its cached process. */
  onClose?(listener: () => void): () => void
  close(): Promise<void>
}
interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
  clean(): void
}
export function cleanEnvironment(home: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(source).filter(([key]) => !/^(OPENAI_|CODEX_|CHATGPT_)/.test(key))), CODEX_HOME: home }
}
export function codexPackage(): { wrapper: string; version: string } {
  const manifest = createRequire(import.meta.url).resolve('@openai/codex/package.json')
  return { wrapper: join(dirname(manifest), 'bin', 'codex.js'), version: JSON.parse(readFileSync(manifest, 'utf8')).version }
}
export class CodexRpc implements Rpc {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<number, Pending>()
  private readonly listeners = new Set<(method: string, params: unknown) => void>()
  private readonly closeListeners = new Set<() => void>()
  private readonly exited: Promise<void>
  private readonly ready: Promise<void>
  private serial = 0
  private buffer = ''
  private closed = false
  constructor(home: string, private readonly timeoutMs: number, version: string,
    command: readonly string[] = [process.execPath, codexPackage().wrapper, '-c', 'cli_auth_credentials_store="file"', '-c', 'analytics.enabled=false', '-c', 'features.plugins=false', 'app-server', '--listen', 'stdio://']) {
    const [file, ...args] = command
    if (!file) throw new Error('Codex executable is missing')
    this.child = spawn(file, args, { cwd: home, env: cleanEnvironment(home), stdio: ['pipe', 'pipe', 'pipe'] })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.consume(chunk))
    this.child.stderr.resume()
    this.child.stdin.on('error', () => this.fail(new Error('Codex 通道已关闭')))
    this.child.on('error', () => this.fail(new Error('无法启动官方 Codex，请检查可执行平台和依赖')))
    this.exited = new Promise(resolve => this.child.once('close', () => {
      this.fail(new Error('Codex 进程已退出')); resolve()
    }))
    this.ready = this.send('initialize', { clientInfo: { name: 'fndsh-accounts', title: 'FnDSH Accounts', version }, capabilities: {} })
      .then(() => { this.write({ method: 'initialized', params: {} }) })
    void this.ready.catch(() => undefined)
  }
  private write(frame: unknown): void {
    if (this.closed || !this.child.stdin.writable) throw new Error('Codex 通道已关闭')
    this.child.stdin.write(JSON.stringify(frame) + '\n')
  }
  private consume(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > 8 * 1024 * 1024) { this.fail(new Error('Codex 协议消息过大')); this.child.kill(); return }
    for (;;) {
      const newline = this.buffer.indexOf('\n')
      if (newline < 0) return
      const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1)
      if (!line.trim()) continue
      let frame: Record<string, unknown>
      try {
        frame = JSON.parse(line)
        if (typeof frame !== 'object' || frame === null || Array.isArray(frame)) throw new Error('invalid frame')
      }
      catch { this.fail(new Error('Codex 返回无效协议消息')); this.child.kill(); return }
      if (typeof frame.id === 'number' && !frame.method) {
        const pending = this.pending.get(frame.id)
        if (!pending) continue
        this.pending.delete(frame.id); pending.clean()
        if (frame.error) pending.reject(new Error('官方 Codex 请求失败，请检查网络或重新登录'))
        else pending.resolve(frame.result)
      } else if (typeof frame.method === 'string' && frame.id === undefined) {
        for (const listener of this.listeners) listener(frame.method, frame.params)
      } else if (frame.id !== undefined && typeof frame.method === 'string') {
        // This connection only manages accounts, never approves tools or runs an agent.
        this.write({ id: frame.id, error: { code: -32601, message: 'Unsupported request' } })
      }
    }
  }
  private send(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(new Error('Codex 请求已取消'))
    return new Promise((resolve, reject) => {
      const id = ++this.serial
      const cancel = () => {
        const pending = this.pending.get(id)
        if (!pending) return
        this.pending.delete(id); pending.clean(); reject(new Error('Codex 请求已取消'))
      }
      const timer = setTimeout(() => {
        this.pending.delete(id); signal?.removeEventListener('abort', cancel)
        reject(new Error('官方 Codex 请求超时'))
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, clean: () => {
        clearTimeout(timer); signal?.removeEventListener('abort', cancel)
      } })
      signal?.addEventListener('abort', cancel, { once: true })
      try { this.write({ id, method, params: params ?? {} }) }
      catch { this.pending.get(id)?.clean(); this.pending.delete(id); reject(new Error('Codex 通道不可用')) }
    })
  }
  async request(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown> {
    await this.ready
    return this.send(method, params, signal)
  }
  onNotification(listener: (method: string, params: unknown) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }
  private fail(error: Error): void {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) { pending.clean(); pending.reject(error) }
    this.pending.clear()
    const listeners = [...this.closeListeners]
    this.closeListeners.clear()
    for (const listener of listeners) listener()
  }
  async close(): Promise<void> {
    this.fail(new Error('Codex 插件已关闭')); this.listeners.clear()
    this.child.stdin.end(); this.child.kill('SIGTERM')
    const kill = setTimeout(() => this.child.kill('SIGKILL'), 2000)
    try { await this.exited } finally { clearTimeout(kill) }
  }
}
