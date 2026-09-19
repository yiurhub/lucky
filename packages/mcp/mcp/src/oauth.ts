import { errorMessage } from '@lucky/util-core/errors.js'
/** OAuth 2.1 support for MCP servers — port of hermes's
 *  `mcp_oauth_manager.py` + `mcp_oauth.py`.
 *
 *  Implements the `OAuthClientProvider` interface that
 *  `@modelcontextprotocol/sdk`'s `auth()` drives.
 *  Handles the full OAuth flow: RFC 9728 metadata discovery →
 *  dynamic client registration → PKCE → browser authorization →
 *  local callback server → token exchange → disk persistence. */
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { getLuckyDir } from '@lucky/home-paths'
import { atomicWriteJson } from '@lucky/settings/engine.js'
import logger from '@lucky/util-core/logger.js'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'

const log = logger('mcp-oauth')

const TOKENS_DIR = join(getLuckyDir(), 'mcp-tokens')
const CALLBACK_TIMEOUT_MS = 300_000

interface StoredTokens {
  access_token: string
  refresh_token?: string
  token_type?: string
  expires_in?: number
  expires_at?: number
  scope?: string
}

interface StoredClientInfo {
  client_id: string
  client_secret?: string
  redirect_uris?: string[]
  grant_types?: string[]
  response_types?: string[]
  token_endpoint_auth_method?: string
}

interface OAuthMetadata {
  token_endpoint?: string
  authorization_endpoint?: string
  registration_endpoint?: string
  response_types_supported?: string[]
  grant_types_supported?: string[]
}

// ── Disk helpers ───────────────────────────────────────────────────

async function ensureTokensDir(): Promise<void> {
  await mkdir(TOKENS_DIR, { recursive: true })
}
function tokensPath(s: string): string {
  return join(TOKENS_DIR, `${s}.json`)
}
function clientPath(s: string): string {
  return join(TOKENS_DIR, `${s}.client.json`)
}
function metaPath(s: string): string {
  return join(TOKENS_DIR, `${s}.meta.json`)
}
function verifierPath(s: string): string {
  return join(TOKENS_DIR, `${s}.verifier.json`)
}

async function readJson<T>(p: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(p, 'utf-8')) as T
  } catch {
    return undefined
  }
}
/** Ride the shared atomic writer: Windows intermittently EPERMs a rename while
 *  the destination is held open (AV/indexer) and that helper retries it. */
async function writeJson(p: string, d: unknown): Promise<void> {
  await ensureTokensDir()
  atomicWriteJson(p, d)
}

// ── RFC 9728 + 8414 metadata discovery ─────────────────────────────

async function discoverMetadata(serverUrl: string): Promise<OAuthMetadata> {
  const url = new URL(serverUrl)
  const base = `${url.protocol}//${url.host}`
  // Try Protected Resource Metadata first (RFC 9728)
  try {
    const prm = await fetch(`${base}/.well-known/oauth-protected-resource`, { signal: AbortSignal.timeout(5000) })
    if (prm.ok) {
      const data = (await prm.json()) as { authorization_servers?: string[] }
      const asUrl = data.authorization_servers?.[0]
      if (asUrl) {
        const asm = await fetch(`${asUrl}/.well-known/oauth-authorization-server`, {
          signal: AbortSignal.timeout(5000),
        })
        if (asm.ok) return (await asm.json()) as OAuthMetadata
      }
    }
  } catch {
    /* fall through */
  }
  // Fallback: standard RFC 8414 discovery
  try {
    const r = await fetch(`${base}/.well-known/oauth-authorization-server`, { signal: AbortSignal.timeout(5000) })
    if (r.ok) return (await r.json()) as OAuthMetadata
  } catch {
    /* fall through */
  }
  return {}
}

// ── Token requests ─────────────────────────────────────────────────

