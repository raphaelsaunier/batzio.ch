import type { Ctx } from "./ctx";

export interface SequenceRow {
  key: string;
  format: string;
  next_value: number;
  reset: "never" | "yearly";
  last_year: number | null;
}

export const DEFAULT_SEQUENCES: { key: string; label: string; format: string; reset: "never" | "yearly"; start?: number }[] = [
  { key: "contact", label: "Contacts", format: "{#####}", reset: "never", start: 10001 },
  { key: "item", label: "Products & services", format: "P-{####}", reset: "never" },
  { key: "quote", label: "Quotes", format: "QUO-{YYYY}-{####}", reset: "yearly" },
  { key: "order", label: "Sales orders", format: "ORD-{YYYY}-{####}", reset: "yearly" },
  { key: "delivery", label: "Delivery notes", format: "DEL-{YYYY}-{####}", reset: "yearly" },
  { key: "invoice", label: "Invoices", format: "INV-{YYYY}-{####}", reset: "yearly" },
  { key: "credit_note", label: "Credit notes", format: "CRN-{YYYY}-{####}", reset: "yearly" },
  { key: "purchase_order", label: "Purchase orders", format: "PO-{YYYY}-{####}", reset: "yearly" },
  { key: "bill", label: "Supplier bills", format: "BIL-{YYYY}-{####}", reset: "yearly" },
  { key: "expense", label: "Expenses", format: "EXP-{YYYY}-{####}", reset: "yearly" },
  { key: "journal", label: "Journal entries", format: "{YYYY}-{#####}", reset: "yearly" },
  { key: "project", label: "Projects", format: "PRJ-{####}", reset: "never" },
  { key: "employee", label: "Employees", format: "EMP-{###}", reset: "never" },
];

