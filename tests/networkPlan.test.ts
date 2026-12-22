import { describe, expect, it } from "vitest";
import { classifyDevice, switchPortsFromModel } from "../src/planning/deviceCatalog.js";
import { planNetwork } from "../src/planning/networkPlan.js";
import { parsePartsList } from "../src/planning/partsList.js";

const CSV = `Example Hall AV,,,,
Qty,Manufacturer,Part Number,Description,Room
1,NETGEAR,M4250-26G4F-PoE+,AV switch,Rack
1,QSC,Core 110f,Processor,Rack
2,QSC,NC-12x80,"PTZ camera, 12x",Hall
1,QSC,TSC-70-G3,Touch panel,Hall
3,Audio-Technica,ATND1061DAN,Ceiling array,Hall
1,QSC,TSC-70-G3 wall mount,Mount,Hall
2,Acme,ZX-9,Mystery box,Hall
,,,Total,
`;
const plan = (csv = CSV, options = {}) => planNetwork(parsePartsList(csv).items, options);

describe("parsePartsList", () => {
  it("skips title rows, handles quoted commas and reports rows without a model", () => {
    const { items, skippedRows } = parsePartsList(CSV);
    expect(items).toHaveLength(7);
    expect(items[2]).toMatchObject({ model: "NC-12x80", quantity: 2, description: "PTZ camera, 12x", location: "Hall" });
    expect(skippedRows).toEqual(["Total"]);
  });
  it("reads tab-separated text with a BOM and CRLF", () => {
    expect(parsePartsList("\uFEFFModel\tQty\r\nCore Nano\t1\r\n").items[0]).toMatchObject({ model: "Core Nano", quantity: 1 });
  });
  it("rejects a bad quantity and a missing header", () => {
    expect(() => parsePartsList("Model,Qty\nCore Nano,two\n")).toThrow(/whole number/);
    expect(() => parsePartsList("a,b\n1,2\n")).toThrow(/header row/);
  });
});

describe("deviceCatalog", () => {
  it("does not treat an accessory as the product it fits", () => {
    expect(classifyDevice({ model: "WM-1", description: "Wall mount for TSC-70" }).status).toBe("not_networked");
  });
  it("reads port counts from model numbers", () => {
    expect(switchPortsFromModel("M4250-26G4F-PoE+")).toEqual({ copper: 26, poe: 24 });
    expect(switchPortsFromModel("M4250-16XF")).toBeUndefined();
  });
});

describe("planNetwork", () => {
  it("builds VLANs, unique addresses and ports from a parts list", () => {
    const p = plan();
    expect(p.vlans.map((v) => v.id)).toEqual([10, 20, 30]);
    expect(p.devices).toHaveLength(8);
    expect(new Set(p.devices.map((d) => d.ip)).size).toBe(8);
    const ends = p.devices.filter((d) => d.kind !== "switch");
    expect(new Set(ends.map((d) => d.port)).size).toBe(7);
    for (const d of ends.filter((e) => e.poe)) expect(d.port).toBeLessThanOrEqual(24);
    expect(p.devices.find((d) => d.kind === "qsys_core")!.port).toBeGreaterThan(24);
    expect(p.vlans.filter((v) => v.igmpQuerier).map((v) => v.role)).toEqual(["dante", "qsys"]);
  });
  it("reports unknown and accessory lines instead of guessing", () => {
    const p = plan();
    expect(p.needsReview).toEqual(["2 x Acme ZX-9"]);
    expect(p.notNetworked).toEqual(["1 x QSC TSC-70-G3 wall mount"]);
  });
  it("reserves only devices with a MAC, and lists the rest", () => {
    const p = planNetwork([{ model: "Core Nano", name: "Core", mac: "0004.13aa.bb01", ip: "10.10.30.20" }, { model: "TSC-70" }]);
    expect(p.dhcpReservations).toEqual([{ device: "Core", mac: "00:04:13:AA:BB:01", ip: "10.10.30.20", vlanId: 30 }]);
    expect(p.awaitingMac).toEqual(["TSC-70"]);
    expect(p.devices[1]!.ip).toBe("10.10.30.21");
  });
  it("rejects conflicting input", () => {
    const mac = "00:04:13:aa:bb:01";
    expect(() => planNetwork([{ model: "TSC-70", mac }, { model: "TSC-80", mac }])).toThrow(/same MAC/);
    expect(() => planNetwork([{ model: "TSC-70", mac, quantity: 2 }])).toThrow(/one row per device/);
    expect(() => planNetwork([{ model: "TSC-70", ip: "10.10.20.5" }])).toThrow(/its VLAN needs/);
    expect(() => planNetwork([{ model: "TSC-70", mac: "ff:ff:ff:ff:ff:ff" }])).toThrow(/broadcast/);
    expect(() => plan(CSV, { vlanIds: { dante: 30 } })).toThrow(/same VLAN ID/);
    expect(() => plan(CSV, { addressPrefix: "999.1" })).toThrow(/two octets/);
  });
  it("warns when there are more devices than ports", () => {
    const p = planNetwork([{ model: "M4250-10G2F-PoE+" }, { model: "TSC-70", quantity: 9 }]);
    expect(p.warnings.join(" ")).toMatch(/Not enough suitable switch ports for 1 device/);
  });
});
