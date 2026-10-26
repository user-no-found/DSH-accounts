/** Exact decimal arithmetic for observed wallet changes; no floating-point money. */
function parts(value: string): { amount: bigint; scale: number } {
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || value.length > 100) throw new Error('金额格式无效')
  const [mantissa = '', power] = value.toLowerCase().split('e'), exponent = power === undefined ? 0 : Number(power)
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) throw new Error('金额指数无效')
  const negative = mantissa.startsWith('-'), raw = negative ? mantissa.slice(1) : mantissa
  const [whole, fraction = ''] = raw.split('.')
  const amount = BigInt((whole || '0') + fraction) * (negative ? -1n : 1n), scale = fraction.length - exponent
  return scale < 0 ? { amount: amount * 10n ** BigInt(-scale), scale: 0 } : { amount, scale }
}
function format(amount: bigint, scale: number): string {
  const negative = amount < 0n, raw = (negative ? -amount : amount).toString().padStart(scale + 1, '0')
  const value = scale ? `${raw.slice(0, -scale)}.${raw.slice(-scale)}`.replace(/\.?0+$/, '') : raw
  return (negative && amount !== 0n ? '-' : '') + value
}
export function addMoney(a: string, b: string): string {
  const left = parts(a), right = parts(b), scale = Math.max(left.scale, right.scale)
  return format(left.amount * 10n ** BigInt(scale - left.scale) + right.amount * 10n ** BigInt(scale - right.scale), scale)
}
export function normalizedMoney(value: string): string { const raw = parts(value); return format(raw.amount, raw.scale) }
export function subtractMoney(a: string, b: string): string { return addMoney(a, b.startsWith('-') ? b.slice(1) : '-' + b) }
export function positiveMoney(value: string): boolean { return parts(value).amount > 0n }
export function ceilMoney(value: string, multiple: number): string {
  if (!Number.isSafeInteger(multiple) || multiple < 1) throw new Error('充值单位无效')
  const raw = parts(value), unit = BigInt(multiple), divisor = 10n ** BigInt(raw.scale) * unit
  return ((raw.amount / divisor + (raw.amount % divisor > 0n ? 1n : 0n)) * unit).toString()
}
