/** The lucky launcher's non-serve command head. The configured agent adapter
 *  owns its own CLI grammar (dsh's `profile` / `plugin` / `--patch` family);
 *  lucky only resolves the adapter and hands it the arguments. */

import { runAgentCliHead } from '@lucky/agent-runtime'

export async function runHead(argv: readonly string[]): Promise<void> {
  await runAgentCliHead(argv)
}
