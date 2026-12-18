import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { NetaudioClient } from "./dante/netaudioClient.js";
import { registerDanteTools } from "./tools/danteTools.js";

export const SERVER_NAME = "av-network-mcp";
export const SERVER_VERSION = "0.1.0";

export interface AvNetworkMcpServerOptions {
  /** Injectable netaudio client (tests, custom binary/interface). */
  netaudio?: NetaudioClient;
}

/**
 * Creates a configured McpServer exposing AV network tools (Dante today; NETGEAR switches,
 * AES67/PTP and multicast checks per ROADMAP.md).
 */
export function createAvNetworkMcpServer(options: AvNetworkMcpServerOptions = {}): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  registerDanteTools(server, options.netaudio ?? new NetaudioClient());
  return server;
}
