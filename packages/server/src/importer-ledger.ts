import { vatFromNet } from "@batzio/core/money";
import { SYSTEM_ACCOUNTS } from "@batzio/core/swiss/chart-of-accounts";
import { expandPostings, loadAccounts, loadTaxes, type AccountRow, type EntryLineInput, type TaxRow } from "./accounting";
import { audit } from "./audit";
import type { Ctx } from "./ctx";
import type { Statement } from "./db/db";
import type { Reconciliation, YearCheck } from "./importer-phases";

/**
 * Books taken over from another program are not booked again: rounding, dates and
 * corrections would never come out the same. Its journal is copied row by row into
 * `import_journal`, and the bookings here are built from exactly those rows. Three
 * things are added, none of which changes a balance:
 *  - a net amount and its VAT become one line with a VAT code, so the VAT return works;
 *  - bookings point to their invoice, bill or expense;
 *  - programs that open every year with a full set of opening bookings get those left
 *    out, because balances carry forward by themselves here.
 * `reconcile` then compares every account of every year with the rows as they came.
 */

export interface SourceRow {
  id: string;
  /** Rows of one booking share this. */
  group: string;
  refClass?: string | null;
  refId?: string | null;
  refUuid?: string | null;
  refNr?: string | null;
  date: string;
  debit: number | null;
  credit: number | null;
  /** In the currency of the books, as precise as the source has it. */
  amount: number;
  currency?: string;
  rate?: number;
  /** In the currency of the booking. */
  foreign?: number | null;
  description?: string | null;
  tax?: number | null;
  vat?: number | null;
}

export interface StagedRow {
  id: number;
  source_id: string;
  group_key: string;
  ref_class: string | null;
  ref_id: string | null;
  ref_uuid: string | null;
  ref_nr: string | null;
  date: string;
  debit_account_id: number | null;
  credit_account_id: number | null;
  cents: number;
  currency_code: string;
  exchange_rate: number;
  foreign_cents: number | null;
  description: string | null;
  tax_id: number | null;
  vat_cents: number | null;
  /** Which account the VAT code belongs to, once one-sided rows are paired. */
  tax_side?: "debit" | "credit";
}

/**
 * A row with a gross amount and a VAT code says two things: the booking and the VAT in it. The
 * second comes as a row of this class, so that `import_journal` holds every movement; the booking
 * itself is built from the first.
 */
export const VAT_SPLIT = "vat_split";

/** Half away from zero, so a reversal mirrors its booking. */
const cents = (v: number) => Math.sign(v) * Math.round(Math.abs(v) * 100 + 1e-7) || 0;

// ---------------------------------------------------------------- staging

export async function stageRows(ctx: Ctx, run: string, rows: SourceRow[]): Promise<void> {
  if (!rows.length) return;
  const data = rows.map((r) => [
    r.id, run, r.group, r.refClass ?? null, r.refId ?? null, r.refUuid ?? null, r.refNr ?? null, r.date, r.debit, r.credit,
    cents(r.amount), r.amount, r.currency ?? "CHF", r.rate || 1, r.foreign === null || r.foreign === undefined ? null : cents(r.foreign),
    r.description ?? null, r.tax ?? null, r.vat === null || r.vat === undefined ? null : cents(r.vat),
  ]);
  const columns = ["source_id", "run", "group_key", "ref_class", "ref_id", "ref_uuid", "ref_nr", "date", "debit_account_id", "credit_account_id", "cents", "exact", "currency_code", "exchange_rate", "foreign_cents", "description", "tax_id", "vat_cents"];
  await ctx.db.run(
    `INSERT INTO import_journal (${columns.join(", ")})
     SELECT ${columns.map((_, i) => `json_extract(value, '$[${i}]')`).join(", ")} FROM json_each(?) WHERE true
     ON CONFLICT(source_id) DO UPDATE SET ${columns.slice(1).map((c) => `${c} = excluded.${c}`).join(", ")}, boundary = NULL`,
    JSON.stringify(data),
  );
}

/** Rows an earlier run brought that the source no longer has. */
export async function dropStale(ctx: Ctx, run: string): Promise<number> {
  return (await ctx.db.run("DELETE FROM import_journal WHERE run != ?", run)).changes;
}

// ---------------------------------------------------------------- kinds of bookings

/** What a booking is, from the class name the source gives it. */
export function entryKind(refClass: string | null): string {
  const c = (refClass ?? "").toLowerCase();
  const has = (...words: string[]) => words.some((w) => c.includes(w));
  if (has("opening", "eroeff", "eröff")) return "opening";
  if (has("closing", "abschluss")) return "closing";
  if (has("payroll", "salary", "wage", "lohn")) return "payroll";
  if (has("bill", "purchase") && has("payment")) return "bill_payment";
  if (has("payment", "zahlung")) return "payment";
  if (has("creditvoucher", "credit_voucher", "creditnote", "gutschrift")) return "credit_note";
  if (has("invoice", "rechnung")) return "invoice";
  if (has("bill", "purchase")) return "bill";
  if (has("expense", "spesen")) return "expense";
  if (has("vat", "taxperiod", "mwst")) return "vat_settlement";
  if (has("bank", "transaction")) return "bank";
  return "manual";
}

// ---------------------------------------------------------------- VAT

/** What the record behind a booking says about its VAT. */
export interface VatHint {
  tax: number;
  account: number | null;
}

export interface VatBook {
  accounts: Map<number, AccountRow>;
  taxes: Map<number, TaxRow>;
  /** VAT codes by the account their VAT is booked to. */
  byAccount: Map<number, TaxRow[]>;
  settlement: Set<number>;
  /** Codes of the net tax rate method: turnover is booked including VAT. */
  netCodes: Set<number>;
}

