// HubPreview — the full pre-install preview behind a hub-search hit row
// (skill / mcp / provider). One modal, three bodies. The header band
// renders the hit's own fields immediately — identity survives loading
// and failures — while the rich sections load through the preview IPC;
// any missing piece is silently omitted, never an empty block.
//
// The header reads as a spec sheet: name + id, description, the hit's tag
// pills, then a label/value strip of the hard facts (source, installs,
// registry, version). Section cards, the frontmatter grid and the markdown
// sheet reuse the skill-detail-* classes from tools-panel.module.css so
// this modal and SkillDetailModal read as one visual system. While the
// fetch is in flight the body shows a section-shaped placeholder, so the
// modal opens at its loaded height instead of growing out of a spinner.

import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { AsyncContent, Button, Modal, Skeleton } from '@lucky/ui-primitives'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js'
import { useUIActions } from '@lucky/client-runtime/stores/ui-store.js'
import { md } from '@lucky/client-runtime/utils/markdown.js'
import type {
  BackendEnvelope,
  McpPreview,
  ProviderPreview,
  RegistryHit,
  RegistryPreview,
  SkillPreview,
} from '@lucky/contracts/types.js'
import toolsCss from '@lucky/ui-settings-tools/tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import type { CatalogHit } from './hub-search'
import { frontmatterRows, hostOf } from '@lucky/ui-settings/tools/shared.js'
import css from './hub-preview.module.css'
import { ListArtwork } from './list-artwork'
import { previewMcp } from '@lucky/client-runtime/apis/mcp.js'
import { providerCatalogDetail } from '@lucky/client-runtime/apis/providers.js'
import { previewSkill } from '@lucky/client-runtime/apis/skills.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)
const tp = makeScoped(toolsCss)

/** A hub-search row handed to the preview: registry hits (skill/mcp) or
 *  catalog hits (provider). */
export type PreviewHit = RegistryHit | CatalogHit

interface Props {
  kind: 'skill' | 'mcp' | 'provider'
  hit: PreviewHit
  /** provider: the source tab the hit came from, so the preview reads the
   *  same catalog (a custom mirror stays source-faithful). */
  sourceId?: string
  /** skill/mcp: install through the search surface's own handler. */
  onInstall?: (hit: RegistryHit) => Promise<void>
  /** skill: replace the installed copy from its upstream source. */
  onUpdate?: (hit: RegistryHit) => Promise<void>
  installing?: boolean
  updating?: boolean
  installed?: boolean
  updateAvailable?: boolean
  /** provider: hand the hit to the existing add flow (provider-add-modal). */
  onPick?: (hit: CatalogHit) => void
  onClose: () => void
}

