/** One device or parts-list line. Every field except `model` is optional. */
export interface PartsListItem {
  model: string;
  manufacturer?: string;
  description?: string;
  quantity?: number;
  name?: string;
  location?: string;
  mac?: string;
  ip?: string;
}

const HEADER_ALIASES: Record<keyof PartsListItem, string[]> = {
  model: ["model", "model number", "model no", "part", "part number", "part no", "sku", "item"],
  manufacturer: ["manufacturer", "mfr", "mfg", "make", "brand", "vendor"],
  description: ["description", "desc", "product description"],
  quantity: ["quantity", "qty", "count"],
  name: ["name", "device name", "hostname", "tag"],
  location: ["location", "room", "area", "rack"],
  mac: ["mac", "mac address"],
  ip: ["ip", "ip address"],
};

/** RFC 4180 style parsing: quoted fields may hold delimiters, newlines and doubled quotes. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field.trim() === "") {
      quoted = true;
      field = "";
    } else if (c === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (quoted) throw new Error("Parts list has an unclosed quote.");
  if (field !== "" || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f !== ""));
}

function mapHeader(row: string[]): Map<keyof PartsListItem, number> {
  const normal = row.map((h) => h.toLowerCase().replace(/[#.:_]/g, " ").replace(/\s+/g, " ").trim());
  const found = new Map<keyof PartsListItem, number>();
  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as Array<[keyof PartsListItem, string[]]>) {
    for (const alias of aliases) {
      const index = normal.indexOf(alias);
      if (index >= 0) {
        found.set(field, index);
        break;
      }
    }
  }
  return found;
}

export interface ParsedPartsList {
  items: PartsListItem[];
  /** Rows that had content but no model, such as section headings and totals. */
  skippedRows: string[];
}

/** Parses a CSV, TSV or semicolon-separated parts list. Title rows above the header are skipped. */
export function parsePartsList(text: string): ParsedPartsList {
  const clean = text.replace(/^\uFEFF/, "");
  for (const delimiter of [",", "\t", ";"]) {
    let rows: string[][];
    try {
      rows = parseDelimited(clean, delimiter);
    } catch (err) {
      if (delimiter === ";") throw err;
      continue;
    }
    const headerIndex = rows.findIndex((r) => {
      const h = mapHeader(r);
      return h.has("model") && h.size >= 2;
    });
    if (headerIndex < 0) continue;
    const header = mapHeader(rows[headerIndex]!);
    const items: PartsListItem[] = [];
    const skippedRows: string[] = [];
    for (const row of rows.slice(headerIndex + 1)) {
      const get = (f: keyof PartsListItem): string | undefined => {
        const index = header.get(f);
        return index === undefined ? undefined : row[index] || undefined;
      };
      const model = get("model");
      if (!model) {
        skippedRows.push(row.filter(Boolean).join(" | "));
        continue;
      }
      const rawQuantity = get("quantity");
      const quantity = rawQuantity === undefined ? 1 : Number(rawQuantity.replace(/,/g, ""));
      if (!Number.isInteger(quantity) || quantity < 0) {
        throw new Error(`Quantity "${rawQuantity}" for "${model}" is not a whole number.`);
      }
      if (quantity === 0) continue;
      items.push({
        model,
        quantity,
        manufacturer: get("manufacturer"),
        description: get("description"),
        name: get("name"),
        location: get("location"),
        mac: get("mac"),
        ip: get("ip"),
      });
    }
    return { items, skippedRows };
  }
  throw new Error("No header row found. The parts list needs a Model or Part Number column and at least one other known column, such as Quantity.");
}
