import { getSkillsDir } from "@/config/index.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { execSync } from "child_process";
import { parseSkillContent, validateSkillContent, toPrompt, type SkillProperties } from "@mcp-b/agent-skills";

function skillsDir(): string {
  return getSkillsDir();
}

// SkillsMP API
const SKILLSMP_API_BASE = "https://skillsmp.com/api/v1";

interface SkillsMPSearchApiResponse {
  success: boolean;
  data: {
    skills: SkillsMPApiSkill[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  };
  meta: { requestId: string; responseTimeMs: number };
}

// Ensure skills directory exists
function ensureSkillsDir(): void {
  if (!existsSync(skillsDir())) {
    mkdirSync(skillsDir(), { recursive: true });
  }
}

export interface InstalledSkill {
  name: string;
  description: string;
  path: string;
  properties: SkillProperties;
  body: string;
}

export interface SkillSearchResult {
  name: string;
  description: string;
  source: "installed" | "marketplace";
  url?: string;
  githubUrl?: string;
  author?: string;
  stars?: number;
}

/**
 * List all installed skills from ~/.lucky/skills/
 */
export async function listSkills(): Promise<InstalledSkill[]> {
  ensureSkillsDir();

  if (!existsSync(skillsDir())) {
    return [];
  }

  const skills = readdirSync(skillsDir());
  if (skills.length === 0) {
    return [];
  }

  const installedSkills: InstalledSkill[] = [];

  for (const skill of skills) {
    const skillPath = join(skillsDir(), skill);
    const skillMdPath = join(skillPath, "SKILL.md");

    if (existsSync(skillMdPath)) {
      try {
        const content = readFileSync(skillMdPath, "utf-8");
        const { properties, body } = parseSkillContent(content);

        installedSkills.push({
          name: properties.name || skill,
          description: properties.description || "",
          path: skillPath,
          properties,
          body,
        });
      } catch (error) {
        // If parsing fails, still add with basic info
        installedSkills.push({
          name: skill,
          description: "Error parsing SKILL.md",
          path: skillPath,
          properties: { name: skill, description: "Error parsing SKILL.md" } as SkillProperties,
          body: "",
        });
      }
    }
  }

  return installedSkills;
}

/**
 * List installed skills (console output version for CLI)
 */
export async function listSkillsCli(): Promise<void> {
  const skills = await listSkills();

  if (skills.length === 0) {
    console.log("No skills installed.");
    return;
  }

  console.log("Installed skills:");
  for (const skill of skills) {
    console.log(`  - ${skill.name}: ${skill.description}`);
  }
}

/**
 * Search installed skills by keyword
 */
export async function searchInstalledSkills(keyword: string): Promise<InstalledSkill[]> {
  const skills = await listSkills();
  const keywordLower = keyword.toLowerCase();

  return skills.filter(skill =>
    skill.name.toLowerCase().includes(keywordLower) ||
    skill.description.toLowerCase().includes(keywordLower)
  );
}

/**
 * Get skill content for prompt generation
 */
export async function getSkillPrompt(skillName: string): Promise<string | null> {
  const skills = await listSkills();
  const skill = skills.find(s => s.name === skillName);

  if (!skill) {
    return null;
  }

  // Use toPrompt from @mcp-b/agent-skills
  return toPrompt([{
    content: readFileSync(join(skill.path, "SKILL.md"), "utf-8"),
    location: join("skills", skillName, "SKILL.md"),
  }]);
}

/**
 * Get all skills as prompt block for agent context
 */
export async function getAllSkillsPrompt(): Promise<string> {
  const skills = await listSkills();

  if (skills.length === 0) {
    return "";
  }

  const skillFiles = skills.map(skill => ({
    content: readFileSync(join(skill.path, "SKILL.md"), "utf-8"),
    location: join("skills", skill.name, "SKILL.md"),
  }));

  return toPrompt(skillFiles);
}

/**
 * Validate a SKILL.md content
 */
export function validateSkill(content: string): { valid: boolean; errors: string[] } {
  const errors = validateSkillContent(content);
  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Install a skill from local content (e.g., downloaded or copied)
 */
export async function installSkill(name: string, content: string): Promise<{ success: boolean; error?: string }> {
  ensureSkillsDir();

  // Validate the skill content first
  const validation = validateSkill(content);
  if (!validation.valid) {
    return { success: false, error: `Invalid SKILL.md: ${validation.errors.join(", ")}` };
  }

  const { properties } = parseSkillContent(content);
  const skillName = properties.name || name;

  // Create skill directory
  const skillPath = join(skillsDir(), skillName);
  if (!existsSync(skillPath)) {
    mkdirSync(skillPath, { recursive: true });
  }

  // Write SKILL.md
  const skillMdPath = join(skillPath, "SKILL.md");
  writeFileSync(skillMdPath, content, "utf-8");

  return { success: true };
}

/**
 * Search skills from SkillsMP marketplace (skillsmp.com)
 */
export async function searchMarketplace(
  keyword: string,
  options?: { limit?: number; sortBy?: "stars" | "recent"; page?: number },
): Promise<SkillSearchResult[]> {
  const params = new URLSearchParams({
    q: keyword,
    limit: String(options?.limit ?? 20),
    sortBy: options?.sortBy ?? "stars",
    page: String(options?.page ?? 1),
  });

  try {
    const response = await fetch(`${SKILLSMP_API_BASE}/skills/search?${params}`);
    if (!response.ok) {
      console.error(`SkillsMP API error: ${response.status} ${response.statusText}`);
      return [];
    }

    const data = await response.json() as SkillsMPSearchApiResponse;
    if (!data.success || !data.data?.skills) {
      return [];
    }

    return data.data.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      source: "marketplace" as const,
      url: skill.skillUrl,
      githubUrl: skill.githubUrl,
      author: skill.author,
      stars: skill.stars,
    }));
  } catch (error) {
    console.error(`SkillsMP search failed: ${error}`);
    return [];
  }
}

