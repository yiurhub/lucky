// DiffCard - the session transcript's diff body, rendered by the same
// diff2html tool upstream's DiffViewer/Diff2Html use (identical html() options).
// Plain CSS (diff-card.css, loaded with this chunk) replaces upstream's UnoCSS
// utilities so windows that don't load UnoCSS (the console session-detail,
// the standalone approval window) render identically.
//
// Syntax highlighting: diff2html's html() emits NO hljs spans — the tool's
// UI layer (diff2html-ui) post-processes the rendered DOM with highlight.js.
// This component runs that same pass (diff2html/lib/ui/js/diff2html-ui-base.js
// highlightCode, ported verbatim) after render, with the github light theme.
//
// Defer mode (the approval window): diff2html's html() (word-level diff +
// line matching) scales with diff size and would block the window's first
// render; the hljs pass would block the first paint. In defer mode both run
// AFTER first paint — the window chrome shows in milliseconds, the diff body
// fills in a frame later, and highlighting streams in over idle slices (never
// freezing a frame). Non-defer surfaces (session timeline / preview) keep the
// synchronous path unchanged for parity.
//
// Session-detail overrides (per spec): the `.d2h-file-header` is hidden (the
// timeline tool-card head already shows file + stats + copy) and the `@@`
// hunk rows are hidden; no operator controls are rendered (no side-by-side
// checkbox / collapse — the diff is a pure body). Deleted rows keep their OLD
// line number (`.d2h-del .line-num1` re-shown) so no line is left blank.

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { html } from 'diff2html'
import hljs from 'highlight.js'
import 'highlight.js/styles/github.css'
import { getLanguage, isHighlightMarkup, mergeStreams, nodeStream } from 'diff2html/lib/ui/js/highlight.js-helpers.js'
import classNames from 'classnames'
import { useOptionalTheme } from '@lucky/ui-theme/theme.js'
import 'diff2html/bundles/css/diff2html.min.css'
import './diff-card.css'
import css from '../sessions-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'

const m = makeScoped(css)

export interface DiffViewerProps {
  /** Raw unified-diff text. */
  diff: string
  className?: string
  /** Fixed side-by-side layout (old | new). The approval window passes it;
   *  the session transcript stays unified line-by-line. */
  defaultSideBySide?: boolean
  /** Defer the diff2html + syntax-highlight work past the first paint
   *  (approval window). Non-defer surfaces render synchronously. */
  defer?: boolean
  /** Fired once the deferred diff body has painted — the approval window
   *  re-fits to the real diff size here. Ignored in non-defer mode. */
  onReady?: () => void
}

/** diff2html options shared by both modes — identical output, so deferring
 *  never changes what renders. Return-typed so the literal branches aren't
 *  widened to plain strings. */
function diff2htmlOpts(sideBySide: boolean): Parameters<typeof html>[1] {
  return {
    outputFormat: sideBySide ? 'side-by-side' : 'line-by-line',
    drawFileList: false,
    matching: 'lines',
    matchWordsThreshold: 0,
    maxLineLengthHighlight: 20,
    matchingMaxComparisons: 3,
    diffStyle: 'word',
    renderNothingWhenEmpty: false,
  }
}

/** Highlight one diff line — the diff2html-ui-base.js `highlightCode` core
 *  (nodeStream/mergeStreams preserve the word-diff <del>/<ins> spans over
 *  the hljs output). Shared by the synchronous and deferred highlight
 *  passes; `emitted` is the component's shared syntax-node set, as in
 *  Diff2HtmlUI. */
function highlightLine(line: Element, hljsLanguage: string, emitted: WeakSet<Node>): void {
  const text = line.textContent
  const first = line.firstChild
  const plain = first !== null && first.nodeType === 3 && first === line.lastChild
  const result = hljs.highlight(text, { language: hljsLanguage, ignoreIllegals: true })
  if (result.language && /[\t\n\f\r ]/.test(result.language)) return
  const { value } = result
  if (typeof value !== 'string' || !isHighlightMarkup(value)) return
  const template = document.createElement('template')
  template.innerHTML = value
  if (template.content.textContent !== text) return
  if (plain) line.replaceChildren(template.content)
  else line.replaceChildren(mergeStreams(line, nodeStream(template.content), text, emitted))
  line.classList.add('hljs')
  if (result.language) line.classList.add(result.language)
}

