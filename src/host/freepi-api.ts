/** Authenticated free-pi login/status commands for the account panel. */
import type { FreePiManager } from './freepi.js'
import type { FreePiSnapshot } from '../shared/freepi.js'
import { mutationOriginAllowed, response } from './http.js'
const DISABLED: FreePiSnapshot = { state: 'disabled', models: [], clientVersion: '' }
export async function freepiApi(manager: FreePiManager | undefined, request: Request): Promise<Response> {
  if (!manager) return request.method === 'GET' ? response(DISABLED) : response({ error: 'Free Pi 已在插件配置中关闭（freePiEnabled: false）' }, 409)
  if (request.method === 'GET') return response(await manager.view(true))
  if (request.method !== 'POST') return response({ error: '不支持的请求方法' }, 405)
  if (!mutationOriginAllowed(request)) return response({ error: '请求来源无效' }, 403)
  if (!request.headers.get('content-type')?.startsWith('application/json')) return response({ error: '需要 JSON 请求' }, 415)
  const raw = await request.text()
  if (raw.length > 4096) return response({ error: '请求内容过大' }, 413)
  try {
    const body = JSON.parse(raw) as Record<string, unknown>
    if (body.action === 'login') return response(await manager.startLogin())
    if (body.action === 'poll') return response(await manager.pollLogin())
    if (body.action === 'logout') return response(await manager.logout())
    if (body.action === 'cancel') return response(await manager.cancelLogin())
    if (body.action === 'refresh') return response(await manager.refresh())
    if (body.action === 'ad-shown') return response(await manager.reportAd())
    return response({ error: 'Free Pi 操作无效' }, 400)
  } catch (error) {
    return response({ error: error instanceof Error ? error.message : 'Free Pi 操作未完成' }, 400)
  }
}
