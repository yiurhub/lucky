// Mirror of dsh-client-ui-input-trigger's composer menu for the pet chat
// input (behaviour audited against the installed bundle, client.js):
//   - detection core: activeAtToken grammar (@"…" quoted form), word-boundary
//     rule with the URL carve-outs, caret-backward '/' scan (detection.js)
//   - menu semantics: pending groups per generation, per-source settle/fail,
//     all-ready-empty auto-close, wrapping ↑↓ across the flattened item
//     list, hover-validates (menu.js reducer)
//   - interaction: combobox — focus never leaves the textarea; rows are
//     mousedown-picked, outside pointerdown dismisses (MenuView)
//   - insertion: files via the formatFileMention grammar (quoted form
//     preserved, directories keep completion open), sessions insert the
//     candidate's canonical mention verbatim (dsh-client-ui-reference
//     fileCandidate/sessionCandidate builders)
// Visuals ride the same dsh tokens as the dsh menu surface (--dsw-specific
// menu fill, alias labels, elevation-prominent, r20).
import { useCallback, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { Icon, type IconName } from '@renderer/ui/components/icon';
import {
  getFileReferences,
  getSessionReferences,
  getCommandList,
  type FileReferenceCandidate,
  type SessionReferenceCandidate,
  type CommandDescriptor,
} from '@renderer/core/api-client';
import css from './input-trigger.module.css';

// ── Detection core (dsh detection.js + file-reference grammar) ─────────

interface Hit {
  trigger: '/' | '@';
  query: string;
  quoted: boolean;
  /** Span of the live token inside the draft. */
  start: number;
  end: number;
}

function activeAtToken(
  line: string,
  cursorCol: number
): { prefix: string; query: string; quoted: boolean } | undefined {
  const before = line.slice(0, cursorCol);
  const quoted = /(?:^|\s)(@"([^"]*))$/u.exec(before);
  if (quoted?.[1] !== undefined && quoted[2] !== undefined)
    {return { prefix: quoted[1], query: quoted[2], quoted: true };}
  const plain = /(?:^|\s)(@([^\s]*))$/u.exec(before);
  if (plain?.[1] === undefined || plain[2] === undefined) return undefined;
  return { prefix: plain[1], query: plain[2], quoted: false };
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const WHITESPACE = /\s/u;

function boundaryOk(draft: string, index: number, char: string): boolean {
  if (index === 0) return true;
  const prev = draft.charAt(index - 1);
  if (WHITESPACE.test(prev)) return true;
  if (WORD_CHAR.test(prev)) return false;
  if (char === '/') {
    if (prev === '/') return false;
    if (prev === ':' && index >= 2 && !WHITESPACE.test(draft.charAt(index - 2))) return false;
  }
  return true;
}

function detectTrigger(draft: string, caret: number): Hit | null {
  const at = activeAtToken(draft, caret);
  if (at) {
    return { trigger: '@', query: at.query, quoted: at.quoted, start: caret - at.prefix.length, end: caret };
  }
  for (let i = caret - 1; i >= 0; i--) {
    const ch = draft.charAt(i);
    if (WHITESPACE.test(ch)) return null;
    if (ch !== '/' || !boundaryOk(draft, i, ch)) continue;
    return { trigger: '/', query: draft.slice(i + 1, caret), quoted: false, start: i, end: caret };
  }
  return null;
}

/** dsh formatFileMention: directories trail a slash; the quoted form is
 *  preserved when the user typed it (or the path needs quoting). */
