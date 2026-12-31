// Flyout windows — transient menu panels opened from the pet window. Every
// kind shares one surface, width, row geometry, typography, motion and
// keyboard/mouse contract (the shared dsh menu primitives from
// @lucky/ui-primitives/menu.js). They live in their own OS window so the pet's
// 280x360 rect never clips them; the shell fits the window to the measured
// panel and centers it over the pet (clamped to the work area). Only one
// flyout exists at a time, dismissed on blur, Escape or selection.
//
// These windows render WITHOUT a StoresProvider. The shell opens the window;
// seed values and later re-pushes ride the same-origin `lucky:flyout` channel.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useT, type Translate } from '@lucky/client-runtime/i18n.js'
import type { ModelInfo, Persona } from '@lucky/contracts/types.js'
import { Icon, Skeleton, Slider, Toggle } from '@lucky/ui-primitives'
import { MenuItem, MenuPanel, MenuSeparator } from '@lucky/ui-primitives/menu.js'
import { TTS_DEFAULTS } from '@lucky/client-runtime/core/config.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { getSessionId } from '@lucky/client-runtime/apis/base.js'
import { dispatchLive2D, listLive2dModels, live2dModel } from '@lucky/client-runtime/apis/live2d.js'
import { currentPersona, listPersonas } from '@lucky/client-runtime/apis/personas.js'
import { personaHasLive2dModel } from '@lucky/live2d/persona-model.js'
import { getSettings, updateSettings } from '@lucky/client-runtime/stores/index.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { onFlyoutState } from '@lucky/client-runtime/events/flyout-channel.js'
import { requestPersonaBind } from '@lucky/client-runtime/events/persona-channel.js'
import createLog from '@lucky/client-runtime/logging.js'
import { NS } from './locales.js'
import css from './flyout.module.css'

const log = createLog('flyout')

interface DivRef {
  readonly current: HTMLDivElement | null
}

export function FlyoutRoot({ kind }: { kind: string }): React.JSX.Element {
  if (kind === 'personas') return <PersonaFlyout />
  if (kind === 'tts') return <TtsFlyout />
  if (kind === 'models') return <ModelsFlyout />
  return <UnknownFlyout />
}

/** Shared flyout chrome: one dsh menu surface, fixed width and entrance motion. */
function FlyoutShell({
  rootRef,
  label,
  role = 'menu',
  busy = false,
  children,
}: {
  rootRef: DivRef
  label: string
  role?: 'menu' | 'dialog'
  busy?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className={css.root} ref={rootRef}>
      <MenuPanel className={css.panel} role={role} aria-label={label} aria-busy={busy ? true : undefined}>
        <div className={css.viewport}>{children}</div>
      </MenuPanel>
    </div>
  )
}

function FlyoutEmpty({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className={css.empty}>{children}</div>
}

function FlyoutSkeletonRows({ count = 3 }: { count?: number }): React.JSX.Element {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className={css.skeletonRow}>
          <Skeleton width={`${58 + (index % 3) * 11}%`} height={12} delay={index * 50} />
        </div>
      ))}
    </>
  )
}

function FlyoutSection({
  title,
  count,
  children,
}: {
  title: string
  count: number
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className={css.section}>
      <div className={css.sectionHeader}>
        <span>{title}</span>
        <span className={css.sectionCount}>{count}</span>
      </div>
      {children}
    </div>
  )
}

function FlyoutControlRow({
  label,
  value,
  children,
}: {
  label: string
  value?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className={css.controlRow}>
      <span className={css.controlLabel}>{label}</span>
      {value === undefined ? null : <span className={css.controlValue}>{value}</span>}
      <span className={css.controlSlot}>{children}</span>
    </div>
  )
}

function UnknownFlyout(): React.JSX.Element {
  const t = useT(NS)
  const rootRef = useFitWindow()
  useFlyoutKeyboard(rootRef)
  return (
    <FlyoutShell rootRef={rootRef} label={t('unknown.label')}>
      <FlyoutEmpty>{t('unknown.empty')}</FlyoutEmpty>
    </FlyoutShell>
  )
}

/** Report the measured panel box (including the root inset) to the shell; the
 *  first report lets main reveal the window at its final size and position. */
