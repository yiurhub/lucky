// HubPreview — the full pre-install preview behind a hub-search hit row
// (skill / mcp / provider). One modal, three bodies. The header band
// renders the hit's own fields immediately — identity survives loading
// and failures — while the rich sections load through the preview IPC;
// any missing piece is silently omitted, never an empty block.
//
// Section cards, the frontmatter grid and the markdown sheet reuse the
// skill-detail-* classes from tools-panel.module.css so this modal and
// SkillDetailModal read as one visual system.

import { useCallback, useEffect, useState } from 'react';
import { AsyncContent, Button, Modal } from '@renderer/ui/primitives';
import { Icon } from '@renderer/ui/components/icon';
import { ProviderIcon } from '@renderer/ui/components/provider-icon';
import { useUIActions } from '@renderer/stores/ui-store';
import { md } from '@renderer/ui/markdown';
import type {
  BackendEnvelope,
  McpPreview,
  ProviderPreview,
  RegistryHit,
  RegistryPreview,
  SkillPreview,
} from '@shared/types.js';
import toolsCss from '../tools-panel.module.css';
import { makeScoped } from '../scoped';
import type { CatalogHit } from './hub-search';
import { tileInitial } from './shared';
import css from './hub-preview.module.css';

const m = makeScoped(css);
const t = makeScoped(toolsCss);

/** A hub-search row handed to the preview: registry hits (skill/mcp) or
 *  catalog hits (provider). */
export type PreviewHit = RegistryHit | CatalogHit;

interface Props {
  kind: 'skill' | 'mcp' | 'provider';
  hit: PreviewHit;
  /** provider: the source tab the hit came from, so the preview reads the
   *  same catalog (a custom mirror stays source-faithful instead of
   *  falling back to the default models.dev builtin). */
  sourceId?: string;
  /** skill/mcp: install through the search surface's own handler. */
  onInstall?: (hit: RegistryHit) => Promise<void>;
  installing?: boolean;
  installed?: boolean;
  /** provider: hand the hit to the existing add flow (provider-add-modal). */
  onPick?: (hit: CatalogHit) => void;
  onClose: () => void;
}

/** Token-count shorthand — mirrors the hit-card pills (1.2M / 200k). */
export function formatCtx(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(n);
}

/** $/M cost — catalog rates are often sub-cent (0.000003). */
function money(n: number): string {
  return `$${n >= 0.01 ? n.toFixed(2) : Number(n.toPrecision(2))}`;
}

/** Host of a URL for compact link labels; raw string on parse failure. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Frontmatter → single-line dl rows (skill-detail-modal parity): nested
 *  values stringified with a trailing `…` to keep rows single-line. */
function frontmatterRows(props: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(props).map(([k, v]) => {
    const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? '');
    return [k, s.length > 80 ? s.slice(0, 77) + '…' : s];
  });
}

/** McpPreview.icon rides as an absolute http(s) URL only — anything else
 *  (registry name, field not yet populated) falls back to the tile. */
function mcpIcon(p: McpPreview): string | null {
  const v = (p as { icon?: unknown }).icon;
  return typeof v === 'string' && /^https?:\/\//i.test(v) ? v : null;
}

