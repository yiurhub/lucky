// Input-trigger pipeline for the pet chat input. The menu surface and the menu
// model are dsh's:
//   - menu-view.tsx carries dsh-client-ui-input-trigger's MenuView verbatim
//     and its sheet
//   - detection: dsh core/detect.ts verbatim below, on dsh's own
//     @deepseek-ai/dsh-file-reference/grammar activeAtToken
//   - menu model: dsh core/menu.ts verbatim below (generation-gated
//     settlement, empty-ready auto-close, stale-while-revalidate refinement,
//     wrapping ↑↓ across ready items, hover-validates)
//   - candidate rows: dsh ui-reference's fileCandidate/sessionCandidate
//     shape and ui-commands' command rows (the empty-query sections),
//     mentions built by the same grammar module's formatFileMention
// What stays lucky's is the half of dsh's pipeline this composer has no cordis
// host for — client/controller.ts is session-scoped and executes picks by
// dispatching the conversation input events:
//   - the shell protocol around the reducer (when to seed the roster, when to
//     refetch, abort on supersede), mirroring controller.ts track/fetchCandidates
//   - pick: replacing the live span in the draft instead of dispatching an
//     insert outcome
//   - the candidate sources themselves: lucky's HTTP routes
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { activeAtToken, formatFileMention } from '@deepseek-ai/dsh-file-reference/grammar'
import type { FileReferenceCandidate } from '@deepseek-ai/dsh-file-reference/types'
import {
  IconCompactOutlineRegular,
  IconDownloadOutlineRegular,
  IconGoalOutlineRegular,
  IconMicrophoneOutlineRegular,
  IconPaperPlaneOutlineRegular,
  IconPlanOutlineRegular,
  PermissionIconFullAccessRegular,
  relativeTime,
  type IconProps,
  type RelativeTimeUnit,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts'
import {
  getFileReferences,
  getSessionReferences,
  getCommandList,
  type SessionReferenceCandidate,
  type CommandDescriptor,
} from '@lucky/client-runtime/core/api-client.js'
import { listSkills } from '@lucky/client-runtime/apis/skills.js'
import {
  MenuView,
  tMenu,
  type InputTriggerCandidate,
  type InputTriggerCrumb,
  type InputTriggerSource,
  type MenuEvent,
  type MenuReduce,
  type MenuState,
  type PickAction,
  type SnapshotStore,
  type TriggerChar,
  type TriggerGuard,
  type TriggerHit,
} from './menu-view'

// ── Detection core (dsh core/detect.ts) ────────────────────────────────

/** dsh `DetectTrigger` (core/contract.ts). */
type DetectTrigger = (draft: string, caret: number, guard: TriggerGuard) => TriggerHit | null

const WORD_CHAR = /[\p{L}\p{N}_]/u
const WHITESPACE = /\s/u

/**
 * Word-boundary rule: a trigger char opens only at start-of-draft, after
 * whitespace (newlines included), or after punctuation. Two URL carve-outs
 * keep '/' dead inside URLs (both pinned by tests): '/' after a ':' that
 * itself follows a non-whitespace char (scheme separator, `https:/…`), and
 * '/' directly after another '/' (second slash of `//`).
 */
function boundaryOk(draft: string, index: number, char: TriggerChar): boolean {
  if (index === 0) return true
  const prev = draft.charAt(index - 1)
  if (WHITESPACE.test(prev)) return true
  if (WORD_CHAR.test(prev)) return false
  if (char === '/') {
    if (prev === '/') return false
    if (prev === ':' && index >= 2 && !WHITESPACE.test(draft.charAt(index - 2))) return false
  }
  return true
}

/**
 * Detect a trigger token at the caret. `@` first uses the shared grammar,
 * including an open quoted token that may span whitespace. Slash detection
 * scans left to the first whitespace; slashes failing the word boundary are
 * treated as ordinary token chars and the scan continues (URL slashes).
 * Guard tiers: plain = both chars live; claimed = '/' fully suppressed,
 * '@' live; frozen = none.
 */
export const detectTrigger: DetectTrigger = (draft, caret, guard) => {
  if (guard.tier === 'frozen') return null
  const at = activeAtToken(draft, caret)
  if (at !== undefined) {
    const start = caret - at.prefix.length
    return {
      trigger: '@',
      query: at.query,
      quoted: at.quoted,
      position: draft.search(/\S/) === start ? 'leading' : 'inline',
      span: { start, end: caret, draftRev: 0 },
    }
  }
  for (let i = caret - 1; i >= 0; i--) {
    const ch = draft.charAt(i)
    if (WHITESPACE.test(ch)) return null
    if (ch !== '/') continue
    if (guard.tier === 'claimed') continue
    if (!boundaryOk(draft, i, ch)) continue
    return {
      trigger: ch,
      query: draft.slice(i + 1, caret),
      quoted: false,
      position: draft.search(/\S/) === i ? 'leading' : 'inline',
      span: { start: i, end: caret, draftRev: 0 },
    }
  }
  return null
}

// ── Menu model (dsh core/menu.ts) ──────────────────────────────────────

/** Closed rest state with generation 0; store initializer and test seed. */
export const MENU_CLOSED: MenuState = { open: false, hit: null, generation: 0, groups: [], highlight: null }

/**
 * Replace the group roster with pending groups for `sources`, in order.
 * Shell-side step before dispatching `hit` on a fresh menu open.
 */
export function seedGroups(
  state: MenuState,
  sources: readonly Pick<InputTriggerSource, 'name' | 'showGroupTitle'>[],
): MenuState {
  return {
    ...state,
    groups: sources.map(source => ({
      source: source.name,
      ...(source.showGroupTitle === false ? { showGroupTitle: false } : {}),
      status: 'pending' as const,
      items: [],
    })),
    highlight: null,
  }
}

/** Close, preserving the generation so in-flight settlements stay droppable. */
const closed = (state: MenuState): MenuState =>
  state.open || state.hit !== null || state.groups.length > 0 || state.highlight !== null
    ? { open: false, hit: null, generation: state.generation, groups: [], highlight: null }
    : state

/** First item of the first non-empty ready group, or null. */
function firstHighlight(groups: MenuState['groups']): MenuState['highlight'] {
  for (const g of groups) {
    if (g.status === 'ready' && g.items.length > 0) return { source: g.source, index: 0 }
  }
  return null
}

/** The highlight itself when it still points at a ready item, else null. */
function validHighlight(highlight: MenuState['highlight'], groups: MenuState['groups']): MenuState['highlight'] {
  if (!highlight) return null
  const g = groups.find(x => x.source === highlight.source)
  return g && g.status === 'ready' && highlight.index < g.items.length ? highlight : null
}

/** Flatten ready items into (source, index) positions in group order. */
function positions(groups: MenuState['groups']): { source: string; index: number }[] {
  const out: { source: string; index: number }[] = []
  for (const g of groups) {
    if (g.status !== 'ready') continue
    for (let i = 0; i < g.items.length; i++) out.push({ source: g.source, index: i })
  }
  return out
}

/** True when every group is ready with zero items (the auto-close condition). */
const allReadyEmpty = (groups: MenuState['groups']): boolean =>
  groups.every(g => g.status === 'ready' && g.items.length === 0)

/**
 * Pure menu reducer. `hit` opens a new generation over the seeded roster
 * (null hit closes); `source-settled` outside the current generation, the
 * open menu, or the roster is dropped; a settlement or failure leaving every
 * group ready-and-empty (or no groups) auto-closes; `source-failed` silently
 * removes the group (the shell logs); `move` cycles the highlight across
 * ready items; `hover` parks it on one ready item (pointer and keyboard
 * share the single highlight — last input wins).
 */
export const menuReduce: MenuReduce = (state, ev) => {
  switch (ev.type) {
    case 'hit': {
      if (ev.hit === null) return closed(state)
      return {
        open: true,
        hit: ev.hit,
        generation: state.generation + 1,
        // Items and highlight survive the refinement (stale-while-revalidate):
        // the previous query's candidates stay rendered with the highlight
        // parked where it was while the new fetch runs, and the settled
        // generation replaces the items and revalidates the highlight
        // wholesale. Pending status still fences picks off the stale rows.
        groups: state.groups.map(g => ({ ...g, status: 'pending' as const })),
        highlight: state.highlight,
      }
    }
    case 'source-settled': {
      if (!state.open || ev.generation !== state.generation) return state
      const idx = state.groups.findIndex(g => g.source === ev.source)
      if (idx < 0) return state
      const items: readonly InputTriggerCandidate[] = ev.items ?? []
      const groups = state.groups.map((g, i) => (i === idx ? { ...g, status: 'ready' as const, items } : g))
      if (allReadyEmpty(groups)) return closed(state)
      const highlight = validHighlight(state.highlight, groups) ?? firstHighlight(groups)
      return { ...state, groups, highlight }
    }
    case 'source-failed': {
      if (!state.open || ev.generation !== state.generation) return state
      if (!state.groups.some(g => g.source === ev.source)) return state
      const groups = state.groups.filter(g => g.source !== ev.source)
      if (groups.length === 0 || allReadyEmpty(groups)) return closed(state)
      const highlight = validHighlight(state.highlight, groups) ?? firstHighlight(groups)
      return { ...state, groups, highlight }
    }
    case 'move': {
      if (!state.open) return state
      const pos = positions(state.groups)
      if (pos.length === 0) return state
      const hl = state.highlight
      const at = hl ? pos.findIndex(p => p.source === hl.source && p.index === hl.index) : -1
      const next = pos.at(at < 0 ? (ev.dir === 1 ? 0 : pos.length - 1) : (at + ev.dir + pos.length) % pos.length)
      if (next === undefined) return state
      if (hl && next.source === hl.source && next.index === hl.index) return state
      return { ...state, highlight: next }
    }
    case 'hover': {
      if (!state.open) return state
      const target = validHighlight({ source: ev.source, index: ev.index }, state.groups)
      if (target === null) return state
      const hl = state.highlight
      if (hl && hl.source === target.source && hl.index === target.index) return state
      return { ...state, highlight: target }
    }
    case 'close':
      return closed(state)
  }
}

// ── Shell plumbing around the reducer (mirrors controller.ts) ──────────

/** One mutable snapshot store, the shape MenuView subscribes to. */
function createStore<T>(initial: T): { store: SnapshotStore<T>; set: (next: T) => void } {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    store: {
      subscribe: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      getSnapshot: () => value,
    },
    set: (next) => {
      if (next === value) return
      value = next
      for (const listener of listeners) listener()
    },
  }
}

