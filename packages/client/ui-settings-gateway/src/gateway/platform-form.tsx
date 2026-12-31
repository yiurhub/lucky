// Gateway config editor — instance CRUD over the plugin's GatewayConfig draft.
// An instance is one configured bot: its id is the config key, its `platform`
// the adapter type it runs, so a platform can be added several times. The
// platform selector lists the adapters the plugin ships; adapter-specific
// fields follow each adapter's real config surface, and every secret slot shows
// the credential *reference* it resolves through (derived from the instance id,
// never typed) and whether one currently resolves, with the stored value read
// back through the host credential seam — the value lives there, never in
// gateway.json. All
// draft edits go through onChange
// — the panel owns
// persistence (single PUT). Reconnect / session binding / session reset persist
// on their own and refresh the panel's queries instead.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { getLocaleSnapshot, useT } from '@lucky/client-runtime/i18n.js'
import {
  IconCheckOutlineRegular,
  IconNewChatOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, Dropdown, Modal, Skeleton, TextArea, TextInput, Toggle } from '@lucky/ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  gatewayCredential,
  reconnectGatewayInstance,
  resetGatewaySession,
  setGatewayCredential,
  setGatewaySession,
  type GatewayConfig,
  type GatewayPlatformStatus,
  type PlatformConfig,
} from '@lucky/client-runtime/apis/gateway.js'
import type { SessionListItem } from '@lucky/client-runtime/apis/sessions.js'
import css from '@lucky/ui-settings-gateway/gateway-panel.module.css'
import { NS, t } from '@lucky/ui-settings-gateway/locales.js'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { defaultPlatformConfig, gatewaySecretRef } from './defaults'
import { platformMeta } from './platform'
import { PlatformMark } from './platform-mark'

const m = makeScoped(css)

interface FieldSpec {
  /** Secret slot name (`token` = the top-level slot, anything else an extra
   *  key) when `credential`; otherwise a plain `extra` key. */
  key: string
  label: string
  /** Under the input: what the blank state means, where it is not "off". */
  hint?: string
  /** Secret slot: the editor shows the reference the slot resolves through and
   *  takes only the value — the reference is derived, so it is not an input. */
  credential?: boolean
  json?: boolean
}

/** Only platforms with a shipped adapter are offered (the Platform union is
 *  wider, but those entries have no connector). Labels + icons live in
 *  PLATFORM_META. A webhook instance takes no allowlist: its routes already
 *  authenticated the caller by HMAC, so no sender identity exists to list. */
/** What one platform's adapter actually implements — read off the adapter
 *  classes themselves, so the form never offers a control nothing answers:
 *  `typing` = sendTyping, `voice` = sendVoice (+ inbound audio), `reply` =
 *  replyToMode. A flag left out is a capability the adapter does not have. */
interface PlatformCaps {
  typing?: true
  voice?: true
  reply?: true
}

const PLATFORM_SPECS: Record<string, { fields: FieldSpec[]; caps?: PlatformCaps }> = {
  telegram: { fields: [{ key: 'token', label: 'Bot Token', credential: true }], caps: { typing: true, voice: true, reply: true } },
  discord: { fields: [{ key: 'token', label: 'Bot Token', credential: true }], caps: { typing: true, voice: true } },
  feishu: {
    fields: [
      { key: 'app_id', label: 'App ID' },
      { key: 'app_secret', label: 'App Secret', credential: true },
      { key: 'encrypt_key', label: 'Encrypt Key', credential: true },
      { key: 'verification_token', label: 'Verification Token', credential: true },
    ],
    caps: { voice: true },
  },
  wecom: {
    fields: [
      { key: 'bot_id', label: 'Bot ID' },
      { key: 'secret', label: 'Secret', credential: true },
    ],
    caps: { voice: true },
  },
  dingtalk: {
    fields: [
      { key: 'client_id', label: 'Client ID' },
      { key: 'client_secret', label: 'Client Secret', credential: true },
    ],
  },
  weixin: {
    fields: [
      { key: 'token', label: 'Token', credential: true },
      { key: 'base_url', get label() { return t('field.apiBaseUrl') } },
    ],
    caps: { voice: true },
  },
  qqbot: {
    fields: [
      { key: 'app_id', label: 'App ID' },
      { key: 'client_secret', label: 'Client Secret', credential: true },
    ],
    caps: { typing: true, voice: true },
  },
  webhook: { fields: [{ key: 'routes', get label() { return t('field.routes') }, json: true }] },
}

