#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SagnexClient } from '@sagnex/sdk';
import { createTransportForProfile, resolveProfile } from '@sagnex/sdk/node';
import { createServer } from './server.js';
async function main() {
  const client = new SagnexClient(await createTransportForProfile(resolveProfile().resolved));
  const server = createServer(client);
  server.server.onclose = () => { void client.close(); };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.close().finally(() => client.close()); });
  try { await server.connect(new StdioServerTransport()); } catch (error) { await client.close(); throw error; }
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