export async function vatBook(ctx: Ctx, opts: { netCodes?: number[] } = {}): Promise<VatBook> {
  const [accounts, taxes] = await Promise.all([loadAccounts(ctx), loadTaxes(ctx)]);
  const byAccount = new Map<number, TaxRow[]>();
  const add = (account: number | null | undefined, tax: TaxRow) => account && byAccount.set(account, [...(byAccount.get(account) ?? []), tax]);
  for (const t of taxes.values()) {
    add(t.account_id, t);
    if (t.contra_account_id !== t.account_id) add(t.contra_account_id, t);
  }
  const settlement = new Set(
    [...accounts.values()].filter((a) => a.number === SYSTEM_ACCOUNTS.vatSettlement || /^(22|117)/.test(a.number) && /abrechnung|settlement|décompte|decompte|rendiconto/i.test(a.name)).map((a) => a.id),
  );
  for (const id of settlement) byAccount.delete(id);
  return { accounts, taxes, byAccount, settlement, netCodes: new Set(opts.netCodes ?? []) };
}

type Side = "debit" | "credit";
const accountOn = (r: StagedRow, side: Side) => (side === "debit" ? r.debit_account_id : r.credit_account_id);
const other = (side: Side): Side => (side === "debit" ? "credit" : "debit");
const validOn = (t: TaxRow, date: string) => (!t.valid_from || t.valid_from <= date) && (!t.valid_to || t.valid_to >= date);

/** Every way to pick some of up to ten rows, small picks first. */
function* picks<T>(items: T[]): Generator<T[]> {
  if (items.length > 10) return;
  const masks = Array.from({ length: 2 ** items.length - 1 }, (_, i) => i + 1);
  const size = (m: number) => m.toString(2).replace(/0/g, "").length;
  for (const m of masks.sort((a, b) => size(a) - size(b))) yield items.filter((_, i) => m & (1 << i));
}

const lineOf = (r: StagedRow): EntryLineInput => ({
  debit_account_id: r.debit_account_id!,
  credit_account_id: r.credit_account_id!,
  amount: r.cents,
  amount_foreign: r.foreign_cents,
  description: r.description,
});

/**
 * Joins net rows and their VAT rows into lines with a VAT code. Every account ends up with the
 * same amounts as before. `open` counts VAT rows whose turnover could not be found.
 */