function formatFileMention(candidate: FileReferenceCandidate, preserveQuote: boolean): string | undefined {
  const path = candidate.kind === 'directory' ? `${candidate.path}/` : candidate.path;
  if (/[\u0000-\u001f\u007f-\u009f"]/u.test(path)) return undefined;
  if (!(preserveQuote || /\s/u.test(path))) return `@${path}`;
  return candidate.kind === 'directory' ? `@"${path}` : `@"${path}"`;
}

// ── Menu model (dsh menu.js reducer semantics) ─────────────────────────

type Source = 'command' | 'reference';

interface MenuItem {
  key: string;
  name: string;
  description?: string;
  icon: IconName;
  /** dsh renders a section-title row above each new section value. */
  section?: string;
  insert: string;
  /** Directory picks keep completion open (grammar: dirs re-trigger). */
  retrigger: boolean;
}

interface Group {
  source: Source;
  status: 'pending' | 'ready';
  items: MenuItem[];
}

interface MenuState {
  hit: Hit | null;
  groups: Group[];
  highlight: { source: Source; index: number } | null;
}

type MenuAction =
  | { type: 'open'; hit: Hit }
  | { type: 'settle'; source: Source; items: MenuItem[] }
  | { type: 'drop'; source: Source }
  | { type: 'move'; dir: 1 | -1 }
  | { type: 'hover'; source: Source; index: number }
  | { type: 'close' };

const flat = (groups: Group[]): Array<{ source: Source; index: number }> =>
  groups.flatMap((g) => g.items.map((_, index) => ({ source: g.source, index })));

const validHighlight = (hl: MenuState['highlight'], groups: Group[]): MenuState['highlight'] => {
  if (!hl) return null;
  const g = groups.find((x) => x.source === hl.source);
  return g && hl.index < g.items.length ? hl : null;
};

function reducer(state: MenuState, action: MenuAction): MenuState {
  switch (action.type) {
    case 'open':
      return {
        hit: action.hit,
        groups: [
          { source: 'command', status: action.hit.trigger === '/' ? 'pending' : 'ready', items: [] },
          { source: 'reference', status: action.hit.trigger === '@' ? 'pending' : 'ready', items: [] },
        ].filter((g) => g.status === 'pending') as Group[],
        highlight: null,
      };
    case 'settle': {
      if (!state.hit) return state;
      const groups = state.groups.map((g) =>
        g.source === action.source ? { ...g, status: 'ready' as const, items: action.items } : g
      );
      if (groups.every((g) => g.status === 'ready' && g.items.length === 0))
        {return { hit: null, groups: [], highlight: null };}
      return { ...state, groups, highlight: validHighlight(state.highlight, groups) ?? firstHighlight(groups) };
    }
    case 'drop': {
      const groups = state.groups.filter((g) => g.source !== action.source);
      if (groups.length === 0 || groups.every((g) => g.items.length === 0))
        {return { hit: null, groups: [], highlight: null };}
      return { ...state, groups, highlight: validHighlight(state.highlight, groups) ?? firstHighlight(groups) };
    }
    case 'move': {
      const pos = flat(state.groups);
      if (pos.length === 0) return state;
      const at = state.highlight
        ? pos.findIndex((p) => p.source === state.highlight!.source && p.index === state.highlight!.index)
        : -1;
      const next = pos[at < 0 ? (action.dir === 1 ? 0 : pos.length - 1) : (at + action.dir + pos.length) % pos.length];
      if (!next || (state.highlight && next.source === state.highlight.source && next.index === state.highlight.index))
        {return state;}
      return { ...state, highlight: next };
    }
    case 'hover': {
      const target = validHighlight({ source: action.source, index: action.index }, state.groups);
      if (!target) return state;
      return { ...state, highlight: target };
    }
    case 'close':
      return { hit: null, groups: [], highlight: null };
  }
}

const firstHighlight = (groups: Group[]): MenuState['highlight'] => {
  const pos = flat(groups.filter((g) => g.items.length > 0));
  return pos[0] ?? null;
};

// ── Sources → menu items (dsh-client-ui-reference item builders) ───────

const GROUP_TITLES: Record<Source, string> = { command: '指令', reference: '文件与会话' };
const SECTION_TITLES = { files: '文件与文件夹', sessions: '对话' };

function fileItems(candidates: FileReferenceCandidate[], preserveQuote: boolean): MenuItem[] {
  return candidates.flatMap((candidate) => {
    const mention = formatFileMention(candidate, preserveQuote);
    if (mention === undefined) return [];
    const slash = candidate.path.lastIndexOf('/');
    const name = candidate.path.slice(slash + 1);
    const parent = slash < 0 ? '' : candidate.path.slice(0, slash);
    const directory = candidate.kind === 'directory';
    return [
      {
        key: mention,
        name: `${name}${directory ? '/' : ''}`,
        ...(parent !== '' ? { description: parent } : {}),
        icon: (directory ? 'folder' : 'file') as IconName,
        section: SECTION_TITLES.files,
        insert: mention,
        retrigger: directory,
      },
    ];
  });
}

/** dsh relativeTime buckets (reference UI session age). */
function relativeAge(createdAt: number): string {
  const s = Math.max(0, Math.floor((Date.now() - createdAt) / 1000));
  if (s < 60) return '刚刚';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}分钟`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}小时`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}天`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}个月`;
  return `${Math.floor(mo / 12)}年`;
}