const REPLY_TO_ITEMS = [
  { value: 'off', get label() { return t('reply.off') } },
  { value: 'first', get label() { return t('reply.first') } },
  { value: 'all', get label() { return t('reply.all') } },
]

const RESET_MODE_ITEMS = [
  { value: 'none', get label() { return t('reset.modeNone') } },
  { value: 'daily', get label() { return t('reset.modeDaily') } },
  { value: 'idle', get label() { return t('reset.modeIdle') } },
  { value: 'both', get label() { return t('reset.modeBoth') } },
]

/** Id grammar of an instance key — the plugin derives credential references
 *  from it, so punctuation stays out. */
const ID_PATTERN = /[^A-Za-z0-9_-]/g

/** Staged secret values are keyed per instance *and* slot: two instances of one
 *  platform share slot names, and a value typed for one is never shown on the
 *  other. */
const secretKey = (instanceId: string, slot: string): string => `${instanceId}:${slot}`

/** Read an instance's secret slots back off the server through the same keying
 *  the field state uses. A slot with nothing stored reads as an empty string,
 *  so a key being present means the read happened rather than "unset". */
async function readSecrets(instanceId: string, slots: string[]): Promise<Record<string, string>> {
  const entries = await Promise.all(
    slots.map(
      async slot =>
        [secretKey(instanceId, slot), (await gatewayCredential(instanceId, slot).catch(() => null)) ?? ''] as const,
    ),
  )
  return Object.fromEntries(entries)
}

const StateBadge = ({ state }: { state?: string }): React.JSX.Element | null => {
  const t = useT(NS)
  if (state === 'connected') return <Tag tone="success">{t('status.connected')}</Tag>
  if (state === 'error') return <Tag tone="danger">{t('status.error')}</Tag>
  if (state === 'disabled') return <Tag tone="neutral">{t('status.disabled')}</Tag>
  return null
}

/** Free-text JSON field — writes only valid JSON into the draft; invalid
 *  input stays in the local buffer with an error hint. */
function JsonField({
  value,
  onChange,
  label,
}: {
  value: unknown
  onChange: (v: unknown) => void
  label: string
}): React.JSX.Element {
  const t = useT(NS)
  const [text, setText] = useState<string | null>(null)
  const external = JSON.stringify(value ?? [], null, 2)
  const current = text ?? external
  const invalid = text !== null
  return (
    <label className={m('gw-field')}>
      <span className={m('gw-field-label')}>
        {label}
        {invalid && t('json.invalid')}
      </span>
      <TextArea
        value={current}
        rows={5}
        onValueChange={(v) => {
          setText(v)
          try {
            const parsed = JSON.parse(v) as unknown
            onChange(parsed)
            setText(null)
          } catch {
            /* keep buffering until it parses */
          }
        }}
        spellCheck={false}
      />
    </label>
  )
}

type ActionKind = 'reconnect' | 'bind' | 'reset' | 'secret'

interface Props {
  draft: GatewayConfig
  /** Apply a draft edit. `recorded` marks one that only mirrors a write the
   *  server already made — it updates the draft without marking it dirty, so
   *  the whole-document save cannot be armed with nothing to save. */
  onChange: (next: GatewayConfig, recorded?: true) => void
  statusById: Map<string, GatewayPlatformStatus>
  /** False until the status query answers. An instance missing from
   *  `statusById` means "not connected" only once this is true — before
   *  that it means "not read yet". */
  statusLoaded: boolean
  /** Same contract for the bind picker's session list: an unpopulated
   *  picker must not read as "you have no sessions". */
  sessionsLoaded: boolean
  /** The picker renders an option per row — id + display title, which is all
   *  it reads off the session list endpoint's row. */
  sessions: Array<Pick<SessionListItem, 'id' | 'title'>>
  /** Re-pull the panel's queries after an action persisted outside the draft. */
  onRefresh: () => void
}

