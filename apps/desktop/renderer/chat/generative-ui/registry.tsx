// Typed registry: each card is one entry carrying its component, label, and
// props validator — the single registration point. The router looks up by
// `name`; a missing entry or a failed validator renders <UnknownCard>, so a
// payload the client hasn't shipped yet (or a malformed one) shows up
// visibly degraded instead of silently disappearing. Typed as
// `Record<GuName, …>` so TypeScript forces an entry for every union member.

import { InfoCard } from './components/info-card';
import { ActionCard } from './components/action-card';
import { KvCard } from './components/kv-card';
import { UnknownCard } from './components/unknown-card';
import type { GuActionProps, GuInfoProps, GuKvProps, GuName } from './types';

// `props: any` is fine — each entry's `narrow` is the asserted point that
// coerces/validates the raw JSON into the component's typed props (or
// returns null to fall through to <UnknownCard>).
type CardComponent = React.ComponentType<{ props: any }>;

export interface RegisteredComponent {
  Component: CardComponent;
  label: string;
  /** Coerce the raw JSON props into the typed shape the component expects,
   *  or return null to render <UnknownCard> instead. */
  narrow: (raw: Record<string, unknown>) => unknown;
}

export const registry: Record<GuName, RegisteredComponent> = {
  info: { Component: InfoCard as CardComponent, label: 'Info', narrow: (r) => r as unknown as GuInfoProps },
  action: {
    Component: ActionCard as CardComponent,
    label: 'Action',
    narrow: (r) => (Array.isArray((r as unknown as GuActionProps).actions) ? (r as unknown as GuActionProps) : null),
  },
  kv: {
    Component: KvCard as CardComponent,
    label: 'Key/Value',
    narrow: (r) => (Array.isArray((r as unknown as GuKvProps).rows) ? (r as unknown as GuKvProps) : null),
  },
};

export { InfoCard, ActionCard, KvCard, UnknownCard };