/** The registered sources per trigger, in menu order. dsh registers `/` twice
 *  — ui-commands' `command` (no order, so 0) then ui-skill's `skill`
 *  (`order: 2`) — and the array is this composer's roster order. The reference
 *  source drops its title row because its candidate sections own the labeling
 *  — ui-reference's own `showGroupTitle: false`. */
const SOURCES: Record<TriggerChar, readonly InputTriggerSource[]> = {
  '/': [{ name: 'command' }, { name: 'skill' }],
  '@': [{ name: 'reference', showGroupTitle: false }],
}

/** This composer has no input phases, so the trigger tier is always plain. */
const TRIGGER_GUARD: TriggerGuard = { tier: 'plain' }

/** No source publishes a drill header here (dsh's crumbs trace a descent
 *  through a directory listing; this composer drills by rewriting the token).
 *  The snapshot is one shared Map: useSyncExternalStore compares snapshots by
 *  identity, so a fresh one per call would re-render forever. */
const NO_CRUMBS: ReadonlyMap<string, readonly InputTriggerCrumb[]> = new Map()
const NO_HEADERS: SnapshotStore<ReadonlyMap<string, readonly InputTriggerCrumb[]>> = {
  subscribe: () => () => {},
  getSnapshot: () => NO_CRUMBS,
}

