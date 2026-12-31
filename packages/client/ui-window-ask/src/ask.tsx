// Ask window — LLM 中断提问窗口. All tunable params (window geometry /
// anchor offset / behaviour / style tokens / copy) come from
// @lucky/contracts/ask-config. AskConfig is bound as `--ask-*` CSS vars on root;
// the stylesheet only reads `var(--ask-*)`.
//
// Layout: 460×540 frameless + in-window Titlebar (shell only — a browser
// tab draws its own chrome).
// CC AskUserQuestion parity — Tabs over question headers + per-question
// option list with multi-select toggle + final Submit tab summarising
// every answer. Single-question asks ride the same path with one tab.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { WindowShell } from '@lucky/ui-window/window-shell.js'
import appIcon from '@lucky/assets/favicon.ico'
import { Icon, Tabs, TextInput } from '@lucky/ui-primitives'
import {
  ASK_DEFAULTS,
  AskAnyRequestSchema,
  mergeAskConfig,
  romanize,
  type AskAnyRequest,
  type AskConfig,
  type AskQuestion,
  type AskReply,
  type AskUserQuestionAnswerItem,
} from '@lucky/contracts/ask-config.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { askReply, onAskRequest } from '@lucky/client-runtime/events/ask-channel.js'
import createLog from '@lucky/client-runtime/logging.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const log = createLog('ask')

/** Hash a string to a stable 3-digit "№" stamp shown in the titlebar.
 *  Same message → same № across reopens. Purely cosmetic. */
function hashStr(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return h
}

export interface AskWindowProps {
  /** Persona-specific AskConfig overrides. Deep-merged over
   *  ASK_DEFAULTS; pass `undefined` to use defaults. */
  configOverride?: Partial<AskConfig>
}

/** Multi-question view — dsh-user-questions parity. Tabs over question
 *  headers + per-question option list (dsh `AskUserQuestionItem`:
 *  id-keyed, options optional — an optionless question answers through
 *  the free-text field alone — with `detail` copy and a "(推荐)"
 *  recommendation badge split off the option label). Multi-select
 *  accumulates labels; single-select auto-advances on pick. Every
 *  question keeps a free-text "other" field, as the dsh composer does;
 *  a single-select custom answer submits as `custom` with `selected`
 *  cleared, matching dsh's answer encoding. */
