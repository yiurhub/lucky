/** DeepSeek account usage and route-fact helpers for the dsh provider
 *  adapter. dsh's account service answers platform wallets; its auth service
 *  supplies the deployment origin and key reference of its own routes. */
import { createRequire } from 'node:module'
import type { AgentProviderUsageResult, AgentProviderUsageRow } from '@lucky/agent-contract'

/** dsh release version shared by its packages; Platform client metadata needs
 *  the client build version. */
const DSH_VERSION = (createRequire(import.meta.url)('@deepseek-ai/dsh-llm-pi-ai/package.json') as { version: string }).version

export interface AccountWallet {
  currency: string
  balance: string
}

export type AccountBalanceOutcome =
  | { status: 'ready'; value: readonly AccountWallet[]; bonusWallets: readonly AccountWallet[] }
  | { status: 'failed' }
  | null

export interface DeepSeekAuthCandidate {
  endpoint?: unknown
  reference?: unknown
}

export interface DeepSeekAuthUnresolved {
  readonly kind: 'api-key' | 'account'
  readonly unresolved: 'connection' | 'deployment'
  readonly error: unknown
}

export interface DeepSeekAuth {
  routeKind(route: string | undefined): 'api-key' | 'account' | undefined
  candidates(request: {
    consumer: string
    accepts: readonly ('api-key' | 'account')[]
    billing?: 'auto' | 'api-key' | 'account'
    destination: { path: string }
    apiKeyHeaders?: readonly ('authorization' | 'x-api-key')[]
  }): Array<DeepSeekAuthCandidate | DeepSeekAuthUnresolved>
}

export interface DeepSeekAccount {
  getBalance(client: { version: string; locale: string; timezoneOffsetSeconds: number }): Promise<AccountBalanceOutcome>
}

function walletRows(wallets: readonly AccountWallet[], bonus: boolean): AgentProviderUsageRow[] {
  return wallets.map((wallet) => {
    const amount = Number(wallet.balance)
    return {
      planName: bonus ? `${wallet.currency} 赠送` : wallet.currency,
      remaining: Number.isFinite(amount) ? amount : null,
      total: null,
      used: null,
      unit: wallet.currency,
      isValid: true,
      invalidMessage: null,
      extra: null,
    }
  })
}

/** Map dsh's account balance outcome to the console usage rows. Signed-out
 *  and failed reads stay failures rather than zero. */
export function mapAccountBalance(outcome: AccountBalanceOutcome): AgentProviderUsageResult {
  if (outcome === null) return { success: false, error: 'DeepSeek account is not signed in' }
  if (outcome.status !== 'ready') return { success: false, error: 'Account balance query failed' }
  const data = [...walletRows(outcome.value, false), ...walletRows(outcome.bonusWallets, true)]
  if (data.length === 0) return { success: false, error: 'Account has no wallet balance' }
  return { success: true, data }
}

/** Client identity dsh's account service derives Platform headers from:
 *  installed dsh version, OS locale, and UTC offset in seconds east. */
export function accountClientMetadata(): { version: string; locale: string; timezoneOffsetSeconds: number } {
  return {
    version: DSH_VERSION,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
  }
}

/** Endpoint origin and API-key reference from a dsh auth candidate. */
export function routeFactsFromCandidate(
  candidate: { endpoint?: unknown; reference?: unknown } | undefined,
): { baseUrl?: string; reference?: string } {
  if (candidate === undefined || typeof candidate.endpoint !== 'string') return {}
  try {
    const origin = new URL(candidate.endpoint).origin
    if (origin === 'null') return {}
    return {
      baseUrl: origin,
      ...(typeof candidate.reference === 'string' ? { reference: candidate.reference } : {}),
    }
  } catch {
    return {}
  }
}

/** Route facts a dsh DeepSeek deployment exposes through its auth service.
 *  Only metadata is read: dsh's candidates never touch the credential store. */
export function routeFactsFromAuth(
  auth: DeepSeekAuth | undefined,
  id: string,
): { baseUrl?: string; reference?: string } {
  const kind = auth?.routeKind(id)
  if (auth === undefined || (kind !== 'api-key' && kind !== 'account')) return {}
  try {
    const candidate = auth.candidates({
      consumer: 'lucky-providers',
      accepts: [kind],
      billing: kind,
      destination: { path: '/' },
    }).find((item): item is DeepSeekAuthCandidate => 'endpoint' in item && typeof item.endpoint === 'string')
    return routeFactsFromCandidate(candidate)
  } catch {
    return {}
  }
}