export function PlatformForm({
  draft,
  onChange,
  statusById,
  statusLoaded,
  sessionsLoaded,
  sessions,
  onRefresh,
}: Props): React.JSX.Element {
  const t = useT(NS)
  const locale = getLocaleSnapshot().locale
  const names = Object.keys(draft.platforms)
  const [selected, setSelected] = useState<string>(names[0] ?? '')
  const current = selected ? draft.platforms[selected] : undefined
  const spec = current ? PLATFORM_SPECS[current.platform] : undefined
  const st = statusById.get(selected)
  /** The sender allowlist, empty by default: naming senders restricts the
   *  instance to them, naming none leaves it open — which is what an instance
   *  that never configured a list has to keep getting. Webhook instances have no
   *  sender identity to list: their routes authenticate the caller by HMAC. */
  const rawAllow = current?.extra.allow_from
  const allowFrom = typeof rawAllow === 'string' ? rawAllow : ''
  /** The reference a slot resolves through: the declared one, else the name the
   *  instance id derives — what the plugin declares on a write, so a slot a
   *  config predates still reads. */
  const refOfSlot = (id: string, slot: string): string =>
    draft.platforms[id]?.credentialRefs[slot] ?? gatewaySecretRef(id, slot)
  /** Presence is only known once the read model carries it — a backend that
   *  answers without it must leave the field unlabelled rather than read as
   *  unset. A slot the instance declares no reference for resolves nowhere. */
  const credentialRead = current?.credentialConfigured !== undefined
  const credentialSet = (slot: string): boolean => current?.credentialConfigured?.[refOfSlot(selected, slot)] ?? false
  /** An enabled instance whose secret slots resolve to nothing cannot connect,
   *  and the log's "resolved as unset" is not where an operator looks. */
  const missingCredential =
    current !== undefined &&
    current.enabled &&
    credentialRead &&
    (spec?.fields ?? []).some(f => f.credential && !credentialSet(f.key))
  const [busy, setBusy] = useState<{ id: string; action: ActionKind } | null>(null)
  const reconnecting = busy?.id === selected && busy.action === 'reconnect'
  const savingSecret = busy?.id === selected && busy.action === 'secret'
  const [error, setError] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  /** The instance the remove dialog is open for — held by id, not read off
   *  `selected`, so a selection made behind the dialog cannot delete another. */
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [idText, setIdText] = useState<string | null>(null)
  // Credential field values: what the user typed, or what the store read back
  // for the slot — so a saved secret is visible again on a reopened form
  // instead of a blank that reads as unset.
  const [secrets, setSecrets] = useState<Record<string, string>>({})
  // Async handlers patch the draft after their await — read it through the ref
  // so an edit made while the request was in flight is never overwritten.
  const draftRef = useRef(draft)
  draftRef.current = draft

  // One instance's secret slots are read back when it becomes the selected one;
  // the read never overwrites a value already in the field, so it cannot land
  // on top of what is being typed.
  useEffect(() => {
    const platform = current?.platform
    const spec = platform !== undefined && platform in PLATFORM_SPECS ? PLATFORM_SPECS[platform] : undefined
    const slots = (spec?.fields ?? []).filter(f => f.credential)
    if (!slots.length) return
    let live = true
    void readSecrets(
      selected,
      slots.map(f => f.key),
    ).then((read) => {
      if (live) setSecrets(prev => ({ ...read, ...prev }))
    })
    return () => {
      live = false
    }
  }, [selected, current?.platform])

  /** Select an instance and drop any half-typed id from the previous one. */
  const select = (id: string): void => {
    setSelected(id)
    setIdText(null)
    setError(null)
  }

  const patchCurrent = (patch: Partial<PlatformConfig>): void => {
    if (!current) return
    onChange({ ...draft, platforms: { ...draft.platforms, [selected]: { ...current, ...patch } } })
  }
  const patchExtra = (key: string, value: unknown): void => {
    if (!current) return
    patchCurrent({ extra: { ...current.extra, [key]: value } })
  }
  /** Rename an instance in place — the config key IS the instance id. */
  const renameInstance = (from: string, to: string): void => {
    const platforms: Record<string, PlatformConfig> = {}
    for (const [k, v] of Object.entries(draft.platforms)) platforms[k === from ? to : k] = v
    onChange({ ...draft, platforms })
    setSelected(to)
  }
  /** Record a binding the server already persisted — the next save writes the
   *  whole draft, so it would otherwise put the old session id back. Nothing
   *  user-edited changed here, so the draft stays clean. */
  const patchSessionId = (sessionId: string | undefined): void => {
    const live = draftRef.current
    if (!Object.hasOwn(live.platforms, selected)) return
    const cfg = live.platforms[selected]
    onChange({ ...live, platforms: { ...live.platforms, [selected]: { ...cfg, sessionId } } }, true)
  }
  /** Record what a credential write left on the server — the reference it
   *  declared for a config that predates it, and the value that now resolves
   *  there. The next whole-draft save would otherwise put the old shape back.
   *  Nothing user-edited changed here, so the draft stays clean. */
  const patchCredentialRef = (id: string, slot: string): void => {
    const live = draftRef.current
    if (!Object.hasOwn(live.platforms, id)) return
    const cfg = live.platforms[id]
    const ref = cfg.credentialRefs[slot] ?? gatewaySecretRef(id, slot)
    onChange(
      {
        ...live,
        platforms: {
          ...live.platforms,
          [id]: {
            ...cfg,
            credentialRefs: cfg.credentialRefs[slot] ? cfg.credentialRefs : { ...cfg.credentialRefs, [slot]: ref },
            // Only where the read model carries presence: a field invented here
            // would read as "unset" for every other slot of the instance.
            ...(cfg.credentialConfigured ? { credentialConfigured: { ...cfg.credentialConfigured, [ref]: true } } : {}),
          },
        },
      },
      true,
    )
  }
  /** Add an instance of a platform type. Already-configured types stay
   *  addable — an id is minted off the type name and the secret slots start
   *  on their default references. */
  const addPlatform = (platform: string): void => {
    if (!platform) return
    let id = platform
    for (let n = 2; Object.hasOwn(draft.platforms, id); n++) id = `${platform}-${n}`
    const slots = (platform in PLATFORM_SPECS ? PLATFORM_SPECS[platform].fields : []).filter(f => f.credential)
    const credentialRefs = Object.fromEntries(slots.map(f => [f.key, gatewaySecretRef(id, f.key)]))
    onChange({
      ...draft,
      platforms: { ...draft.platforms, [id]: { ...defaultPlatformConfig(platform), credentialRefs } },
    })
    select(id)
  }
  const removePlatform = (name: string): void => {
    const platforms = { ...draft.platforms }
    Reflect.deleteProperty(platforms, name)
    onChange({ ...draft, platforms })
    if (selected === name) select(Object.keys(platforms)[0] ?? '')
  }
  const patchReset = (patch: Partial<GatewayConfig['sessionReset']>): void => {
    onChange({ ...draft, sessionReset: { ...draft.sessionReset, ...patch } })
  }

  /** Run one immediate instance action — a single busy slot, the failure
   *  landing in the editor's error line. Reconnect/bind/reset persist
   *  server-side, so the panel refreshes rather than the draft. */
  const run = async (
    id: string,
    action: ActionKind,
    call: () => Promise<{ ok: boolean; error?: string }>,
  ): Promise<void> => {
    setBusy({ id, action })
    setError(null)
    const result = await call().catch((e: unknown) => ({
      ok: false,
      error: localizedError(e),
    }))
    if (result.ok) onRefresh()
    else setError(result.error ?? t('error.actionFailed'))
    setBusy(null)
  }

  /** Persist one credential value under the reference the instance declares.
   *  The field then shows what the store resolves for the slot — read back
   *  rather than echoed from the request, so it is the stored value that
   *  renders, and the same one a reopened form shows. */
  const saveSecret = async (id: string, slot: string): Promise<{ ok: boolean; error?: string }> => {
    const key = secretKey(id, slot)
    const result = await setGatewayCredential(id, slot, secrets[key] ?? '')
    if (result.ok) {
      const read = await readSecrets(id, [slot])
      setSecrets(prev => ({ ...prev, ...read }))
      patchCredentialRef(id, slot)
    }
    return result
  }

  /** Session picker rows — each session shown by the id the instance would
   *  talk in, with its title as the secondary line. The first row is the
   *  unbound state: no binding, so the instance's next conversation creates a
   *  session and that one is bound here. It carries its own copy rather than
   *  being blank, because the trigger renders the matched item's label, never
   *  the placeholder. */
  const sessionItems = useMemo(
    () => [
      { value: '', label: t('session.unboundLabel'), sub: t('session.unboundHint') },
      ...sessions.map(s => ({ value: s.id, label: s.id, sub: s.title })),
    ],
    [sessions, locale],
  )

  return (
    <div className={m('gw-config')}>
      <div className={m('gw-config-side')}>
        <div className={m('gw-config-list')} role="tablist" aria-label={t('instances.listAria')}>
          {names.map((name) => {
            const cfg = draft.platforms[name]
            const s = statusById.get(name)
            return (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={name === selected}
                className={m(`gw-config-item${name === selected ? ' is-active' : ''}`)}
                onClick={() => { select(name) }}
              >
                <span className={m('gw-config-item-ico')}>
                  <PlatformMark platform={cfg.platform} size={14} />
                </span>
                <span className={m('gw-config-item-name')}>{name}</span>
                {statusLoaded ? (
                  <i className={m(`gw-state-dot is-${s?.state ?? 'off'}`)} aria-hidden />
                ) : (
                  <Skeleton variant="circle" height={9} />
                )}
              </button>
            )
          })}
          {names.length === 0 && <p className={m('gw-config-none')}>{t('instances.none')}</p>}
        </div>
        <div className={m('gw-config-add')}>
          <Dropdown
            value=""
            size="sm"
            items={Object.keys(PLATFORM_SPECS).map(p => ({ value: p, label: platformMeta(p).label }))}
            onValueChange={addPlatform}
            placeholder={t('instances.addPlaceholder')}
          />
        </div>
        <div className={m('gw-session-reset')}>
          <span className={m('gw-card-title')}>{t('reset.title')}</span>
          <Dropdown
            value={draft.sessionReset.mode}
            items={RESET_MODE_ITEMS}
            onValueChange={(v) => { patchReset({ mode: v as GatewayConfig['sessionReset']['mode'] }) }}
            variant="field"
          />
          {draft.sessionReset.mode !== 'none' && (
            <>
              {(draft.sessionReset.mode === 'daily' || draft.sessionReset.mode === 'both') && (
                <label className={m('gw-field')}>
                  <span className={m('gw-field-label')}>{t('reset.atHour')}</span>
                  <TextInput
                    type="number"
                    min={0}
                    max={23}
                    value={String(draft.sessionReset.atHour)}
                    onValueChange={(v) => { patchReset({ atHour: Math.min(23, Math.max(0, Number(v) || 0)) }) }}
                  />
                </label>
              )}
              {(draft.sessionReset.mode === 'idle' || draft.sessionReset.mode === 'both') && (
                <label className={m('gw-field')}>
                  <span className={m('gw-field-label')}>{t('reset.idleMinutes')}</span>
                  <TextInput
                    type="number"
                    min={1}
                    value={String(draft.sessionReset.idleMinutes)}
                    onValueChange={(v) => { patchReset({ idleMinutes: Math.max(1, Number(v) || 1) }) }}
                  />
                </label>
              )}
              <Toggle
                checked={draft.sessionReset.notify}
                onCheckedChange={(v) => { patchReset({ notify: v }) }}
                label={t('reset.notify')}
              />
            </>
          )}
        </div>
      </div>

      {current ? (
        <div className={m('gw-config-editor')}>
          <div className={m('gw-editor-head')}>
            <span className={m('gw-editor-title')}>
              <PlatformMark platform={current.platform} size={16} />
              {platformMeta(current.platform).label}
            </span>
            <StateBadge state={st?.state} />
            {missingCredential && <Tag tone="warning">{t('credentials.missing')}</Tag>}
            <div className={m('gw-editor-actions')}>
              <Toggle checked={current.enabled} onCheckedChange={(v) => { patchCurrent({ enabled: v }) }} label={t('instance.enabled')} />
              <Button
                variant="outline"
                disabled={busy !== null}
                loading={reconnecting}
                onClick={() => void run(selected, 'reconnect', () => reconnectGatewayInstance(selected))}
              >
                {reconnecting ? null : <IconRefreshOutlineRegular size={14} />}
                {reconnecting ? t('instance.reconnecting') : t('instance.reconnect')}
              </Button>
              <Button variant="outline" disabled={busy !== null} onClick={() => { setConfirmReset(true) }}>
                <IconNewChatOutlineRegular size={14} /> {t('instance.reset')}
              </Button>
              <Button variant="danger" disabled={busy !== null} onClick={() => { setConfirmRemove(selected) }}>
                <IconTrashOutlineRegular size={14} /> {t('instance.remove')}
              </Button>
            </div>
          </div>
          {(error ?? st?.error) && <p className={m('gw-editor-error')}>{error ?? st?.error}</p>}

          <label className={m('gw-field')}>
            <span className={m('gw-field-label')}>{t('instance.idLabel')}</span>
            <TextInput
              value={idText ?? selected}
              placeholder={t('instance.idPlaceholder')}
              onValueChange={(raw) => {
                const next = raw.replace(ID_PATTERN, '-')
                // An empty or taken id stays in the buffer until it types out
                // valid — the draft key never lands on a collision.
                if (!next || (next !== selected && Object.hasOwn(draft.platforms, next))) {
                  setIdText(next)
                  return
                }
                setIdText(null)
                if (next !== selected) renameInstance(selected, next)
              }}
            />
          </label>

          <label className={m('gw-field')}>
            <span className={m('gw-field-label')}>{t('instance.sessionLabel')}</span>
            {sessionsLoaded ? (
              <Dropdown
                value={current.sessionId ?? ''}
                items={sessionItems}
                onValueChange={v =>
                  void run(selected, 'bind', async () => {
                    const result = await setGatewaySession(selected, v || null)
                    if (result.ok) patchSessionId(v || undefined)
                    return result
                  })
                }
                variant="field"
                searchable
                searchPlaceholder={t('instance.sessionSearch')}
                disabled={busy !== null}
              />
            ) : (
              <Skeleton height={32} radius={8} />
            )}
            <span className={m('gw-field-hint')}>
              {t('instance.sessionHint')}
            </span>
          </label>

          {(spec?.fields ?? []).map(f =>
            f.json ? (
              <JsonField
                key={f.key}
                label={f.label}
                value={current.extra[f.key]}
                onChange={(v) => { patchExtra(f.key, v) }}
              />
            ) : (
              <Fragment key={f.key}>
                {f.credential ? (
                  <div className={m('gw-field')}>
                    <span className={m('gw-field-label')}>{t('credentials.refLabel', { label: f.label })}</span>
                    <span className={m('gw-field-hint')}>
                      {refOfSlot(selected, f.key)}{t('credentials.refHint')}{credentialRead && (credentialSet(f.key) ? t('credentials.set') : t('credentials.unset'))}
                    </span>
                  </div>
                ) : (
                  <label className={m('gw-field')}>
                    <span className={m('gw-field-label')}>{f.label}</span>
                    <TextInput
                      autoComplete="off"
                      value={typeof current.extra[f.key] === 'string' ? (current.extra[f.key] as string) : ''}
                      onValueChange={(v) => { patchExtra(f.key, v || undefined) }}
                    />
                    {f.hint && <span className={m('gw-field-hint')}>{f.hint}</span>}
                  </label>
                )}
                {f.credential && (
                  <div className={m('gw-secret-row')}>
                    <TextInput
                      type="password"
                      autoComplete="off"
                      className="is-mono"
                      aria-label={t('credentials.valueAria', { label: f.label })}
                      value={secrets[secretKey(selected, f.key)] ?? ''}
                      placeholder={t('credentials.valuePlaceholder')}
                      onValueChange={(v) => { setSecrets(prev => ({ ...prev, [secretKey(selected, f.key)]: v })) }}
                    />
                    <Button
                      variant="outline"
                      size="field"
                      disabled={busy !== null || !secrets[secretKey(selected, f.key)]}
                      loading={savingSecret}
                      onClick={() => void run(selected, 'secret', () => saveSecret(selected, f.key))}
                    >
                      {savingSecret ? null : <IconCheckOutlineRegular size={14} />}
                      {savingSecret ? t('credentials.saving') : t('credentials.save')}
                    </Button>
                  </div>
                )}
              </Fragment>
            ),
          )}

          {current.platform !== 'webhook' && (
            <div className={m('gw-field')}>
              <TextInput
                aria-label={t('allowlist.aria')}
                autoComplete="off"
                value={allowFrom}
                placeholder={t('allowlist.placeholder')}
                onValueChange={(v) => { patchExtra('allow_from', v || undefined) }}
              />
              <span className={m('gw-field-hint')}>
                {t('allowlist.hint')}
              </span>
            </div>
          )}

          {spec?.caps?.reply && (
            <label className={m('gw-field')}>
              <span className={m('gw-field-label')}>{t('reply.label')}</span>
              <Dropdown
                value={current.replyToMode}
                items={REPLY_TO_ITEMS}
                onValueChange={(v) => { patchCurrent({ replyToMode: v as PlatformConfig['replyToMode'] }) }}
                variant="field"
              />
            </label>
          )}

          {current.platform !== 'webhook' && (
            <div className={m('gw-field-row')}>
              <label className={m('gw-field')}>
                <span className={m('gw-field-label')}>{t('home.chatId')}</span>
                <TextInput
                  value={current.homeChannel?.chatId ?? ''}
                  onValueChange={(v) => { patchCurrent({ homeChannel: { ...current.homeChannel, chatId: v || undefined } }) }}
                />
              </label>
              <label className={m('gw-field')}>
                <span className={m('gw-field-label')}>{t('home.name')}</span>
                <TextInput
                  value={current.homeChannel?.name ?? ''}
                  onValueChange={(v) => { patchCurrent({ homeChannel: { ...current.homeChannel, name: v || undefined } }) }}
                />
              </label>
            </div>
          )}

          {/* Behaviour switches — one row per setting, the same two-column
              shape the fields above use: text on the left, control on the
              right. The row owns the copy; each Toggle keeps its label for
              assistive tech only (the stylesheet hides it). */}
          <div className={m('gw-switches')}>
            {spec?.caps?.typing && (
              <div className={m('gw-switch')}>
                <span className={m('gw-switch-text')}>
                  <span className={m('gw-switch-label')}>{t('switch.typing')}</span>
                  <span className={m('gw-switch-hint')}>{t('switch.typingHint')}</span>
                </span>
                <Toggle
                  checked={current.typingIndicator}
                  onCheckedChange={(v) => { patchCurrent({ typingIndicator: v }) }}
                  label={t('switch.typing')}
                />
              </div>
            )}
            {spec?.caps?.voice && (
              <>
                <div className={m('gw-switch')}>
                  <span className={m('gw-switch-text')}>
                    <span className={m('gw-switch-label')}>{t('switch.autoTts')}</span>
                    <span className={m('gw-switch-hint')}>
                      {t('switch.autoTtsHint')}
                    </span>
                  </span>
                  <Toggle
                    checked={current.autoTts}
                    onCheckedChange={(v) => { patchCurrent({ autoTts: v }) }}
                    label={t('switch.autoTts')}
                  />
                </div>
                <div className={m('gw-switch')}>
                  <span className={m('gw-switch-text')}>
                    <span className={m('gw-switch-label')}>{t('switch.stt')}</span>
                    <span className={m('gw-switch-hint')}>{t('switch.sttHint')}</span>
                  </span>
                  <Toggle
                    checked={current.sttEnabled}
                    onCheckedChange={(v) => { patchCurrent({ sttEnabled: v }) }}
                    label={t('switch.stt')}
                  />
                </div>
                {current.sttEnabled && (
                  <div className={m('gw-reveal')}>
                    <div className={m('gw-switch')}>
                      <span className={m('gw-switch-text')}>
                        <span className={m('gw-switch-label')}>{t('switch.sttEcho')}</span>
                        <span className={m('gw-switch-hint')}>{t('switch.sttEchoHint')}</span>
                      </span>
                      <Toggle
                        checked={current.sttEchoTranscripts}
                        onCheckedChange={(v) => { patchCurrent({ sttEchoTranscripts: v }) }}
                        label={t('switch.sttEcho')}
                      />
                    </div>
                  </div>
                )}
              </>
            )}
            {current.platform !== 'webhook' && (
              <div className={m('gw-switch')}>
                <span className={m('gw-switch-text')}>
                  <span className={m('gw-switch-label')}>{t('switch.restartNotify')}</span>
                  <span className={m('gw-switch-hint')}>
                    {t('switch.restartNotifyHint')}
                  </span>
                </span>
                <Toggle
                  checked={current.gatewayRestartNotification}
                  onCheckedChange={(v) => { patchCurrent({ gatewayRestartNotification: v }) }}
                  label={t('switch.restartNotify')}
                />
              </div>
            )}
          </div>

          <div className={m('gw-field')}>
            <span className={m('gw-field-label')}>{t('timeout.label')}</span>
            <TextInput
              type="number"
              min={1}
              value={current.parkTimeoutMinutes === undefined ? '' : String(current.parkTimeoutMinutes)}
              placeholder="10"
              onValueChange={(raw) => {
                const n = Math.floor(Number(raw))
                patchCurrent({ parkTimeoutMinutes: raw.trim() === '' || !Number.isFinite(n) || n <= 0 ? undefined : n })
              }}
            />
            <span className={m('gw-field-hint')}>
              {t('timeout.hint')}
            </span>
          </div>
          <Modal
            open={confirmReset}
            title={
              <span className="shell-header">
                <span className="shell-header-eyebrow">{t('resetModal.eyebrow')}</span>
                <span className="shell-header-id">{t('resetModal.title', { id: selected })}</span>
              </span>
            }
            confirmLabel={busy?.action === 'reset' ? t('resetModal.confirming') : t('resetModal.confirm')}
            confirmLoading={busy?.action === 'reset'}
            confirmVariant="danger"
            onConfirm={() => {
              setConfirmReset(false)
              void run(selected, 'reset', () => resetGatewaySession(selected))
            }}
            onOpenChange={() => { setConfirmReset(false) }}
          >
            <p className={m('gw-field-hint')}>{t('resetModal.body')}</p>
          </Modal>

          <Modal
            open={confirmRemove !== null}
            title={
              <span className="shell-header">
                <span className="shell-header-eyebrow">{t('removeModal.eyebrow')}</span>
                <span className="shell-header-id">{t('removeModal.title', { id: confirmRemove ?? '' })}</span>
              </span>
            }
            confirmLabel={t('removeModal.confirm')}
            confirmVariant="danger"
            onConfirm={() => {
              const id = confirmRemove
              setConfirmRemove(null)
              if (id) removePlatform(id)
            }}
            onOpenChange={() => { setConfirmRemove(null) }}
          >
            <p className={m('gw-field-hint')}>
              {t('removeModal.body')}
            </p>
          </Modal>
        </div>
      ) : (
        <div className={m('gw-config-editor is-empty')}>
          <IconPlusOutlineRegular size={16} />
          <p>{t('editor.empty')}</p>
        </div>
      )}
    </div>
  )
}
