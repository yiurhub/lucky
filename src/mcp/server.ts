import { FastMCP, Tool, Context, ContentResult, TextContent } from "fastmcp";
import { z } from "zod";
import { loadConfig } from "../config/index.js";
import { searchMemory, addMemory } from "../services/memory.js";
import { writeFile, readFile, fileHistory } from "../services/filesystem.js";
import { listCronJobs, addCronJob } from "../services/cron.js";
import { listSkills } from "../services/skill.js";
import { getLuckyDir } from "../config/index.js";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import git from "isomorphic-git";

// Configuration-driven tool enablement
interface MCPToolsConfig {
  memory_search: boolean;
  memory_add: boolean;
  file_write: boolean;
  file_read: boolean;
  git_commit: boolean;
  git_log: boolean;
  cron_list: boolean;
  cron_add: boolean;
  skill_list: boolean;
}

function getToolsConfig(): MCPToolsConfig {
  const config = loadConfig();
  const mcpTools = (config as any).mcp?.tools;
  return {
    memory_search: mcpTools?.memory_search ?? true,
    memory_add: mcpTools?.memory_add ?? true,
    file_write: mcpTools?.file_write ?? true,
    file_read: mcpTools?.file_read ?? true,
    git_commit: mcpTools?.git_commit ?? true,
    git_log: mcpTools?.git_log ?? true,
    cron_list: mcpTools?.cron_list ?? true,
    cron_add: mcpTools?.cron_add ?? true,
    skill_list: mcpTools?.skill_list ?? true,
  };
}

// Helper to ensure workspace git directory exists
async function ensureGitDir(): Promise<string> {
  const luckyDir = getLuckyDir();
  const wsDir = join(luckyDir, "workspaces", "git");
  if (!existsSync(wsDir)) {
    mkdirSync(wsDir, { recursive: true });
  }
  return wsDir;
}

// Get memfs instance for isomorphic-git
async function getMemoryFs() {
  const { fs } = await import("memfs");
  return fs;
}

// Create FastMCP server instance
const server = new FastMCP({
  name: "lucky-builtin",
  version: "1.0.0",
  instructions: "Lucky built-in MCP server providing access to memory, filesystem, git, cron, and skills.",
});

// Tool definitions with Zod schemas
const tools: Array<{
  name: string;
  tool: Tool<Record<string, unknown> | undefined, any>;
}> = [];

// memory_search tool
if (getToolsConfig().memory_search) {
  tools.push({
    name: "memory_search",
    tool: {
      name: "memory_search",
      description: "Search long-term memory using semantic keyword matching",
      parameters: z.object({
        query: z.string().describe("The search query to find related memory"),
        limit: z.number().optional().default(5).describe("Maximum number of results to return"),
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Searching memory: ${args.query}`);
        try {
          const results = await searchMemory(args.query, args.limit);
          if (results.length === 0) {
            return { content: [{ type: "text" as const, text: "No matching memory found." }] };
          }
          const formatted = results.map((m, i) =>
            `${i + 1}. [${new Date(m.timestamp).toISOString()}] ${m.content}`
          ).join("\n");
          return { content: [{ type: "text" as const, text: formatted }] };
        } catch (error) {
          context.log.error(`Memory search error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error searching memory: ${error}` }], isError: true };
        }
      },
    },
  });
}

// memory_add tool
if (getToolsConfig().memory_add) {
  tools.push({
    name: "memory_add",
    tool: {
      name: "memory_add",
      description: "Add a new memory entry to long-term storage",
      parameters: z.object({
        content: z.string().describe("The memory content to store"),
        userId: z.string().optional().default("default").describe("User ID for the memory"),
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Adding memory: ${args.content.substring(0, 50)}...`);
        try {
          const id = await addMemory(args.content, args.userId);
          return { content: [{ type: "text" as const, text: `Memory stored with ID: ${id}` }] };
        } catch (error) {
          context.log.error(`Memory add error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error adding memory: ${error}` }], isError: true };
        }
      },
    },
  });
}

// file_write tool
if (getToolsConfig().file_write) {
  tools.push({
    name: "file_write",
    tool: {
      name: "file_write",
      description: "Write content to a file in the workspace with git version tracking",
      parameters: z.object({
        path: z.string().describe("The file path relative to workspace"),
        content: z.string().describe("The content to write to the file"),
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Writing file: ${args.path}`);
        try {
          const hash = await writeFile(args.path, args.content);
          return { content: [{ type: "text" as const, text: `File written successfully. Git commit: ${hash}` }] };
        } catch (error) {
          context.log.error(`File write error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error writing file: ${error}` }], isError: true };
        }
      },
    },
  });
}

// file_read tool
if (getToolsConfig().file_read) {
  tools.push({
    name: "file_read",
    tool: {
      name: "file_read",
      description: "Read content from a file in the workspace",
      parameters: z.object({
        path: z.string().describe("The file path relative to workspace"),
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Reading file: ${args.path}`);
        try {
          const content = await readFile(args.path);
          return { content: [{ type: "text" as const, text: content }] };
        } catch (error) {
          context.log.error(`File read error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error reading file: ${error}` }], isError: true };
        }
      },
    },
  });
}

