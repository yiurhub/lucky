// The approval window's diff preview block, split into its own chunk so the
// heavy deps it pulls — diff2html (via DiffCard) and jsdiff (via parseDiff,
// ~85 KB combined) — load only when a request actually carries a diff.
// Most approvals (bash / read / ask) have no diff and never pay for it.
import { DiffCard } from '@lucky/ui-settings-sessions/sessions/diff-viewer.js'
import { parseDiff } from '@lucky/ui-components/diff.js'
import { Icon } from '@lucky/ui-primitives'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

/** Split a path into basename + directory for the diff head's file row. */
function fileBase(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}
function fileDir(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i > 0 ? p.slice(0, i + 1) : ''
}

export default function ApprovalDiff({ raw, onReady }: { raw: string; onReady?: () => void }): React.JSX.Element {
  const t = useT(NS)
  const diff = parseDiff(raw)
  // The diff body renders deferred (DiffCard defer mode) so the window's
  // chrome paints first; DiffCard fires onReady once the body has painted
  // and the window can fit to the real diff width.
  return (
    <div className="approval-diff">
      <div className="approval-diff-head">
        <span className="approval-diff-label">{t('diff.preview')}</span>
        <span className="approval-diff-file" title={diff.fullPath}>
          <Icon name="hard-drive" size={11} />
          <span className="approval-diff-file-name">{fileBase(diff.fullPath)}</span>
          <span className="approval-diff-file-dir">{fileDir(diff.fullPath)}</span>
        </span>
        <span className="approval-diff-stats">
          <span className="is-add">+{diff.insertions}</span>
          <span className="is-del">−{diff.deletions}</span>
        </span>
      </div>
      <DiffCard diff={diff.diff} defaultSideBySide defer onReady={onReady} />
    </div>
  )
}
