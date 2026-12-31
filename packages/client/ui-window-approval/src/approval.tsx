// Approval window — tool-call interrupt surface. Sibling of the ask window:
// when an LLM tool call pauses for a human decision, this independent OS
// window opens so the verdict is never buried in a settings sub-page or
// clipped by the pet's small rect. macOS-styled: light material, aqua
// primary action, inspector-style args rows.
//
// The window auto-sizes to its content: it measures the body and asks main
// to fit via `approval:resize` (mirrors flyout:resize), so the height is
// whatever the request needs — a bare bash command renders a short window,
// a write with a long diff renders a taller one. The diff itself is the
// session detail's own DiffCard (Shiki + jsdiff), not a local copy.
//
// Verdict surface: "拒绝" / "允许一次" / "允许始终". dsh has no allow-always
// outcome yet, so the always choice persists lucky's allow rule (the rule
// store the approval answerer claims on the next matching call). Close
// discipline: the window NEVER calls window.close() itself.
// `decide` sends the verdict via IPC; main closes the window after the
// reply lands, so the closed-handler reject fallback can't race a genuine
// approve.
//
// The request payload is dsh-user-approval shaped: toolName + opaque
// arguments + the sandbox × preset context that raised the gate (rendered
// as chips, dsh inline-card semantics).

import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { WindowShell } from '@lucky/ui-window/window-shell.js'
import appIcon from '@lucky/assets/favicon.ico'
import { Icon } from '@lucky/ui-primitives'
import { useDragWindow } from '@lucky/ui-primitives'

// The diff preview (and its heavy deps: diff2html + jsdiff) loads only when
// a request carries a diff — most approvals don't, so they skip the chunk.
const ApprovalDiff = lazy(() => import('./approval-diff'))
import { ApprovalRequestSchema, type ApprovalRequest, type ApprovalOption } from '@lucky/contracts/approval-config.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { approvalReply, onApprovalRequest } from '@lucky/client-runtime/events/approval-channel.js'
import createLog from '@lucky/client-runtime/logging.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const log = createLog('approval')

// ─── Structured args rendering ─────────────────────────────────────────
// Tool args arrive as an opaque object. Render them as typed rows instead
// of a JSON dump: code payloads (multi-line strings), chips for string
// arrays, switches for booleans, nested groups for objects.

const MAX_LIST_ROWS = 16

/** Mono code block with a fade-out mask and a show-all toggle for long
 *  payloads (write/edit content, bash commands, ...). */
function CodeBlock({ text }: { text: string }): React.JSX.Element {
  const t = useT(NS)
  const [open, setOpen] = useState(false)
  const lines = text.split('\n')
  const clamped = lines.length > 10 || text.length > 700
  const shown = clamped && !open ? lines.slice(0, 10).join('\n') : text
  return (
    <div className={`approval-code${clamped && !open ? ' is-clamped' : ''}`}>
      <pre>{shown}</pre>
      {clamped ? (
        <button type="button" className="approval-expand" onClick={() => { setOpen(o => !o) }}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={10} />
          {open ? t('code.collapse') : t('code.showAll', { count: lines.length })}
        </button>
      ) : null}
    </div>
  )
}

/** One label → value row. `depth` caps recursion; past it, objects fall
 *  back to a JSON dump so pathological args can't nest forever. */
