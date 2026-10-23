/** Official mark from the Codex documentation, bundled locally for all plugin surfaces. */
import icon from '../../icon.svg'
export function CodexIcon({ size = 20 }: { size?: number }) {
  return <img src={icon} width={size} height={size} alt="" aria-hidden="true" className="cx-codex-icon" />
}
/** Match the neighboring panel icon instead of the host's smaller default glyph. */
export function SidebarCodexIcon() { return <CodexIcon size={20} /> }
