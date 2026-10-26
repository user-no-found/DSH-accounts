/** Submit editable per-model intent; the Host checks capabilities and owns persistence. */
import { useEffect, useState } from 'react'
import type { CodexModel, ModelPreference, ModelSettings } from '../shared/contracts.js'
import type { Command } from './commands.js'

export function ModelOptions({ accountId, model, preference, busy, command }: {
  accountId: string; model: CodexModel; preference: ModelPreference | undefined; busy: boolean; command: Command
}) {
  const initial = (): ModelSettings => ({ reasoningEffort: preference?.reasoningEffort ?? 'default', serviceTier: preference?.serviceTier ?? 'default', reasoningSummary: preference?.reasoningSummary ?? 'auto' })
  const [value, setValue] = useState(initial), [dirty, setDirty] = useState(false), [saved, setSaved] = useState(false)
  useEffect(() => {
    setValue({ reasoningEffort: preference?.reasoningEffort ?? 'default', serviceTier: preference?.serviceTier ?? 'default', reasoningSummary: preference?.reasoningSummary ?? 'auto' })
    setDirty(false)
  }, [accountId, model.id, preference?.reasoningEffort, preference?.serviceTier, preference?.reasoningSummary])
  const change = (field: keyof ModelSettings, setting: string) => { setValue(previous => ({ ...previous, [field]: setting })); setDirty(true); setSaved(false) }
  return <details className="cx-model-settings"><summary>请求设置</summary>
    <form onSubmit={event => {
      event.preventDefault()
      void command('settings', { id: accountId, model: model.id, settings: value }).then(ok => { if (ok) { setDirty(false); setSaved(true) } })
    }}>
      <label>默认思考强度<select aria-label={`${model.name} 默认思考强度`} value={value.reasoningEffort} disabled={busy || !model.efforts.length} onChange={event => change('reasoningEffort', event.target.value)}>
        <option value="default">跟随官方默认{model.defaultEffort ? `（${model.defaultEffort}）` : ''}</option>
        {model.efforts.map(effort => <option key={effort} value={effort}>{effort === 'none' ? '关闭思考（none）' : effort}</option>)}
      </select></label>
      <label>速度档位<select aria-label={`${model.name} 速度档位`} value={value.serviceTier} disabled={busy} onChange={event => change('serviceTier', event.target.value)}>
        <option value="default">标准（默认）</option>{model.serviceTiers?.filter(tier => tier.id !== 'default').map(tier => <option key={tier.id} value={tier.id}>{tier.name}{tier.description ? ` · ${tier.description}` : ''}</option>)}
      </select></label>
      <label>思考摘要<select aria-label={`${model.name} 思考摘要`} value={value.reasoningSummary} disabled={busy || !model.efforts.length} onChange={event => change('reasoningSummary', event.target.value)}>
        <option value="auto">自动</option><option value="concise">简洁</option><option value="detailed">详细</option><option value="none">不返回摘要</option>
      </select></label>
      <p>会话中手动选择的思考强度优先。设置仅作用于此账号、此模型的后续请求。</p>
      <p>{model.serviceTiers?.length ? '加速档位可能增加用量，实际可用性由账号权限决定。' : '目录暂未提供加速档位，可同步模型获取最新能力。'}关闭摘要不会关闭模型思考。</p>
      <div className="cx-settings-actions"><button className="cx-primary" type="submit" disabled={busy || !dirty}>保存请求设置</button>{saved && <span role="status">已保存</span>}</div>
    </form>
  </details>
}
