import { getLuckyDir } from "@/config/index.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { parseSkillContent, validateSkillContent, toPrompt, type SkillProperties } from "@mcp-b/agent-skills";

export const SKILLS_DIR = join(getLuckyDir(), "workspaces", "skills");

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
 * Search skills from marketplace (agentskills.io)
 * This is a stub implementation that searches via web
 */
export async function searchMarketplace(keyword: string): Promise<SkillSearchResult[]> {
  // TODO: Implement actual marketplace API integration
  // For now, return stub results to demonstrate the interface
  console.log(`Searching skill marketplace for: ${keyword}`);

  // In a full implementation, this would call the agentskills.io API
  // const response = await fetch(`https://agentskills.io/api/skills/search?q=${encodeURIComponent(keyword)}`);
  // return response.json();

  // Return empty results as placeholder
  return [];
}

/**
 * Download and install a skill from the marketplace
 */
export async function downloadSkill(name: string): Promise<{ success: boolean; error?: string }> {
  console.log(`Downloading skill: ${name}`);

  try {
    // TODO: Implement actual download from agentskills.io
    // For now, search marketplace and report that it's not yet implemented
    const results = await searchMarketplace(name);

    if (results.length === 0) {
      // If no marketplace results, check if it's already installed locally
      const installed = await listSkills();
      const existing = installed.find(s => s.name === name);

      if (existing) {
        return { success: true };
      }

      return { success: false, error: `Skill "${name}" not found in marketplace` };
    }

    // Placeholder for actual download logic
    return { success: false, error: "Marketplace download not yet implemented" };
  } catch (error) {
    return { success: false, error: `Failed to download skill: ${error}` };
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
