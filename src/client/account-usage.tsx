/** Render official subscription windows, activity and explicitly confirmed reset actions. */
import { formatDateTime, formatTime } from '../shared/time.js'
import { useState } from 'react'
import type { CodexAccountStatus, LimitWindow } from '../shared/account-status.js'
import type { Command } from './commands.js'
import { requestId } from '../shared/request-id.js'

const time = (seconds: number | null) => seconds === null ? '官方未提供重置时间' : formatDateTime(seconds * 1000)
const count = (value: number | null | undefined) => value == null ? '未提供' : new Intl.NumberFormat().format(value)
function windowLabel(value: LimitWindow, index: number): string {
  const minutes = value.durationMinutes
  if (minutes === 10080) return '每周额度'
  if (minutes !== null && minutes > 0) return minutes % 1440 === 0 ? `${minutes / 1440} 天额度` : minutes % 60 === 0 ? `${minutes / 60} 小时额度` : `${minutes} 分钟额度`
  return `额度窗口 ${index + 1}`
}
export function AccountUsage({ id, state, busy, command }: {
  id: string; state: CodexAccountStatus | undefined; busy: boolean; command: Command
}) {
  const [intent, setIntent] = useState<{ key: string; creditId: string | null } | null>(null)
  const limits = state?.limits, activity = state?.activity
  const cards = limits?.value?.resetCredits
  const eligible = cards?.credits?.filter(card => card.status === 'available' && card.resetType === 'codexRateLimits'
    && (card.expiresAt === null || card.expiresAt * 1000 > Date.now())) ?? []
  const begin = (creditId: string | null) => setIntent({ key: requestId(), creditId })
  const reset = async () => {
    if (!intent) return
    if (await command('reset-quota', { id, creditId: intent.creditId, idempotencyKey: intent.key, confirmed: true })) setIntent(null)
  }
  const outcome = state?.reset?.outcome
  return <section className="cx-usage" aria-label="官方用量与额度">
    <div className="cx-section-title"><h3>官方用量与额度</h3><span>{limits?.updatedAt ? `更新于 ${formatTime(limits.updatedAt)}` : '等待官方查询'}</span></div>
    {(limits?.cached || limits?.refreshing) && <p className="cx-footnote" role="status">{limits.refreshing ? '正在后台更新' : '上次保存的结果'}{limits.value ? ' · 当前显示上次成功数据' : ''}</p>}
    {limits?.status === 'failed' && <p className="cx-notice" role="status">{limits.error}</p>}
    {limits?.value ? limits.value.buckets.map(bucket => <div className="cx-limit-bucket" key={bucket.id}>
      <strong>{bucket.name ?? (bucket.id === 'codex' ? 'Codex' : bucket.id)}</strong>
      {[bucket.primary, bucket.secondary].map((window, index) => window && <div className="cx-limit" key={index}>
        <div><span>{windowLabel(window, index)}</span><b>剩余 {window.remainingPercent}%</b></div>
        <progress aria-label={`${windowLabel(window, index)}剩余`} max={100} value={window.remainingPercent} />
        <small>{time(window.resetsAt)}</small>
      </div>)}
      {!bucket.primary && !bucket.secondary && <p>官方未提供额度窗口</p>}
      {bucket.credits && <p>积分：{bucket.credits.unlimited ? '官方标记为不限量' : bucket.credits.balance ?? '余额未提供'}</p>}
    </div>) : <p>{limits?.status === 'failed' ? '暂时无法读取额度' : '尚未获取官方额度'}</p>}
    <div className="cx-resets"><strong>重置卡 <span>{cards ? `${cards.availableCount} 张可用` : '官方未提供'}</span></strong>
      {eligible.map(card => <div className="cx-reset-card" key={card.id}><div><span>{card.title ?? '额度重置卡'}</span>
        {card.description && <p>{card.description}</p>}<small>{card.expiresAt ? `有效期至 ${time(card.expiresAt)}` : '官方未提供到期时间'}</small></div>
        <button disabled={busy || intent !== null || limits?.status !== 'ready'} onClick={() => begin(card.id)}>使用重置卡</button></div>)}
      {cards && cards.availableCount > 0 && !cards.credits?.length && <button disabled={busy || intent !== null || limits?.status !== 'ready'} onClick={() => begin(null)}>使用一张重置卡</button>}
      {intent && <div className="cx-reset-confirm" role="alertdialog" aria-label="使用重置卡确认"><p>消耗此账号的一张重置卡，重置官方允许恢复的额度窗口？</p>
        <div className="cx-actions"><button className="cx-primary" disabled={busy} onClick={() => void reset()}>确认使用</button><button disabled={busy} onClick={() => setIntent(null)}>取消</button></div></div>}
      {outcome && <p role="status">{{ reset: '额度已重置', alreadyRedeemed: '此操作已成功完成', nothingToReset: '官方返回：当前没有可重置的额度窗口', noCredit: '官方返回：没有可用重置卡' }[outcome]}</p>}
    </div>
    <details className="cx-activity"><summary>账号活动统计</summary>
      {activity?.status === 'failed' && <p>{activity.error}</p>}
      <dl><div><dt>累计 Token</dt><dd>{count(activity?.value?.lifetimeTokens)}</dd></div><div><dt>最高单日 Token</dt><dd>{count(activity?.value?.peakDailyTokens)}</dd></div>
        <div><dt>连续使用天数</dt><dd>{count(activity?.value?.currentStreakDays)}</dd></div></dl>
      {activity?.value?.daily?.slice(-7).map(day => <p key={day.date}>{day.date} · {count(day.tokens)} Token</p>)}
    </details>
  </section>
}
