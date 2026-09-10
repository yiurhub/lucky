// Gateway panel — visualization + management for the @lucky/dsh-gateway
// plugin (multi-platform messaging gateway), served by /api/v1/gateway/*.
// Overview: service state hero, per-platform connection list, traffic
// chart. Tabs: 平台配置 (config draft editor, one PUT) and 运行日志.
// The plugin's status/logs are boot-scoped memory — 503 while the dsh host
// boots renders the offline state, never an error page.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconRefreshOutline16, IconCheckOutline16 } from '@deepseek-ai/dsh-client-ui-primitives';
import { Button, EmptyState } from '@renderer/ui/primitives';
import {
  gatewayConfig,
  gatewayLogs,
  gatewayStatus,
  reconnectPlatform,
  saveGatewayConfig,
  type GatewayConfig,
  type GatewayPlatformStatus,
} from '@renderer/apis/gateway';
import { platformMeta } from './gateway/platform';
import { PlatformMark } from './gateway/platform-mark';
import { GatewayMetricsChart } from './gateway/metrics-chart';
import { PlatformForm } from './gateway/platform-form';
import { GatewayLogs } from './gateway/logs';
import css from './gateway-panel.module.css';
import { makeScoped } from './scoped';

const m = makeScoped(css);

const TAB_ITEMS = [
  { value: 'config', label: '平台配置' },
  { value: 'logs', label: '运行日志' },
];

const sumMetrics = (status: {
  metrics: Record<string, { inbound: number; outbound: number; failed: number }>;
}): {
  inbound: number;
  outbound: number;
  failed: number;
} => {
  let inbound = 0;
  let outbound = 0;
  let failed = 0;
  for (const v of Object.values(status.metrics)) {
    inbound += v?.inbound ?? 0;
    outbound += v?.outbound ?? 0;
    failed += v?.failed ?? 0;
  }
  return { inbound, outbound, failed };
};

