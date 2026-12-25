// InfoCard — title + body prose. Reads as a quote box inside the
// chat thread; same `rounded-3xl` chrome as the user message bubble
// so it sits visually inside the conversation stream.

import { bus } from '@lucky/client-runtime/events/event-bus.js'
import type { GuInfoProps } from '@lucky/chat/generative-ui/types.js'

export function InfoCard({ props }: { props: GuInfoProps }): React.JSX.Element {
  return (
    <div className="gu-info-card" role="figure" aria-label={props.title ?? 'Info card'}>
      {props.title ? <div className="gu-info-title">{props.title}</div> : null}
      {props.body ? <div className="gu-info-body">{props.body}</div> : null}
      <button
        type="button"
        className="gu-info-ack"
        onClick={() => { bus.emit('gu:action', { id: 'info.ack', label: 'OK', payload: props }) }}
      >
        OK
      </button>
    </div>
  )
}