export function DiffCard({
  diff,
  className,
  defaultSideBySide = false,
  defer = false,
  onReady,
}: DiffViewerProps): React.JSX.Element {
  // Shared across surfaces — the console timeline and the standalone approval
  // window. The optional hook always answers; a surface without a theme
  // provider gets the persisted/default mode.
  const luckyTheme = useOptionalTheme()
  const theme = luckyTheme.theme

  const bodyRef = useRef<HTMLDivElement | null>(null)
  // hljs spans this pass authored — Diff2HtmlUI's `syntaxNodes`, so a later
  // merge on the same line never treats them as word-diff markup.
  const syntaxNodes = useRef(new WeakSet<Node>())
  // html() is the expensive part (word-diff + line matching). Cached per diff
  // so both modes compute it once per request, never per render.
  const htmlCache = useRef<{ key: string; html: string } | null>(null)
  const getHtml = useCallback((): string => {
    const key = `${defaultSideBySide}::${diff}`
    if (htmlCache.current?.key !== key) {
      htmlCache.current = { key, html: html(diff, diff2htmlOpts(defaultSideBySide)) }
    }
    return htmlCache.current.html
  }, [diff, defaultSideBySide])

  // Deferred mode: compute the diff body after the first paint so the
  // window's chrome (titlebar / tool head / args) renders in milliseconds;
  // the body fills in one frame later.
  const [bodyHtml, setBodyHtml] = useState<string | null>(null)
  useEffect(() => {
    if (!defer) return
    const id = requestAnimationFrame(() => { setBodyHtml(getHtml()) })
    return () => { cancelAnimationFrame(id) }
  }, [defer, getHtml])

  // Non-deferred mode (shared surfaces, parity): synchronous in render.
  const diffHtml = defer ? null : getHtml()

  // Syntax highlight pass. Non-defer: before first paint (blocks it, as
  // diff2html-ui does). Defer: after the body paints, in time-budgeted idle
  // slices so a large diff never freezes a frame — the raw diff2html output
  // (line numbers + +/- colors) is already readable.
  useLayoutEffect(() => {
    if (defer || !diffHtml) return
    const root = bodyRef.current
    if (!root) return
    root.querySelectorAll('.d2h-file-wrapper').forEach((file) => {
      const language = file.getAttribute('data-lang')
      let hljsLanguage = language ? getLanguage(language) : 'plaintext'
      if (hljs.getLanguage(hljsLanguage) === undefined) hljsLanguage = 'plaintext'
      file.querySelectorAll('.d2h-code-line-ctn').forEach((line) => { highlightLine(line, hljsLanguage, syntaxNodes.current) })
    })
  }, [defer, diffHtml])

  useEffect(() => {
    if (!defer || bodyHtml == null) return
    const root = bodyRef.current
    if (!root) return
    const jobs: Array<{ line: Element; lang: string }> = []
    root.querySelectorAll('.d2h-file-wrapper').forEach((file) => {
      const language = file.getAttribute('data-lang')
      let hljsLanguage = language ? getLanguage(language) : 'plaintext'
      if (hljs.getLanguage(hljsLanguage) === undefined) hljsLanguage = 'plaintext'
      file.querySelectorAll('.d2h-code-line-ctn').forEach((line) => {
        jobs.push({ line, lang: hljsLanguage })
      })
    })
    if (jobs.length === 0) return
    let i = 0
    let pending = 0
    const slice = (): void => {
      if (!root.isConnected) return // unmounted mid-stream — stop
      const deadline = performance.now() + 8
      while (i < jobs.length && performance.now() < deadline) {
        highlightLine(jobs[i].line, jobs[i].lang, syntaxNodes.current)
        i++
      }
      if (i < jobs.length) pending = requestIdleCallback(slice, { timeout: 250 })
    }
    pending = requestIdleCallback(slice, { timeout: 250 })
    return () => { cancelIdleCallback(pending) }
  }, [defer, bodyHtml])

  // Notify the parent once the deferred body has painted (the approval
  // window re-fits to the real diff size; highlight doesn't change line
  // metrics, so one fit after the html is enough).
  useEffect(() => {
    if (!defer || bodyHtml == null) return
    const id = requestAnimationFrame(() => onReady?.())
    return () => { cancelAnimationFrame(id) }
  }, [defer, bodyHtml, onReady])

  return (
    <div className={classNames('diff-card', className)}>
      <div className={m('diff-card-scroll')}>
        <div
          ref={bodyRef}
          className={classNames('diff-card-body', { 'd2h-dark-color-scheme': theme === 'dark' })}
          dangerouslySetInnerHTML={{ __html: defer ? (bodyHtml ?? '') : (diffHtml ?? '') }}
        />
      </div>
    </div>
  )
}

/** Copy the old (−) or new (+) side of a unified diff. Used by the timeline
 *  tool-card head's copy affordances. */
export function copyDiffSide(diffText: string, which: 'old' | 'new'): Promise<void> {
  const wanted = which === 'old' ? '-' : '+'
  const skip = which === 'old' ? '---' : '+++'
  const text = diffText
    .split('\n')
    .filter(l => l.startsWith(wanted) && !l.startsWith(skip))
    .map(l => l.slice(1))
    .join('\n')
  return navigator.clipboard.writeText(text)
}
