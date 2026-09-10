// Gateway config editor — CRUD over the plugin's GatewayConfig draft. The
// platform selector lists only adapters the plugin actually ships; credential
// fields follow each adapter's real config surface (token / extra.*), and
// secrets render masked (gateway.json stores them in plaintext). All edits
// mutate the draft via onChange — the panel owns persistence (single PUT).
import { useState } from 'react';
import { IconPlusOutline16, IconRefreshOutline16, IconTrashOutline16 } from '@deepseek-ai/dsh-client-ui-primitives';
import { Badge, Button, Dropdown, TextArea, TextInput, Toggle } from '@renderer/ui/primitives';
import type { GatewayConfig, GatewayPlatformStatus, PlatformConfig } from '@renderer/apis/gateway';
import css from '../gateway-panel.module.css';
import { makeScoped } from '../scoped';
import { defaultPlatformConfig } from './defaults';
import { platformMeta } from './platform';
import { PlatformMark } from './platform-mark';

const m = makeScoped(css);

interface FieldSpec {
  /** 'token' targets the top-level field; anything else lands in extra. */
  key: string;
  label: string;
  secret?: boolean;
  json?: boolean;
}

/** Only platforms with a shipped adapter are offered (the Platform union is
 *  wider, but those entries have no connector). Labels + icons live in
 *  PLATFORM_META. */
const PLATFORM_SPECS: Record<string, { fields: FieldSpec[] }> = {
  telegram: { fields: [{ key: 'token', label: 'Bot Token', secret: true }] },
  discord: { fields: [{ key: 'token', label: 'Bot Token', secret: true }] },
  feishu: {
    fields: [
      { key: 'app_id', label: 'App ID' },
      { key: 'app_secret', label: 'App Secret', secret: true },
    ],
  },
  wecom: {
    fields: [
      { key: 'bot_id', label: 'Bot ID' },
      { key: 'secret', label: 'Secret', secret: true },
    ],
  },
  dingtalk: {
    fields: [
      { key: 'client_id', label: 'Client ID' },
      { key: 'client_secret', label: 'Client Secret', secret: true },
    ],
  },
  weixin: {
    fields: [
      { key: 'token', label: 'Token', secret: true },
      { key: 'base_url', label: 'API Base URL（可选）' },
    ],
  },
  qqbot: {
    fields: [
      { key: 'app_id', label: 'App ID' },
      { key: 'client_secret', label: 'Client Secret', secret: true },
    ],
  },
  webhook: { fields: [{ key: 'routes', label: 'Routes（JSON：[{path, secret, prompt}]）', json: true }] },
};

const REPLY_TO_ITEMS = [
  { value: 'off', label: '关闭' },
  { value: 'first', label: '仅首条' },
  { value: 'all', label: '全部' },
];

const RESET_MODE_ITEMS = [
  { value: 'none', label: '不重置' },
  { value: 'daily', label: '每日定时' },
  { value: 'idle', label: '空闲超时' },
  { value: 'both', label: '定时 + 空闲' },
];

const StateBadge = ({ state }: { state?: string }): React.JSX.Element | null => {
  if (state === 'connected') return <Badge variant="success">已连接</Badge>;
  if (state === 'error') return <Badge variant="error">出错</Badge>;
  if (state === 'disabled') return <Badge variant="neutral">已停用</Badge>;
  return null;
};

/** Free-text JSON field — writes only valid JSON into the draft; invalid
 *  input stays in the local buffer with an error hint. */
function JsonField({
  value,
  onChange,
  label,
}: {
  value: unknown;
  onChange: (v: unknown) => void;
  label: string;
}): React.JSX.Element {
  const [text, setText] = useState<string | null>(null);
  const external = JSON.stringify(value ?? [], null, 2);
  const current = text ?? external;
  const invalid = text !== null;
  return (
    <label className={m('gw-field')}>
      <span className={m('gw-field-label')}>
        {label}
        {invalid && ' （JSON 无效，未应用）'}
      </span>
      <TextArea
        value={current}
        rows={5}
        onChange={(v) => {
          setText(v);
          try {
            const parsed = JSON.parse(v) as unknown;
            onChange(parsed);
            setText(null);
          } catch {
            /* keep buffering until it parses */
          }
        }}
        spellCheck={false}
      />
    </label>
  );
}