/** POST one grant to the token endpoint — the shared request path for the
 *  code exchange and the refresh grant, so both present the client the same
 *  way. The endpoint's own description rides the error: a rejected grant is
 *  the only signal that a stored credential is dead. */
async function postToken(
  tokenEndpoint: string,
  grant: Record<string, string>,
  clientId: string,
): Promise<StoredTokens> {
  const body = new URLSearchParams({ ...grant, client_id: clientId })
  const res = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Token request failed: ${res.status} ${err}`)
  }
  return (await res.json()) as StoredTokens
}

/** Persist a token record, stamping the absolute expiry the readers compare
 *  against. A reply carrying no `expires_in` leaves the expiry unset, so the
 *  record reads as non-expiring rather than as instantly stale. */
async function storeTokens(serverName: string, tokens: StoredTokens): Promise<void> {
  const toStore: StoredTokens = { ...tokens }
  if (toStore.expires_in) {
    toStore.expires_at = Math.floor(Date.now() / 1000) + toStore.expires_in
  }
  await writeJson(tokensPath(serverName), toStore)
}

// ── PKCE helpers ───────────────────────────────────────────────────

function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return base64UrlEncode(bytes)
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return base64UrlEncode(new Uint8Array(hash))
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function generateState(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return base64UrlEncode(bytes)
}

// ── Callback server ────────────────────────────────────────────────

/** The listener is in-process, so restarting lucky voids any authorization
 *  in flight — the browser's redirect then lands on a closed port. */
function waitForCallback(port: number): Promise<{ code: string; state: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      if (url.pathname === '/callback') {
        const code = url.searchParams.get('code')
        const state = url.searchParams.get('state')
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end('<h1>Authorization successful!</h1><p>You can close this window and return to Lucky.</p>')
        server.close()
        if (code && state) resolve({ code, state })
        else reject(new Error('Missing code or state in callback'))
      } else {
        res.writeHead(404)
        res.end()
      }
    })
    const timeout = setTimeout(() => {
      server.close()
      reject(new Error('OAuth callback timeout'))
    }, CALLBACK_TIMEOUT_MS)
    server.on('error', (e) => {
      clearTimeout(timeout)
      reject(e)
    })
    server.listen(port, '127.0.0.1', () => { log.info({ port }, 'OAuth callback server listening') })
  })
}

// ── Browser open ───────────────────────────────────────────────────

async function openBrowser(url: string): Promise<void> {
  try {
    const { exec } = await import('node:child_process')
    const cmd =
      process.platform === 'win32'
        ? `start "" "${url}"`
        : process.platform === 'darwin'
          ? `open "${url}"`
          : `xdg-open "${url}"`
    exec(cmd)
  } catch {
    log.warn({ url }, 'Could not open browser')
  }
}

// ── Provider cache ─────────────────────────────────────────────────

const providerCache = new Map<string, OAuthClientProvider>()

/** Scope → stored files to drop. A token is single-use alongside the PKCE
 *  verifier that minted it; discovery state is the metadata cache a re-auth
 *  rewrites anyway. */
async function dropCredentials(
  serverName: string,
  scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery',
): Promise<void> {
  const files: Record<typeof scope, string[]> = {
    all: [tokensPath(serverName), clientPath(serverName), verifierPath(serverName), metaPath(serverName)],
    tokens: [tokensPath(serverName), verifierPath(serverName)],
    verifier: [verifierPath(serverName)],
    client: [clientPath(serverName)],
    discovery: [metaPath(serverName)],
  }
  await Promise.all(files[scope].map(p => rm(p, { force: true })))
  log.info({ server: serverName, scope }, 'dropped stored OAuth credentials')
}

/** Build the OAuthClientProvider for a given MCP server. Cached per server. */
export async function buildOAuthProvider(serverName: string, serverUrl: string): Promise<OAuthClientProvider> {
  const cached = providerCache.get(serverName)
  if (cached !== undefined) return cached

  // Reuse port from previously registered client, or pick a free one.
  const existingClient = await readJson<StoredClientInfo>(clientPath(serverName))
  let callbackPort: number
  if (existingClient?.redirect_uris?.[0]) {
    try {
      callbackPort = Number(new URL(existingClient.redirect_uris[0]).port)
    } catch {
      callbackPort = await getFreePort()
    }
  } else {
    callbackPort = await getFreePort()
  }
  const redirectUri = `http://127.0.0.1:${callbackPort}/callback`

  const provider: OAuthClientProvider = {
    get redirectUrl() {
      return redirectUri
    },

    get clientMetadata() {
      return {
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        client_name: 'Lucky Agent',
      }
    },

    async clientInformation() {
      return await readJson<StoredClientInfo>(clientPath(serverName))
    },

    async saveClientInformation(info: OAuthClientInformationMixed) {
      await writeJson(clientPath(serverName), info)
      log.info({ server: serverName }, 'Saved OAuth client info')
    },

    async tokens() {
      const stored = await readJson<StoredTokens>(tokensPath(serverName))
      if (!stored) return undefined
      const expiresIn = stored.expires_at !== undefined
        ? Math.max(0, Math.floor(stored.expires_at - Date.now() / 1000))
        : stored.expires_in
      return {
        access_token: stored.access_token,
        token_type: stored.token_type ?? 'Bearer',
        ...(stored.refresh_token !== undefined ? { refresh_token: stored.refresh_token } : {}),
        ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
      }
    },

    async saveTokens(tokens: OAuthTokens) {
      await storeTokens(serverName, tokens)
      log.info({ server: serverName }, 'Saved OAuth tokens')
    },

    /** The SDK calls this when the server has declared a credential dead —
     *  `invalid_grant` on a refresh, `invalid_client` on a client. Without it
     *  the dead refresh token stays on disk, every later `auth()` retries it,
     *  and the fresh browser authorization it is meant to fall back to never
     *  opens. */
    async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
      await dropCredentials(serverName, scope)
    },

    /** Opens browser + starts callback server + exchanges code for tokens.
     *  The whole round-trip runs inline here instead of the SDK's `finishAuth`
     *  two-step, so `auth()` returns with the tokens already saved. */
    async redirectToAuthorization(authorizationUrl: URL) {
      log.info({ server: serverName, url: authorizationUrl.toString() }, 'OAuth authorization starting')
      console.log(`\n  OAuth authorization required for "${serverName}":`)
      console.log(`  Opening browser: ${authorizationUrl.toString()}\n`)

      // Discover OAuth metadata for token exchange
      const metadata = await discoverMetadata(serverUrl)
      if (!metadata.token_endpoint) throw new Error('Cannot discover OAuth token endpoint')

      // Generate PKCE
      const codeVerifier = generateCodeVerifier()
      const codeChallenge = await generateCodeChallenge(codeVerifier)
      await writeJson(verifierPath(serverName), { verifier: codeVerifier })

      // Build authorization URL with PKCE
      const clientInfo = await readJson<StoredClientInfo>(clientPath(serverName))
      if (!clientInfo?.client_id) throw new Error('No registered OAuth client')
      const state = generateState()
      if (!metadata.authorization_endpoint) throw new Error('Cannot discover OAuth authorization endpoint')
      const authUrl = new URL(metadata.authorization_endpoint)
      authUrl.searchParams.set('response_type', 'code')
      authUrl.searchParams.set('client_id', clientInfo.client_id)
      authUrl.searchParams.set('redirect_uri', redirectUri)
      authUrl.searchParams.set('code_challenge', codeChallenge)
      authUrl.searchParams.set('code_challenge_method', 'S256')
      authUrl.searchParams.set('state', state)
      authUrl.searchParams.set('scope', 'read write')

      // Open browser + wait for callback
      await openBrowser(authUrl.toString())
      const { code } = await waitForCallback(callbackPort)

      // Exchange code for tokens
      const tokens = await postToken(
        metadata.token_endpoint,
        { grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: redirectUri },
        clientInfo.client_id,
      )
      await storeTokens(serverName, tokens)
      // Save metadata for future refreshes
      await writeJson(metaPath(serverName), metadata)
      log.info({ server: serverName }, 'OAuth authorization complete — tokens saved')
      console.log(`  ✓ "${serverName}" authorized successfully.\n`)
    },

    async saveCodeVerifier(verifier: string) {
      await writeJson(verifierPath(serverName), { verifier })
    },

    async codeVerifier() {
      const data = await readJson<{ verifier: string }>(verifierPath(serverName))
      if (!data?.verifier) throw new Error('PKCE code verifier not found')
      return data.verifier
    },
  }

  providerCache.set(serverName, provider)
  return provider
}

