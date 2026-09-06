// Generative UI wire types. The backend emits chunks of shape
// { type:'gu', name, props } over the existing SSE pipeline (any
// non-string chunk JSON-stringifies through chat.ts:79). The renderer
// receives them via onControl in streamChat and routes them to this
// registry by `name`. Unknown names fall through to the placeholder
// card so a payload can never silently render.

/** Closed union — every registered component has its own literal here.
 *  Adding a new card: extend this union, register the component in
 *  registry.tsx, and TS will surface the new name everywhere. */
export type GuName = 'info' | 'action' | 'kv';

export interface GuInfoProps {
  title?: string;
  body?: string;
}

export interface GuActionProps {
  title?: string;
  body?: string;
  /** Each button emits a `gu:action` bus event with its id + label. */
  actions: Array<{ id: string; label: string }>;
}

export interface GuKvProps {
  title?: string;
  /** Ordered so the server picks the row order. */
  rows: Array<{ key: string; value: string }>;
}

/** Discriminated part union used by the message renderer. Text parts
 *  pass through the existing markdown pipeline; gu parts pick a
 *  component by name. */
export type TextPart = { kind: 'text'; value: string };
export interface GuPart {
  kind: 'gu';
  name: GuName;
  props: Record<string, unknown>;
  id?: string;
}
export type MessagePart = TextPart | GuPart;
