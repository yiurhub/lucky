// 通用设置 — 会话路由、后端连接、系统提示词。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePersonas, useUI } from '@renderer/core/stores';
import {
  invalidateSettingsCache,
  getSessionStats,
  setSessionEffort,
  type SessionStats,
} from '@renderer/core/api-client';
import { TextInput, TextArea, Dropdown, Toggle } from '@renderer/ui/primitives';
import { Icon } from '@renderer/ui/components/icon';
import { CHAT_INPUT_DEFAULTS, VOICE_INPUT_DEFAULTS } from '@shared/app-config';
import type { Settings as SettingsT } from '@shared/types';
import { formatHotkey, previewFromEvent, serializeFromEvent } from '@renderer/core/hotkey';
import { usePolling } from '@renderer/core/use-polling';
import { GroupCard, GroupRow } from './general/layout';
import { OverviewHero } from './general/overview';
import { VoiceModelList } from './general/voice-model-row';
import { EffortUltracode, type EffortStop } from './general/effort-ultracode';
import { useAppearance, type NavMode } from './appearance';
import type { Page } from './panels';
import css from './general-panel.module.css';
import { makeScoped } from './scoped';

const m = makeScoped(css);
/** Home-panel session poll — the backend fires no event on session creation. */
const SESSIONS_POLL_MS = 5000;
/** WS bridge reconnect delay (backend down / restarted). */
const WS_RETRY_MS = 5000;

