import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import ssh2 from "ssh2";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NetaudioClient } from "../src/dante/netaudioClient.js";
import { assertShowCommand, loadSwitchLogins, withSwitch, type SwitchLogin } from "../src/netgear/sshReader.js";
import { pastedRunner, takeSnapshot } from "../src/netgear/switchSnapshot.js";
import { analyseSwitches } from "../src/reporting/switchFindings.js";
import { createAvNetworkMcpServer } from "../src/server.js";
import { console_, CORE_MAC, counters, PANEL_MAC, pasted } from "./fixtures/netgearConsole.js";

const snap = (outputs = console_) => takeSnapshot("Rack-SW", pastedRunner(pasted(outputs)));
const device = (name: string, port: number, extra = {}) => ({ name, ip: `10.10.30.${port}`, vlanId: 30, switchName: "Rack-SW", port, ...extra });

describe("takeSnapshot", () => {
  it("reads every table in the manual's layout", async () => {
    const s = await snap();
    expect(s).toMatchObject({ model: "M4250-10G2F-PoE+", firmware: "13.0.5.8", igmpQuerierVersion: 1, notes: [] });
    expect(s.ports).toEqual([
      { port: 1, enabled: true, up: true, speed: "1000", duplex: "Full" },
      { port: 2, enabled: true, up: true, speed: "100", duplex: "Half" },
      { port: 3, enabled: true, up: false },
      { port: 4, enabled: false, up: false },
      { port: 5, enabled: true, up: true, speed: "1000", duplex: "Full" },
    ]);
    expect(s.macTable).toHaveLength(3);
    expect(s.lldp).toEqual([{ port: 1, chassisId: CORE_MAC, systemName: "Core" }]);
    expect(s.poe[1]).toEqual({ port: 2, powerMilliwatts: 4200, status: "Delivering Power", fault: "No Error" });
    expect(s.poeBudget).toEqual({ availableWatts: 125, thresholdWatts: 112.5, consumedWatts: 8 });
    expect(s.counters).toHaveLength(3);
  });
  it("uses unit/slot/port on an M4350", async () => {
    const asked: string[] = [];
    const s = await takeSnapshot("Hall-SW", async (c) => {
      asked.push(c);
      return (console_[c.replace("1/0/", "0/")] ?? "").replace(/^0\//gm, "1/0/").replace(/ 0\//g, " 1/0/");
    });
    expect(asked).toContain("show interface 1/0/2");
    expect(s.macTable[0]!.port).toBe(1);
  });
  it("says what it could not read instead of reporting a healthy switch", async () => {
    const s = await snap({ "show version": "", "show port all": "% Invalid input detected" });
    expect(s.notes).toEqual(['Could not read "show port all" on Rack-SW.', 'Could not read "show mac-addr-table" on Rack-SW.']);
    expect(() => pastedRunner("no prompts here")).toThrow(/prompt lines/);
  });
});

describe("analyseSwitches", () => {
  it("finds a wrong port, a wrong VLAN, a PoE fault, half duplex and IGMPv1", async () => {
    const { findings, observed, portHint } = analyseSwitches(
      [device("Core", 5, { mac: CORE_MAC }), device("Panel", 2, { mac: PANEL_MAC }), device("Cam", 3, { mac: "00:04:13:AA:BB:09" })],
      [await snap()]
    );
    expect(findings.map((f) => f.category).sort()).toEqual(["half_duplex", "igmp", "link_flaps", "poe", "port_errors", "wrong_port", "wrong_vlan"]);
    expect(findings.find((f) => f.category === "wrong_port")!.message).toMatch(/Core is plugged into Rack-SW port 1/);
    expect(findings.find((f) => f.category === "wrong_vlan")!.devices).toEqual(["Panel"]);
    expect(observed.map((o) => o.name)).toEqual(["Core", "Panel"]);
    expect(portHint(device("Cam", 3))).toMatch(/no link/);
    expect(portHint(device("X", 4))).toMatch(/disabled/);
  });
  it("offers a MAC only when the planned port has exactly one unclaimed address", async () => {
    const s = await snap();
    const find = (...d: Parameters<typeof device>[]) => analyseSwitches(d.map((x) => device(...x)), [s]).discoveredMacs;
    expect(find(["New", 5])).toEqual([{ device: "New", mac: "00:04:13:AA:BB:03", switchName: "Rack-SW", port: 5 }]);
    expect(find(["New", 1], ["Core", 1, { mac: CORE_MAC }])).toEqual([]);
    s.macTable.push({ vlanId: 30, mac: "00:04:13:AA:BB:04", port: 5 });
    expect(find(["New", 5])).toEqual([]);
  });
  it("does not mistake an uplink for the device's own port", async () => {
    const edge = await snap();
    const core = { ...(await snap()), switchName: "Core-SW", macTable: edge.macTable.map((e) => ({ ...e, port: 10 })) };
    const onEdge = device("Core", 1, { mac: CORE_MAC });
    const placed = (s: typeof edge[]) => analyseSwitches([onEdge], s).findings.filter((f) => f.category === "wrong_port");
    expect(placed([core, edge])).toEqual([]);
    expect(placed([core])).toEqual([]);
  });
  it("prefers the planned port, then LLDP, when an edge switch has a single device", async () => {
    const entry = { vlanId: 30, mac: CORE_MAC, port: 1 };
    const edge = { ...(await snap()), switchName: "Edge-SW", macTable: [entry], lldp: [] };
    const core = { ...edge, switchName: "Core-SW", macTable: [{ ...entry, port: 10 }], lldp: [{ port: 10, chassisId: "x", systemName: "Edge-SW" }] };
    const wrong = (port: number) =>
      analyseSwitches([{ ...device("Core", port, { mac: CORE_MAC }), switchName: "Edge-SW" }], [core, edge]).findings.filter((f) => f.category === "wrong_port");
    expect(wrong(1)).toEqual([]);
    expect(wrong(7)[0]!.message).toMatch(/plugged into Edge-SW port 1,/);
  });
  it("matches MACs in any format", async () => {
    const s = await snap();
    for (const mac of ["0004.13aa.bb01", "00-04-13-aa-bb-01"]) {
      const r = analyseSwitches([device("Core", 5, { mac }), device("New", 1)], [s]);
      expect(r.observed.map((o) => o.name)).toEqual(["Core"]);
      expect(r.findings.some((f) => f.category === "wrong_port")).toBe(true);
      expect(r.discoveredMacs).toEqual([]);
    }
  });
  it("tells errors that are happening now from old ones", async () => {
    let reads = 0;
    const s = await takeSnapshot("Rack-SW", async (c) => (c === "show interface 0/2" ? counters(reads++ ? 57 : 7) : (console_[c] ?? "")), {
      sampleSeconds: 5,
      sleep: async () => {},
    });
    const errors = analyseSwitches([], [s]).findings.filter((f) => f.category === "port_errors");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ severity: "critical" });
    expect(errors[0]!.message).toMatch(/50 packet errors in 5 seconds/);
  });
});

