// Flyout windows — small frameless panels beside an action-panel icon.
// Intentionally compact: no Section/Field scaffolding (that's for the
// settings page), no numbered markers, no hint copy. Reuses the
// shared Toggle / Slider primitives but lays them out horizontally
// to keep the panel under ~180px wide.
//
// These windows render WITHOUT a StoresProvider — they talk to the
// backend via IPC and seed state from the `flyout:init` event the
// action panel hands on open. No React context means no `useStores()`.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { getSpeed, getVolume, setSpeed as setBodySpeed, setVolume as setBodyVolume, type Persona } from '@lucky/contracts/types.js'
import { Toggle, Slider, Skeleton } from '@lucky/ui-primitives'
import { TTS_DEFAULTS } from '@lucky/client-runtime/core/config.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { getSessionId } from '@lucky/client-runtime/apis/base.js'
import { live2dModel } from '@lucky/client-runtime/apis/live2d.js'
import { currentPersona, listPersonas } from '@lucky/client-runtime/apis/personas.js'
import { bindSessionPersona } from '@lucky/client-runtime/apis/sessions.js'
import { getSettings, updateSettings } from '@lucky/client-runtime/stores/index.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import createLog from '@lucky/client-runtime/logging.js'

const log = createLog('flyout')

export function FlyoutRoot({ kind }: { kind: string }): React.JSX.Element {
  if (kind === 'personas') return <PersonaFlyout />
  if (kind === 'tts') return <TtsFlyout />
  if (kind === 'models') return <ModelsFlyout />
  return (
    <div className="flyout-root">
      <div className="flyout-card">未知面板</div>
    </div>
  )
}

function useFitWindow() {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    // Report size only when the geometry actually changes — without
    // this guard every parent state update would round-trip a no-op
    // resize through main and the user sees the window drift larger
    // over repeated edits.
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
      // Border-box (offsetWidth/Height): the window must fit the root's
      // padding too - reporting the content box loses 10px per side on
      // every cycle and the window spirals narrower until the layout
      // floors out (slider bar crushed against the row label).
      report(el.offsetWidth, el.offsetHeight)
    })
    ro.observe(el)
    // Measure the border-box once at first paint so the window
    // starts at the right size before any subsequent change.
    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect()
      report(r.width, r.height)
    })
    return () => { ro.disconnect() }
  }, [])
  return ref
}

function useEscapeClose(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void shell?.flyout.close()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])
}

function PersonaFlyout(): React.JSX.Element {
  const rootRef = useFitWindow()
  const [list, setList] = useState<Persona[]>([])
  const [currentId, setCurrentId] = useState<string>('')
  const [sessionId, setSessionId] = useState<string>('')
  const [loaded, setLoaded] = useState(false)
  useEscapeClose()

  useEffect(() => {
    let cancelled = false
    /** Opaque read — the cleanup closure flips the flag outside this flow. */
    const isCancelled = (): boolean => cancelled
    void (async () => {
      try {
        const [l, c, sid] = await Promise.all([listPersonas(), currentPersona(), getSessionId()])
        if (isCancelled()) return
        setList(l)
        setCurrentId(c?.id ?? '')
        setSessionId(sid)
      } catch (e) {
        log.warn({ err: e }, 'load failed')
      } finally {
        if (!isCancelled()) setLoaded(true)
      }
    })()

    // Live refresh — the flyout window has no StoresProvider, so it runs its
    // own server-event socket. A persona saved in settings or edited on disk
    // announces itself there; without this the panel stays stale until the
    // user closes and reopens the flyout.
    const offEvents = connectEvents(
      (event) => {
        if (event !== 'personas.changed' && event !== 'config.changed') return
        void listPersonas().then((l) => {
          if (!cancelled) setList(Array.isArray(l) ? l : [])
        })
        void currentPersona().then((c) => {
          if (!isCancelled()) setCurrentId(c?.id ?? '')
        })
      },
      () => undefined,
    )

    return () => {
      cancelled = true
      offEvents()
    }
  }, [])

  return (
    <div className="flyout-root" ref={rootRef}>
      <div className="flyout-card" role="menu">
        {!loaded ? (
          <div className="flyout-empty">加载中…</div>
        ) : list.length === 0 ? (
          <div className="flyout-empty">暂无角色</div>
        ) : list.length === 1 ? (
          <button type="button" className="flyout-item current" disabled title="当前角色">
            <span className="flyout-item-dot" />
            {list[0].name}
          </button>
        ) : (
          list.map(p => (
            <button
              key={p.id}
              type="button"
              className={`flyout-item${p.id === currentId ? ' current' : ''}`}
              onClick={() => {
                void bindSessionPersona(sessionId, p.id)
                void shell?.flyout.close()
              }}
            >
              <span className="flyout-item-dot" />
              {p.name}
            </button>
          ))
        )}
      </div>
    </div>
  )
}

