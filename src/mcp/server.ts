import { FastMCP, Tool, ContentResult, TextContent } from "fastmcp";
import { z } from "zod";
import { loadConfig } from "@/config/index.js";
import { searchMemory, addMemory, updateMemory, deleteMemory } from "@/services/memory.js";
import { writeFile, readFile } from "@/services/filesystem.js";
import { DEFAULT_SESSION } from "@/agents/state.js";

const SESSION_PARAM = { sessionId: z.string().optional().default(DEFAULT_SESSION).describe("Session ID") };

// Configuration-driven tool enablement
interface MCPToolsConfig {
  memory_search: boolean;
  memory_add: boolean;
  memory_update: boolean;
  memory_delete: boolean;
  file_write: boolean;
  file_read: boolean;
}

function getToolsConfig(): MCPToolsConfig {
  const config = loadConfig();
  const mcpTools = (config as any).mcp?.tools;
  return {
    memory_search: mcpTools?.memory_search ?? true,
    memory_add: mcpTools?.memory_add ?? true,
    memory_update: mcpTools?.memory_update ?? true,
    memory_delete: mcpTools?.memory_delete ?? true,
    file_write: mcpTools?.file_write ?? true,
    file_read: mcpTools?.file_read ?? true,
  };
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
        ...SESSION_PARAM,
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Searching memory: ${args.query}`);
        try {
          const { results } = await searchMemory(args.sessionId, args.query, args.limit);
          if (results.length === 0) {
            return { content: [{ type: "text" as const, text: "No matching memory found." }] };
          }
          const formatted = results.map((m, i) =>
            `${i + 1}. ${m.memory.slice(0, 200)}`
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
        ...SESSION_PARAM,
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Adding memory: ${args.content.substring(0, 50)}...`);
        try {
          const result = await addMemory(args.sessionId, args.content);
          return { content: [{ type: "text" as const, text: `Memory stored with ID: ${result.results[0]?.id || "unknown"}` }] };
        } catch (error) {
          context.log.error(`Memory add error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error adding memory: ${error}` }], isError: true };
        }
      },
    },
  });
}

// memory_update tool
if (getToolsConfig().memory_update) {
  tools.push({
    name: "memory_update",
    tool: {
      name: "memory_update",
      description: "Update an existing memory entry (soft-delete old + create new)",
      parameters: z.object({
        id: z.string().describe("The ID of the memory entry to update"),
        content: z.string().describe("The new content to replace the existing memory"),
        ...SESSION_PARAM,
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Updating memory: ${args.id}`);
        try {
          const newId = await updateMemory(args.sessionId, args.id, args.content);
          return { content: [{ type: "text" as const, text: newId ? `Memory updated. New ID: ${newId}` : "Memory update failed" }] };
        } catch (error) {
          context.log.error(`Memory update error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error updating memory: ${error}` }], isError: true };
        }
      },
    },
  });
}

// memory_delete tool
if (getToolsConfig().memory_delete) {
  tools.push({
    name: "memory_delete",
    tool: {
      name: "memory_delete",
      description: "Soft-delete a memory entry by its ID",
      parameters: z.object({
        id: z.string().describe("The ID of the memory entry to delete"),
        ...SESSION_PARAM,
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Deleting memory: ${args.id}`);
        try {
          const ok = await deleteMemory(args.sessionId, args.id);
          return { content: [{ type: "text" as const, text: ok ? `Memory ${args.id} deleted` : `Memory ${args.id} not found` }] };
        } catch (error) {
          context.log.error(`Memory delete error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error deleting memory: ${error}` }], isError: true };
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
        ...SESSION_PARAM,
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Writing file: ${args.path}`);
        try {
          const hash = await writeFile(args.path, args.content, args.sessionId);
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
        ...SESSION_PARAM,
      }),
      execute: async (args, context): Promise<ContentResult | TextContent> => {
        context.log.info(`Reading file: ${args.path}`);
        try {
          const content = await readFile(args.path, args.sessionId) as string;
          return { content: [{ type: "text" as const, text: content }] };
        } catch (error) {
          context.log.error(`File read error: ${error}`);
          return { content: [{ type: "text" as const, text: `Error reading file: ${error}` }], isError: true };
        }
      },
    },
  });
}

// All possible tool definitions (used by CLI `mcp tools` command)
export const ALL_TOOL_DEFINITIONS: Array<{ name: string; description: string }> = [
  { name: "memory_search", description: "Search long-term memory using semantic keyword matching" },
  { name: "memory_add", description: "Add a new memory entry to long-term storage" },
  { name: "memory_update", description: "Update an existing memory entry (soft-delete old + create new)" },
  { name: "memory_delete", description: "Soft-delete a memory entry by its ID" },
  { name: "file_write", description: "Write content to a file in the workspace with git version tracking" },
  { name: "file_read", description: "Read content from a file in the workspace" },
];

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
