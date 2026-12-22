import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { generateSwitchConfig } from "../src/netgear/switchConfig.js";
import { planNetwork } from "../src/planning/networkPlan.js";
import { createAvNetworkMcpServer } from "../src/server.js";

const plan = planNetwork([
  { model: "M4250-26G4F-PoE+", name: "Rack-SW" },
  { model: "M4350-24X4V", name: "Hall-SW", location: "Hall" },
  { model: "Core 110f", name: "Core", mac: "00:04:13:AA:BB:01" },
  { model: "ATND1061", name: "Mic" },
]);

describe("generateSwitchConfig", () => {
  it("writes VLANs, IGMPv2 queriers, DHCP and reservations on the core switch only", () => {
    const r = generateSwitchConfig(plan, { uplinkPorts: { "Rack-SW": [26], "Hall-SW": [24] } });
    const [core, edge] = r.switches;
    expect(core!.commands).toContain('vlan 30\nvlan name 30 "Q-SYS"');
    expect(core!.commands).toContain("set igmp querier 30 address 10.10.30.1");
    expect(core!.commands).toContain("set igmp querier version 2");
    expect(core!.commands).toContain("ip dhcp excluded-address 10.10.30.1 10.10.30.199\nip dhcp excluded-address 10.10.30.251 10.10.30.254");
    expect(core!.commands).toContain("ip dhcp pool RES1\nclient-name Core\nhardware-address 0004.13aa.bb01 1\nhost 10.10.30.20 255.255.255.0");
    expect(core!.commands).toContain("interface 0/1\ndescription Mic\nswitchport mode access\nswitchport access vlan 20");
    expect(edge!.commands).toContain("interface 1/0/24\ndescription Uplink\nswitchport mode trunk");
    expect(edge!.commands).toContain("set igmp 30");
    expect(edge!.commands).not.toMatch(/querier|dhcp|routing/);
    expect(r.switches.every((s) => !s.commands.includes("write memory"))).toBe(true);
    expect(r.engageReservationCsv).toBe("host,MAC address,IP address\nCore,00:04:13:aa:bb:01,10.10.30.20");
  });
  it("leaves out DHCP and routing when the site has its own server", () => {
    const r = generateSwitchConfig(plan, { dhcpServer: false });
    expect(r.switches[0]!.commands).not.toMatch(/dhcp|routing/);
    expect(r.notes.join(" ")).toMatch(/no uplink ports/);
  });
  it("rejects an uplink the plan already uses, and unknown switches", () => {
    expect(() => generateSwitchConfig(plan, { uplinkPorts: { "Rack-SW": [1] } })).toThrow(/is an uplink/);
    expect(() => generateSwitchConfig(plan, { coreSwitch: "Nope" })).toThrow(/not a switch/);
  });
  it("rejects bad DHCP pools and leaves out an empty excluded range", () => {
    const pool = (start: string, end: string, gateway = "10.10.30.254") => {
      const vlans = plan.vlans.map((v) => (v.id === 30 ? { ...v, gateway, dhcpPool: { start, end } } : v));
      return generateSwitchConfig({ ...plan, vlans }).switches[0]!.commands;
    };
    const full = pool("10.10.30.1", "10.10.30.253");
    expect(full).not.toContain("excluded-address 10.10.30.1 ");
    expect(full).toContain("excluded-address 10.10.30.254 10.10.30.254");
    expect(() => pool("10.10.30.0", "10.10.30.9")).toThrow(/invalid DHCP pool/);
    expect(() => pool("10.10.30.9", "10.10.30.2")).toThrow(/invalid DHCP pool/);
    expect(() => pool("10.10.20.2", "10.10.30.9")).toThrow(/invalid DHCP pool/);
    expect(() => pool("10.10.30.2", "10.10.30.9", "10.10.30.5")).toThrow(/gateway/);
    const strayed = plan.dhcpReservations.map((r) => ({ ...r, ip: "10.10.20.7" }));
    expect(() => generateSwitchConfig({ ...plan, dhcpReservations: strayed })).toThrow(/not a usable address/);
  });
  it("accepts a plan over MCP, and refuses names that could inject commands", async () => {
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createAvNetworkMcpServer().connect(a), client.connect(b)]);
    const call = async (p: unknown): Promise<boolean> =>
      client.callTool({ name: "avnet_generate_switch_config", arguments: { plan: p } }).then((r) => !r.isError, () => false);
    expect(await call(plan)).toBe(true);
    const bad = { ...plan, devices: plan.devices.map((d) => ({ ...d, name: `${d.name}\nreload` })) };
    expect(await call(bad)).toBe(false);
    expect(await call({ ...plan, devices: plan.devices.map((d) => ({ ...d, name: `-${d.name}` })) })).toBe(false);
    await client.close();
  });
});
