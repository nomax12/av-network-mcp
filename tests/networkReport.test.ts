import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { NetaudioClient } from "../src/dante/netaudioClient.js";
import { buildNetworkReport } from "../src/reporting/networkReport.js";
import { parsePing, pingAll, pingArgs, type PingResult } from "../src/reporting/pingProbe.js";
import { createAvNetworkMcpServer } from "../src/server.js";

const linux = (sent: number, received: number) =>
  `--- ping statistics ---\n${sent} packets transmitted, ${received} received, 0% packet loss, time 1ms\n` +
  (received ? "rtt min/avg/max/mdev = 0.1/0.5/0.9/0.1 ms\n" : "");
const pings = (o: Record<string, number>) =>
  new Map<string, PingResult>(Object.entries(o).map(([ip, received]) => [ip, parsePing(ip, linux(20, received))]));
const dev = (n: number, extra = {}) => ({ name: `D${n}`, ip: `10.10.30.${n}`, ...extra });

describe("pingProbe", () => {
  it("parses Linux, macOS and Windows output", () => {
    expect(parsePing("x", linux(20, 19))).toMatchObject({ lossPercent: 5, avgMs: 0.5, maxMs: 0.9 });
    expect(parsePing("x", "4 packets transmitted, 0 packets received, 100.0% packet loss")).toMatchObject({ lossPercent: 100 });
    const win = "Reply from 10.0.0.1: Destination host unreachable.\nPackets: Sent = 1, Received = 1, Lost = 0 (0% loss)";
    expect(parsePing("x", win).received).toBe(0);
  });
  it("counts an address with no route as unreachable instead of failing the whole scan", async () => {
    const noRoute = async () => ({ stdout: "PING 10.10.20.5\n", stderr: "ping: connect: Network is unreachable", exitCode: 2 });
    const result = await pingAll(["10.10.20.5"], 4, noRoute);
    expect(result.get("10.10.20.5")).toEqual({ ip: "10.10.20.5", sent: 4, received: 0, lossPercent: 100 });
    const broken = async () => ({ stdout: "", stderr: "ping: invalid option", exitCode: 2 });
    await expect(pingAll(["10.10.20.5"], 4, broken)).rejects.toThrow(/Could not read ping/);
  });
  it("only accepts IPv4 addresses as arguments", () => {
    expect(() => pingArgs("-f", 1)).toThrow(/not an IPv4/);
  });
});

describe("buildNetworkReport", () => {
  it("reports missing devices and packet loss", () => {
    const r = buildNetworkReport([dev(1), dev(2), dev(3)], pings({ "10.10.30.1": 20, "10.10.30.2": 0, "10.10.30.3": 18 }));
    expect(r.summary).toEqual({ expected: 3, online: 2, missing: 1, withLoss: 1, unexpected: 0 });
    expect(r.findings.map((f) => f.category).sort()).toEqual(["missing", "packet_loss"]);
    expect(r.healthy).toBe(false);
  });
  it("blames the scanning computer when nothing answers", () => {
    const r = buildNetworkReport([dev(1), dev(2)], pings({ "10.10.30.1": 0, "10.10.30.2": 0 }));
    expect(r.findings.map((f) => f.category)).toEqual(["scanner"]);
  });
  it("groups devices behind one dead switch into one finding", () => {
    const expected = [dev(1, { switchName: "A" }), dev(2, { switchName: "B" }), dev(3, { switchName: "B" })];
    const r = buildNetworkReport(expected, pings({ "10.10.30.1": 20, "10.10.30.2": 0, "10.10.30.3": 0 }));
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ category: "shared_fault", devices: ["D2", "D3"] });
  });
  it("finds a device at the wrong address by MAC, and a swapped unit on the right one", () => {
    const mac = "00:04:13:AA:BB:01";
    const up = pings({ "10.10.30.1": 20 });
    const moved = buildNetworkReport([dev(1, { mac })], up, [{ source: "Dante", name: "X", ip: "10.10.20.9", mac: "000413aabb01" }]);
    expect(moved.findings[0]!.category).toBe("wrong_address");
    const swapped = buildNetworkReport([dev(1, { mac })], up, [{ source: "Dante", name: "X", ip: "10.10.30.1", mac: "000413aabb02" }]);
    expect(swapped.findings.map((f) => f.category)).toEqual(["missing", "unexpected"]);
    expect(swapped.devices[0]!.status).toBe("missing");
  });
  it("does not call a device missing when it only ignores ping", () => {
    const r = buildNetworkReport([dev(1)], pings({ "10.10.30.1": 0 }), [{ source: "Q-SYS", name: "d1", ip: "10.10.30.1" }]);
    expect(r.healthy).toBe(true);
    expect(r.findings[0]!.category).toBe("ping_blocked");
  });
});

describe("tools over MCP", () => {
  it("plans a network, then reports on it even when netaudio is unavailable", async () => {
    const server = createAvNetworkMcpServer({
      netaudio: new NetaudioClient({ runner: async () => Promise.reject(new Error("netaudio not installed")) }),
      pingRunner: async (_bin, args) => ({ stdout: linux(20, args.at(-1) === "10.10.30.21" ? 0 : 20), stderr: "", exitCode: 0 }),
    });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
      expect(r.isError, r.content[0]!.text).toBeFalsy();
      return JSON.parse(r.content[0]!.text);
    };
    const plan = await call("avnet_plan_network", { partsListText: "Model,Qty\nCore Nano,1\nTSC-70,1\n" });
    const report = await call("avnet_network_report", { expected: plan.devices });
    expect(report.summary).toMatchObject({ expected: 2, missing: 1 });
    expect(report.notes[0]).toMatch(/not checked/);
    await client.close();
  });
});