// ── Candidate builders (dsh ui-reference source rows) ──────────────────

const SECTION_TITLES = { files: '文件与文件夹', sessions: '对话' }

/** dsh ui-skill's `menu.userOnly` copy, from its `skill` locale dictionary. */
const USER_ONLY = '仅用户'

function fileItems(candidates: FileReferenceCandidate[], preserveQuote: boolean): InputTriggerCandidate[] {
  return candidates.flatMap((candidate) => {
    const mention = formatFileMention(candidate, preserveQuote)
    if (mention === undefined) return []
    const slash = candidate.path.lastIndexOf('/')
    const name = candidate.path.slice(slash + 1)
    const parent = slash < 0 ? '' : candidate.path.slice(0, slash)
    const directory = candidate.kind === 'directory'
    return [
      {
        name: `${name}${directory ? '/' : ''}`,
        ...(parent !== '' ? { description: parent } : {}),
        icon: (directory ? 'folder' : 'file'),
        section: SECTION_TITLES.files,
        value: mention,
        ...(directory ? { drill: true } : {}),
      },
    ]
  })
}

/** dsh ui-reference's `zh` `time.*` words, one per shared relativeTime bucket. */
const AGE_WORDS = {
  now: '刚刚',
  minutes: '{n}分钟',
  hours: '{n}小时',
  days: '{n}天',
  months: '{n}个月',
  years: '{n}年',
} satisfies Record<RelativeTimeUnit, string>

