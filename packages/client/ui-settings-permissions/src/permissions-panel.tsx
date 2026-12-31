// Permission-rules panel — graphical CRUD over the permissions RPC plus
// the dsh preset picker (the registry's advertised table, rendered as-is).
//
// Claude Code exposes permission rules as two lists (allow / deny) in
// settings.json; lucky keeps the same allow/deny semantics but layers
// them (policy > user > project > local > session, deny-wins globally).
// The panel mirrors CC's two-list visual (Allow / Deny sections) while
// preserving the layer model as a small badge on each row.
//
// Single-mode: the loop is dsh-only and the approval surface is fixed
// (dsh session = inline card), so the only mode control left is the
// preset dropdown — dsh-owned ids/copy, no lucky-side list — no loop
// follower, no manual-override toggle.

import { useDeferredValue, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { getLocaleSnapshot, useT, type Translate } from '@lucky/client-runtime/i18n.js'
import {
  IconCheckOutlineRegular,
  IconPlusOutlineRegular,
  IconWarningOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { displayPermissionPreset } from '@deepseek-ai/dsh-client-ui-permission-presets/src/client/presentation.ts'
import { en as permissionEn, zh as permissionZh } from '@deepseek-ai/dsh-client-ui-permission-presets/src/client/locales.ts'
import { EmptyState, Button, Dropdown, TextInput, Icon, RefreshButton, useAdaptiveCount } from '@lucky/ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import {
  listPermissionRules,
  addPermissionRule,
  deletePermissionRule,
  getPermissionMode,
  setPermissionMode,
  connectEvents,
  type DshPresetSpec,
  type PermissionModeState,
  type PermissionRulesByLayer,
  type PermissionLayer,
  type PermissionBehavior,
  type PermissionRule,
} from '@lucky/client-runtime/core/api-client.js'
import css from './permissions-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { NS } from './locales.js'

const sc = makeScoped(css)

/** Action failures stay on a toast — a rejected add/delete must not replace
 *  the whole rules list with an error page. */
function toastError(text: string): void {
  bus.emit('ui:toast', { text, durationMs: 5000 })
}

// The rule groups the list always renders, in order — the skeleton mirrors
// them so the placeholder and the list have the same shape.
const PERM_LAYERS = ['allow', 'ask', 'deny'] as const

// The three layer groups are what the panel's height is made of, so the
// placeholder count is arithmetic over GROUPS, not rows: one more rule per
// group costs the same in all three (its own box plus the hairline under it),
// and the furniture — three headers plus the two gaps between groups — is paid
// once. Counting rows by a row pitch instead left that furniture out of the
// budget, which is exactly the overflow it was meant to prevent.
const PERM_ROW_PX = 52 // a rule row's box (its hairline included)
const PERM_ROW_RULE_PX = 2 // the hairline under a row, inside the list
const PERM_HEAD_PX = 14 // a group header
const PERM_GROUP_GAP_PX = 24 // between two groups
const PERM_CHROME_PX = PERM_LAYERS.length * PERM_HEAD_PX + (PERM_LAYERS.length - 1) * PERM_GROUP_GAP_PX
const PERM_STEP_PX = PERM_LAYERS.length * (PERM_ROW_PX + PERM_ROW_RULE_PX)

/** How many rules each of the three groups shows so the whole placeholder
 *  fills `room` exactly: the furniture comes off the top, and every extra rule
 *  is one step (a row in each group). Zero is a real answer — on a panel too
 *  short for a single step, the three headers alone are the placeholder, which
 *  is a great deal better than rows that scroll. */
function permissionsPerGroup(room: number): number {
  return Math.max(0, Math.floor((room - PERM_CHROME_PX) / PERM_STEP_PX))
}

// Layers the user can write to. local is the default for "don't ask
// again" (runtime-added allow rules land here); session is cleared on
// session end. user/policy are forward-looking but selectable.
function layerItems(t: Translate) {
  return [
    { value: 'local' as PermissionLayer, label: t('layer.local'), sub: t('layer.localHint') },
    { value: 'session' as PermissionLayer, label: t('layer.session'), sub: t('layer.sessionHint') },
    { value: 'project' as PermissionLayer, label: t('layer.project'), sub: t('layer.projectHint') },
    { value: 'user' as PermissionLayer, label: t('layer.user'), sub: t('layer.userHint') },
    { value: 'policy' as PermissionLayer, label: t('layer.policy'), sub: t('layer.policyHint') },
  ]
}

function behaviorItems(t: Translate) {
  return [
    { value: 'allow' as PermissionBehavior, label: t('behavior.allow') },
    { value: 'ask' as PermissionBehavior, label: t('behavior.ask') },
    { value: 'deny' as PermissionBehavior, label: t('behavior.deny') },
  ]
}

/** dsh's own preset-label presentation and dictionaries: the host preset
 *  table carries raw ids, so dsh's client owns the built-in product labels and
 *  leaves configured preset names alone. */
const tPermission = (key: keyof typeof permissionZh): string =>
  (getLocaleSnapshot().locale === 'en' ? permissionEn[key] : permissionZh[key])

export function presetLabel(p: DshPresetSpec): string {
  return displayPermissionPreset(p.id, p.name ?? p.id, tPermission)
}

/** The preset dropdown items — rendered straight from the dsh registry's
 *  advertised table (names + descriptions are dsh's own copy). No icons:
 *  dsh's preset glyphs are private to its PermissionSelect (not exported
 *  from the @deepseek-ai packages), so none are shown here either. */
function presetItemsOf(pm: PermissionModeState | null, t: Translate): Array<{ value: string; label: string; sub: string }> {
  const items = (pm?.presets ?? []).map(p => ({
    value: p.id,
    label: presetLabel(p),
    sub: `${p.sandbox} × ${p.approval}`,
  }))
  const current = pm?.preset ?? ''
  // The in-force combination may match no table entry (dsh calls it
  // "custom" — never a switch target); surface it as a display-only row so
  // the dropdown still shows what is actually running.
  if (current && !items.some(i => i.value === current)) {
    items.push({ value: current, label: current, sub: t('preset.customHint') })
  }
  return items
}

/** A rule tagged with the layer + index it lives at, so the delete call
 *  can address the right slot after flattening the layer map. */
interface FlatRule extends PermissionRule {
  layer: PermissionLayer
  index: number
}

const LAYER_ORDER: PermissionLayer[] = ['policy', 'user', 'project', 'local', 'session']

const ruleLabel = (r: { toolName: string; ruleContent?: string }): string =>
  `${r.toolName}${r.ruleContent ? `:${r.ruleContent}` : ''}`

function flatten(byLayer: PermissionRulesByLayer): FlatRule[] {
  const out: FlatRule[] = []
  for (const layer of LAYER_ORDER) {
    const arr = byLayer[layer]
    arr.forEach((rule, index) => out.push({ ...rule, layer, index }))
  }
  return out
}

export function PermissionsPanel(): React.JSX.Element {
  const t = useT(NS)
  const [byLayer, setByLayer] = useState<PermissionRulesByLayer | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [spec, setSpec] = useState('')
  const [behavior, setBehavior] = useState<PermissionBehavior>('allow')
  const [layer, setLayer] = useState<PermissionLayer>('local')
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [pm, setPm] = useState<PermissionModeState | null>(null)
  const [modeBusy, setModeBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  // Everything here is dsh-owned: the advertised preset table, the display
  // copy, and the in-force id. No lucky-side list to drift out of sync.
  const presetItems = presetItemsOf(pm, t)
  const presetValue = pm?.preset ?? ''
  const bypass = pm?.presets.find(p => p.id === presetValue)?.sandbox === 'danger-full-access'

  async function reload(): Promise<void> {
    try {
      const [rules, modeState] = await Promise.all([listPermissionRules(), getPermissionMode()])
      setByLayer(rules)
      setPm(modeState)
      setLoadError(null)
    } catch (e) {
      setLoadError(localizedError(e))
    }
  }

  useEffect(() => {
    void reload()
  }, [])
  useRefreshOnActivate(() => { void reload() })
  function refreshNow(): void {
    setRefreshing(true)
    void reload().finally(() => { setRefreshing(false) })
  }

  /** The preset can also flip from the dsh composer (`/permissions`); the
   *  backend relays those commits as `permission:mode-changed` (dotted on the
   *  WS bridge), so the open panel refreshes by subscription. The panel only
   *  mounts while its page is active, so the socket lives exactly as long as
   *  the fetch-on-switch does. */
  useEffect(
    () =>
      connectEvents(
        (event) => {
          if (event !== 'permission.mode-changed') return
          void getPermissionMode()
            .then(setPm)
            .catch(() => {
              /* keep last good */
            })
        },
        () => {},
      ),
    [],
  )

  /** Split `toolName` / `toolName:ruleContent` on the first colon. */
  function parseSpec(input: string): { toolName: string; ruleContent?: string } {
    const i = input.indexOf(':')
    if (i < 0) return { toolName: input }
    return { toolName: input.slice(0, i), ruleContent: input.slice(i + 1) }
  }

  /** Add a rule from the inline form: `spec` is `toolName` or
   *  `toolName:ruleContent`; the two dropdowns pick the verdict + the layer
   *  it persists into. On success the spec clears and the list refreshes —
   *  the new row appearing is the "I clicked Add and something happened"
   *  feedback the user expects. */
  async function add(): Promise<void> {
    const trimmed = spec.trim()
    if (!trimmed || adding) return
    const { toolName, ruleContent } = parseSpec(trimmed)
    if (!toolName) return
    setAdding(true)
    try {
      await addPermissionRule({ toolName, ruleContent, behavior, layer })
      setSpec('')
      await reload()
    } catch (e) {
      toastError(t('toast.addFailed', { error: localizedError(e) }))
    } finally {
      setAdding(false)
    }
  }

  async function remove(rule: FlatRule): Promise<void> {
    const key = `${rule.layer}:${rule.index}`
    if (removing) return
    setRemoving(key)
    try {
      await deletePermissionRule(rule, rule.layer)
      await reload()
    } catch (e) {
      toastError(t('toast.removeFailed', { error: localizedError(e) }))
    } finally {
      setRemoving(null)
    }
  }

  async function pinPreset(next: string): Promise<void> {
    if (modeBusy || next === presetValue) return
    setModeBusy(true)
    try {
      setPm(await setPermissionMode(next))
    } catch (e) {
      toastError(t('toast.presetFailed', { error: localizedError(e) }))
    } finally {
      setModeBusy(false)
    }
  }

  const flat = byLayer ? flatten(byLayer) : []
  const [filter, setFilter] = useState('')
  const deferredFilter = useDeferredValue(filter)
  const visibleFlat = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    return q === '' ? flat : flat.filter(r => `${r.behavior} ${ruleLabel(r)}`.toLowerCase().includes(q))
  }, [flat, deferredFilter])

  return (
    // No wrapping Card — flat page: header row + rules on canvas.
    <section className="panel-page">
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>{t('panel.title')}</h3>
          <span className="panel-page-sub">
            {t('panel.subtitle')}
          </span>
        </div>
        <div className="panel-page-actions">
          <TextInput
            className={sc('perm-filter')}
            size="sm"
            clearable
            value={filter}
            onValueChange={setFilter}
            placeholder={t('filter.placeholder')}
            aria-label={t('filter.aria')}
          />
          <RefreshButton
            label={t('actions.refresh')}
            busyLabel={t('actions.refreshing')}
            busy={refreshing}
            onClick={refreshNow}
          />
        </div>
      </header>
      {/* dsh permission preset — the only mode control (sandbox × approval
          in one pick, written through PUT /permissions/mode). */}
      <div className={`perm-mode${bypass ? ' is-bypass' : ''}`}>
        <span className="perm-mode-label">{t('preset.label')}</span>
        <Dropdown
          value={presetValue}
          items={presetItems}
          onValueChange={v => void pinPreset(v)}
          size="sm"
          disabled={modeBusy || presetItems.length === 0}
        />
        {bypass ? (
          <Tag tone="danger">{t('preset.bypass')}</Tag>
        ) : (
          <span className="perm-mode-hint">
            {t('preset.hint', { session: pm?.session ?? 'main' })}
          </span>
        )}
      </div>

      {/* Add-rule row. Spec is `toolName` or `toolName:ruleContent`; the two
          dropdowns pick the verdict + the layer it persists into. Submit
          goes through `add()` which clears the input + reloads the list on
          success — the new row appearing is the "I clicked Add and
          something happened" feedback the user expects. */}
      <div className={sc('perm-add')}>
        <TextInput
          className={sc('perm-add-pattern')}
          placeholder={t('add.placeholder')}
          value={spec}
          onValueChange={setSpec}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void add()
            }
          }}
          aria-label={t('add.aria')}
        />
        <div className={sc('perm-add-decision')}>
          <Dropdown value={behavior} items={behaviorItems(t)} onValueChange={(v) => { setBehavior(v) }} variant="field" />
        </div>
        <div className={sc('perm-add-layer')}>
          <Dropdown value={layer} items={layerItems(t)} onValueChange={(v) => { setLayer(v) }} variant="field" />
        </div>
        <Button
          variant={behavior === 'deny' ? 'danger' : 'primary'}
          size="field"
          onClick={() => {
            void add()
          }}
          disabled={!spec.trim()}
          loading={adding}
        >
          {adding ? null : <IconPlusOutlineRegular size={14} />} {t('add.submit')}
        </Button>
      </div>

      {loadError ? (
        <EmptyState
          variant="error"
          title={t('error.loadFailed')}
          hint={loadError}
          action={{
            label: t('error.retry'),
            onClick: () => {
              void reload()
            },
          }}
        />
      ) : byLayer === null ? (
        <PermSkeleton />
      ) : flat.length === 0 ? (
        <EmptyState
          variant="empty"
          title={t('empty.title')}
          hint={t('empty.hint')}
        />
      ) : (
        <div className={sc('perm-groups')}>
          {PERM_LAYERS.map(layer => (
            <RuleGroup
              key={layer}
              title={layer[0].toUpperCase() + layer.slice(1)}
              rules={visibleFlat.filter(r => r.behavior === layer)}
              removing={removing}
              onRemove={(r) => { void remove(r) }}
              variant={layer}
            />
          ))}
        </div>
      )}
    </section>
  )
}