describe("SSH", () => {
  const { private: hostKey, public: publicKey } = ssh2.utils.generateKeyPairSync("ed25519");
  const hostKeySha256 = `SHA256:${createHash("sha256").update(Buffer.from(publicKey.split(" ")[1]!, "base64")).digest("base64").replace(/=+$/, "")}`;
  const received: string[] = [];
  let enablePassword: string | undefined;
  let login: SwitchLogin;

  // Behaves like the switch console: echo, a `>` prompt until enable, and pages that wait for a key.
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (conn) => {
    conn.on("error", () => {});
    conn.on("authentication", (ctx) => (ctx.method === "password" && ctx.password === "pw" ? ctx.accept() : ctx.reject(["password"])));
    conn.on("session", (accept) => {
      const session = accept();
      session.on("pty", (ok) => ok?.());
      session.on("shell", (ok) => {
        const ch = ok();
        let mode = ">";
        let pages: string[] = [];
        let line = "";
        let askingPassword = false;
        const prompt = () => ch.write(`\r\n(Rack-SW) ${mode}`);
        const page = () => {
          ch.write(pages.shift()!.replace(/\n/g, "\r\n"));
          if (pages.length > 0) ch.write("--More-- or (q)uit");
          else prompt();
        };
        prompt();
        ch.on("data", (data: Buffer) => {
          for (const c of data.toString()) {
            if (pages.length > 0) {
              ch.write("\r                  \r");
              page();
            } else if (c !== "\n") line += c;
            else {
              const command = line;
              line = "";
              if (askingPassword) {
                askingPassword = command !== enablePassword;
                if (askingPassword) ch.write("\r\nPassword:");
                else {
                  mode = "#";
                  prompt();
                }
                continue;
              }
              received.push(command);
              ch.write(`${command}\r\n`);
              if (command === "enable" && enablePassword) {
                askingPassword = true;
                ch.write("Password:");
              } else if (command === "enable") {
                mode = "#";
                prompt();
              } else {
                pages = (console_[command] ?? "% Invalid input detected\n").match(/(?:.*\n){1,5}/g)!;
                page();
              }
            }
          }
        });
      });
    });
  });

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    login = { name: "Rack-SW", host: "127.0.0.1", port: (server.address() as AddressInfo).port, username: "admin", passwordEnv: "TEST_SWITCH_PW", hostKeySha256 };
    vi.stubEnv("TEST_SWITCH_PW", "pw");
  });
  afterEach(() => void received.splice(0));
  afterAll(() => {
    vi.unstubAllEnvs();
    server.close();
  });

  it("reads the same data over SSH as from a paste, sending only show commands", async () => {
    const live = await withSwitch(login, (show) => takeSnapshot("Rack-SW", show));
    expect(live).toEqual(await snap());
    expect(received[0]).toBe("enable");
    expect(received.slice(1).every((c) => c.startsWith("show "))).toBe(true);
  });
  it("refuses anything but show commands", async () => {
    for (const bad of ["reload", "show version\nreload", "show version | begin x", "configure"]) expect(() => assertShowCommand(bad)).toThrow(/Refusing/);
    await expect(withSwitch(login, (show) => show("write memory"))).rejects.toThrow(/Refusing/);
    expect(received).toEqual(["enable"]);
  });
  it("stops before sending the password when the host key is wrong", async () => {
    const wrong = { ...login, hostKeySha256: `SHA256:${"A".repeat(43)}` };
    await expect(withSwitch(wrong, async () => 1)).rejects.toThrow(/host key does not match/);
  });
  it("reports a bad password and an unset password variable", async () => {
    vi.stubEnv("TEST_BAD_PW", "nope");
    await expect(withSwitch({ ...login, passwordEnv: "TEST_BAD_PW" }, async () => 1)).rejects.toThrow(/authentication/i);
    await expect(withSwitch({ ...login, passwordEnv: "TEST_UNSET" }, async () => 1)).rejects.toThrow(/TEST_UNSET is not set/);
  });

  it("sends the enable password, and fails quickly when it is wrong", async () => {
    enablePassword = "en";
    vi.stubEnv("TEST_ENABLE", "en");
    vi.stubEnv("TEST_BAD_PW", "nope");
    try {
      expect(await withSwitch({ ...login, enablePasswordEnv: "TEST_ENABLE" }, (show) => show("show version"))).toMatch(/M4250/);
      const started = Date.now();
      await expect(withSwitch({ ...login, enablePasswordEnv: "TEST_BAD_PW" }, async () => 1)).rejects.toThrow(/refused the enable password/);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      enablePassword = undefined;
    }
  });
  it("refuses a password with a line break before connecting", async () => {
    vi.stubEnv("TEST_BAD_PW", "en\nreload");
    await expect(withSwitch({ ...login, enablePasswordEnv: "TEST_BAD_PW" }, async () => 1)).rejects.toThrow(/line break/);
    expect(received).toEqual([]);
  });

  it("adds switch data to the network report over MCP, and still reports when one switch fails", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "avnet-")), "switches.json");
    writeFileSync(file, JSON.stringify({ switches: [login, { ...login, name: "Dead-SW", port: 1 }] }));
    vi.stubEnv("AVNET_SWITCHES_CONFIG", file);
    expect(loadSwitchLogins()).toHaveLength(2);
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const pingRunner = async () => ({ stdout: "4 packets transmitted, 0 received, 100% packet loss", stderr: "", exitCode: 1 });
    await Promise.all([createAvNetworkMcpServer({ netaudio: new NetaudioClient({ runner: async () => ({ stdout: "[]", stderr: "", exitCode: 0 }) }), pingRunner }).connect(a), client.connect(b)]);
    const r = (await client.callTool({
      name: "avnet_network_report",
      arguments: { expected: [device("Core", 1, { mac: CORE_MAC }), device("Cam", 3)], switches: ["Rack-SW", "Dead-SW"], sampleSeconds: 0, pingCount: 1 },
    })) as { content: Array<{ text: string }> };
    const report = JSON.parse(r.content[0]!.text);
    expect(report.summary).toMatchObject({ expected: 2, online: 1, missing: 1 });
    expect(report.findings.find((f: { category: string }) => f.category === "missing").message).toMatch(/Cam .*no link/);
    expect(report.notes.join(" ")).toMatch(/Switch not read. Dead-SW/);
    await client.close();
  });
});
