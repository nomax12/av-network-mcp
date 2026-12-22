import type { PingResult } from "./pingProbe.js";

export interface ExpectedDevice {
  name: string;
  ip: string;
  mac?: string;
  vlanId?: number;
  switchName?: string;
  port?: number;
}

/** A device something else saw on the network, such as Dante discovery or Q-SYS QDP. */
export interface ObservedDevice {
  source: string;
  name: string;
  ip?: string;
  mac?: string;
}

export interface NetworkFinding {
  severity: "critical" | "warning" | "info";
  category: "scanner" | "shared_fault" | "missing" | "packet_loss" | "wrong_address" | "ping_blocked" | "latency" | "unexpected" | "wrong_port" | "wrong_vlan" | "port_errors" | "congestion" | "link_flaps" | "half_duplex" | "poe" | "igmp";
  devices: string[];
  message: string;
  remediation: string;
}

export interface NetworkReport {
  healthy: boolean;
  summary: { expected: number; online: number; missing: number; withLoss: number; unexpected: number };
  findings: NetworkFinding[];
  devices: Array<ExpectedDevice & { status: "online" | "missing"; seenBy: string[]; lossPercent?: number; avgMs?: number }>;
}

const SEVERITY = { critical: 0, warning: 1, info: 2 } as const;
const CRITICAL_LOSS_PERCENT = 5;
const SLOW_LAN_MS = 10;

/** MACs arrive as 00:04:13:.., 00-04-13-.. or 0004.13.., so compare only the digits. */
export const macKey = (mac?: string): string | undefined => mac?.replace(/[^0-9a-f]/gi, "").toLowerCase() || undefined;
const where = (d: ExpectedDevice): string => (d.switchName && d.port ? ` (${d.switchName} port ${d.port})` : "");