function useFitWindow(): DivRef {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    // Report size only when the geometry actually changes — without this guard
    // every parent state update would round-trip a no-op resize through main.
    let lastW = 0
    let lastH = 0
    const report = (w: number, h: number): void => {
      if (w <= 0 || h <= 0) return
      if (w === lastW && h === lastH) return
      lastW = w
      lastH = h
      void shell?.flyout.resize(w, h)
    }
    const ro = new ResizeObserver(() => {
      report(el.offsetWidth, el.offsetHeight)
    })
    ro.observe(el)
    requestAnimationFrame(() => {
      report(el.offsetWidth, el.offsetHeight)
    })
    return () => { ro.disconnect() }
  }, [])
  return ref
}

/** Escape closes; arrow keys walk menuitem rows while form controls keep their
 *  own arrow behavior. Mirrors the tray menu's keyboard contract. */
function useFlyoutKeyboard(rootRef: DivRef): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void shell?.flyout.close()
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]') != null) return
      const rows = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])
      if (rows.length === 0) return
      const current = rows.indexOf(document.activeElement as HTMLButtonElement)
      let next = 0
      if (e.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % rows.length
      else if (e.key === 'ArrowUp') next = current < 0 ? rows.length - 1 : (current - 1 + rows.length) % rows.length
      else if (e.key === 'End') next = rows.length - 1
      e.preventDefault()
      rows[next]?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [rootRef])
}

function PersonaFlyout(): React.JSX.Element {
  const t = useT(NS)
  const rootRef = useFitWindow()
  const [list, setList] = useState<Persona[]>([])
  const [models, setModels] = useState<ModelInfo[]>([])
  const [currentId, setCurrentId] = useState<string>('')
  const [sessionId, setSessionId] = useState<string>('')
  const [loaded, setLoaded] = useState(false)
  useFlyoutKeyboard(rootRef)

  useEffect(() => {
    let cancelled = false
    /** Opaque read — the cleanup closure flips the flag outside this flow. */
    const isCancelled = (): boolean => cancelled
    void (async () => {
      try {
        const [l, m, sid] = await Promise.all([listPersonas(), listLive2dModels(), getSessionId()])
        if (isCancelled()) return
        const c = await currentPersona(l)
        if (isCancelled()) return
        setList(l)
        setModels(m)
        setCurrentId(c?.id ?? '')
        setSessionId(sid)
      } catch (e) {
        log.warn({ err: e }, 'load failed')
      } finally {
        if (!isCancelled()) setLoaded(true)
      }
    })()

    // Live refresh — the flyout window has no StoresProvider, so it runs its
    // own server-event socket. A persona saved in settings, a binding change,
    // or a model added/removed on disk announces itself there; without this
    // the panel stays stale until reopen.
    const offEvents = connectEvents(
      (event) => {
        if (event !== 'personas.changed' && event !== 'config.changed' && event !== 'live2d.changed') return
        void Promise.all([listPersonas(), listLive2dModels()])
          .then(([l, m]) => {
            if (cancelled) return
            setList(Array.isArray(l) ? l : [])
            setModels(Array.isArray(m) ? m : [])
          })
          .catch(() => undefined)
        void currentPersona()
          .then((c) => {
            if (!isCancelled()) setCurrentId(c?.id ?? '')
          })
          .catch(() => undefined)
      },
      () => undefined,
    )

    return () => {
      cancelled = true
      offEvents()
    }
  }, [])

  // Only personas whose bound (or id-matched) model is installed can drive
  // the Live2D window; the rest are omitted from the picker.
  const available = list.filter(p => personaHasLive2dModel(p, models))

  return (
    <FlyoutShell rootRef={rootRef} label={t('persona.label')} busy={!loaded}>
      {!loaded ? (
        <FlyoutSkeletonRows count={3} />
      ) : available.length === 0 ? (
        <FlyoutEmpty>{t('persona.empty')}</FlyoutEmpty>
      ) : (
        available.map(p => (
          <MenuItem
            key={p.id}
            checked={p.id === currentId}
            onSelect={() => {
              // The bind is performed by the persistent pet window over the
              // persona channel: closing this transient window immediately
              // gives instant feedback and never aborts the request.
              if (sessionId) requestPersonaBind(sessionId, p.id)
              setCurrentId(p.id)
              void shell?.flyout.close()
            }}
          >
            {p.name}
          </MenuItem>
        ))
      )}
    </FlyoutShell>
  )
}

/** Initial state the action panel hands the TTS flyout on open. */
interface TtsInit {
  ttsEnabled?: boolean
  autoPlayTTS?: boolean
  voiceVolume?: number
  voiceSpeed?: number
}

