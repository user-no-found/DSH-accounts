/** One shared FnDSH source directory; saving it also deploys installed plugin optional payloads. */
import { createHash } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { mutationOriginAllowed, response } from './http.js'
import { object } from './protocol-values.js'

export interface DshSourceView { supported: boolean; source: string | null; valid: boolean; message: string; deployed?: string[]; errors?: string[] }
/** FnDSH deploys optional sources into its own tree; the Desktop app (Electron or dsh-desktop-host) does not. */
const desktopHost = (): boolean => process.env.DSH_PROFILE === 'desktop' || 'electron' in process.versions
  || process.argv.some(argument => /[\\/]dsh-desktop-host[\\/]/.test(argument))
const sourceDirectorySupported = (): boolean => !desktopHost()
const stateFile = (): string => join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'host-source.json')
const packageRoot = (): string => dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const packagesRoot = (): string => {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const profile = process.env.DSH_PROFILE ?? 'web'
  const installed = join(home, 'profiles', profile, 'node_modules', '@fndsh')
  return existsSync(installed) ? installed : dirname(packageRoot())
}

async function inspect(source: string): Promise<DshSourceView> {
  if (!source || !isAbsolute(source)) return { supported: true, source: source || null, valid: false, message: '请输入 DSH 源码目录的绝对路径。' }
  try {
    const info = await stat(source)
    if (!info.isDirectory()) return { supported: true, source, valid: false, message: '这个路径不是目录。' }
    await stat(join(source, 'build.sh'))
    return { supported: true, source, valid: true, message: '已保存，其他需要 DSH 源码的插件会读取这个路径。' }
  } catch { return { supported: true, source, valid: false, message: '不是 DSH 源码目录：缺少 build.sh。' } }
}

async function read(): Promise<DshSourceView> {
  if (!sourceDirectorySupported()) return { supported: false, source: null, valid: false, message: '' }
  try {
    const value = JSON.parse(await readFile(stateFile(), 'utf8')) as { source?: unknown }
    return inspect(typeof value.source === 'string' ? value.source : '')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { supported: true, source: null, valid: false, message: '共享路径记录无法读取。' }
    return { supported: true, source: null, valid: false, message: '' }
  }
}