export function tagVat(rows: StagedRow[], hints: VatHint[], book: VatBook): { lines: EntryLineInput[]; open: number } {
  const lines = new Map<StagedRow, EntryLineInput>();
  const free = new Set(rows);
  const settles = rows.some((r) => book.settlement.has(r.debit_account_id!) || book.settlement.has(r.credit_account_id!));
  if (settles) return { lines: rows.map(lineOf), open: 0 };
  const isVat = (id: number | null) => id !== null && book.byAccount.has(id);
  const hinted = new Set(hints.map((h) => h.tax));
  const vatRows = rows.filter((r) => isVat(r.debit_account_id) || isVat(r.credit_account_id));
  const plain = rows.filter((r) => !vatRows.includes(r));

  // A row that names its own code and has no VAT row beside it is a gross amount.
  for (const r of plain) {
    if (!r.tax_id || vatRows.length) continue;
    const tax = book.taxes.get(r.tax_id);
    lines.set(r, { ...lineOf(r), tax_id: r.tax_id, ...(r.vat_cents !== null ? { vat_amount: r.vat_cents } : tax && book.netCodes.has(tax.id) ? { vat_amount: 0 } : {}), tax_side: r.tax_side });
    free.delete(r);
  }
  for (const r of plain) if (r.tax_id && vatRows.length) hinted.add(r.tax_id);

  const fits = (tax: TaxRow, r: StagedRow) =>
    hints.some((h) => h.tax === tax.id && (h.account === null || h.account === r.debit_account_id || h.account === r.credit_account_id)) || r.tax_id === tax.id;

  /** The rows this VAT belongs to: the likeliest code whose rate gives this amount. */
  const match = (v: StagedRow, taxes: TaxRow[], among: StagedRow[], signed: (r: StagedRow) => number) => {
    let best: { tax: TaxRow; rows: StagedRow[]; score: number } | null = null;
    const order = [...taxes].filter((t) => t.rate > 0 && t.rate < 100 && (hinted.has(t.id) || validOn(t, v.date)));
    for (const tax of order) {
      const known = among.filter((r) => fits(tax, r));
      const tries: Iterable<StagedRow[]>[] = [known.map((r) => [r]), known.length > 1 ? [known] : [], among.map((r) => [r]), [among], picks(among)];
      tries.forEach((sets, level) => {
        if (best && best.score < level * 100) return;
        for (const set of sets) {
          if (!set.length) continue;
          const sum = set.reduce((s, r) => s + signed(r), 0);
          const off = Math.abs(vatFromNet(sum, tax.rate) - v.cents);
          if (off > Math.max(1, set.length)) continue;
          const score = level * 100 + (hinted.has(tax.id) ? 0 : 40) + (tax.category === "standard" ? 0 : 5) + off + set.length;
          if (!best || score < best.score) best = { tax, rows: set, score };
        }
      });
    }
    return best as { tax: TaxRow; rows: StagedRow[]; score: number } | null;
  };

  /** Shares `total` out over the rows, to the Rappen. */
  const share = (set: number[], total: number) => {
    const sum = set.reduce((s, v) => s + v, 0);
    let seen = 0;
    let given = 0;
    return set.map((v, i) => {
      seen += v;
      const until = i === set.length - 1 ? total : Math.round((total * seen) / (sum || 1));
      const part = until - given;
      given = until;
      return part;
    });
  };

  let open = 0;
  // The likeliest matches first, so that an uncertain one cannot take their rows.
  const pending = new Set(vatRows);
  while (pending.size) {
    let next: { v: StagedRow; side: Side; hit: NonNullable<ReturnType<typeof match>>; signed: (r: StagedRow) => number } | null = null;
    for (const v of pending) {
      const both = isVat(v.debit_account_id) && isVat(v.credit_account_id);
      const side: Side = both ? ((book.byAccount.get(v.debit_account_id!) ?? []).some((t) => t.is_reverse_charge && t.account_id === v.debit_account_id && t.contra_account_id === v.credit_account_id) ? "debit" : "credit") : isVat(v.debit_account_id) ? "debit" : "credit";
      const account = accountOn(v, side)!;
      const counter = accountOn(v, other(side));
      const taxes = (book.byAccount.get(account) ?? []).filter((t) => (both ? !!t.is_reverse_charge && t.account_id === account && t.contra_account_id === counter : !t.is_reverse_charge && t.account_id === account));
      // A discount is a row the other way round, revenue against the customer: the VAT is on what is left.
      const isDiscount = (r: StagedRow) => !both && accountOn(r, side) === counter && isResult(book.accounts.get(accountOn(r, other(side))!));
      const signed = (r: StagedRow) => (isDiscount(r) ? -r.cents : r.cents);
      const among = plain.filter((r) => free.has(r) && (both || accountOn(r, other(side)) === counter || isDiscount(r)) && Math.sign(r.cents) === Math.sign(v.cents));
      const hit = match(v, taxes, among, signed);
      if (hit && (!next || hit.score < next.hit.score)) next = { v, side, hit, signed };
    }
    if (!next) break;
    const { v, side, hit, signed } = next;
    const direction = hit.rows.map((r) => (signed(r) === r.cents ? 1 : -1));
    const parts = share(hit.rows.map(signed), v.cents).map((part, i) => part * direction[i]);
    const foreign = v.foreign_cents === null ? null : share(hit.rows.map(signed), v.foreign_cents).map((part, i) => part * direction[i]);
    hit.rows.forEach((r, i) => {
      const line = lineOf(r);
      lines.set(r, {
        ...line,
        // Acquisition tax is not part of what the supplier gets.
        amount: hit.tax.is_reverse_charge ? r.cents : r.cents + parts[i],
        amount_foreign: line.amount_foreign === null || line.amount_foreign === undefined ? null : line.amount_foreign + (hit.tax.is_reverse_charge ? 0 : (foreign?.[i] ?? 0)),
        tax_id: hit.tax.id,
        vat_amount: parts[i],
        tax_side: direction[i] > 0 ? side : other(side),
      });
      free.delete(r);
    });
    free.delete(v);
    pending.delete(v);
  }

  // VAT on its own: customs assessments, or turnover that could not be found.
  for (const v of pending) {
    const side: Side = isVat(v.debit_account_id) ? "debit" : "credit";
    const whole = (book.byAccount.get(accountOn(v, side)!) ?? []).filter((t) => t.rate >= 100 && t.account_id === accountOn(v, side));
    const tax = whole.find((t) => hinted.has(t.id)) ?? (plain.some((r) => free.has(r)) ? undefined : whole[0]);
    if (tax) lines.set(v, { ...lineOf(v), tax_id: tax.id, vat_amount: v.cents, tax_side: side });
    else {
      lines.set(v, lineOf(v));
      open++;
    }
    free.delete(v);
  }

  // Turnover without VAT still has a code: exports, exempt supplies, the net tax rate method. A few Rappen
  // next to rows with VAT are a rounding difference and have none.
  for (const r of free) {
    const exact = hints.filter((h) => h.account === r.debit_account_id || h.account === r.credit_account_id);
    // A document line without an account of its own says something about revenue and expenses only, never about a payment.
    const result = [r.debit_account_id, r.credit_account_id].find((id) => isResult(book.accounts.get(id!)));
    const likely = exact.length || !result ? exact : hints.filter((h) => h.account === null && (book.taxes.get(h.tax)?.type === "sales") === (book.accounts.get(result)!.type === "revenue"));
    const codes = [...new Set([...(r.tax_id ? [r.tax_id] : []), ...likely.map((h) => h.tax)])];
    const tax = codes.length === 1 ? book.taxes.get(codes[0]) : codes.map((c) => book.taxes.get(c)).find((t) => t && !t.rate);
    const line = lineOf(r);
    if (tax && !tax.is_reverse_charge) {
      const hint = hints.find((h) => h.tax === tax.id && h.account !== null);
      const side: Side | undefined = hint?.account === r.debit_account_id ? "debit" : hint?.account === r.credit_account_id ? "credit" : undefined;
      if (!tax.rate || book.netCodes.has(tax.id) || (tax.rate < 100 && !vatRows.length && !vatFromNet(r.cents, tax.rate))) Object.assign(line, { tax_id: tax.id, vat_amount: 0, tax_side: side });
      else if (r.tax_id === tax.id) open++;
    } else if (r.tax_id) open++;
    lines.set(r, line);
  }
  return { lines: rows.map((r) => lines.get(r)!).filter((l, i) => l && (free.has(rows[i]) || lines.has(rows[i]))), open };
}

// ---------------------------------------------------------------- years

export interface Boundary {
  /** Last day of the year before. */
  end: string;
  /** Booked here in place of the source's closing and opening bookings; positive = debit. */
  closing: { account: number; cents: number }[];
  /** The source opens this year with all balances. */
  reopened: boolean;
  balanced: boolean;
}

/** Accounts that only exist for opening and closing the books. */
const isClearing = (a: AccountRow | undefined) => !!a && a.number.startsWith("9");
const isResult = (a: AccountRow | undefined) => a?.type === "revenue" || a?.type === "expense";

/**
 * Looks at every change of year. Balances carry forward by themselves here, so a full set of
 * opening bookings (and the closing bookings before it) would count everything twice; they are
 * marked and replaced by one closing entry with the same effect. Works on `import_journal` alone,
 * so it can run again. `closed` holds the last days of the years closed at the source.
 */
