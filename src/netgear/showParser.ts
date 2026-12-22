/**
 * Parsers for NETGEAR M4250/M4350 `show` output. Formats: CLI manual 202-12843-05.
 * They ignore lines they do not recognise; the caller reports a table that produced nothing.
 */

export interface PortState {
  port: number;
  enabled: boolean;
  up: boolean;
  speed?: string;
  duplex?: "Full" | "Half";
}

export interface MacEntry {
  vlanId: number;
  mac: string;
  port: number;
}

export interface LldpNeighbour {
  port: number;
  chassisId: string;
  systemName?: string;
}

export interface PoePort {
  port: number;
  powerMilliwatts: number;
  status: string;
  fault: string;
}

export interface PortCounters {
  port: number;
  rxErrors: number;
  txErrors: number;
  txDiscards: number;
  linkFlaps?: number;
}

/** Physical port number from `0/5` (M4250) or `1/0/5` (M4350). LAG, routing and other-unit interfaces give undefined. */
export function portOf(intf: string): number | undefined {
  const m = intf.match(/^(?:1\/)?0\/(\d+)$/);
  return m ? Number(m[1]) : undefined;
}

const MAC = /(?:[0-9A-F]{2}:){5}[0-9A-F]{2}/i;

/** Rows that start with a physical port, as [port, rest of the line]. */
function portRows(text: string): Array<[number, string]> {
  return text.split(/\r?\n/).flatMap((line): Array<[number, string]> => {
    const m = line.match(/^\s*(\d+(?:\/\d+)+)(?:\s+(.*))?$/);
    const port = m ? portOf(m[1]!) : undefined;
    return port === undefined ? [] : [[port, (m![2] ?? "").trim()]];
  });
}

/** Reads `Name......... value` lines. */
export function parseFields(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(.+?)\s?\.{3,}\s*(.*?)\s*$/);
    if (m) fields.set(m[1]!.toLowerCase(), m[2]!);
  }
  return fields;
}

export function parsePorts(text: string): PortState[] {
  return portRows(text).flatMap(([port, rest]) => {
    const link = rest.match(/\b(Up|Down)\b/i);
    if (!link) return [];
    const speed = rest.match(/\b([\d.]+G?)\s+(Full|Half)\b/i);
    return [
      {
        port,
        enabled: !/^\S*\s*Disable\b/i.test(rest),
        up: link[1]!.toLowerCase() === "up",
        ...(speed ? { speed: speed[1]!, duplex: /full/i.test(speed[2]!) ? ("Full" as const) : ("Half" as const) } : {}),
      },
    ];
  });
}

export function parseMacTable(text: string): MacEntry[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const m = line.match(new RegExp(`^\\s*(\\d+)\\s+(${MAC.source})\\s+(\\S+)\\s+(.*)$`, "i"));
    const port = m ? portOf(m[3]!) : undefined;
    // Only learned addresses are real devices on a port; the rest belong to the switch itself.
    if (!m || port === undefined || !/\blearned\b/i.test(m[4]!) || /gmrp/i.test(m[4]!)) return [];
    return [{ vlanId: Number(m[1]), mac: m[2]!.toUpperCase(), port }];
  });
}

export function parseLldp(text: string): LldpNeighbour[] {
  return portRows(text).flatMap(([port, rest]) => {
    const m = rest.match(/^\d+\s+(\S+)\s+(\S+)(?:\s+(.+))?$/);
    return m ? [{ port, chassisId: m[1]!, ...(m[3] ? { systemName: m[3].trim() } : {}) }] : [];
  });
}

export function parsePoe(text: string): PoePort[] {
  return portRows(text).flatMap(([port, rest]) => {
    // High Power, Max (mW), Class, Power (mW), Current, Voltage, Status, Fault Status
    const m = rest.match(/^(?:Yes|No)\s+\d+\s+\S+\s+(\d+)\s+[\d.]+\s+[\d.]+\s+(Disabled|Searching|Delivering Power|Other Fault|Fault|Test)\s+(.+)$/i);
    return m ? [{ port, powerMilliwatts: Number(m[1]), status: m[2]!, fault: m[3]!.trim() }] : [];
  });
}

export function parseCounters(port: number, text: string): PortCounters | undefined {
  const fields = parseFields(text);
  const read = (name: string): number | undefined => {
    const value = Number(fields.get(name)?.replace(/,/g, "") || NaN);
    return Number.isFinite(value) ? value : undefined;
  };
  const rxErrors = read("packets received with error");
  if (rxErrors === undefined) return undefined;
  const linkFlaps = read("link flaps") ?? read("number of link down events");
  return {
    port,
    rxErrors,
    txErrors: read("transmit packet errors") ?? read("transmit packets errors") ?? 0,
    txDiscards: read("transmit packets discarded") ?? 0,
    ...(linkFlaps !== undefined ? { linkFlaps } : {}),
  };
}
