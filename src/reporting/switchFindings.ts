import type { SwitchSnapshot } from "../netgear/switchSnapshot.js";
import { macKey, type ExpectedDevice, type NetworkFinding, type ObservedDevice } from "./networkReport.js";

const FLAPS_WORTH_CHECKING = 10;
const same = (a?: string, b?: string): boolean => a !== undefined && a.toLowerCase() === b?.toLowerCase();

const sameMac = (a?: string, b?: string): boolean => macKey(a) !== undefined && macKey(a) === macKey(b);

export interface SwitchAnalysis {
  findings: NetworkFinding[];
  /** Expected devices whose MAC a switch has learned. */
  observed: ObservedDevice[];
  /** MACs found on the planned port of devices that had none, ready for a DHCP reservation. */
  discoveredMacs: Array<{ device: string; mac: string; switchName: string; port: number }>;
  /** What the switch says about a device's planned port. */
  portHint: (device: ExpectedDevice) => string | undefined;
}

export function analyseSwitches(expected: ExpectedDevice[], snapshots: SwitchSnapshot[]): SwitchAnalysis {
  const findings: NetworkFinding[] = [];
  const observed: ObservedDevice[] = [];
  const discoveredMacs: SwitchAnalysis["discoveredMacs"] = [];
  const snapshotOf = (name?: string): SwitchSnapshot | undefined => snapshots.find((s) => same(s.switchName, name));
  const macsOn = (s: SwitchSnapshot, port: number): Set<string> => new Set(s.macTable.filter((e) => e.port === port).map((e) => e.mac));
  const add = (severity: NetworkFinding["severity"], category: NetworkFinding["category"], devices: string[], message: string, remediation: string): void => {
    findings.push({ severity, category, devices, message, remediation });
  };

  for (const d of expected) {
    const planned = snapshotOf(d.switchName);
    if (!d.mac) {
      const onPort = planned && d.port !== undefined ? [...macsOn(planned, d.port)] : [];
      if (onPort.length === 1 && !expected.some((e) => sameMac(e.mac, onPort[0]))) {
        discoveredMacs.push({ device: d.name, mac: onPort[0]!, switchName: planned!.switchName, port: d.port! });
      }
      continue;
    }
    // A MAC also shows up on every uplink towards the device. Its own port has the fewest neighbours.
    // When a switch has a single device, its uplink ties with that device's port: trust the plan, then LLDP.
    const asPlanned = (s: SwitchSnapshot, port: number): number => (s === planned && port === d.port ? 0 : 1);
    const isUplink = (s: SwitchSnapshot, port: number): number =>
      s.lldp.some((n) => n.port === port && snapshots.some((o) => o !== s && same(o.switchName, n.systemName))) ? 1 : 0;
    const sightings = snapshots
      .flatMap((s) => s.macTable.filter((e) => sameMac(e.mac, d.mac)).map((entry) => ({ s, entry, neighbours: macsOn(s, entry.port).size })))
      .sort(
        (a, b) =>
          a.neighbours - b.neighbours ||
          asPlanned(a.s, a.entry.port) - asPlanned(b.s, b.entry.port) ||
          isUplink(a.s, a.entry.port) - isUplink(b.s, b.entry.port)
      );
    const seen = sightings[0];
    if (!seen) continue;
    observed.push({ source: `switch ${seen.s.switchName}`, name: d.name, mac: d.mac });
    // Without the planned switch's table we may only be looking at an uplink.
    if (!planned || d.port === undefined) continue;
    const here = `${seen.s.switchName} port ${seen.entry.port}`;
    if (seen.s !== planned || seen.entry.port !== d.port) {
      add("warning", "wrong_port", [d.name], `${d.name} is plugged into ${here}, but the plan has ${planned.switchName} port ${d.port}.`,
        "Move the cable, or update the plan. Check that the port it is using has the right VLAN and PoE.");
    }
    if (d.vlanId !== undefined && !sightings.some((x) => x.s === seen.s && x.entry.port === seen.entry.port && x.entry.vlanId === d.vlanId)) {
      add("critical", "wrong_vlan", [d.name], `${d.name} is on VLAN ${seen.entry.vlanId} at ${here}, but belongs on VLAN ${d.vlanId}.`,
        `Set ${here} to access VLAN ${d.vlanId}.`);
    }
  }

  for (const s of snapshots) {
    const on = (port: number): string[] => expected.filter((d) => same(d.switchName, s.switchName) && d.port === port).map((d) => d.name);
    const label = (port: number): string => `${s.switchName} port ${port}${on(port).length > 0 ? ` (${on(port).join(", ")})` : ""}`;

    for (const c of s.counters) {
      const later = s.countersAfter?.find((x) => x.port === c.port);
      const now = later ?? c;
      const errors = now.rxErrors + now.txErrors;
      const newErrors = later ? errors - (c.rxErrors + c.txErrors) : 0;
      const newDiscards = later ? later.txDiscards - c.txDiscards : 0;
      const newFlaps = later ? (later.linkFlaps ?? 0) - (c.linkFlaps ?? 0) : 0;
      const during = `in ${s.sampleSeconds} seconds`;
      if (newErrors > 0) {
        add("critical", "port_errors", on(c.port), `${label(c.port)} had ${newErrors} packet errors ${during}, so packets are being lost now.`,
          "Replace the cable or patch lead first, then try another port. Check both ends use auto-negotiation.");
      } else if (errors > 0) {
        add("info", "port_errors", on(c.port), `${label(c.port)} has ${errors} packet errors since its counters were last cleared${later ? ", but none during this check" : ""}.`,
          "Clear the counters and check again later to see whether the errors are old.");
      }
      if (newDiscards > 0) {
        add("warning", "congestion", on(c.port), `${label(c.port)} discarded ${newDiscards} outgoing packets ${during}.`,
          "The port is being sent more than it can carry. Check for multicast flooding (IGMP snooping and querier) and the link speed.");
      }
      if (newFlaps > 0 || (now.linkFlaps ?? 0) >= FLAPS_WORTH_CHECKING) {
        add(newFlaps > 0 ? "critical" : "warning", "link_flaps", on(c.port),
          newFlaps > 0 ? `${label(c.port)} lost or regained its link ${newFlaps} time(s) ${during}.` : `${label(c.port)} has lost or regained its link ${now.linkFlaps} times since the switch restarted.`,
          "Check the cable and connector, then the device's power. On a PoE port, check the power budget.");
      }
    }
    for (const p of s.ports.filter((x) => x.up && x.duplex === "Half")) {
      add("warning", "half_duplex", on(p.port), `${label(p.port)} is running at half duplex, which causes packet loss.`, "Set both ends to auto-negotiate, then check the cable.");
    }
    for (const p of s.poe) {
      if (/fault/i.test(p.status) || !/^no error$/i.test(p.fault)) {
        add("critical", "poe", on(p.port), `${label(p.port)} has a PoE fault: ${p.status}, ${p.fault}.`, "Check the cable, then the device's PoE class against the port's limit.");
      }
    }
    if (s.poeBudget && s.poeBudget.consumedWatts >= (s.poeBudget.thresholdWatts ?? s.poeBudget.availableWatts * 0.9)) {
      add("warning", "poe", [], `${s.switchName} is using ${s.poeBudget.consumedWatts} W of its ${s.poeBudget.availableWatts} W PoE budget, so it may refuse to power another device.`,
        "Move some PoE devices to another switch or a power injector.");
    }
    if (s.igmpQuerierVersion === 1) {
      add("warning", "igmp", [], `${s.switchName} sends IGMP version 1 queries. Q-SYS uses version 2.`, "If this switch is the querier, enter `set igmp querier version 2` in global config mode.");
    }
  }

  return {
    findings,
    observed,
    discoveredMacs,
    portHint: (d) => {
      const s = snapshotOf(d.switchName);
      const p = s?.ports.find((x) => x.port === d.port);
      if (!s || !p) return undefined;
      if (!p.enabled) return "The switch port is disabled.";
      if (!p.up) return "The switch port has no link, so check the cable and power.";
      return "The switch port has a link, so check the device's address and VLAN rather than the cable.";
    },
  };
}
