// 6px circle whose color/animation is driven by the health store.
// `data-health` exposes the live state to CSS rules; `aria-label`
// describes it for screen readers and (when showTitle) the native
// tooltip. The dot owns its visuals — callers just give it a mount.

import { useHealth } from '@lucky/client-runtime/stores/index.js'
import type { HealthState } from '@lucky/client-runtime/stores/health-store.js'

const STATE_LABEL: Record<HealthState, string> = {
  probing: '正在检测后端…',
  live: '后端在线',
  degraded: '后端已起但未就绪',
  offline: '后端离线',
}

interface Props {
  /** Extra class on the dot span (e.g. to inherit the parent dot's
   *  layout/size rules). */
  className?: string
  /** Show the human label as a native tooltip. Defaults to true. */
  showTitle?: boolean
}

export function HeartbeatDot({ className, showTitle = true }: Props): React.JSX.Element {
  const [health] = useHealth()
  const state = health.state
  const label = STATE_LABEL[state]
  const cls = ['heartbeat-dot', className].filter(Boolean).join(' ')
  return (
    <span className={cls} data-health={state} role="status" aria-label={label} title={showTitle ? label : undefined} />
  )
}
