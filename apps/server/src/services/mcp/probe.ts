// Remote MCP reachability probe. Speaks the Streamable HTTP handshake by
// hand — one `initialize` POST — instead of pulling the MCP SDK in: the
// probe must stay request-scoped (bounded by an AbortSignal, no persistent
// transport, no session state), which a bare fetch gives for free.

export interface McpProbeResult {
  ok: boolean;
  latencyMs: number;
  /** serverInfo from the initialize result (reachable servers only). */
  serverInfo?: { name?: string; version?: string };
  /** 401/403 — the endpoint is alive but the credentials are missing/bad. */
  needsAuth?: boolean;
  error?: string;
}

const PROBE_TIMEOUT_MS = 15_000;

const INITIALIZE_BODY = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'lucky-probe', version: '1.0.0' },
  },
});

/** Pull the first JSON-RPC message out of a probe reply — plain JSON or an
 *  SSE stream whose `data:` line carries it (both legal under Streamable
 *  HTTP). Returns null when neither shape parses. */
function parseReply(text: string, contentType: string): Record<string, unknown> | null {
  const raw = /text\/event-stream/i.test(contentType)
    ? (/^data:(.*)$/m.exec(text)?.[1] ?? '').trim()
    : text.trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** One initialize round-trip against a remote MCP endpoint. Never throws —
 *  every failure mode (timeout, DNS, HTTP status, bad payload, JSON-RPC
 *  error) resolves into a classified {@link McpProbeResult.error}. */
export async function probeRemoteMcp(url: string, headers: Record<string, string> = {}): Promise<McpProbeResult> {
  const start = Date.now();
  const latency = (): number => Date.now() - start;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        // MCP transports require both media types advertised.
        Accept: 'application/json, text/event-stream',
      },
      body: INITIALIZE_BODY,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch (e) {
    const err = e as Error;
    const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
    return {
      ok: false,
      latencyMs: latency(),
      error: timedOut ? `连接超时（${PROBE_TIMEOUT_MS / 1000}s 无响应）` : `无法连接：${err.message}`,
    };
  }
  if (!res.ok) {
    const wwwAuth = res.headers.get('www-authenticate');
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        latencyMs: latency(),
        needsAuth: true,
        error: `需要认证 — 服务器返回 ${res.status}${wwwAuth ? `（${wwwAuth}）` : ''}。可在 headers 配置 Authorization: Bearer <api_key>，或为该 server 走 OAuth`,
      };
    }
    return { ok: false, latencyMs: latency(), error: `服务器返回 HTTP ${res.status}` };
  }
  const msg = parseReply(await res.text(), res.headers.get('content-type') ?? '');
  if (!msg) return { ok: false, latencyMs: latency(), error: '服务器应答不是有效的 MCP 消息（JSON 或 SSE data）' };
  const rpcError = msg.error as { code?: number; message?: string } | undefined;
  if (rpcError) {
    return { ok: false, latencyMs: latency(), error: `MCP 错误 ${rpcError.code ?? ''}: ${rpcError.message ?? '未知'}` };
  }
  const info = (msg.result as { serverInfo?: { name?: string; version?: string } } | undefined)?.serverInfo;
  return {
    ok: true,
    latencyMs: latency(),
    ...(info ? { serverInfo: { name: info.name, version: info.version } } : {}),
  };
}
