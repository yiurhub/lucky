// TTS panel — preset CRUD + voice registry. Sub-components live in
// `./tts/`; this file is the orchestrator.

import { useEffect, useState } from 'react';
import { useStores } from '@renderer/core/stores';
import {
  DataRow,
  Button,
  Modal,
  EmptyState,
  Badge,
  Field,
  TextInput,
  Dropdown,
  AdaptiveGridSkeleton,
} from '@renderer/ui/primitives';
import { Icon } from '@renderer/ui/components/icon';
import { SaveFx } from '@renderer/ui/components/save-fx';
import { getVoiceId, type TtsPreset } from '@shared/types';
import { voicesFor, type StaticVoice, type CustomVoices } from '@shared/voices';
import { PresetEditor } from './tts/preset-editor';
import { VoiceRegistryCard } from './tts/voice-registry';
import { defaultPreset, newPreset, type EnginesInfo, type TtsProviderInfo } from './tts/shared';
import { useSaveAction } from '@renderer/ui/hooks/use-save-action';
import { ChannelStrip } from '@renderer/ui/primitives';
import { bus } from '@renderer/core/event-bus';
import css from './tts-panel.module.css';
import { makeScoped } from './scoped';

const m = makeScoped(css);

export function TtsPanel(): React.JSX.Element {
  const { ui } = useStores();
  const [uiState] = ui;
  const s = uiState.settings;
  const presets = s?.ttsPresets ?? [];
  const activeId = s?.ttsActivePresetId ?? '';
  const customVoices: CustomVoices = s?.ttsVoices ?? {};
  const [showNew, setShowNew] = useState(false);
  const [showEngine, setShowEngine] = useState(false);
  const [editing, setEditing] = useState<TtsPreset | null>(null);
  const [newName, setNewName] = useState('');
  const [activeEngine, setActiveEngine] = useState<string>('edge');
  const [allEngines, setAllEngines] = useState<EnginesInfo['engines']>([]);
  const [providers, setProviders] = useState<EnginesInfo['providers']>([]);
  // Engine-modal target — null = create, otherwise edit. Engine identity is
  // (providerId, modelId); the modal pre-fills displayName + url from it.
  const [editingEngine, setEditingEngine] = useState<EnginesInfo['engines'][number] | null>(null);

  useEffect(() => {
    void window.lucky.tts
      .engines()
      .then((info: EnginesInfo) => {
        if (info?.active) setActiveEngine(info.active);
        if (Array.isArray(info?.engines)) setAllEngines(info.engines);
        if (Array.isArray(info?.providers)) setProviders(info.providers);
      })
      .catch(() => {
        /* fall back to defaults */
      });
  }, []);

  async function refreshEngines(): Promise<void> {
    const info = await window.lucky.tts.engines();
    if (info?.active) setActiveEngine(info.active);
    if (Array.isArray(info?.engines)) setAllEngines(info.engines);
    if (Array.isArray(info?.providers)) setProviders(info.providers);
  }

  // Self-heal: if settings loaded with no presets, seed the default.
  if (s && s.ttsPresets.length === 0) {
    void window.lucky.settings.update({
      ttsPresets: [defaultPreset()],
      ttsActivePresetId: 'default',
    });
  }

  async function savePreset(p: TtsPreset): Promise<void> {
    const idx = presets.findIndex((x) => x.id === p.id);
    const updated = idx >= 0 ? presets.map((x, i) => (i === idx ? p : x)) : [...presets, p];
    await window.lucky.settings.update({ ttsPresets: updated });
  }

  async function setActive(id: string): Promise<void> {
    await window.lucky.settings.update({ ttsActivePresetId: id });
  }

  async function deletePreset(id: string): Promise<void> {
    const updated = presets.filter((x) => x.id !== id);
    const patch: { ttsPresets: TtsPreset[]; ttsActivePresetId?: string } = { ttsPresets: updated };
    if (id === activeId && updated[0]) patch.ttsActivePresetId = updated[0].id;
    await window.lucky.settings.update(patch);
  }

  async function deleteEngine(providerId: string, modelId: string): Promise<void> {
    try {
      const r = await window.lucky.tts.deleteEngine(providerId, modelId);
      if (!r || (r as { ok?: boolean }).ok !== true) {
        bus.emit('ui:toast', { text: '删除 engine 失败', durationMs: 3000 });
        return;
      }
      await refreshEngines();
    } catch (e: any) {
      // Preload not rebuilt, IPC handler missing, etc. — surface it
      // so the user can tell "no response" from "really failed".
      bus.emit('ui:toast', { text: `删除 engine 失败: ${e?.message ?? e}`, durationMs: 4000 });
    }
  }

  /** Promote an engine to `defaults.tts.primary`. Reuses the same
   *  updateEngine IPC the edit modal uses — `url` is optional on the
   *  schema, so this works for the url-less `edge` engine too. */
  async function promoteEngineToActive(e: EnginesInfo['engines'][number]): Promise<void> {
    try {
      const body: { displayName: string; url?: string; setActive: true } = {
        displayName: e.displayName,
        setActive: true,
      };
      if (e.url) body.url = e.url;
      const r = await window.lucky.tts.updateEngine(e.providerId, e.modelId, body);
      if (!r || !('ok' in r) || !r.ok) {
        const msg = r && 'error' in r ? r.error : '切换失败';
        bus.emit('ui:toast', { text: `切换失败: ${msg}`, durationMs: 3000 });
        return;
      }
      await refreshEngines();
      bus.emit('ui:toast', { text: `已切换到 ${e.displayName}`, durationMs: 2000 });
    } catch (e: any) {
      bus.emit('ui:toast', { text: `切换失败: ${e?.message ?? e}`, durationMs: 4000 });
    }
  }

  // Add / remove / update all operate on the RESOLVED voice list
  // (custom overrides built-in via voicesFor) so a built-in voice
  // can be edited or removed too — the edit persists the full list
  // back into customVoices, shadowing the built-in defaults.
  async function addVoice(providerId: string, voice: StaticVoice): Promise<void> {
    const list = voicesFor(providerId, customVoices);
    if (list.some((v) => v.id === voice.id)) return;
    await window.lucky.settings.update({
      ttsVoices: { ...customVoices, [providerId]: [...list, voice] },
    });
  }

  async function removeVoice(providerId: string, voiceId: string): Promise<void> {
    const list = voicesFor(providerId, customVoices);
    const next = list.filter((v) => v.id !== voiceId);
    if (next.length === list.length) return;
    await window.lucky.settings.update({
      ttsVoices: { ...customVoices, [providerId]: next },
    });
  }

  async function updateVoice(providerId: string, voiceId: string, next: StaticVoice): Promise<void> {
    const list = voicesFor(providerId, customVoices);
    const idx = list.findIndex((v) => v.id === voiceId);
    const updated = idx >= 0 ? list.map((v, i) => (i === idx ? next : v)) : [...list, next];
    await window.lucky.settings.update({
      ttsVoices: { ...customVoices, [providerId]: updated },
    });
  }

  return (
    <>
      {/* One flat page — three titled zones (presets / engines / voice
          library) in a single panel-page flow, one spacing cadence.
          No page-level header: each zone's title row IS the heading,
          with its add action at the right edge. */}
      <section className="panel-page">
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">TTS 预设</span>
          <span className="skills-zone-meta">
            激活的 preset 随每个 /chat 请求发送；body 里的 :text/:voice/:speed/:volume/:pitch 在请求时替换
          </span>
          <Button
            variant="primary"
            onClick={() => {
              setNewName('');
              setShowNew(true);
            }}
          >
            + 新建预设
          </Button>
        </div>
        {!s ? (
          <AdaptiveGridSkeleton rowHeight={56} staggerMs={35} />
        ) : presets.length === 0 ? (
          <EmptyState variant="empty" title="还没有 TTS 预设" hint="点击右上角「+ 新建预设」添加一个" />
        ) : (
          <div className="ui-group">
            {presets.map((p) => (
              <DataRow
                key={p.id}
                label={
                  <>
                    <strong>{p.name}</strong>
                  </>
                }
                value={
                  (p.voice ?? getVoiceId(p.body)) ? `voice: ${p.voice ?? getVoiceId(p.body)}` : '(未指定 voice_id)'
                }
                trailing={
                  <>
                    {p.id === activeId ? (
                      <Badge variant="success">active</Badge>
                    ) : (
                      <Button
                        variant="ghost"
                        aria-label="切换"
                        title="切换"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void setActive(p.id);
                        }}
                      >
                        <Icon name="arrow-up-right" size={12} />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      aria-label="删除"
                      title="删除"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void deletePreset(p.id);
                      }}
                    >
                      <Icon name="trash" size={12} />
                    </Button>
                  </>
                }
                onClick={() => setEditing(p)}
              />
            ))}
          </div>
        )}

        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">TTS ENGINES</span>
          <span className="skills-zone-meta">
            每个 engine = provider 里一个 input:['tts'] 的 model · 删除 active engine 时 backend 自动回退 primary
          </span>
          <Button variant="primary" onClick={() => setShowEngine(true)} disabled={providers.length === 0}>
            + 新建 engine
          </Button>
        </div>
        {!allEngines ? (
          <AdaptiveGridSkeleton rowHeight={56} staggerMs={35} />
        ) : allEngines.length === 0 ? (
          <EmptyState variant="empty" title="还没有 engine" hint="点击 TTS ENGINES 区头右侧「+」添加一个" />
        ) : (
          <div className="ui-group">
            {allEngines.map((e) => {
              const isActive = e.id === activeEngine;
              return (
                <DataRow
                  key={e.id}
                  label={
                    <>
                      <strong>{e.displayName}</strong> <code style={{ opacity: 0.6 }}>{e.id}</code>
                    </>
                  }
                  value={e.url ? e.url : '(内置 · 无 URL)'}
                  trailing={
                    <>
                      {isActive ? (
                        <Badge variant="success">active</Badge>
                      ) : (
                        <Button
                          variant="ghost"
                          aria-label="切换"
                          title="切换"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void promoteEngineToActive(e);
                          }}
                        >
                          <Icon name="arrow-up-right" size={12} />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        aria-label="删除"
                        title="删除"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void deleteEngine(e.providerId, e.modelId);
                        }}
                      >
                        <Icon name="trash" size={12} />
                      </Button>
                    </>
                  }
                  onClick={() => setEditingEngine(e)}
                />
              );
            })}
          </div>
        )}

        <VoiceRegistryCard
          activeEngine={activeEngine}
          allEngines={allEngines}
          providers={providers}
          customVoices={customVoices}
          onAdd={addVoice}
          onRemove={removeVoice}
          onUpdate={updateVoice}
        />
      </section>

      <Modal
        open={showNew}
        title="新建 TTS 预设"
        confirmLabel="创建"
        confirmVariant="primary"
        onConfirm={async () => {
          if (!newName.trim()) return;
          await savePreset(newPreset(newName.trim()));
          setShowNew(false);
        }}
        onClose={() => setShowNew(false)}
      >
        <Field label="名称" hint="用来在 TTS 预设列表里识别" htmlFor="tts-new-name">
          <TextInput id="tts-new-name" value={newName} placeholder="少女音" onChange={setNewName} />
        </Field>
      </Modal>

      <EngineModal
        open={showEngine || editingEngine !== null}
        providers={providers}
        {...(editingEngine ? { editing: editingEngine } : {})}
        activeEngineId={activeEngine}
        onClose={() => {
          setShowEngine(false);
          setEditingEngine(null);
        }}
        onSaved={async () => {
          await refreshEngines();
        }}
      />

      <PresetEditor
        preset={editing}
        activeEngine={activeEngine}
        customVoices={customVoices}
        allEngines={allEngines}
        onClose={() => setEditing(null)}
        onSave={async (p) => {
          await savePreset(p);
          setEditing(null);
        }}
      />
    </>
  );
}