export function GatewayPanel(): React.JSX.Element {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState('config');
  const [draft, setDraft] = useState<GatewayConfig | null>(null);
  const [reconnecting, setReconnecting] = useState<string | null>(null);

  // Boot-scoped plugin memory — a short poll keeps connections/metrics/logs
  // honest without a push bridge (no gateway events on the WS bus).
  const { data: status } = useQuery({
    queryKey: ['gateway', 'status'],
    queryFn: gatewayStatus,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });
  const { data: logs } = useQuery({
    queryKey: ['gateway', 'logs'],
    queryFn: gatewayLogs,
    // /status (always polling) carries the same ring's tail — only hit
    // /logs while the log tab is actually open.
    enabled: tab === 'logs',
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });
  const { data: config, error: configError } = useQuery({
    queryKey: ['gateway', 'config'],
    queryFn: gatewayConfig,
    staleTime: 60_000,
  });

  // Draft follows the server copy until the user edits; a save clears dirty
  // so the next fetch re-syncs (external changes reach the form again).
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (config && !dirty) setDraft(config);
  }, [config, dirty]);
  const configLoadError = configError instanceof Error ? configError.message : configError ? String(configError) : null;

  const save = useMutation({
    mutationFn: (cfg: GatewayConfig) => saveGatewayConfig(cfg),
    onSuccess: (result) => {
      setDirty(false);
      if (result?.status) queryClient.setQueryData(['gateway', 'status'], result.status);
      void queryClient.invalidateQueries({ queryKey: ['gateway'] });
    },
  });

  const reconnect = useMutation({
    mutationFn: (platform: string) => reconnectPlatform(platform),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['gateway'] });
    },
    onSettled: () => setReconnecting(null),
  });

  const statusByPlatform = useMemo(() => {
    const map = new Map<string, GatewayPlatformStatus>();
    for (const p of status?.platforms ?? []) map.set(p.platform, p);
    return map;
  }, [status]);

  const available = status?.available ?? false;
  const totals = status ? sumMetrics(status) : { inbound: 0, outbound: 0, failed: 0 };
  const hasTraffic = totals.inbound + totals.outbound + totals.failed > 0;

  return (
    <section className={m('gw-panel')}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>网关</h3>
          <span className="panel-page-sub">多平台消息网关 · 连接 · 统计 · 配置 · 日志（数据来自 gateway 插件）</span>
        </div>
        <div className="panel-page-actions">
          <Button
            variant="secondary"
            onClick={() => {
              void queryClient.invalidateQueries({ queryKey: ['gateway'] });
            }}
          >
            <IconRefreshOutline16 size={14} /> 刷新
          </Button>
        </div>
      </header>

      {/* Service hero — plugin availability + boot-scoped counters. */}
      <div className={m('gw-hero')}>
        <div className={m('gw-hero-state')}>
          <i className={m(`gw-state-dot is-${available ? 'connected' : 'off'}`)} aria-hidden />
          <div>
            <span className={m('gw-hero-title')}>{available ? '网关服务运行中' : '网关服务未就绪'}</span>
            <span className={m('gw-hero-sub')}>
              {available
                ? `${status?.connected.length ?? 0} 个平台已连接 · 统计自本次启动累计`
                : 'dsh 引擎启动后自动恢复（日志与统计为内存态，重启清零）'}
            </span>
          </div>
        </div>
        <div className={m('gw-hero-stats')}>
          <div className={m('gw-stat')}>
            <span className={m('gw-stat-label')}>入站</span>
            <span className={m('gw-stat-value')}>{totals.inbound}</span>
          </div>
          <div className={m('gw-stat')}>
            <span className={m('gw-stat-label')}>出站</span>
            <span className={m('gw-stat-value')}>{totals.outbound}</span>
          </div>
          <div className={m('gw-stat')}>
            <span className={m('gw-stat-label')}>失败</span>
            <span className={m('gw-stat-value is-bad')}>{totals.failed}</span>
          </div>
          <div className={m('gw-stat')}>
            <span className={m('gw-stat-label')}>已连接</span>
            <span className={m('gw-stat-value')}>{status?.connected.length ?? 0}</span>
          </div>
        </div>
      </div>

      <div className={m('gw-charts-row')}>
        <div className={m('gw-card')}>
          <span className={m('gw-card-title')}>平台消息量</span>
          {hasTraffic ? (
            <div className={m('gw-chart-plot')}>
              <GatewayMetricsChart metrics={status?.metrics ?? {}} />
            </div>
          ) : (
            <div className={m('gw-card-empty')}>暂无消息流量 — 平台收发消息后出现统计。</div>
          )}
        </div>
        <div className={m('gw-card')}>
          <span className={m('gw-card-title')}>
            平台连接
            <span className={m('gw-card-count')}>{status?.platforms.length ?? 0}</span>
          </span>
          {(status?.platforms.length ?? 0) > 0 ? (
            <ul className={m('gw-conn-list')}>
              {(status?.platforms ?? []).map((p) => (
                <li key={p.platform} className={m('gw-conn-row')}>
                  <span className={m(`gw-conn-ico is-${p.state}`)} aria-hidden>
                    <PlatformMark platform={p.platform} size={15} />
                  </span>
                  <span className={m('gw-conn-name')}>{platformMeta(p.platform).label}</span>
                  <span className={m('gw-conn-key')}>{p.platform}</span>
                  {p.error && <span className={m('gw-conn-error')}>{p.error}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <div className={m('gw-card-empty')}>
              尚未配置平台 — 在下方「平台配置」里添加 Telegram / Discord / 飞书 等并启用。
            </div>
          )}
        </div>
      </div>

      <div className={m('gw-tabs-block')}>
        <div className={m('gw-tabs')}>
          <div className={m('gw-tabs-capsule')} role="tablist" aria-label="网关明细">
            {TAB_ITEMS.map((t) => (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={tab === t.value}
                className={m(`gw-tabs-trigger${tab === t.value ? ' is-active' : ''}`)}
                onClick={() => setTab(t.value)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'config' && dirty && (
            <Button
              variant="primary"
              disabled={save.isPending || !draft}
              onClick={() => {
                if (draft) save.mutate(draft);
              }}
            >
              <IconCheckOutline16 size={14} /> {save.isPending ? '保存中…' : '保存并重连'}
            </Button>
          )}
        </div>

        {tab === 'config' &&
          (configLoadError ? (
            <EmptyState variant="error" title="配置加载失败" hint={configLoadError} />
          ) : draft ? (
            <>
              {save.isError && (
                <p className={m('gw-editor-error')}>
                  保存失败：{save.error instanceof Error ? save.error.message : String(save.error)}
                </p>
              )}
              {save.isSuccess && save.data?.ok && <p className={m('gw-saved-hint')}>已保存并按新配置重连全部平台。</p>}
              <PlatformForm
                draft={draft}
                onChange={(next) => {
                  setDraft(next);
                  setDirty(true);
                }}
                statusByPlatform={statusByPlatform}
                onReconnect={(platform) => {
                  setReconnecting(platform);
                  reconnect.mutate(platform);
                }}
                reconnecting={reconnecting}
              />
            </>
          ) : (
            <div className={m('gw-card-empty')}>配置加载中…</div>
          ))}
        {tab === 'logs' && <GatewayLogs logs={logs ?? []} />}
      </div>

      {/* Plugin extension point — platforms beyond the built-in 8 register via
          the gateway plugin's adapter registry at runtime. */}
      <p className={m('gw-ext-hint')}>
        扩展点：新平台由 gateway 插件的适配器注册表在运行时接入，配置键与内置平台一致。
      </p>
    </section>
  );
}