/** Renders a number format: {YYYY}, {YY}, {MM} and a run of # for the zero-padded counter. */
export function renderNumber(format: string, value: number, date = new Date()): string {
  const year = String(date.getUTCFullYear());
  return format
    .replace(/\{YYYY\}/g, year)
    .replace(/\{YY\}/g, year.slice(2))
    .replace(/\{MM\}/g, String(date.getUTCMonth() + 1).padStart(2, "0"))
    .replace(/\{(#+)\}/g, (_, hashes: string) => String(value).padStart(hashes.length, "0"));
}

/** Where the numbers of a sequence are used. */
function usedIn(key: string): { table: string; column: string; kind?: string } | null {
  switch (key) {
    case "journal":
      return { table: "journal_entries", column: "ref_nr" };
    case "contact":
    case "item":
    case "bill":
    case "expense":
    case "project":
    case "employee":
      return { table: `${key}s`, column: "nr" };
    default:
      return DEFAULT_SEQUENCES.some((s) => s.key === key) ? { table: "documents", column: "nr", kind: key } : null;
  }
}

/** The highest counter among numbers that look like this format, e.g. 41 for INV-2026-0041. */
async function highestUsed(ctx: Ctx, key: string, format: string, date: Date): Promise<number> {
  const where = usedIn(key);
  if (!where) return 0;
  const [before, after = ""] = renderNumber(format.replace(/\{#+\}/, "\u0000"), 0, date).split("\u0000");
  const rows = await ctx.db.all<{ nr: string }>(
    `SELECT ${where.column} AS nr FROM ${where.table} WHERE substr(${where.column}, 1, ?) = ?${where.kind ? " AND kind = ?" : ""}`,
    before.length,
    before,
    ...(where.kind ? [where.kind] : []),
  );
  let highest = 0;
  for (const { nr } of rows) {
    const middle = nr.slice(before.length, nr.length - after.length);
    if (nr.endsWith(after) && /^\d{1,12}$/.test(middle)) highest = Math.max(highest, Number(middle));
  }
  return highest;
}

/**
 * Reserves the next number of a sequence. A number that is in use already (after a
 * move from another tool, or because someone set the counter back) is skipped.
 */
export async function nextNumber(ctx: Ctx, key: string, date = new Date()): Promise<string> {
  const where = usedIn(key);
  for (let attempt = 0; ; attempt++) {
    const { number, format } = await reserveNumber(ctx, key, date);
    if (!where || attempt > 2) return number;
    const taken = await ctx.db.value<number>(
      `SELECT 1 FROM ${where.table} WHERE ${where.column} = ?${where.kind ? " AND kind = ?" : ""} LIMIT 1`,
      number,
      ...(where.kind ? [where.kind] : []),
    );
    if (!taken) return number;
    const next = (await highestUsed(ctx, key, format, date)) + 1;
    await ctx.db.batch([
      { sql: "UPDATE sequence_counters SET next_value = MAX(next_value, ?) WHERE key = ? AND year = ?", params: [next, key, date.getUTCFullYear()] },
      { sql: "UPDATE sequences SET next_value = MAX(next_value, ?) WHERE key = ? AND (reset != 'yearly' OR last_year = ?)", params: [next, key, date.getUTCFullYear()] },
    ]);
  }
}

async function reserveNumber(ctx: Ctx, key: string, date: Date): Promise<{ number: string; format: string }> {
  const def = DEFAULT_SEQUENCES.find((s) => s.key === key);
  const year = date.getUTCFullYear();
  let seq = await ctx.db.first<SequenceRow>("SELECT * FROM sequences WHERE key = ?", key);
  if (!seq) {
    await ctx.db.run(
      "INSERT OR IGNORE INTO sequences (key, format, next_value, reset, last_year) VALUES (?, ?, ?, ?, ?)",
      key,
      def?.format ?? `${key.toUpperCase()}-{####}`,
      def?.start ?? 1,
      def?.reset ?? "yearly",
      year,
    );
    seq = (await ctx.db.first<SequenceRow>("SELECT * FROM sequences WHERE key = ?", key))!;
  }
  if (seq.reset === "yearly") {
    if (seq.last_year === year) {
      // The usual case, in one step: this year's counter exists and nobody moved the next number.
      const counted = await ctx.db.first<{ value: number }>(
        `UPDATE sequence_counters SET next_value = next_value + 1
         WHERE key = ? AND year = ? AND next_value >= (SELECT next_value FROM sequences WHERE key = ?) RETURNING next_value - 1 AS value`,
        key,
        year,
        key,
      );
      if (counted) {
        await ctx.db.run("UPDATE sequences SET next_value = MAX(next_value, ?) WHERE key = ? AND last_year = ?", counted.value + 1, key, year);
        return { number: renderNumber(seq.format, counted.value, date), format: seq.format };
      }
    }
    const startValue = seq.last_year === year ? seq.next_value : (def?.start ?? 1);
    await ctx.db.run(
      "INSERT OR IGNORE INTO sequence_counters (key, year, next_value) VALUES (?, ?, ?)",
      key,
      year,
      startValue,
    );
    if (seq.last_year === year) {
      await ctx.db.run(
        "UPDATE sequence_counters SET next_value = MAX(next_value, ?) WHERE key = ? AND year = ?",
        seq.next_value,
        key,
        year,
      );
    }
    const row = await ctx.db.first<{ value: number }>(
      "UPDATE sequence_counters SET next_value = next_value + 1 WHERE key = ? AND year = ? RETURNING next_value - 1 AS value",
      key,
      year,
    );
    const value = row!.value;
    if (year >= (seq.last_year ?? 0)) {
      await ctx.db.run(
        `UPDATE sequences
         SET next_value = CASE WHEN last_year = ? THEN MAX(next_value, ?) ELSE ? END,
             last_year = ?
         WHERE key = ? AND (last_year IS NULL OR last_year <= ?)`,
        year,
        value + 1,
        value + 1,
        year,
        key,
        year,
      );
    }
    return { number: renderNumber(seq.format, value, date), format: seq.format };
  }
  const row = await ctx.db.first<{ value: number }>(
    "UPDATE sequences SET next_value = next_value + 1 WHERE key = ? RETURNING next_value - 1 AS value",
    key,
  );
  return { number: renderNumber(seq.format, row!.value, date), format: seq.format };
}

export async function previewNumber(ctx: Ctx, key: string, date = new Date()): Promise<string> {
  const seq = await ctx.db.first<SequenceRow>("SELECT * FROM sequences WHERE key = ?", key);
  const def = DEFAULT_SEQUENCES.find((s) => s.key === key);
  const year = date.getUTCFullYear();
  let value: number;
  if (!seq) {
    value = def?.start ?? 1;
  } else if (seq.reset === "yearly") {
    const counter = await ctx.db.first<{ next_value: number }>(
      "SELECT next_value FROM sequence_counters WHERE key = ? AND year = ?",
      key,
      year,
    );
    if (counter) {
      value = seq.last_year === year ? Math.max(counter.next_value, seq.next_value) : counter.next_value;
    } else {
      value = seq.last_year === year ? seq.next_value : (def?.start ?? 1);
    }
  } else {
    value = seq.next_value;
  }
  return renderNumber(seq?.format ?? def?.format ?? "{####}", value, date);
}
