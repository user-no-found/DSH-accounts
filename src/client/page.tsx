/** Group account services in one native, theme-aware balance panel. */
import { useState } from 'react'
import { CodexPanel } from './codex-panel.js'
import { DeepSeekPanel } from './deepseek-panel.js'
export function AccountsPage() {
  const [service, setService] = useState<'codex' | 'deepseek'>('codex')
  return <main className="fndsh-accounts">
    <header className="cx-panel-heading"><span className="cx-eyebrow">DSH</span><h1>账号与余额</h1><p>管理账号、余额和官方额度。</p></header>
    <div className="cx-workspace"><nav className="cx-service-nav" aria-label="账号方式">
      <button aria-current={service === 'codex' ? 'page' : undefined} onClick={() => setService('codex')}>Codex</button>
      <button aria-current={service === 'deepseek' ? 'page' : undefined} onClick={() => setService('deepseek')}>DeepSeek</button>
    </nav><div className="cx-service-content">{service === 'codex' ? <CodexPanel /> : <DeepSeekPanel />}</div></div>
  </main>
}