function TtsFlyout(): React.JSX.Element {
  const t = useT(NS)
  const rootRef = useFitWindow()
  useFlyoutKeyboard(rootRef)

  // Source of truth is the persisted Settings on disk. Always re-read on mount
  // AND on every flyout state push (the action panel re-publishes fresh state
  // on each reopen); without `settings.get`, a flyout that mounts after a
  // settings:update broadcast could open with stale payload and never catch up.
  const [ttsEnabled, setTtsEnabled] = useState<boolean>(TTS_DEFAULTS.ttsEnabled)
  const [autoPlay, setAutoPlay] = useState<boolean>(TTS_DEFAULTS.autoPlayTTS)
  const [volume, setVolume] = useState<number>(TTS_DEFAULTS.voiceVolume)
  const [speed, setSpeed] = useState<number>(TTS_DEFAULTS.voiceSpeed)
  const [loaded, setLoaded] = useState(false)

  /** Pull the live persisted settings and re-apply them to local state. */
  async function refreshFromDisk(): Promise<void> {
    try {
      const s = await getSettings()
      if (typeof s.ttsEnabled === 'boolean') setTtsEnabled(s.ttsEnabled)
      if (typeof s.autoPlayTTS === 'boolean') setAutoPlay(s.autoPlayTTS)
      if (typeof s.ttsVolume === 'number') setVolume(s.ttsVolume)
      if (typeof s.ttsSpeed === 'number') setSpeed(s.ttsSpeed)
    } finally {
      // The bones hold the rows only until values are known — a failed read
      // must not leave the window stuck on them.
      setLoaded(true)
    }
  }

  useEffect(() => {
    void refreshFromDisk()
    const offInit = onFlyoutState('tts', (payload) => {
      const s = payload as TtsInit | null
      if (!s) return
      setLoaded(true)
      if (typeof s.ttsEnabled === 'boolean') setTtsEnabled(s.ttsEnabled)
      if (typeof s.autoPlayTTS === 'boolean') setAutoPlay(s.autoPlayTTS)
      if (typeof s.voiceVolume === 'number') setVolume(s.voiceVolume)
      if (typeof s.voiceSpeed === 'number') setSpeed(s.voiceSpeed)
    })
    const offUpdated = onShellEvent('settings:updated', () => {
      void refreshFromDisk()
    })
    return () => {
      offInit()
      offUpdated()
    }
  }, [])

  return (
    <FlyoutShell rootRef={rootRef} label={t('tts.label')} role="dialog" busy={!loaded}>
      {!loaded ? (
        <TtsFlyoutSkeleton t={t} />
      ) : (
        <>
          <FlyoutControlRow label={t('tts.enabled')}>
            <Toggle
              checked={ttsEnabled}
              onCheckedChange={(v) => {
                setTtsEnabled(v)
                void updateSettings({ ttsEnabled: v })
              }}
              aria-label={t('tts.enabled')}
            />
          </FlyoutControlRow>
          <FlyoutControlRow label={t('tts.autoPlay')}>
            <Toggle
              checked={autoPlay}
              onCheckedChange={(v) => {
                setAutoPlay(v)
                void updateSettings({ autoPlayTTS: v })
              }}
              aria-label={t('tts.autoPlay')}
            />
          </FlyoutControlRow>
          <FlyoutControlRow label={t('tts.volume')} value={`${Math.round(volume * 100)}%`}>
            <Slider
              value={volume}
              min={0}
              max={1}
              step={0.05}
              onValueChange={(v) => {
                setVolume(v)
                void updateSettings({ ttsVolume: v })
              }}
              aria-label={t('tts.volume')}
            />
          </FlyoutControlRow>
          <FlyoutControlRow label={t('tts.speed')} value={`${speed.toFixed(1)}×`}>
            <Slider
              value={speed}
              min={0.5}
              max={2}
              step={0.1}
              onValueChange={(v) => {
                setSpeed(v)
                void updateSettings({ ttsSpeed: v })
              }}
              aria-label={t('tts.speed')}
            />
          </FlyoutControlRow>
        </>
      )}
    </FlyoutShell>
  )
}

/** Loading placeholder matching the four control rows' geometry so the measured
 *  window keeps the size it will hold once the values land. */
