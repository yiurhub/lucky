// 通用设置 — 会话路由、后端连接。

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { subscribeClientSettings, usePersonas, useUI } from '@lucky/client-runtime/stores/index.js'
import {
  invalidateSettingsCache,
  setSessionEffort,
  getCwdConfig,
  setDefaultCwd,
  getLive2dPrompt,
  setLive2dPrompt,
  type WorkspaceOption,
} from '@lucky/client-runtime/core/api-client.js'
import { TextInput, Dropdown, Toggle, Skeleton, Button } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import {
  IconDarkOutlineMedium,
  IconFollowsystemOutlineMedium,
  IconLightOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { FormModal } from '@lucky/ui-components/form-modal/index.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { CHAT_INPUT_DEFAULTS, VOICE_INPUT_DEFAULTS } from '@lucky/contracts/app-config.js'
import type { Settings as SettingsT } from '@lucky/contracts/types.js'
import { formatHotkey, previewFromEvent, serializeFromEvent } from '@lucky/client-runtime/core/hotkey.js'
import { GroupCard, GroupRow } from './general/layout'
import { DesktopUpdateCard } from './general/update-card'
import { OverviewHero } from './general/overview'
import { VoiceModelList } from './general/voice-model-row'
import { EffortUltracode, type EffortStop } from './general/effort-ultracode'
import { useAppearance } from '@lucky/ui-settings/appearance.js'
import { useOptionalTheme } from '@lucky/ui-theme/theme.js'
import type { Page } from '@lucky/ui-settings/panels.js'
import css from './general-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { updateSettings } from '@lucky/client-runtime/stores/index.js'
import { bindSession, getActiveSessionId, getSession, listSessions, type SessionRecord } from '@lucky/client-runtime/apis/sessions.js'
import { eventsSocketUrl } from '@lucky/client-runtime/apis/events.js'
import { shell } from '@lucky/client-runtime/host.js'

const m = makeScoped(css)

/** dsh's own appearance cubes — the three persisted preferences, in its order
 *  (light, dark, follow-system). The control is dsh's, not a lucky invention. */
const THEMES = [
  { id: 'light' as const, label: '亮色', Icon: IconLightOutlineMedium },
  { id: 'dark' as const, label: '暗色', Icon: IconDarkOutlineMedium },
  { id: 'system' as const, label: '跟随系统', Icon: IconFollowsystemOutlineMedium },
] as const
/** WS bridge reconnect delay (backend down / restarted). */
const WS_RETRY_MS = 5000

/** Status pill for the working-directory row: its copy and tone. A null
 *  `workspaces` means the list is unknown — the dsh host that owns it is not
 *  up yet — which is a different answer from a host that genuinely has none. */
function cwdRowStatus(
  loaded: boolean,
  error: string | null,
  workspaces: WorkspaceOption[] | null,
): { text: string; tone: 'live' | 'muted' } {
  if (!loaded) return { text: '加载中…', tone: 'muted' }
  if (error) return { text: '读取失败', tone: 'muted' }
  if (workspaces === null) return { text: 'agent 未就绪', tone: 'muted' }
  return { text: `${workspaces.length} 个工作区`, tone: workspaces.length > 0 ? 'live' : 'muted' }
}

export function GeneralPanel({ navigate: _navigate }: { navigate?: (page: Page) => void }): React.JSX.Element {
  const [uiState, dispatchUI] = useUI()
  const [personasState] = usePersonas()
  const { navMode, setNavMode } = useAppearance()
  const { theme, setTheme } = useOptionalTheme()
  const s = uiState.settings

  // Session list — the home panel stays mounted for the whole console
  // lifetime (keep-alive tabs + hideOnClose window), so a mount-time fetch
  // alone goes stale. The backend announces every creation and deletion on the
  // bus (`session:added` / `session:removed`), and the WS branch below refetches
  // on it; the reconnect resync and the one tick on window re-show cover what
  // the socket missed while it was down or the window was hidden.
  const [sessionIds, setSessionIds] = useState<string[]>([])
  // Distinct from `sessionIds.length === 0`, which is also the state of a
  // backend that genuinely has no session — the status must not read 暂无
  // while the list is still being read.
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const refreshSessions = useCallback(() => {
    let cancelled = false
    void listSessions({ stats: false })
      .then((list) => {
        if (cancelled) return
        setSessionIds(
          Array.isArray(list) ? list.map(x => x.id).filter((id): id is string => typeof id === 'string') : [],
        )
      })
      .catch(() => {
        /* unreachable backend — the empty list is the truthful state */
      })
      .finally(() => {
        if (!cancelled) setSessionsLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])
  useEffect(() => refreshSessions(), [refreshSessions])
  // One catch-up tick when the window re-shows — not a poll: an event that
  // landed while this document was hidden is re-read once, on demand.
  useEffect(() => {
    const onVisible = (): void => {
      if (!document.hidden) refreshSessions()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => { document.removeEventListener('visibilitychange', onVisible) }
  }, [refreshSessions])

  // Reasoning effort for the active session (per-session, like model). Read
  // with the session record — dsh's own model metadata, no transcript fold —
  // and re-read on session change; a write elsewhere is picked up by that read.
  const [effort, setEffortState] = useState<string>('')
  // dsh per-model reasoning metadata (efforts + defaultEffort) from the same
  // record — the effort slider's stop list.
  const [reasoning, setReasoning] = useState<SessionRecord['reasoning']>(null)
  // No active session means "nothing to read", not "still reading" — the
  // effort placeholder below keys off this rather than off `reasoning`.
  const [statsLoaded, setStatsLoaded] = useState(false)
  // The session the effort bar belongs to is the BOUND conversation — the
  // backend's active-session flag, not this window's settings copy. Resolving
  // it through the same authority keeps the bar on the conversation live2d is
  // bound to even when another window moved the bind.
  const [activeSid, setActiveSid] = useState<string | null>(null)
  const refreshStats = useCallback(() => {
    setStatsLoaded(false)
    let cancelled = false
    // Read through a call: TS narrows a captured `let` to its literal
    // initial value across the await, and the linter rejects the check.
    const isCancelled = (): boolean => cancelled
    void getActiveSessionId()
      .then(async (sid) => {
        if (isCancelled()) return
        setActiveSid(sid || null)
        if (!sid) {
          setEffortState('')
          setReasoning(null)
          return
        }
        const record = await getSession(sid)
        if (isCancelled()) return
        setEffortState(record?.effort || '')
        setReasoning(record?.reasoning ?? null)
      })
      .catch(() => {
        /* session cold / unreachable - keep the default */
      })
      .finally(() => {
        if (!isCancelled()) setStatsLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])
  useEffect(() => refreshStats(), [refreshStats])
  // Model switches (providers page / session binding) re-resolve the effort
  // slider's stop list — dsh renders the control iff the model reports efforts.
  // Sources: desktop settings writes (IPC), the backend bus via the WS bridge
  // (config default change, session binding change). The WS branch silently
  // degrades — the refetch is cheap and cached backend-side.
  useEffect(() => subscribeClientSettings(() => refreshStats()), [refreshStats])
  useEffect(() => {
    let disposed = false
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    // The URL is derived from the backend's own address: a spelled-out
    // `ws://127.0.0.1:14521` is wrong the moment the backend is pointed
    // elsewhere, and the socket then connects to nothing without saying so.
    // No session filter: this panel follows whichever session is active, and
    // the active one moves — a filtered socket would go deaf to the very
    // event that announces the move.
    const connect = async (): Promise<void> => {
      const url = await eventsSocketUrl({ sessionFilter: false }).catch(() => null)
      if (disposed || url === null) return
      ws = new WebSocket(url)
      // Resync once on (re)connect — effort may have moved elsewhere while
      // the socket was down (backend restart, an effort change), and a session
      // created or deleted in that window was announced to nobody.
      ws.onopen = () => {
        refreshStats()
        refreshSessions()
      }
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data as string) as { payload?: { type?: string } }
          const type = msg.payload?.type
          if (type === 'session.meta-changed' || type === 'config.changed' || type === 'session.active-changed') refreshStats()
          if (type === 'session.added' || type === 'session.removed') refreshSessions()
        } catch {
          /* malformed frame — ignore */
        }
      }
      ws.onclose = () => {
        if (disposed) return
        retry = setTimeout(() => { void connect() }, WS_RETRY_MS)
      }
    }
    void connect()
    return () => {
      disposed = true
      if (retry) clearTimeout(retry)
      ws?.close()
    }
  }, [refreshStats, refreshSessions])
  // Slider stops are dsh's per-model reasoning metadata, by dsh's own rules:
  // no metadata (host down / model without adapter efforts) -> no control at
  // all, and the no-effort node exists only while dsh reports no
  // `defaultEffort` — the same two conditions dsh's own effort menu applies.
  // Its label is dsh's `effort.providerDefault`; that string lives in dsh's
  // client bundle, so the rule is mirrored rather than imported.
  const effortStops = useMemo<EffortStop[] | undefined>(() => {
    if (!reasoning?.efforts.length) return undefined
    return [
      ...(reasoning.defaultEffort
        ? []
        : [{ value: 'auto', label: 'Default', description: '由模型提供方决定' }]),
      ...reasoning.efforts.map(e => ({ value: e.id, label: e.name, description: e.description ?? '' })),
    ]
  }, [reasoning])
  const onEffortChange = useCallback(
    (v: string): void => {
      setEffortState(v)
      if (activeSid) void setSessionEffort(activeSid, v)
    },
    [activeSid],
  )

  // Voice-model list + download state live in VoiceModelList (its own file)
  // so progress ticks re-render only that subtree, not the whole panel.

  // Hotkey-capture state — live between focus and blur. The preview
  // state shows the held-modifier prefix before the user picks the
  // real key.
  const [hotkeyListening, setHotkeyListening] = useState(false)
  const [hotkeyPreview, setHotkeyPreview] = useState('')

  function patch<K extends keyof NonNullable<SettingsT>>(field: K, value: NonNullable<SettingsT>[K]): void {
    void updateSettings({ [field]: value })
  }
  // Voice input is a nested object; partial updates merge over the
  // current value (falling back to defaults when nothing's stored yet)
  // and write the full object — the patch schema expects the complete shape.
  const vi = useMemo(() => ({ ...VOICE_INPUT_DEFAULTS, ...(s?.voiceInput ?? {}) }), [s?.voiceInput])
  const patchVoice = useCallback(
    (partial: Partial<NonNullable<NonNullable<SettingsT>['voiceInput']>>): void => {
      void updateSettings({ voiceInput: { ...vi, ...partial } })
    },
    [vi],
  )
  function onSessionChange(id: string): void {
    // One authority: the backend's active flag, moved by the bind route — which
    // also drops the client's cached id, and the bus event it raises is what
    // re-reads every panel. The dsh window's own navigation is not moved.
    void bindSession(id)
  }

  // Default working directory — a BACKEND setting (config.json `defaults.cwd`),
  // not a desktop one: the backend reads it when it creates a session, so the
  // field is stored and read through the config API rather than the settings
  // patch above. Loaded once on mount; a session's cwd is fixed at creation,
  // so only conversations started later mount here.
  // System prompt — dsh's own instructions file, read through the backend. The
  // panel holds a display copy only; the card's modal owns writes and reports
  // the route's own message when one fails.
  const [promptValue, setPromptValue] = useState('')
  useEffect(() => {
    let cancelled = false
    void getLive2dPrompt()
      .then((v) => {
        if (!cancelled) setPromptValue(v)
      })
      .catch(() => {
        /* agent 未就绪 — 编辑器留空，保存时会报错 */
      })
    return () => {
      cancelled = true
    }
  }, [])

  const [defaultCwd, setDefaultCwdValue] = useState('')
  // The dropdown's options ARE dsh's workspace registry (read server-side).
  // `null` is "not known", never `[]`: a dsh host with no workspace yet and a
  // host that is still booting must not render the same control.
  const [workspaces, setWorkspaces] = useState<WorkspaceOption[] | null>(null)
  const [cwdLoaded, setCwdLoaded] = useState(false)
  const [cwdError, setCwdError] = useState<string | null>(null)
  const cwdRetry = useRef<ReturnType<typeof setTimeout> | null>(null)
  // A read that answers with no list is the host not having registered its
  // workspaces yet (still booting, or restarted under this window), and a read
  // that throws is the backend not answering — both resolve on their own, so
  // keep asking on the WS bridge's cadence instead of pinning the row to 未就绪
  // for the console's whole lifetime (the panel stays mounted while hidden).
  const loadCwd = useCallback((): void => {
    const retry = (): void => {
      cwdRetry.current ??= setTimeout(() => {
        cwdRetry.current = null
        loadCwd()
      }, WS_RETRY_MS)
    }
    void getCwdConfig()
      .then((r) => {
        setDefaultCwdValue(r.cwd)
        setWorkspaces(r.workspaces)
        setCwdError(null)
        if (r.workspaces === null) retry()
      })
      .catch((e: unknown) => {
        setCwdError(e instanceof Error ? e.message : String(e))
        retry()
      })
      .finally(() => { setCwdLoaded(true) })
  }, [])
  useEffect(loadCwd, [loadCwd])
  useEffect(
    () => () => {
      if (cwdRetry.current) clearTimeout(cwdRetry.current)
    },
    [],
  )
  const saveDefaultCwd = useCallback(
    (value: string): void => {
      void setDefaultCwd(value)
        .then((saved) => {
          setDefaultCwdValue(saved)
          dispatchUI({
            type: 'toast',
            text: saved ? `默认工作目录已设为 ${saved}` : '默认工作目录已清空',
            durationMs: 8_000,
          })
        })
        .catch((e: unknown) => {
          // The backend refuses a path that is not an existing directory and
          // says which one — surface that verbatim instead of a generic failure.
          dispatchUI({ type: 'toast', text: `保存失败：${e instanceof Error ? e.message : String(e)}`, durationMs: 8_000 })
        })
    },
    [dispatchUI],
  )
  // Dropdown option value is the path — that is what `defaults.cwd` stores and
  // what the backend resolves; the label is dsh's own title. No `sub`: the
  // trigger renders one, and its extra line made this control wider than the
  // sibling dropdowns in the same card column.
  const cwdItems = useMemo(
    () => [
      { value: '', label: '未设置' },
      ...(workspaces ?? []).map(w => ({
        value: w.path,
        // dsh titles a workspace after its final path segment, so the path
        // only stands in for a record someone renamed to an empty string.
        label: w.title || w.path,
      })),
    ],
    [workspaces],
  )
  // Three distinct "no list to offer" answers — still reading, the read
  // failed, and the host that owns the list is not up yet.
  const cwdPill = cwdRowStatus(cwdLoaded, cwdError, workspaces)
  let cwdControl: ReactNode = (
    <Dropdown block value={defaultCwd} onChange={saveDefaultCwd} items={cwdItems} placeholder="未设置" />
  )
  if (!cwdLoaded) {
    cwdControl = <Skeleton height={36} width="100%" />
  } else if (workspaces === null || cwdError) {
    // Nothing to offer. An empty dropdown here would read as "there are no
    // directories", which is the one thing we do not know.
    cwdControl = (
      <Button variant="secondary" onClick={loadCwd}>
        重试
      </Button>
    )
  }
  // Stable handlers for the memoized VoiceModelList.
  const handleVoiceActivate = useCallback((id: string) => { patchVoice({ modelId: id }) }, [patchVoice])
  const handleVoiceToast = useCallback(
    (msg: string) => {
      dispatchUI({ type: 'toast', text: msg, durationMs: 8_000 })
    },
    [dispatchUI],
  )

  const currentPersonaName = personasState.current?.name ?? '—'
  const currentSessionId = s?.sessionId ?? '—'
  const sessionCount = sessionIds.length
  const personaCount = personasState.list.length
  // The remote web origin wins when one is configured: that is the server the
  // windows and plugins actually come from, not the local API beside it.
  const apiBase = s?.baseUrl ?? ''
  // True once `apiBase` is set — feeds the hero backend tone and
  // the GroupRow pill so configured backends read as "live" rather
  // than the neutral tech stub.
  const apiLive = apiBase.trim().length > 0

  return (
    <div className="general-panel">
      {/* Home hero — character card. */}
      <OverviewHero
        persona={currentPersonaName}
        avatar={personasState.current?.avatar}
        character={personasState.current?.character}
        traits={personasState.current?.traits}
        session={currentSessionId}
        sessionsTotal={sessionCount}
        personasTotal={personaCount}
        apiBase={apiBase}
        apiLive={apiLive}
        hasModel={personasState.hasModel}
      />

      <GroupCard
        icon="nav-sessions"
        title="会话与思考"
        hint="宠物聊天的 checkpoint 线程与推理力度。切换后实时生效, 旧会话历史保留。"
      >
        <GroupRow
          label="选择 session"
          hint="从后端注册的 session 列表选一个。"
          status={sessionsLoaded ? (sessionIds.length > 0 ? `${sessionIds.length} 个可用` : '暂无') : '加载中…'}
          statusTone={sessionIds.length > 0 ? 'live' : 'muted'}
        >
          <Dropdown
            block
            value={s?.sessionId ?? ''}
            onChange={onSessionChange}
            placeholder="(后端暂无 session)"
            disabled={sessionIds.length === 0}
            items={sessionIds.map(id => ({ value: id, label: id }))}
          />
        </GroupRow>
        {effortStops ? (
          <EffortUltracode
            value={effort}
            onChange={onEffortChange}
            levels={effortStops}
            defaultId={reasoning?.defaultEffort}
          />
        ) : statsLoaded ? null : (
          <div className={m('effort-uc-panel')} role="status" aria-label="加载推理力度">
            <Skeleton height={44} width="100%" />
          </div>
        )}
      </GroupCard>

      <GroupCard
        icon="hard-drive"
        title="工作目录"
        hint="宠物聊天与网关对话新建时挂载的工作目录。目录在对话创建时固定，已在进行的对话不受影响。"
      >
        <GroupRow
          hint="留空则使用后端进程所在目录；列表来自当前 agent 的工作区，后端只接受已存在的目录。"
          status={cwdPill.text}
          statusTone={cwdPill.tone}
        >
          {cwdControl}
        </GroupRow>
      </GroupCard>

      {/* Nav layout — kept from the retired appearance page (user directive):
          the switcher lives on the home page now. */}
      <GroupCard icon="nav-general" title="导航" hint="设置窗口的导航栏布局。">
        <GroupRow
          label="导航布局"
          hint="顶部胶囊或侧边栏，即时生效。"
          status={navMode === 'side' ? '侧边栏' : '顶部胶囊'}
          statusTone="live"
        >
          <Dropdown
            block
            value={navMode}
            onChange={(v) => { setNavMode(v) }}
            items={[
              { value: 'top', label: '顶部胶囊' },
              { value: 'side', label: '侧边栏' },
            ]}
          />
        </GroupRow>
      </GroupCard>

      <GroupCard icon="palette" title="外观" hint="亮色、暗色或跟随系统；所有窗口与 agents 视图保持同一模式。">
        <div className={m('theme-group')} role="group" aria-label="主题">
          {THEMES.map(({ id, label, Icon: ThemeIcon }) => (
            <button
              key={id}
              type="button"
              className={m(`theme-cube${theme === id ? ' is-selected' : ''}`)}
              aria-pressed={theme === id}
              onClick={() => { setTheme(id) }}
            >
              <ThemeIcon />
              <span className={m('theme-cube-label')}>{label}</span>
            </button>
          ))}
        </div>
      </GroupCard>

      <DesktopUpdateCard />

      <GroupCard icon="nav-backend" title="服务地址" hint="桌面窗口、插件与 API 都来自这个地址。">
        <GroupRow
          label="远程地址"
          hint="留空使用当前本机服务；填写后桌面重启并从该地址加载，不再启动本机后端。"
          status="REMOTE"
          statusTone={s?.baseUrl ? 'live' : 'muted'}
        >
          <TextInput
            id="cfg-remoteBase"
            defaultValue={s?.baseUrl ?? ''}
            placeholder="https://lucky.example.com"
            onBlur={(e) => {
              const value = e.currentTarget.value.trim()
              if (!/^https?:\/\//.test(value)) return
              patch('baseUrl', value)
              invalidateSettingsCache()
            }}
          />
        </GroupRow>
      </GroupCard>

      {/* Own component so keystrokes re-render only this card — the draft
          state and the debounced write live there, not in the panel. */}
      <SystemPromptCard persisted={promptValue} onSaved={setPromptValue} />

      <GroupCard
        icon="message-square"
        title="聊天输入"
        hint="输入框在配置时间内无按键交互时自动消失；失焦立即消失。气泡出现不会关闭输入框，消失不丢失已输入内容。"
      >
        <GroupRow
          label="闲置超时（秒）"
          hint={`无按键交互超过此时长自动关闭。默认 ${CHAT_INPUT_DEFAULTS.idleMs / 1000} s。`}
          status={`${Math.round((s?.chatInputIdleMs ?? CHAT_INPUT_DEFAULTS.idleMs) / 1000)} s`}
          statusTone="tech"
        >
          <TextInput
            id="cfg-chatInputIdle"
            type="number"
            min={1}
            defaultValue={String(Math.round((s?.chatInputIdleMs ?? CHAT_INPUT_DEFAULTS.idleMs) / 1000))}
            onBlur={(e) => {
              const sec = Math.max(1, Math.floor(Number(e.currentTarget.value) || CHAT_INPUT_DEFAULTS.idleMs / 1000))
              patch('chatInputIdleMs', sec * 1000)
            }}
          />
        </GroupRow>
      </GroupCard>

      <GroupCard
        icon="voice-on"
        title="语音输入"
        hint="聚焦宠物窗口时按热键说话，离线 Whisper 多语种模型转写文本填入输入框；首次使用自动下载小模型（仅需一次），此后完全离线。"
      >
        <GroupRow label="启用语音输入" hint="关闭后热键不再触发。">
          <Toggle checked={vi.enabled} onChange={(v) => { patchVoice({ enabled: v }) }} label="启用语音输入" />
        </GroupRow>
        <GroupRow
          label="识别后自动发送"
          hint="开启则说话结束立即发送；关闭则转写文本留在输入框，可编辑后按 Enter 手动发送。"
        >
          <Toggle checked={vi.autoSend} onChange={(v) => { patchVoice({ autoSend: v }) }} label="识别后自动发送" />
        </GroupRow>
        <GroupRow
          label="热键"
          hint="聚焦宠物窗口且未在输入框时按下此键开始 / 停止聆听。点击右侧按钮后按任意键设置，支持组合键（Ctrl / Shift / Alt / Cmd），按 Esc 取消。"
        >
          <button
            type="button"
            id="cfg-voiceHotkey"
            className={m(`hotkey-capture ui-input${hotkeyListening ? ' is-listening' : ''}`)}
            tabIndex={0}
            onFocus={() => {
              setHotkeyListening(true)
              setHotkeyPreview('')
            }}
            onBlur={() => {
              setHotkeyListening(false)
              setHotkeyPreview('')
            }}
            onKeyDown={(e) => {
              e.preventDefault()
              if (e.key === 'Escape') {
                e.currentTarget.blur()
                return
              }
              // Tab is allowed to fall through so the user can leave
              // the field without committing anything.
              if (e.key === 'Tab') return
              const stored = serializeFromEvent(e)
              if (stored === null) {
                // Pure modifier / rejected key — surface the held
                // prefix as a live preview.
                setHotkeyPreview(previewFromEvent(e))
                return
              }
              patchVoice({ hotkey: stored })
              e.currentTarget.blur()
            }}
          >
            {hotkeyListening ? hotkeyPreview || '按任意键…' : formatHotkey(vi.hotkey)}
          </button>
        </GroupRow>
        {/* Offline model — pre-fetch so the first hotkey press doesn't wait
                on the download. One multilingual Whisper model covers every
                language, so there's no per-language picker. The models are the
                shell's own (`shell.voice.models`), so a browser has none to
                offer and gets no list. */}
        {shell === null ? null : (
          <VoiceModelList activeId={vi.modelId} onActivate={handleVoiceActivate} onToast={handleVoiceToast} />
        )}
      </GroupCard>
    </div>
  )
}

/** The two blocks the plugin appends to the persona card unconditionally —
 *  expression names and emotion-vector labels — so the model always knows what
 *  this model can do (click reactions stay out: the renderer fires those). */
const RUNTIME_BLOCKS = ['表达式清单', '情绪标签']

// The system prompt is one entry row that opens a markdown modal (CodeEditor's
// markdown face + FormModal's save phases) — no inline textarea on the page.
// It edits the connected agent's user-global instructions document through
// the engine's instructions seam; loading, budget and injection belong to the
// agent integration, so lucky contributes only this editing surface.
function SystemPromptCard({
  persisted,
  onSaved,
}: {
  /** Current file content from the backend ('' until loaded). */
  persisted: string
  /** The saved value — the entry row's summary follows it. */
  onSaved: (value: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(persisted)
  const { phase, error, submit, reset } = useSaveAction({
    action: async () => setLive2dPrompt(draft),
    onSuccess: (saved) => { onSaved(saved) },
    onComplete: () => { setOpen(false) },
  })

  function openEditor(): void {
    setDraft(persisted)
    reset(true)
    setOpen(true)
  }

  return (
    <>
      <GroupCard
        icon="sparkles"
        title="系统提示词"
        hint="当前 agent 的用户级指令文件：每次会话都会持久注入。留空则不注入。"
      >
        <button type="button" className={m('prompt-open')} onClick={openEditor}>
          <span className={m('prompt-open-text')}>
            {persisted.trim() ? persisted : '未设置 — 点击编写'}
          </span>
          <span className={m('prompt-open-action')}>
            <Icon name="sparkles" size={13} />
            <span>编辑</span>
          </span>
        </button>
        <div className={m('prompt-runtime')}>
          <span className={m('prompt-runtime-label')}>
            <Icon name="sparkles" size={11} />
            <span>人物卡自动追加</span>
          </span>
          <div className={m('prompt-runtime-tags')}>
            {RUNTIME_BLOCKS.map(v => (
              <code key={v} className={m('cfg-template-tag')}>{v}</code>
            ))}
          </div>
        </div>
      </GroupCard>
      <FormModal
        open={open}
        size="lg"
        onClose={() => { setOpen(false) }}
        phase={phase}
        error={error}
        submit={() => void submit()}
        hint="保存"
        title="系统提示词"
        noEnterSubmit
      >
        <CodeEditor
          id="cfg-systemPrompt"
          language="markdown"
          height="380px"
          value={draft}
          onChange={setDraft}
          placeholder={'写给所有会话的指令（原样注入，不做变量插值）。人物卡由插件单独渲染，表情与情绪标签始终跟在卡后。'}
        />
      </FormModal>
    </>
  )
}