/** Initial state the action panel hands the TTS flyout on open. */
interface TtsInit {
  ttsEnabled?: boolean
  autoPlayTTS?: boolean
  voiceVolume?: number
  voiceSpeed?: number
  /** ID of the preset the pet is using; the flyout patches this preset
   *  on slider change so the next /chat ships the new value. */
  activePresetId?: string
  /** Full preset list — the flyout uses this to re-derive voice / speed
   *  on settings:update without a second IPC. */
  ttsPresets?: Array<{ id: string; name: string; body: Record<string, unknown> }>
  ttsActivePresetId?: string
}

function TtsFlyout(): React.JSX.Element {
  const rootRef = useFitWindow()
  useEscapeClose()

  // Source of truth is the persisted Settings on disk. Always re-read
  // on mount AND on every flyout:init event (action panel re-pushes
  // fresh state on each reopen). Without the explicit settings.get
  // below, a flyout that mounts after a settings:update broadcast
  // could open with stale payload and never catch up.
  const [ttsEnabled, setTtsEnabled] = useState<boolean>(TTS_DEFAULTS.ttsEnabled)
  const [autoPlay, setAutoPlay] = useState<boolean>(TTS_DEFAULTS.autoPlayTTS)
  const [minChars, setMinChars] = useState<number>(TTS_DEFAULTS.ttsMinSegmentChars)
  const [volume, setVolume] = useState<number>(TTS_DEFAULTS.voiceVolume)
  const [speed, setSpeed] = useState<number>(TTS_DEFAULTS.voiceSpeed)
  const [activePresetId, setActivePresetId] = useState<string>('')
  const [loaded, setLoaded] = useState(false)

  /** Pull the live persisted settings and re-apply them to local
   *  state. Called on every flyout:init AND on settings:updated. */
  async function refreshFromDisk(): Promise<void> {
    try {
      const s = await getSettings()
      if (typeof s.ttsEnabled === 'boolean') setTtsEnabled(s.ttsEnabled)
      if (typeof s.autoPlayTTS === 'boolean') setAutoPlay(s.autoPlayTTS)
      if (typeof s.ttsMinSegmentChars === 'number') setMinChars(s.ttsMinSegmentChars)
      const preset = s.ttsPresets.find(p => p.id === s.ttsActivePresetId) ?? s.ttsPresets.at(0)
      if (preset) {
        setActivePresetId(preset.id)
        setVolume(getVolume(preset.body))
        setSpeed(getSpeed(preset.body))
      }
    } finally {
      // The bones hold the rows only until values are known — a failed read
      // must not leave the window stuck on them.
      setLoaded(true)
    }
  }

  useEffect(() => {
    // Pull the latest settings on mount; the action panel's
    // flyout:init payload (if any) is then layered on top.
    void refreshFromDisk()
    const offInit = onShellEvent('flyout:init', (payload) => {
      const s = payload as TtsInit | null
      if (!s) return
      // The pet's payload is the value source for this open — the rows can
      // stop standing in for it as soon as it lands.
      setLoaded(true)
      if (typeof s.ttsEnabled === 'boolean') setTtsEnabled(s.ttsEnabled)
      if (typeof s.autoPlayTTS === 'boolean') setAutoPlay(s.autoPlayTTS)
      if (typeof s.voiceVolume === 'number') setVolume(s.voiceVolume)
      if (typeof s.voiceSpeed === 'number') setSpeed(s.voiceSpeed)
      if (typeof s.activePresetId === 'string') setActivePresetId(s.activePresetId)
    })
    // Live updates from any other window (settings panel) reach us here so
    // the slider/toggle never reads stale. The payload's own preference fields
    // are the host's copy of what this origin owns — whatever it held at boot,
    // re-pushed on any host write (a 置顶 toggle, a session bind) — so the rows
    // re-read through `getSettings()` rather than taking them, the same way
    // `stores/init.ts` treats the broadcast.
    const offUpdated = onShellEvent('settings:updated', () => {
      void refreshFromDisk()
    })
    return () => {
      offInit()
      offUpdated()
    }
  }, [])

  /** Write a runtime knob back to the active preset. Patches the
   *  matching preset's `body` (volume = body.voice_setting.vol,
   *  speed = body.voice_setting.speed) and ships via settings.update. */
  function patchActivePreset(patch: { volume?: number; speed?: number }): void {
    if (!activePresetId) return
    void getSettings().then((settings) => {
      const idx = settings.ttsPresets.findIndex(p => p.id === activePresetId)
      if (idx < 0) return
      const updated = settings.ttsPresets.map((p, i) => {
        if (i !== idx) return p
        let nextBody = p.body
        if (patch.volume !== undefined) nextBody = setBodyVolume(nextBody, patch.volume)
        if (patch.speed !== undefined) nextBody = setBodySpeed(nextBody, patch.speed)
        return { ...p, body: nextBody }
      })
      void updateSettings({ ttsPresets: updated })
    })
  }

  return (
    <div className="flyout-root" ref={rootRef}>
      <div className="flyout-card" role="menu">
        {loaded ? (
          <>
            <FlyoutRow label="启用语音">
              <Toggle
                checked={ttsEnabled}
                onChange={(v) => {
                  setTtsEnabled(v)
                  void updateSettings({ ttsEnabled: v })
                }}
                label=""
              />
            </FlyoutRow>
            <FlyoutRow label="自动播放">
              <Toggle
                checked={autoPlay}
                onChange={(v) => {
                  setAutoPlay(v)
                  void updateSettings({ autoPlayTTS: v })
                }}
                label=""
              />
            </FlyoutRow>
            {/* Sentence length before the queue speaks a boundary on its own —
                lower it for CJK, where 5-7 characters is a whole clause. */}
            <FlyoutRow label="最短句长" value={`${minChars} 字`}>
              <Slider
                value={minChars}
                min={1}
                max={60}
                step={1}
                onChange={(v) => {
                  setMinChars(v)
                  void updateSettings({ ttsMinSegmentChars: v })
                }}
              />
            </FlyoutRow>
            <FlyoutRow label="音量" value={`${Math.round(volume * 100)}%`}>
              <Slider
                value={volume}
                min={0}
                max={1}
                step={0.05}
                onChange={(v) => {
                  setVolume(v)
                  patchActivePreset({ volume: v })
                }}
              />
            </FlyoutRow>
            <FlyoutRow label="语速" value={`${speed.toFixed(1)}×`}>
              <Slider
                value={speed}
                min={0.5}
                max={2}
                step={0.1}
                onChange={(v) => {
                  setSpeed(v)
                  patchActivePreset({ speed: v })
                }}
              />
            </FlyoutRow>
          </>
        ) : (
          <TtsFlyoutSkeleton />
        )}
      </div>
    </div>
  )
}

