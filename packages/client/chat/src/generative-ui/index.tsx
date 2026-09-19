// Generative-UI card router. Single entry point: feed it a `GuPart` from
// the message part stream and it picks the registered component or falls
// through to <UnknownCard>. No dangerouslySetInnerHTML, no eval, no fetched
// code — props are JSON.parse'd once at the parent and passed straight into
// the registered typed component. Per-card component + label + props
// validator live together in one registry entry (./registry); this file only
// looks the name up and renders the result.

import { registry, UnknownCard } from './registry'
import type { GuPart } from './types'

export { mergeGuParts, removeGuParts } from './merge'
export { InfoCard, ActionCard, KvCard, UnknownCard } from './registry'
export type { GuName, GuInfoProps, GuActionProps, GuKvProps, TextPart, GuPart, MessagePart } from './types'

interface Props {
  part: GuPart
}

export function GuCard({ part }: Props): React.JSX.Element {
  const entry = registry[part.name]
  if (!Object.hasOwn(registry, part.name)) return <UnknownCard name={part.name} props={part.props} id={part.id} />
  const props = entry.narrow(part.props)
  if (props === null) return <UnknownCard name={part.name} props={part.props} id={part.id} />
  const C = entry.Component
  return <C props={props} />
}
