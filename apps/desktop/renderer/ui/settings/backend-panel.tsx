// Config (配置) panel — read-only viewer for BOTH:
//   - the frontend `~/.lucky/live2d-config.json` (the renderer's own
//     settings, exposed via `window.lucky.settings.get`), and
//   - the backend `~/.lucky/config.json` (the agent's live config, via
//     `window.lucky.config.export`).
//
// Both are read-only here; editing happens by hand-editing the files
// (the mtime watcher reloads the frontend; the backend reloads on save).
// A segmented switch at the top flips between the two sources so both
// live in one panel without doubling the chrome.

import { useEffect, useState } from 'react';
import { Button, EmptyState } from '@renderer/ui/primitives';
import { ConfigViewer } from '@renderer/components/primitives/config-viewer';
import css from './backend-panel.module.css';
import { makeScoped } from './scoped';

const m = makeScoped(css);

type Source = 'frontend' | 'backend';

const FILES: Record<Source, { path: string; title: string; hint: string }> = {
  frontend: {
    path: '~/.lucky/live2d-config.json',
    title: '前端 Live2D 配置',
    hint: '桌面客户端自身设置 · 改动 mtime 自动重载',
  },
  backend: {
    path: '~/.lucky/config.json',
    title: '后端 Config',
    hint: '只读视图 · 编辑请直接修改 config.json（mtime 自动重载）',
  },
};

export function BackendPanel(): React.JSX.Element {
  const [source, setSource] = useState<Source>('frontend');
  const [frontend, setFrontend] = useState<unknown | null>(null);
  const [backend, setBackend] = useState<unknown | null>(null);

  // Frontend config — the renderer's own Settings (live2d-config.json).
  useEffect(() => {
    let cancelled = false;
    void window.lucky.settings.get().then((c) => {
      if (!cancelled) setFrontend(c ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Backend config — the agent's config.json (read-only export).
  useEffect(() => {
    let cancelled = false;
    void window.lucky.config.export().then((c) => {
      if (!cancelled) setBackend(c ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const config = source === 'frontend' ? frontend : backend;
  const meta = FILES[source];
  const fileForDownload = `lucky-${source === 'frontend' ? 'live2d' : 'backend'}-config.json`;

  function downloadJson(): void {
    if (!config) return;
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileForDownload;
    a.click();
    URL.revokeObjectURL(url);
  }

  const hasBackendSummary = source === 'backend' && backend != null;

  return (
    // No wrapping Card — flat page: header row + viewer on canvas.
    <section className="panel-page">
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>配置</h3>
          <span className={m('panel-page-sub config-switch')} role="tablist" aria-label="配置来源">
            <span
              role="tab"
              tabIndex={0}
              aria-selected={source === 'frontend'}
              className={m(`config-switch-item${source === 'frontend' ? ' is-on' : ''}`)}
              onClick={() => setSource('frontend')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSource('frontend');
                }
              }}
            >
              前端 Live2D
            </span>
            <span
              role="tab"
              tabIndex={0}
              aria-selected={source === 'backend'}
              className={m(`config-switch-item${source === 'backend' ? ' is-on' : ''}`)}
              onClick={() => setSource('backend')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSource('backend');
                }
              }}
            >
              后端 Config
            </span>
          </span>
        </div>
        <div className="panel-page-actions">
          <Button variant="ghost" onClick={downloadJson} disabled={!config}>
            ↗ 导出 JSON
          </Button>
        </div>
      </header>
      <div className={m(`backend-config is-${source}`)}>
        <div className={m('backend-file-path')}>
          <span className={m('backend-file-path-icon')} aria-hidden />
          <span className={m('backend-file-path-text')}>{meta.path}</span>
          <span className={m('backend-file-path-tag')}>live</span>
        </div>
        {config === null ? (
          <EmptyState variant="loading" title="加载中…" />
        ) : hasBackendSummary ? (
          <SummaryCard config={backend as BackendConfig} />
        ) : null}
        <div className={m('backend-source-head')}>
          <span className={m('backend-source-eyebrow')}>{meta.title}</span>
          <span className={m('backend-source-hint')}>{meta.hint}</span>
        </div>
        <div className={m('backend-source-body')}>
          <ConfigViewer value={config} collapsed={1} />
        </div>
      </div>
    </section>
  );
}

interface BackendConfig {
  models?: { providers?: Record<string, unknown> };
  defaults?: { model?: { primary?: string }; tts?: { primary?: string } };
  api?: { port?: number };
  mcpServers?: Record<string, unknown>;
  personas?: Array<{ sessionId: string; name: string }>;
}

function SummaryCard({ config }: { config: BackendConfig }): React.JSX.Element {
  const providers = Object.keys(config.models?.providers ?? {});
  const mcpIds = Object.keys(config.mcpServers ?? {});
  const personaRows = config.personas ?? [];

  return (
    <div className={m('config-summary')}>
      <div className={m('config-summary-rail')} aria-hidden />
      <div className={m('config-summary-grid')}>
        <SummaryRow label="Primary Model" value={config.defaults?.model?.primary ?? '—'} mono />
        <SummaryRow label="TTS Engine" value={config.defaults?.tts?.primary ?? '—'} mono />
        <SummaryRow label="API Port" value={String(config.api?.port ?? '—')} mono />
        <SummaryRow
          label="Providers"
          value={
            providers.length === 0 ? (
              '—'
            ) : (
              <span className={m('summary-pills')}>
                {providers.map((p) => (
                  <span key={p} className={m('summary-pill')}>
                    {p}
                  </span>
                ))}
              </span>
            )
          }
        />
        <SummaryRow label="MCP Servers" value={mcpIds.length === 0 ? '—' : String(mcpIds.length)} mono />
        <SummaryRow
          label="Persona Bindings"
          value={
            personaRows.length === 0 ? (
              '—'
            ) : (
              <span className={m('summary-pills')}>
                {personaRows.map((p) => (
                  <span key={p.sessionId} className={m('summary-pill')}>
                    <span className={m('summary-pill-key')}>{p.sessionId}</span>
                    <span className={m('summary-pill-arrow')} aria-hidden>
                      →
                    </span>
                    <span className={m('summary-pill-name')}>{p.name}</span>
                  </span>
                ))}
              </span>
            )
          }
        />
      </div>
    </div>
  );
}

function SummaryRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}): React.JSX.Element {
  return (
    <div className={m('config-summary-row')}>
      <div className={m('config-summary-label')}>{label}</div>
      <div className={m(`config-summary-val${mono ? ' is-mono' : ''}`)}>{value}</div>
    </div>
  );
}
