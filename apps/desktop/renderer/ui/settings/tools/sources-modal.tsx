// Sources management modal — toggle the built-in install sources on/off
// and add/remove custom ones, scoped to ONE kind (skill | mcp | provider).
//
// The backend stores all kinds together in ~/.lucky/registries.json
// behind a single registries.get/set pair. This modal reads the full
// list, edits only its own kind's entries, and writes the union back —
// the other kinds pass through untouched.

import { useEffect, useState } from 'react';
import { Modal, TextInput, Button, Toggle, Dropdown } from '@renderer/ui/primitives';
import { Icon } from '@renderer/ui/components/icon';
import type { ManageableSource } from '@shared/types.js';
import css from '../tools-panel.module.css';
import { makeScoped } from '../scoped';

const m = makeScoped(css);

interface Props {
  kind: 'skill' | 'mcp' | 'provider';
  open: boolean;
  onClose: () => void;
}

const KIND_LABEL: Record<'skill' | 'mcp' | 'provider', string> = { skill: 'Skill', mcp: 'MCP', provider: 'Provider' };

const ADAPTER_OPTIONS: Record<
  'skill' | 'mcp' | 'provider',
  ReadonlyArray<{ value: string; label: string; sub: string }>
> = {
  skill: [
    { value: 'skillsh', label: 'skills.sh', sub: 'skills.sh 兼容 hub' },
    { value: 'github', label: 'GitHub', sub: 'GitHub Contents API（Anthropic/OpenAI/HF/NVIDIA taps）' },
    { value: 'clawhub', label: 'ClawHub', sub: 'clawhub.ai API' },
    { value: 'lobehub', label: 'LobeHub', sub: 'LobeHub agent marketplace' },
    { value: 'well-known', label: '.well-known', sub: '/.well-known/skills/index.json' },
    { value: 'url', label: 'Direct URL', sub: '直接 SKILL.md URL' },
  ],
  mcp: [
    { value: 'official', label: 'Official Registry', sub: 'registry.modelcontextprotocol.io' },
    { value: 'catalog', label: 'Built-in Catalog', sub: '内置精选 MCP 目录' },
  ],
  provider: [
    { value: 'presets', label: 'Provider presets', sub: '内置 provider 预设（29 个）' },
    { value: 'modelsdev', label: 'models.dev', sub: 'models.dev JSON dump' },
    { value: 'openai', label: 'OpenAI /v1/models', sub: 'OpenAI-compatible 列表' },
    { value: 'anthropic', label: 'Anthropic /v1/models', sub: 'Anthropic-style 列表' },
  ],
};

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function SourcesModal({ kind, open, onClose }: Props): React.JSX.Element {
  const [all, setAll] = useState<ManageableSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ id: '', name: '', baseUrl: '', adapter: '' });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    void window.lucky.registries
      .get()
      .then((s) => {
        if (!cancelled) setAll(s);
      })
      .catch((e) => {
        if (!cancelled) setError(msg(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // This kind's entries only — built-ins first (so the toggle list is
  // stable), then customs in insertion order.
  const mine = (all ?? []).filter((s) => s.kind === kind);

  async function persist(nextMine: ManageableSource[]): Promise<void> {
    if (!all) return;
    // Preserve the other kinds verbatim; replace this kind with `nextMine`.
    const merged = [...all.filter((s) => s.kind !== kind), ...nextMine];
    setAll(merged);
    try {
      const refreshed = await window.lucky.registries.set(merged);
      if (refreshed) setAll(refreshed);
    } catch (e) {
      setError(msg(e));
    }
  }

  function toggle(src: ManageableSource): void {
    void persist(mine.map((s) => (s.id === src.id ? { ...s, enabled: !s.enabled } : s)));
  }
  function removeCustom(src: ManageableSource): void {
    void persist(mine.filter((s) => s.id !== src.id));
  }
  function addCustom(): void {
    const id = draft.id.trim();
    const name = draft.name.trim();
    const baseUrl = draft.baseUrl.trim();
    if (!id || !name) return;
    if (mine.some((s) => s.id === id)) {
      setError(`id “${id}” 已存在`);
      return;
    }
    const next: ManageableSource = {
      id,
      kind,
      name,
      baseUrl,
      builtin: false,
      enabled: true,
      adapter: draft.adapter || undefined,
    };
    void persist([...mine, next]);
    setDraft({ id: '', name: '', baseUrl: '', adapter: '' });
  }

  return (
    <Modal
      open={open}
      size="lg"
      title={
        <span className={m('sources-title')}>
          <span className={m('sources-title-eyebrow')}>REGISTRIES · {KIND_LABEL[kind].toUpperCase()}</span>
          <span className={m('sources-title-meta')}>安装来源管理</span>
        </span>
      }
      confirmLabel="完成"
      confirmVariant="primary"
      onConfirm={onClose}
      onClose={onClose}
    >
      <div className={m('sources-modal')}>
        <div className={m('sources-stats')}>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>类型</span>
            <span className={m('sources-stat-v')}>{KIND_LABEL[kind]}</span>
          </div>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>已启用</span>
            <span className={m('sources-stat-v')}>{mine.filter((s) => s.enabled).length}</span>
          </div>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>来源数</span>
            <span className={m('sources-stat-v')}>{mine.length}</span>
          </div>
        </div>

        <section className={m('sources-section')}>
          <header className={m('sources-section-head')}>
            <span>内置来源</span>
            <span className={m('sources-section-sub')}>BUILTIN</span>
          </header>
          {mine
            .filter((s) => s.builtin)
            .map((s) => (
              <SourceRow key={s.id} src={s} onToggle={() => toggle(s)} />
            ))}
          {mine.filter((s) => s.builtin).length === 0 ? <p className={m('sources-empty')}>— 无内置来源 —</p> : null}
        </section>

        <section className={m('sources-section')}>
          <header className={m('sources-section-head')}>
            <span>自定义来源</span>
            <span className={m('sources-section-sub')}>CUSTOM</span>
          </header>
          {mine
            .filter((s) => !s.builtin)
            .map((s) => (
              <SourceRow key={s.id} src={s} onRemove={() => removeCustom(s)} />
            ))}
          {mine.filter((s) => !s.builtin).length === 0 ? (
            <p className={m('sources-empty')}>— 尚未添加自定义来源 —</p>
          ) : null}
        </section>

        <section className={m('sources-issue')}>
          <header className={m('sources-issue-head')}>
            <Icon name="plus" size={13} /> 签发新来源
          </header>
          <div className={m('sources-issue-fields')}>
            <label className={m('sources-field')}>
              <span className={m('sources-field-label')}>ID</span>
              <TextInput
                className={m('sources-field-input')}
                placeholder="如 my-mirror"
                value={draft.id}
                onChange={(v) => setDraft({ ...draft, id: v })}
              />
            </label>
            <label className={m('sources-field')}>
              <span className={m('sources-field-label')}>显示名</span>
              <TextInput
                className={m('sources-field-input')}
                placeholder="如 我的镜像"
                value={draft.name}
                onChange={(v) => setDraft({ ...draft, name: v })}
              />
            </label>
            <label className={m('sources-field')}>
              <span className={m('sources-field-label')}>Base URL</span>
              <TextInput
                className={m('sources-field-input')}
                placeholder="https://…"
                value={draft.baseUrl}
                onChange={(v) => setDraft({ ...draft, baseUrl: v })}
              />
            </label>
            <label className={m('sources-field')}>
              <span className={m('sources-field-label')}>适配器</span>
              <Dropdown
                block
                value={draft.adapter || ADAPTER_OPTIONS[kind][0]?.value || ''}
                onChange={(v: string) => setDraft({ ...draft, adapter: v })}
                items={ADAPTER_OPTIONS[kind].map((a) => ({ value: a.value, label: a.label, sub: a.sub }))}
              />
            </label>
          </div>
          <Button variant="primary" className={m('sources-issue-add')} onClick={addCustom}>
            <Icon name="plus" size={12} /> 签发并添加
          </Button>
          <p className={m('sources-issue-hint')}>
            {kind === 'skill'
              ? '选择适配器以接入不同的 skill 来源（GitHub / skills.sh / ClawHub 等）'
              : kind === 'mcp'
                ? '选择适配器以接入不同的 MCP 来源（官方 registry / 内置目录）'
                : '按适配器解析模型列表 · models.dev 是默认内置'}
          </p>
        </section>

        {error ? <p className={m('sources-error')}>{error}</p> : null}
      </div>
    </Modal>
  );
}

/** One source row — name + tag + url on the left, toggle (builtin) or
 *  remove button (custom) on the right. Unified so builtin + custom share
 *  one row style instead of two near-duplicate JSX blocks. */
function SourceRow({
  src,
  onToggle,
  onRemove,
}: {
  src: ManageableSource;
  onToggle?: () => void;
  onRemove?: () => void;
}): React.JSX.Element {
  return (
    <div className={m(`sources-row${src.enabled ? '' : ' is-off'}`)}>
      <div className={m('sources-row-main')}>
        <span className={m('sources-row-name')}>
          {src.name}
          <span className={m(`sources-row-tag${src.builtin ? '' : ' is-custom'}`)}>
            {src.builtin ? 'BUILTIN' : 'CUSTOM'}
          </span>
        </span>
        <span className={m('sources-row-url')} title={src.baseUrl}>
          {src.baseUrl}
        </span>
      </div>
      {onToggle ? (
        <Toggle checked={src.enabled} onChange={onToggle} label="" />
      ) : (
        <button
          type="button"
          className={m('sources-row-remove')}
          onClick={onRemove}
          title="删除"
          aria-label={`删除 ${src.name}`}
        >
          <Icon name="trash" size={12} />
        </button>
      )}
    </div>
  );
}