/** dsh sessionCandidate's age: the shared relativeTime bucket in the reference words. */
function relativeAge(at: number, now: number): string {
  const { unit, n } = relativeTime(at, now)
  return unit === 'now' ? AGE_WORDS.now : AGE_WORDS[unit].replace('{n}', String(n))
}

function sessionItems(candidates: SessionReferenceCandidate[]): InputTriggerCandidate[] {
  // dsh stamps one `now` for the whole candidate batch.
  const now = Date.now()
  return candidates.map((candidate) => {
    // dsh sessionCandidate: same-workspace sessions show only the age;
    // otherwise `cwd · age` (（无工作目录） when none was recorded).
    const age = relativeAge(candidate.createdAt, now)
    const location = candidate.sameWorkspace
      ? undefined
      : candidate.cwd === undefined
        ? '（无工作目录）'
        : candidate.cwd
    return {
      name: candidate.label,
      description: location === undefined ? age : `${location} · ${age}`,
      icon: 'session',
      section: SECTION_TITLES.sessions,
      value: candidate.mention,
    }
  })
}

// ── Command rows (dsh ui-commands) ─────────────────────────────────────

/** dsh ui-commands' `section.*` copy, one per command-menu section. */
const COMMAND_SECTIONS = { add: '添加', commands: '指令' }

/** dsh presentation.ts `SECTION_ROWS`: row names per section, highest usage
 *  first; rows outside both lists close the Commands section in catalog
 *  order. `file` and `model` are client contributions this composer has no
 *  host to register, so they stay inert. */
const SECTION_ROWS = {
  add: ['file', 'goal', 'plan', 'feedback'],
  commands: ['compact', 'permission', 'model', 'export'],
} as const

/** dsh presentation.ts `sectionRows`: the Add section, then the Commands
 *  section (unlisted rows closing it), each row carrying its heading. */
function sectionRows(rows: readonly InputTriggerCandidate[]): InputTriggerCandidate[] {
  const listed = new Set<string>([...SECTION_ROWS.add, ...SECTION_ROWS.commands])
  const byName = new Map(rows.map(row => [row.name, row]))
  const pick = (names: readonly string[]): InputTriggerCandidate[] =>
    names.flatMap((name) => {
      const row = byName.get(name)
      return row === undefined ? [] : [row]
    })
  const add = pick(SECTION_ROWS.add).map(row => ({ ...row, section: COMMAND_SECTIONS.add }))
  const commands = [...pick(SECTION_ROWS.commands), ...rows.filter(row => !listed.has(row.name))].map(row => ({
    ...row,
    section: COMMAND_SECTIONS.commands,
  }))
  return [...add, ...commands]
}

/** dsh resolution.ts `BUILTINS`: the definitions whose localized client face
 *  dsh's ui-commands owns, keyed by the descriptor's `definitionId`. It stays
 *  a mirror because dsh's client packages ship as loader bundles
 *  (window.__ModuleLoader__ factories, no importable modules — see
 *  menu-view.tsx's header). A command dsh's table does not carry renders bare
 *  here too — the pet menu shows exactly what dsh's own menu shows. */
const BUILTINS = {
  goal: '@deepseek-ai/dsh-command-goal',
  plan: '@deepseek-ai/dsh-plan-mode',
  feedback: '@deepseek-ai/dsh-command-feedback',
  compact: '@deepseek-ai/dsh-command-compact',
  permission: '@deepseek-ai/dsh-permission-presets',
  export: '@deepseek-ai/dsh-session-log-export',
} as const

type BuiltinCommandName = keyof typeof BUILTINS

/** dsh presentation.ts `HOST_FACES`, with the `command` dictionary's zh copy:
 *  a built-in's catalog descriptor carries English text only, so its menu row
 *  takes its label, description and glyph from here. */
