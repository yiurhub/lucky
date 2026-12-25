// Platform presentation metadata — display label + official brand mark per
// platform, shared by the connection list, config editor, log viewer and
// chart axis. Vector marks are verbatim official/brand-set SVGs (sources in
// BRAND_SOURCES) carrying their own brand fill; feishu is the official-site
// .ico (no obtainable vector).
// Runtime-registered adapters fall back to the neutral plat-generic plug.
import type { IconName } from '@lucky/ui-primitives'
import qqbotSvg from '@lucky/ui-settings-gateway/assets/platforms/qqbot.svg'
import weixinSvg from '@lucky/ui-settings-gateway/assets/platforms/weixin.svg'
import wecomSvg from '@lucky/ui-settings-gateway/assets/platforms/wecom.svg'
import feishuIco from '@lucky/ui-settings-gateway/assets/platforms/feishu.ico'
import dingtalkSvg from '@lucky/ui-settings-gateway/assets/platforms/dingtalk.svg'
import discordSvg from '@lucky/ui-settings-gateway/assets/platforms/discord.svg'
import telegramSvg from '@lucky/ui-settings-gateway/assets/platforms/telegram.svg'

export interface PlatformMeta {
  label: string
  /** Vector brand mark. */
  svg?: string
  /** Full-color raster mark — used when no vector exists. */
  img?: string
  /** Neutral stroke glyph for the non-brand fallbacks. */
  icon?: IconName
}

/** Where every mark came from — user-mandated official assets, no hand-drawn
 *  paths. Webhook has no brand; the neutral glyph stays. */
export const BRAND_SOURCES: Record<string, string> = {
  qqbot: 'https://cdn.simpleicons.org/qq (Simple Icons "QQ", CC0)',
  weixin: 'https://cdn.simpleicons.org/wechat (Simple Icons "WeChat", CC0)',
  telegram: 'https://cdn.simpleicons.org/telegram (Simple Icons, CC0)',
  discord: 'https://cdn.simpleicons.org/discord (Simple Icons, CC0)',
  wecom:
    'https://api.iconify.design/tdesign/logo-wecom-filled.svg (Tencent TDesign icon set); fill #0082EF from work.weixin.qq.com',
  dingtalk:
    'https://api.iconify.design/ant-design/dingtalk.svg (Ant Design icon set, MIT); fill #1EBAFD from the dingtalk.com wordmark',
  feishu: 'https://www.feishu.cn/favicon.ico (official site asset)',
}

export const PLATFORM_META: Record<string, PlatformMeta> = {
  qqbot: { label: 'QQ 机器人', svg: qqbotSvg },
  weixin: { label: '微信', svg: weixinSvg },
  wecom: { label: '企业微信', svg: wecomSvg },
  feishu: { label: '飞书', img: feishuIco },
  dingtalk: { label: '钉钉', svg: dingtalkSvg },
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