/** Live access token for a server, when one can be presented — mount-time
 *  Authorization header translation for streamable-http servers (the dsh
 *  mcp-client carries auth as static headers, not an OAuth client). An
 *  expired token is refreshed in place; `undefined` means the caller must
 *  re-authorize, never a dead token handed over as a live one. */
export async function readAccessToken(serverName: string): Promise<string | undefined> {
  const stored = await readJson<StoredTokens>(tokensPath(serverName))
  if (!stored?.access_token) return undefined
  if (!stored.expires_at || stored.expires_at > Date.now() / 1000) return stored.access_token
  if (!stored.refresh_token) return undefined
  return refreshOnce(serverName, stored.refresh_token)
}

/** Single-flight per server, NOT `withSlot`: that caps request concurrency
 *  process-wide, while the hazard here is one expired token refreshed N times
 *  — providers rate-limit the grant and may invalidate the whole family when a
 *  refresh token is presented twice. Concurrent callers share one request. */
const refreshInFlight = new Map<string, Promise<string | undefined>>()

function refreshOnce(serverName: string, refreshToken: string): Promise<string | undefined> {
  let pending = refreshInFlight.get(serverName)
  if (!pending) {
    pending = refreshTokens(serverName, refreshToken).finally(() => refreshInFlight.delete(serverName))
    refreshInFlight.set(serverName, pending)
  }
  return pending
}

