/** Official mark from the Codex documentation, bundled locally for all plugin surfaces. */
import icon from '../../icon.svg'
export function CodexIcon({ size = 20 }: { size?: number }) {
  return <img src={icon} width={size} height={size} alt="" aria-hidden="true" className="cx-codex-icon" />
}
/** Follow the native sidebar's expanded and collapsed icon sizes. */
export function SidebarCodexIcon({ size = 16 }: { size?: number }) { return <CodexIcon size={size} /> }
