/** Group account services in one native, theme-aware balance panel. */
import { useEffect, useState } from 'react'
import { CodexPanel } from './codex-panel.js'
import { DeepSeekPanel } from './deepseek-panel.js'
import { DshSourcePanel } from './dsh-source-panel.js'
import { OpenCodePanel } from './opencode-panel.js'
import { useSnapshot } from './snapshots.js'
type Service = 'dsh' | 'codex' | 'deepseek' | 'opencode'
/** The Host reports `supported: false` outside FnDSH; older builds omit the flag, so default to showing it. */
function parseCapability(value: unknown): { supported: boolean } {
  if (typeof value !== 'object' || value === null) throw new Error('DSH 源码状态格式无效')
  return { supported: (value as Record<string, unknown>).supported !== false }
}
export function AccountsPage() {
  const [service, setService] = useState<Service>('dsh')
  const { snapshot: capability } = useSnapshot('api/fndsh-accounts/dsh-source', parseCapability, 60000)
  const sourceSupported = capability?.supported !== false
  const current: Service = service === 'dsh' && !sourceSupported ? 'codex' : service
  useEffect(() => { if (!sourceSupported && service === 'dsh') setService('codex') }, [sourceSupported, service])
  return <main className="fndsh-accounts">
    <header className="cx-panel-heading"><span className="cx-eyebrow">DSH</span><h1>账号与余额</h1><p>管理账号、余额和官方额度。</p></header>
    <div className="cx-workspace"><nav className="cx-service-nav" aria-label="账号方式">
      {sourceSupported && <button aria-current={current === 'dsh' ? 'page' : undefined} onClick={() => setService('dsh')}>DSH</button>}
      <button aria-current={current === 'codex' ? 'page' : undefined} onClick={() => setService('codex')}>Codex</button>
      <button aria-current={current === 'deepseek' ? 'page' : undefined} onClick={() => setService('deepseek')}>DeepSeek</button>
      <button aria-current={current === 'opencode' ? 'page' : undefined} onClick={() => setService('opencode')}>OpenCode</button>
    </nav><div className="cx-service-content">{current === 'dsh' ? <DshSourcePanel /> : current === 'codex' ? <CodexPanel /> : current === 'deepseek' ? <DeepSeekPanel /> : <OpenCodePanel />}</div></div>
  </main>
}
