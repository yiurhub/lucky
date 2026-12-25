import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
// SkillDetailModal — read-only inspector for one installed skill.
// Three zones: header band (name/description/metadata), frontmatter
// card (parsed YAML), and the full SKILL.md body. Loading and error
// states reuse AsyncContent's contract.

import { useEffect, useState } from 'react'
import { Modal, AsyncContent } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { md } from '@lucky/client-runtime/utils/markdown.js'
import { readSkill } from '@lucky/client-runtime/apis/skills.js'
import css from '@lucky/ui-settings-tools/tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { PreviewSkeleton } from './hub-preview'

const m = makeScoped(css)

interface SkillDetail {
  name: string
  description: string
  source: string
  installedAt: number
  body: string
  path: string
  properties: Record<string, unknown>
}

interface Props {
  /** Name of the skill to load. Pass `null` to keep the modal closed. */
  name: string | null
  onClose: () => void
}

/** Render `Record<string, unknown>` as a definition list. Nested
 *  values are stringified with a trailing `…` to keep rows single-line;
 *  the SKILL.md frontmatter is shallow by convention so the
 *  stringification rarely triggers. */
function renderFrontmatter(props: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(props).map(([k, v]) => {
    const s = typeof v === 'string' ? v : JSON.stringify(v)
    return [k, s.length > 80 ? s.slice(0, 77) + '…' : s]
  })
}

export function SkillDetailModal({ name, onClose }: Props): React.JSX.Element | null {
  const [data, setData] = useState<SkillDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Reset state on every name change so closing + reopening the modal
  // for a different skill doesn't briefly show the previous skill's
  // body during the new fetch.
  useEffect(() => {
    if (!name) {
      setData(null)
      setError(null)
      return
    }
    setData(null)
    setError(null)
    void readSkill(name)
      .then((r) => {
        if (r?.skill) setData(r.skill)
        else setError('Skill not found')
      })
      .catch((e: unknown) => { setError(e instanceof Error ? errorMessage(e) : String(e)) })
  }, [name])

  if (!name) return null
  const frontmatter = data ? renderFrontmatter(data.properties) : []
  return (
    <Modal
      open
      size="lg"
      title={
        <span className="shell-header">
          <span className="shell-header-eyebrow">SKILL · DETAIL</span>
          <span className="shell-header-id">{name}</span>
          {data ? <span className="shell-header-meta is-mono">{data.source}</span> : null}
        </span>
      }
      hideConfirm
      onConfirm={onClose}
      onClose={onClose}
    >
      <AsyncContent
        data={data}
        error={error}
        isEmpty={d => !d.body}
        emptyTitle="SKILL.md is empty"
        emptyHint="This skill ships no body — only the frontmatter metadata."
        loading={<PreviewSkeleton />}
        onRetry={() => {
          setData(null)
          setError(null)
          void readSkill(name)
        }}
      >
        {d => (
          <div className={m('skill-detail')}>
            <header className={m('skill-detail-head')}>
              <h3 className={m('skill-detail-name')}>{d.name}</h3>
              <p className={m('skill-detail-desc')}>{d.description || '（无描述）'}</p>
              <div className={m('skill-detail-meta')}>
                <span>
                  <span className={m('skill-detail-meta-k')}>SOURCE</span> {d.source}
                </span>
                <span>
                  <span className={m('skill-detail-meta-k')}>INSTALLED</span>{' '}
                  {d.installedAt ? new Date(d.installedAt).toISOString().slice(0, 10) : '—'}
                </span>
                <span>
                  <span className={m('skill-detail-meta-k')}>PATH</span> <code>{d.path}</code>
                </span>
              </div>
            </header>
            {frontmatter.length > 0 ? (
              <section className={m('skill-detail-fm')}>
                <div className={m('skill-detail-section-eyebrow')}>
                  <Icon name="tag" size={11} />
                  FRONTMATTER
                </div>
                <dl>
                  {frontmatter.map(([k, v]) => (
                    <div key={k} className={m('skill-detail-fm-row')}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null}
            <section className={m('skill-detail-body')}>
              <div className={m('skill-detail-section-eyebrow')}>
                <Icon name="file" size={11} />
                SKILL.md
              </div>
              <div
                className={m('skill-detail-md')}
                // text source: the user's own on-disk SKILL.md, fetched
                // from their own ~/.lucky/skills/. markdown-it is
                // configured with html:false so raw HTML is escaped.
                dangerouslySetInnerHTML={{ __html: md.render(d.body) }}
              />
            </section>
          </div>
        )}
      </AsyncContent>
    </Modal>
  )
}
