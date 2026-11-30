/** Build the VitePress plugin guide and place it inside the web application's
 *  static tree, under /plugin-docs/. The settings 插件开发 page embeds it; the
 *  backend and the desktop serve the same web dist. */
import { execSync } from 'node:child_process'
import { cpSync, existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
execSync('npm --prefix docs run build', { cwd: root, stdio: 'inherit' })
const source = resolve(root, 'docs/.vitepress/dist')
const target = resolve(root, 'apps/web/public/plugin-docs')
if (!existsSync(source)) throw new Error('docs build produced no output')

rmSync(target, { recursive: true, force: true })
cpSync(source, target, { recursive: true })
console.log(`docs: ${target}`)
