// Home hero — macOS "character card": a gradient avatar badge with a
// breathing glow, the persona's identity, and the live backend status.
// The hero carries the `.command-card` class
// so the [data-card-style] retune (glass/solid/bordered/minimal) applies.
import { HeartbeatDot } from '@lucky/ui-components/heartbeat-dot.js'
import { Icon } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-general/general-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

export function OverviewHero({
  persona,
  avatar,
  character,
  traits,
  session,
  sessionsTotal,
  personasTotal,
  apiBase,
  apiLive,
  hasModel,
}: {
  persona: string
  /** Saved Live2D head shot — avatar-or-initial, mirrors the personas panel. */
  avatar?: string
  /** Persona's character description — one-line clamp under the name. */
  character?: string
  /** Personality trait chips — shown under the description when present. */
  traits?: string[]
  session: string
  sessionsTotal: number
  personasTotal: number
  apiBase: string
  apiLive: boolean
  /** Missing-model warning badge on the name. */
  hasModel: boolean | null
}): React.JSX.Element {
  const t = useT(NS)
  const shownTraits = Array.isArray(traits) ? traits.slice(0, 3) : []
  return (
    <section className={m('command-card home-hero')}>
      {/* Corner decorations — faint sparkles / bubble, aria-hidden. */}
      <svg className={m('home-hero-deco')} aria-hidden="true" viewBox="0 0 320 160">
        <path className={m('star')} d="M64 12l4.5 11 11 4.5-11 4.5-4.5 11-4.5-11-11-4.5 11-4.5z" />
        <path className={m('star')} d="M116 60l3 7.5 7.5 3-7.5 3-3 7.5-3-7.5-7.5-3 7.5-3z" />
        <circle className="bubble" cx="236" cy="34" r="22" />
        <circle className="dot" cx="276" cy="74" r="4" />
      </svg>

      <span className={m('home-hero-avatar')} aria-hidden="true">
        {avatar ? (
          <img className="persona-avatar-img" src={avatar} alt="" />
        ) : (
          <span>{persona.charAt(0).toUpperCase()}</span>
        )}
        <HeartbeatDot className={m('home-hero-dot')} showTitle={false} />
      </span>

      <div className={m('home-hero-identity')}>
        <span className={m('home-hero-name')}>
          {persona}
          {hasModel === false && persona !== '—' ? (
            <span className={m('home-hero-warn')} title={t('overview.missingModel')}>
              !
            </span>
          ) : null}
        </span>
        {character ? (
          <span className={m('home-hero-character')} title={character}>
            {character}
          </span>
        ) : null}
        <span className={m('home-hero-sub')}>
          {t('overview.sub', { session, sessionsTotal, personasTotal })}
        </span>
        <span className={m('home-hero-foot')}>
          <span className={m(`home-hero-backend${apiLive ? ' is-live' : ''}`)}>
            <Icon name="nav-backend" size={11} />
            {apiBase || t('overview.noBackend')}
          </span>
          {shownTraits.length > 0 ? (
            <span className={m('home-hero-traits')}>
              {shownTraits.map(t => (
                <span key={t} className={m('home-hero-trait')}>
                  {t}
                </span>
              ))}
            </span>
          ) : null}
        </span>
      </div>
    </section>
  )
}
