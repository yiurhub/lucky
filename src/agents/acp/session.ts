/** CliAcpSession — the protocol half of the ACP CLI proxy. Wraps one live CLI
 *  agent process + the ACP SDK `client()` connection into a long-lived,
 *  session-scoped object that streams `StreamChunk`s for each turn and bridges
 *  ACP permission requests onto the backend's interrupt contract.
 *
 *  Design notes:
 *  - The SDK's `connectWith` op stays pending for the process lifetime; the
 *    ClientContext + session handle are captured inside it.
 *  - Instead of the SDK's `ActiveSession` queue (whose `nextUpdate()` can't be
 *    interrupted by a permission request), a single event queue is fed by BOTH
 *    the `session/update` and `session/request_permission` client handlers, and
 *    the prompt's terminal response pushes a `stop`. The turn loop pulls from
 *    that queue — no dangling-read race, and a permission request surfaces as
 *    just another event the loop can act on.
 *  - A permission request blocks the agent until its response resolves; the
 *    frontend's resume POST resolves it via `pendingPermissions`. */

import { Writable, Readable } from "node:stream";
import { client, ndJsonStream, methods, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type {
  ClientContext,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import { getOrSpawn, kill } from "@/agents/cc-cli/process-registry.js";
import type { CliSpawnSpec } from "@/agents/cc-cli/spawn.js";
import type { StreamChunk } from "@/agents/coordinator/types.js";
import { Translator } from "./translate.js";
import { buildApprovalEntry, mapVerdictToOutcome, type PendingPermission } from "./permissions.js";
import { appendAcpMessage } from "./transcript.js";
import logger from "@/utils/logger.js";

const log = logger("acp");
/** How long to wait for the ACP initialize + session/new handshake before
 *  declaring the CLI agent unreachable. */
const HANDSHAKE_TIMEOUT_MS = 15_000;

type TurnEvent =
  | { kind: "update"; update: SessionUpdate }
  | { kind: "permission"; entry: PendingPermission }
  | { kind: "stop" }
  | { kind: "error"; error: unknown };

/** Minimal async FIFO — `next()` resolves with the next pushed item. */
class EventQueue<T> {
  private items: T[] = [];
  private waiters: Array<(v: T) => void> = [];
  push(item: T): void {
    const w = this.waiters.shift();
    if (w) w(item);
    else this.items.push(item);
  }
  next(): Promise<T> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise((resolve) => this.waiters.push(resolve));
  }
}

export interface CliHandshake {
  protocolVersion: string;
  agentInfo?: { name?: string; version?: string } | null;
  authMethods?: string[];
  modes?: string[];
  models?: string[];
}

export class CliAcpSession {
  readonly sessionId: string;
  readonly spec: CliSpawnSpec;
  private ctx: ClientContext | null = null;
  private acpSessionId: string | null = null;
  private events = new EventQueue<TurnEvent>();
  private translator = new Translator();
  private pendingPermissions = new Map<string, PendingPermission>();
  private readyResolve!: () => void;
  private readyReject!: (e: Error) => void;
  private readonly ready = new Promise<void>((res, rej) => { this.readyResolve = res; this.readyReject = rej; });
  private disposeResolve!: () => void;
  private readonly disposed = new Promise<void>((resolve) => { this.disposeResolve = resolve; });
  /** True once disposed — a closed session can't run further turns. */
  closed = false;
  private currentMessageId: string | null = null;
  /** Per-turn accumulated assistant output for the transcript. */
  private turnText = "";
  private turnUsageAtStart = 0;
  /** Set when the turn parked on an interrupt — the assistant row is deferred
   *  to the resume (which continues `turnText`) instead of being split into
   *  two rows around the approval. */
  private turnInterrupted = false;
  handshake: CliHandshake | null = null;
  /** Cumulative usage from the CLI's own usage_update events. */
  get usage(): { used: number; size: number } { return this.translator.usage; }
  get modelInfo() { return this.translator.model; }

  constructor(sessionId: string, spec: CliSpawnSpec) {
    this.sessionId = sessionId;
    this.spec = spec;
    void this.connect();
  }

  /** Establish the ACP connection + session in the background. Resolves once
   *  the handshake is complete; rejects on spawn/init failure or timeout. */
  private async connect(): Promise<void> {
    try {
      const proc = getOrSpawn(this.sessionId, this.spec);
      const app = client({ name: "lucky" })
        .onNotification(methods.client.session.update, (ctx) => {
          this.events.push({ kind: "update", update: (ctx.params as { update: SessionUpdate }).update });
        })
        .onRequest(methods.client.session.requestPermission, (ctx) =>
          this.handlePermission(ctx.params as RequestPermissionRequest),
        );

      const input = Writable.toWeb(proc.child.stdin) as WritableStream<Uint8Array>;
      const output = Readable.toWeb(proc.child.stdout) as ReadableStream<Uint8Array>;

      await app.connectWith(ndJsonStream(input, output), async (ctx) => {
        this.ctx = ctx;
        const init = await ctx.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: "lucky", version: "0.1.0" },
        });
        this.handshake = {
          protocolVersion: String(init.protocolVersion),
          agentInfo: init.agentInfo ?? null,
          authMethods: (init.authMethods ?? []).map((a) => (a as { id?: string }).id ?? "auth"),
        };
        const cwd = this.spec.cwd ?? process.cwd();
        // `mcpServers`/`additionalDirectories` are required (may be empty) by
        // the ACP schema — omitting them fails agent-side validation.
        const sessionResp = await ctx.request(methods.agent.session.new, { cwd, mcpServers: [] }) as {
          sessionId: string;
          modes?: { availableModes?: string[] } | null;
          configOptions?: Array<{ id: string; type?: string; currentValue?: string; options?: Array<{ value: string }> }> | null;
        };
        this.acpSessionId = sessionResp.sessionId;
        if (sessionResp.modes) {
          this.translator.model.availableModes = sessionResp.modes.availableModes ?? this.translator.model.availableModes;
        }
        for (const opt of sessionResp.configOptions ?? []) {
          if (opt.id === "model" && opt.type === "select" && opt.currentValue) this.translator.model.model = opt.currentValue;
          if (opt.id === "model" && opt.options) {
            this.translator.model.availableModels = opt.options.map((o) => o.value);
          }
        }
        this.readyResolve();
        await this.disposed;
      });
      // connectWith resolves when the stream closes — either because we
      // disposed (closed already true) or the child exited on its own. Mark a
      // premature exit so the next turn spawns a fresh process.
      if (!this.closed) {
        this.closed = true;
        this.readyReject(new Error("CLI agent process exited"));
      }
    } catch (e: any) {
      if (!this.closed) this.readyReject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  /** Await the handshake with a timeout. */
  async waitReady(): Promise<void> {
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("ACP handshake timed out")), HANDSHAKE_TIMEOUT_MS);
    });
    await Promise.race([this.ready, timeout]);
  }

  private async handlePermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const entry = buildApprovalEntry(params);
    const response = new Promise<RequestPermissionResponse>((resolve) => { entry.resolve = resolve; });
    this.events.push({ kind: "permission", entry });
    return response;
  }

  /** Run one turn as a StreamChunk generator. `resume` re-enters a paused turn
   *  (resolves pending permissions, no new prompt); otherwise fires a fresh
   *  `session/prompt`. Writes the transcript at turn end. */
  async *runTurn(
    text: string,
    opts: { resume?: { behavior?: "allow" | "deny"; option?: string; feedback?: string }; signal?: AbortSignal } = {},
  ): AsyncGenerator<StreamChunk> {
    await this.waitReady();
    if (this.closed || !this.ctx || !this.acpSessionId) {
      yield { type: "error", errors: [{ node: "acp", message: "CLI agent is closed", timestamp: Date.now() }] };
      return;
    }

    const onAbort = (): void => {
      void this.ctx?.notify(methods.agent.session.cancel, { sessionId: this.acpSessionId! }).catch(() => {});
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      this.turnInterrupted = false;
      const isResume = !!opts.resume;
      if (isResume) {
        const perms = [...this.pendingPermissions.values()];
        this.pendingPermissions.clear();
        for (const p of perms) p.resolve(mapVerdictToOutcome(p, opts.resume));
      } else {
        this.turnText = "";
        this.turnUsageAtStart = this.translator.usage.used;
        const msgId = crypto.randomUUID();
        yield { type: "message_start", id: msgId };
        this.currentMessageId = msgId;
        void this.ctx.request(methods.agent.session.prompt, {
          sessionId: this.acpSessionId,
          prompt: [{ type: "text", text }],
        }).then(
          () => this.events.push({ kind: "stop" }),
          (e) => this.events.push({ kind: "error", error: e }),
        );
      }

      for (;;) {
        const ev = await this.events.next();
        if (ev.kind === "stop") break;
        if (ev.kind === "error") {
          yield { type: "error", errors: [{ node: "acp", message: errText(ev.error), timestamp: Date.now() }] };
          break;
        }
        if (ev.kind === "permission") {
          this.pendingPermissions.set(ev.entry.toolCallId, ev.entry);
          yield {
            type: "interrupt",
            approvals: [{
              toolCallId: ev.entry.toolCallId,
              toolName: ev.entry.toolName,
              args: ev.entry.args,
              riskLevel: ev.entry.riskLevel,
              reason: ev.entry.reason,
              canAlwaysAllow: ev.entry.canAlwaysAllow,
            }],
          };
          // Park the turn: persist the user row now (durable), defer the
          // assistant row to the resume so pre/post-approval text stays one row.
          this.turnInterrupted = true;
          break;
        }
        for (const chunk of this.translator.translate(ev.update)) {
          if (typeof chunk === "string") { this.turnText += chunk; yield chunk; continue; }
          if (chunk.type === "token") this.turnText += chunk.content;
          yield chunk;
        }
      }
      await this.flushTranscript(isResume ? null : text);
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }

  /** Persist the turn's user + assistant rows to the ACP transcript. The
   *  assistant row is written only on completion — an interrupted turn keeps
   *  `turnText` for the resume so the reply stays one row around the approval. */
  private async flushTranscript(userText: string | null): Promise<void> {
    try {
      if (userText !== null) {
        await appendAcpMessage(this.sessionId, {
          id: crypto.randomUUID(),
          role: "user",
          content: userText,
          tokenCount: 0,
          createdAt: Date.now(),
        });
      }
      if (this.turnInterrupted) return;
      const id = this.currentMessageId ?? crypto.randomUUID();
      const usageUsed = this.translator.usage.used;
      const delta = Math.max(0, usageUsed - this.turnUsageAtStart);
      await appendAcpMessage(this.sessionId, {
        id,
        role: "assistant",
        content: this.turnText || "(no text)",
        tokenCount: 0,
        usageTokens: delta || undefined,
        inputTokens: usageUsed || undefined,
        createdAt: Date.now(),
      });
    } catch (e: any) {
      log.warn({ sessionId: this.sessionId, err: e?.message }, "acp transcript write failed");
    }
  }

  /** Tear down: close the ACP session, end the connection, kill the process. */
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ctx && this.acpSessionId) {
      void this.ctx.request(methods.agent.session.close, { sessionId: this.acpSessionId }).catch(() => {});
      void this.ctx.request(methods.agent.session.delete, { sessionId: this.acpSessionId }).catch(() => {});
    }
    this.disposeResolve();
    kill(this.sessionId);
    this.readyReject(new Error("CLI agent closed"));
    log.info({ sessionId: this.sessionId }, "acp session disposed");
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
