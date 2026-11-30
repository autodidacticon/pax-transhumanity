import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createPaxMcpServer } from './server';
import { GameStore } from './store';

async function main(): Promise<void> {
  const store = new GameStore();
  const server = createPaxMcpServer(store);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`Pax Transhumanity MCP stdio error: ${(err as Error).stack ?? err}\n`);
  process.exit(1);
});