export async function planYears(ctx: Ctx, closed: Set<string>): Promise<Boundary[]> {
  const accounts = await loadAccounts(ctx);
  const years = await ctx.db.all<{ start_date: string; end_date: string }>("SELECT start_date, end_date FROM business_years ORDER BY start_date");
  await ctx.db.run("UPDATE import_journal SET boundary = NULL WHERE boundary IS NOT NULL");
  const clearing = JSON.stringify([...accounts.values()].filter(isClearing).map((a) => a.id));
  const touching = "(debit_account_id IN (SELECT value FROM json_each(?)) OR credit_account_id IN (SELECT value FROM json_each(?)))";
  /** Net debit per account of the rows a condition picks. */
  const sums = async (where: string, ...params: unknown[]) => {
    const rows = await ctx.db.all<{ account: number | null; cents: number }>(
      `SELECT account, SUM(cents) AS cents FROM (
         SELECT debit_account_id AS account, cents FROM import_journal WHERE ${where}
         UNION ALL SELECT credit_account_id, -cents FROM import_journal WHERE ${where}) GROUP BY account`,
      ...params,
      ...params,
    );
    return new Map(rows.filter((r) => r.account !== null).map((r) => [r.account!, r.cents]));
  };

  const out: Boundary[] = [];
  /** Balances of the books here at the end of the year before, closing entry included. */
  const carried = new Map<number, number>();
  const add = (more: Map<number, number>) => more.forEach((v, k) => carried.set(k, (carried.get(k) ?? 0) + v));
  let from = "0000-00-00";
  for (const [i, year] of years.entries()) {
    const next = years[i + 1];
    const closingRows = [year.end_date, clearing, clearing];
    add(await sums(`date >= ? AND date <= ? AND boundary IS NULL AND NOT (date = ? AND ${touching})`, from, year.end_date, ...closingRows));
    const last = await sums(`date = ? AND ${touching}`, ...closingRows);
    from = `${year.end_date}~`; // sorts right after the last day
    const opened = next ? await sums(`date = ? AND ${touching}`, next.start_date, clearing, clearing) : new Map<number, number>();
    const balances = (m: Map<number, number>) => [...m].filter(([id, v]) => v && !isClearing(accounts.get(id)) && !isResult(accounts.get(id)));
    const before = balances(carried);
    // A full opening repeats what the accounts already held; only the result moves.
    const repeated = before.filter(([id, v]) => (opened.get(id) ?? 0) === v).length;
    const reopened = balances(opened).length > 0 && before.length > 0 && repeated >= Math.max(1, Math.floor(before.length / 2));

    const closing = new Map<number, number>();
    if (reopened) {
      for (const id of new Set([...carried.keys(), ...opened.keys()])) {
        const account = accounts.get(id);
        if (isClearing(account)) continue;
        const diff = (isResult(account) ? 0 : (opened.get(id) ?? 0)) - (carried.get(id) ?? 0);
        if (diff) closing.set(id, diff);
      }
      await ctx.db.run(`UPDATE import_journal SET boundary = 'opening' WHERE date = ? AND ${touching}`, next!.start_date, clearing, clearing);
      await ctx.db.run(`UPDATE import_journal SET boundary = 'closing' WHERE date = ? AND ${touching}`, ...closingRows);
      add(closing);
    } else {
      add(last);
      const results = [...carried].filter(([id, v]) => v && isResult(accounts.get(id)));
      if (closed.has(year.end_date) && results.length) {
        // Closed there without a booking for it: the result goes to the profit account, as closing a year does here.
        let result = 0;
        for (const [id, v] of results) {
          closing.set(id, -v);
          result += v;
        }
        const annual = [...accounts.values()].find((a) => a.number === SYSTEM_ACCOUNTS.annualProfit);
        if (annual && result) closing.set(annual.id, (closing.get(annual.id) ?? 0) + result);
        add(closing);
      }
    }
    out.push({ end: year.end_date, closing: [...closing].map(([account, c]) => ({ account, cents: c })), reopened, balanced: [...closing.values()].reduce((s, v) => s + v, 0) === 0 });
  }
  return out;
}

// ---------------------------------------------------------------- building

const digest = async (text: string) => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
};

export async function groupRows(ctx: Ctx): Promise<number> {
  await ctx.db.batch([
    { sql: "DELETE FROM import_groups" },
    { sql: "INSERT INTO import_groups (group_key, date) SELECT group_key, MIN(date) FROM import_journal WHERE boundary IS NULL GROUP BY group_key ORDER BY MIN(date), MIN(id)" },
  ]);
  return (await ctx.db.value<number>("SELECT COUNT(*) FROM import_groups")) ?? 0;
}

/** Splits rows that name only one account over their counterparts within the booking. */
export function pairOneSided(rows: StagedRow[]): StagedRow[] | null {
  const out = rows.filter((r) => r.debit_account_id && r.credit_account_id);
  const debits = rows.filter((r) => r.debit_account_id && !r.credit_account_id).map((r) => ({ r, left: r.cents }));
  const credits = rows.filter((r) => !r.debit_account_id && r.credit_account_id).map((r) => ({ r, left: r.cents }));
  /** The VAT of a row, shared out over the parts it is split into. */
  const vatOf = (x: { r: StagedRow; left: number }, part: number) => {
    if (x.r.vat_cents === null) return null;
    const until = (left: number) => Math.round((x.r.vat_cents! * (x.r.cents - left)) / x.r.cents);
    return until(x.left - part) - until(x.left);
  };
  if (debits.length + credits.length + out.length !== rows.length) return null;
  for (const d of debits) {
    for (const c of credits) {
      const part = Math.sign(d.left) === Math.sign(c.left) ? Math.sign(d.left) * Math.min(Math.abs(d.left), Math.abs(c.left)) : 0;
      if (!part) continue;
      const taxed = d.r.tax_id ? d : c;
      out.push({ ...d.r, credit_account_id: c.r.credit_account_id, cents: part, foreign_cents: null, description: d.r.description ?? c.r.description, tax_id: taxed.r.tax_id, vat_cents: vatOf(taxed, part), tax_side: taxed.r.tax_id ? (taxed === d ? "debit" : "credit") : undefined });
      d.left -= part;
      c.left -= part;
    }
  }
  return [...debits, ...credits].some((x) => x.left) ? null : out;
}

