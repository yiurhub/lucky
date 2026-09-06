import { useEffect, useState } from 'react';
import { EmptyState, Button, AdaptiveGridSkeleton } from '@renderer/ui/primitives';
import { Icon } from '@renderer/ui/components/icon';
import { McpAddModal, type McpAddPayload } from './mcp-add';
import { HubSearch } from './hub-search';
import { CARD_ROW_PX, tileInitial } from './shared';
import css from '../tools-panel.module.css';
import { makeScoped } from '../scoped';

const m = makeScoped(css);

// `source` discriminates IPC-managed entries (added/edited via this tab,
// toggleable, removable) from config-sourced seeds (the agent's runtime
// defaults from `config.json`'s `mcpServers`). Config-sourced seeds are
// read-only in the UI: their toggle / test / remove affordances are
// hidden so the user doesn't think a flip in the panel will persist
// (the backend's POST /:id/toggle and DELETE refuse them with 403).
interface McpServer {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  url?: string;
  type?: 'http' | 'sse';
  status: string;
  toolCount: number;
  lastError?: string;
  enabled: boolean;
  source?: 'ipc' | 'config';
}
interface McpTestFlash {
  ok: boolean;
  at: number;
}
// Single discriminated union covers all three modal states — closed / add /
// amend / inspect. Replaces three nullable useState slots + the OR-chain in
// `open={…}` and the triple-clear in `onClose`.
type McpModalState =
  | { kind: 'closed' }
  | { kind: 'add' }
  | { kind: 'amend'; payload: McpAddPayload }
  | { kind: 'inspect'; payload: McpAddPayload };

