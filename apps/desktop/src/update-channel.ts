/** Resolve the update channel, source and GitHub source list sealed into the
 *  installed application manifest. Older manifests retain nightly and the
 *  server feed. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { DesktopUpdateChannel, DesktopUpdateSource } from '@lucky/contracts/update.js'

/** Update configuration fields embedded in the packaged application manifest. */
interface PackagedUpdateManifest {
  luckyDesktopUpdateChannel?: unknown
  luckyDesktopUpdateSource?: unknown
  luckyDesktopUpdateGithubRepo?: unknown
  luckyDesktopUpdateGithubRepos?: unknown
}

function readPackagedUpdateManifest(): PackagedUpdateManifest {
  return JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as PackagedUpdateManifest
}

/**
 * Read the packaged update channel.
 * @returns The validated channel; invalid explicit values reject.
 */
export function packagedUpdateChannel(): DesktopUpdateChannel {
  const manifest = readPackagedUpdateManifest()
  if (manifest.luckyDesktopUpdateChannel === undefined) return 'nightly'
  if (manifest.luckyDesktopUpdateChannel === 'nightly' || manifest.luckyDesktopUpdateChannel === 'stable') {
    return manifest.luckyDesktopUpdateChannel
  }
  throw new Error('desktop update: invalid packaged channel')
}

/**
 * Read the packaged update source (`default` server feed or `github` Releases).
 * @returns The validated source; manifests without a source keep the server feed.
 */
export function packagedUpdateSource(): DesktopUpdateSource {
  const manifest = readPackagedUpdateManifest()
  if (manifest.luckyDesktopUpdateSource === undefined) return 'default'
  if (manifest.luckyDesktopUpdateSource === 'default' || manifest.luckyDesktopUpdateSource === 'github') {
    return manifest.luckyDesktopUpdateSource
  }
  throw new Error('desktop update: invalid packaged source')
}

const GITHUB_REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u

/**
 * Read the packaged GitHub update sources (`owner/repo`, publish target first).
 * @returns Every configured source, deduplicated in check order; empty when
 *          the manifest names none (the single provider from app-update.yml applies).
 */
export function packagedUpdateGithubRepos(): string[] {
  const manifest = readPackagedUpdateManifest()
  const listed = manifest.luckyDesktopUpdateGithubRepos
  const raw = Array.isArray(listed)
    ? listed
    : typeof manifest.luckyDesktopUpdateGithubRepo === 'string'
      ? [manifest.luckyDesktopUpdateGithubRepo]
      : []
  const repos: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string' || !GITHUB_REPO_SLUG.test(entry) || entry.split('/').some(part => part === '.' || part === '..')) {
      throw new Error('desktop update: invalid packaged GitHub repository')
    }
    if (!repos.includes(entry)) repos.push(entry)
  }
  return repos
}