function ArgRow({ label, value, depth }: { label: string; value: unknown; depth: number }): React.JSX.Element {
  const t = useT(NS)
  if (value == null || value === '') return <></>
  if (typeof value === 'string') {
    if (value.includes('\n') || value.length > 80) {
      return (
        <div className="approval-row">
          <span className="approval-row-label">{label}</span>
          <CodeBlock text={value} />
        </div>
      )
    }
    return (
      <div className="approval-row">
        <span className="approval-row-label">{label}</span>
        <span className="approval-row-value">{value}</span>
      </div>
    )
  }
  if (typeof value === 'number') {
    return (
      <div className="approval-row">
        <span className="approval-row-label">{label}</span>
        <span className="approval-row-value approval-num">{value}</span>
      </div>
    )
  }
  if (typeof value === 'boolean') {
    return (
      <div className="approval-row is-inline">
        <span className="approval-row-label">{label}</span>
        <span className={`approval-switch${value ? ' is-on' : ''}`} aria-hidden>
          <span className="approval-switch-knob" />
        </span>
      </div>
    )
  }
  if (Array.isArray(value)) {
    const rows = value.length > MAX_LIST_ROWS ? value.slice(0, MAX_LIST_ROWS) : value
    return (
      <div className="approval-row">
        <span className="approval-row-label">{label}</span>
        {value.every(v => typeof v === 'string') ? (
          <>
            <span className="approval-row-value approval-chips">
              {rows.map((v, i) => (
                <span key={i} className="approval-chip">
                  {v as string}
                </span>
              ))}
            </span>
            {value.length > MAX_LIST_ROWS && (
              <span className="approval-row-more">{t('rows.more', { count: value.length })}</span>
            )}
          </>
        ) : (
          <div className="approval-group">
            {rows.map((v: unknown, i) => (
              <ArgRow key={i} label={`${i}`} value={v} depth={depth + 1} />
            ))}
            {value.length > MAX_LIST_ROWS && (
              <span className="approval-row-more">{t('rows.more', { count: value.length })}</span>
            )}
          </div>
        )}
      </div>
    )
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v != null && v !== '')
  if (!entries.length) return <></>
  if (depth >= 2) {
    return (
      <div className="approval-row">
        <span className="approval-row-label">{label}</span>
        <pre className="approval-json">{JSON.stringify(value, null, 2)}</pre>
      </div>
    )
  }
  return (
    <div className="approval-row">
      <span className="approval-row-label">{label}</span>
      <div className="approval-group">
        {entries.map(([k, v]) => (
          <ArgRow key={k} label={k} value={v} depth={depth + 1} />
        ))}
      </div>
    </div>
  )
}

/** Top-level args renderer. Non-object args (rare) render as a bare row. */
function ArgsView({ args }: { args: unknown }): React.JSX.Element | null {
  if (args == null || args === '') return null
  if (typeof args !== 'object' || Array.isArray(args)) {
    return (
      <div className="approval-args-ui">
        <div className="approval-row">
          <span className="approval-row-value">{typeof args === 'string' ? args : JSON.stringify(args)}</span>
        </div>
      </div>
    )
  }
  const entries = Object.entries(args as Record<string, unknown>)
  if (!entries.length) return null
  return (
    <div className="approval-args-ui">
      {entries.map(([k, v]) => (
        <ArgRow key={k} label={k} value={v} depth={0} />
      ))}
    </div>
  )
}

// ─── Diff preview ──────────────────────────────────────────────────────
// The backend pre-computes a unified diff for mutating file tools
// (write/edit/update/edit_persona). DiffCard needs the file path + +/-
// counts; the backend patch is `Index:`-style (createPatch), so the path
// comes from the Index: line and the counts are a cheap +/- scan.

// ─── Window ────────────────────────────────────────────────────────────

