/** OAuth 2.1 support for MCP servers — port of hermes's
 *  `mcp_oauth_manager.py` + `mcp_oauth.py`.
 *
 *  Implements the `OAuthClientProvider` interface expected by
 *  `@modelcontextprotocol/sdk` (via `@langchain/mcp-adapters`).
 *  Handles the full OAuth flow: RFC 9728 metadata discovery →
 *  dynamic client registration → PKCE → browser authorization →
 *  local callback server → token exchange → disk persistence. */
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { getLuckyDir } from '@/config/index.js';
import logger from '@/utils/logger.js';

const log = logger('mcp-oauth');

const TOKENS_DIR = join(getLuckyDir(), 'mcp-tokens');
const CALLBACK_TIMEOUT_MS = 300_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OAuthClientProvider = any;

interface StoredTokens {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  expires_at?: number;
  scope?: string;
}

interface StoredClientInfo {
  client_id: string;
  client_secret?: string;
  redirect_uris?: string[];
  grant_types?: string[];
  response_types?: string[];
  token_endpoint_auth_method?: string;
}

interface OAuthMetadata {
  token_endpoint?: string;
  authorization_endpoint?: string;
  registration_endpoint?: string;
  response_types_supported?: string[];
  grant_types_supported?: string[];
}

// ── Disk helpers ───────────────────────────────────────────────────

async function ensureTokensDir(): Promise<void> {
  await mkdir(TOKENS_DIR, { recursive: true });
}
function tokensPath(s: string): string {
  return join(TOKENS_DIR, `${s}.json`);
}
function clientPath(s: string): string {
  return join(TOKENS_DIR, `${s}.client.json`);
}
function metaPath(s: string): string {
  return join(TOKENS_DIR, `${s}.meta.json`);
}
function verifierPath(s: string): string {
  return join(TOKENS_DIR, `${s}.verifier.json`);
}

async function readJson<T>(p: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(p, 'utf-8')) as T;
  } catch {
    return undefined;
  }
}
async function writeJson(p: string, d: unknown): Promise<void> {
  await ensureTokensDir();
  const tmp = `${p  }.tmp`;
  await writeFile(tmp, JSON.stringify(d, null, 2));
  const { rename } = await import('node:fs/promises');
  await rename(tmp, p);
}

// ── RFC 9728 + 8414 metadata discovery ─────────────────────────────

async function discoverMetadata(serverUrl: string): Promise<OAuthMetadata> {
  const url = new URL(serverUrl);
  const base = `${url.protocol}//${url.host}`;
  // Try Protected Resource Metadata first (RFC 9728)
  try {
    const prm = await fetch(`${base}/.well-known/oauth-protected-resource`, { signal: AbortSignal.timeout(5000) });
    if (prm.ok) {
      const data = (await prm.json()) as any;
      const asUrl = data.authorization_servers?.[0];
      if (asUrl) {
        const asm = await fetch(`${asUrl}/.well-known/oauth-authorization-server`, {
          signal: AbortSignal.timeout(5000),
        });
        if (asm.ok) return (await asm.json()) as OAuthMetadata;
      }
    }
  } catch {
    /* fall through */
  }
  // Fallback: standard RFC 8414 discovery
  try {
    const r = await fetch(`${base}/.well-known/oauth-authorization-server`, { signal: AbortSignal.timeout(5000) });
    if (r.ok) return (await r.json()) as OAuthMetadata;
  } catch {
    /* fall through */
  }
  return {};
}

// ── Dynamic Client Registration (RFC 7591) ─────────────────────────

async function registerClient(registrationEndpoint: string, metadata: any): Promise<StoredClientInfo> {
  const res = await fetch(registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(metadata),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Client registration failed: ${res.status}`);
  return (await res.json()) as StoredClientInfo;
}

// ── Token exchange ─────────────────────────────────────────────────

async function exchangeCode(
  tokenEndpoint: string,
  code: string,
  codeVerifier: string,
  redirectUri: string,
  clientId: string
): Promise<StoredTokens> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
    client_id: clientId,
  });
  const res = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Token exchange failed: ${res.status} ${err}`);
  }
  return (await res.json()) as StoredTokens;
}

// ── PKCE helpers ───────────────────────────────────────────────────

function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(new Uint8Array(hash));
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

// ── Callback server ────────────────────────────────────────────────

function waitForCallback(port: number): Promise<{ code: string; state: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (url.pathname === '/callback') {
        const code = url.searchParams.get('code');
        const state = url.searchParams.get('state');
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h1>Authorization successful!</h1><p>You can close this window and return to Lucky.</p>');
        server.close();
        if (code && state) resolve({ code, state });
        else reject(new Error('Missing code or state in callback'));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    const timeout = setTimeout(() => {
      server.close();
      reject(new Error('OAuth callback timeout'));
    }, CALLBACK_TIMEOUT_MS);
    server.on('error', (e) => {
      clearTimeout(timeout);
      reject(e);
    });
    server.listen(port, '127.0.0.1', () => log.info({ port }, 'OAuth callback server listening'));
  });
}

// ── Browser open ───────────────────────────────────────────────────

async function openBrowser(url: string): Promise<void> {
  try {
    const { exec } = await import('node:child_process');
    const cmd =
      process.platform === 'win32'
        ? `start "" "${url}"`
        : process.platform === 'darwin'
          ? `open "${url}"`
          : `xdg-open "${url}"`;
    exec(cmd);
  } catch {
    log.warn({ url }, 'Could not open browser');
  }
}

