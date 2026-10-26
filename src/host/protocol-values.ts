/** Validate JSON objects crossing the official account and local HTTP boundaries. */
export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('返回数据格式无效')
  return value as Record<string, unknown>
}
