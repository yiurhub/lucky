import { Command } from "commander";
import { startMCPServer, getAvailableTools, stopMCPServer } from "../../mcp/server.js";
import { loadConfig } from "../../config/index.js";

const mcpCmd = new Command("mcp");
mcpCmd.description("MCP (Model Context Protocol) server management commands");

// lucky mcp start - start MCP server
mcpCmd
  .command("start")
  .description("Start the MCP server with STDIO transport")
  .option("--config <path>", "Path to config file", ".lucky/config.json")
  .action(async (options) => {
    console.log("Starting Lucky MCP server...");
    console.log("Transport: STDIO (for MCP clients like Claude Desktop)");

    try {
      // Load and validate config
      const config = loadConfig();
      console.log(`Server name: lucky-builtin`);
      console.log(`Version: 1.0.0`);

      // Check which tools are enabled
      const toolsEnabled = (config as any).mcp?.tools;
      if (toolsEnabled) {
        console.log("Enabled tools:");
        for (const [tool, enabled] of Object.entries(toolsEnabled)) {
          if (enabled) {
            console.log(`  - ${tool}`);
          }
        }
      } else {
        console.log("Using default tool configuration");
      }

      console.log("\nServer ready. Use STDIO transport to connect.");

      // Start the MCP server - this will run until terminated
      await startMCPServer();
    } catch (error) {
      console.error("Failed to start MCP server:", error);
      process.exit(1);
    }
  });

// lucky mcp tools - list available tools
mcpCmd
  .command("tools")
  .description("List all available MCP tools")
  .option("--enabled", "Only show enabled tools", false)
  .action(async (options) => {
    try {
      const config = loadConfig();
      const toolsEnabled = (config as any).mcp?.tools;

      // Define all available tools
      const allTools = [
        { name: "memory_search", description: "Search long-term memory using semantic keyword matching" },
        { name: "memory_add", description: "Add a new memory entry to long-term storage" },
        { name: "file_write", description: "Write content to a file in the workspace with git version tracking" },
        { name: "file_read", description: "Read content from a file in the workspace" },
        { name: "git_commit", description: "Create a git commit for a file with a custom message" },
        { name: "git_log", description: "View git commit history for a file or entire workspace" },
        { name: "cron_list", description: "List all configured cron jobs" },
        { name: "cron_add", description: "Add a new cron job" },
        { name: "skill_list", description: "List all installed skills from ~/.lucky/skills/" },
      ];

      if (options.enabled) {
        // Only show enabled tools
        console.log("Enabled MCP tools:");
        for (const tool of allTools) {
          const isEnabled = toolsEnabled ? (toolsEnabled as any)[tool.name] !== false : true;
          if (isEnabled) {
            console.log(`  - ${tool.name}`);
            console.log(`    ${tool.description}`);
          }
        }
      } else {
        // Show all tools with their status
        console.log("Available MCP tools:");
        console.log();
        for (const tool of allTools) {
          const isEnabled = toolsEnabled ? (toolsEnabled as any)[tool.name] !== false : true;
          const status = isEnabled ? "enabled" : "disabled";
          console.log(`  [${status}] ${tool.name}`);
          console.log(`    ${tool.description}`);
          console.log();
        }
      }

      // Show total count
      const enabledCount = toolsEnabled
        ? allTools.filter(t => (toolsEnabled as any)[t.name] !== false).length
        : allTools.length;
      console.log(`Total: ${enabledCount}/${allTools.length} tools enabled`);
    } catch (error) {
      console.error("Failed to list tools:", error);
      process.exit(1);
    }
  });

// lucky mcp config - show MCP configuration
mcpCmd
  .command("config")
  .description("Show current MCP configuration")
  .action(async () => {
    try {
      const config = loadConfig();

      console.log("MCP Configuration:");
      console.log();

      if ((config as any).mcp) {
        console.log(`  Server name: lucky-builtin`);
        console.log(`  Server version: 1.0.0`);
        console.log(`  Transport: stdio`);
        console.log();
        console.log("  Tool configuration:");
        for (const [key, value] of Object.entries((config as any).mcp)) {
          console.log(`    ${key}: ${JSON.stringify(value)}`);
        }
      } else {
        console.log("  No MCP configuration found. Using defaults.");
        console.log("  To configure MCP tools, add mcp.tools to config.json:");
        console.log('  { "mcp": { "tools": { "memory_search": true, ... } } }');
      }
    } catch (error) {
      console.error("Failed to show MCP config:", error);
      process.exit(1);
    }
  });

export default mcpCmd;