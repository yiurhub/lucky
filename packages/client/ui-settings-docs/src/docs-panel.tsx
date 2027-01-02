// 插件开发文档 — VitePress's Vue-docs-style site, embedded in settings.
// The guide is built by docs/build-docs.mjs and served from /plugin-docs/;
// this page only owns the frame, above 插件 in the nav.

import { useT } from '@lucky/client-runtime/i18n.js'
import css from './docs-panel.module.css'
import { NS } from './locales.js'

export function DocsPanel(): React.JSX.Element {
  const t = useT(NS)
  return (
    <section className="panel-page">
      <div className={css.frameWrap}>
        <iframe
          className={css.frame}
          src="/plugin-docs/"
          title={t('panel.iframeTitle')}
        />
      </div>
    </section>
  )
}
