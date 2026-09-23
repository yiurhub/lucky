// Draft defaults for the gateway config editor — mirrors the plugin's
// defaultPlatformConfig (renderer has no package edge into @lucky/*).
import type { PlatformConfig } from '@lucky/client-runtime/apis/gateway.js'

export function defaultPlatformConfig(platform: string): PlatformConfig {
  return {
    platform,
    enabled: false,
    credentialRefs: {},
    replyToMode: 'first',
    gatewayRestartNotification: false,
    typingIndicator: true,
    autoTts: false,
    sttEnabled: true,
    sttEchoTranscripts: true,
    extra: {},
  }
}

/** Reference name for one instance's secret slot — the same grammar the
 *  plugin's migration mints, so a hand-added instance and a migrated one
 *  address the same credential. */
export const gatewaySecretRef = (instanceId: string, slot: string): string =>
  `LUCKY_GATEWAY_${instanceId}_${slot}`.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()
