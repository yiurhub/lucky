// Gateway log viewer — the plugin's in-memory ring (last 200) rendered
// newest-first. Level-tinted glyph, mono text; ring resets on backend
// restart, so the empty state says exactly that.
import { useMemo } from 'react';
import type { GatewayLogEntry } from '@renderer/apis/gateway';
import css from '../gateway-panel.module.css';
import { makeScoped } from '../scoped';

const m = makeScoped(css);

const timeOf = (ts: number): string => {
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

export function GatewayLogs({ logs }: { logs: GatewayLogEntry[] }): React.JSX.Element {
  // Reversal memoized on the ring identity — not per render.
  const rows = useMemo(() => [...logs].reverse(), [logs]);
  if (logs.length === 0) {
    return <p className={m('gw-logs-empty')}>暂无日志 — 网关活动（连接、收发消息）会写进这里，重启后端后清零。</p>;
  }
  return (
    <div className={m('gw-logs')} role="log" aria-label="网关日志">
      {rows.map((l, i) => (
        <div key={`${l.ts}-${i}`} className={m('gw-log-row')}>
          <i className={m(`gw-log-level is-${l.level}`)} aria-hidden />
          <span className={m('gw-log-time')}>{timeOf(l.ts)}</span>
          <span className={m('gw-log-scope')}>{l.scope}</span>
          <span className={m('gw-log-text')}>{l.text}</span>
        </div>
      ))}
    </div>
  );
}
