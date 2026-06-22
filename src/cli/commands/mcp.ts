import { Command } from "commander";
import chalk from "chalk";
import { loadConfig } from "@/config/index.js";

const mcpCmd = new Command("mcp");
mcpCmd.description("Inspect configured external MCP servers (lucky is an MCP client)");

// lucky mcp list — show configured servers and (by default) probe them live
// to list the tools each exposes. Use --no-probe to skip the connection and
// only print what's in config.
mcpCmd
  .command("list")
  .description("List configured MCP servers and the tools they expose")
  .option("--no-probe", "Skip live connection; only show config")
  .action(async (options) => {
    const servers = loadConfig().mcpServers ?? {};
    const names = Object.keys(servers);
    if (!names.length) {
      console.log(chalk.yellow("No MCP servers configured."));
      console.log(chalk.gray('Add an "mcpServers" entry to ~/.lucky/config.json, e.g.:'));
      console.log(chalk.gray(JSON.stringify({
        mcpServers: {
          filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
        },
      }, null, 2)));
      return;
    }

    if (!options.probe) {
      for (const n of names) {
        const s = (servers as Record<string, any>)[n];
        const kind = "command" in s ? `stdio: ${s.command}` : `http: ${s.url}`;
        console.log(`${chalk.cyan(n)}  ${chalk.gray(kind)}`);
      }
      return;
    }

    // Live probe — best effort, never throws (per-server failures are reported inline).
    const { listExternalServers } = await import("@/services/mcp-client.js");
    const infos = await listExternalServers();
    let total = 0;
    for (const info of infos) {
      const head = `${chalk.cyan(info.name)}  ${chalk.gray(info.transport)}`;
      if (info.error) {
        console.log(`${head}  ${chalk.red(`✗ ${info.error}`)}`);
      } else {
        console.log(`${head}  ${chalk.green(`${info.toolNames.length} tool(s)`)}`);
        for (const t of info.toolNames) console.log(`    ${chalk.white(t)}`);
        total += info.toolNames.length;
      }
    }
    console.log(chalk.gray(`Total: ${total} external tool(s)`));
  });

export default mcpCmd;
