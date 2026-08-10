/** CliBridgeSession - a bridge for CLI agents that DON'T speak ACP natively
 *  (Claude Code, Codex, Gemini CLI). Same interface as CliAcpSession
 *  (`runTurn` -> `AsyncGenerator<StreamChunk>`), but instead of speaking ACP
 *  over stdio, it spawns `<cli> -p "<prompt>" --output-format stream-json
 *  --verbose` per turn and translates the NDJSON events to StreamChunks.
 *
 *  The rest of the pipeline (turn.ts -> /chat SSE -> frontend routeControl)
 *  sees the same StreamChunks as a native agent - zero downstream changes.
 *
 *  Multi-turn: Claude Code's `result` event carries a `session_id`; the
 *  bridge stores it and passes `--session-id <id>` on the next turn so the
 *  CLI resumes the conversation context.
 *
 *  Config: `--model` and `--effort` flags are set from the session's stored
 *  model/effort selections (setConfig stores them for the next turn). */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { resolveSpawnArgv, type CliSpawnSpec } from "@/agents/cc-cli/spawn.js";
import { getLuckyDir } from "@/config/index.js";
import { MSYS_ENV } from "@/agents/tools/bash/shell.js";
import type { StreamChunk } from "@/agents/coordinator/types.js";
import type { CliHandshake } from "./session.js";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import logger from "@/utils/logger.js";

const log = logger("acp-bridge");

/** Per-bridge config stored from setConfig - applied to the next spawn. */
interface BridgeConfig {
  model?: string;
  effort?: string;
}

export class CliBridgeSession {
  readonly sessionId: string;
  readonly spec: CliSpawnSpec;
  closed = false;
  handshake: CliHandshake | null = null;

  /** Claude Code's own session ID (from the `result` event) - passed as
   *  `--session-id` on subsequent turns for context continuation. */
  private ccSessionId: string | null = null;
  /** Model name seen in the `system/init` event (for the model selector). */
  private ccModel: string | null = null;
  /** Stored config (model/effort) - applied to the next `runTurn` spawn. */
  private config: BridgeConfig = {};
  /** The running CLI process (one per turn; null between turns). */
  private proc: ChildProcessWithoutNullStreams | null = null;
  /** Cumulative usage from the last `result` event. */
  private _usage = { used: 0, size: 0 };

  constructor(sessionId: string, spec: CliSpawnSpec) {
    this.sessionId = sessionId;
    this.spec = spec;
  }

  async waitReady(): Promise<void> {
    // No persistent connection - each turn spawns fresh. Nothing to wait for.
  }

