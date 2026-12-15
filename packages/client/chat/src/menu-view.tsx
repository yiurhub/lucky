/* ── dsh slash menu (MenuView), 1:1 ──────────────────────────────────────
 * MenuView below is dsh-client-ui-input-trigger's MenuView verbatim
 * (packages/client/ui-input-trigger/src/client/MenuView.tsx, synced
 * 2026-10-01), rendered on the REAL MenuSurface /
 * ReferenceIconRegular / useAnchoredMaxHeight / IconChevronRightOutlineRegular
 * imported from @deepseek-ai/dsh-client-ui-primitives — the same lib and the
 * same MenuSurface primitive the dsh composer renders it on (the menu
 * material lives there, not in the sheet). The component ships only inside
 * that package's cordis client bundle (lib/client.js: a
 * window.__ModuleLoader__ factory, not an importable module), so its body is
 * mirrored here and its CSS into menu-view.module.css — the same route
 * bubble.tsx takes for dsh's ReasoningRow. The contract types below are dsh's
 * types.ts / core/contract.ts / client/slots.ts declarations, and `zh` is
 * dsh's own client/locales.ts dictionary verbatim. Do not restyle locally —
 * sync with the dsh source when it changes. */
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react'
import clsx from 'clsx'
import {
  IconChevronRightOutlineRegular,
  MenuSurface,
  ReferenceIconRegular,
  useAnchoredMaxHeight,
  type IconProps,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts'
import css from './menu-view.module.css'

/** dsh `InputTriggerCandidateIcon` (types.ts): a leading glyph token. */
export type InputTriggerCandidateIcon = 'file' | 'folder' | 'session'

/** dsh `InputTriggerCandidate` (types.ts) — pure display data for one row. */
export interface InputTriggerCandidate {
  /** Identity: the pick payload and the exact-match key. */
  readonly name: string
  /** Display title; a label that is not the name in another letter case renders the name as a trailing alias. */
  readonly label?: string
  readonly description?: string
  readonly icon?: InputTriggerCandidateIcon | ComponentType<IconProps>
  readonly hint?: string
  /** Section heading shared by adjacent candidates; a sectioned group omits its source-title row. */
  readonly section?: string
  /** Opaque source-owned pick payload. */
  readonly value?: string
  /** The row offers a drill action beside the settling pick (directory descent). */
  readonly drill?: boolean
}

/** dsh `InputTriggerCrumb` (types.ts) — one step of a source's menu header. */
export interface InputTriggerCrumb {
  readonly label: string
  readonly value: string
  readonly current?: boolean
}

/** dsh `TokenSpan` (@deepseek-ai/dsh-client-ui-conversation/client): the live
 *  token's span in the draft. `draftRev` is dsh's pick-time CAS stamp; this
 *  composer has no revision counter, so it never reads it. */
export interface TokenSpan {
  readonly start: number
  readonly end: number
  readonly draftRev: number
}

/** dsh `TriggerChar` / `TriggerPosition` / `TriggerGuard` (types.ts). */
export type TriggerChar = '/' | '@'
export type TriggerPosition = 'leading' | 'inline'
export interface TriggerGuard {
  /** plain: '/' and '@' live; claimed: '/' suppressed, '@' live; frozen: none. */
  readonly tier: 'plain' | 'claimed' | 'frozen'
}

/** dsh `TriggerHit` (core/contract.ts) — the detected token under the caret. */
export interface TriggerHit {
  readonly trigger: TriggerChar
  /** Text between the trigger char and the caret, live-filtered. */
  readonly query: string
  /** True only for an open quoted `@file` token. */
  readonly quoted: boolean
  /** leading = draft trimmed starts with the token. */
  readonly position: TriggerPosition
  readonly span: TokenSpan
}

/** dsh `MenuState` (core/contract.ts). MenuView reads `open`, `groups` and
 *  `highlight`; `hit` and `generation` are the shell's token and stale-
 *  settlement fence. */
export interface MenuState {
  readonly open: boolean
  readonly hit: TriggerHit | null
  /** Monotonic per-hit generation; stale source settlements are dropped. */
  readonly generation: number
  readonly groups: readonly {
    readonly source: string
    /** False when candidate section rows own all visible group labeling. */
    readonly showGroupTitle?: boolean
    readonly status: 'pending' | 'ready'
    readonly items: readonly InputTriggerCandidate[]
  }[]
  readonly highlight: { readonly source: string; readonly index: number } | null
}

/** dsh `MenuEvent` (core/contract.ts). Source failure = silent group removal. */
export type MenuEvent =
  | { readonly type: 'hit'; readonly hit: TriggerHit | null }
  | {
    readonly type: 'source-settled'
    readonly generation: number
    readonly source: string
    readonly items?: readonly InputTriggerCandidate[]
  }
  | { readonly type: 'source-failed'; readonly generation: number; readonly source: string }
  | { readonly type: 'move'; readonly dir: 1 | -1 }
  | { readonly type: 'hover'; readonly source: string; readonly index: number }
  | { readonly type: 'close' }

/** dsh `MenuReduce` (core/contract.ts) — pure; returns the same reference on a stale or no-op event. */
export type MenuReduce = (state: MenuState, ev: MenuEvent) => MenuState

/** dsh `InputTriggerSource` (types.ts) — the roster fields `seedGroups` reads. */
export interface InputTriggerSource {
  /** Menu group label; unique per trigger. */
  readonly name: string
  /** Whether the menu renders the source-title row; defaults to true. */
  readonly showGroupTitle?: boolean
}

/** dsh `SnapshotStore<T>` (@deepseek-ai/dsh-client-store) — the read-only store face. */
export interface SnapshotStore<T> {
  subscribe(listener: () => void): () => void
  getSnapshot(): T
}

/** dsh `PickAction` (types.ts). */
export type PickAction = 'pick' | 'drill'

/** dsh `MenuViewProps` = `MenuViewInjected` (client/slots.ts) + `PropsLocale<'slash.menu'>`. */
export interface MenuViewProps {
  /** The menu state store (read-only here; MenuView subscribes). */
  menu: SnapshotStore<MenuState>
  /** Crumbs published per source for the open menu; sources without a header never appear. */
  headers: SnapshotStore<ReadonlyMap<string, readonly InputTriggerCrumb[]>>
  /** Pointer pick routed back through the pipeline. */
  onPick: (source: string, index: number, action?: PickAction) => void
  /** Pointer hover routed to the shared highlight (pointer and keyboard drive one highlight). */
  onHover: (source: string, index: number) => void
  /** Pointer pick on one header crumb. */
  onCrumb: (source: string, index: number) => void
  /** Dismiss the menu (external pointer outside the composer area). */
  onDismiss: () => void
  /** Copy seat (dsh `slash.menu` namespace). */
  t: (key: MenuKey) => string
}

/** dsh client/locales.ts `zh` — the key-set source of truth. */
const zh = {
  command: '指令',
  skill: '技能',
  subagent: '子智能体',
  loading: '正在加载…',
  'drill.aria': '进入目录',
  'drill.hint': '进入目录',
  'drill.key': 'Tab',
  'crumbs.aria': '目录导航',
  'suggestions.aria': '触发候选建议',
} satisfies Record<string, string>

/** The slash.menu namespace key union. */
export type MenuKey = keyof typeof zh

/** The `slash.menu` copy seat. dsh's lookup chain returns an unknown key
 *  verbatim, which is what lets an unregistered source name render as-is. */
export function tMenu(key: MenuKey): string {
  return Object.hasOwn(zh, key) ? zh[key] : key
}

/** Height cap that fits the two headings and eight built-in command rows. */
const MAX_HEIGHT = 400

/** DOM id of one option row (the aria-activedescendant target). */
function optionId(source: string, index: number): string {
  return `dsh-slash-option-${source}-${index}`
}

/**
 * Render the candidate menu overlay entry.
 * @param props - injected face (the menu store and the pick route); `t` rides the standard locale seat.
 * @returns the dropdown while open; null while closed.
 */
export function MenuView({
  menu,
  headers,
  onPick,
  onCrumb,
  onHover,
  onDismiss,
  t,
}: MenuViewProps): React.JSX.Element | null {
  const state = useSyncExternalStore(
    fn => menu.subscribe(fn),
    () => menu.getSnapshot(),
  )
  const crumbs = useSyncExternalStore(
    fn => headers.subscribe(fn),
    () => headers.getSnapshot(),
  )
  const listRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const [hasOverflowBelow, setHasOverflowBelow] = useState(false)
  // The list is bottom-anchored above the composer; clamp the design cap to
  // the space above it, re-measured on every store update (the anchor moves
  // when the composer grows).
  const maxHeight = useAnchoredMaxHeight(listRef, MAX_HEIGHT, state)
  const updateOverflowHint = useCallback(() => {
    const viewport = viewportRef.current
    setHasOverflowBelow(viewport !== null && viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1)
  }, [])
  useLayoutEffect(() => {
    updateOverflowHint()
  }, [state, maxHeight, updateOverflowHint])
  const highlight = state.open ? state.highlight : null
  // Focus stays in the textarea (combobox pattern), so the browser never
  // scrolls the active option into view on keyboard moves — do it here.
  useEffect(() => {
    if (highlight === null) return
    document.getElementById(optionId(highlight.source, highlight.index))?.scrollIntoView({ block: 'nearest' })
  }, [highlight])
  // Dismiss on pointer outside the menu AND outside the composer card
  // (clicking the textarea or bottom bar must not close the menu).
  useEffect(() => {
    if (!state.open) return
    const onPointerDown = (ev: PointerEvent): void => {
      if (!(ev.target instanceof Node)) return
      if (listRef.current?.contains(ev.target)) return
      const composerCard = listRef.current?.closest('[data-composer-card]')
      if (composerCard?.contains(ev.target)) return
      onDismiss()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [state.open, onDismiss])
  if (!state.open) return null
  return (
    // The listbox role sits on the scrolling viewport, not this shell: a
    // breadcrumb header is not an option, and a listbox may not carry one.
    // The surface (menu material, radius, the macOS backing) is the shared
    // MenuSurface primitive — dsh moved it out of this sheet; the sheet
    // positions the shell only.
    <MenuSurface
      ref={listRef}
      className={css.menu}
      style={{ maxHeight }}
      data-trigger-menu=""
      data-overflow-below={hasOverflowBelow || undefined}
    >
      {state.groups.map((group) => {
        const trail = crumbs.get(group.source)
        return trail === undefined ? null : (
          <nav key={group.source} className={css.crumbs} aria-label={t('crumbs.aria')}>
            {trail.map((crumb, index) => (
              <Fragment key={`${String(index)}-${crumb.value}`}>
                {index > 0 && (
                  <span className={css.crumbSeparator} aria-hidden>
                    <IconChevronRightOutlineRegular />
                  </span>
                )}
                <button
                  type="button"
                  className={clsx(css.crumb, crumb.current === true && css.crumbCurrent)}
                  aria-current={crumb.current === true ? 'location' : undefined}
                  disabled={crumb.current === true}
                  // mousedown, not click: the composer keeps focus, same as a row.
                  onMouseDown={(ev) => {
                    ev.preventDefault()
                    onCrumb(group.source, index)
                  }}
                >
                  {crumb.label}
                </button>
              </Fragment>
            ))}
          </nav>
        )
      })}
      <div
        ref={viewportRef}
        className={css.viewport}
        role="listbox"
        aria-label={t('suggestions.aria')}
        aria-activedescendant={highlight !== null ? optionId(highlight.source, highlight.index) : undefined}
        onScroll={updateOverflowHint}
      >
        {state.groups.map(group =>
          group.status === 'ready' && group.items.length === 0 ? null : (
            <Fragment key={group.source}>
              {/* Source names key the dictionary open-endedly: the lookup chain
                  returns an unknown key verbatim, so an unregistered source
                  shows its raw name — hence the cast past the typed key union. */}
              {group.showGroupTitle === false || group.items.some(item => item.section !== undefined) ? null : (
                <div className={css.groupTitle} role="presentation" data-source={group.source}>
                  {t(group.source as MenuKey)}
                </div>
              )}
              {group.status === 'pending' && group.items.length === 0 ? (
                <div role="status" aria-label={t('loading')} data-source={group.source}>
                  <div className={css.skeletonRow}>
                    <span className={css.skeletonBar} style={{ width: '32%' }} />
                  </div>
                  <div className={css.skeletonRow}>
                    <span className={css.skeletonBar} style={{ width: '48%' }} />
                  </div>
                </div>
              ) : (
                group.items.map((item, index) => {
                  const active = highlight !== null && highlight.source === group.source && highlight.index === index
                  return (
                    <Fragment key={optionId(group.source, index)}>
                      {item.section !== undefined && item.section !== group.items[index - 1]?.section ? (
                        <div className={css.sectionTitle} role="presentation">
                          {item.section}
                        </div>
                      ) : null}
                      <button
                        id={optionId(group.source, index)}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={clsx(css.item, active && css.active)}
                        // mousedown, not click: the textarea keeps focus (combobox
                        // pattern) — preventing default stops the focus steal, and the
                        // pick runs before any blur-driven teardown.
                        onMouseDown={(ev) => {
                          ev.preventDefault()
                          onPick(group.source, index)
                        }}
                        // mousemove, not mouseenter: real pointer motion moves the
                        // shared highlight; keyboard scrolling rows under a resting
                        // pointer must not steal it back.
                        onMouseMove={
                          active
                            ? undefined
                            : () => {
                              onHover(group.source, index)
                            }
                        }
                      >
                        {item.icon !== undefined && (
                          <span className={css.itemIcon} aria-hidden>
                            {typeof item.icon === 'string' ? (
                              <ReferenceIconRegular kind={item.icon} size={14} />
                            ) : (
                              <item.icon size={14} />
                            )}
                          </span>
                        )}
                        <span className={css.itemName}>{item.label ?? item.name}</span>
                        {item.label !== undefined && item.label.toLowerCase() !== item.name.toLowerCase() && (
                          <span className={css.itemAlias}>{item.name}</span>
                        )}
                        {item.description !== undefined && (
                          <span className={css.itemDescription}>{item.description}</span>
                        )}
                        {item.drill === true && (
                          <span className={css.trailing}>
                            {/* Visual hint only: Tab drills the highlighted row (the
                                keyboard twin of the chevron, which owns the aria label). */}
                            <span className={css.drillHintText} aria-hidden>
                              {t('drill.hint')}
                            </span>
                            <kbd className={css.drillHint} aria-hidden>
                              {t('drill.key')}
                            </kbd>
                            <span
                              role="button"
                              aria-label={t('drill.aria')}
                              className={css.drill}
                              // mousedown so the composer keeps focus, same as the row;
                              // stopPropagation keeps the row's settling pick out of it.
                              onMouseDown={(ev) => {
                                ev.preventDefault()
                                ev.stopPropagation()
                                onPick(group.source, index, 'drill')
                              }}
                            >
                              <IconChevronRightOutlineRegular size={12} />
                            </span>
                          </span>
                        )}
                      </button>
                    </Fragment>
                  )
                })
              )}
            </Fragment>
          ),
        )}
      </div>
    </MenuSurface>
  )
}
