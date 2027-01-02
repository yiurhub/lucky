/** Site structure configured by docs/site.mjs. */
export interface DocsSiteConfig {
  readonly title: string
  readonly description: string
  readonly nav: ReadonlyArray<{ readonly label: string; readonly page: string }>
  readonly sections: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly groups: ReadonlyArray<{
      readonly label: string
      readonly pages: ReadonlyArray<{ readonly slug: string; readonly label: string }>
    }>
  }>
}

export interface DocsManifest {
  readonly title: string
  readonly description: string
  readonly nav: ReadonlyArray<{ readonly label: string; readonly page: string }>
  readonly sections: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly groups: ReadonlyArray<{
      readonly label: string
      readonly pages: ReadonlyArray<{ readonly slug: string; readonly label: string; readonly title: string }>
    }>
  }>
  readonly pages: ReadonlyArray<{
    readonly slug: string
    readonly label: string
    readonly title: string
    readonly section: string
    readonly markdown: string
  }>
}

/**
 * Build the documentation manifest from markdown sources and site navigation.
 * @param site - Site structure (`title`, `description`, `nav`, `sections`).
 * @param docsRoot - Repository docs directory; defaults to the checkout's docs/.
 * @returns Manifest payload for `/plugin-docs/manifest.json`.
 */
export function buildDocsManifest(site: DocsSiteConfig, docsRoot?: string): DocsManifest
