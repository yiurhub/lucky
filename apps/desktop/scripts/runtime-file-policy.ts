/** Files omitted from an already-installed production closure. One policy for
 *  every staged tree, so what the prepare step drops and what the packer ships
 *  cannot drift apart (dsh desktop's `runtime-file-policy`). */

/** Identify build and diagnostic files omitted from the runtime. Unrecognized
 *  assets and target runtime binaries are retained. Paths name the copied
 *  `node_modules` tree, nested package containers included.
 * @param path - Path relative to the production node_modules directory.
 * @param target - Platform and architecture of the bundled Node executable.
 * @returns Omission reason, or undefined when the entry must be copied. */
export function desktopRuntimeFileExclusion(
  path: string,
  target: { platform: NodeJS.Platform; arch: string },
): string | undefined {
  const parts = path.split(/[\\/]/u)
  if (parts.some(part => ['.bin', '.pnpm', '.modules.yaml', '.pnpm-workspace-state-v1.json'].includes(part))) {
    return 'package-manager metadata'
  }
  const file = parts.at(-1) ?? ''
  if (/\.(?:[cm]?[jt]s|css)\.map$/u.test(file)) return 'source map'
  if (/\.d\.[cm]?ts$/u.test(file)) return 'TypeScript declaration'
  if (/\.(?:ts|tsx|mts|cts)$/u.test(file)) return 'TypeScript source'
  if (/\.tsbuildinfo$/u.test(file)) return 'TypeScript build cache'
  if (/^(?:README|CHANGELOG)(?:\.zh)?\.md$/u.test(file) || file === 'README.i18n.yaml') return 'package documentation'
  // Linker inputs, debug symbols and native sources are build-time only.
  if (/\.(?:c|h|pdb|lib)$/u.test(file)) return 'native build artefact'
  if (file.endsWith('.flow')) return 'Flow type stub'
  const packageParts = parts.slice(parts.lastIndexOf('node_modules') + 1)
  const nameParts = packageParts[0]?.startsWith('@') ? 2 : 1
  const name = packageParts.slice(0, nameParts).join('/')
  const entry = packageParts.slice(nameParts).join('/')
  if (name === 'node-pty' && entry.startsWith('prebuilds/')) {
    const platform = packageParts.at(nameParts + 1)
    if (platform !== undefined && platform !== `${target.platform}-${target.arch}`) return 'node-pty other platform'
    if (file.endsWith('.pdb')) return 'node-pty debug symbols'
  }
  // better-sqlite3 ships one `.node` per platform/arch at the prebuilds root.
  if (name === 'better-sqlite3' && entry.startsWith('prebuilds/')) {
    const binary = entry.slice('prebuilds/'.length).replace(/\.node$/u, '')
    if (binary !== `${target.platform}-${target.arch}`) return 'better-sqlite3 other platform'
  }
  // The ESM build embeds its BPE ranks; the CJS/dist/source/data trees are
  // only inputs to that build.
  if (name === 'gpt-tokenizer' && /^(?:cjs|dist|src|data)\//u.test(entry)) return 'gpt-tokenizer build input'
  if (name === '@mixmark-io/domino' && (entry === 'test' || entry.startsWith('test/'))) return 'Domino test fixtures'
  if (name === '@koromix/koffi-win32-x64' && entry === 'win32_x64/koffi.lib') return 'Koffi import library'
  return undefined
}
