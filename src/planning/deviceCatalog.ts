/** Classifies parts-list lines into network roles. Anything it does not recognise is reported, never guessed. */

export type VlanRole = "management" | "dante" | "qsys" | "control" | "video";

export type DeviceKind =
  | "switch"
  | "qsys_core"
  | "qsys_peripheral"
  | "dante_device"
  | "video_device"
  | "control_device";

export interface Classification {
  kind: DeviceKind;
  vlan: VlanRole;
  /** True when the product family is normally PoE powered. Check the datasheet for the exact class. */
  poe: boolean;
}

interface Rule extends Classification {
  match: RegExp;
}

/** Order matters: the first match wins. */
const RULES: Rule[] = [
  { match: /\bM4[23]\d0-\d+/i, kind: "switch", vlan: "management", poe: false },
  { match: /\bcore[\s-]*(nano|\d+[a-z]*|x\d+)\b/i, kind: "qsys_core", vlan: "qsys", poe: false },
  { match: /\b(TSC-\d|NC-\d|QIO-|NM-T1|NL-(C|P|SB)\d)/i, kind: "qsys_peripheral", vlan: "qsys", poe: true },
  { match: /\b(NV-\d|CX-Q)/i, kind: "qsys_peripheral", vlan: "qsys", poe: false },
  { match: /\b(ATND\d+|MXA\d+|MXN\d+)/i, kind: "dante_device", vlan: "dante", poe: true },
  { match: /\bdante\b/i, kind: "dante_device", vlan: "dante", poe: false },
  { match: /\b(NDI|SDVoE|NVX|AV[\s-]over[\s-]IP)\b/i, kind: "video_device", vlan: "video", poe: false },
  {
    match: /\b(control processor|display|projector|IP control|network(ed)? relay)\b/i,
    kind: "control_device",
    vlan: "control",
    poe: false,
  },
];

const ACCESSORY =
  /\b(mounts?|mounting|brackets?|cables?|connectors?|patch panels?|faceplates?|wall plates?|rack (shelf|screws?|rails?)|blank(ing)? panels?|licen[cs]es?|warranty|labou?r|install(ation)?|programming|shipping|spares? kit)\b/i;

export type ClassifyResult =
  | { status: "networked"; classification: Classification }
  | { status: "not_networked" }
  | { status: "unknown" };

export function classifyDevice(parts: { manufacturer?: string; model?: string; description?: string }): ClassifyResult {
  // Accessories quote the product they belong to ("Wall mount for TSC-70"), so test them first.
  const text = [parts.manufacturer, parts.model, parts.description].filter(Boolean).join(" ");
  const byModel = RULES.find((r) => r.match.test(parts.model ?? ""));
  if (!byModel && ACCESSORY.test(text)) return { status: "not_networked" };
  if (byModel && ACCESSORY.test(parts.model ?? "")) return { status: "not_networked" };
  const rule = byModel ?? RULES.find((r) => r.match.test(text));
  if (!rule) return { status: "unknown" };
  const { kind, vlan, poe } = rule;
  return { status: "networked", classification: { kind, vlan, poe } };
}

export interface SwitchPorts {
  copper: number;
  poe: number;
}

/**
 * Reads copper port counts from a NETGEAR AV model number, e.g. M4250-26G4F-PoE+.
 * On the 9/10/26-port models the last 1-2 copper ports are uplinks without PoE.
 * Returns undefined for fibre-only or unrecognised models, so the caller must supply counts.
 */
export function switchPortsFromModel(model: string): SwitchPorts | undefined {
  const m = model.match(/\bM4[23]\d0-(\d+)(G|M|X)(?!F)/i);
  if (!m) return undefined;
  const copper = Number(m[1]);
  if (!/PoE|\bUP\b|-UP/i.test(model)) return { copper, poe: 0 };
  const withoutUplinks: Record<number, number> = { 9: 8, 10: 8, 26: 24 };
  return { copper, poe: withoutUplinks[copper] ?? copper };
}