/** What a manual booking says about itself, beyond its journal rows. */
export interface EntryNote {
  nr: string | null;
  date: string;
  accounts: number[];
  hints: VatHint[];
}

interface Link {
  sourceType: string | null;
  sourceId: number | null;
  hints: VatHint[];
  refNr: string | null;
  payment?: { table: "document_payments" | "outgoing_payments"; id: number };
}

/** Finds the records behind the bookings and what they say about VAT. */
async function findLinks(ctx: Ctx, groups: Map<string, StagedRow[]>): Promise<Map<string, Link>> {
  const KIND_MAP: Record<string, string[]> = { invoice: ["kb_invoice"], credit_note: ["kb_credit_voucher"], payment: ["kb_payment", "kb_invoice"], bill: ["bill"], bill_payment: ["bill_payment", "bill"], expense: ["expense"] };
  const wanted: { key: string; kind: string; date: string; ids: string[]; maps: string[] }[] = [];
  for (const [key, rows] of groups) {
    const kind = entryKind(rows[0].ref_class);
    if (!rows.length) continue;
    wanted.push({ key, kind, date: rows[0].date, ids: [rows[0].ref_uuid, rows[0].ref_id].filter((x): x is string => !!x), maps: KIND_MAP[kind] ?? [] });
  }
  const ids = JSON.stringify([...new Set(wanted.flatMap((w) => w.ids))]);
  const [mapped, notes] = await Promise.all([
    ctx.db.all<{ kind: string; source_id: string; target_id: number }>("SELECT kind, source_id, target_id FROM import_map WHERE source_id IN (SELECT value FROM json_each(?))", ids),
    ctx.db.all<{ source_id: string; data: string }>("SELECT source_id, data FROM import_notes WHERE kind IN ('entry', 'entry_line') AND source_id IN (SELECT value FROM json_each(?)) ORDER BY kind", ids),
  ]);
  const target = new Map(mapped.map((m) => [`${m.kind}:${m.source_id}`, m.target_id]));
  const notesOf = new Map<string, EntryNote[]>();
  for (const n of notes) notesOf.set(n.source_id, [...(notesOf.get(n.source_id) ?? []), JSON.parse(n.data) as EntryNote]);

  const paymentIds = (table: string, kind: string) =>
    ctx.db.all<{ id: number; parent: number; date: string }>(
      `SELECT id, ${table === "document_payments" ? "document_id AS parent, date" : "bill_id AS parent, COALESCE(paid_at, execution_date) AS date"} FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(mapped.filter((m) => m.kind === kind).map((m) => m.target_id)),
    );
  const [docPayments, billPayments] = await Promise.all([paymentIds("document_payments", "kb_payment"), paymentIds("outgoing_payments", "bill_payment")]);
  const docOf = new Map(docPayments.map((p) => [p.id, p]));
  const billOf = new Map(billPayments.map((p) => [p.id, p]));

  const links = new Map<string, Link>();
  for (const w of wanted) {
    const link: Link = { sourceType: null, sourceId: null, hints: [], refNr: null };
    find: for (const map of w.maps) {
      for (const id of w.ids) {
        const hit = target.get(`${map}:${id}`);
        if (!hit) continue;
        if (map === "kb_payment" || map === "bill_payment") {
          // Payments and documents are numbered separately, so the date has to agree as well.
          const payment = (map === "kb_payment" ? docOf : billOf).get(hit);
          if (!payment || payment.date.slice(0, 10) !== w.date) continue;
          Object.assign(link, { sourceType: map === "kb_payment" ? "document" : "bill", sourceId: payment.parent, payment: { table: map === "kb_payment" ? "document_payments" : "outgoing_payments", id: hit } });
        }
        else Object.assign(link, { sourceType: map === "bill" ? "bill" : map === "expense" ? "expense" : "document", sourceId: hit });
        break find;
      }
    }
    // Numbers of entries and of their lines overlap as well: a note counts if date and accounts agree.
    const used = new Set(groups.get(w.key)!.flatMap((r) => [r.debit_account_id, r.credit_account_id]));
    const note = link.sourceId ? undefined : w.ids.flatMap((id) => notesOf.get(id) ?? []).find((n) => n.date === w.date && n.accounts.some((a) => used.has(a)));
    if (note) {
      link.hints = note.hints;
      link.refNr = note.nr;
    }
    links.set(w.key, link);
  }

  // VAT codes of documents, bills and expenses.
  const of = (type: string) => JSON.stringify([...new Set([...links.values()].filter((l) => l.sourceType === type).map((l) => l.sourceId))]);
  const [docs, bills, expenses] = await Promise.all([
    ctx.db.all<{ id: number; tax: number; account: number | null }>("SELECT DISTINCT document_id AS id, tax_id AS tax, account_id AS account FROM document_positions WHERE tax_id IS NOT NULL AND document_id IN (SELECT value FROM json_each(?))", of("document")),
    ctx.db.all<{ id: number; tax: number; account: number | null }>("SELECT DISTINCT bill_id AS id, tax_id AS tax, account_id AS account FROM bill_lines WHERE tax_id IS NOT NULL AND bill_id IN (SELECT value FROM json_each(?))", of("bill")),
    ctx.db.all<{ id: number; tax: number; account: number | null }>("SELECT id, tax_id AS tax, account_id AS account FROM expenses WHERE tax_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))", of("expense")),
  ]);
  const hintsOf = new Map<string, VatHint[]>();
  for (const [type, rows] of [["document", docs], ["bill", bills], ["expense", expenses]] as const) {
    for (const r of rows) {
      const key = `${type}:${r.id}`;
      hintsOf.set(key, [...(hintsOf.get(key) ?? []), { tax: r.tax, account: r.account }]);
    }
  }
  for (const l of links.values()) if (l.sourceId && !l.hints.length) l.hints = hintsOf.get(`${l.sourceType}:${l.sourceId}`) ?? [];
  return links;
}

export interface BuildResult {
  built: number;
  unchanged: number;
  /** VAT rows whose code could not be worked out, with the bookings they are in. */
  open: string[];
  failed: string[];
}

/** Builds the bookings of the groups after `after` (at most `limit`), replacing those that changed at the source. */
export async function buildEntries(ctx: Ctx, book: VatBook, after: number, limit: number): Promise<BuildResult & { last: number | null }> {
  const groups = await ctx.db.all<{ seq: number; group_key: string }>("SELECT seq, group_key FROM import_groups WHERE seq > ? ORDER BY seq LIMIT ?", after, limit);
  const result: BuildResult & { last: number | null } = { built: 0, unchanged: 0, open: [], failed: [], last: groups.at(-1)?.seq ?? null };
  if (!groups.length) return result;
  const keys = JSON.stringify(groups.map((g) => g.group_key));
  const [rows, existing, years] = await Promise.all([
    ctx.db.all<StagedRow>("SELECT * FROM import_journal WHERE boundary IS NULL AND ref_class IS NOT ? AND group_key IN (SELECT value FROM json_each(?)) ORDER BY id", VAT_SPLIT, keys),
    ctx.db.all<{ id: number; import_key: string; import_hash: string | null; ref_nr: string | null }>("SELECT id, import_key, import_hash, ref_nr FROM journal_entries WHERE import_key IN (SELECT value FROM json_each(?))", keys),
    ctx.db.all<{ start_date: string; end_date: string }>("SELECT start_date, end_date FROM business_years"),
  ]);
  const byGroup = new Map<string, StagedRow[]>(groups.map((g) => [g.group_key, []]));
  for (const r of rows) byGroup.get(r.group_key)!.push(r);
  const links = await findLinks(ctx, byGroup);
  const before = new Map(existing.map((e) => [e.import_key, e]));
  const starts = new Set(years.map((y) => y.start_date));
  const ends = new Set(years.map((y) => y.end_date));

  interface Entry { key: string; hash: string; date: string; description: string; type: string; link: Link; currency: string; rate: number; total: number; nr: string; lines: EntryLineInput[] }
  const entries: Entry[] = [];
  for (const [key, raw] of byGroup) {
    const paired = pairOneSided(raw);
    if (!paired) {
      result.failed.push(raw[0]?.source_id ?? key);
      continue;
    }
    const all = paired.filter((r) => r.cents !== 0);
    if (!all.length) continue;
    const link = links.get(key) ?? { sourceType: null, sourceId: null, hints: [], refNr: null };
    const first = all[0];
    let type = entryKind(first.ref_class);
    const clears = (r: StagedRow) => isClearing(book.accounts.get(r.debit_account_id!)) || isClearing(book.accounts.get(r.credit_account_id!));
    if (all.every(clears)) type = ends.has(first.date) && !starts.has(first.date) ? "closing" : starts.has(first.date) || type === "opening" ? "opening" : type;
    const technical = type === "opening" || type === "closing" || type === "vat_settlement";
    const { lines, open } = technical ? { lines: all.map(lineOf), open: 0 } : tagVat(all, link.hints, book);
    if (open) result.open.push(first.source_id);
    const foreign = all.find((r) => r.currency_code !== "CHF");
    const texts = [...new Set(all.map((r) => r.description).filter(Boolean))];
    const entry: Omit<Entry, "hash"> = {
      key,
      date: first.date,
      description: (texts[0] ?? link.refNr ?? first.source_id).slice(0, 500),
      type,
      link,
      currency: foreign?.currency_code ?? "CHF",
      rate: foreign?.exchange_rate ?? 1,
      total: lines.reduce((s, l) => s + l.amount, 0),
      nr: (first.ref_nr || link.refNr || `J-${first.source_id}`).slice(0, 80),
      lines,
    };
    entries.push({ ...entry, hash: await digest(JSON.stringify([entry.date, entry.description, entry.type, link.sourceType, link.sourceId, entry.currency, entry.rate, entry.nr, lines])) });
  }

  const changed = entries.filter((e) => before.get(e.key)?.import_hash !== e.hash);
  result.unchanged = entries.length - changed.length;
  const replaced = changed.map((e) => before.get(e.key)?.id).filter((id): id is number => !!id);
  await numberUniquely(ctx, changed, replaced);

  const lineData: unknown[] = [];
  const postingData: unknown[] = [];
  for (const e of changed) {
    e.lines.forEach((l, i) => lineData.push([e.key, i, l.debit_account_id, l.credit_account_id, l.amount, l.tax_id ?? null, l.vat_amount ?? null, l.description ?? null, l.tax_side ?? null]));
    for (const p of expandPostings(e.lines, book.accounts, book.taxes, { currency: e.currency, exchangeRate: e.rate })) {
      if (!p.debit && !p.credit) continue;
      postingData.push([e.key, p.line_index, p.account_id, p.debit, p.credit, p.tax_id, p.tax_role, p.description, p.contra_account_id, p.currency_code, p.exchange_rate, p.amount_foreign]);
    }
  }
  const pull = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `json_extract(j.value, '$[${i + from}]')`).join(", ");
  const link = (table: string, set: string, pick: (e: Entry) => boolean, id: (e: Entry) => number | null | undefined): Statement[] => {
    const data = changed.filter(pick).map((e) => [e.key, id(e), e.currency === "CHF" ? null : e.rate]);
    if (!data.length) return [];
    return [{
      sql: `UPDATE ${table} SET ${set} FROM (SELECT e.id AS entry, json_extract(j.value, '$[1]') AS target, json_extract(j.value, '$[2]') AS rate FROM json_each(?) j JOIN journal_entries e ON e.import_key = json_extract(j.value, '$[0]')) x WHERE ${table}.id = x.target`,
      params: [JSON.stringify(data)],
    }];
  };
  const books = (type: string, sourceType: string) => (e: Entry) => e.type === type && e.link.sourceType === sourceType && !e.link.payment;
  if (changed.length) {
    await ctx.db.batch([
      ...removeEntries(replaced),
      {
        sql: `INSERT INTO journal_entries (import_key, import_hash, ref_nr, date, description, type, source_type, source_id, currency_code, exchange_rate, total, is_locked, created_by, updated_by)
              SELECT ${pull(11)}, 1, ?, ? FROM json_each(?) j`,
        params: [ctx.actor.name, ctx.actor.name, JSON.stringify(changed.map((e) => [e.key, e.hash, e.nr, e.date, e.description, e.type, e.link.sourceType, e.link.sourceId, e.currency, e.rate, e.total]))],
      },
      {
        sql: `INSERT INTO journal_lines (entry_id, sort, debit_account_id, credit_account_id, amount, tax_id, vat_amount, description, tax_side)
              SELECT e.id, ${pull(8, 1)} FROM json_each(?) j JOIN journal_entries e ON e.import_key = json_extract(j.value, '$[0]')`,
        params: [JSON.stringify(lineData)],
      },
      {
        sql: `INSERT INTO postings (entry_id, line_id, date, account_id, debit, credit, tax_id, tax_role, description, contra_account_id, currency_code, exchange_rate, amount_foreign)
              SELECT e.id, l.id, e.date, ${pull(10, 2)} FROM json_each(?) j JOIN journal_entries e ON e.import_key = json_extract(j.value, '$[0]') JOIN journal_lines l ON l.entry_id = e.id AND l.sort = json_extract(j.value, '$[1]')`,
        params: [JSON.stringify(postingData)],
      },
      ...link("documents", "journal_entry_id = x.entry, exchange_rate = COALESCE(x.rate, documents.exchange_rate)", (e) => books("invoice", "document")(e) || books("credit_note", "document")(e), (e) => e.link.sourceId),
      ...link("bills", "journal_entry_id = x.entry", books("bill", "bill"), (e) => e.link.sourceId),
      ...link("expenses", "journal_entry_id = x.entry", books("expense", "expense"), (e) => e.link.sourceId),
      ...link("document_payments", "journal_entry_id = x.entry", (e) => e.link.payment?.table === "document_payments", (e) => e.link.payment?.id),
      ...link("outgoing_payments", "journal_entry_id = x.entry", (e) => e.link.payment?.table === "outgoing_payments", (e) => e.link.payment?.id),
    ]);
  }
  result.built = changed.length;
  return result;
}

const removeEntries = (ids: number[]): Statement[] =>
  ids.length
    ? ["postings WHERE entry_id", "journal_lines WHERE entry_id", "journal_entries WHERE id"].map((t) => ({ sql: `DELETE FROM ${t} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(ids)] }))
    : [];

