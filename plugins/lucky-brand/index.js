/** Node-side entry for @lucky/dsh-client-brand.
 *  All actual logic lives in the browser bundle (client.js); the node half
 *  is a no-op cordis plugin so the loader registers the entry and the
 *  client-modules scanner can pick up the `dsh.client` declaration. */
export const name = "lucky-brand";

export function apply(_ctx) {
  // No-op: the brand override runs entirely in the browser.
}
