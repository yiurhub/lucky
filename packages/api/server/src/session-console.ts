/** The session-console seam the connected agent publishes on its tree. dsh is
 *  the default implementation (`@lucky/dsh-sessions`); another agent adapter
 *  publishes the same contract, and the console routes never touch engine
 *  internals directly. */

import type { AgentSessionConsoleService } from '@lucky/agent-contract'
import { getAgentContext } from '@lucky/agent-runtime'

export async function sessionConsole(): Promise<AgentSessionConsoleService> {
  const ctx = await getAgentContext()
  return ctx.sessionConsole
}
