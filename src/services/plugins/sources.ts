/** SourceResolver — parses a plugin install source URI into a fetcher.
 *  Each fetcher copies/extracts the source into a staging directory that
 *  plugin-install then validates and moves into ~/.lucky/plugins/<name>/.
 *
 *  Supported schemes:
 *    - file:// | ./ | ../ | /abs/path   → local directory copy
 *    - github:owner/repo | *.git        → git clone (depth=1)
 *    - http(s)://*.{tgz,tar.gz,zip}     → archive download + extract
 *    - <short-name> | registry:<name>   → skills.sh-compatible hub */

import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, basename, dirname, isAbsolute } from "path";
import { spawn } from "child_process";

export interface FetchResult {
  /** Absolute path to a staging directory containing plugin.json and/or SKILL.md. */
  stagingDir: string;
  /** Cleanup hook — best-effort delete of the staging dir. */
  cleanup: () => Promise<void>;
}

export interface SourceFetcher {
  (source: string): Promise<FetchResult>;
}

async function makeStagingDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `lucky-plugin-${prefix}-`));
}

/** Local-path fetcher — copies a directory verbatim into staging so the
 *  install step can move it into ~/.lucky/plugins/ without mutating the
 *  source. file:// URLs are unwrapped; relative paths must be absolute. */
const fetchLocal: SourceFetcher = async (source) => {
  const srcPath = source.startsWith("file://") ? new URL(source).pathname : source;
  if (!isAbsolute(srcPath)) throw new Error(`local source must be absolute or file:// URI: ${source}`);
  const stagingDir = await makeStagingDir("local");
  // copyFile-by-file rather than cp -r: avoids spawning a subprocess on
  // Windows and keeps the platform story inside Node.
  async function copyDir(src: string, dst: string): Promise<void> {
    await mkdir(dst, { recursive: true });
    for (const entry of await readdir(src, { withFileTypes: true })) {
      const sp = join(src, entry.name);
      const dp = join(dst, entry.name);
      if (entry.isDirectory()) await copyDir(sp, dp);
      else if (entry.isFile()) await copyFile(sp, dp);
    }
  }
  await copyDir(srcPath, stagingDir);
  return {
    stagingDir,
    cleanup: () => rm(stagingDir, { recursive: true, force: true }),
  };
};

/** Git fetcher — `git clone --depth=1` into a staging dir. Windows uses
 *  Git Bash (project Windows-first convention). */
function runCmd(cmd: string, args: string[], opts: { cwd?: string } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: "ignore", ...opts });
    proc.on("error", reject);
    proc.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`)));
  });
}

const fetchGit: SourceFetcher = async (source) => {
  // CC github objects encode ref/sha inline (`github:owner/repo@ref#sha`).
  // Strip them so url construction sees a clean locator, then hand ref/sha
  // to git: ref → `--branch`; sha → `--no-checkout` + `fetch --depth 1` +
  // checkout (lets a marketplace pin a commit). SSH `git@host:` forms never
  // reach here (resolve() routes only github:/git:///*.git/user-repo).
  const shaMatch = source.match(/#([a-f0-9]{7,40})$/i);
  const noSha = shaMatch ? source.slice(0, shaMatch.index) : source;
  const refMatch = noSha.match(/@([^@#]+)$/);
  const noRef = refMatch ? noSha.slice(0, refMatch.index) : noSha;
  const ref = refMatch?.[1];
  const sha = shaMatch?.[1];

  let url: string;
  if (noRef.startsWith("github:")) url = `https://github.com/${noRef.slice("github:".length)}`;
  else if (/^[\w.-]+\/[\w.-]+$/.test(noRef)) url = `https://github.com/${noRef}`; // bare user/repo shorthand
  else url = noRef;

  const stagingDir = await makeStagingDir("git");
  const git = async (args: string[]): Promise<void> => {
    if (process.platform === "win32") {
      const { findGitBash } = await import("@/agents/tools/bash/shell.js");
      const bash = findGitBash();
      if (!bash) throw new Error("git on Windows needs Git Bash — set up git or use a file:// source");
      await runCmd(bash, ["-lc", `git ${args.map((a) => `"${a}"`).join(" ")}`]);
    } else {
      await runCmd("git", args);
    }
  };
  if (sha) {
    await git(["clone", "--no-checkout", url, stagingDir]);
    await git(["-C", stagingDir, "fetch", "--depth", "1", "origin", sha]);
    await git(["-C", stagingDir, "checkout", sha]);
  } else {
    const args = ["clone", "--depth=1"];
    if (ref) args.push("--branch", ref);
    args.push(url, stagingDir);
    await git(args);
  }
  return { stagingDir, cleanup: () => rm(stagingDir, { recursive: true, force: true }) };
};

/** Archive fetcher — tgz/tar.gz/zip URL → staging dir. tar/zip tools are
 *  platform-defaults; Windows runs through Git Bash (project convention). */
async function fetchArchiveInner(source: string): Promise<string> {
  const stagingDir = await makeStagingDir("archive");
  const archivePath = join(stagingDir, basename(source));
  // Stream the archive down with fetch + write to disk.
  const response = await fetch(source);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  const buf = Buffer.from(await response.arrayBuffer());
  await writeFile(archivePath, buf);

  const isZip = /\.zip$/i.test(source);
  if (isZip) {
    // adm-zip is already in dependencies (used by skill installer).
    const AdmZip = (await import("adm-zip" as any)).default;
    const zip = new AdmZip(archivePath);
    // Path-traversal guard — reject entries that escape staging before
    // extraction (a malicious archive with ../../etc/x). adm-zip's own
    // sanitize is inconsistent across versions, so check explicitly.
    for (const e of zip.getEntries()) {
      if (e.entryName.includes("..")) throw new Error(`archive contains path-traversal entry: ${e.entryName}`);
    }
    zip.extractAllTo(stagingDir, true);
  } else {
    // .tgz / .tar.gz — use system tar (Git Bash on Windows).
    if (process.platform === "win32") {
      const { findGitBash } = await import("@/agents/tools/bash/shell.js");
      const bash = findGitBash();
      if (!bash) throw new Error("tar extract on Windows needs Git Bash");
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(bash, ["-lc", `tar -xzf "${archivePath}" -C "${stagingDir}"`], { stdio: "ignore" });
        proc.on("error", reject);
        proc.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`tar exited ${code}`)));
      });
    } else {
      await runCmd("tar", ["-xzf", archivePath, "-C", stagingDir]);
    }
  }
  // Archives often nest the contents in a single top-level dir; flatten
  // when that's the only entry so plugin.json/SKILL.md is directly at stagingDir.
  const entries = await readdir(stagingDir, { withFileTypes: true });
  const realEntries = entries.filter((e) => e.name !== basename(archivePath));
  if (realEntries.length === 1 && realEntries[0].isDirectory()) {
    const inner = join(stagingDir, realEntries[0].name);
    const tmp = stagingDir + "-flat";
    await runCmd("mv", [inner, tmp]);
    await rm(stagingDir, { recursive: true, force: true });
    await runCmd("mv", [tmp, stagingDir]);
  }
  return stagingDir;
}