const HOST_FACES: Record<BuiltinCommandName, { label: string; description: string; icon: ComponentType<IconProps> }> = {
  goal: { label: '目标', description: '设置或查看长期任务目标', icon: IconGoalOutlineRegular },
  plan: { label: '计划', description: '进入或退出计划模式', icon: IconPlanOutlineRegular },
  feedback: { label: '反馈', description: '发送关于当前会话的反馈', icon: IconPaperPlaneOutlineRegular },
  compact: { label: '压缩', description: '压缩以上对话内容', icon: IconCompactOutlineRegular },
  permission: { label: '权限', description: '切换权限预设（沙箱模式与审批策略）', icon: PermissionIconFullAccessRegular },
  export: { label: '下载日志', description: '将当前会话内容导出为 ZIP', icon: IconDownloadOutlineRegular },
}

/** dsh's face table is closed to its own built-ins, so a lucky command's row
 *  copy lives here. Keep it in step with the dsh client half
 *  (plugins/lucky-commands/client.js), which faces the same row in dsh's menu. */
const LUCKY_FACES: Partial<Record<string, { label: string; description: string; icon: ComponentType<IconProps> }>> = {
  voice: { label: '语音', description: '切换语音回复模式', icon: IconMicrophoneOutlineRegular },
}

/** The localized menu face of a catalog row (dsh `builtinRowFace`): lucky's
 *  commands take their face from the table above, dsh's built-ins from its
 *  own table, and every other row keeps its catalog description — exactly as
 *  dsh's own menu renders it (its client faces are a closed first-party table). */
function rowFace(c: CommandDescriptor): Pick<InputTriggerCandidate, 'label' | 'description' | 'icon'> {
  const lucky = LUCKY_FACES[c.name]
  if (lucky !== undefined) return lucky
  const builtin = (Object.keys(BUILTINS) as BuiltinCommandName[]).find(name => c.definitionId === BUILTINS[name])
  if (builtin !== undefined) return HOST_FACES[builtin]
  return { description: c.description }
}

/** Boundary weight of one name character: the start and a `-`/`_` seam. */
function boundaryBonus(name: string, index: number): number {
  return index === 0 || name.charAt(index - 1) === '-' || name.charAt(index - 1) === '_' ? 8 : 0
}

/** Strongest ordered-subsequence alignment in O(name × query): adjacent and
 *  boundary matches earn weight, skipped and leading characters cost it.
 *  Undefined when the query is not a subsequence of the name. */
function alignmentScore(name: string, query: string): number | undefined {
  if (query.length > name.length) return undefined
  const noMatch = Number.NEGATIVE_INFINITY
  let previous = Array<number>(name.length).fill(noMatch)
  for (let index = 0; index < name.length; index++) {
    if (name.charAt(index) === query.charAt(0)) previous[index] = 1 + boundaryBonus(name, index) - index
  }
  for (let queryIndex = 1; queryIndex < query.length; queryIndex++) {
    const current = Array<number>(name.length).fill(noMatch)
    let left = noMatch
    let leftLeft = noMatch
    let bestGapped = noMatch
    for (let index = 0; index < name.length; index++) {
      const prior = previous[index]
      if (leftLeft !== noMatch) bestGapped = Math.max(bestGapped, leftLeft + index - 2)
      if (name.charAt(index) === query.charAt(queryIndex)) {
        const bonus = 1 + boundaryBonus(name, index)
        let score = noMatch
        if (left !== noMatch) score = left + bonus + 4
        if (bestGapped !== noMatch) score = Math.max(score, bestGapped + bonus + 1 - index)
        current[index] = score
      }
      leftLeft = left
      left = prior
    }
    previous = current
  }
  let best = noMatch
  for (const score of previous) best = Math.max(best, score)
  return best === noMatch ? undefined : best
}

/** Rank named rows by a menu query — dsh ui-primitives' `rankByName`, which
 *  0.3.0's client bundle no longer exports: prefix hits first, then alignment
 *  score, then source order. `label` is a second search key beside the name. */
function rankByName<T extends { name: string; label?: string }>(items: readonly T[], rawQuery: string): readonly T[] {
  const query = rawQuery.toLowerCase()
  if (query === '') return items
  const ranked: { item: T; index: number; prefix: boolean; score: number }[] = []
  items.forEach((item, index) => {
    const keys = item.label === undefined ? [item.name] : [item.name, item.label]
    let prefix = false
    let score: number | undefined
    for (const key of keys) {
      const lower = key.toLowerCase()
      const keyScore = alignmentScore(lower, query)
      if (keyScore === undefined) continue
      prefix ||= lower.startsWith(query)
      score = score === undefined ? keyScore : Math.max(score, keyScore)
    }
    if (score !== undefined) ranked.push({ item, index, prefix, score })
  })
  ranked.sort((left, right) => Number(right.prefix) - Number(left.prefix) || right.score - left.score || left.index - right.index)
  return ranked.map(match => match.item)
}

