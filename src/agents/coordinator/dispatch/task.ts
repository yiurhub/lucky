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
import { join } from 'path';
import { mkdir, readFile, writeFile, unlink, readdir } from 'fs/promises';
import { HumanMessage } from '@langchain/core/messages';
import { runShell } from '../../tools/bash/shell.js';
import { truncateSafe } from '@/utils/token/truncate.js';
import { getLuckyDir } from '@/config/index.js';
import { bus, EVENTS } from '@/services/bootstrap/events.js';

const WORKTREE_SUBDIR = '.worktrees';
const MAX_TURNS = 20;

// ── Durable background-task registry (Hermes async_delegation parity) ───────
// A crash mid-delegation loses the in-flight LLM stream for everyone (Hermes
// included), but Hermes persists the dispatch request + the completion result
// so a restart can re-dispatch / re-deliver. lucky mirrors that with a small
// JSON-per-task registry at ~/.lucky/bg-tasks/<id>.json: spawn writes
// status=running, completion writes the result, and bootstrap replays any
// done-but-undelivered result (parent crash before writeback) and surfaces
// interrupted tasks.
const BG_TASKS_DIR = join(getLuckyDir(), 'bg-tasks');
const bgTaskFile = (id: string) => join(BG_TASKS_DIR, `${id}.json`);

interface BgTaskRecord {
  id: string;
  agentName: string;
  sessionId: string;
  parentSessionId: string;
  prompt: string;
  startedAt: number;
  status: 'running' | 'done' | 'failed' | 'interrupted';
  result?: string;
  error?: string;
  finishedAt?: number;
  delivered?: boolean;
  /** Hermes `delivery_attempts` parity — bumped on each restore-time
   *  re-delivery; a completion whose delivery keeps failing is abandoned after
   *  MAX_DELIVERY_ATTEMPTS (the parent session is likely gone). */
  deliveryAttempts?: number;
}

/** Hermes `MAX_DELIVERY_ATTEMPTS` parity — cap restore-time re-delivery so a
 *  completion whose parent session no longer exists doesn't retry forever. */
const MAX_DELIVERY_ATTEMPTS = 5;

async function writeBgTask(rec: BgTaskRecord): Promise<void> {
  try {
    await mkdir(BG_TASKS_DIR, { recursive: true });
    await writeFile(bgTaskFile(rec.id), JSON.stringify(rec, null, 2));
  } catch {
    /* best-effort — the in-memory Map is the primary path */
  }
}

async function markBgTaskDelivered(id: string): Promise<void> {
  try {
    const p = bgTaskFile(id);
    const rec = JSON.parse(await readFile(p, 'utf-8')) as BgTaskRecord;
    rec.delivered = true;
    await writeFile(p, JSON.stringify(rec, null, 2));
  } catch {
    /* best-effort */
  }
}

/** Bootstrap replay (Hermes async_delegation restart parity): read every
 *  persisted bg-task record. A done/failed result that was never delivered
 *  (parent crashed before writeback) is re-delivered; a still-running record
 *  (this process died mid-delegation) is marked interrupted and the parent is
 *  notified so the lost task is visible instead of silent. */
