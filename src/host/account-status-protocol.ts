/** Project the installed official Codex account protocol without inferring absent quotas. */
import type { AccountActivity, AccountLimits, LimitBucket, LimitWindow, ResetCredit } from '../shared/account-status.js'
import { object } from './protocol-values.js'

const text = (value: unknown): string | null => typeof value === 'string' && value.length <= 4096 ? value : null
function integer(value: unknown): number | null {
  if (value == null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('官方额度数值无效')
  return value
}
function window(value: unknown): LimitWindow | null {
  if (value == null) return null
  const row = object(value), usedPercent = integer(row.usedPercent)
  if (usedPercent === null) throw new Error('官方额度百分比缺失')
  return { usedPercent, remainingPercent: Math.max(0, 100 - usedPercent),
    durationMinutes: integer(row.windowDurationMins), resetsAt: integer(row.resetsAt) }
}
function bucket(value: unknown, fallback: string): LimitBucket {
  const row = object(value)
  let credits = null
  if (row.credits != null) {
    const raw = object(row.credits)
    if (typeof raw.hasCredits !== 'boolean' || typeof raw.unlimited !== 'boolean') throw new Error('官方积分格式无效')
    const balance = text(raw.balance)
    if (balance !== null && !/^-?\d+(?:\.\d+)?$/.test(balance)) throw new Error('官方积分余额无效')
    credits = { hasCredits: raw.hasCredits, unlimited: raw.unlimited, balance }
  }
  return { id: text(row.limitId) || fallback, name: text(row.limitName), plan: text(row.planType),
    primary: window(row.primary), secondary: window(row.secondary), credits }
}
function resetCredit(value: unknown): ResetCredit {
  const row = object(value), id = text(row.id), grantedAt = integer(row.grantedAt)
  if (!id || grantedAt === null || typeof row.status !== 'string' || typeof row.resetType !== 'string') throw new Error('官方重置卡格式无效')
  return { id, title: text(row.title), description: text(row.description), status: row.status,
    resetType: row.resetType, grantedAt, expiresAt: integer(row.expiresAt) }
}
export function parseLimits(value: unknown): AccountLimits {
  const data = object(value)
  const rows = data.rateLimitsByLimitId == null ? null : object(data.rateLimitsByLimitId)
  const buckets = rows && Object.keys(rows).length ? Object.entries(rows).map(([id, raw]) => bucket(raw, id))
    : [bucket(data.rateLimits, 'codex')]
  let resetCredits = null
  if (data.rateLimitResetCredits != null) {
    const raw = object(data.rateLimitResetCredits), availableCount = integer(raw.availableCount)
    if (availableCount === null || raw.credits != null && !Array.isArray(raw.credits)) throw new Error('官方重置卡汇总无效')
    resetCredits = { availableCount, credits: raw.credits == null ? null : (raw.credits as unknown[]).map(resetCredit) }
  }
  return { buckets, resetCredits }
}
export function parseActivity(value: unknown): AccountActivity {
  const data = object(value), summary = object(data.summary)
  const daily = data.dailyUsageBuckets
  if (daily != null && !Array.isArray(daily)) throw new Error('官方每日用量格式无效')
  return { lifetimeTokens: integer(summary.lifetimeTokens), peakDailyTokens: integer(summary.peakDailyTokens),
    currentStreakDays: integer(summary.currentStreakDays), longestStreakDays: integer(summary.longestStreakDays),
    daily: daily == null ? null : (daily as unknown[]).map(value => {
      const row = object(value), tokens = integer(row.tokens)
      if (typeof row.startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.startDate) || tokens === null) throw new Error('官方每日用量数值无效')
      return { date: row.startDate, tokens }
    }) }
}
