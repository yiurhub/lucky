/** `<team>` roster builder — single source for the "what peers can I dispatch
 *  to?" block in the system prompt. Combines the in-memory agent registry
 *  with plugin-contributed agent templates so the leader always sees the
 *  full set of dispatchable peers. Empty when there's only this agent. */
import type { AgentRecord } from "../../core/registry.js";

export interface RosterEntry {
  name: string;
  description?: string;
  source: "registry" | "plugin";
}

let pluginAgents: Array<{ name: string; description: string; model?: string; systemPrompt: string }> = [];

/** Replace the plugin-contributed roster. Called by the plugin loader when
 *  a plugin's `agents:` block is refreshed (hot-reload safe — the next
 *  prompt assembly picks up the new list). */
export function setPluginAgents(list: typeof pluginAgents): void {
  pluginAgents = list;
}

export function getPluginAgents(): typeof pluginAgents {
  return pluginAgents;
}

/** Build the roster for a given self agent. Excludes self so the leader
 *  doesn't dispatch to itself. */
export async function buildRoster(selfName: string, getPeers: () => AgentRecord[]): Promise<RosterEntry[]> {
  const peers = getPeers().filter((a) => a.name !== selfName);
  const pluginLines: RosterEntry[] = [];
  try {
    const { getPluginAgents } = await import("@/services/plugins/agents.js");
    const pas = getPluginAgents() ?? [];
    for (const a of pas) {
      if (a.name === selfName) continue;
      if (peers.some((p) => p.name === a.name)) continue;
      pluginLines.push({ name: a.name, description: a.description, source: "plugin" });
    }
  } catch { /* plugin module not ready */ }
  return [
    ...peers.map((a): RosterEntry => ({ name: a.name, description: a.description, source: "registry" })),
    ...pluginLines,
  ];
}

/** Render the `<team>` XML block (CC parity). Returns empty string when
 *  there's nothing to advertise — caller skips the section. */
export function renderRosterBlock(entries: RosterEntry[]): string {
  if (!entries.length) return "";
  const lines = entries.map((e) => `- @${e.name}${e.description ? ` — ${e.description}` : ""}`);
  return (
    "<team>\nRegistered agents you can dispatch focused work to via the `subagent(name, prompt)` tool. " +
    "Each runs in its own session and its reply returns to you as the tool result — pick the specialist that fits, " +
    "or fan out to several in one call with `name=[\"a\",\"b\"]` and a parallel `prompt` array. " +
    "When the user addresses a message to `@name`, route it to that agent with `subagent(name, prompt)` and then continue from its reply. " +
    "For asynchronous messaging — telling a peer something without waiting for its reply inline — use `send_message(name, message)` instead; " +
    "the peer runs in the background and its reply lands in your thread as a system message when it finishes. " +
    "Synthesize the final answer yourself from each peer's reply — don't delegate understanding by re-dispatching the synthesis step; you own the conclusion.\n" +
    lines.join("\n") +
    "\n</team>"
  );
}