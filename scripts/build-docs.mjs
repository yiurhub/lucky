/** Build the native plugin guide manifest into the web application's static dist. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildDocsManifest } from './docs-manifest.mjs'

const root = resolve(import.meta.dirname, '..')
const docsRoot = resolve(root, 'docs')
const site = JSON.parse(readFileSync(resolve(docsRoot, 'site.json'), 'utf8'))
const target = resolve(root, 'apps/web/public/plugin-docs')
const manifest = buildDocsManifest(site, docsRoot)

rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
writeFileSync(resolve(target, 'manifest.json'), `${JSON.stringify(manifest)}\n`)
console.log(`docs: ${target}/manifest.json (${manifest.pages.length} pages)`)