// ── Provider cache ─────────────────────────────────────────────────

const providerCache = new Map<string, OAuthClientProvider>();

/** Build the OAuthClientProvider for a given MCP server. Cached per server. */
export async function buildOAuthProvider(serverName: string, serverUrl: string): Promise<OAuthClientProvider> {
  if (providerCache.has(serverName)) return providerCache.get(serverName)!;

  // Reuse port from previously registered client, or pick a free one.
  const existingClient = await readJson<StoredClientInfo>(clientPath(serverName));
  let callbackPort: number;
  if (existingClient?.redirect_uris?.[0]) {
    try {
      callbackPort = Number(new URL(existingClient.redirect_uris[0]).port);
    } catch {
      callbackPort = await getFreePort();
    }
  } else {
    callbackPort = await getFreePort();
  }
  const redirectUri = `http://127.0.0.1:${callbackPort}/callback`;

  const provider: OAuthClientProvider = {
    get redirectUrl() {
      return redirectUri;
    },

    get clientMetadata() {
      return {
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        client_name: 'Lucky Agent',
      };
    },

    async clientInformation() {
      return await readJson<StoredClientInfo>(clientPath(serverName));
    },

    async saveClientInformation(info: any) {
      await writeJson(clientPath(serverName), info);
      log.info({ server: serverName }, 'Saved OAuth client info');
    },

    async tokens() {
      const stored = await readJson<StoredTokens>(tokensPath(serverName));
      if (!stored) return undefined;
      if (stored.expires_at) {
        stored.expires_in = Math.max(0, Math.floor(stored.expires_at - Date.now() / 1000));
      }
      return stored;
    },

    async saveTokens(tokens: any) {
      const toStore: StoredTokens = { ...tokens };
      if (toStore.expires_in) {
        toStore.expires_at = Math.floor(Date.now() / 1000) + toStore.expires_in;
      }
      await writeJson(tokensPath(serverName), toStore);
      log.info({ server: serverName }, 'Saved OAuth tokens');
    },

    /** Opens browser + starts callback server + exchanges code for tokens.
     *  This runs the FULL OAuth flow inline because `@langchain/mcp-adapters`
     *  doesn't support the SDK's `finishAuth` two-step pattern. */
    async redirectToAuthorization(authorizationUrl: URL) {
      log.info({ server: serverName, url: authorizationUrl.toString() }, 'OAuth authorization starting');
      console.log(`\n  OAuth authorization required for "${serverName}":`);
      console.log(`  Opening browser: ${authorizationUrl}\n`);

      // Discover OAuth metadata for token exchange
      const metadata = await discoverMetadata(serverUrl);
      if (!metadata.token_endpoint) throw new Error('Cannot discover OAuth token endpoint');

      // Generate PKCE
      const codeVerifier = generateCodeVerifier();
      const codeChallenge = await generateCodeChallenge(codeVerifier);
      await writeJson(verifierPath(serverName), { verifier: codeVerifier });

      // Build authorization URL with PKCE
      const clientInfo = await readJson<StoredClientInfo>(clientPath(serverName));
      if (!clientInfo?.client_id) throw new Error('No registered OAuth client');
      const state = generateState();
      const authUrl = new URL(metadata.authorization_endpoint!);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', clientInfo.client_id);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('scope', 'read write');

      // Open browser + wait for callback
      await openBrowser(authUrl.toString());
      const { code } = await waitForCallback(callbackPort);

      // Exchange code for tokens
      const tokens = await exchangeCode(metadata.token_endpoint, code, codeVerifier, redirectUri, clientInfo.client_id);
      const toStore: StoredTokens = { ...tokens };
      if (toStore.expires_in) {
        toStore.expires_at = Math.floor(Date.now() / 1000) + toStore.expires_in;
      }
      await writeJson(tokensPath(serverName), toStore);
      // Save metadata for future refreshes
      await writeJson(metaPath(serverName), metadata);
      log.info({ server: serverName }, 'OAuth authorization complete — tokens saved');
      console.log(`  ✓ "${serverName}" authorized successfully.\n`);
    },

    async saveCodeVerifier(verifier: string) {
      await writeJson(verifierPath(serverName), { verifier });
    },

    async codeVerifier() {
      const data = await readJson<{ verifier: string }>(verifierPath(serverName));
      if (!data?.verifier) throw new Error('PKCE code verifier not found');
      return data.verifier;
    },
  };

  providerCache.set(serverName, provider);
  return provider;
}

/** Check if we have valid (non-expired) tokens for a server. */
export async function hasValidTokens(serverName: string): Promise<boolean> {
  const tokens = await readJson<StoredTokens>(tokensPath(serverName));
  if (!tokens?.access_token) return false;
  if (tokens.expires_at && tokens.expires_at < Date.now() / 1000) return !!tokens.refresh_token;
  return true;
}

/** Current access token for a server, when stored and unexpired — mount-time
 *  Authorization header translation for streamable-http servers (the dsh
 *  mcp-client carries auth as static headers, not an OAuth client). */
export async function readAccessToken(serverName: string): Promise<string | undefined> {
  if (!(await hasValidTokens(serverName))) return undefined;
  const stored = await readJson<StoredTokens>(tokensPath(serverName));
  return stored?.access_token;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}
