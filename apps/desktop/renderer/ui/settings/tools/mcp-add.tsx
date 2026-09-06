// Modal covers three modes that share one chrome:
//   - dispatch (add): blank form → mcp.add
//   - amend    (edit): pre-seeded → mcp.update
//   - inspect  (read-only): config-sourced entries the UI can't mutate;
//                          backend's POST /:id/toggle refuses them with 403
// Validation is pure; row state is derived, never set by hand. Backend
// errors surface inline — we never toast; this modal owns the UX.

import { useEffect, useMemo, useState } from 'react';
import { Modal, TextInput, ChipInput } from '@renderer/ui/primitives';
import { useSaveAction, phaseToSealState } from '@renderer/ui/hooks/use-save-action';
import { InspectorSeal } from '@renderer/ui/components/inspector-seal';
import css from '../tools-panel.module.css';
import { makeScoped } from '../scoped';

const sc = makeScoped(css);

export interface McpAddPayload {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

interface FormState {
  name: string;
  command: string;
  args: string[];
  env: string[];
}

const EMPTY: FormState = {
  name: '',
  command: '',
  args: [],
  env: [],
};

/** env[] (["KEY=val", ...]) → Record the backend expects. Lines
 *  without `=` are silently dropped — they're caught by validation. */
function envToRecord(env: string[]): Record<string, string> {
  const r: Record<string, string> = {};
  for (const line of env) {
    const i = line.indexOf('=');
    if (i > 0) r[line.slice(0, i)] = line.slice(i + 1);
  }
  return r;
}

interface Validation {
  ok: boolean;
  nameValid: boolean;
  nameAvailable: boolean;
  commandValid: boolean;
  envValid: boolean;
}

function validate(state: FormState, existing: readonly string[]): Validation {
  const name = state.name.trim();
  const command = state.command.trim();
  const nameValid = /^[a-zA-Z0-9._-]+$/.test(name);
  // In edit mode the original name is allowed to stay (so the user
  // can change command/args without renaming); any OTHER existing
  // name still collides. Caller passes `existing` already filtered.
  const nameAvailable = nameValid && !existing.includes(name);
  const commandValid = command.length > 0;
  const envValid = state.env.length === 0 || state.env.every((line) => /^[A-Z_][A-Z0-9_]*=/.test(line));
  return {
    nameValid,
    nameAvailable,
    commandValid,
    envValid,
    ok: nameValid && nameAvailable && commandValid && envValid,
  };
}

interface Props {
  open: boolean;
  existingNames: readonly string[];
  onClose: () => void;
  /** `ok: false` → backend saved the manifest but the connect probe
   *  failed; the modal stamps DECLINED and surfaces the backend error
   *  inline. Throwing = hard failure the modal can't recover from
   *  (network down, duplicate name). */
  onSubmit: (payload: McpAddPayload) => Promise<{ ok: boolean; error?: string }>;
  /** `null` = add (default). When set, the form is pre-seeded for
   *  editing and the parent routes the payload to mcp.update. */
  editing?: McpAddPayload | null;
  /** Inspect mode — fields disabled, footer hidden. Used for
   *  config-sourced entries the UI can't mutate. */
  readOnly?: boolean;
}

function randomManifestNo(): string {
  const n = Math.floor(10000 + Math.random() * 89999);
  return `AWM-${n}`;
}

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10).replace(/-/g, '.');
}

/** Live telemetry command preview lines. */
function buildTerminalLines(state: FormState): string[] {
  const head = state.command.trim();
  const tail = state.args.map((a) => a.trim()).filter(Boolean);
  if (!head && tail.length === 0) return [];
  return [head, ...tail];
}

