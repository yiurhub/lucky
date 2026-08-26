import { Command } from 'commander';
import chalk from 'chalk';
import { loadConfig } from '@/config/index.js';

const mcpCmd = new Command('mcp');
mcpCmd.description('MCP server management — inspect, install from catalog/registry, configure');

// lucky mcp list — show configured servers and (by default) probe them live
// to list the tools each exposes. Use --no-probe to skip the connection and
// only print what's in config.
mcpCmd
  .command('list')
  .description('List configured MCP servers and the tools they expose')
  .option('--no-probe', 'Skip live connection; only show config')
  .action(async (options) => {
    const servers = loadConfig().mcpServers ?? {};
    const names = Object.keys(servers);
    if (!names.length) {
      console.log(chalk.yellow('No MCP servers configured.'));
      console.log(chalk.gray('Add via `lucky mcp install <name>` or the wizard (`lucky init`).'));
      return;
    }

    if (!options.probe) {
      for (const n of names) {
        const s = (servers as Record<string, any>)[n];
        const kind = 'command' in s ? `stdio: ${s.command}` : `http: ${s.url}`;
        console.log(`${chalk.cyan(n)}  ${chalk.gray(kind)}`);
      }
      return;
    }

    // Live probe — best effort, never throws (per-server failures are reported inline).
    const { listExternalServers } = await import('@/services/mcp/index.js');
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

// lucky mcp install <name> — install from built-in catalog or MCP registry
mcpCmd
  .command('install')
  .arguments('<name>')
  .option('-s, --search', 'Search the MCP registry instead of catalog lookup')
  .description('Install an MCP server from the built-in catalog or official registry')
  .action(async (name: string, opts: { search?: boolean }) => {
    if (opts.search) {
      // Search the unified MCP sources
      const { search } = await import('@/services/registries.js');
      const { results, errors } = await search('mcp', name);
      if (!results.length) {
        console.log(chalk.yellow('No matches.'));
        if (errors.length) console.error(chalk.gray(`  Errors: ${errors.join('; ')}`));
        return;
      }
      for (const r of results) {
        const tag = r.registryId === 'mcp-catalog' ? 'catalog' : 'registry';
        console.log(`  [${tag}] ${r.name} — ${r.source}${r.transport ? ` (${r.transport})` : ''}`);
      }
      return;
    }

    // Try catalog first
    const { BUILTIN_MCP_ENTRIES, installMcpCatalogEntry } = await import('@/services/registries.js');
    const entry = BUILTIN_MCP_ENTRIES.find((e) => e.id === name);
    if (!entry) {
      console.log(chalk.yellow(`"${name}" not found in built-in catalog.`));
      console.log(chalk.gray(`Available: ${BUILTIN_MCP_ENTRIES.map((e) => e.name).join(', ')}`));
      console.log(chalk.gray(`Or search: lucky mcp install "${name}" --search`));
      return;
    }

    try {
      const hit = await installMcpCatalogEntry(name);
      console.log(chalk.green(`✓ MCP server "${name}" installed.`));
      const kind =
        hit.transport === 'stdio' ? `stdio: ${(hit.spec as any)?.command}` : `http: ${(hit.spec as any)?.url}`;
      console.log(chalk.gray(`  ${kind}`));
    } catch (e: any) {
      console.log(chalk.red(`Install failed: ${e?.message ?? e}`));
    }
  });

// lucky mcp catalog — list available catalog entries
mcpCmd
  .command('catalog')
  .description('List available built-in MCP catalog entries')
  .action(async () => {
    const { BUILTIN_MCP_ENTRIES } = await import('@/services/registries.js');
    if (!BUILTIN_MCP_ENTRIES.length) {
      console.log(chalk.yellow('No catalog entries found.'));
      return;
    }
    for (const e of BUILTIN_MCP_ENTRIES) {
      console.log(`${chalk.cyan(e.name)}  ${chalk.gray(e.transport ?? '?')}  ${e.description}`);
    }
  });

export default mcpCmd;
