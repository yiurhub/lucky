// 6px circle whose color/animation is driven by the health store.
// `data-health` exposes the live state to CSS rules; `aria-label`
// describes it for screen readers and (when showTitle) the native
// tooltip. The dot owns its visuals — callers just give it a mount.

import { useHealth } from '@lucky/client-runtime/stores/index.js'
import type { HealthState } from '@lucky/client-runtime/stores/health-store.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const STATE_LABEL: Record<HealthState, 'heartbeat.probing' | 'heartbeat.live' | 'heartbeat.degraded' | 'heartbeat.offline'> = {
  probing: 'heartbeat.probing',
  live: 'heartbeat.live',
  degraded: 'heartbeat.degraded',
  offline: 'heartbeat.offline',
}

interface Props {
  /** Extra class on the dot span (e.g. to inherit the parent dot's
   *  layout/size rules). */
  className?: string
  /** Show the human label as a native tooltip. Defaults to true. */
  showTitle?: boolean
}

export function HeartbeatDot({ className, showTitle = true }: Props): React.JSX.Element {
  const t = useT(NS)
  const [health] = useHealth()
  // Before the first probe resolves an offline state is not a real verdict;
  // show the neutral probing dot so startup never flashes an error color.
  const state = health.lastCheckedAt === null && health.state === 'offline' ? 'probing' : health.state
  const label = t(STATE_LABEL[state])
  const cls = ['heartbeat-dot', className].filter(Boolean).join(' ')
  return (
    <span className={cls} data-health={state} role="status" aria-label={label} title={showTitle ? label : undefined} />
  )
}
