// ActionCard — title + body + button row. Each button emits
// `gu:action` with its id so the parent (message/host) can dispatch
// it to the right sink (agent forward, clipboard copy, etc.). Empty
// `actions` array renders as just the body — avoids a stray empty row.

import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from '@lucky/chat/locales.js'
import type { GuActionProps } from '@lucky/chat/generative-ui/types.js'

export function ActionCard({ props }: { props: GuActionProps }): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className="gu-action-card" role="group" aria-label={props.title ?? t('gu.actionCardAria')}>
      {props.title ? <div className="gu-action-title">{props.title}</div> : null}
      {props.body ? <div className="gu-action-body">{props.body}</div> : null}
      {props.actions.length > 0 ? (
        <div className="gu-action-buttons">
          {props.actions.map(a => (
            <button
              key={a.id}
              type="button"
              className="gu-action-button"
              onClick={() => { bus.emit('gu:action', { id: a.id, label: a.label, payload: props }) }}
              aria-label={a.label}
            >
              {a.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
