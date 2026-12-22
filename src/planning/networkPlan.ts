import { isIPv4 } from "node:net";
import { classifyDevice, switchPortsFromModel, type DeviceKind, type VlanRole } from "./deviceCatalog.js";
import type { PartsListItem } from "./partsList.js";

export interface PlanOptions {
  siteName?: string;
  /** First two octets of the site's address space; the VLAN ID becomes the third. */
  addressPrefix?: string;
  vlanIds?: Partial<Record<VlanRole, number>>;
  /** Overrides the port counts read from the model number, keyed by model. */
  switchPorts?: Record<string, { copper: number; poe: number }>;
}

export interface PlannedVlan {
  id: number;
  role: VlanRole;
  name: string;
  subnet: string;
  gateway: string;
  dhcpPool: { start: string; end: string };
  igmpSnooping: boolean;
  igmpQuerier: boolean;
}

export interface PlannedDevice {
  name: string;
  model: string;
  manufacturer?: string;
  location?: string;
  kind: DeviceKind;
  vlanId: number;
  ip: string;
  mac?: string;
  poe: boolean;
  switchName?: string;
  port?: number;
}

export interface NetworkPlan {
  siteName: string;
  vlans: PlannedVlan[];
  devices: PlannedDevice[];
  dhcpReservations: Array<{ device: string; mac: string; ip: string; vlanId: number }>;
  /** Devices whose reservation cannot be written until someone supplies the MAC. */
  awaitingMac: string[];
  notNetworked: string[];
  needsReview: string[];
  warnings: string[];
  assumptions: string[];
}

const VLAN_DEFAULTS: Record<VlanRole, { id: number; name: string; multicast: boolean }> = {
  management: { id: 10, name: "AV-Management", multicast: false },
  dante: { id: 20, name: "Audio-Dante", multicast: true },
  qsys: { id: 30, name: "Q-SYS", multicast: true },
  control: { id: 40, name: "AV-Control", multicast: false },
  video: { id: 50, name: "AV-Video", multicast: true },
};

const FIRST_DEVICE_HOST = 20;
const LAST_DEVICE_HOST = 199;
const POOL = { start: 200, end: 250 };
const MAX_DEVICES = 1000;

export function normalizeMac(mac: string): string {
  const hex = mac.replace(/[^0-9a-f]/gi, "").toUpperCase();
  if (hex.length !== 12 || !/^[0-9a-f:.\-\s]+$/i.test(mac)) throw new Error(`"${mac}" is not a valid MAC address.`);
  if (parseInt(hex.slice(0, 2), 16) & 1) throw new Error(`"${mac}" is a multicast or broadcast address, not a device MAC.`);
  return hex.match(/../g)!.join(":");
}

function safeName(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "device";
}

/**
 * Turns a parts list into VLANs, addresses, DHCP reservations and switch port assignments.
 * Pure and deterministic: it contacts nothing, and the same input always gives the same plan.
 */
