// 通用设置 — 会话路由、后端连接。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePersonas, useUI } from '@renderer/core/stores';
import {
  invalidateSettingsCache,
  getSessionStats,
  setSessionEffort,
  getDefaultCwd,
  setDefaultCwd,
  type SessionStats,
} from '@renderer/core/api-client';
import { TextInput, Dropdown, Toggle, Skeleton, Button, DataRow } from '@renderer/ui/primitives';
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

  // Session list — the home panel stays mounted for the whole console
  // lifetime (keep-alive tabs + hideOnClose window), so a mount-time fetch
  // alone goes stale as the backend registers sessions out-of-band (no bus
  // event fires on creation). Poll while visible; usePolling pauses hidden
  // and does one catch-up tick when the window re-shows.
  const [sessionIds, setSessionIds] = useState<string[]>([]);
  // Distinct from `sessionIds.length === 0`, which is also the state of a
  // backend that genuinely has no session — the status must not read 暂无
  // while the list is still being read.
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const refreshSessions = useCallback(() => {
    let cancelled = false;
    void window.lucky.sessions
      .list()
      .then((list) => {
        if (cancelled) return;
        setSessionIds(
          Array.isArray(list) ? list.map((x) => x?.id).filter((id): id is string => typeof id === 'string') : []
        );
      })
      .catch(() => {
        /* unreachable backend — the empty list is the truthful state */
      })
      .finally(() => {
        if (!cancelled) setSessionsLoaded(true);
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
  // No active session means "nothing to read", not "still reading" — the
  // effort placeholder below keys off this rather than off `reasoning`.
  const [statsLoaded, setStatsLoaded] = useState(false);
  const activeSid = s?.sessionId;
  const refreshStats = useCallback(() => {
    if (!activeSid) {
      setStatsLoaded(true);
      return;
    }
    setStatsLoaded(false);
    let cancelled = false;
    void getSessionStats(activeSid)
      .then((stats) => {
        if (cancelled) return;
        setEffortState(stats.effort || '');
        setReasoning(stats.reasoning ?? null);
      })
      .catch(() => {
        /* session cold / unreachable - keep the default */
      })
      .finally(() => {
        if (!cancelled) setStatsLoaded(true);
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
  useEffect(() => window.lucky.events.on('settings:updated', () => refreshStats()), [refreshStats]);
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

  // Default working directory — a BACKEND setting (config.json `defaults.cwd`),
  // not a desktop one: the backend reads it when it creates a session, so the
  // field is stored and read through the config API rather than the settings
  // patch above. Loaded once on mount; a session's cwd is fixed at creation,
  // so only conversations started later mount here.
  const [defaultCwd, setDefaultCwdValue] = useState('');
  const [cwdLoaded, setCwdLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void getDefaultCwd()
      .then((v) => {
        if (!cancelled) setDefaultCwdValue(v);
      })
      .catch(() => {
        /* backend unreachable — the field reads as unset */
      })
      .finally(() => {
        if (!cancelled) setCwdLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const saveDefaultCwd = useCallback(
    (value: string): void => {
      void setDefaultCwd(value)
        .then((saved) => {
          setDefaultCwdValue(saved);
          dispatchUI({
            type: 'toast',
            text: saved ? `默认工作目录已设为 ${saved}` : '默认工作目录已清空',
            durationMs: 8_000,
          });
        })
        .catch((e: Error) => {
          // The backend refuses a path that is not an existing directory and
          // says which one — surface that verbatim instead of a generic failure.
          dispatchUI({ type: 'toast', text: `保存失败：${e.message}`, durationMs: 8_000 });
        });
    },
    [dispatchUI]
  );
  // The value is a directory on this machine, so it is picked, never typed.
  // A cancelled dialog resolves null — nothing to change, nothing to report.
  const pickDefaultCwd = useCallback((): void => {
    void window.lucky.dialog
      .pickFolder()
      .then((picked) => {
        if (picked) saveDefaultCwd(picked);
      })
      .catch((e: Error) => {
        dispatchUI({ type: 'toast', text: `打开目录选择器失败：${e.message}`, durationMs: 8_000 });
      });
  }, [saveDefaultCwd, dispatchUI]);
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
          status={sessionsLoaded ? (sessionIds.length > 0 ? `${sessionIds.length} 个可用` : '暂无') : '加载中…'}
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
        <DataRow
          label="默认工作目录"
          value={
            // Full path on hover — the row value ellipsises a long one.
            <span title={defaultCwd || undefined}>{cwdLoaded ? defaultCwd || '未设置' : '读取中…'}</span>
          }
          hint="留空则使用后端进程所在目录；由系统对话框选择，后端只接受已存在的目录。"
          trailing={
            <>
              <Button variant="secondary" onClick={pickDefaultCwd}>
                <Icon name="folder" size={14} /> 选择目录…
              </Button>
              {defaultCwd ? (
                <Button
                  variant="ghost"
                  iconOnly
                  aria-label="清除默认工作目录"
                  title="清除默认工作目录"
                  onClick={() => saveDefaultCwd('')}
                >
                  <Icon name="trash" size={14} />
                </Button>
              ) : null}
            </>
          }
        />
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