function MultiQuestionView({
  questions,
  onSubmit,
  disabled,
}: {
  questions: AskQuestion[]
  onSubmit: (answers: AskUserQuestionAnswerItem[]) => void
  disabled: boolean
}): React.JSX.Element {
  const t = useT(NS)
  // Single, non-multi-select question: hide Submit tab and auto-submit
  // on pick — the UX never makes the user click a redundant button when
  // there's only one choice to make.
  const isSingleNonMulti = questions.length === 1 && !questions[0].multiSelect
  // dsh ids: fall back to the question text when the loop supplied none.
  // Tolerates a missing question: the submit tab indexes one past the end of
  // the list, and a blank window is a worse failure than an empty draft.
  const qid = (q: AskQuestion | undefined): string => q?.id ?? q?.question ?? ''
  type Draft = { selected: string[]; custom: string }
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => ({}))
  const [idx, setIdx] = useState(0)

  const draftOf = (q: AskQuestion | undefined): Draft => drafts[qid(q)] ?? { selected: [], custom: '' }
  const setDraft = (q: AskQuestion, next: Draft): void => {
    setDrafts(d => ({ ...d, [qid(q)]: next }))
  }
  const answered = (d: Draft): boolean => d.selected.length > 0 || d.custom.trim() !== ''

  /** dsh labels may carry a "(recommended|推荐)" suffix — split it off
   *  for the badge without changing the answer value. */
  function splitRecommended(label: string): { label: string; recommended: boolean } {
    const m = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i.exec(label)
    return m ? { label: label.slice(0, m.index), recommended: true } : { label, recommended: false }
  }

  /** Auto-advance to the next unanswered question when the user picks
   *  on a single-select question — keeps the user's hands on Enter. */
  function pick(question: AskQuestion, label: string): void {
    if (disabled) return
    if (question.multiSelect) {
      const cur = draftOf(question)
      const selected = cur.selected.includes(label)
        ? cur.selected.filter(l => l !== label)
        : [...cur.selected, label]
      setDraft(question, { ...cur, selected })
      return
    }
    // Radio: single label, then advance.
    const next: Draft = { selected: [label], custom: '' }
    setDraft(question, next)
    if (isSingleNonMulti) {
      // Auto-submit rides the just-built draft: setDraft is async, so a
      // plain submit() would read the pre-pick state and ship an empty
      // answer (dsh then records the question as unanswered).
      submit({ id: qid(question), draft: next })
      return
    }
    setIdx(nextUnanswered(idx) ?? questions.length)
  }

  function nextUnanswered(from: number): number | null {
    for (let i = from + 1; i < questions.length; i++) {
      if (!answered(draftOf(questions[i]))) return i
    }
    // Re-scan from start in case the user went backwards.
    for (let i = 0; i < from; i++) {
      if (!answered(draftOf(questions[i]))) return i
    }
    return null
  }

  /** dsh answer encoding: a single-select custom answer clears
   *  `selected` and ships `custom`; multi-select may carry both.
   *  `picked` supplies the draft for a just-made selection — the
   *  auto-submit path runs before that setDraft state commit. */
  function submit(picked?: { id: string; draft: Draft }): void {
    onSubmit(
      questions.map((q) => {
        const d = picked && picked.id === qid(q) ? picked.draft : draftOf(q)
        const custom = d.custom.trim()
        return {
          id: qid(q),
          selected: custom === '' || q.multiSelect === true ? d.selected : [],
          ...(custom === '' ? {} : { custom }),
        }
      }),
    )
  }

  const tabItems = questions.map((q, i) => ({
    value: String(i),
    label: q.header || `Q${i + 1}`,
  }))
  if (!isSingleNonMulti) {
    tabItems.push({ value: 'submit', label: t('tab.submit') })
  }

  const allAnswered = questions.every(q => answered(draftOf(q)))
  const currentQuestion = questions[idx]
  const isSubmitTab = !isSingleNonMulti && idx === questions.length
  // On the submit tab `idx` is one past the end, so there is no question to take
  // a draft from: reading one ran `qid(undefined)` and blanked the whole window
  // on a multi-question ask's last step. The submit tab renders its own summary
  // and never touches this draft.
  const currentDraft = (currentQuestion as (typeof questions)[number] | undefined) === undefined
    ? { selected: [], custom: '' }
    : draftOf(currentQuestion)

  return (
    <div className="ask-mq">
      <Tabs
        items={tabItems}
        value={isSubmitTab ? 'submit' : String(idx)}
        onValueChange={(v) => { setIdx(v === 'submit' ? questions.length : Number(v)) }}
      />
      {!isSubmitTab ? (
        <div className="ask-mq-question">
          <p className="ask-msg">{currentQuestion.question}</p>
          {currentQuestion.detail && <p className="ask-detail">{currentQuestion.detail}</p>}
          <ul className="ask-options">
            {(currentQuestion.options ?? []).map((opt, i) => {
              const checked = currentDraft.selected.includes(opt.label)
              const display = splitRecommended(opt.label)
              return (
                <li
                  key={opt.label}
                  className="ask-option-row"
                  style={{ '--row-delay': `${i * cfg_behavior().optionStaggerMs}ms` } as React.CSSProperties}
                >
                  <button
                    type="button"
                    className={`ask-option${checked ? ' is-checked' : ''}`}
                    data-ask-option
                    disabled={disabled}
                    onClick={() => { pick(currentQuestion, opt.label) }}
                  >
                    <span className="ask-option-numeral" aria-hidden>
                      {romanize(i + 1, cfg_behavior().maxRomanOptions)}.
                    </span>
                    <span className="ask-option-text">
                      <span className="ask-option-line">
                        <span className="ask-option-label">{display.label}</span>
                        {display.recommended && <Tag tone="info">{t('recommended')}</Tag>}
                        {opt.description && <span className="ask-option-desc">{opt.description}</span>}
                        {checked && currentQuestion.multiSelect && (
                          <span className="ask-option-check" aria-hidden>
                            ✓
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="ask-option-arrow" aria-hidden>
                      <Icon name="arrow-right" size={11} />
                    </span>
                  </button>
                </li>
              )
            })}
            {/* dsh-parity free-text field — always offered. Enter
                advances or submits; a single-select custom answer is
                the answer itself. */}
            <li className="ask-option-row ask-other-row">
              <span className="ask-option-numeral" aria-hidden>
                ※
              </span>
              <div className="ask-other-input">
                <TextInput
                  type="text"
                  className={`ask-other-field${currentDraft.custom.trim() ? ' is-checked' : ''}`}
                  placeholder={currentQuestion.multiSelect ? t('customPlaceholderMulti') : t('customPlaceholder')}
                  aria-label={currentQuestion.multiSelect ? t('customAnswerMulti') : t('customAnswer')}
                  disabled={disabled}
                  value={currentDraft.custom}
                  onValueChange={(value) => {
                    setDraft(currentQuestion, { ...currentDraft, custom: value })
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      if (isSingleNonMulti || !currentQuestion.multiSelect) {
                        submit()
                        return
                      }
                      setIdx(nextUnanswered(idx) ?? questions.length)
                    }
                  }}
                />
              </div>
            </li>
          </ul>
          {currentQuestion.multiSelect && <div className="ask-mq-multi-hint">{t('multiHint')}</div>}
        </div>
      ) : (
        <div className="ask-mq-submit">
          <div className="ask-letter">
            <p className="ask-msg">{t('review.title')}</p>
          </div>
          <ul className="ask-options">
            {questions.map((q) => {
              const d = draftOf(q)
              const parts = [...d.selected, ...(d.custom.trim() ? [d.custom.trim()] : [])]
              return (
                <li key={qid(q)} className="ask-option-row">
                  <span className="ask-option-numeral" aria-hidden>
                    ·
                  </span>
                  <span className="ask-option-text">
                    <span>
                      <strong>{q.header || q.question}{t('summary.separator')}</strong>
                      {parts.join(' · ') || <em>—</em>}
                    </span>
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {/* Sticky footer — Submit button stays visible across all
          questions + the review tab. Single-question non-multi already
          auto-submits on pick (isSingleNonMulti), so the footer is
          hidden in that one case to avoid a redundant button. */}
      {!isSingleNonMulti && (
        <div className="ask-mq-footer">
          <button
            type="button"
            className="ask-mq-submit-btn"
            disabled={disabled || (isSubmitTab && !allAnswered)}
            onClick={() => {
              if (!isSubmitTab) {
                // From a question tab: advance to next unanswered,
                // or jump straight to the Submit tab when fully done.
                if (allAnswered) setIdx(questions.length)
                else setIdx(nextUnanswered(idx) ?? idx)
                return
              }
              submit()
            }}
          >
            <span className="ask-mq-submit-stamp" aria-hidden>
              <Icon name="send" size={11} />
            </span>
            <span className="ask-mq-submit-label">
              {!isSubmitTab
                ? (allAnswered ? t('footer.submitAll') : t('footer.next'))
                : allAnswered ? t('footer.submit') : t('footer.unanswered')}
            </span>
          </button>
        </div>
      )}
    </div>
  )
}

// Behavioural defaults referenced from MultiQuestionView (kept inside
// this module so MultiQuestionView doesn't need cfg plumbing). Mirrors
// the stagger used by the legacy options list so the cascade reads the
// same across both surfaces.
function cfg_behavior(): { optionStaggerMs: number; maxRomanOptions: number } {
  return {
    optionStaggerMs: ASK_DEFAULTS.behavior.optionStaggerMs,
    maxRomanOptions: ASK_DEFAULTS.behavior.maxRomanOptions,
  }
}

export function AskWindow({ configOverride }: AskWindowProps = {}): React.JSX.Element {
  const t = useT(NS)
  const cfg = useMemo(() => mergeAskConfig(ASK_DEFAULTS, configOverride), [configOverride])
  const [req, setReq] = useState<AskAnyRequest | null>(null)
  const [askToken, setAskToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [, setNow] = useState<Date>(() => new Date())
  // Bumped on every request so MultiQuestionView remounts on a reused
  // (prewarmed) window - its internal answers/idx/otherText state can't
  // leak across questions. Mirrors the approval window's per-popup reset.
  const [reqId, setReqId] = useState(0)
  // Guards a double-send across the option button, Esc, X, and Enter (a ref,
  // not state, so the keydown handler reads the latest value even though its
  // effect only re-binds on `req`). The window is prewarmed (hideOnClose) -
  // it never self-closes; main hides it on ask:reply, so the guard is the
  // only thing stopping a second verdict before the hide lands.
  const settled = useRef(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  // Pull initial pending request + subscribe to subsequent push events.
  // Strict Zod validation — CC parity: the AskUserQuestion schema is
  // `{questions: [{question, header, options: [{label, description?, preview?}], multiSelect?}]}`.
  // A payload that doesn't match is a backend bug, not a renderer fallback
  // case. Drop it with a console warn (same shape main uses) and keep the
  // window on the awaiting-question placeholder.
  useEffect(() => {
    void shell?.ask.bind().then((bound) => { if (bound) setAskToken(bound) })
    const offBind = onShellEvent('ask:bind', (next) => {
      if (typeof next === 'string') setAskToken(next)
    })
    return offBind
  }, [])

  useEffect(() => {
    if (!askToken) return
    const off = onAskRequest(askToken, (payload) => {
      log.debug({ payload }, 'request received')
      const parsed = AskAnyRequestSchema.safeParse(payload)
      if (!parsed.success) {
        log.warn({ issues: parsed.error.issues, payload }, 'request invalid')
        return
      }
      setReq(parsed.data)
      setBusy(false)
      setNow(new Date())
      settled.current = false
      setReqId(n => n + 1)
    })
    const offCancel = onShellEvent('ask:cancel', () => { sendReply({ answers: [] }) })
    return () => { off(); offCancel() }
  }, [askToken])

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (!req) return
      if (e.key === 'Escape' && cfg.behavior.closeOnEsc) {
        e.preventDefault()
        sendReply({ answers: [] })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [req, cfg.behavior.closeOnEsc])

  /** Send a reply to main. CC parity: `{ answers: { [questionText]: 'label' } }`
   *  keyed by full question text — multi-select labels are comma-joined
   *  to match the upstream tool's flatten-into-string contract. */
  function sendReply(reply: AskReply): void {
    if (settled.current) return
    settled.current = true
    setBusy(true)
    // The window is prewarmed (hideOnClose); main hides it on ask:reply, so
    // don't call window.close() here - that would race the reply IPC (the
    // close can fire a cancel before the reply lands) and on a hideOnClose
    // window would only hide, never destroy. An empty answers array = cancel
    // (Esc / X), resuming the ask with no-answer.
    if (askToken) askReply(askToken, reply)
    void shell?.ask.close()
  }

  // Stable № stamp from the first question's text hash, padded to 3 digits.
  // Keeps the titlebar deterministic across reopens of the same prompt.
  const stampSrc = req?.questions[0]?.question ?? ''
  const no = req ? String(Math.abs(hashStr(stampSrc)) % 999).padStart(3, '0') : '000'
  const titleText = req ? `Q. № ${no}` : (configOverride?.copy?.titleIdle ?? t('title.idle'))
  const asideText = req
    ? (configOverride?.copy?.asidePending ?? t('aside.pending'))
    : (configOverride?.copy?.asideIdle ?? t('aside.idle'))
  const waitingText = configOverride?.copy?.waitingText ?? t('waiting')

  return (
    <WindowShell
      title={titleText}
      icon={<img src={appIcon} alt="Lucky" />}
      aside={asideText}
      onClose={() => { sendReply({ answers: [] }) }}
      bodyClassName="ask-body"
      className="ask-shell"
      // The titlebar is the window's drag handle + close button — shell-only.
      // A browser tab already has chrome, so the card fills the tab instead.
      showTitlebar={shell !== null}
    >
      <div ref={rootRef} className="ask-stack">
        {req ? (
          <MultiQuestionView
            key={reqId}
            questions={req.questions}
            disabled={busy}
            onSubmit={(answers) => { sendReply({ answers }) }}
          />
        ) : (
          <div className="ask-waiting">
            <span className="ask-waiting-glyph" aria-hidden>
              §
            </span>
            <p className="ask-waiting-text">{waitingText}</p>
          </div>
        )}
      </div>
    </WindowShell>
  )
}
