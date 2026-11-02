/** Bounded JSON transport to the OpenCode Console and Go inference gateway. */
import { object } from '../protocol-values.js'
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 20_000
export interface JsonResponse {
  status: number
  body: unknown
}
export type Request = typeof fetch
/** Parse one HTTP JSON answer with a bounded body and no redirects that could leak credentials. */
export async function requestJson(request: Request, url: string, init: RequestInit, signal?: AbortSignal): Promise<JsonResponse> {
  let response: Response
  try {
    response = await request(url, { ...init, redirect: 'error', signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (error) {
    if (signal?.aborted) throw new Error('OpenCode 请求已取消')
    if (error instanceof Error && error.name === 'TimeoutError') throw new Error('OpenCode 请求超时')
    throw new Error('无法连接 OpenCode，请检查网络后重试')
  }
  let text: string
  try { text = await response.text() } catch { throw new Error('OpenCode 响应读取失败') }
  if (text.length > MAX_RESPONSE_BYTES) throw new Error('OpenCode 返回内容过大')
  let body: unknown
  if (text) {
    try { body = JSON.parse(text) } catch { throw new Error('OpenCode 返回格式无效') }
  }
  return { status: response.status, body }
}
/** The machine-readable error code of an official error body, when it has one. */
export function errorCode(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const error = object(body).error
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && !Array.isArray(error)) {
    const code = object(error).error ?? object(error).type ?? object(error).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}