export function GeneralPanel({ navigate: _navigate }: { navigate?: (page: Page) => void }): React.JSX.Element {
  const [uiState, dispatchUI] = useUI();
  const [personasState] = usePersonas();
  const { navMode, setNavMode, collapsed, setCollapsed } = useAppearance();
  const s = uiState.settings;

  const [defaultPrompt, setDefaultPrompt] = useState<string>(() => s?.systemPrompt ?? '');
  useEffect(() => {
    let cancelled = false;
    void window.lucky.settings.defaults().then((d) => {
      if (!cancelled) setDefaultPrompt(d.systemPrompt);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Session list — the home panel stays mounted for the whole console
  // lifetime (keep-alive tabs + hideOnClose window), so a mount-time fetch
  // alone goes stale as the backend registers sessions out-of-band (no bus
  // event fires on creation). Poll while visible; usePolling pauses hidden
  // and does one catch-up tick when the window re-shows.
  const [sessionIds, setSessionIds] = useState<string[]>([]);
  const refreshSessions = useCallback(() => {
    let cancelled = false;
    void window.lucky.sessions.list().then((list) => {
      if (cancelled || !Array.isArray(list)) return;
      setSessionIds(list.map((x) => x?.id).filter((id): id is string => typeof id === 'string'));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => refreshSessions(), [refreshSessions]);
  usePolling(refreshSessions, SESSIONS_POLL_MS);

  // Reasoning effort for the active session (per-session, like model).
  // Fetched from session stats and re-fetched on session change; the TUI's
  // /effort command writes the same field, so a refetch after a switch resyncs.
  const [effort, setEffortState] = useState<string>('');
  // dsh per-model reasoning metadata (efforts + defaultEffort) from the
  // stats endpoint — the effort slider's stop list.
  const [reasoning, setReasoning] = useState<SessionStats['reasoning']>(null);
  const activeSid = s?.sessionId;
  const refreshStats = useCallback(() => {
    if (!activeSid) return;
    let cancelled = false;
    void getSessionStats(activeSid)
      .then((stats) => {
        if (cancelled) return;
        setEffortState(stats.effort || '');
        setReasoning(stats.reasoning ?? null);
      })
      .catch(() => {
        /* session cold / unreachable - keep the default */
      });
    return () => {
      cancelled = true;
    };
  }, [activeSid]);
  useEffect(() => refreshStats(), [refreshStats]);
  // Model switches (providers page / session binding) re-resolve the effort
  // slider's stop list — dsh renders the control iff the model reports efforts.
  // Sources: desktop settings writes (IPC), the backend bus via the WS bridge
  // (config default change, session binding change). The WS branch silently
  // degrades — the refetch is cheap and cached backend-side.
  useEffect(
    () => window.lucky.events.on('settings:updated', () => refreshStats()),
    [refreshStats]
  );
  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = (): void => {
      try {
        ws = new WebSocket('ws://127.0.0.1:14521/api/v1/chat/events');
      } catch {
        return;
      }
      // Resync once on (re)connect — effort may have moved elsewhere while
      // the socket was down (backend restart, TUI /effort).
      ws.onopen = () => refreshStats();
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data as string) as { payload?: { type?: string } };
          const type = msg?.payload?.type;
          if (type === 'session.meta-changed' || type === 'config.changed') refreshStats();
        } catch {
          /* malformed frame — ignore */
        }
      };
      ws.onclose = () => {
        if (disposed) return;
        retry = setTimeout(connect, WS_RETRY_MS);
      };
    };
    connect();
    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  }, [refreshStats]);
  // Slider stops come from dsh's per-model reasoning metadata. No metadata
  // (host down / model without adapter efforts) -> no slider at all — dsh
  // renders no effort control either. The synthetic "Provider default" node
  // appears only when dsh reports no defaultEffort.
  const effortStops = useMemo<EffortStop[] | undefined>(() => {
    if (!reasoning?.efforts?.length) return undefined;
    return [
      ...(reasoning.defaultEffort
        ? []
        : [{ value: 'auto', label: 'Provider default', description: '跟随模型提供方自身的默认档位' }]),
      ...reasoning.efforts.map((e) => ({ value: e.id, label: e.name, description: e.description ?? '' })),
    ];
  }, [reasoning]);
  const onEffortChange = useCallback(
    (v: string): void => {
      setEffortState(v);
      if (activeSid) void setSessionEffort(activeSid, v);
    },
    [activeSid]
  );

  // Voice-model list + download state live in VoiceModelList (its own file)
  // so progress ticks re-render only that subtree, not the whole panel.

  // Hotkey-capture state — live between focus and blur. The preview
  // state shows the held-modifier prefix before the user picks the
  // real key.
  const [hotkeyListening, setHotkeyListening] = useState(false);
  const [hotkeyPreview, setHotkeyPreview] = useState('');

  function patch<K extends keyof NonNullable<SettingsT>>(field: K, value: NonNullable<SettingsT>[K]): void {
    void window.lucky.settings.update({ [field]: value } as Partial<NonNullable<SettingsT>>);
  }
  // Voice input is a nested object; partial updates merge over the
  // current value (falling back to defaults when nothing's stored yet)
  // and write the full object — the patch schema expects the complete shape.
  const vi = useMemo(() => ({ ...VOICE_INPUT_DEFAULTS, ...(s?.voiceInput ?? {}) }), [s?.voiceInput]);
  const patchVoice = useCallback(
    (partial: Partial<NonNullable<NonNullable<SettingsT>['voiceInput']>>): void => {
      void window.lucky.settings.update({ voiceInput: { ...vi, ...partial } });
    },
    [vi]
  );
  function onSessionChange(id: string): void {
    patch('sessionId', id);
    invalidateSettingsCache();
  }
  // Stable handlers for the memoized VoiceModelList.
  const handleVoiceActivate = useCallback((id: string) => patchVoice({ modelId: id }), [patchVoice]);
  const handleVoiceToast = useCallback(
    (msg: string) => {
      dispatchUI({ type: 'toast', text: msg, durationMs: 8_000 });
    },
    [dispatchUI]
  );

  const currentPersonaName = personasState.current?.name ?? '—';
  const currentSessionId = s?.sessionId ?? '—';
  const sessionCount = sessionIds.length;
  const personaCount = personasState.list.length;
  const apiBase = s?.apiBaseUrl ?? '';
  // True once `apiBase` is set — feeds the hero backend tone and
  // the GroupRow pill so configured backends read as "live" rather
  // than the neutral tech stub.
  const apiLive = apiBase.trim().length > 0;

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
          status={sessionIds.length > 0 ? `${sessionIds.length} 个可用` : '暂无'}
          statusTone={sessionIds.length > 0 ? 'live' : 'muted'}
        >
          <Dropdown
            block
            value={s?.sessionId ?? ''}
            onChange={onSessionChange}
            placeholder="(后端暂无 session)"
            disabled={sessionIds.length === 0}
            items={sessionIds.map((id) => ({ value: id, label: id }))}
          />
        </GroupRow>
        {effortStops ? (
          <EffortUltracode
            value={effort}
            onChange={onEffortChange}
            levels={effortStops}
            defaultId={reasoning?.defaultEffort}
          />
        ) : null}
      </GroupCard>

      {/* Nav layout — kept from the retired appearance page (user directive):
          the switcher lives on the home page now. */}
      <GroupCard icon="nav-general" title="导航" hint="设置窗口的导航栏布局。">
        <GroupRow
          label="导航布局"
          hint="顶部胶囊或侧边栏，即时生效。"
          status={navMode === 'side' ? '侧边栏' : '顶部胶囊'}
          statusTone="tech"
        >
          <Dropdown
            block
            value={navMode}
            onChange={(v) => setNavMode(v as NavMode)}
            items={[
              { value: 'top', label: '顶部胶囊' },
              { value: 'side', label: '侧边栏' },
            ]}
          />
        </GroupRow>
        {navMode === 'side' ? (
          <GroupRow label="收起侧边栏" hint="折叠为图标条，右键头像展开。">
            <Toggle checked={collapsed} onChange={setCollapsed} label="收起侧边栏" />
          </GroupRow>
        ) : null}
      </GroupCard>

      <GroupCard icon="nav-backend" title="后端连接" hint="lucky backend 的 HTTP 根。">
        <GroupRow
          label="后端地址"
          hint="lucky backend 的 HTTP 根。"
          status="HTTP"
          statusTone={apiLive ? 'live' : 'tech'}
        >
          <TextInput
            id="cfg-apiBase"
            defaultValue={s?.apiBaseUrl ?? ''}
            onBlur={(e) => {
              patch('apiBaseUrl', e.currentTarget.value);
              invalidateSettingsCache();
            }}
          />
        </GroupRow>
      </GroupCard>

      {/* Own component so keystrokes re-render only this card — the draft
          state and the debounced IPC write live there, not in the panel. */}
      <SystemPromptCard persisted={s?.systemPrompt ?? ''} defaultPrompt={defaultPrompt} />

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
              const sec = Math.max(1, Math.floor(Number(e.currentTarget.value) || CHAT_INPUT_DEFAULTS.idleMs / 1000));
              patch('chatInputIdleMs', sec * 1000);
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
          <Toggle checked={vi.enabled} onChange={(v) => patchVoice({ enabled: v })} label="启用语音输入" />
        </GroupRow>
        <GroupRow
          label="识别后自动发送"
          hint="开启则说话结束立即发送；关闭则转写文本留在输入框，可编辑后按 Enter 手动发送。"
        >
          <Toggle checked={vi.autoSend} onChange={(v) => patchVoice({ autoSend: v })} label="识别后自动发送" />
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
              setHotkeyListening(true);
              setHotkeyPreview('');
            }}
            onBlur={() => {
              setHotkeyListening(false);
              setHotkeyPreview('');
            }}
            onKeyDown={(e) => {
              e.preventDefault();
              if (e.key === 'Escape') {
                e.currentTarget.blur();
                return;
              }
              // Tab is allowed to fall through so the user can leave
              // the field without committing anything.
              if (e.key === 'Tab') return;
              const stored = serializeFromEvent(e);
              if (stored === null) {
                // Pure modifier / rejected key — surface the held
                // prefix as a live preview.
                setHotkeyPreview(previewFromEvent(e));
                return;
              }
              patchVoice({ hotkey: stored });
              e.currentTarget.blur();
            }}
          >
            {hotkeyListening ? hotkeyPreview || '按任意键…' : formatHotkey(vi.hotkey)}
          </button>
        </GroupRow>
        {/* Offline model — pre-fetch so the first hotkey press doesn't wait
                on the download. One multilingual Whisper model covers every
                language, so there's no per-language picker. */}
        <VoiceModelList activeId={vi.modelId} onActivate={handleVoiceActivate} onToast={handleVoiceToast} />
      </GroupCard>
    </div>
  );
}