/** Refresh grant against the endpoint the interactive flow stored, then
 *  persist the rotated record. Every failure — endpoint unknown, grant
 *  rejected, network down — answers `undefined`, which the caller reads as a
 *  real needs-auth. The stored record is deliberately left in place: a
 *  provider hiccup must not cost the credential, and the SDK drops it through
 *  {@link dropCredentials} once a re-authorization decides it is dead. */
async function refreshTokens(serverName: string, refreshToken: string): Promise<string | undefined> {
  try {
    const [meta, client] = await Promise.all([
      readJson<OAuthMetadata>(metaPath(serverName)),
      readJson<StoredClientInfo>(clientPath(serverName)),
    ])
    if (!meta?.token_endpoint || !client?.client_id) {
      log.warn({ server: serverName }, 'no stored token endpoint — re-authorization required')
      return undefined
    }
    const tokens = await postToken(
      meta.token_endpoint,
      { grant_type: 'refresh_token', refresh_token: refreshToken },
      client.client_id,
    )
    // A provider that does not rotate the refresh token omits it from the
    // reply — the stored one stays the live credential.
    const toStore: StoredTokens = { ...tokens, refresh_token: tokens.refresh_token ?? refreshToken }
    await storeTokens(serverName, toStore)
    log.info({ server: serverName }, 'OAuth access token refreshed')
    return toStore.access_token
  } catch (e) {
    log.warn(
      { server: serverName, err: errorMessage(e) },
      'OAuth token refresh failed — re-authorization required',
    )
    return undefined
  }
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close(() => { resolve(port) })
    })
    server.on('error', reject)
  })
}
