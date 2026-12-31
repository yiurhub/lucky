// Modal covers three modes that share one chrome:
//   - dispatch (add): blank form → mcp.add
//   - amend    (edit): pre-seeded → mcp.update
//   - inspect  (read-only): config-sourced entries the UI can't mutate;
//                          backend's POST /:id/toggle refuses them with 403
// Two transports share the chrome: stdio (command/args/env) and remote
// (url/headers). The save does ONE initialize handshake server-side: a
// remote entry that fails to answer is rolled back before it lands, so
// ok:false here means nothing was persisted; stdio keeps its historic
// "saved only" behavior. Failures surface inline — we never toast; this
// modal owns the UX.
//
// Chrome is the original airway-bill manifest (eyebrow header, stamp
// band, logbook rows, telemetry board, wax seal, score line) keyed by
// `data-phase` on the portaled backdrop; failure rides the shared
// dialog vignette + inline banner, never a viewport wash.

import { useEffect, useMemo, useState } from 'react'
import { Button, ChipInput, Icon, Modal, Tabs, TextInput } from '@lucky/ui-primitives'
import { useSaveAction, phaseToSealState } from '@lucky/client-runtime/hooks/use-save-action.js'
import { InspectorSeal } from '@lucky/ui-components/inspector-seal.js'
import css from '@lucky/ui-settings-tools/tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS, t } from './locales.js'

const sc = makeScoped(css)

/** One install payload — the shape mirrors the backend's add/update union.
 *  `command` present = stdio, `url` present = remote. `auth: 'oauth'` marks a
 *  remote entry for the browser authorization flow (the panel's 授权 button);
 *  PUT replaces the whole spec, so the marker has to ride every edit. */
export type McpAddPayload =
  | { name: string; command: string; args: string[]; env?: Record<string, string> }
  | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' }

interface HeaderRow {
  key: string
  value: string
}

interface FormState {
  transport: 'stdio' | 'url'
  name: string
  command: string
  args: string[]
  env: string[]
  url: string
  headers: HeaderRow[]
  /** Remote auth mode — `auth: 'oauth'` parks the entry until the panel's
   *  authorization flow completes; off means static request headers. */
  oauth: boolean
}

const EMPTY: FormState = {
  transport: 'stdio',
  name: '',
  command: '',
  args: [],
  env: [],
  url: '',
  headers: [],
  oauth: false,
}

/** env[] (["KEY=val", ...]) → Record the backend expects. Lines
 *  without `=` are silently dropped — they're caught by validation. */
function envToRecord(env: string[]): Record<string, string> {
  const r: Record<string, string> = {}
  for (const line of env) {
    const i = line.indexOf('=')
    if (i > 0) r[line.slice(0, i)] = line.slice(i + 1)
  }
  return r
}

/** Fully-empty rows are ignored; anything else must be well-formed. */
function headersToRecord(rows: HeaderRow[]): { record?: Record<string, string>; valid: boolean } {
  const record: Record<string, string> = {}
  for (const { key, value } of rows) {
    const k = key.trim()
    const v = value.trim()
    if (!k && !v) continue
    // Header names are RFC token chars; "Key: Value" colons belong in the
    // key field only as a typo — the value field carries the payload.
    if (!k || !v || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(k)) return { valid: false }
    if (k in record) return { valid: false }
    record[k] = v
  }
  return { record: Object.keys(record).length ? record : undefined, valid: true }
}

interface Validation {
  ok: boolean
  nameValid: boolean
  nameAvailable: boolean
  commandValid: boolean
  envValid: boolean
  urlValid: boolean
  headersValid: boolean
}

function validate(state: FormState, existing: readonly string[]): Validation {
  const name = state.name.trim()
  // The agent's serverName charset: [A-Za-z0-9_-]{1,32}.
  const nameValid = /^[A-Za-z0-9_-]{1,32}$/.test(name)
  // In edit mode the original name is allowed to stay (so the user
  // can change command/args without renaming); any OTHER existing
  // name still collides. Caller passes `existing` already filtered.
  const nameAvailable = nameValid && !existing.includes(name)
  const envValid = state.env.length === 0 || state.env.every(line => /^[A-Z_][A-Z0-9_]*=/.test(line))
  let urlValid = true
  if (state.transport === 'url') {
    try {
      urlValid = state.url.trim().length > 0 && new URL(state.url.trim()).protocol.startsWith('http')
    } catch {
      urlValid = false
    }
  }
  const headersValid = state.transport !== 'url' || headersToRecord(state.headers).valid
  const commandValid = state.transport === 'stdio' && state.command.trim().length > 0
  return {
    nameValid,
    nameAvailable,
    commandValid,
    envValid,
    urlValid,
    headersValid,
    ok: nameValid && nameAvailable && (state.transport === 'url' ? urlValid && headersValid : commandValid && envValid),
  }
}