function sessionItems(candidates: SessionReferenceCandidate[]): MenuItem[] {
  return candidates.map((candidate) => {
    // dsh sessionCandidate: same-workspace sessions show only the age;
    // otherwise `cwd · age` (（无工作目录） when none was recorded).
    const age = relativeAge(candidate.createdAt);
    const location = candidate.sameWorkspace
      ? undefined
      : candidate.cwd === undefined
        ? '（无工作目录）'
        : candidate.cwd;
    return {
      key: candidate.mention,
      name: candidate.label,
      description: location === undefined ? age : `${location} · ${age}`,
      icon: 'message-square' as IconName,
      section: SECTION_TITLES.sessions,
      insert: candidate.mention,
      retrigger: false,
    };
  });
}

function commandItems(commands: CommandDescriptor[], query: string): MenuItem[] {
  const q = query.toLowerCase();
  return commands
    .filter((c) => c.name.toLowerCase().startsWith(q))
    .map((c) => ({
      key: `/${c.name}`,
      name: `/${c.name}`,
      description: c.description,
      icon: 'command' as IconName,
      insert: `/${c.name} `,
      retrigger: false,
    }));
}

// ── Hook ───────────────────────────────────────────────────────────────

export interface InputTrigger {
  state: MenuState;
  /** Re-run detection after every draft/caret change. */
  detect: (draft: string, caret: number) => void;
  move: (dir: 1 | -1) => void;
  hover: (source: Source, index: number) => void;
  dismiss: () => void;
  /** Replace the live span with the highlighted item's insertion text.
   *  Returns `{ next, caret, reopen }` or null when nothing is picked. */
  pick: () => { next: string; caret: number; reopen: boolean } | null;
  highlightedItem: MenuItem | null;
}

export function useInputTrigger(value: string): InputTrigger {
  const [state, dispatch] = useReducer(reducer, { hit: null, groups: [], highlight: null });
  const fetchRef = useRef<AbortController | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const detect = useCallback((draft: string, caret: number) => {
    const hit = detectTrigger(draft, caret);
    const cur = stateRef.current.hit;
    // Same live token (same span + query) → keep the settled groups; only
    // a new token re-opens with pending groups (dsh's generation CAS).
    if (
      hit &&
      cur &&
      cur.trigger === hit.trigger &&
      cur.query === hit.query &&
      cur.start === hit.start &&
      cur.end === hit.end
    )
      {return;}
    if (!hit) {
      fetchRef.current?.abort();
      dispatch({ type: 'close' });
      return;
    }
    dispatch({ type: 'open', hit });
  }, []);

  // Feed the pending group(s) for the live hit — debounced per keystroke,
  // aborted on supersede (dsh polls sources under every keystroke; the
  // pet input settles for one round per settled query).
  useEffect(() => {
    const hit = state.hit;
    if (!hit) return;
    const ctrl = new AbortController();
    fetchRef.current?.abort();
    fetchRef.current = ctrl;
    const timer = setTimeout(() => {
      if (hit.trigger === '/') {
        void getCommandList(ctrl.signal)
          .then((commands) => {
            if (!ctrl.signal.aborted)
              {dispatch({ type: 'settle', source: 'command', items: commandItems(commands, hit.query) });}
          })
          .catch(() => dispatch({ type: 'drop', source: 'command' }));
        return;
      }
      void Promise.all([
        getFileReferences(hit.query, ctrl.signal).catch(() => null),
        getSessionReferences(hit.query, ctrl.signal).catch(() => null),
      ]).then(([files, sessions]) => {
        if (ctrl.signal.aborted) return;
        const items = [...(files ? fileItems(files, hit.quoted) : []), ...(sessions ? sessionItems(sessions) : [])];
        dispatch({ type: 'settle', source: 'reference', items });
      });
    }, 120);
    return () => clearTimeout(timer);
  }, [state.hit]);

  const pick = useCallback((): { next: string; caret: number; reopen: boolean } | null => {
    const cur = stateRef.current;
    if (!cur.hit || !cur.highlight) return null;
    const group = cur.groups.find((g) => g.source === cur.highlight!.source);
    const item = group?.items[cur.highlight.index];
    if (!item) return null;
    return {
      next: value.slice(0, cur.hit.start) + item.insert + value.slice(cur.hit.end),
      caret: cur.hit.start + item.insert.length,
      reopen: item.retrigger,
    };
  }, [value]);

  const highlightedItem = useMemo(() => {
    if (!state.highlight) return null;
    return state.groups.find((g) => g.source === state.highlight!.source)?.items[state.highlight.index] ?? null;
  }, [state]);

  return {
    state,
    detect,
    move: useCallback((dir: 1 | -1) => dispatch({ type: 'move', dir }), []),
    hover: useCallback((source: Source, index: number) => dispatch({ type: 'hover', source, index }), []),
    dismiss: useCallback(() => dispatch({ type: 'close' }), []),
    pick,
    highlightedItem,
  };
}