/** "Create TTS Engine" modal — "Patch Bay / Console" redesign.
 *  Two-column layout: editable form (Provider / Model / Display name /
 *  URL channel strips) on the left, sticky live preview on the right.
 *  Provider picker uses the common <Dropdown> primitive. */
function EngineModal({
  open,
  providers,
  editing,
  activeEngineId,
  onClose,
  onSaved,
}: {
  open: boolean;
  providers: TtsProviderInfo[];
  /** When set, modal opens in edit mode — Provider / Model ID are read-only
   *  chips and submit patches the existing engine via tts.updateEngine.
   *  When null, modal is in create mode. */
  editing?: EnginesInfo['engines'][number];
  /** Current `defaults.tts.primary` — used to seed the activate toggle
   *  sensibly when editing (true if the edited engine is already active,
   *  false otherwise). */
  activeEngineId?: string;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}): React.JSX.Element | null {
  const isEdit = !!editing;
  const [providerId, setProviderId] = useState<string>('');
  const [modelId, setModelId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [url, setUrl] = useState('');

  const providerValid = providerId.trim().length > 0;
  const modelValid = /^[a-zA-Z0-9._-]+$/.test(modelId.trim());
  const nameValid = displayName.trim().length > 0;
  const urlValid = /^https?:\/\/[^\s]+/.test(url.trim());
  // URL is optional for engines that have none (e.g. the built-in
  // `edge` engine). Detect at form-seed time: if the row's stored
  // url is empty, the field is read-only and excluded from submit.
  const urlRequired = !(isEdit && editing && !editing.url);
  const canSubmit = isEdit
    ? nameValid && (!urlRequired || urlValid)
    : providerValid && modelValid && nameValid && urlValid;
  const engineId = providerId && modelId ? `${providerId.trim()}/${modelId.trim()}` : (editing?.id ?? '');
  const urlStatus: 'empty' | 'ok' | 'err' = url ? (urlValid ? 'ok' : 'err') : urlRequired ? 'empty' : 'ok';

  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      if (!canSubmit) throw new Error('请补全字段');
      if (isEdit && editing) {
        // Omit `url` from the patch when the engine has no url (edge).
        // The backend's UpdateEngineSchema treats it as optional and
        // only writes it when present, so passing `""` would 400 on
        // the URL validator.
        const body: { displayName: string; url?: string } = { displayName: displayName.trim() };
        if (urlRequired) body.url = url.trim();
        const r = await window.lucky.tts.updateEngine(editing.providerId, editing.modelId, body);
        if (!r || !('ok' in r) || !r.ok) throw new Error(r && 'error' in r ? r.error : '保存失败');
      } else {
        const r = await window.lucky.tts.createEngine({
          providerId: providerId.trim(),
          modelId: modelId.trim(),
          displayName: displayName.trim(),
          url: url.trim(),
        });
        if (!r || !('ok' in r) || !r.ok) throw new Error(r && 'error' in r ? r.error : '创建失败');
      }
      await onSaved();
    },
    onComplete: onClose,
  });

  // Re-seed the form on open OR a meaningful change in the editing
  // target. Stable scalar deps only — `providers` (object ref) and
  // `activeEngineId` (string) both change mid-save when
  // refreshEngines() swaps the parent state, and a re-fire then
  // calls reset(true) which clobbers phase from 'saving' to 'idle'.
  // `activeEngineId` is read fresh whenever `open` flips back to
  // true, so dropping it from deps is safe.
  useEffect(() => {
    if (!open) return;
    if (editing) {
      setProviderId(editing.providerId);
      setModelId(editing.modelId);
      setDisplayName(editing.displayName);
      setUrl(editing.url ?? '');
    } else {
      setProviderId(providers[0]?.id ?? '');
      setModelId('');
      setDisplayName('');
      setUrl('');
    }
    reset(true);
  }, [open, editing?.providerId, editing?.modelId, providers[0]?.id, reset]);

  if (!open) return null;
  const idleLabel = isEdit ? '保存' : '创建';
  return (
    <SaveFx
      open
      size="lg"
      noEnterSubmit
      onClose={onClose}
      phase={phase}
      error={error}
      submit={() => void submit()}
      idleLabel={idleLabel}
      hint={idleLabel}
      idleHint={`点击右下「${idleLabel}」以提交`}
      savingLabel={isEdit ? '保存中' : '创建中'}
      successLabel={
        <>
          <Icon name="check" size={14} /> 已{isEdit ? '保存' : '创建'}
        </>
      }
      errorLabel={
        <>
          <Icon name="alert-triangle" size={14} /> 再试一次
        </>
      }
      renderSuccessFx={false}
      title={
        <div className="tce-head">
          <span className="tce-head-eyebrow">{isEdit ? 'PATCH BAY · EDIT ENGINE' : 'PATCH BAY · NEW ENGINE'}</span>
          <span className="tce-head-title">
            {isEdit ? `编辑 ${editing?.providerId}/${editing?.modelId}` : '创建 TTS Engine'}
          </span>
        </div>
      }
    >
      <div className="tce-layout">
        <div className="tce-edit">
          <div className="tce-strips">
            <ChannelStrip
              index="01"
              label="Provider"
              hint={isEdit ? 'engine 身份的一部分 · 不可修改' : '从已注册的 provider 选一个, 或直接输入自定义 id'}
              status={providerValid ? 'ok' : 'empty'}
            >
              <Dropdown
                block
                value={providerId}
                onChange={setProviderId}
                placeholder="minimax / openai / custom-..."
                disabled={isEdit || (providers.length === 0 && !providerId)}
                items={providers.map((p) => ({
                  value: p.id,
                  label: p.id,
                  sub: p.baseUrl,
                }))}
              />
            </ChannelStrip>

            <ChannelStrip
              index="02"
              label="Model ID"
              hint={isEdit ? 'engine 身份的一部分 · 不可修改' : 'letters / digits / . _ - only (即 engine id 的后缀)'}
              status={modelId ? (modelValid ? 'ok' : 'err') : 'empty'}
            >
              <TextInput
                value={modelId}
                placeholder="speech-02-hd"
                onChange={setModelId}
                className="is-mono"
                disabled={isEdit}
              />
            </ChannelStrip>

            <ChannelStrip
              index="03"
              label="显示名称"
              hint="音色库 / 列表里看到的标签"
              status={nameValid ? 'ok' : 'empty'}
            >
              <TextInput value={displayName} placeholder="MiniMax Speech HD" onChange={setDisplayName} />
            </ChannelStrip>

            <ChannelStrip
              index="04"
              label="URL"
              hint={
                urlRequired ? 'provider 的 TTS 接口地址 (POST, http/https)' : '本 engine 由后端内置, 不需要 URL (edge)'
              }
              status={urlStatus}
            >
              <TextInput
                value={url}
                placeholder={urlRequired ? 'https://api.example.com/v1/tts' : '（内置 engine, 无 URL）'}
                onChange={setUrl}
                className="is-mono"
                disabled={!urlRequired}
              />
            </ChannelStrip>
          </div>

          {phase === 'error' && error ? (
            <div className={m('tce-error')} role="alert">
              <span className={m('tce-error-bar')} aria-hidden />
              <Icon name="alert-triangle" size={13} />
              <span>{error}</span>
            </div>
          ) : null}
        </div>

        <aside className="tce-preview">
          <div className="tce-preview-head">
            <span className="tce-preview-eyebrow">LIVE PREVIEW</span>
            <span className="tce-preview-led">
              <span className={`tce-preview-led-dot ${canSubmit ? 'is-on' : ''}`} />
              <span className="tce-preview-led-label">{canSubmit ? 'READY' : 'STANDBY'}</span>
            </span>
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">ENGINE ID</span>
            {engineId ? (
              <code className="tce-preview-id-val">{engineId}</code>
            ) : (
              <span className="tce-preview-id-empty">provider / model-id</span>
            )}
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">DISPLAY NAME</span>
            <span className="tce-preview-val">
              {displayName.trim() || <span className="tce-preview-empty">（填写后显示）</span>}
            </span>
          </div>

          <div className={`tce-preview-block is-${urlStatus}`}>
            <span className="tce-preview-label">ENDPOINT</span>
            <span className="tce-preview-val tce-preview-val-mono">
              {url.trim() || <span className="tce-preview-empty">https://…</span>}
            </span>
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">ACTIVATE</span>
            <span className="tce-preview-val">
              {isEdit && editing && editing.id === activeEngineId ? '当前默认 engine' : '保存后用列表「切换」激活'}
            </span>
          </div>
        </aside>
      </div>
    </SaveFx>
  );
}