function TtsFlyoutSkeleton({ t }: { t: Translate }): React.JSX.Element {
  return (
    <>
      <FlyoutControlRow label={t('tts.enabled')}>
        <Skeleton width={34} height={20} radius={10} />
      </FlyoutControlRow>
      <FlyoutControlRow label={t('tts.autoPlay')}>
        <Skeleton width={34} height={20} radius={10} delay={50} />
      </FlyoutControlRow>
      <FlyoutControlRow label={t('tts.volume')} value={<Skeleton width={32} height={12} delay={100} />}>
        <Skeleton width="100%" height={4} radius={2} delay={100} />
      </FlyoutControlRow>
      <FlyoutControlRow label={t('tts.speed')} value={<Skeleton width={32} height={12} delay={150} />}>
        <Skeleton width="100%" height={4} radius={2} delay={150} />
      </FlyoutControlRow>
    </>
  )
}

interface ModelsInit {
  personaId?: string
}

/** Motion + expression picker loaded from the bound model descriptor. */
function ModelsFlyout(): React.JSX.Element {
  const t = useT(NS)
  const rootRef = useFitWindow()
  const [motions, setMotions] = useState<Array<{ group: string; index: number; label: string }>>([])
  const [expressions, setExpressions] = useState<Array<{ name: string; file: string }>>([])
  const [loaded, setLoaded] = useState(false)
  useFlyoutKeyboard(rootRef)

  useEffect(() => {
    let cancelled = false
    /** Opaque read — the cleanup closure flips the flag outside this flow. */
    const isCancelled = (): boolean => cancelled
    async function load(personaId?: string): Promise<void> {
      if (isCancelled()) return
      if (!personaId) {
        setLoaded(true)
        return
      }
      try {
        const m = await live2dModel(personaId)
        if (isCancelled()) return
        setMotions(m?.resources.motions ?? [])
        setExpressions(m?.resources.expressions ?? [])
      } catch {
        if (!isCancelled()) {
          setMotions([])
          setExpressions([])
        }
      } finally {
        if (!isCancelled()) setLoaded(true)
      }
    }
    void currentPersona()
      .then(persona => load(persona?.id))
      .catch(() => {
        if (!isCancelled()) {
          setMotions([])
          setExpressions([])
          setLoaded(true)
        }
      })
    const offInit = onFlyoutState('models', (payload) => {
      void load((payload as ModelsInit | undefined)?.personaId)
    })
    return () => {
      cancelled = true
      offInit()
    }
  }, [])

  function fireMotion(motion: { group: string; index: number }): void {
    void dispatchLive2D({ kind: 'motion', name: motion.group, index: motion.index })
  }

  function fireExpression(expression: { name: string; file: string }, mode?: 'replace' | 'stack'): void {
    void dispatchLive2D({ kind: 'expression', name: expression.name, file: expression.file, mode })
  }

  const total = motions.length + expressions.length
  return (
    <FlyoutShell rootRef={rootRef} label={t('models.label')} busy={!loaded}>
      {!loaded ? (
        <FlyoutSkeletonRows count={4} />
      ) : total === 0 ? (
        <FlyoutEmpty>{t('models.empty')}</FlyoutEmpty>
      ) : (
        <>
          {motions.length > 0 ? (
            <FlyoutSection title={t('models.motions')} count={motions.length}>
              {motions.map(motion => (
                <MenuItem
                  key={`${motion.group}:${motion.index}`}
                  onSelect={() => { fireMotion(motion) }}
                >
                  {motion.label}
                </MenuItem>
              ))}
            </FlyoutSection>
          ) : null}
          {motions.length > 0 && expressions.length > 0 ? <MenuSeparator /> : null}
          {expressions.length > 0 ? (
            <FlyoutSection title={t('models.expressions')} count={expressions.length}>
              {expressions.map(expression => (
                <div key={expression.name} className={css.splitRow}>
                  <MenuItem onSelect={() => { fireExpression(expression, 'replace') }}>
                    {expression.name}
                  </MenuItem>
                  <button
                    type="button"
                    className={css.trailingAction}
                    onClick={() => { fireExpression(expression, 'stack') }}
                    title={t('models.stackTitle', { name: expression.name })}
                    aria-label={t('models.stackAria', { name: expression.name })}
                  >
                    <Icon name="plus" size={14} />
                  </button>
                </div>
              ))}
            </FlyoutSection>
          ) : null}
        </>
      )}
    </FlyoutShell>
  )
}