interface Props {
  draft: GatewayConfig;
  onChange: (next: GatewayConfig) => void;
  statusByPlatform: Map<string, GatewayPlatformStatus>;
  onReconnect: (platform: string) => void;
  reconnecting: string | null;
}

export function PlatformForm({
  draft,
  onChange,
  statusByPlatform,
  onReconnect,
  reconnecting,
}: Props): React.JSX.Element {
  const names = Object.keys(draft.platforms);
  const [selected, setSelected] = useState<string>(names[0] ?? '');
  const current = selected ? draft.platforms[selected] : undefined;
  const spec = selected ? PLATFORM_SPECS[selected] : undefined;
  const st = statusByPlatform.get(selected);

  const patchCurrent = (patch: Partial<PlatformConfig>): void => {
    if (!current) return;
    onChange({ ...draft, platforms: { ...draft.platforms, [selected]: { ...current, ...patch } } });
  };
  const patchExtra = (key: string, value: unknown): void => {
    if (!current) return;
    patchCurrent({ extra: { ...current.extra, [key]: value } });
  };
  const addPlatform = (name: string): void => {
    if (!name || draft.platforms[name]) return;
    onChange({ ...draft, platforms: { ...draft.platforms, [name]: defaultPlatformConfig() } });
    setSelected(name);
  };
  const removePlatform = (name: string): void => {
    const platforms = { ...draft.platforms };
    delete platforms[name];
    onChange({ ...draft, platforms });
    if (selected === name) setSelected(Object.keys(platforms)[0] ?? '');
  };
  const patchReset = (patch: Partial<GatewayConfig['sessionReset']>): void => {
    onChange({ ...draft, sessionReset: { ...draft.sessionReset, ...patch } });
  };

  const addable = Object.keys(PLATFORM_SPECS).filter((p) => !draft.platforms[p]);

  return (
    <div className={m('gw-config')}>
      <div className={m('gw-config-side')}>
        <div className={m('gw-config-list')} role="tablist" aria-label="平台配置">
          {names.map((name) => {
            const s = statusByPlatform.get(name);
            return (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={name === selected}
                className={m(`gw-config-item${name === selected ? ' is-active' : ''}`)}
                onClick={() => setSelected(name)}
              >
                <span className={m('gw-config-item-ico')}>
                  <PlatformMark platform={name} size={14} />
                </span>
                <span className={m('gw-config-item-name')}>{platformMeta(name).label}</span>
                <i className={m(`gw-state-dot is-${s?.state ?? 'off'}`)} aria-hidden />
              </button>
            );
          })}
          {names.length === 0 && <p className={m('gw-config-none')}>尚未配置平台</p>}
        </div>
        {addable.length > 0 && (
          <div className={m('gw-config-add')}>
            <Dropdown
              value=""
              compact
              items={[...addable.map((p) => ({ value: p, label: platformMeta(p).label }))]}
              onChange={addPlatform}
              placeholder="＋ 添加平台"
            />
          </div>
        )}
        <div className={m('gw-session-reset')}>
          <span className={m('gw-card-title')}>会话重置</span>
          <Dropdown
            value={draft.sessionReset.mode}
            items={RESET_MODE_ITEMS}
            onChange={(v) => patchReset({ mode: v as GatewayConfig['sessionReset']['mode'] })}
            compact
          />
          {draft.sessionReset.mode !== 'none' && (
            <>
              {(draft.sessionReset.mode === 'daily' || draft.sessionReset.mode === 'both') && (
                <label className={m('gw-field')}>
                  <span className={m('gw-field-label')}>重置时刻（时）</span>
                  <TextInput
                    type="number"
                    min={0}
                    max={23}
                    value={String(draft.sessionReset.atHour)}
                    onChange={(v) => patchReset({ atHour: Math.min(23, Math.max(0, Number(v) || 0)) })}
                  />
                </label>
              )}
              {(draft.sessionReset.mode === 'idle' || draft.sessionReset.mode === 'both') && (
                <label className={m('gw-field')}>
                  <span className={m('gw-field-label')}>空闲阈值（分钟）</span>
                  <TextInput
                    type="number"
                    min={1}
                    value={String(draft.sessionReset.idleMinutes)}
                    onChange={(v) => patchReset({ idleMinutes: Math.max(1, Number(v) || 1) })}
                  />
                </label>
              )}
              <Toggle
                checked={draft.sessionReset.notify}
                onChange={(v) => patchReset({ notify: v })}
                label="重置后通知"
              />
            </>
          )}
        </div>
      </div>

      {current && spec ? (
        <div className={m('gw-config-editor')}>
          <div className={m('gw-editor-head')}>
            <span className={m('gw-editor-title')}>
              <PlatformMark platform={selected} size={16} />
              {platformMeta(selected).label}
            </span>
            <StateBadge state={st?.state} />
            <div className={m('gw-editor-actions')}>
              <Button
                variant="secondary"
                disabled={reconnecting === selected}
                onClick={() => {
                  onReconnect(selected);
                }}
              >
                <IconRefreshOutline16 size={14} /> {reconnecting === selected ? '重连中…' : '重连'}
              </Button>
              <Button variant="danger" onClick={() => removePlatform(selected)}>
                <IconTrashOutline16 size={14} /> 移除
              </Button>
            </div>
          </div>
          {st?.error && <p className={m('gw-editor-error')}>{st.error}</p>}

          <Toggle checked={current.enabled} onChange={(v) => patchCurrent({ enabled: v })} label="启用平台" />

          {spec.fields.map((f) =>
            f.json ? (
              <JsonField
                key={f.key}
                label={f.label}
                value={current.extra[f.key]}
                onChange={(v) => patchExtra(f.key, v)}
              />
            ) : (
              <label key={f.key} className={m('gw-field')}>
                <span className={m('gw-field-label')}>{f.label}</span>
                <TextInput
                  type={f.secret ? 'password' : 'text'}
                  autoComplete="off"
                  value={String((f.key === 'token' ? current.token : current.extra[f.key]) ?? '')}
                  placeholder={f.secret ? '••••••••' : ''}
                  onChange={(v) =>
                    f.key === 'token' ? patchCurrent({ token: v || undefined }) : patchExtra(f.key, v || undefined)
                  }
                />
              </label>
            )
          )}

          <label className={m('gw-field')}>
            <span className={m('gw-field-label')}>回复范围（replyTo）</span>
            <Dropdown
              value={current.replyToMode}
              items={REPLY_TO_ITEMS}
              onChange={(v) => patchCurrent({ replyToMode: v as PlatformConfig['replyToMode'] })}
              compact
            />
          </label>

          <div className={m('gw-field-row')}>
            <label className={m('gw-field')}>
              <span className={m('gw-field-label')}>主频道 chatId（可选）</span>
              <TextInput
                value={current.homeChannel?.chatId ?? ''}
                onChange={(v) => patchCurrent({ homeChannel: { ...current.homeChannel, chatId: v || undefined } })}
              />
            </label>
            <label className={m('gw-field')}>
              <span className={m('gw-field-label')}>主频道名称（可选）</span>
              <TextInput
                value={current.homeChannel?.name ?? ''}
                onChange={(v) => patchCurrent({ homeChannel: { ...current.homeChannel, name: v || undefined } })}
              />
            </label>
          </div>

          <Toggle
            checked={current.typingIndicator}
            onChange={(v) => patchCurrent({ typingIndicator: v })}
            label="输入中指示器"
          />
          {current.typingIndicator && (
            <label className={m('gw-field')}>
              <span className={m('gw-field-label')}>输入中状态文案（可选）</span>
              <TextInput
                value={current.typingStatusText ?? ''}
                onChange={(v) => patchCurrent({ typingStatusText: v || undefined })}
              />
            </label>
          )}
          <Toggle
            checked={current.gatewayRestartNotification}
            onChange={(v) => patchCurrent({ gatewayRestartNotification: v })}
            label="网关重启通知"
          />
        </div>
      ) : (
        <div className={m('gw-config-editor is-empty')}>
          <IconPlusOutline16 size={16} />
          <p>从左侧添加或选择一个平台开始配置。</p>
        </div>
      )}
    </div>
  );
}
