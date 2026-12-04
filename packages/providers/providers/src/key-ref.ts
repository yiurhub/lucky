/** The conventional credential reference a provider row resolves its key
 *  through (ui-settings-models `deriveKeyRef`, verbatim). The engine adapter
 *  writes the key under this name; the store resolves a sidecar-only row's key
 *  by the same rule. */
export function deriveKeyRef(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}