export function McpTab(): React.JSX.Element {
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<McpModalState>({ kind: 'closed' });
  const [refreshing, setRefreshing] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [flash, setFlash] = useState<Record<string, McpTestFlash>>({});
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  // True while HubSearch is showing registry hit rows — the SERVERS list
  // below steps aside so the results replace it, and returns once the
  // query is cleared.
  const [searchActive, setSearchActive] = useState(false);
  const firstLoad = servers === null;

  const fetchFast = async (): Promise<McpServer[]> => {
    try {
      const list = await window.lucky.mcp.list();
      const mapped = Array.isArray(list) ? list.map((s: any) => ({ ...s, enabled: s.enabled !== false })) : [];
      setServers(mapped);
      setLoadError(null);
      return mapped;
    } catch (e) {
      if (servers === null) setLoadError(e instanceof Error ? e.message : String(e));
      return [];
    }
  };
  // Poll the server list until the just-installed entry appears. mcp.add
  // connects before returning, but the list refetch can still race the
  // backend's async write - backoff retries close the "list didn't refresh"
  // gap. `key` is the installed server's name.
  async function reloadUntilFound(key?: string): Promise<void> {
    const want = key?.trim().toLowerCase();
    const found = (list: McpServer[]): boolean => !want || list.some((s) => s.name.toLowerCase() === want);
    if (found(await fetchFast())) return;
    for (const d of [400, 900, 1500, 2200]) {
      await new Promise((resolve) => window.setTimeout(resolve, d));
      if (found(await fetchFast())) return;
    }
  }
  const fetchFresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      const list = await window.lucky.mcp.refresh();
      setServers(Array.isArray(list) ? list.map((s: any) => ({ ...s, enabled: s.enabled !== false })) : []);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
    }
  };
  useEffect(() => {
    void fetchFast();
    void fetchFresh();
  }, []);
  // Remote toggle (another window) → refetch so the status pill + the
  // Tools tab reconcile.
  useEffect(() => {
    const off = window.lucky.events.on('mcp:enabled-changed', () => {
      void fetchFast();
    });
    return () => {
      off();
    };
  }, []);
  async function toggle(id: string, enabled: boolean): Promise<void> {
    if (toggling.has(id)) return;
    setToggling((prev) => new Set(prev).add(id));
    try {
      // Re-enable: probe first via the test endpoint. If the probe fails
      // (UNREACHABLE) or throws, abort the re-enable — the optimistic
      // enabled flip hasn't happened yet, so no revert is needed. The
      // probe result lands in the shared `flash` state so the user sees
      // the same REACHABLE / UNREACHABLE overlay they'd see from the test
      // button.
      if (enabled) {
        let probeOk = false;
        try {
          const r = await window.lucky.mcp.test(id);
          probeOk = !!(r && 'ok' in r && r.ok);
          setFlash((prev) => ({ ...prev, [id]: { ok: probeOk, at: Date.now() } }));
        } catch {
          setFlash((prev) => ({ ...prev, [id]: { ok: false, at: Date.now() } }));
        }
        window.setTimeout(() => {
          setFlash((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            if (Date.now() - cur.at >= 1500) {
              const next = { ...prev };
              delete next[id];
              return next;
            }
            return prev;
          });
        }, 1600);
        if (!probeOk) return;
      }
      // Optimistic flip + toggle, then re-read the list so the new live
      // status (connected / error) lands. Without this fetchFast the
      // optimistic enabled flip reads as IDLE-status-while-ON (cached
      // status only refreshes on the next refetch).
      setServers((prev) => (prev ?? []).map((s) => (s.id === id ? { ...s, enabled } : s)));
      const r = await window.lucky.mcp.toggle({ id, enabled });
      if (!r) throw new Error('后端不可达');
      void fetchFast();
    } catch (e) {
      // Toggle threw after the optimistic flip — revert.
      setServers((prev) => (prev ?? []).map((s) => (s.id === id ? { ...s, enabled: !enabled } : s)));
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      window.setTimeout(() => {
        setToggling((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }, 220);
    }
  }
  async function add(payload: McpAddPayload): Promise<{ ok: boolean; error?: string }> {
    // The backend connects before returning. A connect failure isn't
    // thrown — the server is saved with status='error', surfaced as
    // an inline error in the modal. A null return means the IPC layer
    // rejected the request (network down, 409 duplicate, etc.).
    const r = await window.lucky.mcp.add({
      name: payload.name,
      command: payload.command,
      args: payload.args,
      env: payload.env,
    });
    void fetchFast();
    if (!r) return { ok: false, error: '后端不可达 — 检查 lucky 是否在运行' };
    if (r.status === 'error') return { ok: false, error: r.error ?? 'manifest 已保存，但连接到 server 失败' };
    return { ok: true };
  }
  async function amend(id: string, payload: McpAddPayload): Promise<{ ok: boolean; error?: string }> {
    // Same outcome contract as `add`. The backend tears down the old
    // connection under the OLD id and wires the new spec — if the new
    // spec can't spawn, status='error' returns ok:true from the IPC
    // and we forward that to the modal so the user can edit again.
    const r = await window.lucky.mcp.update(id, {
      name: payload.name,
      command: payload.command,
      args: payload.args,
      env: payload.env,
    });
    void fetchFast();
    if (!r) return { ok: false, error: '后端不可达 — 检查 lucky 是否在运行' };
    if (r.status === 'error') return { ok: false, error: r.error ?? 'manifest 已更新，但重新连接失败' };
    return { ok: true };
  }
  function remove(id: string): void {
    if (removing.has(id)) return;
    setRemoving((prev) => new Set(prev).add(id));
    window.setTimeout(async () => {
      try {
        await window.lucky.mcp.remove(id);
        await fetchFresh();
      } finally {
        setRemoving((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }, 280);
  }
  async function test(id: string): Promise<void> {
    if (testingId) return;
    setTestingId(id);
    try {
      const r = await window.lucky.mcp.test(id);
      const ok = !!(r && 'ok' in r && r.ok);
      setFlash((prev) => ({ ...prev, [id]: { ok, at: Date.now() } }));
      window.setTimeout(() => {
        setFlash((prev) => {
          const cur = prev[id];
          if (!cur) return prev;
          if (Date.now() - cur.at >= 1500) {
            const next = { ...prev };
            delete next[id];
            return next;
          }
          return prev;
        });
      }, 1600);
      await fetchFast();
    } catch {
      setFlash((prev) => ({ ...prev, [id]: { ok: false, at: Date.now() } }));
    } finally {
      setTestingId(null);
    }
  }

  // Registry hits install as servers named after the hit, so the
  // installed server's name is the key HubSearch badges as INSTALLED.
  // Lowercased: the match in HubSearch is case-insensitive.
  const installedKeys = new Set((servers ?? []).map((s) => s.name.toLowerCase()));

  return (
    // No wrapping Card — flat page: header row + search + list on canvas.
    <section className="panel-page">
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>MCP Servers</h3>
          <span className="panel-page-sub">
            {refreshing ? '正在重新探测每个 server…' : '搜索官方 MCP Registry · 一键安装 · 或手动添加'}
          </span>
        </div>
        <div className="panel-page-actions">
          <Button variant="ghost" onClick={() => void fetchFresh()} disabled={refreshing}>
            <Icon name="reset" size={12} /> 刷新
          </Button>
          <Button variant="primary" onClick={() => setMode({ kind: 'add' })}>
            <Icon name="plus" size={12} /> 手动添加
          </Button>
        </div>
      </header>

      <HubSearch
        kind="mcp"
        installedKeys={installedKeys}
        onInstalled={(key) => {
          void reloadUntilFound(key);
        }}
        onActiveChange={setSearchActive}
        placeholder="搜索 MCP Registry — github, filesystem, slack, sqlite…"
      />

      <div className="skills-installed" hidden={searchActive}>
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">SERVERS</span>
          <span className="skills-zone-meta">{servers === null ? '加载中…' : `${(servers ?? []).length} 个`}</span>
        </div>

        {loadError ? (
          <EmptyState
            variant="error"
            title="加载失败"
            hint={loadError}
            action={{ label: '重试', onClick: () => void fetchFresh() }}
          />
        ) : firstLoad ? (
          <AdaptiveGridSkeleton
            variant="row"
            rowHeight={CARD_ROW_PX}
            min={2}
            onSkip={() => setServers([])}
            skipHint="点击跳过加载"
          />
        ) : servers.length === 0 ? (
          <EmptyState
            variant="empty"
            title="还没有 MCP server"
            hint="在上方搜索官方 Registry 一键安装，或点「手动添加」填 manifest"
          />
        ) : (
          <div className="hit-list">
            {servers.map((s, i) => (
              <McpCard
                key={s.id}
                server={s}
                delay={i}
                testing={testingId === s.id}
                flash={flash[s.id] ?? null}
                removing={removing.has(s.id)}
                toggling={toggling.has(s.id)}
                onRemove={() => remove(s.id)}
                onTest={() => void test(s.id)}
                onEdit={() =>
                  setMode({
                    kind: 'amend',
                    payload: {
                      name: s.name,
                      command: s.command,
                      args: s.args,
                      env: s.env,
                    },
                  })
                }
                onView={() =>
                  setMode({
                    kind: 'inspect',
                    payload: {
                      name: s.name,
                      command: s.command,
                      args: s.args,
                      env: s.env,
                    },
                  })
                }
                onToggle={() => void toggle(s.id, !s.enabled)}
              />
            ))}
          </div>
        )}
      </div>

      <McpAddModal
        open={mode.kind !== 'closed'}
        editing={mode.kind === 'amend' || mode.kind === 'inspect' ? mode.payload : null}
        readOnly={mode.kind === 'inspect'}
        existingNames={servers?.map((s) => s.id) ?? []}
        onClose={() => setMode({ kind: 'closed' })}
        onSubmit={mode.kind === 'amend' ? (p) => amend(mode.payload.name, p) : add}
      />
    </section>
  );
}

interface McpCardProps {
  server: McpServer;
  delay: number;
  testing: boolean;
  flash: McpTestFlash | null;
  removing: boolean;
  toggling: boolean;
  onRemove: () => void;
  onTest: () => void;
  onEdit: () => void;
  /** Opens the inspect modal — only fires for read-only (config-sourced)
   *  cards; writable cards route right-click to onEdit instead. */
  onView: () => void;
  onToggle: () => void;
}

function McpCard({
  server,
  delay,
  testing,
  flash,
  removing,
  toggling,
  onRemove,
  onTest,
  onEdit,
  onView,
  onToggle,
}: McpCardProps): React.JSX.Element {
  // Status pill tint: green when connected, red on error, neutral
  // otherwise. Disabled wins over the live status — a freshly-disabled
  // server reads OFF (muted card) even if the cached status is still
  // CONNECTED.
  const enabledAndOk = server.enabled && server.status === 'connected';
  const enabledAndErr = server.enabled && server.status === 'error';
  const stateLabel = !server.enabled
    ? 'OFF'
    : server.status === 'connected'
      ? 'CONNECTED'
      : server.status === 'error'
        ? 'ERROR'
        : server.status === 'pending'
          ? 'PENDING'
          : server.status.toUpperCase();
  const cardClass = [
    'hit-card',
    server.source === 'config' ? '' : 'is-clickable',
    !server.enabled ? 'is-off' : enabledAndErr ? 'is-error' : '',
    testing ? 'is-testing' : '',
    toggling ? 'is-toggling' : '',
    flash ? (flash.ok ? 'is-flash-ok' : 'is-flash-err') : '',
    removing ? 'is-removing' : '',
  ]
    .filter(Boolean)
    .join(' ');
  // Config-sourced seeds are read-only — the card body must not
  // toggle (POST /:id/toggle refuses with 403), but the right-click
  // affordance stays: it opens the inspect modal so the user can
  // still see the manifest. Click + keyboard remain inert.
  const readOnly = server.source === 'config';
  const statusTagClass = enabledAndOk ? ' hit-tag--ok' : enabledAndErr ? ' hit-tag--danger' : '';
  return (
    <div
      role={readOnly ? undefined : 'button'}
      tabIndex={readOnly ? undefined : 0}
      className={cardClass}
      style={{ '--row-delay': `${Math.min(delay, 8) * 50}ms` } as React.CSSProperties}
      onClick={readOnly ? undefined : onToggle}
      onContextMenu={
        readOnly
          ? (e) => {
              e.preventDefault();
              onView();
            }
          : (e) => {
              e.preventDefault();
              onEdit();
            }
      }
      onKeyDown={
        readOnly
          ? undefined
          : (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onToggle();
              }
            }
      }
      aria-label={
        readOnly
          ? `${server.name}（来源 config.json，只读 · 右键查看）`
          : `${server.enabled ? '关闭' : '开启'} ${server.name}（右键编辑 manifest）`
      }
    >
      <span className="hit-card-icon" aria-hidden>
        {tileInitial(server.name)}
      </span>
      <div className="hit-card-info">
        <div className="hit-card-name-line">
          <span className="hit-card-name">{server.name}</span>
          <span className="reg-card-right-hint" aria-hidden>
            <Icon name="mouse-right" />
          </span>
          <span className="hit-card-byline">{server.toolCount} tools</span>
        </div>
        {/* Transport-aware: stdio shows a shell `$ command args` line; http/sse
            carries a `url` with no command, so render the remote endpoint with
            an outbound glyph instead of an empty shell prompt. */}
        <div className="hit-card-desc hit-card-desc--id">
          {server.url ? (
            <>↗ {server.url}</>
          ) : (
            <>
              $ {server.command} {server.args.join(' ')}
            </>
          )}
        </div>
        <div className="hit-card-tags">
          <span className={`hit-tag${statusTagClass}`}>{stateLabel}</span>
          {readOnly ? (
            <span className="hit-tag" title="来源：config.json（只读）">
              config.json
            </span>
          ) : null}
          {server.lastError ? (
            <span className={m('hit-tag hit-tag--danger')} title={server.lastError}>
              !
            </span>
          ) : null}
        </div>
      </div>
      <div className="hit-card-actions">
        <span className="hit-card-source">{server.url ? (server.type ?? 'remote') : 'stdio'}</span>
        {/* Test button — backend /test accepts BOTH sources, so
            read-only cards keep the affordance. Remove + toggle stay
            locked to IPC-managed entries. Hidden when there's no stdio
            command (http/sse transport isn't supported by /test). */}
        {server.command || !readOnly ? (
          <span className="hit-card-mini-actions">
            {server.command ? (
              <button
                type="button"
                className={`reg-card-mini-btn${testing ? ' is-testing' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onTest();
                }}
                disabled={testing}
                title="测试连通性"
                aria-label={`测试 ${server.name} 连通性`}
              >
                <span className={testing ? m('reg-card-spinner') : ''} aria-hidden>
                  {testing ? null : <Icon name="send" size={11} />}
                </span>
              </button>
            ) : null}
            {server.source !== 'config' ? (
              <button
                type="button"
                className="reg-card-mini-btn is-danger"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove();
                }}
                title="删除"
              >
                <Icon name="trash" size={11} />
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      {flash ? (
        <div className={m('reg-card-flash')} aria-live="polite">
          <span className={m('reg-card-flash-pill')}>
            <Icon name={flash.ok ? 'check' : 'alert-triangle'} size={16} />
            <span>{flash.ok ? 'REACHABLE' : 'UNREACHABLE'}</span>
          </span>
        </div>
      ) : null}
    </div>
  );
}
