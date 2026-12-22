import type { NetworkPlan, PlannedDevice } from "../planning/networkPlan.js";

/**
 * Generates NETGEAR M4250/M4350 commands from a network plan, for a person to review and paste.
 * Syntax: NETGEAR CLI Command Reference Manual 202-12843-05 (September 2026). See docs/netgear-config.md.
 */

export type ConfigPlan = Pick<NetworkPlan, "vlans" | "devices" | "dhcpReservations">;

export interface SwitchConfigOptions {
  /** The switch that serves DHCP and sends IGMP queries. Defaults to the first switch in the plan. */
  coreSwitch?: string;
  /** Set false when a router or another server already provides DHCP and the VLAN gateways. */
  dhcpServer?: boolean;
  /** Ports that link switches together, keyed by switch name, e.g. { "Rack-SW": [25, 26] }. */
  uplinkPorts?: Record<string, number[]>;
}

export interface SwitchConfigResult {
  switches: Array<{ name: string; model: string; isCore: boolean; commands: string }>;
  /** Reservation list in the layout that NETGEAR's Engage controller imports. */
  engageReservationCsv: string;
  notes: string[];
}

/** Community-reported limit on DHCP pools per switch; each reservation uses one. */
const MAX_POOLS = 256;

/** M4250 ports are slot/port; the stackable M4350 uses unit/slot/port. */
export function interfaceName(model: string, port: number): string {
  if (/\bM425\d/i.test(model)) return `0/${port}`;
  if (/\bM435\d/i.test(model)) return `1/0/${port}`;
  throw new Error(`Switch commands are only available for M4250 and M4350 models, not "${model}".`);
}

const subnetOf = (ip: string): string => ip.replace(/\.\d+$/, "");
const hostOf = (ip: string): number => Number(ip.split(".")[3]);

/** The plan comes back from the caller, so check the addresses that the commands are built from. */
function checkAddresses(plan: ConfigPlan): void {
  for (const v of plan.vlans) {
    const net = subnetOf(v.gateway);
    const { start, end } = v.dhcpPool;
    const [first, last, gateway] = [hostOf(start), hostOf(end), hostOf(v.gateway)];
    if (subnetOf(start) !== net || subnetOf(end) !== net || first < 1 || last > 254 || first > last) {
      throw new Error(`VLAN ${v.id} has an invalid DHCP pool: ${start} to ${end}. It must run from low to high inside ${net}.1-254.`);
    }
    if (gateway < 1 || gateway > 254 || (gateway >= first && gateway <= last)) {
      throw new Error(`VLAN ${v.id} gateway ${v.gateway} must be a usable address outside its DHCP pool.`);
    }
  }
  for (const r of plan.dhcpReservations) {
    const vlan = plan.vlans.find((v) => v.id === r.vlanId);
    if (!vlan) throw new Error(`The reservation for ${r.device} is on VLAN ${r.vlanId}, which is not in the plan.`);
    if (subnetOf(r.ip) !== subnetOf(vlan.gateway) || hostOf(r.ip) < 1 || hostOf(r.ip) > 254 || r.ip === vlan.gateway) {
      throw new Error(`The reservation for ${r.device} (${r.ip}) is not a usable address on VLAN ${r.vlanId}.`);
    }
  }
}

const dottedMac = (mac: string): string => mac.replace(/:/g, "").toLowerCase().match(/.{4}/g)!.join(".");

