// Single session card — the row in the Sessions list. Frosted-glass
// surface, 3-column grid: id+persona+model header / role mini bars /
// usage ring + actions. Actions (切换 + 删除) live in the trailing
// column so the eye finds them at the right edge; nested buttons are
// avoided by making the whole card a `role="button"` div and stopping
// click propagation on the inner action group.

import type { KeyboardEvent } from 'react';
import type { SessionStats } from '@shared/types';
import { Badge, Button } from '@renderer/ui/primitives';
import { Icon } from '@renderer/ui/components/icon';
import css from '../sessions-panel.module.css';
import { makeScoped } from '../scoped';
import type { Session } from './shared';
import { fmtTimeShort, totalMessages } from './shared';
import { RoleBars, UsageRing } from './charts';

const sc = makeScoped(css);

interface Props {
  session: Session;
  stats: SessionStats | null;
  onOpen: () => void;
  onBind: () => void;
  onRemove: () => void;
}

export function SessionCard({ session: s, stats, onOpen, onBind, onRemove }: Props): React.JSX.Element {
  const total = totalMessages(stats);
  // Ring fill = post-compaction real context fill. `currentTokens` is
  // the backend's Σ m.tokenCount over the LATEST checkpoint only —
  // what the next call would actually feed the model. The lifetime
  // cumulative lives in the detail aside / usage tab.
  const usage = stats && stats.contextWindow > 0 ? Math.min((stats.currentTokens / stats.contextWindow) * 100, 100) : 0;
  function handleKey(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen();
    }
  }
  return (
    <div
      role="button"
      tabIndex={0}
      className={sc(`session-card${s.active ? ' is-active' : ''}`)}
      onClick={onOpen}
      onKeyDown={handleKey}
      aria-label={`打开 session ${s.id}`}
    >
      {s.active ? (
        <div className={sc('session-card-ribbon')} aria-label="当前活跃会话">
          IN USE
        </div>
      ) : null}
      <div className={sc('session-card-id')}>
        <span className={sc('session-card-dot')} aria-hidden />
        <div className={sc('session-card-id-block')}>
          <div className={sc('session-card-id-row')}>
            <strong>{s.id}</strong>
            {!s.active ? <Badge variant="neutral">idle</Badge> : null}
          </div>
          <div className={sc('session-card-sub')}>
            <span>{s.boundPersona ?? s.persona}</span>
            <span className={sc('session-card-sub-sep')}>·</span>
            <span>{s.model || '默认'}</span>
          </div>
        </div>
      </div>

      <RoleBars stats={stats} total={total} />

      <div className={sc('session-card-foot')}>
        <UsageRing pct={usage} stats={stats} />
        <span className={sc('session-card-time')}>{fmtTimeShort(s.updatedAt)}</span>
      </div>

      {/* Trailing action column — buttons live at the very right edge so
          切换 (primary) and 删除 (ghost) sit together, visually anchored.
          Click events are stopped so a button click doesn't also fire
          the card's open-detail behaviour. */}
      <div className={sc('session-card-actions')} onClick={(e) => e.stopPropagation()}>
        {!s.active && (
          <Button
            variant="primary"
            iconOnly
            aria-label="切换"
            title="切换"
            className={sc('session-card-switch')}
            onClick={onBind}
          >
            <Icon name="arrow-up-right" size={14} />
          </Button>
        )}
        <Button
          variant="ghost"
          iconOnly
          aria-label="删除"
          title="删除"
          className={sc('session-card-delete')}
          onClick={onRemove}
        >
          <Icon name="trash" size={14} />
        </Button>
      </div>
    </div>
  );
}
