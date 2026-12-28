/** Circular wax-stamp UI element with arc text + center label.
 *  Class-driven states (set via `.inspector-seal.is-{state}`) re-fire
 *  the stamp-in animation; consumers supply their own arc/stamp copy. */

import { useId } from 'react'
import type { InspectorSealState } from '@lucky/client-runtime/core/inspector-seal.js'

export type { InspectorSealState }

export interface InspectorSealProps {
  state: InspectorSealState
  /** Top arc text, e.g. '★ PORT AUTHORITY · LUCKY ★'. */
  topArc: string
  /** Bottom arc text, e.g. '★ INSPECTOR · {DATE} ★'. */
  bottomArc: string
  /** Center stamp label, e.g. 'READY', 'SCHEDULED ✓'. */
  centerStamp: string
  /** Sub-note below center stamp, e.g. 'cleared for dispatch'. */
  subNote: string
}

export function InspectorSeal({
  state,
  topArc,
  bottomArc,
  centerStamp,
  subNote,
}: InspectorSealProps): React.JSX.Element {
  // DISPATCHED reuses the READY wax, DECLINED reuses the INVALID wax —
  // a failed save must never read as success at a glance. Re-keying
  // the SVG replays the stamp-in animation.
  const dispatched = state === 'dispatched'
  const declined = state === 'declined'
  const sealClass = declined ? 'invalid' : dispatched ? 'ready' : state
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const topArcId = `seal-top-arc-${uid}`
  const botArcId = `seal-bot-arc-${uid}`
  return (
    <div className={`inspector-seal is-${sealClass}`} aria-live="polite">
      <svg
        key={`${dispatched ? 'd' : declined ? 'x' : 's'}-${state}`}
        viewBox="0 0 140 140"
        className="inspector-seal-svg"
        aria-hidden
      >
        <defs>
          <path id={topArcId} d="M 70,70 m -54,0 a 54,54 0 1,1 108,0" fill="none" />
          <path id={botArcId} d="M 70,70 m -54,0 a 54,54 0 1,0 108,0" fill="none" />
        </defs>
        <circle cx="70" cy="70" r="64" className="seal-outer" />
        <circle cx="70" cy="70" r="58" className="seal-mid" />
        <circle cx="70" cy="70" r="46" className="seal-inner" />
        <text className="seal-arc">
          <textPath href={`#${topArcId}`} startOffset="50%" textAnchor="middle">
            {topArc}
          </textPath>
        </text>
        <text className="seal-arc">
          <textPath href={`#${botArcId}`} startOffset="50%" textAnchor="middle">
            {bottomArc}
          </textPath>
        </text>
        <text x="70" y="68" textAnchor="middle" className="seal-stamp">
          {centerStamp}
        </text>
        <text x="70" y="84" textAnchor="middle" className="seal-note">
          {subNote.toUpperCase()}
        </text>
      </svg>
      <div className="inspector-seal-note">{subNote}</div>
    </div>
  )
}
