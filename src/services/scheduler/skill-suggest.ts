/** Cron skill-suggestion detection — aioncore
 *  `crates/aionui-cron/src/skill_suggest.rs` + `skill_file.rs` parity.
 *
 *  Rule (ported 1:1): after a successful cron run, when the job's workspace
 *  contains a `SKILL_SUGGEST.md` the agent wrote during the run AND no skill
 *  file exists for that job yet, parse its frontmatter (`name` / `description`
 *  / body) and emit a `skill:suggest` bus event. Placeholder template lines
 *  and empty bodies are rejected; a content hash dedupes repeat suggestions
 *  per job. The save path writes the raw content to
 *  `<skills>/cron-<jobId>/SKILL.md` (aioncore `cron_skill_file_path`).
 */

import { readFile, access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { USER_SKILLS_DIR } from "@/services/skills/skill.js";
import { dispatch, EVENTS } from "@/services/bootstrap/events.js";

const SKILL_SUGGEST_FILENAME = "SKILL_SUGGEST.md";

// aioncore skill_file.rs PLACEHOLDER_PATTERNS / PLACEHOLDER_BODY_PATTERNS.
const PLACEHOLDER_PATTERNS = [
  "skill-name",
  "one-line description",
  "your-skill-name",
  "your skill name",
  "description of",
];
const PLACEHOLDER_BODY_PATTERNS = [
  "(full skill.md body",
  "full skill.md body",
  "(clear instructions for executing this task",
  "<full instructions: output format, tone, sources to check",
];

export interface ParsedSkillContent {
  name: string;
  description: string;
  body: string;
}

/** Parse a SKILL.md frontmatter (`---\nname: X\ndescription: Y\n---\nbody`).
 *  Returns null when the frontmatter is malformed or missing. */
export function parseFrontmatter(content: string): ParsedSkillContent | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!match) return null;
  const name = /^name:\s*(.+)$/m.exec(match[1])?.[1]?.trim() ?? "";
  const description = /^description:\s*(.+)$/m.exec(match[1])?.[1]?.trim() ?? "";
  if (!name || !description) return null;
  return { name, description, body: match[2].trim() };
}

const isPlaceholder = (value: string, patterns: string[]): boolean => {
  const lower = value.toLowerCase();
  return patterns.some((p) => lower.includes(p));
};

/** aioncore validate_skill_content: frontmatter required, body non-empty,
 *  name/description/body must not be template placeholders. */
export function validateSkillContent(content: string): ParsedSkillContent | null {
  const parsed = parseFrontmatter(content);
  if (!parsed || parsed.body.length === 0) return null;
  if (isPlaceholder(parsed.name, PLACEHOLDER_PATTERNS)) return null;
  if (isPlaceholder(parsed.description, PLACEHOLDER_PATTERNS)) return null;
  if (isPlaceholder(parsed.body, PLACEHOLDER_BODY_PATTERNS)) return null;
  return parsed;
}

/** aioncore cron_skill_file_path — the per-job skill file the detector checks
 *  and the save endpoint writes. */
export const cronSkillFile = (jobId: string): string => join(USER_SKILLS_DIR, `cron-${jobId}`, "SKILL.md");

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const lastHashByJob = new Map<string, string>();

/** aioncore SkillSuggestDetector.check_and_emit — run after a successful cron
 *  turn. No retry loop: the lucky invoke awaits the turn, so the file the
 *  agent wrote during the run is already on disk. */
export async function checkSkillSuggest(job: { id: string; sessionId: string; workdir?: string }): Promise<void> {
  const key = `${job.sessionId}:${job.id}`;
  if (!job.workdir || job.workdir.trim().length === 0) return;

  if (await fileExists(cronSkillFile(job.id))) {
    lastHashByJob.delete(key);
    return;
  }

  const content = await readFile(join(job.workdir, SKILL_SUGGEST_FILENAME), "utf-8").catch(() => null);
  if (!content || content.trim().length === 0) return;

  const validated = validateSkillContent(content);
  if (!validated) return;

  const hash = createHash("sha256").update(content.trim()).digest("hex").slice(0, 16);
  if (lastHashByJob.get(key) === hash) return;
  lastHashByJob.set(key, hash);

  dispatch(EVENTS.SKILL_SUGGEST, {
    sessionId: job.sessionId,
    jobId: job.id,
    cron_job_id: job.id,
    name: validated.name,
    description: validated.description,
    skill_content: content,
  });
}

/** aioncore write_raw_skill_file — persist a suggested skill as the job's
 *  skill file (raw content, validated first). The skills list picks the
 *  `cron-<jobId>` directory up automatically (`<name>/SKILL.md` layout). */
export async function saveCronSkill(jobId: string, content: string): Promise<{ ok: boolean; error?: string }> {
  const validated = validateSkillContent(content);
  if (!validated) return { ok: false, error: "invalid skill content" };
  const file = cronSkillFile(jobId);
  try {
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, content);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}
