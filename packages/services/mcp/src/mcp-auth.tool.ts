// mcp_auth — CC `createMcpAuthTool` parity: (re)authorize an MCP server parked
// in the needs-auth state. A 401 server is not re-probed for 15 min (the TTL);
// this tool clears the TTL and runs the OAuth flow so the next turn sees the
// server's tools. Interactive — it opens a browser and waits for the callback.
import { z } from 'zod';
import { defineTool, ToolMeta } from '@lucky/tools-core';

export const mcpAuthTool = ToolMeta({ displayKeys: ['server'] })(
  defineTool(
    async ({ server }: { server: string }) => {
      const { triggerMcpAuth, needsAuthServers } = await import('@lucky/services-mcp/index.js');
      const r = await triggerMcpAuth(server);
      if (r.ok) return `Authorized MCP server "${server}" — its tools are now available.`;
      const parked = needsAuthServers();
      return parked.length
        ? `${r.error}. Servers awaiting auth: ${parked.join(', ')}`
        : `${r.error}. No servers are currently awaiting auth.`;
    },
    {
      name: 'mcp_auth',
      description:
        'Authorize (or re-authorize) an MCP server that is awaiting authentication (needs-auth). ' +
        "Use this when a tool call reports the MCP server needs OAuth, or when the server's tools " +
        'are missing because its auth token expired. Opens a browser for the OAuth flow and waits ' +
        "for the callback, then the server's tools become available on the next turn.",
      schema: z.object({
        server: z.string().describe('The display name of the MCP server to authorize.'),
      }),
    }
  )
);