/** Human-readable reasons the form cannot be submitted, in field order. */
function validationMessage(state: FormState, v: Validation): string {
  const problems: string[] = []
  const name = state.name.trim()
  if (!v.nameValid) {
    problems.push(name ? t('mcpAdd.nameInvalid') : t('mcpAdd.nameRequired'))
  } else if (!v.nameAvailable) {
    problems.push(t('mcpAdd.nameExists', { name }))
  }
  if (state.transport === 'url') {
    if (!v.urlValid) problems.push(t('mcpAdd.urlInvalid'))
    if (!v.headersValid) problems.push(t('mcpAdd.headerInvalid'))
  } else {
    if (!v.commandValid) problems.push(t('mcpAdd.commandRequired'))
    if (!v.envValid) problems.push(t('mcpAdd.envInvalid'))
  }
  return problems.join(t('mcpAdd.problemSeparator'))
}

interface Props {
  open: boolean
  existingNames: readonly string[]
  onClose: () => void
  /** `ok: false` → the save failed: a remote entry answered no handshake
   *  and was rolled back (nothing on disk), or stdio saved but couldn't
   *  connect. Either way the backend message surfaces inline. Throwing =
   *  hard failure the modal can't recover from (network down, duplicate
   *  name). */
  onSubmit: (payload: McpAddPayload) => Promise<{ ok: boolean; error?: string }>
  /** `null` = add (default). When set, the form is pre-seeded for
   *  editing and the parent routes the payload to mcp.update. */
  editing?: McpAddPayload | null
  /** Inspect mode — fields disabled, footer confirm hidden. Used for
   *  config-sourced entries the UI can't mutate. */
  readOnly?: boolean
}

function randomManifestNo(): string {
  const n = Math.floor(10000 + Math.random() * 89999)
  return `AWM-${n}`
}

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10).replace(/-/g, '.')
}

/** Live spawn preview — the exact command line the daemon would run. */
function buildSpawnLine(state: FormState): string {
  const head = state.command.trim()
  const tail = state.args.map(a => a.trim()).filter(Boolean)
  if (!head && tail.length === 0) return ''
  return [head, ...tail].join(' ')
}

/** Key/value editor for static request headers — two inputs per row so a
 *  pasted `Authorization: Bearer <key>` payload never gets split (the
 *  chip input would cut it on the space). */
function HeaderRows({
  rows,
  onChange,
  disabled,
}: {
  rows: HeaderRow[]
  onChange: (next: HeaderRow[]) => void
  disabled?: boolean
}): React.JSX.Element {
  const t = useT(NS)
  function patchAt(i: number, patch: Partial<HeaderRow>): void {
    onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)))
  }
  return (
    <div className={sc('header-rows')}>
      {rows.map((row, i) => (
        <div key={i} className={sc('header-rows-line')}>
          <TextInput
            value={row.key}
            placeholder="Authorization"
            aria-label={t('mcpAdd.headerNameAria', { index: i + 1 })}
            disabled={disabled}
            onValueChange={(v) => { patchAt(i, { key: v }) }}
          />
          <TextInput
            value={row.value}
            placeholder="Bearer <api_key>"
            aria-label={t('mcpAdd.headerValueAria', { index: i + 1 })}
            disabled={disabled}
            onValueChange={(v) => { patchAt(i, { value: v }) }}
          />
          {!disabled ? (
            <Button
              variant="ghost"
              iconOnly
              className="list-del"
              aria-label={t('mcpAdd.removeHeader')}
              title={t('mcpAdd.removeHeader')}
              onClick={() => { onChange(rows.filter((_, idx) => idx !== i)) }}
            >
              <Icon name="close" size={14} />
            </Button>
          ) : null}
        </div>
      ))}
      {!disabled ? (
        <Button
          variant="ghost"
          className={sc('header-rows-add')}
          onClick={() => { onChange([...rows, { key: '', value: '' }]) }}
        >
          <Icon name="plus" size={12} /> {t('mcpAdd.addHeader')}
        </Button>
      ) : null}
    </div>
  )
}