const excluded = new Set(['.git', '.cache', 'tasks'])
async function paths(root: string, base = root, out: string[] = []): Promise<string[]> {
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (excluded.has(entry.name)) continue
    const path = join(root, entry.name)
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) throw new Error('可选源码不能包含链接或特殊文件。')
    if (entry.isDirectory()) await paths(path, base, out)
    else out.push(relative(base, path))
  }
  return out
}
async function hash(root: string, entries: readonly string[]): Promise<string> {
  const digest = createHash('sha256')
  for (const entry of entries) {
    let current = root
    for (const part of entry.split(/[\\/]/)) {
      current = join(current, part)
      if ((await lstat(current)).isSymbolicLink()) throw new Error('目标包含符号链接，请手动检查。')
    }
    digest.update(entry).update('\0').update(await readFile(current)).update('\0')
  }
  return digest.digest('hex')
}
async function existing(path: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try { return await lstat(path) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }
}
async function payloads(root: string): Promise<{ id: string; path: string }[]> {
  const result: { id: string; path: string }[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if ((!entry.isDirectory() && !entry.isSymbolicLink()) || !entry.name.startsWith('dsh-')) continue
    const pkg = join(root, entry.name), host = join(pkg, 'host')
    let dirs
    try { dirs = await readdir(host, { withFileTypes: true }) } catch { continue }
    for (const dir of dirs) {
      if (!dir.isDirectory() && !dir.isSymbolicLink()) continue
      const path = join(host, dir.name)
      try {
        const manifest = JSON.parse(await readFile(join(path, 'fpk-option.json'), 'utf8')) as { id?: unknown; project?: unknown }
        if (typeof manifest.id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(manifest.id) && (manifest.project === undefined || manifest.project === 'FnDSH')) {
          result.push({ id: manifest.id, path })
        }
      } catch { /* not an optional payload */ }
    }
  }
  return result
}
/** Create missing optional payloads; existing content and Git metadata are never replaced. */
export async function deployOptional(source: string, root = packagesRoot()): Promise<{ deployed: string[]; skipped: string[]; errors: string[] }> {
  const deployed: string[] = [], skipped: string[] = [], errors: string[] = []
  const directory = join(await realpath(source), 'optional')
  const info = await existing(directory)
  if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error('optional 必须是实际目录，不能是链接。')
  if (!info) await mkdir(directory, { mode: 0o700 })
  for (const payload of await payloads(root)) {
    const target = join(directory, `FnDSHOptional-${payload.id}`)
    try {
      const files = await paths(payload.path), digest = await hash(payload.path, files)
      const targetInfo = await existing(target)
      if (targetInfo) {
        if (targetInfo.isDirectory() && !targetInfo.isSymbolicLink()) {
          try {
            if (await hash(target, files) === digest) { skipped.push(payload.id); continue }
          } catch { /* Missing, unreadable or linked files are conflicts, never permission to replace. */ }
        }
        throw new Error('目标已存在且内容不一致；未作修改，请手动检查并合并可选源码。')
      }
      const marker = join(directory, `.FnDSHOptional-${payload.id}.installed.json`)
      if (await existing(marker)) throw new Error('目标缺失但投放记录已存在；未作修改，请手动检查。')
      // Exclusive reservation also rejects a target created by another request after inspection.
      await mkdir(target, { mode: 0o700 })
      for (const file of files) {
        const output = join(target, file)
        await mkdir(dirname(output), { recursive: true })
        await copyFile(join(payload.path, file), output, constants.COPYFILE_EXCL)
      }
      if (await hash(target, files) !== digest) throw new Error('投放内容校验失败；保留目标供人工检查。')
      await writeFile(marker, JSON.stringify({ source, payload: payload.id, payloadHash: digest, installedAt: new Date().toISOString() }, null, 2) + '\n',
        { mode: 0o600, flag: 'wx' })
      deployed.push(payload.id)
    } catch (error) { errors.push(`${payload.id}: ${error instanceof Error ? error.message : String(error)}`) }
  }
  return { deployed, skipped, errors }
}

export async function dshSourceApi(request: Request): Promise<Response> {
  try {
    if (request.method === 'GET') return response(await read())
    if (request.method !== 'POST') return response({ error: '不支持的请求方法' }, 405)
    if (!sourceDirectorySupported()) return response({ error: '当前环境不需要 DSH 源码同步' }, 400)
    if (!mutationOriginAllowed(request)) return response({ error: '请求来源无效' }, 403)
    if (!request.headers.get('content-type')?.startsWith('application/json')) return response({ error: '需要 JSON 请求' }, 415)
    const body = object(JSON.parse(await request.text()))
    if (body.action !== 'save' && body.action !== 'clear') return response({ error: '操作无效' }, 400)
    if (body.action === 'clear') {
      await rm(stateFile(), { force: true })
      return response({ supported: true, source: null, valid: false, message: '' } satisfies DshSourceView)
    }
    if (typeof body.source !== 'string' || !body.source.trim()) return response({ error: '请输入 FnDSH 源码目录' }, 400)
    const source = resolve(body.source.trim()), view = await inspect(source)
    if (!view.valid) return response(view, 400)
    await mkdir(dirname(stateFile()), { recursive: true, mode: 0o700 })
    const temp = `${stateFile()}.tmp-${process.pid}-${Date.now()}`
    try {
      await writeFile(temp, JSON.stringify({ source }) + '\n', { mode: 0o600, flag: 'wx' })
      await chmod(temp, 0o600)
      await rename(temp, stateFile())
    } finally { await rm(temp, { force: true }) }
    const deployed = await deployOptional(source)
    const names = [...deployed.deployed, ...deployed.skipped]
    const message = names.length
      ? `已保存并同步可选源码：${names.join('、')}${deployed.errors.length ? `；失败：${deployed.errors.join('；')}` : ''}`
      : `已保存。${deployed.errors.length ? `可选源码同步失败：${deployed.errors.join('；')}` : '没有发现带可选源码的已安装插件。'}`
    return response({ ...view, message, deployed: deployed.deployed, errors: deployed.errors }, deployed.errors.length ? 409 : 200)
  } catch { return response({ error: 'FnDSH 源码路径保存失败' }, 400) }
}