/** Compares what should be on the network with what answered. */
export function buildNetworkReport(
  expected: ExpectedDevice[],
  pings: Map<string, PingResult>,
  observed: ObservedDevice[] = [],
  switches: { findings?: NetworkFinding[]; portHint?: (device: ExpectedDevice) => string | undefined } = {}
): NetworkReport {
  const findings: NetworkFinding[] = [...(switches.findings ?? [])];
  const claimed = new Set<ObservedDevice>();

  const devices = expected.map((d) => {
    const matches = observed.filter((o) => {
      const [a, b] = [macKey(o.mac), macKey(d.mac)];
      // Two known MACs decide it: a different unit on the same address is not this device.
      if (a && b) return a === b;
      return o.ip === d.ip || o.name.toLowerCase() === d.name.toLowerCase();
    });
    matches.forEach((m) => claimed.add(m));
    const ping = pings.get(d.ip);
    // A different MAC at this address means another unit is answering the pings.
    const swapped = observed.some((o) => o.ip === d.ip && macKey(o.mac) && macKey(d.mac) && macKey(o.mac) !== macKey(d.mac));
    const answered = !swapped && (ping?.received ?? 0) > 0;
    const seenBy = [...(answered ? ["ping"] : []), ...new Set(matches.map((m) => m.source))];
    const moved = matches.find((m) => m.ip && m.ip !== d.ip);
    const status = seenBy.length > 0 ? ("online" as const) : ("missing" as const);

    if (moved) {
      findings.push({
        severity: "warning",
        category: "wrong_address",
        devices: [d.name],
        message: `${d.name} is at ${moved.ip} (seen by ${moved.source}), but the plan has ${d.ip}.`,
        remediation: "Check its DHCP reservation and MAC, whether it has a static address, and which VLAN its port is in.",
      });
    } else if (status === "online" && ping && !answered && !swapped) {
      findings.push({
        severity: "info",
        category: "ping_blocked",
        devices: [d.name],
        message: `${d.name} is online (seen by ${seenBy.join(", ")}) but does not answer ping, so its packet loss is unknown.`,
        remediation: "Some devices ignore ping, and a firewall between VLANs can block it. Use the switch port's error counters instead.",
      });
    }
    if (answered && ping!.lossPercent > 0) {
      findings.push({
        severity: ping!.lossPercent >= CRITICAL_LOSS_PERCENT ? "critical" : "warning",
        category: "packet_loss",
        devices: [d.name],
        message: `${d.name}${where(d)} lost ${ping!.lossPercent}% of ${ping!.sent} pings.`,
        remediation: "Check the port for CRC errors, a speed or duplex mismatch and link flaps, then try another cable. If devices on one switch all show loss, check its uplink.",
      });
    }
    if (answered && (ping!.avgMs ?? 0) > SLOW_LAN_MS) {
      findings.push({
        severity: "warning",
        category: "latency",
        devices: [d.name],
        message: `${d.name} averages ${ping!.avgMs} ms, which is slow for a local network.`,
        remediation: "Check for a congested uplink, or a scan running over Wi-Fi or VPN.",
      });
    }
    return {
      ...d,
      status,
      seenBy,
      ...(ping ? { lossPercent: ping.lossPercent } : {}),
      ...(ping?.avgMs !== undefined ? { avgMs: ping.avgMs } : {}),
    };
  });

  const missing = devices.filter((d) => d.status === "missing");
  if (missing.length > 1 && missing.length === devices.length) {
    findings.push({
      severity: "critical",
      category: "scanner",
      devices: missing.map((d) => d.name),
      message: "None of the expected devices answered. The computer running this check probably cannot reach the AV network.",
      remediation: "Check this computer's VLAN, address and route to the AV subnets before you troubleshoot any device.",
    });
  } else {
    const explained = new Set<string>();
    const groupFault = (key: (d: ExpectedDevice) => string | undefined, label: string, remediation: string): void => {
      for (const value of new Set(missing.map(key))) {
        if (value === undefined) continue;
        const all = devices.filter((d) => key(d) === value);
        const names = all.map((d) => d.name);
        if (all.length < 2 || all.some((d) => d.status === "online") || names.every((n) => explained.has(n))) continue;
        names.forEach((n) => explained.add(n));
        findings.push({
          severity: "critical",
          category: "shared_fault",
          devices: names,
          message: `All ${all.length} devices on ${label} ${value} are missing, which points to one shared fault.`,
          remediation,
        });
      }
    };
    groupFault((d) => d.switchName, "switch", "Check that switch's power and uplink first.");
    groupFault((d) => d.vlanId?.toString(), "VLAN", "Check that the VLAN is allowed on every uplink, that its DHCP scope is running, and that this computer can route to it.");
    for (const d of missing.filter((m) => !explained.has(m.name))) {
      findings.push({
        severity: "critical",
        category: "missing",
        devices: [d.name],
        message: [`${d.name}${where(d)} was not found at ${d.ip}.`, switches.portHint?.(d)].filter(Boolean).join(" "),
        remediation: "Check its power (or PoE on the port), the link light and cable, then the port's VLAN and the DHCP reservation.",
      });
    }
  }

  const unexpected = observed.filter((o) => !claimed.has(o));
  for (const o of unexpected) {
    const conflict = expected.find((d) => o.ip === d.ip);
    findings.push({
      severity: conflict ? "warning" : "info",
      category: "unexpected",
      devices: [o.name],
      message: conflict
        ? `${o.name} (seen by ${o.source}) is using ${o.ip}, which the plan gives to ${conflict.name}. Their MAC addresses differ.`
        : `${o.name}${o.ip ? ` at ${o.ip}` : ""} (seen by ${o.source}) is not in the plan.`,
      remediation: conflict ? "This is a swapped unit or an address conflict. Update the reservation, or move one device." : "Add it to the plan, or find out why it is on this network.",
    });
  }

  findings.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]);
  return {
    healthy: !findings.some((f) => f.severity !== "info"),
    summary: {
      expected: devices.length,
      online: devices.length - missing.length,
      missing: missing.length,
      withLoss: findings.filter((f) => f.category === "packet_loss").length,
      unexpected: unexpected.length,
    },
    findings,
    devices,
  };
}