export function McpAddModal({
  open,
  existingNames,
  onClose,
  onSubmit,
  editing,
  readOnly = false,
}: Props): React.JSX.Element {
  const t = useT(NS)
  const [state, setState] = useState<FormState>(EMPTY)
  const [manifestNo] = useState(randomManifestNo)
  const [stampDate] = useState(todayStamp)

  // phase drives the seal + status line: success = dispatched (auto-close),
  // error = declined (stays open), saving = submitting.
  const { phase, error, submit, reset } = useSaveAction({
    minSavingMs: 1500,
    minSuccessMs: 1500,
    action: async () => {
      if (!validation.ok) throw new Error(validationMessage(state, validation) || t('mcpAdd.validationFailed'))
      const headerRecord = state.transport === 'url' ? headersToRecord(state.headers).record : undefined
      const payload: McpAddPayload =
        state.transport === 'url'
          ? {
            name: state.name.trim(),
            url: state.url.trim(),
            ...(state.oauth ? { auth: 'oauth' as const } : {}),
            ...(headerRecord ? { headers: headerRecord } : {}),
          }
          : {
            name: state.name.trim(),
            command: state.command.trim(),
            args: state.args.map(a => a.trim()).filter(Boolean),
            env: state.env.length ? envToRecord(state.env) : undefined,
          }
      // ONE handshake total: the save route mounts the row and its
      // initialize IS the verification. A remote entry that fails to
      // answer is rolled back server-side, so ok:false here means nothing
      // landed on disk; a stdio entry saves either way ("saved only").
      const result = await onSubmit(payload)
      if (!result.ok) {
        throw new Error(result.error ?? (state.transport === 'url' ? t('mcpAdd.connectFailed') : t('mcpAdd.savedConnectFailed')))
      }
      return result
    },
    onComplete: onClose,
  })
  const dispatched = phase === 'success'
  const declined = phase === 'error'

  // Any form edit after DECLINED clears the stale error (the user's
  // typing made the previous error message wrong) and re-enables the
  // submit gate. DISPATCHED is terminal, no reset.
  function patch(patch: Partial<FormState>): void {
    if (declined) reset()
    setState(prev => ({ ...prev, ...patch }))
  }

  const formFromProps: FormState = editing
    ? 'command' in editing
      ? {
        ...EMPTY,
        transport: 'stdio',
        name: editing.name,
        command: editing.command,
        args: editing.args,
        env: editing.env ? Object.entries(editing.env).map(([k, v]) => `${k}=${v}`) : [],
      }
      : {
        ...EMPTY,
        transport: 'url',
        name: editing.name,
        url: editing.url,
        headers: Object.entries(editing.headers ?? {}).map(([key, value]) => ({ key, value })),
        oauth: editing.auth === 'oauth',
      }
    : EMPTY
  // editing?.name + readOnly re-key this effect on any (re)open —
  // including amend→inspect transitions for the same server (name
  // unchanged but readOnly flips), which would otherwise leave the
  // prior phase on the inspect view.
  useEffect(() => {
    if (open) {
      setState(formFromProps)
      reset(true)
    }
  }, [open, editing?.name, readOnly])

  const validation = useMemo(
    () => validate(state, editing ? existingNames.filter(n => n !== editing.name) : existingNames),
    [state, existingNames, editing],
  )

  // Empty form → DRAFT. Anything else with errors → INVALID. All green → READY.
  // After a successful dispatch the seal locks to DISPATCHED, after a
  // connect failure it locks to DECLINED (stays open).
  const sealState = phaseToSealState(phase, validation.ok)

  // `inspect` locks the chrome to read-only; `amend` keeps the manifest
  // layout but routes to mcp.update instead of mcp.add.
  const mode = readOnly ? 'inspect' : editing ? 'amend' : 'dispatch'
  const remote = state.transport === 'url'

  const idleLabel = mode === 'amend'
    ? t('mcpAdd.idleAmend')
    : remote ? t('mcpAdd.idleConnectRemote') : t('mcpAdd.idleDispatchDaemon')
  const savingLabel = mode === 'amend'
    ? t('mcpAdd.savingAmending')
    : remote ? t('mcpAdd.savingHandshaking') : t('mcpAdd.savingDispatching')

  return (
    <Modal
      open={open}
      size="inspector"
      noEnterSubmit
      hideConfirm={readOnly}
      dataPhase={phase}
      confirmLoading={phase === 'saving'}
      error={phase === 'error'}
      onConfirm={() => {
        void submit()
      }}
      onOpenChange={onClose}
      title={
        <div className={sc('shell-header-wrap')}>
          <span className="shell-header">
            <span className="shell-header-eyebrow">
              {mode === 'inspect'
                ? t('mcpAdd.eyebrowInspect')
                : mode === 'amend'
                  ? t('mcpAdd.eyebrowAmend')
                  : t('mcpAdd.eyebrowDispatch')}
            </span>
            <span className="shell-header-id">{manifestNo}</span>
            <span className="shell-header-dot">·</span>
            <span className="shell-header-meta is-mono">{stampDate}</span>
            <span className="shell-header-spacer" />
            <span className="shell-header-stat">
              <strong>
                {readOnly
                  ? t('mcpAdd.statInspected')
                  : dispatched
                    ? mode === 'amend'
                      ? t('mcpAdd.statAmended')
                      : t('mcpAdd.statDispatched')
                    : declined
                      ? t('mcpAdd.statDeclined')
                      : validation.ok
                        ? t('mcpAdd.statReady')
                        : state.name.trim() === ''
                          ? t('mcpAdd.statDraft')
                          : t('mcpAdd.statInvalid')}
              </strong>
            </span>
          </span>
          <span
            className="manifest-status-line"
            key={phase}
            role={phase === 'error' ? 'alert' : undefined}
          >
            {readOnly ? (
              <span className="manifest-status-hint">{t('mcpAdd.readOnlyHint')}</span>
            ) : (
              <>
                {phase === 'saving' && (
                  <>
                    {mode === 'amend' ? t('mcpAdd.statusAmending') : t('mcpAdd.statusDispatching')}
                    <span className="manifest-status-dots" aria-hidden />
                  </>
                )}
                {phase === 'success' && (mode === 'amend' ? t('mcpAdd.archivedAmend') : t('mcpAdd.archived'))}
                {phase === 'error' && (error ? t('mcpAdd.failedWithError', { error }) : t('mcpAdd.failedHint'))}
                {phase === 'idle' && (
                  <span className="manifest-status-hint">{t('mcpAdd.submitHint', { idle: idleLabel })}</span>
                )}
              </>
            )}
          </span>
        </div>
      }
      confirmLabel={
        phase === 'saving' ? (
          savingLabel
        ) : phase === 'success' ? (
          <span className="manifest-confirm-content">
            <Icon name="check" size={14} /> {mode === 'amend' ? t('mcpAdd.confirmAmended') : t('mcpAdd.confirmDispatched')}
          </span>
        ) : phase === 'error' ? (
          <span className="manifest-confirm-content">
            <Icon name="alert-triangle" size={14} /> {t('mcpAdd.confirmFix')}
          </span>
        ) : (
          idleLabel
        )
      }
      confirmVariant="primary"
    >
      <ManifestHeader manifestNo={manifestNo} date={stampDate} />

      <div className="shell-body">
        <div className="shell-paper surface-canvas manifest-form">
          {readOnly ? null : (
            <div className={sc('manifest-transport')}>
              <Tabs
                items={[
                  { value: 'stdio', label: t('mcpAdd.transportStdio') },
                  { value: 'url', label: t('mcpAdd.transportUrl') },
                ]}
                value={state.transport}
                onValueChange={(transport) => { patch({ transport }) }}
              />
            </div>
          )}
          <Row
            index={1}
            label={t('mcpAdd.fieldName')}
            hint={t('mcpAdd.hintName')}
            complete={!!state.name.trim() && validation.nameAvailable}
            invalid={!!state.name.trim() && !validation.nameAvailable}
          >
            <TextInput
              id="m-name"
              value={state.name}
              placeholder={remote ? 'linear' : 'github-mcp'}
              disabled={readOnly}
              onValueChange={(v) => { patch({ name: v }) }}
            />
          </Row>
          {remote ? (
            <>
              <Row
                index={2}
                label={t('mcpAdd.fieldUrl')}
                hint={t('mcpAdd.hintUrl')}
                complete={validation.urlValid}
                invalid={!!state.url.trim() && !validation.urlValid}
              >
                <TextInput
                  id="m-url"
                  value={state.url}
                  placeholder="https://mcp.example.com/mcp"
                  disabled={readOnly}
                  onValueChange={(v) => { patch({ url: v }) }}
                />
              </Row>
              <Row
                index={3}
                label={t('mcpAdd.fieldHeaders')}
                hint={t('mcpAdd.hintHeaders')}
                complete={state.headers.length > 0 && validation.headersValid}
                invalid={state.headers.length > 0 && !validation.headersValid}
              >
                <HeaderRows rows={state.headers} disabled={readOnly} onChange={(headers) => { patch({ headers }) }} />
              </Row>
              <Row
                index={4}
                label={t('mcpAdd.fieldAuth')}
                hint={
                  state.oauth
                    ? t('mcpAdd.hintAuthOauth')
                    : t('mcpAdd.hintAuthHeader')
                }
                complete={state.oauth}
              >
                {readOnly ? null : (
                  <Tabs
                    items={[
                      { value: 'header', label: t('mcpAdd.authHeader') },
                      { value: 'oauth', label: t('mcpAdd.authOauth') },
                    ]}
                    value={state.oauth ? 'oauth' : 'header'}
                    onValueChange={(v) => { patch({ oauth: v === 'oauth' }) }}
                  />
                )}
              </Row>
            </>
          ) : (
            <>
              <Row
                index={2}
                label={t('mcpAdd.fieldCommand')}
                hint={t('mcpAdd.hintCommand')}
                complete={!!state.command.trim() && validation.commandValid}
                invalid={!!state.command.trim() && !validation.commandValid}
              >
                <TextInput
                  id="m-cmd"
                  value={state.command}
                  placeholder="/usr/local/bin/github-mcp"
                  disabled={readOnly}
                  onValueChange={(v) => { patch({ command: v }) }}
                />
              </Row>
              <Row
                index={3}
                label={t('mcpAdd.fieldArguments')}
                hint={t('mcpAdd.hintArguments')}
                complete={state.args.length > 0}
              >
                <ChipInput
                  readOnly={readOnly}
                  values={state.args}
                  onValueChange={(v) => { patch({ args: v }) }}
                  placeholder="-y @modelcontextprotocol/server-github"
                  hint={t('mcpAdd.chipHint')}
                />
              </Row>
              <Row
                index={4}
                label={t('mcpAdd.fieldEnvironment')}
                hint={t('mcpAdd.hintEnvironment')}
                complete={state.env.length > 0 && validation.envValid}
                invalid={state.env.length > 0 && !validation.envValid}
              >
                <ChipInput
                  readOnly={readOnly}
                  values={state.env}
                  onValueChange={(v) => { patch({ env: v }) }}
                  placeholder="GITHUB_TOKEN=ghp_xxx"
                  hint={t('mcpAdd.chipHint')}
                />
              </Row>
            </>
          )}
        </div>

        <aside className={sc('shell-aside manifest-aside')}>
          <TelemetryPane
            state={state}
            remote={remote}
            envValid={validation.envValid}
            headersValid={validation.headersValid}
          />
          <div className={sc('manifest-stamp-stage')}>
            <InspectorSeal
              state={readOnly ? 'dispatched' : sealState}
              topArc={t('mcpAdd.sealTop')}
              bottomArc={t('mcpAdd.sealBottom', { date: stampDate })}
              centerStamp={
                readOnly
                  ? t('mcpAdd.statInspected')
                  : sealState === 'dispatched'
                    ? mode === 'amend'
                      ? t('mcpAdd.statAmended')
                      : t('mcpAdd.statDispatched')
                    : sealState === 'declined'
                      ? t('mcpAdd.statDeclined')
                      : sealState === 'ready'
                        ? t('mcpAdd.statReady')
                        : sealState === 'invalid'
                          ? t('mcpAdd.statInvalid')
                          : t('mcpAdd.statDraft')
              }
              subNote={
                readOnly
                  ? t('mcpAdd.sealNoteInspect')
                  : sealState === 'dispatched'
                    ? t('mcpAdd.sealNoteAmended')
                    : sealState === 'declined'
                      ? t('mcpAdd.sealNoteDeclined')
                      : sealState === 'ready'
                        ? t('mcpAdd.sealNoteReady')
                        : sealState === 'invalid'
                          ? t('mcpAdd.sealNoteInvalid')
                          : t('mcpAdd.sealNoteDraft')
              }
            />
            {phase === 'success' && <span className={sc('manifest-burst')} aria-hidden />}
            {phase === 'success' && (
              <span className={sc('manifest-sparkles')} aria-hidden>
                <i style={{ ['--tx' as string]: '52px', ['--ty' as string]: '-20px', ['--d' as string]: '0s' }} />
                <i style={{ ['--tx' as string]: '26px', ['--ty' as string]: '-46px', ['--d' as string]: '0.06s' }} />
                <i style={{ ['--tx' as string]: '-26px', ['--ty' as string]: '-46px', ['--d' as string]: '0.12s' }} />
                <i style={{ ['--tx' as string]: '-52px', ['--ty' as string]: '-20px', ['--d' as string]: '0.18s' }} />
                <i style={{ ['--tx' as string]: '-40px', ['--ty' as string]: '24px', ['--d' as string]: '0.24s' }} />
                <i style={{ ['--tx' as string]: '40px', ['--ty' as string]: '24px', ['--d' as string]: '0.30s' }} />
              </span>
            )}
          </div>
          <ScoreLine state={state} validation={validation} remote={remote} />
        </aside>
      </div>
    </Modal>
  )
}