export async function restoreBgTasks(): Promise<void> {
  let files: string[];
  try {
    files = (await readdir(BG_TASKS_DIR)).filter((f) => f.endsWith('.json'));
  } catch {
    return;
  } // no bg-tasks dir yet — nothing to restore
  for (const f of files) {
    let rec: BgTaskRecord;
    try {
      rec = JSON.parse(await readFile(join(BG_TASKS_DIR, f), 'utf-8'));
    } catch {
      continue;
    }
    if (rec.status === 'running') {
      rec.status = 'interrupted';
      rec.finishedAt = Date.now();
      await writeBgTask(rec);
      await deliverAgentResult(rec.parentSessionId, rec.agentName, '', undefined, rec.id, 'interrupted');
      continue;
    }
    if (!rec.delivered && (rec.status === 'done' || rec.status === 'failed')) {
      // Hermes delivery_attempts parity: cap re-delivery so a completion whose
      // parent session is gone doesn't retry every restart forever.
      const attempts = (rec.deliveryAttempts ?? 0) + 1;
      if (attempts > MAX_DELIVERY_ATTEMPTS) {
        rec.delivered = true; // abandon — stop retrying
        await writeBgTask({ ...rec, deliveryAttempts: attempts });
        try {
          await unlink(bgTaskFile(rec.id));
        } catch {}
        continue;
      }
      await deliverAgentResult(
        rec.parentSessionId,
        rec.agentName,
        rec.result ?? '(no output)',
        rec.error,
        rec.id,
        rec.status === 'failed' ? 'failed' : 'completed'
      );
      await writeBgTask({ ...rec, deliveryAttempts: attempts });
    }
  }
}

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
  /** Abort handle (CC TaskStop parity) — `stopAgent` aborts it so the running
   *  turn sees `signal.aborted` and unwinds. */
  controller?: AbortController;
  /** True once `stopAgent` was called (distinct from natural completion). */
  killed?: boolean;
}

const bgAgents = new Map<string, BgAgent>();

/** Snapshot of every live/just-finished background agent (for the stop list). */
export function listBgAgents(): Array<{
  id: string;
  agentName: string;
  sessionId: string;
  parentSessionId: string;
  done: boolean;
  killed?: boolean;
  result?: string;
  error?: string;
  startedAt: number;
}> {
  return [...bgAgents.values()].map(({ controller: _c, ...rest }) => rest);
}

/** CC TaskStop parity: abort a running background agent. Marks the entry
 *  killed, aborts its controller (the turn loop unwinds), and flags the
 *  registry status. Returns false when the id is unknown or already settled. */
export function stopAgent(id: string): boolean {
  const entry = bgAgents.get(id);
  if (!entry || entry.done) return false;
  entry.killed = true;
  entry.done = true; // mark settled so a late completion can't double-deliver
  entry.result = entry.result ?? '(stopped by user)';
  try {
    entry.controller?.abort();
  } catch {}
  void (async () => {
    const { setAgentStatus } = await import('@/agents/core/registry.js');
    setAgentStatus(entry.agentName, 'killed');
  })();
  void deliverAgentResult(entry.parentSessionId, entry.agentName, entry.result, undefined, entry.id, 'killed');
  bus.emit(EVENTS.AGENT_DONE, {
    id,
    agentName: entry.agentName,
    sessionId: entry.sessionId,
    parentSessionId: entry.parentSessionId,
    result: '(stopped by user)',
    error: undefined,
    stopped: true,
  });
  if (entry.controller) setTimeout(() => bgAgents.delete(id), 60_000).unref();
  return true;
}

/** Render a CC-style `<task-notification>` XML block
 *  (LocalAgentTask.tsx:252-257): task-id / status / summary / result / usage.
 *  The leader reads it next turn as a HumanMessage. `output-file` is omitted
 *  (lucky inlines the truncated result; CC spills large results to a file). */
function renderTaskNotification(opts: {
  taskId: string;
  agentName: string;
  status: 'completed' | 'failed' | 'killed' | 'interrupted';
  result?: string;
  error?: string;
  usage?: { totalTokens?: number; toolUses?: number; durationMs?: number };
}): string {
  const { taskId, agentName, status, result, error, usage } = opts;
  const summary =
    status === 'completed'
      ? `Agent "${agentName}" completed`
      : status === 'interrupted'
        ? `Agent "${agentName}" was interrupted by a restart`
        : status === 'killed'
          ? `Agent "${agentName}" was stopped`
          : `Agent "${agentName}" failed: ${error || 'Unknown error'}`;
  const resultSection = result ? `\n<result>${result}</result>` : '';
  const usageSection = usage
    ? `\n<usage><total_tokens>${usage.totalTokens ?? 0}</total_tokens><tool_uses>${usage.toolUses ?? 0}</tool_uses><duration_ms>${usage.durationMs ?? 0}</duration_ms></usage>`
    : '';
  return `<task-notification>
<task-id>${taskId}</task-id>
<agent>${agentName}</agent>
<status>${status}</status>
<summary>${summary}</summary>${resultSection}${usageSection}
</task-notification>`;
}

