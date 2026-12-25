import { formatAmount } from "@batzio/core/format";
import type { FieldDef, Row } from "@batzio/server/resources/types";
import { isNumericField } from "./cell";

/** Roughly how much room a column needs, in rem. */
function width(c: FieldDef, status?: string): number {
  if (c.name === status) return 12;
  switch (c.type) {
    case "money":
      return 7.5;
    case "date":
      return 6.5;
    case "datetime":
      return 9.5;
    case "boolean":
      return 5;
    case "int":
    case "decimal":
    case "percent":
      return 6;
    case "iban":
      return 13;
    case "ref":
    case "tags":
      return 13;
    default:
      return c.format === "code" ? 8.5 : 13;
  }
}

const STEPS: [number, string][] = [
  [36, "@max-xl:hidden"],
  [42, "@max-2xl:hidden"],
  [48, "@max-3xl:hidden"],
  [56, "@max-4xl:hidden"],
  [64, "@max-5xl:hidden"],
  [72, "@max-6xl:hidden"],
];

/** The amount of a row that matters most: what is still open, else the last amount. */
export function mainAmount(columns: FieldDef[]): FieldDef | undefined {
  const money = columns.filter((c) => c.type === "money");
  return money.find((c) => c.name === "total" || c.name === "amount") ?? money.at(-1);
}

/**
 * Which columns give way when a table gets narrow. What identifies a row, its status and
 * its amounts stay; the rest disappears one by one instead of pushing the amounts out of sight.
 */
export function columnClasses(columns: FieldDef[], status?: string): Record<string, string> {
  const rank = (c: FieldDef, i: number) => {
    if (i === 0) return 0;
    if (c.name === status) return 1;
    if (c.name === mainAmount(columns)?.name) return 2;
    if (c.type === "ref" && c.name === "contact_id") return 3;
    if (c.format === "strong") return 3;
    if (c.type === "money") return 4;
    if (c.name === "date" || c.name === "due_date") return 5;
    return 6;
  };
  const order = columns.map((c, i) => ({ c, i, rank: rank(c, i) })).sort((a, b) => a.rank - b.rank || a.i - b.i);
  const out: Record<string, string> = {};
  let used = 0;
  for (const [n, { c }] of order.entries()) {
    used += width(c, status);
    // Three columns always show; the page scrolls sideways if even they don't fit.
    out[c.name] = n < 3 ? "" : (STEPS.find(([rem]) => rem >= used)?.[1] ?? "@max-7xl:hidden");
  }
  return out;
}

/** What a phone shows of a row: a headline, two details, the amount. */
export function cardColumns(columns: FieldDef[], status?: string) {
  const rest = columns.filter((c) => c.name !== status);
  const headline = rest.find((c) => c.name === "contact_id") ?? rest.find((c) => c.format === "strong") ?? rest.find((c) => c.format !== "code" && !isNumericField(c)) ?? columns[0];
  const amount = mainAmount(columns) ?? rest.find((c) => isNumericField(c) && c !== headline);
  const details = rest.filter((c) => c !== headline && c !== amount && !isNumericField(c) && c.type !== "tags").slice(0, 3);
  return { headline, amount, details };
}

/** Sums per currency, so francs and euros are never added up. */
export function sumByCurrency(rows: Row[], money: string[]): Record<string, [string, number][]> {
  const out: Record<string, [string, number][]> = {};
  for (const name of money) {
    const sums = new Map<string, number>();
    for (const r of rows) {
      const currency = String(r.currency_code || "CHF");
      sums.set(currency, (sums.get(currency) ?? 0) + (Number(r[name]) || 0));
    }
    out[name] = [...sums].sort(([a], [b]) => (a === "CHF" ? -1 : b === "CHF" ? 1 : a.localeCompare(b)));
  }
  return out;
}

export function formatSums(sums: [string, number][]): string[] {
  if (sums.length === 1 && sums[0][0] === "CHF") return [formatAmount(sums[0][1])];
  return sums.map(([currency, amount]) => `${currency} ${formatAmount(amount)}`);
}
