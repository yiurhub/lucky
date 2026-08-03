/** Task — the multi-turn sub-agent lifecycle (CC `Task.ts` parity).
 *  A Task wraps a single sub-agent invocation: spawn → run up to N turns
 *  with mid-run command injection and `[needs input]` resumption → finalize.
 *  Three flavors share this same Task shape:
 *    NESTED   — fresh sub in the parent's session, shared history, blocking
 *    PEER     — dispatch to a registered agent in its OWN session, blocking
 *    BG       — detached (runAgentBackground), result written back as a
 *               system message to the parent
 *  The `subagent` tool body is the only caller; the lifecycle helpers
 *  (`deliverAgentResult`, `seedForkSession`, worktree create/teardown) all
 *  moved into this module so the tool is just a routing switch. */
import { HumanMessage } from "@langchain/core/messages";
import { truncateSafe } from "@/utils/token/truncate.js";
import { runShell } from "../../tools/bash/shell.js";
import { join } from "path";
import { bus, EVENTS } from "@/services/bootstrap/events.js";

const WORKTREE_SUBDIR = ".worktrees";
const MAX_TURNS = 20;

interface RunAgentBackgroundOpts {
  agentName: string;
  prompt: string;
  sessionId: string;
  parentSessionId: string;
  mode?: unknown;
  cwd?: string;
  cleanup?: () => void | Promise<void>;
}

interface BgAgent {
  id: string;
  agentName: string;
  sessionId: string;
  parentSessionId: string;
  startedAt: number;
  done: boolean;
  result?: string;
  error?: string;
}

const bgAgents = new Map<string, BgAgent>();

/** Append the agent's result (or error) into the caller's session as a
 *  HumanMessage notification the leader reads next turn — CC's
 *  `<task-notification>` model. Gated by `withSessionWriteSlot` so it
 *  never races a live run on that session. */
export async function deliverAgentResult(parentSessionId: string, agentName: string, result: string, error?: string): Promise<void> {
  try {
    const { withSessionWriteSlot, updateAgentState } = await import("@/agents/index.js");
    const body = error
      ? `[background agent @${agentName} failed]\n${error}`
      : `[background agent @${agentName} completed]\n${result}`;
    await withSessionWriteSlot(parentSessionId, () =>
      updateAgentState(parentSessionId, { messages: [new HumanMessage({ content: body, additional_kwargs: { kind: "agent_notification" } as any })] }),
    );
  } catch { /* best-effort writeback — AGENT_DONE still fires */ }
}

/** Fire an agent `invoke()` detached. Returns the task id immediately; the
 *  run settles later, writing its result back to the caller's session and
 *  emitting AGENT_DONE. Deliberately ignores the caller's `signal` — a
 *  background agent outlives the caller's turn. */