/** Loading placeholder for the five rows. The real rows carry the geometry —
 *  same labels, same value and control slots — so the window measures the size
 *  it will keep once the values land, and only the unknown things (two switch
 *  states, the three readouts and tracks) stand in as bones. Bones are the
 *  shared <Skeleton>, so the shimmer and its reduced-motion guard are the same
 *  ones every other loading surface uses. */
function TtsFlyoutSkeleton(): React.JSX.Element {
  return (
    <>
      <FlyoutRow label="启用语音">
        <Skeleton width={42} height={20} radius={10} />
      </FlyoutRow>
      <FlyoutRow label="自动播放">
        <Skeleton width={42} height={20} radius={10} delay={50} />
      </FlyoutRow>
      <FlyoutRow label="最短句长" value={<Skeleton width={28} height={12} delay={75} />}>
        <Skeleton width={100} height={4} radius={2} delay={75} />
      </FlyoutRow>
      <FlyoutRow label="音量" value={<Skeleton width={32} height={12} delay={100} />}>
        <Skeleton width={100} height={4} radius={2} delay={100} />
      </FlyoutRow>
      <FlyoutRow label="语速" value={<Skeleton width={32} height={12} delay={150} />}>
        <Skeleton width={100} height={4} radius={2} delay={150} />
      </FlyoutRow>
    </>
  )
}