/** dsh ui-commands rows: the catalog name is the row identity, its face rides
 *  the tables above, and the insertion text is the `/name ` line. dsh hides a
 *  leading-input command (`input.hint`) unless the token opens the draft, and
 *  arranges the empty query into the Add and Commands sections; a typed one
 *  ranks every row by the shared name-and-label ranking. The insertion stays
 *  the registered name: this composer submits its draft verbatim, so a
 *  localized token (dsh resolves one back client-side before submitting)
 *  would reach the host as a line it cannot resolve. */
function commandItems(commands: CommandDescriptor[], hit: TriggerHit): readonly InputTriggerCandidate[] {
  const rows = commands
    .filter(c => hit.position === 'leading' || c.input?.hint === undefined)
    .map(c => ({
      name: c.name,
      ...rowFace(c),
      ...(c.input !== undefined ? { hint: c.input.hint } : {}),
      value: `/${c.name} `,
    }))
  return hit.query === '' ? sectionRows(rows) : rankByName(rows, hit.query)
}

/** dsh ui-skill rows: the same name ranking ui-commands applies, and the same
 *  `/name ` insertion text. A skill the model may not invoke renders with
 *  dsh's `menu.userOnly` prefix; rows carrying no policy at all — lucky's own
 *  store, which has no frontmatter invocation — are described plainly. */
function skillItems(
  skills: readonly { name: string; description: string; invocation?: { modelInvocable: boolean } }[],
  query: string,
): InputTriggerCandidate[] {
  return rankByName(skills, query).map(s => ({
    name: s.name,
    description: s.invocation?.modelInvocable === false ? `${USER_ONLY} · ${s.description}` : s.description,
    value: `/${s.name} `,
  }))
}

// ── The shell ──────────────────────────────────────────────────────────

export interface InputTrigger {
  /** dsh's menu state: the live token, the groups it opened, the highlight. */
  state: MenuState
  /** Last settled command catalog — the claim seat reads it without a fetch. */
  catalog: { readonly current: readonly CommandDescriptor[] }
  /** dsh MenuView's store face over the same state. */
  menu: SnapshotStore<MenuState>
  /** Re-run detection after every draft/caret change. */
  detect: (draft: string, caret: number) => void
  move: (dir: 1 | -1) => void
  hover: (source: string, index: number) => void
  dismiss: () => void
  /** Replace the live token's span with the addressed candidate's insertion
   *  text. A `drill` pick (dsh's Tab / row chevron) keeps the menu open on
   *  the rewritten token. Returns `{ next, caret, reopen }` or null when the
   *  candidate is gone or its group is still pending (dsh controller.ts pick
   *  fences on the ready status). */
  pickAt: (
    source: string,
    index: number,
    action?: PickAction,
  ) => { next: string; caret: number; reopen: boolean } | null
  /** The row the keys would act on, or null. */
  highlightedItem: InputTriggerCandidate | null
}