// git_commit tool
if (getToolsConfig().git_commit) {
  tools.push({
    name: "git_commit",
    tool: {
      name: "git_commit",
      description: "Create a git commit for a file with a custom message",
      parameters: z.object({
        path: z.string().describe("The file path relative to workspace"),
        message: z.string().describe("The commit message"),
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Git commit: ${args.path}`);
        try {
          const gitDir = await ensureGitDir();
          const fsDir = await getMemoryFs();

          // Ensure git repo exists
          await git.init({ fs: fsDir, dir: gitDir });

          // Add the file
          await git.add({ fs: fsDir, dir: gitDir, filepath: args.path });

          // Commit with the message
          const hash = await git.commit({
            fs: fsDir,
            dir: gitDir,
            message: args.message,
            author: { name: "lucky", email: "lucky@local" },
          });

          return { content: [{ type: "text" as const, text: `Committed as: ${hash}` }] };
        } catch (error) {
          context.log.error(`Git commit error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error committing: ${error}` }], isError: true };
        }
      },
    },
  });
}

// git_log tool
if (getToolsConfig().git_log) {
  tools.push({
    name: "git_log",
    tool: {
      name: "git_log",
      description: "View git commit history for a file or entire workspace",
      parameters: z.object({
        path: z.string().optional().describe("Optional file path to filter history"),
        depth: z.number().optional().default(50).describe("Maximum number of commits to return"),
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Git log: ${args.path || "workspace"}`);
        try {
          const gitDir = await ensureGitDir();
          const fsDir = await getMemoryFs();

          await git.init({ fs: fsDir, dir: gitDir });

          const logOptions: any = { fs: fsDir, dir: gitDir, depth: args.depth };
          if (args.path) {
            logOptions.ref = args.path;
          }

          const commits = await git.log(logOptions);

          if (commits.length === 0) {
            return { content: [{ type: "text" as const, text: "No commits found." }] };
          }

          const formatted = commits.map((c, i) =>
            `${i + 1}. ${c.oid.substring(0, 7)} - ${c.commit.message} (${new Date(c.commit.author.timestamp * 1000).toISOString()})`
          ).join("\n");

          return { content: [{ type: "text" as const, text: formatted }] };
        } catch (error) {
          context.log.error(`Git log error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error getting git log: ${error}` }], isError: true };
        }
      },
    },
  });
}

// cron_list tool
if (getToolsConfig().cron_list) {
  tools.push({
    name: "cron_list",
    tool: {
      name: "cron_list",
      description: "List all configured cron jobs",
      parameters: z.object({}),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info("Listing cron jobs");
        try {
          const jobs = await listCronJobs();
          if (jobs.length === 0) {
            return { content: [{ type: "text" as const, text: "No cron jobs configured." }] };
          }
          const formatted = jobs.map((j, i) =>
            `${i + 1}. [${j.id}] ${j.name} - Schedule: ${j.schedule}, Task: ${j.task}, Enabled: ${j.enabled}`
          ).join("\n");
          return { content: [{ type: "text" as const, text: formatted }] };
        } catch (error) {
          context.log.error(`Cron list error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error listing cron jobs: ${error}` }], isError: true };
        }
      },
    },
  });
}

// cron_add tool
if (getToolsConfig().cron_add) {
  tools.push({
    name: "cron_add",
    tool: {
      name: "cron_add",
      description: "Add a new cron job. Format: name|schedule|task",
      parameters: z.object({
        definition: z.string().describe("Cron job definition in format: name|schedule|task"),
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Adding cron job: ${args.definition}`);
        try {
          const id = await addCronJob(args.definition);
          return { content: [{ type: "text" as const, text: `Cron job added with ID: ${id}` }] };
        } catch (error) {
          context.log.error(`Cron add error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error adding cron job: ${error}` }], isError: true };
        }
      },
    },
  });
}

// skill_list tool
if (getToolsConfig().skill_list) {
  tools.push({
    name: "skill_list",
    tool: {
      name: "skill_list",
      description: "List all installed skills from ~/.lucky/skills/",
      parameters: z.object({}),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info("Listing skills");
        try {
          const luckyDir = getLuckyDir();
          const skillsDir = join(luckyDir, "skills");

          if (!existsSync(skillsDir)) {
            return { content: [{ type: "text" as const, text: "No skills installed." }] };
          }

          const { readdirSync, existsSync: ex, readFileSync: rf } = await import("fs");
          const { join: j } = await import("path");

          const skills = readdirSync(skillsDir);
          if (skills.length === 0) {
            return { content: [{ type: "text" as const, text: "No skills installed." }] };
          }

          const entries = [];
          for (const skill of skills) {
            const skillPath = j(skillsDir, skill);
            const readmePath = j(skillPath, "SKILL.md");
            if (ex(readmePath)) {
              const content = rf(readmePath, "utf-8");
              const { parseSkillContent } = await import("@mcp-b/agent-skills");
              const { properties, body } = parseSkillContent(content);
              entries.push(`- ${skill}: ${properties.description || properties.name || skill}`);
            } else {
              entries.push(`- ${skill}`);
            }
          }

          return { content: [{ type: "text" as const, text: "Installed skills:\n" + entries.join("\n") }] };
        } catch (error) {
          context.log.error(`Skill list error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error listing skills: ${error}` }], isError: true };
        }
      },
    },
  });
}

// Register all tools with server
for (const { tool } of tools) {
  server.addTool(tool);
}

// Start the MCP server with STDIO transport
export async function startMCPServer(): Promise<void> {
  await server.start({ transportType: "stdio" });
}

// Stop the MCP server
export async function stopMCPServer(): Promise<void> {
  await server.stop();
}

// Get list of available tools
export function getAvailableTools(): string[] {
  return tools.map(t => t.name);
}

// Export server for direct access
export { server };