// 系统提示词编辑卡 — 自持 draft 状态 + 尾随防抖的 IPC 写入。原实现在
// GeneralPanel 内，每按键都触发 IPC 往返 + 整面板重渲染；独立后输入只
// 重渲染本卡片，写入等停顿后再落盘（settings 广播回来自动忽略）。
function SystemPromptCard({
  persisted,
  defaultPrompt,
}: {
  /** 持久化值（settings store；未加载完前为 ''）。 */
  persisted: string;
  /** 内置默认值 — 空内容时作为回退。 */
  defaultPrompt: string;
}): React.JSX.Element {
  const [draft, setDraft] = useState(() => persisted || defaultPrompt);
  // 最近一次实际发出的写入值 — 自己的广播回显（persisted 等于它）不视为
  // 外部改动。只在 timer 真正触发时更新，防抖期间多次按键不会误标。
  const writtenRef = useRef<string | null>(null);

  // 尾随防抖写入 — 按键即时更新本地状态，停顿 400ms 后才发 IPC。
  useEffect(() => {
    const next = draft.trim() ? draft : defaultPrompt;
    if (next === persisted) return;
    const t = setTimeout(() => {
      writtenRef.current = next;
      void window.lucky.settings.update({ systemPrompt: next });
    }, 400);
    return () => clearTimeout(t);
  }, [draft, persisted, defaultPrompt]);

  // 采用外部改动（其它窗口 / 设置文件）— 忽略自己的回显。draft 故意不进
  // 依赖：输入期间不重跑，避免用旧持久化值覆盖仍在输入的按键。
  useEffect(() => {
    const p = persisted || defaultPrompt;
    if (p === draft || p === writtenRef.current) return;
    setDraft(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persisted, defaultPrompt]);

  const promptBytes = useMemo(() => new TextEncoder().encode(draft).length, [draft]);

  function reset(): void {
    // 恢复默认 — 写盘交给防抖 effect（next 会落到 defaultPrompt）。
    setDraft(defaultPrompt);
  }

  return (
    <GroupCard
      icon="sparkles"
      title="系统提示词"
      hint="每轮对话前自动拼接在 persona 提示词前面。空内容回退到内置默认值。"
      trailing={
        <button type="button" className={m('command-action')} onClick={reset} title="恢复为内置默认">
          <Icon name="sparkles" size={14} />
          <span>恢复默认</span>
        </button>
      }
    >
      <TextArea
        id="cfg-systemPrompt"
        rows={9}
        value={draft}
        placeholder="可用占位符：{name} {character} {traits} {voice} {expressions} {emotionVector} {clickActions}。未引用的自动追加在末尾。"
        onChange={setDraft}
      />
      <div className={m('prompt-runtime')}>
        <span className={m('prompt-runtime-label')}>
          <Icon name="sparkles" size={11} />
          <span>运行时自动追加</span>
        </span>
        <div className={m('prompt-runtime-tags')}>
          <code className={m('cfg-template-tag')}>{'{expressions}'}</code>
          <code className={m('cfg-template-tag')}>{'{emotionVector}'}</code>
        </div>
      </div>
      <div className={m('prompt-meta')}>
        <span>{promptBytes} B</span>
        <span className={m('prompt-meta-sep')} aria-hidden />
        <span className={m('prompt-meta-saved')}>实时保存</span>
      </div>
    </GroupCard>
  );
}
