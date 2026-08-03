/** Session-scoped CLI process registry. Keeps one live CLI agent process per
 *  acp sessionId (lazily spawned on first turn), so concurrent conversations
 *  can't collide and shutdown/delete can tear every child down with grace.
 *  Deliberately separate from the bash `bgTasksBySession` map — those are
 *  long-lived shell background tasks, these are protocol-driven agent
 *  processes with their own teardown. */

import { killWithGrace, BASH_KILL_GRACE_MS } from "@/agents/tools/bash/shell.js";
import { spawnCli, type CliSpawnSpec, type CliProcessEntry } from "./spawn.js";
import logger from "@/utils/logger.js";

const log = logger("cc-cli-registry");

interface RegistryEntry {
  process: CliProcessEntry;
  spec: CliSpawnSpec;
  /** Guards double teardown — `kill(sessionId)` is idempotent. */
  dying: boolean;
}

const processes = new Map<string, RegistryEntry>();

/** Spawn (or return the existing) CLI process for an acp session. */
export function getOrSpawn(sessionId: string, spec: CliSpawnSpec): CliProcessEntry {
  const existing = processes.get(sessionId);
  if (existing && !existing.dying) {
    // Reuse the live child unless it already exited.
    if (existing.process.child.exitCode === null && !existing.process.child.killed) return existing.process;
    processes.delete(sessionId);
  }
  const proc = spawnCli(spec);
  processes.set(sessionId, { process: proc, spec, dying: false });
  return proc;
}

export function get(sessionId: string): CliProcessEntry | undefined {
  return processes.get(sessionId)?.process;
}

/** SIGTERM → SIGKILL escalation against the child (same grace window as the
 *  bash background killer). Idempotent; safe on already-exited children. */
export function kill(sessionId: string): void {
  const entry = processes.get(sessionId);
  if (!entry || entry.dying) return;
  entry.dying = true;
  const timers: { sigkill?: NodeJS.Timeout } = {};
  killWithGrace(entry.process.child, timers);
  void entry.process.exit.then(() => {
    if (timers.sigkill) clearTimeout(timers.sigkill);
    processes.delete(sessionId);
  });
  log.info({ sessionId }, "cli agent process killed");
}

/** Tear down every live CLI process. Called on backend shutdown and on
 *  DELETE /agents for acp agents. */
export function killAll(): void {
  for (const sessionId of [...processes.keys()]) kill(sessionId);
}

/** Number of live processes (diagnostics / management health). */
export function liveCount(): number {
  return processes.size;
}
