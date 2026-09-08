// Draft defaults for the gateway config editor — mirrors the plugin's
// defaultPlatformConfig (renderer has no package edge into @lucky/*).
import type { PlatformConfig } from '@renderer/apis/gateway';

export function defaultPlatformConfig(): PlatformConfig {
  return {
    enabled: false,
    replyToMode: 'first',
    gatewayRestartNotification: true,
    typingIndicator: true,
    channelOverrides: {},
    extra: {},
  };
}