export function useInputTrigger(value: string): InputTrigger {
  const { store: menu, set } = useMemo(() => createStore<MenuState>(MENU_CLOSED), [])
  const state = useSyncExternalStore(cb => menu.subscribe(cb), () => menu.getSnapshot())
  const fetchRef = useRef<AbortController | null>(null)
  const catalogRef = useRef<readonly CommandDescriptor[]>([])

  /** One reduction, skipping the store write on a no-op (controller.ts reduce). */
  const reduce = useCallback(
    (ev: MenuEvent): void => {
      const cur = menu.getSnapshot()
      const next = menuReduce(cur, ev)
      if (next !== cur) set(next)
    },
    [menu, set],
  )

  const detect = useCallback(
    (draft: string, caret: number) => {
      const hit = detectTrigger(draft, caret, TRIGGER_GUARD)
      const prev = menu.getSnapshot()
      if (hit === null) {
        fetchRef.current?.abort()
        reduce({ type: 'close' })
        return
      }
      // Same live token (same span, query and trigger) → keep the settled
      // groups; controller.ts stops here for the same reason.
      if (
        prev.open &&
        prev.hit !== null &&
        prev.hit.trigger === hit.trigger &&
        prev.hit.query === hit.query &&
        prev.hit.quoted === hit.quoted &&
        prev.hit.span.start === hit.span.start &&
        prev.hit.span.end === hit.span.end
      ) {
        return
      }
      // The frozen `hit` event carries no roster, so a fresh open (or a
      // trigger switch) seeds the groups before dispatching it. A refinement
      // over the same trigger does not reseed: the previous rows stay up
      // while the new fetch runs.
      if (!prev.open || prev.hit === null || prev.hit.trigger !== hit.trigger) {
        set(seedGroups(prev, SOURCES[hit.trigger]))
      }
      reduce({ type: 'hit', hit })
    },
    [menu, reduce, set],
  )

  // Candidate fetch for the live generation, superseded on every new token.
  // Debounced per keystroke (dsh polls under every keystroke; the pet input
  // settles for one round per settled query).
  useEffect(() => {
    const hit = state.hit
    if (!hit) return
    const generation = state.generation
    const ctrl = new AbortController()
    fetchRef.current?.abort()
    fetchRef.current = ctrl
    const timer = setTimeout(() => {
      if (hit.trigger === '/') {
        void getCommandList(ctrl.signal)
          .then((commands) => {
            if (!ctrl.signal.aborted) {
              catalogRef.current = commands
              reduce({
                type: 'source-settled',
                generation,
                source: 'command',
                items: commandItems(commands, hit),
              })
            }
          })
          .catch(() => { reduce({ type: 'source-failed', generation, source: 'command' }) })
        void listSkills()
          .then((skills) => {
            if (!ctrl.signal.aborted) {
              reduce({
                type: 'source-settled',
                generation,
                source: 'skill',
                items: skillItems(skills, hit.query),
              })
            }
          })
          .catch(() => { reduce({ type: 'source-failed', generation, source: 'skill' }) })
        return
      }
      void Promise.all([
        getFileReferences(hit.query, ctrl.signal).catch(() => null),
        getSessionReferences(hit.query, ctrl.signal).catch(() => null),
      ]).then(([files, sessions]) => {
        if (ctrl.signal.aborted) return
        const items = [...(files ? fileItems(files, hit.quoted) : []), ...(sessions ? sessionItems(sessions) : [])]
        reduce({ type: 'source-settled', generation, source: 'reference', items })
      })
    }, 120)
    return () => { clearTimeout(timer) }
  }, [state.hit, state.generation, reduce])

  const pickAt = useCallback(
    (source: string, index: number, action?: PickAction): { next: string; caret: number; reopen: boolean } | null => {
      const cur = menu.getSnapshot()
      const hit = cur.hit
      if (!cur.open || hit === null) return null
      const group = cur.groups.find(g => g.source === source)
      const item = group !== undefined && group.status === 'ready' ? group.items[index] : undefined
      if (item?.value === undefined) return null
      return {
        next: value.slice(0, hit.span.start) + item.value + value.slice(hit.span.end),
        caret: hit.span.start + item.value.length,
        reopen: action === 'drill',
      }
    },
    [menu, value],
  )

  const highlightedItem = useMemo(() => {
    const highlight = state.highlight
    if (!highlight) return null
    return state.groups.find(g => g.source === highlight.source)?.items[highlight.index] ?? null
  }, [state])

  return {
    state,
    catalog: catalogRef,
    menu,
    detect,
    move: useCallback((dir: 1 | -1) => { reduce({ type: 'move', dir }) }, [reduce]),
    hover: useCallback((source: string, index: number) => { reduce({ type: 'hover', source, index }) }, [reduce]),
    dismiss: useCallback(() => { reduce({ type: 'close' }) }, [reduce]),
    pickAt,
    highlightedItem,
  }
}

// ── Menu wiring (dsh MenuView + lucky's store) ─────────────────────────

export function TriggerMenu({
  menu,
  hover,
  pick,
  dismiss,
}: {
  menu: SnapshotStore<MenuState>
  hover: InputTrigger['hover']
  pick: (source: string, index: number, action?: PickAction) => void
  dismiss: () => void
}): ReactNode {
  return (
    <MenuView
      menu={menu}
      headers={NO_HEADERS}
      onPick={pick}
      onCrumb={() => {}}
      onHover={hover}
      onDismiss={dismiss}
      t={tMenu}
    />
  )
}
