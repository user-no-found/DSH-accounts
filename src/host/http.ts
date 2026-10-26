/** Preserve the authenticated bridge's trusted Host while checking browser mutation origins. */
export function mutationOriginAllowed(request: Request): boolean {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false
  const origin = request.headers.get('origin')
  if (!origin) return true
  try {
    const source = new URL(origin), host = request.headers.get('host') ?? new URL(request.url).host
    return ['http:', 'https:'].includes(source.protocol) && !source.username && !source.password
      && source.host === new URL(`${source.protocol}//${host}`).host
  } catch { return false }
}
export const response = (value: unknown, status = 200): Response => Response.json(value, {
  status, headers: { 'cache-control': 'no-store' },
})