export function ApprovalWindow(): React.JSX.Element {
  const t = useT(NS)
  const [req, setReq] = useState<ApprovalRequest | null>(null)
  const [approvalToken, setApprovalToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Entrance animation: flipped once on mount. Main shows the window at
  // open (no hidden-until-fit), so the pop-in plays visibly on every
  // fresh popup; a reused, still-open window keeps its current state.
  const [open, setOpen] = useState(false)
  // Guards a double-fire across the button, the X button, and Esc. A ref
  // (not state) so the keydown handler always reads the latest value even
  // though its effect only re-binds on `req`.
  const settled = useRef(false)
  // The thin titlebar is the only OS-drag handle, but a tool-approval card
  // is content-dense, so users grab the header row. Make that row a second
  // drag handle (same hook ask uses) so the window moves from either.
  const headDragRef = useDragWindow<HTMLDivElement>()
  const shellRef = useRef<HTMLDivElement>(null)
  // fit is defined inside the [req] effect below; exposed via this ref so the
  // lazy ApprovalDiff chunk can re-run it after it mounts (its first paint is
  // later than the effect's rAF, so the initial fit misses the diff lines).
  const fitRef = useRef<(() => void) | null>(null)
  /** Re-run the content fit once the deferred diff has painted. Stable
   *  identity so ApprovalDiff's effect doesn't re-fire on every render. */
  const refit = useCallback(() => fitRef.current?.(), [])

  // Entrance pop-in on mount (main reveals the window at open).
  useEffect(() => {
    const id = requestAnimationFrame(() => { setOpen(true) })
    return () => { cancelAnimationFrame(id) }
  }, [])

  // Reuse reset: the previous verdict left `.is-closing` on the shell (the
  // exit animation fills `forwards` -> opacity:0 + pointer-events:none), so
  // a reopened prewarmed window would paint blank. React doesn't clear it on
  // re-render - the className prop (`approval-root is-open`, open stayed
  // true) is unchanged, so reconciliation skips the DOM write and the
  // direct-DMA class persists. Clear it in a layout effect on `req` so it's
  // gone before the browser paints the new request - no flash of the stale
  // approval and no frame of blank opacity:0. No-op on a fresh window
  // (is-closing isn't set until the first verdict).
  useLayoutEffect(() => {
    shellRef.current?.classList.remove('is-closing')
  }, [req])

  useEffect(() => {
    void shell?.approval.bind().then((bound) => { if (bound) setApprovalToken(bound) })
    const offBind = onShellEvent('approval:bind', (next) => {
      if (typeof next === 'string') setApprovalToken(next)
    })
    return offBind
  }, [])

  useEffect(() => {
    if (!approvalToken) return
    const off = onApprovalRequest(approvalToken, (payload) => {
      const parsed = ApprovalRequestSchema.safeParse(payload)
      if (!parsed.success) {
        log.warn({ message: parsed.error.issues[0]?.message }, 'request invalid')
        return
      }
      setReq(parsed.data)
      settled.current = false
      setBusy(false)
    })
    const offCancel = onShellEvent('approval:cancel', () => { decide('deny') })
    return () => { off(); offCancel() }
  }, [approvalToken])

  // Fit once per popup. One rAF after the content is laid out we measure the
  // widest code line + body height and resize exactly once. No observer, no
  // re-fit on later content changes — the window is sized for what it first
  // showed. The window opens at the ask geometry and only grows from here;
  // the min-size clamp in main keeps it from ever shrinking.
  useEffect(() => {
    const root = shellRef.current
    if (!root) return
    let raf = 0
    const fit = (): void => {
      raf = 0
      const titlebar = root.querySelector('.ui-titlebar') as HTMLElement | null
      const scroll = root.querySelector('.approval-scroll') as HTMLElement | null
      const footer = root.querySelector('.approval-footer') as HTMLElement | null
      if (!scroll || !footer) return // waiting state — nothing to fit yet
      // One pass over the diff2html code lines: the args card is
      // self-clamping now (max-height + scroll), so the window sizes to
      // the diff alone. The widest side-by-side line × 2 + chrome is the
      // width each half needs (single-column / args layouts take the same
      // headroom). Floored for readability, capped by the display.
      let widest = 0
      for (const el of scroll.querySelectorAll('.d2h-code-side-line')) {
        widest = Math.max(widest, (el as HTMLElement).scrollWidth)
      }
      const avail = window.screen.availWidth || 1280
      const w = Math.min(Math.max(widest * 2 + 180, 460), Math.round(avail * 0.9), 1440)
      // Mirrors .approval-body: gap 12 + padding-bottom 14.
      const h = (titlebar?.offsetHeight ?? 0) + scroll.scrollHeight + footer.offsetHeight + 28
      void shell?.approval.resize(w, h)
    }
    fitRef.current = fit
    // A diff renders deferred (lazy chunk + diff2html after first paint);
    // its onReady re-fits once it paints. Skip the initial fit here -
    // sizing to the args-only content first would shrink the window, then
    // the diff landing would jump it to a new size. Non-diff approvals
    // (bash / read / ask) fit at once.
    if (!req?.diff) raf = requestAnimationFrame(fit)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      fitRef.current = null
    }
  }, [req])

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (!req) return
      // Esc = reject. No Enter-to-approve: a destructive tool shouldn't fire
      // on an accidental Enter.
      if (e.key === 'Escape') {
        e.preventDefault()
        decide('deny')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [req])

  /** Send a verdict exactly once. Main closes the window after the reply —
   *  the window never self-closes (see file header).
   *
   *  The reply ships after the exit animation plays (EXIT_MS) — main
   *  destroys the window the moment the reply lands, so this is the only
   *  chance to show the pop-out. 170ms on a human decision is nothing. */
  const EXIT_MS = 170
  function decide(behavior: 'allow' | 'deny', option?: ApprovalOption): void {
    if (settled.current) return
    settled.current = true
    setBusy(true)
    const reply: { behavior: 'allow' | 'deny'; option?: ApprovalOption } = { behavior }
    if (option) reply.option = option
    shellRef.current?.classList.add('is-closing')
    window.setTimeout(() => {
      if (approvalToken) approvalReply(approvalToken, reply)
      void shell?.approval.close()
    }, EXIT_MS)
  }

  const args = req?.arguments
  // File-mutating tools carry their whole payload inside the diff — the
  // args rows would just repeat it, so hide them whenever a diff rendered.
  // No tool-name list: if the diff is missing the args show as fallback.
  const hideArgs = !!req?.diff

  return (
    <div ref={shellRef} className={`approval-root${open ? ' is-open' : ''}`}>
      <WindowShell
        title={t('title')}
        icon={<img src={appIcon} alt="Lucky" />}
        aside={req ? t('aside.pending') : t('aside.idle')}
        onClose={() => { decide('deny') }}
        bodyClassName="approval-body"
        className="approval-shell"
        // The titlebar is the verdict window's drag handle + reject-X —
        // shell-only. A browser tab draws its own chrome.
        showTitlebar={shell !== null}
      >
        {req ? (
          <>
            <div className="approval-scroll">
              <div className="approval-head" ref={headDragRef} data-drag-handle>
                <span className="approval-head-icon" aria-hidden>
                  <Icon name="alert-triangle" size={15} />
                </span>
                <span className="approval-tool">{req.toolName}</span>
                {(req.sandbox || req.preset) && (
                  <span className="approval-ctx">
                    {req.sandbox && (
                      <span className="approval-chip" title={t('sandbox')}>
                        {req.sandbox}
                      </span>
                    )}
                    {req.preset && (
                      <span className="approval-chip" title={t('preset')}>
                        {req.preset}
                      </span>
                    )}
                  </span>
                )}
              </div>
              {req.reason && <p className="approval-reason">{req.reason}</p>}
              {args !== undefined && args !== null && args !== '' && !hideArgs && (
                <div className="approval-args-wrap">
                  <div className="approval-args-label">{t('args')}</div>
                  <ArgsView args={args} />
                </div>
              )}
              {req.diff && (
                <Suspense fallback={null}>
                  <ApprovalDiff raw={req.diff} onReady={refit} />
                </Suspense>
              )}
            </div>
            <div className="approval-footer">
              <div className="approval-actions">
                <button
                  type="button"
                  className="approval-btn is-reject"
                  disabled={busy}
                  onClick={() => { decide('deny', 'rejected') }}
                >
                  {t('deny')}
                </button>
                <button
                  type="button"
                  className="approval-btn is-ghost"
                  disabled={busy}
                  aria-busy={busy || undefined}
                  onClick={() => { decide('allow', 'allowed-once') }}
                >
                  {busy ? (
                    <span className="ui-loading-inline">
                      <span className="ui-loading-glyph" aria-hidden="true">✶</span>
                      {t('allowOnce')}
                    </span>
                  ) : t('allowOnce')}
                </button>
                <button
                  type="button"
                  className="approval-btn is-approve"
                  disabled={busy}
                  onClick={() => { decide('allow', 'allowed-always') }}
                >
                  {t('allowAlways')}
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="approval-waiting">
            <span className="approval-waiting-glyph" aria-hidden>
              §
            </span>
            <p>{t('waiting')}</p>
          </div>
        )}
      </WindowShell>
    </div>
  )
}