// ── Package manager helpers ───────────────────────────────────────────

/**
 * Check if iskill is available (via npx or bun x).
 */
function iskillAvailable(): boolean {
  // Fast path: globally installed
  const cmds = ["iskill --version", "bun x iskill --version", "npx iskill --version"];
  for (const cmd of cmds) {
    try {
      execSync(cmd, { stdio: "pipe", timeout: 8000 });
      return true;
    } catch {
      // Try next
    }
  }
  return false;
}

/**
 * Run iskill with the given arguments. Tries npx first, then bun x.
 * Sets GIT_CONFIG to force LF line endings (iskill fails on CRLF frontmatter).
 */
function runIskill(args: string): { ok: boolean; output: string } {
  const env = {
    ...process.env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.autocrlf",
    GIT_CONFIG_VALUE_0: "input",
  };
  const cmds = [`npx iskill ${args}`, `bun x iskill ${args}`];
  let lastError = "";
  for (const cmd of cmds) {
    try {
      const output = execSync(cmd, { stdio: "pipe", timeout: 60000, encoding: "utf-8", env });
      return { ok: true, output };
    } catch (e: any) {
      lastError = e.stderr || e.stdout || e.message || "";
    }
  }
  return { ok: false, output: lastError };
}

// ── Download & install (delegates to iskill package manager) ──────────

/**
 * Download and install a skill using iskill as the package manager.
 * Accepts a skill name or a GitHub repo shorthand (e.g. "anthropics/skills").
 * Use --skill flag to install a specific skill from a repo.
 */
export async function downloadSkill(
  source: string,
  options?: { skill?: string },
): Promise<{ success: boolean; error?: string }> {
  const dir = skillsDir();

  if (!iskillAvailable()) {
    return {
      success: false,
      error: "iskill is not installed. Install it via: npm i -g iskill   or   bun add -g iskill",
    };
  }

  // Check if already installed (by name)
  const installed = await listSkills();
  const hint = options?.skill || source.split("/").pop()?.replace(/-/g, " ") || source;
  if (installed.some((s) => s.name === hint)) {
    console.log(`Skill "${hint}" is already installed.`);
    return { success: true };
  }

  const skillFlag = options?.skill ? ` --skill ${options.skill}` : "";
  const method = process.platform === "win32" ? " --method copy" : "";
  const args = `add ${source} --path "${dir}"${skillFlag}${method} -y`;

  console.log(`Installing skill via iskill: ${args}`);
  const result = runIskill(args);

  if (result.ok) {
    console.log(result.output.trim());
    return { success: true };
  }
  return { success: false, error: `iskill install failed. Try manually: npx iskill ${args}` };
}

// ── Default skills initialization ────────────────────────────────────

const DEFAULT_SKILLS: { repo: string; skill: string }[] = [
  { repo: "anthropics/skills", skill: "skill-creator" },
];

/**
 * Install default skills on first startup if not already present.
 * Delegates to iskill package manager.
 */
export async function initDefaultSkills(): Promise<void> {
  // Check which default skills are missing
  const installed = await listSkills();
  const missing = DEFAULT_SKILLS.filter(
    ({ skill }) => !installed.some((s) => s.name === skill),
  );
  if (missing.length === 0) return;

  if (!iskillAvailable()) {
    console.log(
      "iskill package manager not found. Install it to auto-manage skills:\n" +
      "  npm i -g iskill    or    bun add -g iskill\n" +
      "Then run: npx iskill add anthropics/skills --path \"" + skillsDir() + "\" --skill skill-creator",
    );
    return;
  }

  for (const { repo, skill } of missing) {
    console.log(`Installing default skill: ${skill}...`);
    const result = await downloadSkill(repo, { skill });
    if (result.success) {
      console.log(`Default skill '${skill}' installed successfully.`);
    } else {
      console.log(`Could not install default skill '${skill}': ${result.error}`);
    }
  }
}

/**
 * Search skills (both installed and marketplace)
 */
export async function searchSkills(keyword: string): Promise<SkillSearchResult[]> {
  const results: SkillSearchResult[] = [];

  // Search installed skills
  const installed = await searchInstalledSkills(keyword);
  for (const skill of installed) {
    results.push({
      name: skill.name,
      description: skill.description,
      source: "installed",
    });
  }

  // Search marketplace
  const marketplace = await searchMarketplace(keyword);
  results.push(...marketplace);

  return results;
}

/**
 * Get skill by name (from installed skills)
 */
export async function getSkill(name: string): Promise<InstalledSkill | null> {
  const skills = await listSkills();
  return skills.find(s => s.name === name) || null;
}

/**
 * Remove a skill
 */
export async function removeSkill(name: string): Promise<{ success: boolean; error?: string }> {
  const skillPath = join(skillsDir(), name);

  if (!existsSync(skillPath)) {
    return { success: false, error: `Skill "${name}" not found` };
  }

  try {
    const { rmSync } = await import("fs");
    rmSync(skillPath, { recursive: true, force: true });
    return { success: true };
  } catch (error) {
    return { success: false, error: `Failed to remove skill: ${error}` };
  }
}