/** Append the agent's result (or error) into the caller's session as a
 *  HumanMessage notification the leader reads next turn — CC's
 *  `<task-notification>` model (LocalAgentTask.tsx:252). When `taskId` is
 *  supplied the message is the structured XML block; otherwise a legacy
 *  plain-text line. Gated by `withSessionWriteSlot` so it never races a live
 *  run on that session. */
export async function deliverAgentResult(
  parentSessionId: string,
  agentName: string,
  result: string,
  error?: string,
  taskId?: string,
  status?: 'completed' | 'failed' | 'killed' | 'interrupted',
  usage?: { totalTokens?: number; toolUses?: number; durationMs?: number }
): Promise<void> {
  try {
    const { withSessionWriteSlot, updateAgentState } = await import('@/agents/index.js');
    const body = taskId
      ? renderTaskNotification({
          taskId,
          agentName,
          status: status ?? (error ? 'failed' : 'completed'),
          result,
          error,
          usage,
        })
      : error
        ? `[background agent @${agentName} failed]\n${error}`
        : `[background agent @${agentName} completed]\n${result}`;
    await withSessionWriteSlot(parentSessionId, () =>
      updateAgentState(parentSessionId, {
        messages: [new HumanMessage({ content: body, additional_kwargs: { kind: 'agent_notification' } as any })],
      })
    );
  } catch {
    /* best-effort writeback — AGENT_DONE still fires */
  }
}

/** Fire an agent `invoke()` detached. Returns the task id immediately; the
 *  run settles later, writing its result back to the caller's session and
 *  emitting AGENT_DONE. Deliberately ignores the caller's `signal` — a
 *  background agent outlives the caller's turn. */
