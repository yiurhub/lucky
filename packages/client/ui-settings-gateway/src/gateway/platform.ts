// Platform presentation metadata — display label + official brand mark per
// platform, shared by the connection list, config editor, log viewer and
// chart axis. Vector marks are verbatim official/brand-set SVGs carrying
// their own brand fill; feishu is the official-site .ico (no obtainable vector).
// Runtime-registered adapters fall back to the neutral plat-generic plug.
import type { IconName } from '@lucky/ui-primitives'
import qqbotSvg from '@lucky/ui-settings-gateway/assets/platforms/qqbot.svg'
import weixinSvg from '@lucky/ui-settings-gateway/assets/platforms/weixin.svg'
import wecomSvg from '@lucky/ui-settings-gateway/assets/platforms/wecom.svg'
import feishuIco from '@lucky/ui-settings-gateway/assets/platforms/feishu.ico'
import dingtalkSvg from '@lucky/ui-settings-gateway/assets/platforms/dingtalk.svg'
import discordSvg from '@lucky/ui-settings-gateway/assets/platforms/discord.svg'
import telegramSvg from '@lucky/ui-settings-gateway/assets/platforms/telegram.svg'
import { t } from '@lucky/ui-settings-gateway/locales.js'

export interface PlatformMeta {
  label: string
  /** Vector brand mark. */
  svg?: string
  /** Full-color raster mark — used when no vector exists. */
  img?: string
  /** Neutral stroke glyph for the non-brand fallbacks. */
  icon?: IconName
}

export const PLATFORM_META: Record<string, PlatformMeta> = {
  qqbot: { get label() { return t('platform.qqbot') }, svg: qqbotSvg },
  weixin: { get label() { return t('platform.weixin') }, svg: weixinSvg },
  wecom: { get label() { return t('platform.wecom') }, svg: wecomSvg },
  feishu: { get label() { return t('platform.feishu') }, img: feishuIco },
  dingtalk: { get label() { return t('platform.dingtalk') }, svg: dingtalkSvg },
  discord: { label: 'Discord', svg: discordSvg },
  telegram: { label: 'Telegram', svg: telegramSvg },
  webhook: { label: 'Webhook', icon: 'plat-webhook' },
}

export const platformMeta = (platform: string): PlatformMeta =>
  PLATFORM_META[platform] ?? { label: platform, icon: 'plat-generic' }

/** Log scopes are `gateway:<platform>` — the platform suffix, or null for
 *  the plugin-level scope. */
export const platformOfScope = (scope: string): string | null => {
  const i = scope.indexOf(':')
  return i >= 0 ? scope.slice(i + 1) : null
}