export function McpAddModal({
  open,
  existingNames,
  onClose,
  onSubmit,
  editing,
  readOnly = false,
}: Props): React.JSX.Element {
  const [state, setState] = useState<FormState>(EMPTY);
  const [manifestNo] = useState(randomManifestNo);
  const [stampDate] = useState(todayStamp);

  // phase drives the seal + status line: success = dispatched (auto-close),
  // error = declined (stays open), saving = submitting.
  const { phase, error, submit, reset } = useSaveAction({
    // Matches cron-editor's timing so the burst + sparkles play out
    // fully before the modal auto-closes.
    minSavingMs: 1500,
    minSuccessMs: 1500,
    action: async () => {
      if (!validation.ok) throw new Error('校验未通过');
      const result = await onSubmit({
        name: state.name.trim(),
        command: state.command.trim(),
        args: state.args.map((a) => a.trim()).filter(Boolean),
        env: state.env.length ? envToRecord(state.env) : undefined,
      });
      // Only stamp DISPATCHED when the backend reports a live
      // connection. A `status: 'error'` save returns ok:true from the
      // IPC (manifest landed on disk) but the connect probe failed —
      // throw so the hook lands in 'error' and the modal stays open.
      if (!result.ok) throw new Error(result.error ?? 'manifest 已保存，但连接失败');
      return result;
    },
    onComplete: onClose,
  });
  const dispatched = phase === 'success';
  const declined = phase === 'error';

  // Any form edit after DECLINED clears the stale error (the user's
  // typing made the previous error message wrong) and re-enables the
  // submit gate. DISPATCHED is terminal, no reset.
  function patch(patch: Partial<FormState>): void {
    if (declined) reset();
    setState((prev) => ({ ...prev, ...patch }));
  }

  const formFromProps: FormState = editing
    ? {
        name: editing.name,
        command: editing.command ?? '',
        args: editing.args ?? [],
        env: editing.env ? Object.entries(editing.env).map(([k, v]) => `${k}=${v}`) : [],
      }
    : EMPTY;
  // editing?.name + readOnly re-key this effect on any (re)open —
  // including amend→inspect transitions for the same server (name
  // unchanged but readOnly flips), which would otherwise leave the
  // prior phase on the inspect view.
  useEffect(() => {
    if (open) {
      setState(formFromProps);
      reset(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing?.name, readOnly]);

  const validation = useMemo(
    () => validate(state, editing ? existingNames.filter((n) => n !== editing.name) : existingNames),
    [state, existingNames, editing]
  );
  const terminalLines = useMemo(() => buildTerminalLines(state), [state]);

  // Empty form → DRAFT. Anything else with errors → INVALID. All green → READY.
  // After a successful dispatch the seal locks to DISPATCHED, after a
  // connect failure it locks to DECLINED (stays open). Mapped through
  // the shared `phaseToSealState` helper so cron-editor can reuse the
  // same logic.
  const sealState = phaseToSealState(
    phase,
    validation.ok ||
      (validation.nameValid && validation.nameAvailable && validation.commandValid && validation.envValid)
  );

  // `inspect` locks the chrome to read-only; `amend` keeps the same
  // airway-bill layout but routes to mcp.update instead of mcp.add.
  const mode = readOnly ? 'inspect' : editing ? 'amend' : 'dispatch';

  return (
    <div className="cron-modal-host" data-phase={phase}>
      {phase === 'error' && <div className="cron-vignette" aria-hidden />}
      <Modal
        open={open}
        size="inspector"
        title={
          <div className={sc('shell-header-wrap')}>
            <span className="shell-header">
              <span className="shell-header-eyebrow">
                {mode === 'inspect'
                  ? 'INSPECT · MCP MANIFEST'
                  : mode === 'amend'
                    ? 'AMEND · MCP MANIFEST'
                    : 'DISPATCH · MCP DAEMON'}
              </span>
              <span className="shell-header-id">{manifestNo}</span>
              <span className="shell-header-dot">·</span>
              <span className="shell-header-meta is-mono">{stampDate}</span>
              <span className="shell-header-spacer" />
              <span className="shell-header-stat">
                <strong>
                  {readOnly
                    ? 'INSPECTED'
                    : dispatched
                      ? mode === 'amend'
                        ? 'AMENDED'
                        : 'DISPATCHED'
                      : declined
                        ? 'DECLINED'
                        : validation.ok
                          ? 'READY'
                          : state.name.trim() === ''
                            ? 'DRAFT'
                            : 'INVALID'}
                </strong>
              </span>
            </span>
            <span className="cron-status-line" key={phase}>
              {readOnly ? (
                <span className="cron-status-line--hint">来源 config.json · 只读查看 · 编辑请改 config.json</span>
              ) : (
                <>
                  {phase === 'saving' && (
                    <>
                      {mode === 'amend' ? 'AMEND' : 'DISPATCH'}中
                      {/* ✶ glyph — replaces the legacy three-dot spinner. */}
                      <span className="cron-status-dots" aria-hidden />
                    </>
                  )}
                  {phase === 'success' && (mode === 'amend' ? '已归档至 manifest 库' : '已归档')}
                  {phase === 'error' && (error ? `未成：${error}` : '未成，请修正 manifest')}
                  {phase === 'idle' && (
                    <span className="cron-status-line--hint">
                      点击右下「{mode === 'amend' ? 'AMEND MANIFEST' : 'DISPATCH DAEMON'}」以提交
                    </span>
                  )}
                </>
              )}
            </span>
          </div>
        }
        confirmLabel={
          phase === 'saving' ? (
            <span className="cron-confirm-content">
              {/* ✶ glyph + breath animation. */}
              <span className="cron-confirm-dots" aria-hidden />
              {mode === 'amend' ? 'AMENDING…' : 'DISPATCHING…'}
            </span>
          ) : phase === 'success' ? (
            <span className="cron-confirm-content">{mode === 'amend' ? 'AMENDED ✓' : 'DISPATCHED ✓'}</span>
          ) : phase === 'error' ? (
            'FIX MANIFEST'
          ) : mode === 'amend' ? (
            'AMEND MANIFEST'
          ) : (
            'DISPATCH DAEMON'
          )
        }
        confirmVariant="primary"
        noEnterSubmit
        hideConfirm={readOnly}
        onConfirm={() => {
          void submit();
        }}
        onClose={onClose}
      >
        <ManifestHeader manifestNo={manifestNo} date={stampDate} />

        <div className="shell-body">
          <div className="shell-paper surface-canvas manifest-form">
            <Row
              index={1}
              label="Name"
              hint="unique slug · letters / digits / . _ - only"
              complete={!!state.name.trim() && validation.nameAvailable}
              invalid={!!state.name.trim() && !validation.nameAvailable}
            >
              <TextInput
                id="m-name"
                value={state.name}
                placeholder="github-mcp"
                disabled={readOnly}
                onChange={(v) => patch({ name: v })}
              />
            </Row>
            <Row
              index={2}
              label="Command"
              hint="absolute path or resolvable on $PATH"
              complete={!!state.command.trim() && validation.commandValid}
              invalid={!!state.command.trim() && !validation.commandValid}
            >
              <TextInput
                id="m-cmd"
                value={state.command}
                placeholder="/usr/local/bin/github-mcp"
                disabled={readOnly}
                onChange={(v) => patch({ command: v })}
              />
            </Row>
            <Row
              index={3}
              label="Arguments"
              hint="one per line · enter / comma / space"
              complete={state.args.length > 0}
            >
              <ChipInput
                readOnly={readOnly}
                values={state.args}
                onChange={(v) => patch({ args: v })}
                placeholder="-y @modelcontextprotocol/server-github"
                hint="add another"
              />
            </Row>
            <Row
              index={4}
              label="Environment"
              hint="KEY=VALUE · KEY must be UPPERCASE_SNAKE"
              complete={state.env.length > 0 && validation.envValid}
              invalid={state.env.length > 0 && !validation.envValid}
            >
              <ChipInput
                readOnly={readOnly}
                values={state.env}
                onChange={(v) => patch({ env: v })}
                placeholder="GITHUB_TOKEN=ghp_xxx"
                hint="add another"
              />
            </Row>
            {error && !readOnly ? <p className={sc('manifest-error')}>{error}</p> : null}
          </div>

          <aside className={sc('shell-aside manifest-aside')}>
            <TelemetryPane lines={terminalLines} envCount={state.env.length} envValid={validation.envValid} />
            <InspectorSeal
              state={readOnly ? 'dispatched' : sealState}
              topArc="★ PORT AUTHORITY · LUCKY ★"
              bottomArc={`★ INSPECTOR · ${stampDate} ★`}
              centerStamp={
                readOnly
                  ? 'INSPECTED'
                  : sealState === 'dispatched'
                    ? mode === 'amend'
                      ? 'AMENDED'
                      : 'DISPATCHED'
                    : sealState === 'declined'
                      ? 'DECLINED'
                      : sealState === 'ready'
                        ? 'READY'
                        : sealState === 'invalid'
                          ? 'INVALID'
                          : 'DRAFT'
              }
              subNote={
                readOnly
                  ? 'registered · read-only'
                  : sealState === 'dispatched'
                    ? 'cleared · stamp affixed'
                    : sealState === 'declined'
                      ? 'connection refused · saved only'
                      : sealState === 'ready'
                        ? 'cleared for dispatch'
                        : sealState === 'invalid'
                          ? 'requires correction'
                          : 'awaiting declaration'
              }
            />
            {phase === 'success' && <span className="cron-burst-ring" aria-hidden />}
            {phase === 'success' && (
              <span className="cron-sparkles" aria-hidden>
                <i style={{ ['--tx' as string]: '52px', ['--ty' as string]: '-20px', ['--d' as string]: '0s' }} />
                <i style={{ ['--tx' as string]: '26px', ['--ty' as string]: '-46px', ['--d' as string]: '0.06s' }} />
                <i style={{ ['--tx' as string]: '-26px', ['--ty' as string]: '-46px', ['--d' as string]: '0.12s' }} />
                <i style={{ ['--tx' as string]: '-52px', ['--ty' as string]: '-20px', ['--d' as string]: '0.18s' }} />
                <i style={{ ['--tx' as string]: '-40px', ['--ty' as string]: '24px', ['--d' as string]: '0.24s' }} />
                <i style={{ ['--tx' as string]: '40px', ['--ty' as string]: '24px', ['--d' as string]: '0.30s' }} />
              </span>
            )}
            <ScoreLine state={state} validation={validation} />
          </aside>
        </div>
      </Modal>
    </div>
  );
}

// ─── Manifest header (cream paper strip with stamp cards) ────────
function ManifestHeader({ manifestNo, date }: { manifestNo: string; date: string }): React.JSX.Element {
  return (
    <div className={sc('manifest-header')}>
      <div className={sc('manifest-header-strip')}>
        <div className={sc('manifest-stamp')}>
          <span className={sc('manifest-stamp-label')}>MANIFEST NO.</span>
          <span className={sc('manifest-stamp-value')}>{manifestNo}</span>
        </div>
        <div className={sc('manifest-stamp')}>
          <span className={sc('manifest-stamp-label')}>DATE</span>
          <span className={sc('manifest-stamp-value')}>{date}</span>
        </div>
        <div className={sc('manifest-stamp')}>
          <span className={sc('manifest-stamp-label')}>ORIGIN</span>
          <span className={sc('manifest-stamp-value')}>LOCAL · PET</span>
        </div>
      </div>
    </div>
  );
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
  index: number;
  label: string;
  hint: string;
  complete: boolean;
  invalid?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div
      className={`manifest-row${invalid ? ' is-invalid' : ''}${complete ? ' is-complete' : ''}`}
      style={{ '--row-delay': `${(index - 1) * 70}ms` } as React.CSSProperties}
    >
      <div className="manifest-row-marker">
        <span className="manifest-row-tick" aria-hidden>
          {complete ? '☑' : '☐'}
        </span>
      </div>
      <div className="manifest-row-label">
        <span className="manifest-row-ordinal">{String(index).padStart(2, '0')}</span>
        <strong>{label}</strong>
      </div>
      <div className="manifest-row-hint">{hint}</div>
      <div className="manifest-row-input">{children}</div>
    </div>
  );
}

// ─── Live telemetry pane ─────────────────────────────────────────
function TelemetryPane({
  lines,
  envCount,
  envValid,
}: {
  lines: string[];
  envCount: number;
  envValid: boolean;
}): React.JSX.Element {
  return (
    <div className={sc('telemetry')}>
      <div className={sc('telemetry-head')}>
        <span className={sc('telemetry-live')} aria-hidden />
        LIVE TELEMETRY · SPAWN
      </div>
      <div className={sc('telemetry-body')}>
        {lines.length === 0 ? (
          <div className={sc('telemetry-empty')}>awaiting telemetry stream…</div>
        ) : (
          <>
            <div className={sc('telemetry-line telemetry-line--prompt')}>$ spawn daemon --live</div>
            {lines.map((line, i) => (
              <div className={sc('telemetry-line')} key={i}>
                <span className={sc('telemetry-prompt')}>{i === 0 ? '$ ' : '  '}</span>
                <span>{line}</span>
              </div>
            ))}
          </>
        )}
        {envCount > 0 ? (
          <div className={sc('telemetry-env')}>
            env: <strong>{envCount}</strong> var{envCount === 1 ? '' : 's'}
            {envValid ? '' : ' · KEY 格式错误'}
          </div>
        ) : null}
      </div>
    </div>
  );
}

// Local `todayStamp` kept here — the seal still needs today's date.

function ScoreLine({ state, validation }: { state: FormState; validation: Validation }): React.JSX.Element {
  const nameState =
    state.name.trim() === '' ? 'pending' : validation.nameValid && validation.nameAvailable ? 'ok' : 'fail';
  const commandState = state.command.trim() === '' ? 'pending' : validation.commandValid ? 'ok' : 'fail';
  const argsState = state.args.length === 0 ? 'pending' : 'ok';
  const envState = state.env.length === 0 ? 'pending' : validation.envValid ? 'ok' : 'fail';

  return (
    <div className={sc('score-line')} aria-label="校验结果">
      <ScoreItem label="name" state={nameState} />
      <ScoreItem
        label="unique"
        state={nameState === 'ok' ? 'ok' : nameState === 'fail' ? 'fail' : 'pending'}
        extra={!validation.nameAvailable && validation.nameValid ? ' · taken' : undefined}
      />
      <ScoreItem label="cmd" state={commandState} />
      <ScoreItem label="args" state={argsState} extra={state.args.length > 0 ? ` · ${state.args.length}` : undefined} />
      <ScoreItem label="env" state={envState} extra={state.env.length > 0 ? ` · ${state.env.length}` : undefined} />
    </div>
  );
}

function ScoreItem({
  label,
  state,
  extra,
}: {
  label: string;
  state: 'ok' | 'fail' | 'pending';
  extra?: string;
}): React.JSX.Element {
  const mark = state === 'ok' ? '✓' : state === 'fail' ? '✕' : '○';
  return (
    <span className={state}>
      {mark} {label}
      {extra ?? ''}
    </span>
  );
}
