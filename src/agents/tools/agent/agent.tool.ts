/** Subagent tool — Claude Code single-delegation primitive. The lifecycle
 *  (peer dispatch / nested task / fork / isolation / background) lives in
 *  `coordinator/dispatch`; this file is now a thin routing switch on the
 *  tool inputs. Two modes share one tool so the LLM is never offered
 *  overlapping dispatch options:
 *  - Peer dispatch (`name` = one or more REGISTERED agents): each target
 *    runs in its OWN session and returns `[@name …]` blocks.
 *  - Nested Task (no `name`): spawn a fresh sub-agent in the PARENT session
 *    (shared history), auto-named, multi-turn with mid-run command injection
 *    and `previousAnswer` needs-input resumption.
 *  Background mode (`run_in_background`, CC `async_launched`), fork (private
 *  copy of caller context), and isolation (`worktree` — fresh detached git
 *  checkout) all route through here. */
import { z } from "zod";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";
import { DEFAULT_SESSION } from "@/agents/core/state.js";

export const subagentTool = ToolMeta({ displayKeys: ["name", "description"] })(
  lcTool(
    async (
      {
        description, name, prompt, previousAnswer, run_in_background, isolation, fork,
      }: {
        description?: string;
        name?: string | string[];
        prompt?: string | string[];
        previousAnswer?: string;
        run_in_background?: boolean;
        isolation?: "worktree";
        fork?: boolean;
      },
      config?: any,
    ) => {
      const { getAgent, registerAgent, setAgentStatus } = await import("@/agents/core/registry.js");
      const { dispatch } = await import("@/agents/coordinator/index.js");
      const { createSession } = await import("@/services/session/sessions.js");
      const parentSessionId = (config?.configurable?.sessionId as string | undefined) ?? DEFAULT_SESSION;
      const parentName = (config?.configurable?.agentName as string | undefined) ?? "main";
      const signal = config?.signal as AbortSignal | undefined;
      const mode = config?.configurable?.mode;
      const model = (config?.configurable?.model as string | undefined) ?? "";
      // CC inherit-by-default: sessions minted for sub-agents (bg / fork) pin
      // the parent's effective cwd so their tools land in the parent's project
      // dir even without worktree isolation; an explicit worktree cwd still
      // wins per-run (explicit invoke cwd > session cwd).
      const parentCwd = config?.configurable?.cwd as string | undefined;

      if ((isolation === "worktree" || fork) && name) {
        return "[subagent] `isolation`/`fork` apply to a fresh nested task — omit `name`. A registered peer owns its own session and working tree.";
      }
      if (fork && getAgent(parentName)?.isFork) {
        return "[subagent] a forked agent cannot fork further (recursion guard).";
      }

      // ── Background mode (CC `async_launched`)
      if (run_in_background) {
        const namesBg = (Array.isArray(name) ? name : name ? [name] : []).map((n) => String(n).trim()).filter(Boolean);
        if (namesBg.length) {
          return namesBg.map((n) => {
            const target = getAgent(n);
            if (!target) return `[@${n} error] no agent registered under "@${n}".`;
            const id = dispatch.runAgentBackground({ agentName: n, prompt: String(prompt ?? ""), sessionId: target.sessionId, parentSessionId, mode });
            return `[@${n} launched] running in the background; you'll be notified when it finishes (task ${id}).`;
          }).join("\n\n---\n\n");
        }
        if (!description?.trim()) {
          return `[subagent] in background mode, either \`name\` (a registered peer) or \`description\` (a fresh sub-task) is required.`;
        }
        const bgName = `sub-${crypto.randomUUID().slice(0, 6)}`;
        const bgSession = `bg-${crypto.randomUUID()}`;
        const fullPrompt = previousAnswer ? `${description}\n\n[Answer to your previous question: ${previousAnswer}]` : description;
        if (fork) await dispatch.seedForkSession(bgSession, parentSessionId, parentCwd);
        else await createSession(bgSession, undefined, undefined, parentCwd);
        let bgCwd: string | undefined;
        let bgCleanup: (() => Promise<void>) | undefined;
        if (isolation === "worktree") {
          const repoRoot = await dispatch.resolveGitRoot((config?.configurable?.cwd as string | undefined) ?? process.cwd());
          if (!repoRoot) return "[subagent] isolation:\"worktree\" requested but the cwd is not inside a git repo.";
          const slug = `${bgName}-${crypto.randomUUID().slice(0, 6)}`;
          try { bgCwd = await dispatch.createAgentWorktree(slug, repoRoot); bgCleanup = async () => dispatch.removeAgentWorktree(repoRoot, slug); }
          catch (e: any) { return `[subagent] could not create an isolated worktree: ${e?.message ?? String(e)}`; }
        }
        registerAgent({ name: bgName, sessionId: bgSession, parentName, model, description: description.slice(0, 200), status: "running", isFork: fork || undefined });
        const id = dispatch.runAgentBackground({ agentName: bgName, prompt: fullPrompt, sessionId: bgSession, parentSessionId, mode, cwd: bgCwd, cleanup: bgCleanup });
        return `[subagent "${bgName}" launched] running in the background${fork ? " as a fork (inherited your context)" : ""}${bgCwd ? " in an isolated worktree" : ""}; you'll be notified when it finishes (task ${id}).`;
      }

      // ── Peer dispatch
      const names = (Array.isArray(name) ? name : name ? [name] : []).map((n) => String(n).trim()).filter(Boolean);
      if (names.length) {
        const broadcast = !Array.isArray(prompt);
        const prompts = broadcast ? names.map(() => String(prompt ?? "")) : (prompt as string[]).map((p) => String(p));
        if (prompts.length !== names.length) return `[subagent] \`prompt\` array length (${prompts.length}) must match \`name\` (${names.length}), or pass a single \`prompt\` string to broadcast to all.`;
        if (prompts.some((p) => !p.trim())) return `[subagent] every \`prompt\` must be non-empty.`;
        const onChunk = config?.configurable?.onChunk as ((c: any) => void) | undefined;
        const dispatched = await dispatch.runPeerDispatch({ names, prompts, parentSessionId, signal, mode, onChunk });
        // Plugin agents are templates never inserted into the runtime registry,
        // so runPeerDispatch reports each as "no agent registered". Run them
        // inline and APPEND the reply — previously the result was computed
        // (full LLM turn) then discarded, leaving only the error block.
        const missing = names.filter((n) => !getAgent(n));
        const pluginBlocks: string[] = [];
        if (missing.length) {
          const { getPluginAgent } = await import("@/services/plugins/agents.js");
          for (const n of missing) {
            const pa = getPluginAgent(n);
            if (!pa) continue;
            const tempName = `plug-${crypto.randomUUID().slice(0, 6)}`;
            registerAgent({ name: tempName, sessionId: parentSessionId, parentName, model: pa.model ?? "", description: pa.description.slice(0, 200), status: "running" });
            const r = await dispatch.runNestedTask({ agentName: tempName, sessionId: parentSessionId, prompt: `${pa.systemPrompt}\n\n# Task\n${prompts[names.indexOf(n)] ?? ""}`, mode, signal });
            setAgentStatus(tempName, r.kind === "done" ? "done" : r.kind === "error" ? "failed" : "idle");
            pluginBlocks.push(r.kind === "done" ? `[@${n} replied]\n${r.text}`
              : r.kind === "error" ? `[@${n} error] ${r.message}`
              : `[@${n} ${r.kind}]`);
          }
        }
        return pluginBlocks.length ? `${dispatched}\n\n---\n\n${pluginBlocks.join("\n\n---\n\n")}` : dispatched;
      }

      // ── Nested Task
      if (!description?.trim()) {
        return `[subagent] either \`name\` (a registered peer to dispatch to) or \`description\` (a task for a fresh sub-agent) is required.`;
      }
      const agentName = `sub-${crypto.randomUUID().slice(0, 6)}`;
      const fullPrompt = previousAnswer ? `${description}\n\n[Answer to your previous question: ${previousAnswer}]` : description;
      const nestedSession = fork ? `fork-${crypto.randomUUID()}` : parentSessionId;
      if (fork) await dispatch.seedForkSession(nestedSession, parentSessionId, parentCwd);
      let agentCwd: string | undefined;
      let worktreeCleanup: (() => Promise<void>) | undefined;
      if (isolation === "worktree") {
        const repoRoot = await dispatch.resolveGitRoot((config?.configurable?.cwd as string | undefined) ?? process.cwd());
        if (!repoRoot) return "[subagent] isolation:\"worktree\" requested but the cwd is not inside a git repo.";
        const slug = `${agentName}-${crypto.randomUUID().slice(0, 6)}`;
        try { agentCwd = await dispatch.createAgentWorktree(slug, repoRoot); worktreeCleanup = async () => dispatch.removeAgentWorktree(repoRoot, slug); }
        catch (e: any) { return `[subagent] could not create an isolated worktree: ${e?.message ?? String(e)}`; }
      }
      registerAgent({ name: agentName, sessionId: nestedSession, parentName, model, description: description.slice(0, 200), status: "running", isFork: fork || undefined });
      try {
        const outcome = await dispatch.runNestedTask({ agentName, sessionId: nestedSession, prompt: fullPrompt, signal, mode, cwd: agentCwd, onChunk: config?.configurable?.onChunk });
        switch (outcome.kind) {
          case "done": return `[subagent "${agentName}" finished (${outcome.turns} turn${outcome.turns > 1 ? "s" : ""})]\n${outcome.text}`;
          case "needsInput": return `[subagent "${agentName}" needs your input]\n\n${outcome.prompt}\n\nRe-invoke this tool with the answer as \`previousAnswer\` to continue.`;
          case "stopped": return `[subagent "${agentName}" stopped]`;
          case "error": return `[subagent "${agentName}" error] ${outcome.message}`;
        }
      } finally {
        if (worktreeCleanup) try { await worktreeCleanup(); } catch { /* isolation teardown is best-effort */ }
      }
    },
    {
      name: "subagent",
      description:
        "The single delegation primitive (Claude Code model). Two modes: " +
        "(1) PEER DISPATCH — pass `name` (one registered agent, or an array to fan out) plus `prompt` (a single string broadcast to all, or a parallel array paired positionally with `name`); each target runs in its OWN session and returns an `[@name replied|error|stopped|skipped|needs input]` block. Pick specialists from the `<team>` roster in your system prompt. " +
        "(2) NESTED TASK — omit `name` and pass `description`; a fresh sub-agent spawns in YOUR session (shared history), runs up to 20 turns, and streams live. Use it to decompose a hard problem or run side work. Pass `fork: true` to run it in a private copy of your conversation (independent compaction, your history untouched) or `isolation: \"worktree\"` to isolate its file writes in a throwaway git checkout. " +
        "If a target/sub-agent needs clarification it emits `[needs input: …]`; re-invoke with `previousAnswer` (nested) or `prompt` (peer) to continue. Set `run_in_background: true` to fire the dispatch/sub-task detached and return immediately (CC async mode) — the result lands in your thread as a system message when it finishes; prefer `send_message` for pure async peer messaging.",
      schema: z.object({
        name: z.union([z.string(), z.array(z.string())]).optional()
          .describe("Peer-dispatch mode: one registered agent name or an array of them (without the leading `@`). Omit for a fresh nested task."),
        prompt: z.union([z.string(), z.array(z.string())]).optional()
          .describe("Peer-dispatch: one prompt broadcast to every `name`, or a parallel array paired positionally with `name`."),
        description: z.string().optional()
          .describe("Nested-task mode: the task for a fresh sub-agent (it shares your conversation history, so include only what's specific to the sub-task)."),
        previousAnswer: z.string().optional()
          .describe("Nested-task follow-up: the answer to a `[needs input: …]` the sub-agent asked last turn."),
        run_in_background: z.boolean().optional()
          .describe("Fire the dispatch/sub-task detached and return immediately (CC async mode). The result lands in your thread as a system message when it finishes, instead of blocking this turn for the reply."),
        isolation: z.enum(["worktree"]).optional()
          .describe("Nested-task only: spawn the sub-agent in a fresh detached git worktree so its file writes never touch your tree; the worktree is removed when the sub-agent finishes. Ignored with `name` (peers own their working tree)."),
        fork: z.boolean().optional()
          .describe("Nested-task only: run in a FRESH session seeded with a copy of your current conversation, so the sub-agent inherits your context (cache-identical prefix) but compacts/writes independently — your own history is never touched. A forked agent cannot fork again. Combine with `isolation`/`run_in_background`."),
      }),
    },
  ),
);