// ── MenuView (dsh MenuView: group titles, sections, skeleton, combobox) ─

export function TriggerMenu({
  state,
  hover,
  pick,
  dismiss,
}: {
  state: MenuState;
  hover: InputTrigger['hover'];
  pick: () => void;
  dismiss: () => void;
}): ReactNode {
  const open = state.hit !== null && state.groups.some((g) => g.items.length > 0 || g.status === 'pending');
  const listRef = useRef<HTMLDivElement | null>(null);
  const highlight = state.highlight;

  useEffect(() => {
    if (!highlight) return;
    listRef.current
      ?.querySelector(`[data-item="${highlight.source}-${highlight.index}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent): void => {
      if (!(ev.target instanceof Node)) return;
      if (listRef.current?.contains(ev.target)) return;
      if (listRef.current?.parentElement?.contains(ev.target)) return; // composer card
      dismiss();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, dismiss]);

  if (!open) return null;
  return (
    <div ref={listRef} className={css.menu} data-trigger-menu>
      <div className={css.viewport} role="listbox" aria-label="触发候选建议">
        {state.groups.map((group) => (
          <div key={group.source} data-source={group.source}>
            {group.status === 'ready' && group.items.length === 0 ? null : (
              <>
                {group.status === 'pending' ? (
                  <div className={css.groupTitle} role="presentation">
                    {GROUP_TITLES[group.source]}
                  </div>
                ) : null}
                {group.status === 'pending' && group.items.length === 0 ? (
                  <div role="status" aria-label="正在加载…" data-source={group.source}>
                    <div className={css.skeletonRow}>
                      <span className={css.skeletonBar} style={{ width: '32%' }} />
                    </div>
                    <div className={css.skeletonRow}>
                      <span className={css.skeletonBar} style={{ width: '48%' }} />
                    </div>
                  </div>
                ) : (
                  group.items.map((item, index) => {
                    const active = highlight !== null && highlight.source === group.source && highlight.index === index;
                    return (
                      <>
                        {item.section !== undefined && item.section !== group.items[index - 1]?.section ? (
                          <div className={css.sectionTitle} role="presentation">
                            {item.section}
                          </div>
                        ) : null}
                        <button
                          key={item.key}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-item={`${group.source}-${index}`}
                          className={`${css.item}${active ? ` ${css.active}` : ''}`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            pick();
                          }}
                          onMouseMove={active ? undefined : () => hover(group.source, index)}
                        >
                          <span className={css.itemIcon} aria-hidden>
                            <Icon name={item.icon} size={16} />
                          </span>
                          <span className={css.itemName}>{item.name}</span>
                          {item.description !== undefined ? (
                            <span className={css.itemDescription}>{item.description}</span>
                          ) : null}
                        </button>
                      </>
                    );
                  })
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
