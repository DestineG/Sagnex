import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { SagnexClient } from '@sagnex/sdk';
import { executeTool, toolDescriptions, toolSchemas, type ToolName } from './tools.js';
export function createServer(client: SagnexClient): McpServer {
  const server = new McpServer({ name: 'sagnex', version: '0.1.0' });
  for (const name of Object.keys(toolSchemas) as ToolName[]) {
    server.registerTool(name, { description: toolDescriptions[name], inputSchema: toolSchemas[name], annotations: { readOnlyHint: Object.keys(toolSchemas).indexOf(name) < 5, destructiveHint: false, openWorldHint: false } }, async (input: unknown) => executeTool(client, name, input));
  }
  return server;
}