/** Horizontal row: label on the left, control on the right, optional
 *  value chip between. The right slot flexes; the label stays at its
 *  natural width so all labels align across rows. */
function FlyoutRow({
  label,
  value,
  children,
}: {
  label: string
  value?: ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flyout-row">
      <span className="flyout-row-label">{label}</span>
      {value ? <span className="flyout-row-val">{value}</span> : null}
      <div className="flyout-row-control">{children}</div>
    </div>
  )
}

interface ModelsInit {
  personaId?: string
}

/** Motion + expression picker loaded from the bound model descriptor. */
function ModelsFlyout(): React.JSX.Element {
  const rootRef = useFitWindow()
  useEscapeClose()
  const [motions, setMotions] = useState<Array<{ group: string; index: number; label: string }>>([])
  const [expressions, setExpressions] = useState<Array<{ name: string; file: string }>>([])

  useEffect(() => {
    let cancelled = false
    async function load(personaId?: string): Promise<void> {
      if (!personaId) return
      try {
        const m = await live2dModel(personaId)
        if (cancelled) return
        setMotions(m?.resources.motions ?? [])
        setExpressions(m?.resources.expressions ?? [])
      } catch {
        if (!cancelled) {
          setMotions([])
          setExpressions([])
        }
      }
    }
    void currentPersona()
      .then(persona => load(persona?.id))
      .catch(() => {
        if (!cancelled) {
          setMotions([])
          setExpressions([])
        }
      })
    const offInit = onShellEvent('flyout:init', (payload) => {
      void load((payload as ModelsInit | undefined)?.personaId)
    })
    return () => {
      cancelled = true
      offInit()
    }
  }, [])

  function fireMotion(motion: { group: string; index: number }): void {
    void shell?.live2d.dispatch({ kind: 'motion', name: motion.group, index: motion.index })
  }

  function fireExpression(expression: { name: string; file: string }, mode?: 'replace' | 'stack'): void {
    void shell?.live2d.dispatch({ kind: 'expression', name: expression.name, file: expression.file, mode })
  }

  const total = motions.length + expressions.length
  return (
    <div className="flyout-root" ref={rootRef}>
      <div className="flyout-card models-flyout-card" role="menu">
        {total === 0 ? (
          <div className="flyout-empty">模型没有动作或表情资源</div>
        ) : (
          <>
            {motions.length > 0 ? (
              <div className="models-flyout-section">
                <div className="models-flyout-head">
                  <span className="models-flyout-eyebrow">动作</span>
                  <span className="models-flyout-count">{motions.length}</span>
                </div>
                {motions.map(motion => (
                  <button
                    key={`${motion.group}:${motion.index}`}
                    type="button"
                    className="flyout-item models-flyout-item"
                    onClick={() => { fireMotion(motion) }}
                    title={`播放动作：${motion.label}`}
                  >
                    <span className="flyout-item-dot" />
                    {motion.label}
                  </button>
                ))}
              </div>
            ) : null}
            {expressions.length > 0 ? (
              <div className="models-flyout-section">
                <div className="models-flyout-head">
                  <span className="models-flyout-eyebrow">表情</span>
                  <span className="models-flyout-count">{expressions.length}</span>
                </div>
                {expressions.map(expression => (
                  <div key={expression.name} className="models-flyout-exp-row">
                    <button
                      type="button"
                      className="flyout-item models-flyout-item"
                      onClick={() => { fireExpression(expression, 'replace') }}
                      title={`切换表情：${expression.name}`}
                    >
                      <span className="flyout-item-dot" />
                      {expression.name}
                    </button>
                    <button
                      type="button"
                      className="models-flyout-stack"
                      onClick={() => { fireExpression(expression, 'stack') }}
                      title={`叠加表情：${expression.name}`}
                      aria-label={`叠加 ${expression.name}`}
                    >
                      +
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
