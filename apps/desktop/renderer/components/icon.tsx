import type { CSSProperties } from 'react';

/**
 * Icon set used across the live2d renderer.
 *
 * Style contract:
 *   - 24×24 viewBox, 1.6px stroke, round caps/joins, currentColor.
 *   - All paths are inline SVG, no external sprite — keeps the renderer
 *     build self-contained (pet / settings / ask / flyout windows all import
 *     the same module).
 *   - Strokes use `currentColor` so a single `color` token on the parent
 *     restyles the whole glyph (hover/active states).
 *   - Each entry is a single 24×24 outline at 1.6px stroke so the set reads
 *     as one visual family.
 *   - Adding an icon = add one key to the `paths` map; `IconName` is
 *     derived from the keys, so no separate union to keep in sync.
 */
export type IconName = keyof typeof paths;

interface Props {
  name: IconName;
  /** Pixel size. Default 18 (matches action-icon's <svg>). */
  size?: number;
  className?: string;
  style?: CSSProperties;
  'aria-hidden'?: boolean;
}

const paths = {
  persona: (
    <>
      <circle cx="16.5" cy="8.5" r="2.8" />
      <path d="M12 18c0-2.6 2.3-4.5 4.5-4.5s4.5 1.9 4.5 4.5" />
      <circle cx="8.5" cy="10.5" r="3.2" />
      <path d="M2.5 20.5c0-3.2 2.7-5.5 6-5.5s4.5 1.2 5.8 3.4" />
    </>
  ),
  /* upstream Robot icon — exact @icon-park "robot" outline (Apache-2.0),
     scaled 48 → 24. Used as the CLI/agent card avatar. */
  robot: (
    <>
      <rect x="4.5" y="8.5" width="15" height="13" rx="1" />
      <path d="M16.5 4.5 14 8.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7.5 4.5 10 8.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="17" cy="3.5" r="1" />
      <circle cx="7" cy="3.5" r="1" />
      <rect x="8" y="12" width="8" height="4" rx="2" fill="currentColor" stroke="none" />
      <path d="M4.5 12H2v5h2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M19.5 12H22v5h-2.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  'voice-on': (
    <>
      <path d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3z" />
      <path d="M15.5 9c1.2 1 1.2 5 0 6" />
      <path d="M18 6.5c2.5 2 2.5 9 0 11" />
    </>
  ),
  'voice-off': (
    <>
      <path d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3z" />
      <path d="M16 9l4 6" />
      <path d="M20 9l-4 6" />
    </>
  ),
  pin: (
    <>
      <path d="M12 2.5v6" />
      <path d="M9 8.5h6l-1 5h-4z" />
      <path d="M12 13.5v8" />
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
  settings: (
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  // Console — a desktop computer: monitor with a power LED, stand and
  // base. The console the button opens is the computer's control panel.
  console: (
    <>
      <rect x="3" y="3.5" width="18" height="12.5" rx="1.5" />
      <circle cx="18.8" cy="5.8" r="0.75" fill="currentColor" stroke="none" />
      <path d="M12 16v3.5" />
      <path d="M7.5 20h9" />
    </>
  ),
  exit: (
    <>
      <path d="M14 3.5h4.5v17H14" />
      <path d="M14 12H3.5" />
      <path d="M7 8.5l-3.5 3.5 3.5 3.5" />
    </>
  ),
  close: (
    <>
      <path d="M5.5 5.5l13 13" />
      <path d="M18.5 5.5l-13 13" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  send: (
    <>
      <path d="M3 12l18-8-7 18-3-8z" />
      <path d="M11 14l10-10" />
    </>
  ),
  'arrow-up': (
    <>
      <path d="M12 20V4" />
      <path d="M6 10l6-6 6 6" />
    </>
  ),
  'arrow-right': <path d="M9 5l7 7-7 7" />,
  // Mirror of arrow-right (kept here so the two read as a pair).
  'arrow-left': <path d="M15 5l-7 7 7 7" />,
  // Single arrowhead = undo (one step back). Reset has two arrowheads.
  undo: (
    <>
      <path d="M9 14l-4-4 4-4" />
      <path d="M5 10h9a5 5 0 0 1 5 5v3" />
    </>
  ),
  reset: (
    <>
      <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" />
      <path d="M3 21v-5h5" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  ),
  check: <path d="M5 12l4.5 4.5L19 7" />,
  plus: (
    <>
      <path d="M12 4v16" strokeLinecap="square" />
      <path d="M4 12h16" strokeLinecap="square" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  minus: <path d="M5 12h14" />,
  file: (
    <>
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <path d="M14 3v6h6" />
    </>
  ),
  'chevron-down': <path d="M6 9l6 6 6-6" />,
  'chevron-right': <path d="M9 6l6 6-6 6" />,
  'alert-triangle': (
    <>
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5" />
      <path d="M12 18.5v.5" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18" strokeLinecap="square" />
      <path d="M8 6V4h8v2" />
      <path d="M5 6l1 14h12l1-14" strokeLinejoin="miter" />
      <path d="M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14" />
      <path d="M9 10l6 6" strokeLinecap="square" />
      <path d="M15 10l-6 6" strokeLinecap="square" />
    </>
  ),
  folder: <path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />,
  database: (
    <>
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
      <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
    </>
  ),
  'message-square': (
    <path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z" />
  ),
  'nav-general': (
    <>
      <path d="M4 6h10" />
      <path d="M17 6h3" />
      <circle cx="15.5" cy="6" r="1.6" fill="currentColor" stroke="none" />
      <path d="M4 12h3" />
      <path d="M10 12h10" />
      <circle cx="8.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <path d="M4 18h12" />
      <path d="M19 18h1" />
      <circle cx="17.5" cy="18" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  'nav-personas': (
    <>
      <circle cx="12" cy="9" r="3.4" />
      <path d="M5.5 19.5c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" />
    </>
  ),
  'nav-memory': (
    <>
      <circle cx="6.5" cy="6.5" r="2" />
      <circle cx="17.5" cy="8" r="2" />
      <circle cx="11.5" cy="17.5" r="2" />
      <path d="M8.5 6.9l7-.1" />
      <path d="M16.6 9.8l-3.9 5.9" />
      <path d="M9.7 16.4l-2.4-8" />
    </>
  ),
  'nav-sessions': (
    <>
      <path d="M4 6.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-5l-3 3v-3H6a2 2 0 0 1-2-2z" />
      <path d="M9 13.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-1.5l-2 2v-2H11a2 2 0 0 1-2-2z" />
    </>
  ),
  'nav-usage': (
    <>
      <path d="M4 19h16" />
      <rect x="5.5" y="13" width="3" height="6" rx="0.6" fill="currentColor" stroke="none" opacity="0.85" />
      <rect x="10.5" y="9" width="3" height="10" rx="0.6" fill="currentColor" stroke="none" opacity="0.85" />
      <rect x="15.5" y="5" width="3" height="14" rx="0.6" fill="currentColor" stroke="none" opacity="0.85" />
      <path d="M4 16l5-5 3.5 3 7-7" strokeWidth="1.4" />
    </>
  ),
  'nav-tools': (
    <>
      <path d="M14 4l6 6-3 3-6-6z" />
      <path d="M13.5 7.5 5 16a2.2 2.2 0 0 0 3.1 3.1l8.5-8.5" />
    </>
  ),
  'nav-models': (
    <>
      <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1.4" />
      <rect x="13" y="3.5" width="7.5" height="7.5" rx="1.4" />
      <rect x="3.5" y="13" width="7.5" height="7.5" rx="1.4" />
      <rect x="13" y="13" width="7.5" height="7.5" rx="1.4" />
    </>
  ),
  'nav-tts': (
    <>
      <rect x="3" y="9" width="3" height="6" rx="0.6" />
      <path d="M7.5 9.5l4-3v12l-4-3z" />
      <path d="M14.5 9c1.4 1.2 1.4 4.8 0 6" />
      <path d="M17.5 6.5c2.6 2.2 2.6 8.8 0 11" />
    </>
  ),
  'nav-agents': (
    <>
      <path d="M12 5 5.5 17" strokeLinecap="round" />
      <path d="M12 5 18.5 17" strokeLinecap="round" />
      <path d="M5.5 17 18.5 17" strokeLinecap="round" />
      <circle cx="12" cy="5" r="2.2" />
      <circle cx="5.5" cy="17" r="2.2" />
      <circle cx="18.5" cy="17" r="2.2" />
    </>
  ),
  'nav-agents-manage': (
    <>
      {/* Local CLI agents — a terminal window with a prompt cursor and a
          small antenna spark that reads as "agent". Hand-drawn, not reused. */}
      <rect x="2.5" y="4" width="19" height="16" rx="3" />
      <path d="M6.5 8.5l3 3.25-3 3.25" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 15h5.5" strokeLinecap="round" />
      <path d="M19.4 4.6l.5 1.4 1.4.5-1.4.5-.5 1.4-.5-1.4-1.4-.5 1.4-.5z" fill="currentColor" stroke="none" />
    </>
  ),
  'nav-backend': (
    <>
      <rect x="3.5" y="4.5" width="17" height="5" rx="1.4" />
      <rect x="3.5" y="9.5" width="17" height="5" rx="1.4" />
      <rect x="3.5" y="14.5" width="17" height="5" rx="1.4" />
      <circle cx="7" cy="7" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="7" cy="12" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="7" cy="17" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  'nav-about': (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5" />
      <circle cx="12" cy="8" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  'nav-skills': (
    <>
      <path d="M3 5.5a2 2 0 0 1 2-2h5.5a2 2 0 0 1 2 2V20l-2.5-1.5L7.5 20l-2.5-1.5L2.5 20z" />
      <path d="M21 5.5a2 2 0 0 0-2-2h-5.5a2 2 0 0 0-2 2V20l2.5-1.5L16.5 20l2.5-1.5L21.5 20z" />
      <path d="M7 8h3" />
      <path d="M14 8h3" />
    </>
  ),
  'nav-mcp': (
    <>
      <path d="M9.5 4.5l-5 3v9l5 3" />
      <path d="M14.5 4.5l5 3v9l-5 3" />
      <path d="M9 8l3 4-3 4" />
      <path d="M15 8l-3 4 3 4" />
    </>
  ),
  // Gateway — central hub relay to four satellite nodes. The symmetric
  // hub-and-spoke reads as "message fan-out" (nav-memory's graph is the
  // asymmetric triangle; this is the routing counterpart).
  'nav-gateway': (
    <>
      <circle cx="12" cy="12" r="2.6" />
      <circle cx="5" cy="5" r="1.8" />
      <circle cx="19" cy="5" r="1.8" />
      <circle cx="5" cy="19" r="1.8" />
      <circle cx="19" cy="19" r="1.8" />
      <path d="M6.6 6.6l3.1 3.1" />
      <path d="M17.4 6.6l-3.1 3.1" />
      <path d="M6.6 17.4l3.1-3.1" />
      <path d="M17.4 17.4l-3.1-3.1" />
    </>
  ),
  'nav-permissions': (
    <>
      <path d="M12 3l7 2.8v5.2c0 4.6-3 7.8-7 9.2-4-1.4-7-4.6-7-9.2V5.8z" />
      <path d="M8.8 12l2.1 2.1 4.3-4.3" />
    </>
  ),
  sparkles: (
    <>
      <path d="M11 4l1.2 3.3 3.3 1.2-3.3 1.2L11 13l-1.2-3.3L6.5 8.5l3.3-1.2z" />
      <path d="M17.5 13l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
      <path d="M6 16l.5 1.5 1.5.5-1.5.5L6 20l-.5-1.5L4 18l1.5-.5z" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3a9 9 0 1 0 0 18c1.5 0 1.5-1.6 2.5-1.6s1.5 1.6 3 1.6a3.5 3.5 0 0 0 3.5-3.5C21 11 17 3 12 3z" />
      <circle cx="7.5" cy="11" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="9.5" cy="6.5" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="6.5" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="16.5" cy="11" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" />
      <path d="M12 18v3" />
      <path d="M9 21h6" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4l10.5-10.5a2.6 2.6 0 0 0-3.5-3.5L4.5 16.5z" />
      <path d="M13.5 6.5l3.5 3.5" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.5 12h17" />
      <path d="M12 3a13.5 13.5 0 0 1 0 18" />
      <path d="M12 3a13.5 13.5 0 0 0 0 18" />
    </>
  ),
  tag: (
    <>
      <path d="M3.5 11.5l8-8H18a2 2 0 0 1 2 2v6.5l-8 8a2 2 0 0 1-2.8 0L3.5 13.3a2 2 0 0 1 0-2.8z" />
      <circle cx="15.5" cy="8.5" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  command: (
    <>
      <path d="M9 6a3 3 0 1 0-3 3h3z" />
      <path d="M15 6a3 3 0 1 1 3 3h-3z" />
      <path d="M9 18a3 3 0 1 1-3-3h3z" />
      <path d="M15 18a3 3 0 1 0 3-3h-3z" />
      <path d="M9 6h6v12H9z" />
    </>
  ),
  'arrow-up-right': (
    <>
      <path d="M7 17L17 7" />
      <path d="M8 7h9v9" />
    </>
  ),
  // Single arrowhead = refresh (lighter than reset's double arrow).
  refresh: (
    <>
      <path d="M3.5 12a8.5 8.5 0 0 1 14.5-6L20 8" />
      <path d="M20 3v5h-5" />
      <path d="M20.5 12a8.5 8.5 0 0 1-14.5 6L4 16" />
      <path d="M4 21v-5h5" />
    </>
  ),
  'plus-circle': (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8" />
      <path d="M8 12h8" />
    </>
  ),
  // `data-flash` is the CSS hook for the hover blink on the right button.
  'mouse-right': (
    <>
      <rect x="6" y="3" width="12" height="18" rx="4" />
      <path d="M12 3 V4.9 M12 7.1 V11" />
      <path d="M7 11 H17" />
      <circle cx="12" cy="6" r="1.1" />
      <path d="M13 10 L13 4 L14 4 A3 3 0 0 1 17 7 L17 10 Z" data-flash fill="currentColor" stroke="none" />
    </>
  ),
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="1.6" fill="currentColor" stroke="none" />,
  'panel-left-close': (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M9 4.5v15" />
      <path d="M14.5 9.5l-2 2.5 2 2.5" />
    </>
  ),
  'panel-left': (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M9 4.5v15" />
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
  download: (
    <>
      <path d="M12 4v11" />
      <path d="M7 11l5 5 5-5" />
      <path d="M4 19h16" />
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
  play: <path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" />,
  // Continue Response - a play triangle inside a circle (OWUI ResponseMessage
  // continue icon). Used for the "continue generating" toolbar action.
  'continue-response': (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10.5 8.5v7l5.5-3.5z" fill="currentColor" stroke="none" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5" />
      <circle cx="12" cy="7.8" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  save: (
    <>
      <path d="M5 4.5h11l3 3V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1z" />
      <path d="M8 4.5v4h7v-4" />
      <rect x="8" y="13" width="8" height="6" rx="0.8" />
    </>
  ),
  /* ── Gateway platform marks ────────────────────────────────
     Brand silhouettes redrawn on the shared 24×24 / 1.6px grid —
     hand-simplified outlines, not traced logos, so the family
     reads as one set next to nav-*. Small filled dots stand in
     for brand "eyes" (same recipe as the nav-* dots). */
  'plat-qqbot': (
    <>
      {/* QQ — penguin: round body, curled hands, splayed feet. */}
      <path d="M12 3.5c-2.9 0-4.8 2.2-4.8 5.3 0 1.1.2 2.2.5 3.1-.7 1-1.4 2.4-1.4 3.5 0 .9.5 1.4 1.1 1.4.4 0 .8-.2 1.1-.7.5 1.3 1.8 2.4 3.5 2.4s3-1.1 3.5-2.4c.3.5.7.7 1.1.7.6 0 1.1-.5 1.1-1.4 0-1.1-.7-2.5-1.4-3.5.3-.9.5-2 .5-3.1 0-3.1-1.9-5.3-4.8-5.3z" />
      <path d="M9.7 19.2c-.2.9-.9 1.5-1.8 1.6" />
      <path d="M14.3 19.2c.2.9.9 1.5 1.8 1.6" />
      <circle cx="10.2" cy="7.6" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="13.8" cy="7.6" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  'plat-weixin': (
    <>
      {/* WeChat — big bubble + overlapping small bubble, four eye dots. */}
      <path d="M9.8 4.5C6 4.5 3 7 3 10.1c0 1.8 1 3.3 2.5 4.3L4.9 17.2l2.9-1.6c.6.2 1.3.3 2 .3 3.8 0 6.8-2.6 6.8-5.7C16.6 7 13.6 4.5 9.8 4.5z" />
      <path d="M14.6 9.7c3.3 0 6.4 2.3 6.4 5 0 1.4-.8 2.7-2.2 3.6l.6 2.5-2.5-1.3c-.7.2-1.5.3-2.3.3-3.3 0-6-2.3-6-5s2.7-5.1 6-5.1z" />
      <circle cx="7.4" cy="9.2" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="11.6" cy="9.2" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="12.9" cy="13.6" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="16.3" cy="13.6" r="0.85" fill="currentColor" stroke="none" />
    </>
  ),
  'plat-wecom': (
    <>
      {/* WeCom — square chat bubble with a "W" pulse inside. */}
      <path d="M4.5 7C4.5 5.6 5.6 4.5 7 4.5h10c1.4 0 2.5 1.1 2.5 2.5v7c0 1.4-1.1 2.5-2.5 2.5h-4.6L8 19.5v-3H7c-1.4 0-2.5-1.1-2.5-2.5z" />
      <path d="M8.2 10.4l1.6 2.6 1.6-2.6 1.6 2.6 1.6-2.6" />
    </>
  ),
  'plat-feishu': (
    <>
      {/* Lark — origami bird: wing triangle sweeping into the body. */}
      <path d="M3.5 9.2h6.3L20.5 4.5l-3.6 8.2" />
      <path d="M16.9 12.7c1.6 3.1-.9 6.8-5 6.8-3.6 0-6.7-2.6-7.7-6.2" />
    </>
  ),
  'plat-dingtalk': (
    // DingTalk — scalloped wing, tip down-right, belly closing to the root.
    <path d="M4 6c4.5-1.6 9.6-1.1 15 2-1.8 1.2-3.7 1.8-5.8 1.9 2.6 1.4 4.2 3.3 4.8 5.6-1.7-.8-3.4-1.3-5.2-1.4 1.6 1.5 2.4 3.2 2.4 5.4C8.4 18.7 4 14.6 4 6z" />
  ),
  'plat-discord': (
    <>
      {/* Discord — rounded face, side feet, two eye dots. */}
      <path d="M7.1 6.7C8.6 5.6 10.3 5 12 5s3.4.6 4.9 1.7c1.5 2.9 2 5.9 1.6 9.1-1.4 1.1-3 1.9-4.6 2.2l-.8-1.6c-.4.1-.7.1-1.1.1s-.7 0-1.1-.1l-.8 1.6c-1.6-.3-3.2-1.1-4.6-2.2-.4-3.2.1-6.2 1.6-9.1z" />
      <circle cx="9.7" cy="11.8" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="14.3" cy="11.8" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  'plat-telegram': (
    <>
      {/* Telegram — paper plane with the underside fold. */}
      <path d="M20.5 4.6 3.9 10.9c-.7.3-.6 1.2.1 1.4l4.2 1.3 1.6 5.1c.2.6.9.8 1.3.3l2.3-2.5 4.3 3.2c.5.4 1.3.1 1.4-.5l2.6-13.3c.2-.8-.5-1.5-1.2-1.3z" />
      <path d="m8.2 13.6 9.8-6-6.6 7.3" />
    </>
  ),
  // Webhook — the chain-of-hooks mark (lucide "webhook" outline, ISC).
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
};

export function Icon({
  name,
  size = 18,
  className,
  style,
  'aria-hidden': ariaHidden = true,
}: Props): React.JSX.Element {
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
      {paths[name]}
    </svg>
  );
}