export function runAgentBackground(opts: RunAgentBackgroundOpts): string {
  const id = `agent_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  bgAgents.set(id, { id, agentName: opts.agentName, sessionId: opts.sessionId, parentSessionId: opts.parentSessionId, startedAt: Date.now(), done: false });
  void (async () => {
    const { setAgentStatus } = await import("@/agents/core/registry.js");
    let result = "(no output)";
    let error: string | undefined;
    try {
      setAgentStatus(opts.agentName, "running");
      const { invoke } = await import("@/agents/index.js");
      const gen = await invoke(opts.prompt, {
        sessionId: opts.sessionId,
        streaming: true,
        agentName: opts.agentName,
        mode: opts.mode as any,
        cwd: opts.cwd,
        unattended: true,
        // Surface approvals inline (approval:pending → TUI/live2d popup) and
        // wait for the user's verdict instead of silently truncating on the
        // first interrupt (which previously produced "(no output)").
        inlineParks: true,
      }) as AsyncGenerator<any>;
      const acc: string[] = [];
      for await (const chunk of gen) {
        if (typeof chunk === "string") acc.push(chunk);
        else if (chunk?.type === "token") acc.push(chunk.content ?? "");
        else if (chunk?.type === "interrupt") break;
      }
      result = truncateSafe(acc.join(""), 4000) || "(no output)";
      setAgentStatus(opts.agentName, "done");
    } catch (e: any) {
      error = e?.message ?? String(e);
      setAgentStatus(opts.agentName, "failed");
    } finally {
      const entry = bgAgents.get(id);
      if (entry) { entry.done = true; entry.result = result; entry.error = error; }
      await deliverAgentResult(opts.parentSessionId, opts.agentName, result, error);
      bus.emit(EVENTS.AGENT_DONE, { id, agentName: opts.agentName, sessionId: opts.sessionId, parentSessionId: opts.parentSessionId, result: error ? undefined : result, error });
      if (opts.cleanup) try { await opts.cleanup(); } catch { /* best-effort */ }
      setTimeout(() => bgAgents.delete(id), 60_000).unref();
    }
  })();
  return id;
}

/** Seed a fresh session with a copy of the parent's messages (CC `fork`).
 *  Without this the forked sub-agent would start blind; with it, the child
 *  inherits cache-identical prefix context. */
export async function seedForkSession(target: string, parentSessionId: string): Promise<void> {
  const { createSession } = await import("@/services/session/sessions.js");
  const { getAgentState, updateAgentState } = await import("@/agents/index.js");
  await createSession(target);
  const parentState = await getAgentState(parentSessionId);
  const seed = ((parentState?.values as Record<string, unknown> | undefined)?.messages as unknown[] | undefined) ?? [];
  if (seed.length) await updateAgentState(target, { messages: seed });
}

/** Resolve a git root from a path (best-effort). */
export async function resolveGitRoot(from?: string): Promise<string | null> {
  try {
    const r = await runShell("git rev-parse --show-toplevel", { timeoutMs: 10_000, cwd: from });
    return r.exitCode === 0 ? (r.stdout.trim() || null) : null;
  } catch { return null; }
}

/** Create a detached worktree at `.worktrees/<slug>` for an isolated agent. */
export async function createAgentWorktree(slug: string, repoRoot: string): Promise<string> {
  const rel = `${WORKTREE_SUBDIR}/${slug}`;
  const r = await runShell(`git worktree add --detach ${rel}`, { timeoutMs: 20_000, cwd: repoRoot });
  if (r.exitCode !== 0) throw new Error(`git worktree add failed: ${(r.stderr || r.stdout).trim()}`);
  return join(repoRoot, WORKTREE_SUBDIR, slug);
}

/** Tear down a previously-created agent worktree. */
export async function removeAgentWorktree(repoRoot: string, slug: string): Promise<void> {
  try {
    await runShell(`git worktree remove --force ${WORKTREE_SUBDIR}/${slug}`, { timeoutMs: 15_000, cwd: repoRoot });
  } catch { /* best-effort */ }
}

/** The Task lifecycle result. `outcome` differentiates the termination
 *  cause so the tool body can render the right CC-parity surface text. */
export type TaskOutcome =
  | { kind: "done"; turns: number; text: string }
  | { kind: "needsInput"; prompt: string }
  | { kind: "stopped" }
  | { kind: "error"; message: string };

/** Drain one turn of a sub-agent: invoke, collect chunks, detect pause /
 *  stop / interrupt, surface as `TaskOutcome`. */
async function runOneTurn(opts: {
  sessionId: string; agentName: string; prompt: string; mode?: unknown; cwd?: string;
  signal?: AbortSignal; reentrant?: boolean; onChunk?: (chunk: any) => void;
}): Promise<{ text: string; paused: boolean; aborted: boolean }> {
  const { invoke } = await import("@/agents/index.js");
  const gen = await invoke(opts.prompt, {
    sessionId: opts.sessionId, streaming: true, agentName: opts.agentName,
    mode: opts.mode as any, cwd: opts.cwd, unattended: true,
    reentrant: opts.reentrant, signal: opts.signal,
    inlineParks: true,
  }) as AsyncGenerator<any>;
  const acc: string[] = [];
  let paused = false, aborted = false;
  for await (const chunk of gen) {
    if (opts.signal?.aborted) { aborted = true; break; }
    if (typeof chunk === "string") { acc.push(chunk); opts.onChunk?.(chunk); }
    else if (chunk?.type === "token") { acc.push(chunk.content ?? ""); opts.onChunk?.(chunk); }
    else if (chunk?.type === "interrupt") { paused = true; break; }
    else opts.onChunk?.(chunk);
  }
  return { text: truncateSafe(acc.join(""), 4000) || "(no text output)", paused, aborted };
}

/** Run a NESTED task — fresh sub-agent in the parent's session, shared
 *  history, up to MAX_TURNS. Mid-run command injection via
 *  `consumeCommand(agentName)` between turns. */
export async function runNestedTask(opts: {
  agentName: string; sessionId: string; prompt: string; signal?: AbortSignal; mode?: unknown;
  cwd?: string; onChunk?: (chunk: any) => void;
}): Promise<TaskOutcome> {
  const { setAgentStatus, consumeCommand } = await import("../../core/registry.js");
  try {
    let turnPrompt = opts.prompt;
    let lastText = "";
    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const r = await runOneTurn({
        sessionId: opts.sessionId, agentName: opts.agentName, prompt: turnPrompt,
        signal: opts.signal, mode: opts.mode, cwd: opts.cwd, reentrant: true, onChunk: opts.onChunk,
      });
      if (r.aborted) { setAgentStatus(opts.agentName, "idle"); return { kind: "stopped" }; }
      if (r.paused) { setAgentStatus(opts.agentName, "idle"); return { kind: "needsInput", prompt: "Paused mid-turn for a question or approval a dispatch can't answer." }; }
      lastText = r.text;
      const queued = consumeCommand(opts.agentName);
      if (queued) { turnPrompt = `${lastText}\n\n[New command from parent/user: ${queued}]`; continue; }
      const m = lastText.match(/\[needs input:\s*([^\]]+)\]/);
      if (m) { setAgentStatus(opts.agentName, "idle"); return { kind: "needsInput", prompt: m[1].trim() }; }
      setAgentStatus(opts.agentName, "done");
      return { kind: "done", turns: turn, text: lastText };
    }
    setAgentStatus(opts.agentName, "done");
    return { kind: "done", turns: MAX_TURNS, text: lastText };
  } catch (e: any) {
    setAgentStatus(opts.agentName, "failed");
    return { kind: "error", message: e?.message ?? String(e) };
  }
}

/** Run a PEER dispatch — fan out to one or more registered agents in their
 *  OWN sessions, return the consolidated reply blocks. Cycle detection and
 *  plugin-agent fallback live here. */
export async function runPeerDispatch(opts: {
  names: string[]; prompts: string[]; parentName: string; parentSessionId: string;
  signal?: AbortSignal; mode?: unknown; onChunk?: (chunk: any) => void;
}): Promise<string> {
  const { getAgent, setAgentStatus, wouldCreateCycle } = await import("../../core/registry.js");
  const blocks: string[] = new Array(opts.names.length);
  await Promise.all(opts.names.map(async (n, i) => {
    const forwardChunk = (chunk: any) => {
      if (!opts.onChunk) return;
      if (typeof chunk === "string") opts.onChunk({ type: "token", content: chunk, agent: n });
      else if (chunk && typeof chunk === "object" && "type" in chunk) opts.onChunk({ ...chunk, agent: n });
    };
    if (opts.signal?.aborted) { blocks[i] = `[@${n} stopped]`; return; }
    const target = getAgent(n);
    if (!target) { blocks[i] = `[@${n} error] no agent registered under "@${n}".`; return; }
    if (wouldCreateCycle(opts.parentName, n)) { blocks[i] = `[@${n} skipped] would create a cycle ("@${n}" is an ancestor of "@${opts.parentName}").`; return; }
    setAgentStatus(n, "running");
    try {
      const r = await runOneTurn({
        sessionId: target.sessionId, agentName: n, prompt: opts.prompts[i],
        signal: opts.signal, mode: opts.mode, reentrant: false, onChunk: forwardChunk,
      });
      if (r.aborted) { setAgentStatus(n, "idle"); blocks[i] = `[@${n} stopped]\n${r.text}`; return; }
      if (r.paused) { setAgentStatus(n, "idle"); blocks[i] = `[@${n} needs input]\n\nPaused mid-turn for a question or approval a dispatch can't answer. Open "@${n}" in its own window to resume.`; return; }
      const m = r.text.match(/\[needs input:\s*([^\]]+)\]/);
      if (m) { setAgentStatus(n, "idle"); blocks[i] = `[@${n} needs input]\n\n${m[1].trim()}\n\nCall \`subagent(name="${n}", prompt="<answer>")\` to continue.`; return; }
      setAgentStatus(n, "done");
      blocks[i] = `[@${n} replied]\n${r.text}`;
    } catch (e: any) {
      if (opts.signal?.aborted || e?.name === "AbortError") { setAgentStatus(n, "idle"); blocks[i] = `[@${n} stopped]`; }
      else { setAgentStatus(n, "failed"); blocks[i] = `[@${n} error] ${e?.message ?? String(e)}`; }
    }
  }));
  return blocks.join("\n\n---\n\n");
}