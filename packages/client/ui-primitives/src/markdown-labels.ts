import { useMemo } from 'react'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

/**
 * Localized chrome copy for dsh's MarkdownText. The identity is stable per
 * locale revision so MarkdownText's memoized render cache survives updates.
 * @returns Labels for code fences and footnotes.
 */
export function useMarkdownLabels(): MarkdownLabels {
  const t = useT(NS)
  return useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: t('markdown.copy'),
      copiedLabel: t('markdown.copied'),
      toolbarLabels: {
        codeLabel: t('markdown.code'),
        wrapLabel: t('markdown.wrap'),
        unwrapLabel: t('markdown.unwrap'),
      },
    },
    footnotes: t('markdown.footnotes'),
  }), [t])
}