/** Loading placeholder that mirrors the real `perm-group` / `perm-row`
 *  structure (glyph circle · mono pattern · layer badge · delete) so the
 *  loading → loaded swap never reflows. Each bone is the shared
 *  `.ui-skeleton` (shimmer + rise); `--skel-delay` on the row staggers the
 *  cascade, and the row count is the panel's own height — split across the
 *  same three layer groups the list renders — so a tall panel is covered
 *  without the skeleton itself scrolling. */
function PermSkeleton(): React.JSX.Element {
  const t = useT(NS)
  // Pattern-line widths vary so the list reads organic instead of as a
  // stack of identical bars.
  const widths = ['44%', '61%', '36%']
  // The real list is three layer groups (Allow / Ask / Deny) with a 24px gap
  // between them, so the placeholder wears the same three: a single group
  // measured the panel as one long run and then reflowed by two group headers
  // plus two gaps the moment the rules landed.
  // The count is the hook's, but the SHAPE is this panel's: rows arrive in
  // threes (one per layer) under a fixed head-and-gap budget, which no single
  // row pitch describes. So the room it measured drives the arithmetic here.
  const [, ref, room] = useAdaptiveCount({ rowHeight: PERM_ROW_PX, min: 0, singleColumn: true })
  const perGroup = permissionsPerGroup(room)
  // Too short for even the three headers: an empty box is the honest
  // placeholder, where rows (or bare headers past the edge) would scroll.
  const layers = room < PERM_CHROME_PX ? [] : PERM_LAYERS
  return (
    <div ref={ref} className={sc('perm-groups')} role="status" aria-label={t('panel.loadingRules')}>
      {layers.map((layer, group) => (
        <div key={layer} className={sc('perm-group')}>
          <div className={sc('perm-group-head')}>
            <span className="ui-skeleton" style={{ width: 46, height: 10 }} />
            <span className="ui-skeleton" style={{ width: 16, height: 10 }} />
          </div>
          <div className={sc('perm-list')}>
            {Array.from({ length: perGroup }, (_, i) => {
              // Cascade across the whole list, not per group — the three groups
              // are one shimmer, the way the rows are one list.
              const at = group * perGroup + i
              return (
                <div
                  key={i}
                  className={sc('perm-row is-skeleton')}
                  aria-hidden
                  style={{ '--skel-delay': `${at * 55}ms` } as CSSProperties}
                >
                  <span className={sc('ui-skeleton perm-sk-glyph')} />
                  <span className={sc('perm-sk-pattern')}>
                    <span className="ui-skeleton" style={{ width: widths[at % widths.length], height: 11 }} />
                  </span>
                  <span className={sc('ui-skeleton perm-sk-badge')} />
                  <span className={sc('ui-skeleton perm-sk-del')} />
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

function RuleGroup({
  title,
  rules,
  removing,
  onRemove,
  variant,
}: {
  title: string
  rules: FlatRule[]
  removing: string | null
  onRemove: (r: FlatRule) => void
  variant: 'allow' | 'ask' | 'deny'
}): React.JSX.Element | null {
  const t = useT(NS)
  if (rules.length === 0) return null
  return (
    <div className={sc(`perm-group perm-group--${variant}`)}>
      <div className={sc('perm-group-head')}>
        <span className={sc('perm-group-eyebrow')}>{title}</span>
        <span className={sc('perm-group-meta')}>{rules.length}</span>
      </div>
      <div className={sc('perm-list')}>
        {rules.map((r) => {
          const key = `${r.layer}:${r.index}`
          const label = ruleLabel(r)
          return (
            <div key={key} className={sc(`perm-row${removing === key ? ' is-removing' : ''}`)}>
              <span className={sc(`perm-row-glyph perm-row-glyph--${variant}`)} aria-hidden>
                {variant === 'deny' ? <IconWarningOutlineRegular size={14} /> : <IconCheckOutlineRegular size={14} />}
              </span>
              <code className={sc('perm-row-pattern')} title={label}>
                {label}
              </code>
              <Tag tone="neutral">{r.layer}</Tag>
              <Button
                variant="ghost"
                iconOnly
                className="list-del"
                onClick={() => { onRemove(r) }}
                disabled={removing === key}
                aria-label={t('rule.deleteAria', { label })}
                title={t('rule.delete')}
              >
                <Icon name="trash" size={14} />
              </Button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