const fetchArchive: SourceFetcher = async (source) => {
  const stagingDir = await fetchArchiveInner(source);
  return {
    stagingDir,
    cleanup: () => rm(stagingDir, { recursive: true, force: true }),
  };
};

/** Registry short-name fetcher — `mem0` / `registry:mem0`. Reuses the
 *  skills.sh-compatible hub (same payload shape as a skill's files list).
 *  The hub returns raw file contents; we materialise them into a
 *  staging dir as if they were a checkout. */
const fetchRegistry: SourceFetcher = async (source) => {
  const name = source.startsWith("registry:") ? source.slice("registry:".length) : source;
  const { sourceBaseUrl } = await import("@/services/plugins/registry.js");
  const base = await sourceBaseUrl("skills.sh");
  // Inline hub calls — skill.ts keeps downloadHub/searchHub private.
  async function hubGet<T>(path: string): Promise<T> {
    const res = await fetch(`${base}${path}`);
    if (!res.ok) throw new Error(`hub HTTP ${res.status}`);
    return res.json() as Promise<T>;
  }
  // skills.sh hub id is owner/repo/slug — accept a bare short name by
  // hitting the search endpoint first.
  let id = name;
  if (!name.includes("/")) {
    const j = await hubGet<{ skills: Array<{ id: string; name: string }> }>(`/api/search?q=${encodeURIComponent(name)}`);
    const hit = (j.skills ?? []).find((h) => h.name === name) ?? j.skills?.[0];
    if (!hit) throw new Error(`registry: no hit for "${name}"`);
    id = hit.id;
  }
  const parts = id.split("/");
  if (parts.length !== 3) throw new Error(`invalid hub id "${id}" (expected owner/repo/slug)`);
  const [owner, repo, slug] = parts;
  const j = await hubGet<{ files: Array<{ path: string; contents: string }> }>(`/api/download/${owner}/${repo}/${slug}`);
  const stagingDir = await makeStagingDir("reg");
  for (const f of (j.files ?? [])) {
    const p = join(stagingDir, f.path);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, f.contents);
  }
  return {
    stagingDir,
    cleanup: () => rm(stagingDir, { recursive: true, force: true }),
  };
};

/** Resolve a source URI to a fetcher. Schemes tried in order; plain
 *  short names fall through to registry.
 *
 *  Bare `user/repo` (no scheme, single slash) is shorthand for
 *  `github:user/repo` — matches how users paste GitHub URLs from the
 *  browser address bar. */
export function resolve(source: string): SourceFetcher {
  if (source.startsWith("file://") || source.startsWith("./") || source.startsWith("../") || isAbsolute(source)) return fetchLocal;
  if (source.startsWith("github:") || /^https?:\/\/.*\.git$/.test(source) || source.startsWith("git://")) return fetchGit;
  if (/^[\w.-]+\/[\w.-]+$/.test(source)) return fetchGit; // GitHub shorthand: user/repo
  if (/^https?:\/\/.*\.(tgz|tar\.gz|zip)$/i.test(source)) return fetchArchive;
  return fetchRegistry;
}

/** Resolve + fetch in one step. Returns the staging dir + cleanup. */
export async function fetchSource(source: string): Promise<FetchResult> {
  return resolve(source)(source);
}