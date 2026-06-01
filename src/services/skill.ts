import { getLuckyDir } from "@/config/index.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { parseSkillContent, validateSkillContent, toPrompt, type SkillProperties } from "@mcp-b/agent-skills";

export const SKILLS_DIR = join(getLuckyDir(), "workspaces", "skills");

// SkillsMP API
const SKILLSMP_API_BASE = "https://skillsmp.com/api/v1";

// Well-known official skill sources (fallback when SkillsMP API doesn't return the skill)
const OFFICIAL_SKILL_SOURCES: Record<string, { owner: string; repo: string; path: string; branch: string }> = {
  "anthropics-skills-skills-skill-creator-skill-md": {
    owner: "anthropics", repo: "skills", path: "skills/skill-creator", branch: "main",
  },
};

// Types for SkillsMP API responses
interface SkillsMPApiSkill {
  id: string;
  name: string;
  author: string;
  description: string;
  githubUrl: string;
  skillUrl: string;
  stars: number;
  updatedAt: string;
}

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
  if (!existsSync(SKILLS_DIR)) {
    mkdirSync(SKILLS_DIR, { recursive: true });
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

  if (!existsSync(SKILLS_DIR)) {
    return [];
  }

  const skills = readdirSync(SKILLS_DIR);
  if (skills.length === 0) {
    return [];
  }

  const installedSkills: InstalledSkill[] = [];

  for (const skill of skills) {
    const skillPath = join(SKILLS_DIR, skill);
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
  const skillPath = join(SKILLS_DIR, skillName);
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

// ── SkillsMP URL parsing ─────────────────────────────────────────────

/**
 * Parse a skillsmp.com skill page URL to extract the skill ID.
 * Handles URLs like:
 *   https://skillsmp.com/skills/{id}
 *   https://skillsmp.com/zh/skills/{id}
 */
function parseSkillsMPUrl(url: string): { skillId: string } | null {
  const match = url.match(/skillsmp\.com\/(?:zh\/)?skills\/([^/?#]+)/);
  if (!match) return null;
  return { skillId: match[1] };
}

// ── GitHub helpers ───────────────────────────────────────────────────

/**
 * Convert a GitHub tree URL to a raw content download URL.
 *   tree URL:  https://github.com/owner/repo/tree/branch/path/to/skill
 *   raw URL:   https://raw.githubusercontent.com/owner/repo/branch/path/to/skill/SKILL.md
 */
function githubTreeToRawUrl(githubUrl: string): string {
  const url = new URL(githubUrl);
  const parts = url.pathname.split("/").filter(Boolean);
  // parts = ["owner", "repo", "tree", "branch", ...pathSegments]

  if (parts.length >= 4 && parts[2] === "tree") {
    const owner = parts[0];
    const repo = parts[1];
    const branch = parts[3];
    const subPath = parts.slice(4).join("/");
    const fullPath = subPath ? `${subPath}/SKILL.md` : "SKILL.md";
    return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${fullPath}`;
  }

  // Fallback: assume main branch
  const owner = parts[0];
  const repo = parts[1];
  const subPath = parts.slice(2).join("/");
  const fullPath = subPath ? `${subPath}/SKILL.md` : "SKILL.md";
  return `https://raw.githubusercontent.com/${owner}/${repo}/main/${fullPath}`;
}

/**
 * Fetch SKILL.md content from a GitHub repository.
 * Tries raw.githubusercontent.com first, then falls back to the GitHub API.
 */
async function fetchSkillFromGitHub(githubUrl: string): Promise<string> {
  const rawUrl = githubTreeToRawUrl(githubUrl);

  // Try raw.githubusercontent.com
  let response = await fetch(rawUrl, {
    headers: { "User-Agent": "lucky/0.1.0" },
  });

  if (response.ok) {
    return await response.text();
  }

  // Fallback: GitHub Contents API
  const url = new URL(githubUrl);
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length >= 4 && parts[2] === "tree") {
    const owner = parts[0];
    const repo = parts[1];
    const subPath = parts.slice(4).join("/");
    const contentsPath = subPath ? `${subPath}/SKILL.md` : "SKILL.md";
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${contentsPath}`;

    response = await fetch(apiUrl, {
      headers: {
        "User-Agent": "lucky/0.1.0",
        "Accept": "application/vnd.github.v3.raw",
      },
    });

    if (response.ok) {
      return await response.text();
    }
  }

  throw new Error(
    `Failed to fetch skill from GitHub: raw URL returned ${response.status}. ` +
    `Ensure the repository is accessible.`,
  );
}

// ── Resolve skill source from SkillsMP ───────────────────────────────

/**
 * Resolve a skillsmp.com URL or skill name to its GitHub source and content.
 * Returns the SKILL.md content and metadata if found.
 */
async function resolveSkillSource(
  nameOrUrl: string,
): Promise<{ content: string; metadata: SkillsMPApiSkill } | null> {
  // Check if input is a skillsmp.com URL
  const parsed = parseSkillsMPUrl(nameOrUrl);

  if (parsed) {
    // Check official sources first
    const official = OFFICIAL_SKILL_SOURCES[parsed.skillId];
    if (official) {
      const githubUrl = `https://github.com/${official.owner}/${official.repo}/tree/${official.branch}/${official.path}`;
      const content = await fetchSkillFromGitHub(githubUrl);
      return {
        content,
        metadata: {
          id: parsed.skillId,
          name: official.path.split("/").pop() || "unknown",
          author: official.owner,
          description: "",
          githubUrl,
          skillUrl: nameOrUrl,
          stars: 0,
          updatedAt: "",
        },
      };
    }

    // Try searching SkillsMP API with the skill ID as query
    const searchTerm = parsed.skillId.replace(/-skill-md$/i, "").replace(/-/g, " ");
    const results = await searchMarketplace(searchTerm, { limit: 50 });

    // Find exact match by comparing skillUrl
    const match = results.find((r) => r.url && parseSkillsMPUrl(r.url)?.skillId === parsed.skillId);
    if (match && match.githubUrl) {
      const content = await fetchSkillFromGitHub(match.githubUrl);
      return {
        content,
        metadata: {
          id: parsed.skillId,
          name: match.name,
          author: match.author || "",
          description: match.description,
          githubUrl: match.githubUrl,
          skillUrl: match.url || nameOrUrl,
          stars: match.stars || 0,
          updatedAt: "",
        },
      };
    }

    return null;
  }

  // Input is a skill name — search marketplace
  const results = await searchMarketplace(nameOrUrl, { limit: 5 });
  if (results.length > 0 && results[0].githubUrl) {
    const content = await fetchSkillFromGitHub(results[0].githubUrl);
    return {
      content,
      metadata: {
        id: results[0].name,
        name: results[0].name,
        author: results[0].author || "",
        description: results[0].description,
        githubUrl: results[0].githubUrl,
        skillUrl: results[0].url || "",
        stars: results[0].stars || 0,
        updatedAt: "",
      },
    };
  }

  return null;
}

// ── Download & install ───────────────────────────────────────────────

/**
 * Download and install a skill from SkillsMP marketplace.
 * Accepts either a skill name or a skillsmp.com URL.
 */
export async function downloadSkill(nameOrUrl: string): Promise<{ success: boolean; error?: string }> {
  console.log(`Downloading skill: ${nameOrUrl}`);

  // Check if already installed (by name)
  const installed = await listSkills();
  const nameHint = nameOrUrl.replace(/https?:\/\/skillsmp\.com\/(?:zh\/)?skills\//, "").replace(/-skill-md$/i, "").replace(/-/g, " ");
  const alreadyInstalled = installed.find(
    (s) => s.name === nameOrUrl || s.name === nameHint,
  );
  if (alreadyInstalled) {
    console.log(`Skill "${alreadyInstalled.name}" is already installed.`);
    return { success: true };
  }

  try {
    const resolved = await resolveSkillSource(nameOrUrl);
    if (!resolved) {
      return { success: false, error: `Skill "${nameOrUrl}" not found on SkillsMP. Check the URL or try searching with a different name.` };
    }

    const { content, metadata } = resolved;

    // Validate before installing
    const validation = validateSkill(content);
    if (!validation.valid) {
      return { success: false, error: `Invalid SKILL.md: ${validation.errors.join(", ")}` };
    }

    const { properties } = parseSkillContent(content);
    const skillName = properties.name || metadata.name;

    return await installSkill(skillName, content);
  } catch (error: any) {
    return { success: false, error: `Failed to download skill: ${error.message || error}` };
  }
}

// ── Default skills initialization ────────────────────────────────────

/**
 * Install default skills on first startup if not already present.
 * Currently installs: skill-creator (from Anthropic's official skills repo)
 */
export async function initDefaultSkills(): Promise<void> {
  const installed = await listSkills();
  const hasSkillCreator = installed.some((s) => s.name === "skill-creator");

  if (!hasSkillCreator) {
    console.log("Installing default skill: skill-creator...");
    const result = await downloadSkill(
      "https://skillsmp.com/zh/skills/anthropics-skills-skills-skill-creator-skill-md",
    );
    if (result.success) {
      console.log("Default skill 'skill-creator' installed successfully.");
    } else {
      console.log(`Could not install default skill 'skill-creator': ${result.error}`);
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
  const skillPath = join(SKILLS_DIR, name);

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