/** Token-count shorthand — mirrors the hit-card pills (1.2M / 200k). */
export function formatCtx(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`
  return String(n)
}

/** $/M cost — catalog rates are often sub-cent (0.000003). */
function money(n: number): string {
  return `$${n >= 0.01 ? n.toFixed(2) : Number(n.toPrecision(2))}`
}

/** McpPreview.icon rides as an absolute http(s) URL only — anything else
 *  (registry name, field not yet populated) falls back to the tile. */
function mcpIcon(p: McpPreview): string | null {
  const v = (p as { icon?: unknown }).icon
  return typeof v === 'string' && /^https?:\/\//i.test(v) ? v : null
}

export function PreviewModal({
  kind,
  hit,
  sourceId,
  onInstall,
  onUpdate,
  installing,
  updating,
  installed,
  updateAvailable,
  onPick,
  onClose,
}: Props): React.JSX.Element {
  const t = useT(NS)
  const { toast } = useUIActions()
  const [data, setData] = useState<RegistryPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  // A dead brand-icon URL must not leave a broken-image glyph in the
  // identity chip — the letter tile is the universal fallback. The failed
  // URL is tracked rather than a boolean so the next preview's icon, being
  // a different value, is shown without an explicit reset.
  const [iconFailed, setIconFailed] = useState<string | null>(null)

  // Envelope failures keep the status: 0 = the fetch itself failed
  // (backend unreachable), >=400 carries the route's error text.
  useEffect(() => {
    let cancelled = false
    setData(null)
    setError(null)
    const req: Promise<BackendEnvelope<RegistryPreview>> =
      'registryId' in hit
        ? kind === 'skill'
          ? previewSkill(hit.id, hit.registryId)
          : previewMcp(hit.id, hit.registryId)
        : providerCatalogDetail(hit.providerId, hit.model.id, sourceId)
    req
      .then((r) => {
        if (cancelled) return
        if (r.ok) setData(r.data)
        else setError(r.error ? localizedError(r.error) : r.status === 0 ? t('preview.backendNoResponse') : t('preview.loadFailedHttp', { status: r.status }))
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(localizedError(e))
      })
    return () => {
      cancelled = true
    }
  }, [kind, hit, sourceId, attempt, t])

  const copy = useCallback(
    (text: string) => {
      void navigator.clipboard.writeText(text).then(() => { toast(t('preview.copied')) })
    },
    [toast, t],
  )

  const isReg = 'registryId' in hit
  const reg = isReg ? hit : null
  const cat = isReg ? null : hit
  const titleText = cat ? cat.model.name : (reg?.name ?? '')
  const idText = cat ? `${cat.providerId}/${cat.model.id}` : (reg?.id ?? '')
  // The hit row carries only what the search response had room for; the
  // preview carries the source's own prose. Skills author it in SKILL.md
  // frontmatter, MCP in the registry entry — either fills the hero when the
  // row brought none.
  const fmDesc =
    data?.kind === 'skill' && typeof data.frontmatter.description === 'string'
      ? data.frontmatter.description
      : undefined
  const pvDesc = data && 'description' in data && typeof data.description === 'string' ? data.description : undefined
  const desc = reg?.description ?? pvDesc ?? fmDesc

  // Tag pills — the qualitative labels only. The countable facts go in the
  // spec strip below, where they read as a sheet instead of a pill wall.
  const badges: React.JSX.Element[] = []
  if (reg) {
    if (reg.transport) {
      badges.push(
        <Tag key="tp" tone="info">
          {reg.transport}
        </Tag>,
      )
    }
    if (reg.trust === 'trusted') {
      badges.push(
        <span key="tr" title={t('preview.trustedTitle')}>
          <Tag tone="outline" className={tp('tag-gap')}><Icon name="check" size={12} /> {t('preview.trusted')}</Tag>
        </span>,
      )
    } else if (reg.trust === 'builtin') {
      badges.push(
        <span key="tr" title={t('preview.builtinTitle')}>
          <Tag tone="outline" className={tp('tag-gap')}><Icon name="sparkles" size={12} /> {t('preview.builtin')}</Tag>
        </span>,
      )
    }
  } else if (cat?.category) {
    badges.push(
      <Tag key="ct" tone="outline">
        {cat.category}
      </Tag>,
    )
  }

  // Spec strip — every hard fact the hit already carries, plus the ones
  // the preview adds once it lands. Absent fields simply don't render.
  const facts: Array<[string, React.ReactNode]> = []
  if (reg) {
    if (reg.source) facts.push([t('preview.factSource'), reg.source])
    if (reg.installs) facts.push([t('preview.factInstalls'), reg.installs.toLocaleString()])
    facts.push([t('preview.factRegistry'), reg.registryId])
    if (data?.kind === 'mcp') {
      if (data.version) facts.push([t('preview.factVersion'), `v${data.version}`])
      if (data.packages?.length) facts.push([t('preview.factPackages'), String(data.packages.length)])
      if (data.remotes?.length) facts.push([t('preview.factRemotes'), String(data.remotes.length)])
    }
    if (data?.kind === 'skill') {
      if (data.files.length) facts.push([t('preview.factFiles'), String(data.files.length)])
      facts.push([t('preview.factFrontmatter'), String(Object.keys(data.frontmatter).length)])
    }
  } else if (cat) {
    facts.push([t('preview.factProvider'), cat.providerId])
    facts.push([t('preview.factApi'), cat.api])
  }

  const mcpImg = reg && data?.kind === 'mcp' ? mcpIcon(data) : null
  const brandImg = mcpImg && mcpImg !== iconFailed ? mcpImg : null
  const tile = cat ? (
    <ProviderIcon icon={cat.icon} iconUrl={cat.iconUrl} name={cat.providerName} color={cat.iconColor} size={40} />
  ) : brandImg ? (
    // Decorative: the entry's name sits beside the chip, so an alt repeat
    // would only make the screen reader say it twice.
    <img
      className={m('pv-tile-img')}
      src={brandImg}
      alt=""
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => { setIconFailed(brandImg) }}
    />
  ) : (
    <ListArtwork kind={kind === 'skill' ? 'skill' : 'mcp'} size={40} />
  )

  return (
    <Modal
      open
      size="lg"
      hideConfirm
      onConfirm={onClose}
      onOpenChange={onClose}
      title={
        <span className="shell-header">
          <span className="shell-header-eyebrow">
            {kind === 'provider' ? t('preview.eyebrowProvider') : kind === 'skill' ? t('preview.eyebrowSkill') : t('preview.eyebrowMcp')}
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
              {facts.length > 0 ? (
                <div className={tp('skill-detail-meta')}>
                  {facts.map(([k, v]) => (
                    <span key={k}>
                      <span className={tp('skill-detail-meta-k')}>{k}</span> {v}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
          <AsyncContent
            data={data}
            error={error}
            // Nothing renderable for either registry kind means the body
            // would be a bare column under the header — say so instead.
            isEmpty={d =>
              d.kind === 'skill'
                ? !d.body.trim() && d.files.length === 0 && Object.keys(d.frontmatter).length === 0
                : d.kind === 'mcp'
                  ? !d.description &&
                    !d.readme &&
                    !d.repositoryUrl &&
                    !d.installCommand &&
                    !d.spec &&
                    !d.remotes?.length &&
                    !d.packages?.length
                  : false
            }
            emptyTitle={t('preview.emptyTitle')}
            emptyHint={
              kind === 'mcp'
                ? t('preview.emptyMcpHint')
                : t('preview.emptyHint')
            }
            errorTitle={t('preview.errorTitle')}
            loading={<PreviewSkeleton />}
            onRetry={() => { setAttempt(a => a + 1) }}
          >
            {d =>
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
              <Button variant="primary" onClick={() => { onPick(cat) }}>
                {t('preview.add')}
              </Button>
            </div>
          ) : null
        ) : reg && onInstall ? (
          <div className={m('pv-footer')}>
            {installed ? (
              updateAvailable && onUpdate ? (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  disabled={installing || updating}
                  onClick={() => void onUpdate(reg)}
                  title={t('skills.updateNamed', { name: reg.name })}
                  aria-label={t('skills.updateNamed', { name: reg.name })}
                >
                  <span className={tp(`skills-update-glyph${updating ? ' is-updating' : ''}`)} aria-hidden="true">
                    <Icon name="download" size={14} />
                  </span>
                </Button>
              ) : (
                <span className={m('pv-installed')}>
                  <Icon name="check" size={13} /> {t('preview.installed')}
                </span>
              )
            ) : kind === 'mcp' && !reg.spec ? (
              <span className={m('pv-manual')} title={t('preview.manualConfigHint')}>
                {t('preview.manualConfig')}
              </span>
            ) : (
              <Button variant="primary" disabled={installing} loading={installing} onClick={() => void onInstall(reg)}>
                {installing ? t('preview.installing') : t('preview.install')}
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

/** Section eyebrow with its mark. The icon gives each block a shape to
 *  scan for, so a long preview reads as a stack of named sections rather
 *  than one continuous column of text. */
function Eyebrow({ icon, children }: { icon: IconName; children: string }): React.JSX.Element {
  return (
    <div className={tp('skill-detail-section-eyebrow')}>
      <Icon name={icon} size={11} />
      {children}
    </div>
  )
}

/** Skill — file paths, parsed frontmatter, then the SKILL.md body
 *  rendered as markdown (html:false). Contents never render. */
function SkillBody({ p }: { p: SkillPreview }): React.JSX.Element {
  const t = useT(NS)
  const rows = frontmatterRows(p.frontmatter)
  return (
    <>
      {p.files.length > 0 ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="folder">{t('preview.sectionFiles')}</Eyebrow>
          <ul className={m('pv-files')}>
            {p.files.map(f => (
              <li key={f.path}>
                <code>{f.path}</code>
                {f.contents === undefined ? <span className={m('pv-file-skip')}>{t('preview.notIncluded')}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {rows.length > 0 ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="tag">{t('preview.sectionFrontmatter')}</Eyebrow>
          <dl>
            {rows.map(([k, v]) => (
              <div key={k} className={tp('skill-detail-fm-row')}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {p.body.trim() ? (
        <section className={tp('skill-detail-body')}>
          <Eyebrow icon="file">SKILL.md</Eyebrow>
          <div
            className={tp('skill-detail-md')}
            // text source: the source adapter's SKILL.md fetch; markdown-it
            // is configured with html:false so raw HTML is escaped.
            dangerouslySetInnerHTML={{ __html: md.render(p.body) }}
          />
        </section>
      ) : null}
    </>
  )
}

/** MCP — readme, remotes, packages, the copyable install command and the
 *  resolved connection spec (command/url, transport, auth). */
function McpBody({ p, copy }: { p: McpPreview; copy: (text: string) => void }): React.JSX.Element {
  const t = useT(NS)
  const cmd = p.installCommand
  const spec = p.spec
  const envKeys = spec && 'command' in spec ? Object.keys(spec.env ?? {}) : []
  return (
    <>
      {p.repositoryUrl ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="globe">{t('preview.sectionRepository')}</Eyebrow>
          <div className={tp('skill-detail-meta')}>
            <a className={m('pv-link')} href={p.repositoryUrl} target="_blank" rel="noreferrer">
              <Icon name="arrow-up-right" size={11} /> {hostOf(p.repositoryUrl)}
            </a>
          </div>
        </section>
      ) : null}
      {p.readme ? (
        <section className={tp('skill-detail-body')}>
          <Eyebrow icon="file">{t('preview.sectionReadme')}</Eyebrow>
          <div
            className={`${tp('skill-detail-md')} ${m('pv-readme')}`}
            // Registry readme text; same html:false markdown instance.
            dangerouslySetInnerHTML={{ __html: md.render(p.readme) }}
          />
        </section>
      ) : null}
      {p.remotes && p.remotes.length > 0 ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="globe">{t('preview.sectionRemotes')}</Eyebrow>
          <dl>
            {p.remotes.map((r, i) => (
              <div key={`${r.url}-${i}`} className={tp('skill-detail-fm-row')}>
                <dt>{r.type ?? 'remote'}</dt>
                <dd>{r.url}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {p.packages && p.packages.length > 0 ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="download">{t('preview.sectionPackages')}</Eyebrow>
          <dl>
            {p.packages.map((pkg, i) => (
              <div key={`${pkg.identifier}-${i}`} className={tp('skill-detail-fm-row')}>
                <dt>{pkg.registryType ?? 'package'}</dt>
                <dd>{[pkg.identifier, pkg.runtimeHint].filter(Boolean).join(' · ')}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {cmd ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="command">{t('preview.sectionInstall')}</Eyebrow>
          <div className={m('pv-cmd')}>
            <code>{cmd}</code>
            <button
              type="button"
              className={m('pv-copy')}
              onClick={() => { copy(cmd) }}
              title={t('preview.copy')}
              aria-label={t('preview.copyCommand')}
            >
              <Icon name="copy" size={13} />
            </button>
          </div>
        </section>
      ) : null}
      {spec ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="database">{t('preview.sectionConnectionSpec')}</Eyebrow>
          <dl>
            {'command' in spec ? (
              <>
                <div className={tp('skill-detail-fm-row')}>
                  <dt>{t('preview.specCommand')}</dt>
                  <dd>{[spec.command, ...(spec.args ?? [])].join(' ')}</dd>
                </div>
                {envKeys.length > 0 ? (
                  <div className={tp('skill-detail-fm-row')}>
                    <dt>{t('preview.specEnv')}</dt>
                    <dd>{t('preview.envCount', { n: envKeys.length })}</dd>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <div className={tp('skill-detail-fm-row')}>
                  <dt>{t('preview.specUrl')}</dt>
                  <dd>{spec.url}</dd>
                </div>
              </>
            )}
            {p.transport ? (
              <div className={tp('skill-detail-fm-row')}>
                <dt>{t('preview.specTransport')}</dt>
                <dd>{p.transport}</dd>
              </div>
            ) : null}
            {p.auth ? (
              <div className={tp('skill-detail-fm-row')}>
                <dt>{t('preview.specAuth')}</dt>
                <dd>{p.auth}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}
    </>
  )
}

/** Provider — endpoint metadata, the pinned model's detail row, then the
 *  provider's other catalog models. */
function ProviderBody({ p }: { p: ProviderPreview }): React.JSX.Element {
  const t = useT(NS)
  const model = p.model
  const siblingModels = (p as { siblingModels?: ProviderPreview['siblingModels'] }).siblingModels ?? []
  const pills: React.JSX.Element[] = []
  if (model) {
    if (model.contextWindow) {
      pills.push(
        <Tag key="ctx" tone="outline">
          {t('preview.pillCtx', { value: formatCtx(model.contextWindow) })}
        </Tag>,
      )
    }
    if (model.maxTokens) {
      pills.push(
        <Tag key="out" tone="outline">
          {t('preview.pillOut', { value: formatCtx(model.maxTokens) })}
        </Tag>,
      )
    }
    if (model.toolCall) {
      pills.push(
        <Tag key="tools" tone="info">
          {t('preview.pillTools')}
        </Tag>,
      )
    }
    if (model.input?.includes('image')) {
      pills.push(
        <Tag key="vision" tone="outline">
          {t('preview.pillVision')}
        </Tag>,
      )
    }
    if (model.input?.includes('audio') && !model.input.includes('tts')) {
      pills.push(
        <Tag key="aud-in" tone="outline">
          {t('preview.pillAudioIn')}
        </Tag>,
      )
    }
    for (const out of model.output ?? []) {
      if (out === 'text' || out === 'embedding') continue
      pills.push(
        <Tag key={`out-${out}`} tone="info">
          {out}
        </Tag>,
      )
    }
    if (model.cost) {
      pills.push(
        <span key="cost" title={t('preview.pillCostTitle')}>
          <Tag tone="outline">
            {money(model.cost.input)} / {money(model.cost.output)} $/M
          </Tag>
        </span>,
      )
    }
  }
  return (
    <>
      {p.baseUrl || p.api || p.docsUrl || p.websiteUrl ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="globe">{t('preview.sectionEndpoints')}</Eyebrow>
          <div className={tp('skill-detail-meta')}>
            {p.baseUrl ? (
              <span>
                <span className={tp('skill-detail-meta-k')}>{t('preview.fieldBaseUrl')}</span> <code>{p.baseUrl}</code>
              </span>
            ) : null}
            {p.api ? (
              <span>
                <span className={tp('skill-detail-meta-k')}>{t('preview.factApi')}</span> {p.api}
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
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="sparkles">{t('preview.sectionModel')}</Eyebrow>
          <div className={m('pv-head-line')}>
            <span className={m('pv-model-name')}>{model.name}</span>
            <span className={m('pv-head-byline')}>{model.id}</span>
          </div>
          {pills.length > 0 ? <div className={m('pv-badges')}>{pills}</div> : null}
        </section>
      ) : null}
      {siblingModels.length > 0 ? (
        <section className={tp('skill-detail-fm')}>
          <Eyebrow icon="database">{t('preview.sectionModels', { count: siblingModels.length })}</Eyebrow>
          <ul className={m('pv-sibs')}>
            {siblingModels.map(s => (
              <li key={s.id}>
                <code>{s.id}</code>
                {s.name && s.name !== s.id ? <span className={m('pv-sib-name')}>{s.name}</span> : null}
                {s.contextWindow ? <Tag tone="outline">{t('preview.pillCtx', { value: formatCtx(s.contextWindow) })}</Tag> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}

/** Detail-body placeholder. The section cards are the real ones wearing the
 *  shared skeleton shimmer, so the bones land exactly where the text will
 *  and the modal opens at the height a loaded preview occupies instead of
 *  growing out of a centred spinner. */
export function PreviewSkeleton(): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className={m('pv-skel')} role="status" aria-label={t('preview.loadingAria')} aria-busy="true">
      {[0, 1].map(s => (
        <section
          key={s}
          className={tp('skill-detail-fm is-skeleton')}
          style={{ '--row-delay': `${s * 80}ms` } as CSSProperties}
        >
          <Skeleton width={96} height={9} delay={s * 80} />
          <div className={m('pv-skel-rows')}>
            {[72, 54, 63].map((w, i) => (
              <Skeleton key={w} height={12} width={`${w}%`} delay={s * 80 + i * 40} />
            ))}
          </div>
        </section>
      ))}
      <section className={tp('skill-detail-body is-skeleton')} style={{ '--row-delay': '160ms' } as CSSProperties}>
        <Skeleton width={110} height={9} delay={160} />
        <div className={m('pv-skel-rows')}>
          {[94, 88, 91, 62, 90, 47].map((w, i) => (
            <Skeleton key={w} height={12} width={`${w}%`} delay={200 + i * 40} />
          ))}
        </div>
      </section>
    </div>
  )
}