export function PreviewModal({
  kind,
  hit,
  sourceId,
  onInstall,
  installing,
  installed,
  onPick,
  onClose,
}: Props): React.JSX.Element {
  const { toast } = useUIActions();
  const [data, setData] = useState<RegistryPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Envelope failures keep the status: 0 = the fetch itself failed
  // (backend unreachable), >=400 carries the route's error text.
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    const req: Promise<BackendEnvelope<RegistryPreview>> =
      'registryId' in hit
        ? kind === 'skill'
          ? window.lucky.skills.preview(hit.id, hit.registryId)
          : window.lucky.mcp.preview(hit.id, hit.registryId)
        : window.lucky.providers.catalogDetail(hit.providerId, hit.model.id, sourceId);
    req
      .then((r) => {
        if (cancelled) return;
        if (r.ok) setData(r.data);
        else setError(r.error ?? (r.status === 0 ? '后端无响应' : `加载失败 · HTTP ${r.status}`));
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [kind, hit, sourceId, attempt]);

  const copy = useCallback(
    (text: string) => {
      void navigator.clipboard.writeText(text).then(() => toast('已复制'));
    },
    [toast]
  );

  const isReg = 'registryId' in hit;
  const reg = isReg ? hit : null;
  const cat = isReg ? null : hit;
  const titleText = cat ? cat.model.name : (reg?.name ?? '');
  const idText = cat ? `${cat.providerId}/${cat.model.id}` : (reg?.id ?? '');
  const desc = reg?.description;

  // Hit-carried badges — trust/transport/installs/registry, plus the
  // version once the preview lands. Absent fields just don't render.
  const badges: React.JSX.Element[] = [];
  if (reg) {
    if (reg.transport) {
      badges.push(
        <span key="tp" className={`hit-tag ${t('hit-tag--accent')}`}>
          {reg.transport}
        </span>
      );
    }
    if (reg.trust === 'trusted') {
      badges.push(
        <span key="tr" className="hit-tag" title="trusted source">
          ✓ trusted
        </span>
      );
    } else if (reg.trust === 'builtin') {
      badges.push(
        <span key="tr" className="hit-tag" title="built-in source">
          ★ builtin
        </span>
      );
    }
    if (data?.kind === 'mcp' && data.version) {
      badges.push(
        <span key="v" className="hit-tag">
          v{data.version}
        </span>
      );
    }
    if (reg.installs) {
      badges.push(
        <span key="in" className="hit-tag" title="installs">
          ★ {reg.installs.toLocaleString()}
        </span>
      );
    }
    badges.push(
      <span key="rg" className="hit-tag">
        {reg.registryId}
      </span>
    );
  } else if (cat?.category) {
    badges.push(
      <span key="ct" className="hit-tag">
        {cat.category}
      </span>
    );
  }

  const mcpImg = reg && data?.kind === 'mcp' ? mcpIcon(data) : null;
  const tile = cat ? (
    <ProviderIcon icon={cat.icon} name={cat.providerName} color={cat.iconColor} size={40} />
  ) : mcpImg ? (
    <img className={m('pv-tile-img')} src={mcpImg} alt="" />
  ) : (
    tileInitial(titleText)
  );

  return (
    <Modal
      open
      size="lg"
      hideFooter
      onConfirm={onClose}
      onClose={onClose}
      title={
        <span className="shell-header">
          <span className="shell-header-eyebrow">
            {kind === 'provider' ? 'PROVIDER · PREVIEW' : kind === 'skill' ? 'SKILL · PREVIEW' : 'MCP · PREVIEW'}
          </span>
          <span className="shell-header-id">{titleText}</span>
        </span>
      }
    >
      <div className={m('pv-wrap')}>
        <div className={m('pv')}>
          <div className={m('pv-head')}>
            <span className={`hit-card-icon${cat ? ' hit-card-icon--bare' : ''}`} aria-hidden>
              {tile}
            </span>
            <div className={m('pv-head-info')}>
              <div className={m('pv-head-line')}>
                <span className={m('pv-head-name')}>{titleText}</span>
                <span className={m('pv-head-byline')}>{idText}</span>
              </div>
              {desc ? <p className={m('pv-head-desc')}>{desc}</p> : null}
              {badges.length > 0 ? <div className={m('pv-badges')}>{badges}</div> : null}
            </div>
          </div>
          <AsyncContent
            data={data}
            error={error}
            isEmpty={(d) =>
              d.kind === 'skill' && !d.body.trim() && d.files.length === 0 && Object.keys(d.frontmatter).length === 0
            }
            emptyTitle="预览为空"
            emptyHint="该条目没有返回可预览的内容。"
            errorTitle="预览加载失败"
            loadingTitle="加载预览…"
            onRetry={() => setAttempt((a) => a + 1)}
          >
            {(d) =>
              d.kind === 'skill' ? (
                <SkillBody p={d} />
              ) : d.kind === 'mcp' ? (
                <McpBody p={d} copy={copy} />
              ) : (
                <ProviderBody p={d} />
              )
            }
          </AsyncContent>
        </div>
        {kind === 'provider' ? (
          cat && onPick ? (
            <div className={m('pv-footer')}>
              <Button variant="primary" onClick={() => onPick(cat)}>
                添加
              </Button>
            </div>
          ) : null
        ) : reg && onInstall ? (
          <div className={m('pv-footer')}>
            {installed ? (
              <span className={m('pv-installed')}>
                <Icon name="check" size={13} /> 已安装
              </span>
            ) : kind === 'mcp' && !reg.spec ? (
              <span className={m('pv-manual')} title="此 server 的 manifest 无法自动解析，请改用手动添加">
                需手动配置
              </span>
            ) : (
              <Button variant="primary" disabled={installing} onClick={() => void onInstall(reg)}>
                {installing ? '安装中…' : '安装'}
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

/** Skill — file paths, parsed frontmatter, then the SKILL.md body
 *  rendered as markdown (html:false). Contents never render. */
function SkillBody({ p }: { p: SkillPreview }): React.JSX.Element {
  const rows = frontmatterRows(p.frontmatter);
  return (
    <>
      {p.files.length > 0 ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>FILES</div>
          <ul className={m('pv-files')}>
            {p.files.map((f) => (
              <li key={f.path}>
                <code>{f.path}</code>
                {f.contents === undefined ? <span className={m('pv-file-skip')}>未随预览</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {rows.length > 0 ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>FRONTMATTER</div>
          <dl>
            {rows.map(([k, v]) => (
              <div key={k} className={t('skill-detail-fm-row')}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {p.body.trim() ? (
        <section className={t('skill-detail-body')}>
          <div className={t('skill-detail-section-eyebrow')}>SKILL.md</div>
          <div
            className={t('skill-detail-md')}
            // text source: the source adapter's SKILL.md fetch; markdown-it
            // is configured with html:false so raw HTML is escaped.
            dangerouslySetInnerHTML={{ __html: md.render(p.body) }}
          />
        </section>
      ) : null}
    </>
  );
}

/** MCP — readme, remotes, packages, the copyable install command and the
 *  resolved connection spec (command/url, transport, auth). */
function McpBody({ p, copy }: { p: McpPreview; copy: (text: string) => void }): React.JSX.Element {
  const cmd = p.installCommand;
  const spec = p.spec;
  const envKeys = spec && 'command' in spec ? Object.keys(spec.env ?? {}) : [];
  return (
    <>
      {p.repositoryUrl ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>REPOSITORY</div>
          <div className={t('skill-detail-meta')}>
            <a className={m('pv-link')} href={p.repositoryUrl} target="_blank" rel="noreferrer">
              <Icon name="arrow-up-right" size={11} /> {hostOf(p.repositoryUrl)}
            </a>
          </div>
        </section>
      ) : null}
      {p.readme ? (
        <section className={t('skill-detail-body')}>
          <div className={t('skill-detail-section-eyebrow')}>README</div>
          <div
            className={`${t('skill-detail-md')} ${m('pv-readme')}`}
            // Registry readme text; same html:false markdown instance.
            dangerouslySetInnerHTML={{ __html: md.render(p.readme) }}
          />
        </section>
      ) : null}
      {p.remotes && p.remotes.length > 0 ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>REMOTES</div>
          <dl>
            {p.remotes.map((r, i) => (
              <div key={`${r.url}-${i}`} className={t('skill-detail-fm-row')}>
                <dt>{r.type ?? 'remote'}</dt>
                <dd>{r.url}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {p.packages && p.packages.length > 0 ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>PACKAGES</div>
          <dl>
            {p.packages.map((pkg, i) => (
              <div key={`${pkg.identifier}-${i}`} className={t('skill-detail-fm-row')}>
                <dt>{pkg.registryType ?? 'package'}</dt>
                <dd>{[pkg.identifier, pkg.runtimeHint].filter(Boolean).join(' · ')}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {cmd ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>INSTALL</div>
          <div className={m('pv-cmd')}>
            <code>{cmd}</code>
            <button
              type="button"
              className={m('pv-copy')}
              onClick={() => copy(cmd)}
              title="复制"
              aria-label="复制安装命令"
            >
              <Icon name="copy" size={13} />
            </button>
          </div>
        </section>
      ) : null}
      {spec ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>CONNECTION SPEC</div>
          <dl>
            {'command' in spec ? (
              <>
                <div className={t('skill-detail-fm-row')}>
                  <dt>command</dt>
                  <dd>{[spec.command, ...(spec.args ?? [])].join(' ')}</dd>
                </div>
                {envKeys.length > 0 ? (
                  <div className={t('skill-detail-fm-row')}>
                    <dt>env</dt>
                    <dd>{envKeys.length} 项</dd>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <div className={t('skill-detail-fm-row')}>
                  <dt>url</dt>
                  <dd>{spec.url}</dd>
                </div>
                {spec.type ? (
                  <div className={t('skill-detail-fm-row')}>
                    <dt>type</dt>
                    <dd>{spec.type}</dd>
                  </div>
                ) : null}
              </>
            )}
            {p.transport ? (
              <div className={t('skill-detail-fm-row')}>
                <dt>transport</dt>
                <dd>{p.transport}</dd>
              </div>
            ) : null}
            {p.auth ? (
              <div className={t('skill-detail-fm-row')}>
                <dt>auth</dt>
                <dd>{p.auth}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}
    </>
  );
}

/** Provider — endpoint metadata, the pinned model's detail row, then the
 *  provider's other catalog models. */
function ProviderBody({ p }: { p: ProviderPreview }): React.JSX.Element {
  const model = p.model;
  const pills: React.JSX.Element[] = [];
  if (model) {
    if (model.contextWindow) {
      pills.push(
        <span key="ctx" className="hit-tag">
          {formatCtx(model.contextWindow)} ctx
        </span>
      );
    }
    if (model.maxTokens) {
      pills.push(
        <span key="out" className="hit-tag">
          {formatCtx(model.maxTokens)} out
        </span>
      );
    }
    if (model.toolCall) {
      pills.push(
        <span key="tools" className={`hit-tag ${t('hit-tag--accent')}`}>
          tools
        </span>
      );
    }
    if (model.input?.includes('image')) {
      pills.push(
        <span key="vision" className="hit-tag">
          vision
        </span>
      );
    }
    if (model.input?.includes('audio') && !model.input.includes('tts')) {
      pills.push(
        <span key="aud-in" className="hit-tag">
          audio in
        </span>
      );
    }
    for (const out of model.output ?? []) {
      if (out === 'text' || out === 'embedding') continue;
      pills.push(
        <span key={`out-${out}`} className={`hit-tag ${t('hit-tag--accent')}`}>
          {out}
        </span>
      );
    }
    if (model.cost) {
      pills.push(
        <span key="cost" className="hit-tag" title="input / output, $ per M tokens">
          {money(model.cost.input)} / {money(model.cost.output)} $/M
        </span>
      );
    }
  }
  return (
    <>
      {p.baseUrl || p.api || p.docsUrl || p.websiteUrl ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>ENDPOINTS</div>
          <div className={t('skill-detail-meta')}>
            {p.baseUrl ? (
              <span>
                <span className={t('skill-detail-meta-k')}>BASE URL</span> <code>{p.baseUrl}</code>
              </span>
            ) : null}
            {p.api ? (
              <span>
                <span className={t('skill-detail-meta-k')}>API</span> {p.api}
              </span>
            ) : null}
            {p.docsUrl ? (
              <a className={m('pv-link')} href={p.docsUrl} target="_blank" rel="noreferrer">
                <Icon name="arrow-up-right" size={11} /> {hostOf(p.docsUrl)}
              </a>
            ) : null}
            {p.websiteUrl ? (
              <a className={m('pv-link')} href={p.websiteUrl} target="_blank" rel="noreferrer">
                <Icon name="arrow-up-right" size={11} /> {hostOf(p.websiteUrl)}
              </a>
            ) : null}
          </div>
        </section>
      ) : null}
      {model ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>MODEL</div>
          <div className={m('pv-head-line')}>
            <span className={m('pv-model-name')}>{model.name}</span>
            <span className={m('pv-head-byline')}>{model.id}</span>
          </div>
          {pills.length > 0 ? <div className={m('pv-badges')}>{pills}</div> : null}
        </section>
      ) : null}
      {p.siblingModels.length > 0 ? (
        <section className={t('skill-detail-fm')}>
          <div className={t('skill-detail-section-eyebrow')}>MODELS · {p.siblingModels.length}</div>
          <ul className={m('pv-sibs')}>
            {p.siblingModels.map((s) => (
              <li key={s.id}>
                <code>{s.id}</code>
                {s.name && s.name !== s.id ? <span className={m('pv-sib-name')}>{s.name}</span> : null}
                {s.contextWindow ? <span className="hit-tag">{formatCtx(s.contextWindow)} ctx</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