// ─── Manifest header (stamp band) ────────────────────────────────
function ManifestHeader({ manifestNo, date }: { manifestNo: string; date: string }): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className={sc('manifest-header')}>
      <div className={sc('manifest-header-strip')}>
        <div className={sc('manifest-stamp')}>
          <span className={sc('manifest-stamp-label')}>{t('mcpAdd.manifestNo')}</span>
          <span className={sc('manifest-stamp-value')}>{manifestNo}</span>
        </div>
        <div className={sc('manifest-stamp')}>
          <span className={sc('manifest-stamp-label')}>{t('mcpAdd.date')}</span>
          <span className={sc('manifest-stamp-value')}>{date}</span>
        </div>
        <div className={sc('manifest-stamp')}>
          <span className={sc('manifest-stamp-label')}>{t('mcpAdd.origin')}</span>
          <span className={sc('manifest-stamp-value')}>{t('mcpAdd.originLocal')}</span>
        </div>
      </div>
    </div>
  )
}

// ─── Logbook field row ───────────────────────────────────────────
function Row({
  index,
  label,
  hint,
  complete,
  invalid,
  children,
}: {
  index: number
  label: string
  hint: string
  complete: boolean
  invalid?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={`manifest-row${invalid ? ' is-invalid' : ''}${complete ? ' is-complete' : ''}`}
      style={{ '--row-delay': `${(index - 1) * 70}ms` } as React.CSSProperties}
    >
      <div className="manifest-row-marker">
        <span className="manifest-row-tick" aria-hidden>
          {invalid
            ? <Icon name="alert-triangle" size={14} />
            : complete
              ? <Icon name="check" size={14} />
              : <span className="manifest-row-dot" />}
        </span>
      </div>
      <div className="manifest-row-label">
        <span className="manifest-row-ordinal">{String(index).padStart(2, '0')}</span>
        <strong>{label}</strong>
      </div>
      <div className="manifest-row-hint">{hint}</div>
      <div className="manifest-row-input">{children}</div>
    </div>
  )
}

