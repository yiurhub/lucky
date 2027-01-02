/** Build the VitePress plugin guide and place it inside the web application's
 *  static tree, under /plugin-docs/. The settings 插件开发 page embeds it; the
 *  backend and the desktop serve the same web dist. */
import { execSync } from 'node:child_process'
import { cpSync, existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const docs = resolve(root, 'docs')
// The guide has its own npm dependency tree (VitePress); a fresh checkout has
// not installed it yet, and the settings page embeds the built site, so the
// install is part of the build rather than a documented prerequisite.
if (!existsSync(resolve(docs, 'node_modules/vitepress'))) {
  console.log('docs: installing VitePress dependencies')
  execSync('npm install', { cwd: docs, stdio: 'inherit' })
}
execSync('npm run build', { cwd: docs, stdio: 'inherit' })
const source = resolve(root, 'docs/.vitepress/dist')
const target = resolve(root, 'apps/web/public/plugin-docs')
if (!existsSync(source)) throw new Error('docs build produced no output')

rmSync(target, { recursive: true, force: true })
cpSync(source, target, { recursive: true })
console.log(`docs: ${target}`)
