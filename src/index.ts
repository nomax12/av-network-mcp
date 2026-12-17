#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAvNetworkMcpServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

/**
 * stdio only for now. A Streamable HTTP transport is intentionally NOT included until it ships
 * with authentication from day one (see ROADMAP.md item N0.3) — these tools can change live
 * network routing.
 */
async function main(): Promise<void> {
  const server = createAvNetworkMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[${SERVER_NAME}] v${SERVER_VERSION} running on stdio`);
}

main().catch((err) => {
  console.error(`[${SERVER_NAME}] Fatal: ${(err as Error).message}`);
  process.exit(1);
});
