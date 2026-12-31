/** dsh's plugin artwork glyphs for lucky's skill / MCP / tool list rows and
 *  preview headers — the same 36px artwork vocabulary the dsh plugin manager
 *  paints on its cards, reused directly instead of local initial tiles. */
import {
  PluginArtworkDefault,
  PluginArtworkLoop,
  PluginArtworkSearch,
  PluginArtworkSubagent,
  PluginArtworkTerminal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

export type ListArtworkKind = 'skill' | 'mcp' | 'tool' | 'search' | 'server'

export function ListArtwork({ kind, size = 36 }: { kind: ListArtworkKind; size?: number }): React.JSX.Element {
  switch (kind) {
    case 'skill':
      return <PluginArtworkLoop size={size} />
    case 'mcp':
      return <PluginArtworkTerminal size={size} />
    case 'search':
      return <PluginArtworkSearch size={size} />
    case 'server':
      return <PluginArtworkSubagent size={size} />
    default:
      return <PluginArtworkDefault size={size} />
  }
}