export function generateSwitchConfig(plan: ConfigPlan, options: SwitchConfigOptions = {}): SwitchConfigResult {
  const switches = plan.devices.filter((d) => d.kind === "switch");
  if (switches.length === 0) throw new Error("The plan has no switch.");
  const core = options.coreSwitch ? switches.find((s) => s.name === options.coreSwitch) : switches[0]!;
  if (!core) throw new Error(`"${options.coreSwitch}" is not a switch in this plan.`);
  for (const name of Object.keys(options.uplinkPorts ?? {})) {
    if (!switches.some((s) => s.name === name)) throw new Error(`uplinkPorts names "${name}", which is not a switch in this plan.`);
  }
  checkAddresses(plan);
  const dhcp = options.dhcpServer ?? true;
  if (dhcp && plan.dhcpReservations.length + plan.vlans.length > MAX_POOLS) {
    throw new Error(`This needs more than ${MAX_POOLS} DHCP pools, the reported limit for one switch. Set dhcpServer to false and use another DHCP server.`);
  }

  const notes = [
    "Review these commands and try them on a bench switch first. They follow NETGEAR's CLI manual but have not been run on hardware.",
    "They are not saved: a restart undoes them until someone enters `write memory`. Back up the current configuration first.",
    "Work from the console or OOB port. Changing the VLAN of the port you are connected through cuts you off.",
    "Apply NETGEAR's AV profiles (Audio Q-SYS, Audio Dante and so on) in the AV UI or Engage for QoS and PTP. These commands do not set QoS or PTP, and Q-SYS needs both. A profile also creates its own VLAN and IGMP settings, so give it the VLAN ID used here.",
  ];
  if (dhcp) {
    notes.push(
      `${core.name} becomes the gateway and DHCP server, and routes between all of these VLANs. Set dhcpServer to false if the site has its own router or DHCP server; two on one VLAN will conflict.`,
      "On the bench, check that a reserved device gets its address: reservations sit inside the range that is excluded from the general pool."
    );
  }
  const linked = switches.filter((s) => (options.uplinkPorts?.[s.name] ?? []).length > 0);
  if (switches.length > 1 && linked.length < switches.length) {
    notes.push("Some switches have no uplink ports set, so their VLANs will not reach the other switches. Supply uplinkPorts.");
  }

  return {
    switches: switches.map((sw) => ({
      name: sw.name,
      model: sw.model,
      isCore: sw === core,
      commands: commandsFor(sw, sw === core, dhcp, plan, options.uplinkPorts?.[sw.name] ?? []).join("\n"),
    })),
    engageReservationCsv: [
      "host,MAC address,IP address",
      ...plan.dhcpReservations.map((r) => `${r.device},${r.mac.toLowerCase()},${r.ip}`),
    ].join("\n"),
    notes,
  };
}

function commandsFor(sw: PlannedDevice, isCore: boolean, dhcp: boolean, plan: ConfigPlan, uplinks: number[]): string[] {
  const out: string[] = ["vlan database"];
  const multicast = plan.vlans.filter((v) => v.igmpSnooping);
  for (const v of plan.vlans) out.push(`vlan ${v.id}`, `vlan name ${v.id} "${v.name}"`);
  for (const v of multicast) {
    out.push(`set igmp ${v.id}`);
    if (isCore && v.igmpQuerier) out.push(`set igmp querier ${v.id} address ${v.gateway}`);
  }
  if (isCore && dhcp) for (const v of plan.vlans) out.push(`vlan routing ${v.id}`);
  out.push("exit", "configure");

  if (multicast.length > 0) {
    out.push("set igmp");
    // The default querier version is 1. Q-SYS uses IGMPv2.
    if (isCore) out.push("set igmp querier", "set igmp querier version 2");
  }

  if (isCore && dhcp) {
    out.push("ip routing");
    for (const v of plan.vlans) out.push(`interface vlan ${v.id}`, "routing", `ip address ${v.gateway} 255.255.255.0`, "exit");
    for (const v of plan.vlans) {
      const net = subnetOf(v.gateway);
      const [start, end] = [hostOf(v.dhcpPool.start), hostOf(v.dhcpPool.end)];
      if (start > 1) out.push(`ip dhcp excluded-address ${net}.1 ${net}.${start - 1}`);
      if (end < 254) out.push(`ip dhcp excluded-address ${net}.${end + 1} ${net}.254`);
      out.push(`ip dhcp pool VLAN${v.id}`, `network ${net}.0 255.255.255.0`, `default-router ${v.gateway}`, "exit");
    }
    if (plan.dhcpReservations.length > 0) {
      // Without this, a client that sends option 61 is not matched by its hardware address.
      out.push("ip dhcp ignore-client-identifier");
    }
    plan.dhcpReservations.forEach((r, i) => {
      const vlan = plan.vlans.find((v) => v.id === r.vlanId)!;
      out.push(
        `ip dhcp pool RES${i + 1}`,
        `client-name ${r.device}`,
        `hardware-address ${dottedMac(r.mac)} 1`,
        `host ${r.ip} 255.255.255.0`,
        `default-router ${vlan.gateway}`,
        "exit"
      );
    });
    out.push("service dhcp");
  }

  for (const d of plan.devices.filter((e) => e.switchName === sw.name && e.port !== undefined).sort((a, b) => a.port! - b.port!)) {
    if (uplinks.includes(d.port!)) throw new Error(`${sw.name} port ${d.port} is an uplink, but the plan gives it to ${d.name}.`);
    out.push(
      `interface ${interfaceName(sw.model, d.port!)}`,
      `description ${d.name}`,
      "switchport mode access",
      `switchport access vlan ${d.vlanId}`,
      "spanning-tree edgeport",
      "exit"
    );
  }
  for (const port of uplinks) {
    out.push(
      `interface ${interfaceName(sw.model, port)}`,
      "description Uplink",
      "switchport mode trunk",
      `switchport trunk allowed vlan 1,${plan.vlans.map((v) => v.id).join(",")}`,
      "exit"
    );
  }
  out.push("exit");
  return out;
}