// ─── Live telemetry board ────────────────────────────────────────
function TelemetryPane({
  state,
  remote,
  envValid,
  headersValid,
}: {
  state: FormState
  remote: boolean
  envValid: boolean
  headersValid: boolean
}): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className={sc('telemetry')}>
      <div className={sc('telemetry-head')}>
        <span className={sc('telemetry-live')} aria-hidden />
        {remote ? t('mcpAdd.telemetryHandshake') : t('mcpAdd.telemetrySpawn')}
      </div>
      <div className={sc('telemetry-body')}>
        {remote ? (
          state.url.trim() ? (
            <>
              <div className={sc('telemetry-line telemetry-line--prompt')}>{t('mcpAdd.telemetryPost')}</div>
              <div className={sc('telemetry-line')}>
                <span className={sc('telemetry-prompt')}>↗ </span>
                <span>{state.url.trim()}</span>
              </div>
              {state.headers
                .filter(h => h.key.trim())
                .map((h, i) => (
                  <div className={sc('telemetry-line')} key={i}>
                    <span className={sc('telemetry-prompt')}> </span>
                    <span>{h.key.trim()}: ★★★</span>
                  </div>
                ))}
            </>
          ) : (
            <div className={sc('telemetry-empty')}>{t('mcpAdd.telemetryAwaitEndpoint')}</div>
          )
        ) : buildSpawnLine(state) ? (
          <>
            <div className={sc('telemetry-line telemetry-line--prompt')}>{t('mcpAdd.telemetrySpawnCmd')}</div>
            <div className={sc('telemetry-line')}>
              <span className={sc('telemetry-prompt')}>$ </span>
              <span>{buildSpawnLine(state)}</span>
            </div>
          </>
        ) : (
          <div className={sc('telemetry-empty')}>{t('mcpAdd.telemetryAwaitStream')}</div>
        )}
        {!remote && state.env.length > 0 ? (
          <div className={sc('telemetry-env')}>
            {t('mcpAdd.telemetryEnvCount', { count: state.env.length })}
            {envValid ? '' : t('mcpAdd.envKeyInvalid')}
          </div>
        ) : null}
        {remote && state.headers.length > 0 ? (
          <div className={sc('telemetry-env')}>
            {t('mcpAdd.telemetryHeaderCount', { count: state.headers.filter(h => h.key.trim()).length })}
            {headersValid ? '' : t('mcpAdd.headersInvalid')}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function ScoreLine({
  state,
  validation,
  remote,
}: {
  state: FormState
  validation: Validation
  remote: boolean
}): React.JSX.Element {
  const t = useT(NS)
  const nameState =
    state.name.trim() === '' ? 'pending' : validation.nameValid && validation.nameAvailable ? 'ok' : 'fail'
  const cmdState = remote
    ? state.url.trim() === ''
      ? 'pending'
      : validation.urlValid
        ? 'ok'
        : 'fail'
    : state.command.trim() === ''
      ? 'pending'
      : validation.commandValid
        ? 'ok'
        : 'fail'

  return (
    <div className={sc('score-line')} aria-label={t('mcpAdd.scoreAria')}>
      <ScoreItem label={t('mcpAdd.scoreName')} state={nameState} />
      <ScoreItem
        label={t('mcpAdd.scoreUnique')}
        state={nameState === 'ok' ? 'ok' : nameState === 'fail' ? 'fail' : 'pending'}
        extra={!validation.nameAvailable && validation.nameValid ? t('mcpAdd.scoreTaken') : undefined}
      />
      <ScoreItem label={remote ? t('mcpAdd.scoreUrl') : t('mcpAdd.scoreCmd')} state={cmdState} />
      {remote ? (
        <ScoreItem
          label={t('mcpAdd.scoreHeaders')}
          state={state.headers.length === 0 ? 'pending' : validation.headersValid ? 'ok' : 'fail'}
          extra={state.headers.length > 0 ? ` · ${state.headers.length}` : undefined}
        />
      ) : (
        <>
          <ScoreItem
            label={t('mcpAdd.scoreArgs')}
            state={state.args.length === 0 ? 'pending' : 'ok'}
            extra={state.args.length > 0 ? ` · ${state.args.length}` : undefined}
          />
          <ScoreItem
            label={t('mcpAdd.scoreEnv')}
            state={state.env.length === 0 ? 'pending' : validation.envValid ? 'ok' : 'fail'}
            extra={state.env.length > 0 ? ` · ${state.env.length}` : undefined}
          />
        </>
      )}
    </div>
  )
}

function ScoreItem({
  label,
  state,
  extra,
}: {
  label: string
  state: 'ok' | 'fail' | 'pending'
  extra?: string
}): React.JSX.Element {
  const mark = state === 'ok' ? 'check' : state === 'fail' ? 'close' : 'minus'
  return (
    <span className={state}>
      <Icon name={mark} size={12} /> {label}
      {extra ?? ''}
    </span>
  )
}
