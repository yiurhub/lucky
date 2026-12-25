// KvCard — title + ordered key/value rows. Reads like a summary
// table without taking on a real <table> layout. Each row keys
// before the colon (mono), value in regular weight.

import type { GuKvProps } from '@lucky/chat/generative-ui/types.js'

export function KvCard({ props }: { props: GuKvProps }): React.JSX.Element {
  return (
    <div className="gu-kv-card" role="figure" aria-label={props.title ?? 'Key/value card'}>
      {props.title ? <div className="gu-kv-title">{props.title}</div> : null}
      <dl className="gu-kv-list">
        {props.rows.map((row, i) => (
          <div key={i} className="gu-kv-row">
            <dt className="gu-kv-key">{row.key}</dt>
            <dd className="gu-kv-value">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