export function runAgentBackground(opts: RunAgentBackgroundOpts): string {
  const id = `agent_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const controller = new AbortController();
  bgAgents.set(id, {
    id,
    agentName: opts.agentName,
    sessionId: opts.sessionId,
    parentSessionId: opts.parentSessionId,
    startedAt: Date.now(),
    done: false,
    controller,
  });
  void writeBgTask({
    id,
    agentName: opts.agentName,
    sessionId: opts.sessionId,
    parentSessionId: opts.parentSessionId,
    prompt: opts.prompt,
    startedAt: Date.now(),
    status: 'running',
  });
  void (async () => {
    const { setAgentStatus, setAgentSummary } = await import('@/agents/core/registry.js');
    let result = '(no output)';
    let error: string | undefined;
    let killed = false;
    try {
      setAgentStatus(opts.agentName, 'running');
      const { invoke } = await import('@/agents/index.js');
      const { SUBAGENT_MAX_ITERATIONS } = await import('@/agents/query/iteration-budget.js');
      const gen = (await invoke(opts.prompt, {
        sessionId: opts.sessionId,
        streaming: true,
        agentName: opts.agentName,
        mode: opts.mode as any,
        cwd: opts.cwd,
        unattended: true,
        signal: controller.signal,
        // Hermes delegation.max_iterations parity: background subagents get
        // the subagent cap (50), not the parent's 500.
        maxIterations: SUBAGENT_MAX_ITERATIONS,
        // Surface approvals inline (approval:pending → TUI/live2d popup) and
        // wait for the user's verdict instead of silently truncating on the
        // first interrupt (which previously produced "(no output)").
        inlineParks: true,
      })) as AsyncGenerator<any>;
      const acc: string[] = [];
      // CC AgentSummary parity (agentSummary.ts): every ~30s fork a cheap
      // summary of the run so far so the TUI/live2d can show "what it's
      // doing". The prompt is CC's verbatim 3-5-word present-tense request.
      const SUMMARY_INTERVAL_MS = 30_000;
      const summaryTimer = setInterval(async () => {
        if (controller.signal.aborted) return;
        const recent = acc.slice(-50).join(' ');
        if (recent.trim().length < 40) return; // not enough activity yet
        try {
          const { invoke: forkInvoke } = await import('@/agents/index.js');
          const { setAgentSummary } = await import('@/agents/core/registry.js');
          const sgen = (await forkInvoke(
            `Describe your most recent action in 3-5 words using present tense (-ing). Name the file or function, not the branch. Do not use tools.\n\nRecent activity:\n${recent.slice(0, 2000)}`,
            {
              sessionId: opts.sessionId,
              streaming: true,
              agentName: opts.agentName,
              unattended: true,
              signal: controller.signal,
            }
          )) as AsyncGenerator<any>;
          let summary = '';
          for await (const c of sgen) {
            if (typeof c === 'string') summary += c;
            else if (c?.type === 'content') {
              const data = c.data as { content?: string } | string | undefined;
              summary += typeof data === 'string' ? data : (data?.content ?? '');
            }
            if (summary.length > 80) break;
          }
          summary = summary.trim().replace(/\s+/g, ' ').slice(0, 80);
          if (summary) {
            setAgentSummary(opts.agentName, summary);
            bus.emit(EVENTS.AGENT_PROGRESS, { id, agentName: opts.agentName, summary });
          }
        } catch {
          /* summary is best-effort — never break the run */
        }
      }, SUMMARY_INTERVAL_MS);
      summaryTimer.unref?.();
      try {
        for await (const chunk of gen) {
          if (controller.signal.aborted) {
            killed = true;
            break;
          }
          if (typeof chunk === 'string') acc.push(chunk);
          else if (chunk?.type === 'content') {
            const data = chunk.data as { content?: string } | string | undefined;
            acc.push(typeof data === 'string' ? data : (data?.content ?? ''));
          } else if (chunk?.type === 'permission' || chunk?.type === 'ask') break;
        }
      } finally {
        clearInterval(summaryTimer);
      }
      result = truncateSafe(acc.join(''), 4000) || '(no output)';
      setAgentSummary(opts.agentName, undefined);
      setAgentStatus(opts.agentName, killed ? 'killed' : 'done');
    } catch (e: any) {
      error = e?.message ?? String(e);
      setAgentStatus(opts.agentName, killed ? 'killed' : 'failed');
    } finally {
      const entry = bgAgents.get(id);
      if (entry) {
        entry.done = true;
        entry.result = result;
        entry.error = error;
      }
      if (!killed)
        {await deliverAgentResult(
          opts.parentSessionId,
          opts.agentName,
          result,
          error,
          id,
          error ? 'failed' : 'completed',
          { durationMs: Date.now() - (entry?.startedAt ?? Date.now()) }
        );}
      // Persist the terminal result so a parent-side crash before writeback
      // can re-deliver on restart (Hermes async_delegation completion log).
      void writeBgTask({
        id,
        agentName: opts.agentName,
        sessionId: opts.sessionId,
        parentSessionId: opts.parentSessionId,
        prompt: opts.prompt,
        startedAt: entry?.startedAt ?? Date.now(),
        status: error ? 'failed' : 'done',
        result,
        error,
        finishedAt: Date.now(),
        delivered: !killed,
      });
      bus.emit(EVENTS.AGENT_DONE, {
        id,
        agentName: opts.agentName,
        sessionId: opts.sessionId,
        parentSessionId: opts.parentSessionId,
        result: killed ? '(stopped by user)' : error ? undefined : result,
        error,
        stopped: killed,
      });
      if (opts.cleanup)
        {try {
          await opts.cleanup();
        } catch {
          /* best-effort */
        }}
      setTimeout(() => {
        bgAgents.delete(id);
        void unlink(bgTaskFile(id)).catch(() => undefined);
      }, 60_000).unref();
    }
  })();
  return id;
}

/** Seed a fresh session with a copy of the parent's messages (CC `fork`).
 *  Without this the forked sub-agent would start blind; with it, the child
 *  inherits cache-identical prefix context. */
export async function seedForkSession(target: string, parentSessionId: string, cwd?: string): Promise<void> {
  const { createSession } = await import('@/services/session/sessions.js');
  const { getAgentState, updateAgentState } = await import('@/agents/index.js');
  await createSession(target, undefined, undefined, cwd);
  const parentState = await getAgentState(parentSessionId);
  const seed = ((parentState?.values as Record<string, unknown> | undefined)?.messages as unknown[] | undefined) ?? [];
  if (seed.length) await updateAgentState(target, { messages: seed });
}

/** Resolve a git root from a path (best-effort). */
export async function resolveGitRoot(from?: string): Promise<string | null> {
  try {
    const r = await runShell('git rev-parse --show-toplevel', { timeoutMs: 10_000, cwd: from });
    return r.exitCode === 0 ? r.stdout.trim() || null : null;
  } catch {
    return null;
  }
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
  } catch {
    /* best-effort */
  }
}

/** The Task lifecycle result. `outcome` differentiates the termination
 *  cause so the tool body can render the right CC-parity surface text. */
export type TaskOutcome =
  | { kind: 'done'; turns: number; text: string }
  | { kind: 'needsInput'; prompt: string }
  | { kind: 'stopped' }
  | { kind: 'error'; message: string };

/** Drain one turn of a sub-agent: invoke, collect chunks, detect pause /
 *  stop / interrupt, surface as `TaskOutcome`. */
async function runOneTurn(opts: {
  sessionId: string;
  agentName: string;
  prompt: string;
  mode?: unknown;
  cwd?: string;
  signal?: AbortSignal;
  reentrant?: boolean;
  onChunk?: (chunk: any) => void;
}): Promise<{ text: string; paused: boolean; aborted: boolean }> {
  const { invoke } = await import('@/agents/index.js');
  const { SUBAGENT_MAX_ITERATIONS } = await import('@/agents/query/iteration-budget.js');
  const gen = (await invoke(opts.prompt, {
    sessionId: opts.sessionId,
    streaming: true,
    agentName: opts.agentName,
    mode: opts.mode as any,
    cwd: opts.cwd,
    unattended: true,
    reentrant: opts.reentrant,
    signal: opts.signal,
    // Hermes delegation.max_iterations parity: subagents get a tighter cap
    // than the parent (50 vs 500) so a runaway sub can't burn the budget.
    maxIterations: SUBAGENT_MAX_ITERATIONS,
    inlineParks: true,
  })) as AsyncGenerator<any>;
  const acc: string[] = [];
  let paused = false,
    aborted = false;
  for await (const chunk of gen) {
    if (opts.signal?.aborted) {
      aborted = true;
      break;
    }
    if (typeof chunk === 'string') {
      acc.push(chunk);
      opts.onChunk?.(chunk);
    } else if (chunk?.type === 'content') {
      // IResponseMessage vocabulary — assistant prose is `content`; data is a
      // string or {content}. Forwarded verbatim to the parent stream either way.
      const data = chunk.data as { content?: string } | string | undefined;
      acc.push(typeof data === 'string' ? data : (data?.content ?? ''));
      opts.onChunk?.(chunk);
    } else if (chunk?.type === 'permission' || chunk?.type === 'ask') {
      paused = true;
      opts.onChunk?.(chunk);
      break;
    } else opts.onChunk?.(chunk);
  }
  return { text: truncateSafe(acc.join(''), 4000) || '(no text output)', paused, aborted };
}

/** Run a NESTED task — fresh sub-agent in the parent's session, shared
 *  history, up to MAX_TURNS. Mid-run command injection via
 *  `consumeCommand(agentName)` between turns. */
export async function runNestedTask(opts: {
  agentName: string;
  sessionId: string;
  prompt: string;
  signal?: AbortSignal;
  mode?: unknown;
  cwd?: string;
  onChunk?: (chunk: any) => void;
}): Promise<TaskOutcome> {
  const { setAgentStatus, consumeCommand } = await import('../../core/registry.js');
  try {
    let turnPrompt = opts.prompt;
    let lastText = '';
    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const r = await runOneTurn({
        sessionId: opts.sessionId,
        agentName: opts.agentName,
        prompt: turnPrompt,
        signal: opts.signal,
        mode: opts.mode,
        cwd: opts.cwd,
        reentrant: true,
        onChunk: opts.onChunk,
      });
      if (r.aborted) {
        setAgentStatus(opts.agentName, 'idle');
        return { kind: 'stopped' };
      }
      if (r.paused) {
        setAgentStatus(opts.agentName, 'idle');
        return { kind: 'needsInput', prompt: "Paused mid-turn for a question or approval a dispatch can't answer." };
      }
      lastText = r.text;
      const queued = consumeCommand(opts.agentName);
      if (queued) {
        turnPrompt = `${lastText}\n\n[New command from parent/user: ${queued}]`;
        continue;
      }
      const m = lastText.match(/\[needs input:\s*([^\]]+)\]/);
      if (m) {
        setAgentStatus(opts.agentName, 'idle');
        return { kind: 'needsInput', prompt: m[1].trim() };
      }
      setAgentStatus(opts.agentName, 'done');
      return { kind: 'done', turns: turn, text: lastText };
    }
    setAgentStatus(opts.agentName, 'done');
    return { kind: 'done', turns: MAX_TURNS, text: lastText };
  } catch (e: any) {
    setAgentStatus(opts.agentName, 'failed');
    return { kind: 'error', message: e?.message ?? String(e) };
  }
}

/** Run a PEER dispatch — fan out to one or more registered agents in their
 *  OWN sessions, return the consolidated reply blocks. Plugin-agent fallback
 *  lives here. */
export async function runPeerDispatch(opts: {
  names: string[];
  prompts: string[];
  parentSessionId: string;
  signal?: AbortSignal;
  mode?: unknown;
  cwd?: string;
  onChunk?: (chunk: any) => void;
}): Promise<string> {
  const { getAgent, setAgentStatus } = await import('../../core/registry.js');
  const blocks: string[] = new Array(opts.names.length);
  await Promise.all(
    opts.names.map(async (n, i) => {
      const forwardChunk = (chunk: any) => {
        if (!opts.onChunk) return;
        if (typeof chunk === 'string') opts.onChunk({ type: 'token', content: chunk, agent: n });
        else if (chunk && typeof chunk === 'object' && 'type' in chunk) opts.onChunk({ ...chunk, agent: n });
      };
      if (opts.signal?.aborted) {
        blocks[i] = `[@${n} stopped]`;
        return;
      }
      const target = getAgent(n);
      if (!target) {
        blocks[i] = `[@${n} error] no agent registered under "@${n}".`;
        return;
      }
      setAgentStatus(n, 'running');
      try {
        const r = await runOneTurn({
          sessionId: target.sessionId,
          agentName: n,
          prompt: opts.prompts[i],
          signal: opts.signal,
          mode: opts.mode,
          cwd: opts.cwd,
          reentrant: false,
          onChunk: forwardChunk,
        });
        if (r.aborted) {
          setAgentStatus(n, 'idle');
          blocks[i] = `[@${n} stopped]\n${r.text}`;
          return;
        }
        if (r.paused) {
          setAgentStatus(n, 'idle');
          blocks[i] =
            `[@${n} needs input]\n\nPaused mid-turn for a question or approval a dispatch can't answer. Open "@${n}" in its own window to resume.`;
          return;
        }
        const m = r.text.match(/\[needs input:\s*([^\]]+)\]/);
        if (m) {
          setAgentStatus(n, 'idle');
          blocks[i] =
            `[@${n} needs input]\n\n${m[1].trim()}\n\nCall \`subagent(name="${n}", prompt="<answer>")\` to continue.`;
          return;
        }
        setAgentStatus(n, 'done');
        blocks[i] = `[@${n} replied]\n${r.text}`;
      } catch (e: any) {
        if (opts.signal?.aborted || e?.name === 'AbortError') {
          setAgentStatus(n, 'idle');
          blocks[i] = `[@${n} stopped]`;
        } else {
          setAgentStatus(n, 'failed');
          blocks[i] = `[@${n} error] ${e?.message ?? String(e)}`;
        }
      }
    })
  );
  return blocks.join('\n\n---\n\n');
}
