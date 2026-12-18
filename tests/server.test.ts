import { describe, it, expect } from "vitest";
import { createAvNetworkMcpServer, SERVER_NAME } from "../src/server.js";
import { NetaudioClient } from "../src/dante/netaudioClient.js";

describe("createAvNetworkMcpServer", () => {
  it("constructs with an injected netaudio client without spawning the CLI", () => {
    const netaudio = new NetaudioClient({
      runner: async () => {
        throw new Error("runner must not be called during construction");
      },
    });
    const server = createAvNetworkMcpServer({ netaudio });
    expect(server).toBeDefined();
    expect(SERVER_NAME).toBe("av-network-mcp");
  });
});
