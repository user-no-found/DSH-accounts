/** Render the official OpenCode Go allowance windows and Console monthly budgets. */
import { formatDateTime } from '../shared/time.js'
import type { OpenCodeBudgetView, OpenCodeMeterView, OpenCodeUsageView } from '../shared/opencode.js'
const windows: readonly { key: 'rolling' | 'weekly' | 'monthly'; label: string }[] = [
  { key: 'rolling', label: '5 小时额度' },
  { key: 'weekly', label: '每周额度' },
  { key: 'monthly', label: '每月额度' },
]
const remaining = (meter: OpenCodeMeterView): number => Math.max(0, Math.min(100, 100 - meter.percent))
const dollars = (value: number): string => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD',
  maximumFractionDigits: 2 }).format(value)
function Budget({ budget }: { budget: OpenCodeBudgetView }) {
  const percent = budget.limit > 0 ? Math.min(100, (budget.spent / budget.limit) * 100) : 100
  return <div className="cx-limit cx-budget"><div><span>{budget.label}</span><b>{dollars(budget.spent)} / {dollars(budget.limit)}</b></div>
    <progress aria-label={`${budget.label}预算已用`} max={100} value={percent} />
    <small>预算重置于 {formatDateTime(budget.resetsAt)}</small></div>
}
export function OpenCodeUsage({ usage, busy, refresh }: {
  usage: OpenCodeUsageView | undefined; busy: boolean; refresh(): void
}) {
  const loading = usage?.refreshing
  return <section className="cx-usage" aria-label="OpenCode Go 官方额度">
    <div className="cx-section-title"><h3>OpenCode Go 额度与预算</h3><span>{usage?.updatedAt ? `更新于 ${formatDateTime(usage.updatedAt)}` : '等待官方查询'}</span></div>
    {loading && <p className="cx-footnote" role="status">正在向 OpenCode 查询额度…</p>}
    {usage?.cached && <p className="cx-footnote" role="status">上次保存的结果 · 后台正在更新</p>}
    {usage?.status === 'failed' && <p className="cx-notice" role="status">{usage.error ?? '官方额度查询失败，请重试'}</p>}
    {usage?.go ? <div className="cx-limit-bucket">{windows.map(({ key, label }) => {
      const meter = usage.go![key], left = remaining(meter)
      return <div className="cx-limit" key={key}><div><span>{label}{meter.limited ? ' · 已限流' : ''}</span><b>剩余 {left}%</b></div>
        <progress aria-label={`${label}剩余`} max={100} value={left} />
        <small>{meter.limited ? `额度已用尽，` : ''}重置于 {formatDateTime(meter.resetsAt)}</small></div>
    })}</div> : usage && usage.status !== 'failed' && <p>尚未获取 OpenCode Go 额度</p>}
    {usage?.budgets && usage.budgets.length > 0 && <div className="cx-limit-bucket"><div className="cx-section-title"><h3>Console 月度预算</h3><span>{usage.budgets.length} 项</span></div>
      {usage.budgets.map(budget => <Budget budget={budget} key={budget.id} />)}</div>}
    {usage?.budgetError && <p className="cx-footnote" role="status">预算查询未完成：{usage.budgetError}</p>}
    <div className="cx-actions"><button disabled={busy} onClick={refresh}>刷新额度</button></div>
  </section>
}