export function planNetwork(items: PartsListItem[], options: PlanOptions = {}): NetworkPlan {
  const prefix = options.addressPrefix ?? "10.10";
  if (!/^\d{1,3}\.\d{1,3}$/.test(prefix) || !isIPv4(`${prefix}.0.0`)) {
    throw new Error(`addressPrefix must be two octets such as "10.10", not "${prefix}".`);
  }
  const vlanId = (role: VlanRole): number => options.vlanIds?.[role] ?? VLAN_DEFAULTS[role].id;
  const roles = Object.keys(VLAN_DEFAULTS) as VlanRole[];
  const ids = roles.map(vlanId);
  if (ids.some((id) => !Number.isInteger(id) || id < 2 || id > 254)) {
    throw new Error("VLAN IDs must be 2-254, because the ID is also the third octet of the subnet.");
  }
  if (new Set(ids).size !== ids.length) throw new Error("Two roles have the same VLAN ID.");

  const warnings: string[] = [];
  const assumptions: string[] = [];
  const notNetworked: string[] = [];
  const needsReview: string[] = [];
  const devices: Array<PlannedDevice & { role: VlanRole; fixedIp?: string }> = [];
  const names = new Set<string>();
  const uniqueName = (wanted: string): string => {
    let name = wanted;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${wanted}-${n}`;
    names.add(name.toLowerCase());
    return name;
  };

  for (const item of items) {
    const quantity = item.quantity ?? 1;
    const label = `${quantity} x ${[item.manufacturer, item.model].filter(Boolean).join(" ")}`;
    const result = classifyDevice(item);
    if (result.status === "not_networked") {
      notNetworked.push(label);
      continue;
    }
    if (result.status === "unknown") {
      needsReview.push(label);
      continue;
    }
    if (devices.length + quantity > MAX_DEVICES) throw new Error(`More than ${MAX_DEVICES} networked devices.`);
    if (quantity > 1 && (item.mac || item.ip)) {
      throw new Error(`"${item.model}" has quantity ${quantity} but one MAC or IP. Use one row per device to set addresses.`);
    }
    const { kind, vlan, poe } = result.classification;
    const base = safeName(item.name ?? [item.location, item.model].filter(Boolean).join("-"));
    for (let i = 1; i <= quantity; i++) {
      devices.push({
        name: uniqueName(quantity > 1 ? `${base}-${i}` : base),
        model: item.model,
        manufacturer: item.manufacturer,
        location: item.location,
        kind,
        role: vlan,
        vlanId: vlanId(vlan),
        ip: "",
        mac: item.mac ? normalizeMac(item.mac) : undefined,
        poe,
        fixedIp: item.ip,
      });
    }
  }

  const macs = new Map<string, string>();
  for (const d of devices) {
    if (!d.mac) continue;
    const other = macs.get(d.mac);
    if (other) throw new Error(`${other} and ${d.name} have the same MAC address ${d.mac}.`);
    macs.set(d.mac, d.name);
  }

  const vlans: PlannedVlan[] = [];
  for (const role of roles) {
    const members = devices.filter((d) => d.role === role);
    if (members.length === 0) continue;
    const id = vlanId(role);
    const net = `${prefix}.${id}`;
    const used = new Map<string, string>();
    for (const d of members.filter((m) => m.fixedIp)) {
      const ip = d.fixedIp!;
      const host = Number(ip.split(".")[3]);
      if (!isIPv4(ip) || !ip.startsWith(`${net}.`) || host < 2 || host > LAST_DEVICE_HOST) {
        throw new Error(`${d.name} has IP ${ip}, but its VLAN needs an address from ${net}.2 to ${net}.${LAST_DEVICE_HOST}.`);
      }
      if (used.has(ip)) throw new Error(`${used.get(ip)} and ${d.name} have the same IP ${ip}.`);
      used.set(ip, d.name);
      d.ip = ip;
    }
    let host = FIRST_DEVICE_HOST;
    for (const d of members.filter((m) => !m.fixedIp)) {
      while (used.has(`${net}.${host}`)) host++;
      if (host > LAST_DEVICE_HOST) throw new Error(`VLAN ${id} has more devices than its /24 can hold.`);
      d.ip = `${net}.${host}`;
      used.set(d.ip, d.name);
    }
    vlans.push({
      id,
      role,
      name: VLAN_DEFAULTS[role].name,
      subnet: `${net}.0/24`,
      gateway: `${net}.1`,
      dhcpPool: { start: `${net}.${POOL.start}`, end: `${net}.${POOL.end}` },
      igmpSnooping: VLAN_DEFAULTS[role].multicast,
      igmpQuerier: VLAN_DEFAULTS[role].multicast,
    });
  }

  assignPorts(devices, options, warnings);

  if (devices.length > 0) {
    assumptions.push(`${prefix}.0.0/16 is free to use at this site. Confirm it with the client's IT team.`);
    if (devices.some((d) => d.poe)) {
      assumptions.push("PoE is marked by product family. Check each datasheet's PoE class against the switch's power budget.");
    }
  }
  const hasDante = devices.some((d) => d.role === "dante");
  if (hasDante && devices.some((d) => d.kind === "qsys_core")) {
    warnings.push(
      "The Core and the Dante devices are on different VLANs. If the Core uses Software Dante, connect one of its other network ports to the Dante VLAN; this plan does not reserve that port or address."
    );
    warnings.push(
      "Dante and Q-SYS both use DSCP 46, for different traffic: Q-SYS for its PTP clock, Dante for audio (its clock uses 56). Check the QoS mapping on any switch or uplink that carries both."
    );
  }
  if (needsReview.length > 0) {
    warnings.push(`${needsReview.length} line(s) were not recognised and are not in this plan. See needsReview.`);
  }

  const planned = devices.map(({ role: _role, fixedIp: _fixedIp, ...d }) => d);
  return {
    siteName: options.siteName ?? "AV network",
    vlans,
    devices: planned,
    dhcpReservations: planned.filter((d) => d.mac).map((d) => ({ device: d.name, mac: d.mac!, ip: d.ip, vlanId: d.vlanId })),
    awaitingMac: planned.filter((d) => !d.mac && d.kind !== "switch").map((d) => d.name),
    notNetworked,
    needsReview,
    warnings,
    assumptions,
  };
}

function assignPorts(devices: PlannedDevice[], options: PlanOptions, warnings: string[]): void {
  const endpoints = devices.filter((d) => d.kind !== "switch");
  const switches = devices
    .filter((d) => d.kind === "switch")
    .flatMap((sw) => {
      const ports = options.switchPorts?.[sw.model] ?? switchPortsFromModel(sw.model);
      if (!ports) {
        warnings.push(`Port count for ${sw.model} is unknown, so ${sw.name} got no ports. Supply it in switchPorts.`);
        return [];
      }
      // PoE ports are numbered first on these models.
      return [{ sw, free: Array.from({ length: ports.copper }, (_, i) => ({ port: i + 1, poe: i < ports.poe })) }];
    });
  if (switches.length === 0) {
    if (endpoints.length > 0) warnings.push("No usable switch in the parts list, so no ports were assigned.");
    return;
  }

  // PoE devices choose first so that non-PoE devices cannot take the ports they need.
  const order = [...endpoints.filter((d) => d.poe), ...endpoints.filter((d) => !d.poe)];
  const unplaced: string[] = [];
  for (const d of order) {
    const sameRoom = (s: (typeof switches)[number]): boolean =>
      Boolean(d.location && s.sw.location && s.sw.location.toLowerCase() === d.location.toLowerCase());
    const candidates = [...switches.filter(sameRoom), ...switches.filter((s) => !sameRoom(s))];
    let placed = false;
    for (const s of candidates) {
      let index = s.free.findIndex((p) => p.poe === d.poe);
      if (index < 0 && !d.poe) index = s.free.length > 0 ? 0 : -1;
      if (index < 0) continue;
      d.switchName = s.sw.name;
      d.port = s.free.splice(index, 1)[0]!.port;
      placed = true;
      break;
    }
    if (!placed) unplaced.push(d.name);
  }
  if (unplaced.length > 0) {
    warnings.push(`Not enough suitable switch ports for ${unplaced.length} device(s): ${unplaced.join(", ")}.`);
  }
  if (switches.length > 1) {
    warnings.push("This plan has several switches. Uplinks between them are not planned; if you use copper ports for uplinks, keep those free.");
  }
}
