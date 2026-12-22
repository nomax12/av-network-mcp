import {
  parseCounters,
  parseFields,
  parseLldp,
  parseMacTable,
  parsePoe,
  parsePorts,
  type LldpNeighbour,
  type MacEntry,
  type PoePort,
  type PortCounters,
  type PortState,
} from "./showParser.js";

export interface SwitchSnapshot {
  switchName: string;
  model?: string;
  firmware?: string;
  ports: PortState[];
  macTable: MacEntry[];
  lldp: LldpNeighbour[];
  poe: PoePort[];
  poeBudget?: { availableWatts: number; thresholdWatts?: number; consumedWatts: number };
  igmpQuerierVersion?: number;
  counters: PortCounters[];
  /** Counters read a second time, `sampleSeconds` later, to show which errors are still happening. */
  countersAfter?: PortCounters[];
  sampleSeconds?: number;
  /** What could not be read. */
  notes: string[];
}

/** Runs one `show` command and returns its output. */
export type ShowRunner = (command: string) => Promise<string>;

export const SHOW = {
  version: "show version",
  ports: "show port all",
  macTable: "show mac-addr-table",
  lldp: "show lldp remote-device all",
  poeBudget: "show poe",
  poe: "show poe port info all",
  querier: "show igmpsnooping querier",
} as const;

const REJECTED = /% ?Invalid input|Incomplete command|Command not found|Unrecognized command/i;

/** Reads everything the report needs, from a live switch or from pasted output. */
export async function takeSnapshot(
  switchName: string,
  show: ShowRunner,
  options: { sampleSeconds?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<SwitchSnapshot> {
  const notes: string[] = [];
  const read = async <T>(command: string, parse: (text: string) => T[], optional = false): Promise<T[]> => {
    const text = await show(command);
    const rows = REJECTED.test(text) ? [] : parse(text);
    if (rows.length === 0 && !optional) notes.push(`Could not read "${command}" on ${switchName}.`);
    return rows;
  };

  const version = parseFields(await show(SHOW.version));
  let prefix = "0/";
  const ports = await read(SHOW.ports, (text) => {
    if (/^\s*1\/0\/\d/m.test(text)) prefix = "1/0/";
    return parsePorts(text);
  });
  const macTable = await read(SHOW.macTable, parseMacTable);
  const lldp = await read(SHOW.lldp, parseLldp, true);
  // Models without PoE reject these two commands.
  const poe = await read(SHOW.poe, parsePoe, true);
  const budget = parseFields(await show(SHOW.poeBudget));
  const watts = (name: string): number | undefined => {
    const value = parseFloat(budget.get(name) ?? "");
    return Number.isFinite(value) ? value : undefined;
  };
  const available = watts("total power available");
  const consumed = watts("total power consumed");
  const threshold = watts("threshold power");
  const querierVersion = Number(parseFields(await show(SHOW.querier)).get("admin version")?.match(/\d/)?.[0]);

  const readCounters = async (report: boolean): Promise<PortCounters[]> => {
    const all: PortCounters[] = [];
    const unread: number[] = [];
    for (const { port } of ports.filter((p) => p.up)) {
      const counters = parseCounters(port, await show(`show interface ${prefix}${port}`));
      if (counters) all.push(counters);
      else unread.push(port);
    }
    if (report && unread.length > 0) notes.push(`Could not read the error counters of ${switchName} port(s) ${unread.join(", ")}.`);
    return all;
  };
  const counters = await readCounters(true);
  let countersAfter: PortCounters[] | undefined;
  if (options.sampleSeconds && counters.length > 0) {
    await (options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(options.sampleSeconds * 1000);
    countersAfter = await readCounters(false);
  }

  const model = version.get("machine model");
  const firmware = version.get("software version");
  return {
    switchName,
    ...(model ? { model } : {}),
    ...(firmware ? { firmware } : {}),
    ports,
    macTable,
    lldp,
    poe,
    ...(available !== undefined && consumed !== undefined
      ? { poeBudget: { availableWatts: available, ...(threshold !== undefined ? { thresholdWatts: threshold } : {}), consumedWatts: consumed } }
      : {}),
    ...(querierVersion ? { igmpQuerierVersion: querierVersion } : {}),
    counters,
    ...(countersAfter ? { countersAfter, sampleSeconds: options.sampleSeconds } : {}),
    notes,
  };
}

/**
 * Splits a pasted console session into commands and their output, using the `(Name) #show ...` prompt lines.
 * Commands that are not in the paste return an empty string.
 */
export function pastedRunner(session: string): ShowRunner {
  const outputs = new Map<string, string>();
  let current: string | undefined;
  for (const line of session.replace(/\r/g, "").split("\n")) {
    const prompt = line.match(/^\s*\(.*\)\s*[#>]\s*(.*?)\s*$/);
    if (prompt) {
      current = prompt[1]!.toLowerCase().replace(/\s+/g, " ") || undefined;
      if (current) outputs.set(current, "");
    } else if (current) outputs.set(current, `${outputs.get(current)}${line}\n`);
  }
  if (![...outputs.keys()].some((c) => c.startsWith("show "))) {
    throw new Error('No commands found in the pasted output. Include the prompt lines, such as "(Rack-SW) #show port all".');
  }
  return async (command) => outputs.get(command) ?? "";
}
