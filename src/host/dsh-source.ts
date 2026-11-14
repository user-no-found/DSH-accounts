/** One shared FnDSH source directory for plugins that need optional host source. */
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { mutationOriginAllowed, response } from './http.js'
import { object } from './protocol-values.js'

export interface DshSourceView { source: string | null; valid: boolean; message: string }
const path = (): string => join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'host-source.json')

async function inspect(source: string): Promise<DshSourceView> {
  if (!source || !isAbsolute(source)) return { source: source || null, valid: false, message: '请输入绝对路径，例如 /home/sun/FnDSH。' }
  try {
    const info = await stat(source)
    if (!info.isDirectory()) return { source, valid: false, message: '这个路径不是目录。' }
    await stat(join(source, 'build.sh'))
    await stat(join(source, 'optional'))
    return { source, valid: true, message: '已保存，其他需要 FnDSH 源码的插件会读取这个路径。' }
  } catch { return { source, valid: false, message: '不是 FnDSH 源码目录：缺少 build.sh 或 optional/。' } }
}
async function read(): Promise<DshSourceView> {
  try {
    const value = JSON.parse(await readFile(path(), 'utf8')) as { source?: unknown }
    return inspect(typeof value.source === 'string' ? value.source : '')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { source: null, valid: false, message: '共享路径记录无法读取。' }
    return { source: null, valid: false, message: '尚未设置 FnDSH 源码目录。' }
  }
}
export async function dshSourceApi(request: Request): Promise<Response> {
  try {
    if (request.method === 'GET') return response(await read())
    if (request.method !== 'POST') return response({ error: '不支持的请求方法' }, 405)
    if (!mutationOriginAllowed(request)) return response({ error: '请求来源无效' }, 403)
    if (!request.headers.get('content-type')?.startsWith('application/json')) return response({ error: '需要 JSON 请求' }, 415)
    const body = object(JSON.parse(await request.text()))
    if (body.action !== 'save' && body.action !== 'clear') return response({ error: '操作无效' }, 400)
    if (body.action === 'clear') {
      await rm(path(), { force: true })
      return response({ source: null, valid: false, message: '已清除共享路径。' } satisfies DshSourceView)
    }
    if (typeof body.source !== 'string' || !body.source.trim()) return response({ error: '请输入 FnDSH 源码目录' }, 400)
    const source = resolve(body.source.trim()), view = await inspect(source)
    if (!view.valid) return response(view, 400)
    await mkdir(dirname(path()), { recursive: true, mode: 0o700 })
    const temp = `${path()}.tmp-${process.pid}-${Date.now()}`
    try {
      await writeFile(temp, JSON.stringify({ source }) + '\n', { mode: 0o600, flag: 'wx' })
      await chmod(temp, 0o600)
      await rename(temp, path())
    } finally { await rm(temp, { force: true }) }
    return response(view)
  } catch { return response({ error: 'FnDSH 源码路径保存失败' }, 400) }
}