  get usage(): { used: number; size: number } { return this._usage; }
  get modelInfo() {
    return {
      model: this.ccModel ?? undefined,
      availableModels: this.ccModel ? [this.ccModel] : [],
      availableModes: [],
      currentMode: null,
    };
  }
  get configOptions(): SessionConfigOption[] {
    const opts: SessionConfigOption[] = [];
    if (this.ccModel) {
      opts.push({
        id: "model", name: "Model", type: "select",
        currentValue: this.ccModel,
        options: [{ value: this.ccModel, name: this.ccModel }],
      });
    }
    opts.push({
      id: "thought_level", name: "Thought Level", type: "select",
      currentValue: this.config.effort ?? "max",
      options: [
        { value: "auto", name: "auto" },
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "max", name: "Max" },
      ],
    });
    return opts;
  }
  get availableCommands(): unknown[] { return []; }

  async setConfig(id: string, value: string | boolean): Promise<SessionConfigOption[]> {
    if (id === "model" && typeof value === "string") this.config.model = value;
    if (id === "thought_level" && typeof value === "string") this.config.effort = value;
    return this.configOptions;
  }

  /** Run one turn: spawn `<cli> -p "<text>" --output-format stream-json
   *  --verbose [--session-id <id>] [--model <m>] [--effort <e>]`, read NDJSON
   *  stdout line by line, translate to StreamChunks. */
  async *runTurn(
    text: string,
    opts: { resume?: unknown; signal?: AbortSignal } = {},
  ): AsyncGenerator<StreamChunk> {
    if (this.closed) {
      yield { type: "error", errors: [{ node: "bridge", message: "CLI bridge is closed", timestamp: Date.now() }] };
      return;
    }

    const { command, args: baseArgs } = resolveSpawnArgv(this.spec);
    const cliArgs = [...(baseArgs ?? [])];
    // -p (print mode) + the prompt as the positional arg.
    cliArgs.push("-p", text);
    cliArgs.push("--output-format", "stream-json", "--verbose");
    // Multi-turn continuation: `--resume <id>` resumes a session in -p mode
    // (claude CLI print.ts: "--resume requires a valid session ID when used
    // with --print"). `--session-id` would CREATE a new session with that ID
    // and fail with "already in use" on the second turn.
    if (this.ccSessionId) cliArgs.push("--resume", this.ccSessionId);
    // Config: model + effort (applied per-turn since each turn is a fresh spawn).
    if (this.config.model) cliArgs.push("--model", this.config.model);
    if (this.config.effort) cliArgs.push("--effort", this.config.effort);
    // -p mode: auto-handle permissions (no interactive interrupt).
    cliArgs.push("--permission-mode", "bypassPermissions");

    const cwd = this.spec.cwd ? this.spec.cwd : getLuckyDir();
    const env = { ...process.env, ...MSYS_ENV, ...this.spec.env };

    const msgId = crypto.randomUUID();
    yield { type: "message_start", id: msgId };

    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(command, cliArgs, {
        shell: false, windowsHide: true, cwd,
        stdio: ["pipe", "pipe", "pipe"], env,
      }) as ChildProcessWithoutNullStreams;
    } catch (e: any) {
      yield { type: "error", errors: [{ node: "bridge", message: `Failed to spawn CLI: ${e?.message ?? e}`, timestamp: Date.now() }] };
      return;
    }
    this.proc = proc;

    const onAbort = (): void => { try { proc.kill("SIGTERM"); } catch { /* already exited */ } };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    let buffer = "";
    let turnText = "";
    let stderr = "";
    let sawResult = false;
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });

    const emitLine = (line: string): Generator<StreamChunk> =>
      this.translateLine(line);

    try {
      for await (const chunk of proc.stdout) {
        buffer += chunk.toString();
        const nl = buffer.lastIndexOf("\n");
        if (nl === -1) continue;
        const complete = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        for (const line of complete.split("\n")) {
          if (!line.trim()) continue;
          for (const c of emitLine(line)) {
            if (typeof c !== "string" && c.type === "usage") sawResult = true;
            if (typeof c === "string") { turnText += c; yield c; continue; }
            if (c.type === "token") turnText += c.content;
            yield c;
          }
        }
      }
      // Flush any remaining buffered data.
      if (buffer.trim()) {
        for (const c of emitLine(buffer)) {
          if (typeof c !== "string" && c.type === "usage") sawResult = true;
          if (typeof c === "string") { turnText += c; yield c; continue; }
          if (c.type === "token") turnText += c.content;
          yield c;
        }
      }
      // The process exited without a `result` event — surface the failure
      // (stderr carries Claude Code's diagnostics).
      if (!sawResult && turnText.length === 0 && stderr.trim()) {
        yield { type: "error", errors: [{ node: "bridge", message: stderr.trim(), timestamp: Date.now() }] };
      }
    } catch (e: any) {
      yield { type: "error", errors: [{ node: "bridge", message: e?.message ?? String(e), timestamp: Date.now() }] };
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
      this.proc = null;
    }

    // Persist the transcript row (same shape as CliAcpSession.flushTranscript).
    try {
      const { appendAcpMessage } = await import("./transcript.js");
      await appendAcpMessage(this.sessionId, {
        id: msgId, role: "assistant",
        content: turnText || "(no text)",
        tokenCount: 0, createdAt: Date.now(),
      });
    } catch { /* best-effort */ }
  }

  /** Translate one NDJSON line (a Claude Code stream-json event) to zero or
   *  more StreamChunks. */
  private *translateLine(line: string): Generator<StreamChunk> {
    let evt: any;
    try { evt = JSON.parse(line); } catch { return; }

    switch (evt.type) {
      case "system": {
        if (evt.subtype === "init") {
          this.ccModel = evt.model ?? null;
          if (evt.session_id) this.ccSessionId = evt.session_id;
          this.handshake = {
            protocolVersion: "1",
            agentInfo: { name: "claude-code", version: evt.claude_code_version },
            authMethods: [],
            models: evt.model ? [evt.model] : [],
          };
        }
        break;
      }
      case "assistant": {
        const content = evt.message?.content;
        if (!Array.isArray(content)) break;
        for (const block of content) {
          if (block.type === "text" && block.text) {
            yield block.text;
          } else if (block.type === "tool_use") {
            yield {
              type: "tool_start",
              name: block.name ?? "tool",
              toolCallId: block.id ?? crypto.randomUUID(),
              input: block.input,
              argsText: typeof block.input === "string" ? block.input : JSON.stringify(block.input ?? {}),
            };
          } else if (block.type === "thinking" && block.thinking) {
            yield { type: "thinking", content: block.thinking };
          }
        }
        break;
      }
      case "user": {
        // tool_result comes back as a "user" message in stream-json.
        const content = evt.message?.content;
        if (!Array.isArray(content)) break;
        for (const block of content) {
          if (block.type === "tool_result") {
            const output = typeof block.content === "string"
              ? block.content
              : Array.isArray(block.content)
                ? block.content.map((c: any) => c.text ?? "").join("")
                : JSON.stringify(block.content ?? "");
            yield {
              type: "tool_end",
              name: "tool",
              toolCallId: block.tool_use_id,
              output,
            };
          }
        }
        break;
      }
      case "result": {
        if (evt.session_id) this.ccSessionId = evt.session_id;
        const u = evt.usage ?? {};
        const used = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
        const modelUsage = evt.modelUsage as Record<string, { contextWindow?: number }> | undefined;
        const size = modelUsage ? Object.values(modelUsage)[0]?.contextWindow ?? 0 : 0;
        this._usage = { used, size };
        const cost = evt.total_cost_usd != null
          ? { currency: "USD", amount: evt.total_cost_usd }
          : null;
        yield { type: "usage", used, size, cost };
        // The result event is the terminal event for this turn.
        break;
      }
    }
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.proc) {
      try { this.proc.kill("SIGTERM"); } catch { /* already exited */ }
      this.proc = null;
    }
    log.info({ sessionId: this.sessionId }, "bridge session disposed");
  }
}
