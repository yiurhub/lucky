import type { CSSProperties } from 'react'
import { iconSymbolId, type IconGlyph } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork.ts'
import { installIconSprite } from './icon-sprite.js'

/**
 * Icon set used across the lucky renderer.
 *
 * dsh is the icon design authority: every glyph dsh ships is referenced from
 * its icon sprite (`dsw-icon-<glyph>-regular`), so the UI shares dsh's
 * artwork, stroke weights and theme overrides. Only lucky-specific glyphs
 * with no dsh counterpart (brand/platform fallbacks, window-panel controls,
 * tray exit, mouse hint) remain local paths on the same 24×24 grid.
 */
void installIconSprite()

export type IconName = keyof typeof paths | keyof typeof DSH_ICONS

interface Props {
  name: IconName
  /** Pixel size. Default 18. */
  size?: number
  className?: string
  style?: CSSProperties
  'aria-hidden'?: boolean
}

/** dsh's own sprite glyphs (Regular weight, same as dsh's Menu/Button rows). */
const DSH_ICONS = {
  'persona': 'users-outline',
  'robot': 'agents-outline',
  'voice-on': 'speaker-outline',
  'pin': 'pin-outline',
  'settings': 'settings-outline',
  'console': 'window-outline',
  'close': 'close-outline',
  'search': 'search-outline',
  'send': 'send-outline',
  'arrow-up': 'arrow-big-up-outline',
  'arrow-right': 'chevron-right-outline',
  'arrow-left': 'chevron-left-outline',
  'heart': 'like-outline',
  'reset': 'refresh-outline',
  'copy': 'copy-outline',
  'check': 'check-outline',
  'plus': 'plus-outline',
  'file': 'deliver-doc',
  'chevron-down': 'chevron-down-outline',
  'chevron-right': 'chevron-right-outline',
  'alert-triangle': 'warning-triangle-outline',
  'trash': 'trash-outline',
  'folder': 'folder-close',
  'database': 'database-outline',
  'message-square': 'new-chat-outline',
  'nav-general': 'sliders-two-outline',
  'nav-personas': 'users-outline',
  'nav-memory': 'think-outline',
  'nav-sessions': 'new-chat-outline',
  'nav-usage': 'gauge-outline',
  'nav-tools': 'checklist-outline',
  'nav-plugins': 'cordis-plugin-outline',
  'nav-docs': 'deliver-doc',
  'nav-models': 'cube-outline',
  'nav-tts': 'speaker-outline',
  'nav-agents': 'agents-outline',
  'nav-agents-manage': 'users-outline',
  'nav-backend': 'database-outline',
  'nav-about': 'info-outline',
  'nav-skills': 'skill-outline',
  'nav-mcp': 'api-outline',
  'nav-gateway': 'remote-connection-outline',
  'nav-permissions': 'shield-outline',
  'sparkles': 'sparkle',
  'palette': 'personalization-outline',
  'mic': 'microphone-outline',
  'edit': 'edit-outline',
  'eye': 'eye-outline',
  'eye-off': 'eye-off-outline',
  'globe': 'globe-outline',
  'command': 'terminal-outline',
  'arrow-up-right': 'right-up-outline',
  'refresh': 'refresh-outline',
  'plus-circle': 'plus-outline',
  'panel-left': 'panel-left-outline',
  'download': 'download-outline',
  'stop': 'stop-fill',
  'play': 'play-outline',
  'info': 'info-outline',
  'save': 'save-outline',
} as const satisfies Record<string, IconGlyph>

const paths = {
  'voice-off': (
    <>
      <path d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3z" />
      <path d="M16 9l4 6" />
      <path d="M20 9l-4 6" />
    </>
  ),
  'pin-off': (
    <>
      <path d="M12 2.5v6" />
      <path d="M9 8.5h6l-1 5h-4z" />
      <path d="M12 13.5v8" />
      <path d="M4 4l16 16" />
    </>
  ),
  exit: (
    <>
      <path d="M14 3.5h4.5v17H14" />
      <path d="M14 12H3.5" />
      <path d="M7 8.5l-3.5 3.5 3.5 3.5" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14l-4-4 4-4" />
      <path d="M5 10h9a5 5 0 0 1 5 5v3" />
    </>
  ),
  minus: <path d="M5 12h14" />,
  tag: (
    <>
      <path d="M3.5 11.5l8-8H18a2 2 0 0 1 2 2v6.5l-8 8a2 2 0 0 1-2.8 0L3.5 13.3a2 2 0 0 1 0-2.8z" />
      <circle cx="15.5" cy="8.5" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  'mouse-right': (
    <>
      <rect x="6" y="3" width="12" height="18" rx="4" />
      <path d="M12 3 V4.9 M12 7.1 V11" />
      <path d="M7 11 H17" />
      <circle cx="12" cy="6" r="1.1" />
      <path d="M13 10 L13 4 L14 4 A3 3 0 0 1 17 7 L17 10 Z" data-flash fill="currentColor" stroke="none" />
    </>
  ),
  'panel-left-close': (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M9 4.5v15" />
      <path d="M14.5 9.5l-2 2.5 2 2.5" />
    </>
  ),
  'panel-right-close': (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M15 4.5v15" />
      <path d="M9.5 9.5l2 2.5-2 2.5" />
    </>
  ),
  'panel-right': (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M15 4.5v15" />
    </>
  ),
  'hard-drive': (
    <>
      <rect x="3" y="5" width="18" height="6" rx="1.6" />
      <path d="M3 11v6a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6" />
      <circle cx="7" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="11" cy="8" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  'continue-response': (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10.5 8.5v7l5.5-3.5z" fill="currentColor" stroke="none" />
    </>
  ),
  'plat-webhook': (
    <>
      <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" />
      <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-2.9a4 4 0 0 1 2.68-6.86 4.1 4.1 0 0 1 3.85 3.04" />
      <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 3.4 6.11" />
    </>
  ),
  // Unknown / runtime-registered platform — a plug.
  'plat-generic': (
    <>
      <path d="M9 7V3.5" />
      <path d="M15 7V3.5" />
      <path d="M6.5 7h11v3a5.5 5.5 0 0 1-11 0z" />
      <path d="M12 15.5v5" />
    </>
  ),
}

export function Icon({
  name,
  size = 18,
  className,
  style,
  'aria-hidden': ariaHidden = true,
}: Props): React.JSX.Element {
  const glyph = DSH_ICONS[name as keyof typeof DSH_ICONS] as IconGlyph | undefined
  if (glyph !== undefined) {
    const id = iconSymbolId(glyph, 'regular')
    return (
      <svg
        width={size}
        height={size}
        className={className}
        style={style}
        aria-hidden={ariaHidden}
        data-icon={id}
      >
        <use href={`#${id}`} />
      </svg>
    )
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden={ariaHidden}
    >
      {paths[name as keyof typeof paths]}
    </svg>
  )
}
