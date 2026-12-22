import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { NetaudioClient, type CommandRunner } from "./dante/netaudioClient.js";
import { registerDanteTools } from "./tools/danteTools.js";
import { registerNetworkTools } from "./tools/networkTools.js";

export const SERVER_NAME = "av-network-mcp";
export const SERVER_VERSION = "0.1.0";

export interface AvNetworkMcpServerOptions {
  /** Injectable netaudio client (tests, custom binary/interface). */
  netaudio?: NetaudioClient;
  /** Injectable ping runner (tests). */
  pingRunner?: CommandRunner;
}

/**
 * Creates a configured McpServer exposing AV network tools (Dante, network planning and reporting today; NETGEAR switches,
 * AES67/PTP and multicast checks per ROADMAP.md).
 */
export function createAvNetworkMcpServer(options: AvNetworkMcpServerOptions = {}): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  const netaudio = options.netaudio ?? new NetaudioClient();
  registerDanteTools(server, netaudio);
  registerNetworkTools(server, netaudio, options.pingRunner);
  return server;
}