/** Receipt numbers are unique here; a second booking with the same one becomes "123/2". */
async function numberUniquely(ctx: Ctx, entries: { nr: string }[], replaced: number[]) {
  const taken = new Set(
    (
      await ctx.db.all<{ ref_nr: string }>(
        `SELECT e.ref_nr FROM json_each(?) j JOIN journal_entries e ON e.ref_nr = j.value OR (e.ref_nr > j.value || '/' AND e.ref_nr < j.value || '0') WHERE e.id NOT IN (SELECT value FROM json_each(?))`,
        JSON.stringify([...new Set(entries.map((e) => e.nr))]),
        JSON.stringify(replaced),
      )
    ).map((r) => r.ref_nr),
  );
  for (const e of entries) {
    const base = e.nr;
    for (let n = 2; taken.has(e.nr); n++) e.nr = `${base}/${n}`;
    taken.add(e.nr);
  }
}

/** Books the closing entries of `planYears` and removes bookings the source no longer has. */
export async function finishEntries(ctx: Ctx, boundaries: Boundary[], closed: Set<string>): Promise<{ removed: number; closings: number }> {
  const accounts = await loadAccounts(ctx);
  const clearing = [...accounts.values()].find((a) => a.number === SYSTEM_ACCOUNTS.profitLoss) ?? [...accounts.values()].find(isClearing);
  const gone = await ctx.db.all<{ id: number }>("SELECT id FROM journal_entries WHERE import_key IS NOT NULL AND import_key NOT IN (SELECT group_key FROM import_groups)");
  const statements: Statement[] = removeEntries(gone.map((g) => g.id));
  const due = boundaries.filter((b) => b.closing.length && b.balanced && clearing);
  for (const b of due) {
    const key = `closing:${b.end}`;
    statements.push({
      sql: `INSERT INTO journal_entries (import_key, ref_nr, date, description, type, total, is_locked, created_by, updated_by) VALUES (?, ?, ?, ?, 'closing', ?, 1, ?, ?)`,
      params: [key, `J-${b.end}`, b.end, `Year-end closing ${b.end.slice(0, 4)}`, b.closing.reduce((s, c) => s + Math.abs(c.cents), 0), ctx.actor.name, ctx.actor.name],
    });
    const lines = b.closing.map((c, i) => [i, c.cents > 0 ? c.account : clearing!.id, c.cents > 0 ? clearing!.id : c.account, Math.abs(c.cents)]);
    statements.push({
      sql: `INSERT INTO journal_lines (entry_id, sort, debit_account_id, credit_account_id, amount)
            SELECT e.id, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]') FROM json_each(?) j JOIN journal_entries e ON e.import_key = ?`,
      params: [JSON.stringify(lines), key],
    });
    for (const [side, contra] of [["debit", "credit"], ["credit", "debit"]]) {
      statements.push({
        sql: `INSERT INTO postings (entry_id, line_id, date, account_id, ${side}, contra_account_id) SELECT e.id, l.id, e.date, l.${side}_account_id, l.amount, l.${contra}_account_id FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id WHERE e.import_key = ? ORDER BY l.sort`,
        params: [key],
      });
    }
    if (closed.has(b.end)) statements.push({ sql: "UPDATE business_years SET closing_entry_id = (SELECT id FROM journal_entries WHERE import_key = ?) WHERE end_date = ?", params: [key, b.end] });
  }
  if (statements.length) await ctx.db.batch(statements);
  const total = (await ctx.db.first<{ n: number; cents: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS cents FROM journal_entries WHERE import_key IS NOT NULL"))!;
  await audit(ctx, { action: "import", resource: "journal_entries", summary: `Took over ${total.n} bookings from the previous software`, context: { bookings: total.n, cents: total.cents, closings: due.length } });
  return { removed: gone.length, closings: due.length };
}

// ---------------------------------------------------------------- checking

/**
 * Compares the reports of every year with the source's own rows: balance sheet accounts at the end
 * of the year, income and expenses within it. The two sides are added up independently: there year
 * by year from its opening bookings where it has them, here over the whole history.
 */
export async function reconcile(ctx: Ctx, boundaries: Boundary[]): Promise<Reconciliation> {
  const accounts = await loadAccounts(ctx);
  const years = await ctx.db.all<{ name: string; start_date: string; end_date: string }>("SELECT name, start_date, end_date FROM business_years ORDER BY start_date");
  const clearing = JSON.stringify([...accounts.values()].filter(isClearing).map((a) => a.id));
  const reopened = new Map(boundaries.map((b, i) => [years[i + 1]?.start_date, b.reopened]));
  const out: YearCheck[] = [];
  let since = "0000-00-00";
  // A year closed there without a booking for it: its result belongs to the profit account from then on.
  let implied = new Map<number, number>();
  for (const [i, y] of years.entries()) {
    const before = boundaries[i - 1];
    if (reopened.get(y.start_date)) {
      since = y.start_date;
      implied = new Map();
    } else for (const c of before?.closing ?? []) implied.set(c.account, (implied.get(c.account) ?? 0) + c.cents);
    const [source, here, rows] = await Promise.all([
      ctx.db.all<{ account: number; until: number; within: number }>(
        `SELECT account, SUM(cents) AS until, SUM(CASE WHEN date >= ? THEN cents ELSE 0 END) AS within FROM (
           SELECT date, debit_account_id AS account, exact * 100 AS cents, credit_account_id AS contra FROM import_journal WHERE date BETWEEN ? AND ?
           UNION ALL SELECT date, credit_account_id, exact * -100, debit_account_id FROM import_journal WHERE date BETWEEN ? AND ?)
         WHERE NOT (date = ? AND contra IN (SELECT value FROM json_each(?))) GROUP BY account`,
        y.start_date, since, y.end_date, since, y.end_date, y.end_date, clearing,
      ),
      ctx.db.all<{ account: number; until: number; within: number }>(
        `SELECT p.account_id AS account, SUM(p.debit - p.credit) AS until, SUM(CASE WHEN p.date >= ? AND e.type != 'closing' THEN p.debit - p.credit ELSE 0 END) AS within
           FROM postings p JOIN journal_entries e ON e.id = p.entry_id
          WHERE e.import_key IS NOT NULL AND p.date <= ? AND NOT (e.type = 'closing' AND p.date = ?) GROUP BY p.account_id`,
        y.start_date, y.end_date, y.end_date,
      ),
      ctx.db.value<number>("SELECT COUNT(*) FROM import_journal WHERE date BETWEEN ? AND ? AND ref_class IS NOT ?", y.start_date, y.end_date, VAT_SPLIT),
    ]);
    const s = new Map(source.map((r) => [r.account, r]));
    const h = new Map(here.map((r) => [r.account, r]));
    const check: YearCheck = { name: y.name, from: y.start_date, to: y.end_date, rows: rows ?? 0, accounts: 0, assets: 0, liabilities: 0, profit: 0, differences: [] };
    for (const id of new Set([...s.keys(), ...h.keys(), ...implied.keys()])) {
      const a = accounts.get(id);
      if (!a || isClearing(a)) continue;
      const key = isResult(a) ? "within" : "until";
      const [there, ours] = [Math.round(s.get(id)?.[key] ?? 0) + (key === "until" ? (implied.get(id) ?? 0) : 0), h.get(id)?.[key] ?? 0];
      if (!there && !ours) continue;
      check.accounts++;
      if (a.type === "asset") check.assets += ours;
      else if (isResult(a)) check.profit -= ours;
      else check.liabilities -= ours;
      if (there !== ours) check.differences.push({ number: a.number, name: a.name, source: there, here: ours });
    }
    check.differences.sort((a, b) => a.number.localeCompare(b.number));
    out.push(check);
  }
  const [own, outside, fractions] = await Promise.all([
    ctx.db.value<number>("SELECT COUNT(*) FROM journal_entries WHERE import_key IS NULL"),
    ctx.db.value<number>("SELECT COUNT(*) FROM import_journal i WHERE i.ref_class IS NOT ? AND NOT EXISTS (SELECT 1 FROM business_years y WHERE i.date BETWEEN y.start_date AND y.end_date)", VAT_SPLIT),
    ctx.db.value<number>("SELECT COUNT(*) FROM import_journal WHERE ABS(exact * 100 - cents) > 0.001"),
  ]);
  return { years: out, own: own ?? 0, outside: outside ?? 0, fractions: fractions ?? 0, matches: out.every((y) => !y.differences.length) && !outside };
}
