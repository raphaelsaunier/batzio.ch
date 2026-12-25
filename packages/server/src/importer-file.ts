import { today } from "@batzio/core/format";
import { msg, type Msg } from "@batzio/i18n";
import { SYSTEM_ACCOUNTS } from "@batzio/core/swiss/chart-of-accounts";
import { vatFromGross, vatFromNet } from "@batzio/core/money";
import { accountBalances, resolveTaxSide } from "./accounting";
import { looseDate, looseNumber, readTables, type Cell, type Table } from "./agent/tables";
import { createRecord } from "./crud";
import { assertCan, withProvenance, type Ctx } from "./ctx";
import { AppError } from "./errors";
import { assertSameSource, startFromFile } from "./importer";
import { VAT_SPLIT, vatBook, type SourceRow } from "./importer-ledger";
import type { AccountDifference, ImportProgress } from "./importer-phases";
import { normalize } from "./quick/autopilot";
import { getResource } from "./resources/registry";

/**
 * Moving in with files: every accounting program can export its journal (and mostly its chart of
 * accounts) as CSV or Excel. The columns are recognised by their German, French, Italian or English
 * headings; the rows then go the same way as those of an API import.
 */

export interface UploadedTable {
  name: string;
  type?: string | null;
  bytes: Uint8Array;
}

const COLUMNS: Record<string, string[]> = {
  date: ["datum", "buchungsdatum", "belegdatum", "date", "date comptable", "date de comptabilisation", "data", "data contabile", "booking date", "posting date", "valuta"],
  nr: ["beleg", "beleg nr", "belegnr", "belegnummer", "buchungsnummer", "nr", "no", "piece", "no piece", "n piece", "numero de piece", "justificatif", "documento", "n documento", "giustificativo", "document", "voucher", "voucher no", "reference", "referenz", "doc"],
  debit: ["soll", "sollkonto", "konto soll", "kto soll", "s konto", "debit", "compte debit", "compte au debit", "dare", "conto dare", "debit account", "account debit", "ctdebit"],
  credit: ["haben", "habenkonto", "konto haben", "kto haben", "h konto", "credit", "compte credit", "compte au credit", "avere", "conto avere", "credit account", "account credit", "ctcredit"],
  account: ["konto", "kontonummer", "konto nr", "kontonr", "kto", "compte", "no compte", "numero de compte", "conto", "n conto", "account", "account number", "account no"],
  contra: ["gegenkonto", "contre partie", "contrepartie", "compte contrepartie", "contropartita", "contra account", "offset account"],
  amount: ["betrag", "betrag chf", "montant", "montant chf", "importo", "importo chf", "amount", "amount chf"],
  debit_amount: ["betrag soll", "soll betrag", "soll chf", "montant debit", "debit chf", "importo dare", "dare chf", "debit amount"],
  credit_amount: ["betrag haben", "haben betrag", "haben chf", "montant credit", "credit chf", "importo avere", "avere chf", "credit amount"],
  text: ["text", "buchungstext", "beschreibung", "bezeichnung", "libelle", "texte", "description", "descrizione", "testo", "details", "memo"],
  tax: ["mwst code", "mwst", "steuercode", "steuer code", "code tva", "tva", "codice iva", "iva", "vat code", "tax code", "vat"],
  vat: ["mwst betrag", "steuerbetrag", "montant tva", "importo iva", "vat amount", "tax amount"],
  currency: ["wahrung", "wahrungscode", "monnaie", "devise", "valuta estera", "currency", "whg"],
  rate: ["kurs", "wechselkurs", "cours", "taux de change", "cambio", "exchange rate"],
  foreign: ["betrag fw", "fremdwahrung", "fw betrag", "montant me", "montant monnaie etrangere", "importo valuta", "foreign amount"],
  name: ["bezeichnung", "kontobezeichnung", "kontoname", "name", "libelle", "designation", "nom", "descrizione", "denominazione", "account name", "description"],
  balance: ["saldo", "schlusssaldo", "endsaldo", "saldo chf", "solde", "solde final", "saldo finale", "balance", "closing balance", "betrag", "montant", "importo", "amount"],
};

type Mapping = Partial<Record<string, number>>;

/** Finds the heading row (exports like to start with a title) and which column holds what. */
function locate(table: Table, fields: string[], needs: (m: Mapping) => boolean): { mapping: Mapping; rows: Cell[][] } | null {
  const all: Cell[][] = [table.headers, ...table.rows];
  for (const [at, row] of all.slice(0, 20).entries()) {
    const heads = row.map((c) => normalize(String(c ?? "")));
    const mapping: Mapping = {};
    const taken = new Set<number>();
    for (const exact of [true, false]) {
      for (const field of fields) {
        if (mapping[field] !== undefined) continue;
        const hit = heads.findIndex((h, i) => h && !taken.has(i) && COLUMNS[field].some((w) => (exact ? h === w : w.length > 4 && h.startsWith(`${w} `))));
        if (hit >= 0) {
          mapping[field] = hit;
          taken.add(hit);
        }
      }
    }
    if (needs(mapping)) return { mapping, rows: all.slice(at + 1) };
  }
  return null;
}

const at = (row: Cell[], m: Mapping, field: string): Cell => (m[field] === undefined ? null : (row[m[field]!] ?? null));
const text = (row: Cell[], m: Mapping, field: string) => String(at(row, m, field) ?? "").trim() || null;
const accountNumber = (v: Cell) => String(v ?? "").trim().match(/^\d{3,8}(\.\d+)?(?=\D|$)/)?.[0].replace(/\.0+$/, "") ?? null;

const typeOf = (number: string) =>
  ({ "1": "asset", "2": /^2[89]/.test(number) ? "equity" : "liability", "3": "revenue", "9": "equity" })[number[0]] ??
  (/^(695|700|750|80|81|85)/.test(number) ? "revenue" : "expense");

function tables(file: UploadedTable): Table[] {
  if (file.bytes.byteLength > 15_000_000) throw new AppError("validation", "Files must be smaller than {mb} MB.", undefined, { mb: 15 });
  return readTables(file.bytes, file.name, file.type);
}

/** Creates the accounts that are missing and takes over the names of the others. */
async function takeAccounts(ctx: Ctx, wanted: Map<string, string | null>): Promise<Map<string, number>> {
  const ours = new Map((await ctx.db.all<{ id: number; number: string }>("SELECT id, number FROM accounts")).map((a) => [a.number, a.id]));
  for (const [number, name] of wanted) {
    const id = ours.get(number);
    if (id && name) await ctx.db.run("UPDATE accounts SET name = ? WHERE id = ? AND name != ?", name, id, name);
    if (!id) ours.set(number, Number((await createRecord(ctx, getResource("accounts")!, { number, name: name ?? number, type: typeOf(number) })).id));
  }
  return ours;
}

interface Raw {
  id: string;
  date: string;
  nr: string | null;
  debit: string | null;
  credit: string | null;
  amount: number;
  text: string | null;
  tax: string | null;
  vat: number | null;
  currency: string;
  rate: number;
  foreign: number | null;
  /** Which side of the booking the row was written for. */
  side: "both" | "debit" | "credit";
}

function readJournal(file: UploadedTable, prefix: string, warnings: Msg[]): Raw[] {
  const single = (m: Mapping) => m.date !== undefined && m.debit !== undefined && m.credit !== undefined && m.amount !== undefined;
  const perAccount = (m: Mapping) => m.date !== undefined && m.account !== undefined && (m.amount !== undefined || (m.debit_amount !== undefined && m.credit_amount !== undefined) || (m.debit !== undefined && m.credit !== undefined));
  const fields = ["date", "nr", "contra", "debit_amount", "credit_amount", "debit", "credit", "account", "vat", "foreign", "amount", "tax", "currency", "rate", "text"];
  const found = tables(file).map((t) => locate(t, fields, (m) => single(m) || perAccount(m))).find(Boolean);
  if (!found) throw new AppError("validation", "No journal found in {file}. It needs columns for date, debit account, credit account and amount.", undefined, { file: file.name });
  const { mapping: m, rows } = found;
  // "Soll" and "Haben" are accounts when there is an amount next to them, and amounts when there is an account.
  const byPair = single(m);
  const raw: Raw[] = [];
  let last: { date: string | null; nr: string | null } = { date: null, nr: null };
  for (const [i, row] of rows.entries()) {
    const nr = text(row, m, "nr");
    const own = looseDate(at(row, m, "date"));
    const date = own ?? (nr === null || nr === last.nr ? last.date : null);
    const currency = (text(row, m, "currency") ?? "CHF").toUpperCase();
    const common = {
      id: `${prefix}${i + 1}`,
      nr: nr ?? (own ? null : last.nr),
      text: text(row, m, "text"),
      tax: text(row, m, "tax"),
      vat: looseNumber(at(row, m, "vat")),
      currency: /^[A-Z]{3}$/.test(currency) ? currency : "CHF",
      rate: looseNumber(at(row, m, "rate")) || 1,
      foreign: looseNumber(at(row, m, "foreign")),
    };
    const add = (debit: string | null, credit: string | null, amount: number | null, side: Raw["side"] = "both") => {
      if (!amount || (!debit && !credit)) return;
      if (!date) warnings.push(msg("{file}, row {n}: no date, left out.", { file: file.name, n: i + 1 }));
      else raw.push({ ...common, date, debit, credit, amount, side });
    };
    if (byPair) add(accountNumber(at(row, m, "debit")), accountNumber(at(row, m, "credit")), looseNumber(at(row, m, "amount")));
    else {
      const account = accountNumber(at(row, m, "account"));
      const contra = accountNumber(at(row, m, "contra"));
      const debit = looseNumber(at(row, m, m.debit_amount !== undefined ? "debit_amount" : "debit"));
      const credit = looseNumber(at(row, m, m.credit_amount !== undefined ? "credit_amount" : "credit"));
      const amount = m.debit_amount !== undefined || m.debit !== undefined ? (debit ?? 0) - (credit ?? 0) : looseNumber(at(row, m, "amount"));
      if (account && amount) add(amount > 0 ? account : contra, amount > 0 ? contra : account, Math.abs(amount), amount > 0 ? "debit" : "credit");
    }
    if (date) last = { date, nr: common.nr };
  }
  if (!raw.length) throw new AppError("validation", "The journal in {file} has no bookings.", undefined, { file: file.name });
  // Account sheets show every booking twice, once on each of its accounts.
  const seenFrom = (side: Raw["side"]) => raw.filter((r) => r.side === side).map((r) => [r.date, r.nr, r.debit, r.credit, r.amount].join("|")).sort().join("\n");
  const twice = raw.every((r) => r.side !== "both" && r.debit && r.credit) && seenFrom("debit") === seenFrom("credit");
  return twice ? raw.filter((r) => r.side === "debit") : raw;
}

/**
 * Reads journals (one file or one per year) and a chart of accounts, if there is one, and prepares
 * them for booking. Together they are the whole history: a later upload replaces this one.
 */
export async function importJournalFile(ctx0: Ctx, journals: UploadedTable[], chart?: UploadedTable | null): Promise<ImportProgress> {
  assertCan(ctx0, "settings", "write");
  assertCan(ctx0, "accounting", "write");
  if (!journals.length) throw new AppError("validation", "Choose the journal file.");
  await assertSameSource(ctx0, "file");
  const ctx = withProvenance(ctx0, { import: journals.map((j) => j.name).join(", ").slice(0, 200) });
  const warnings: Msg[] = [];

  const names = new Map<string, string | null>();
  if (chart) {
    const list = tables(chart).map((t) => locate(t, ["account", "nr", "name"], (x) => (x.account !== undefined || x.nr !== undefined) && x.name !== undefined)).find(Boolean);
    if (!list) throw new AppError("validation", "No chart of accounts found in this file. It needs columns for number and name.");
    for (const row of list.rows) {
      const number = accountNumber(at(row, list.mapping, list.mapping.account !== undefined ? "account" : "nr"));
      if (number && number.length >= 4) names.set(number, text(row, list.mapping, "name"));
    }
  }

  const raw = journals.flatMap((file, i) => readJournal(file, `${i + 1}-`, warnings));
  for (const r of raw) for (const n of [r.debit, r.credit]) if (n && !names.has(n)) names.set(n, null);
  const accounts = await takeAccounts(ctx, names);

  // VAT codes by their name, or by the rate in it ("8.1%"), for the side the booking is on.
  const book = await vatBook(ctx);
  const taxes = [...book.taxes.values()];
  const unknown = new Set<string>();
  const taxFor = (r: Raw): number | null => {
    if (!r.tax || r.tax === "0") return null;
    const byCode = taxes.find((t) => normalize(t.code) === normalize(r.tax!));
    if (byCode) return byCode.id;
    const rate = looseNumber(r.tax.match(/\d{1,2}([.,]\d{1,2})?/)?.[0] ?? null);
    const revenue = [r.debit, r.credit].some((n) => n && typeOf(n) === "revenue");
    const investment = [r.debit, r.credit].some((n) => n && /^1[5-7]/.test(n));
    const fits = taxes.filter((t) => rate !== null && Math.abs(t.rate - rate) < 0.001 && t.type === (revenue ? "sales" : "purchase") && !t.is_reverse_charge && (!t.valid_from || t.valid_from <= r.date) && (!t.valid_to || t.valid_to >= r.date));
    const hit = fits.find((t) => revenue || (t.category === "investment") === investment) ?? fits[0];
    if (!hit) unknown.add(r.tax);
    return hit?.id ?? null;
  };

  let loose = 0;
  let previous: Raw | null = null;
  const out: SourceRow[] = raw.map((r) => {
    // Without a receipt number, rows that follow each other with the same date and text belong together.
    if (!r.nr && !(previous && !previous.nr && previous.date === r.date && previous.text === r.text)) loose++;
    previous = r;
    const foreign = r.currency !== "CHF";
    return {
      id: `file:${r.id}`,
      group: r.nr ? `${r.nr}|${r.date}` : `${r.date}|${loose}`,
      refClass: null,
      refNr: r.nr,
      date: r.date,
      debit: r.debit ? accounts.get(r.debit)! : null,
      credit: r.credit ? accounts.get(r.credit)! : null,
      amount: r.amount,
      currency: r.currency,
      rate: foreign ? r.rate : 1,
      foreign: foreign ? (r.foreign ?? r.amount / r.rate) : null,
      description: r.text,
      tax: taxFor(r),
      vat: r.vat === null ? null : Math.abs(r.vat) * Math.sign(r.amount),
    };
  });
  if (unknown.size) warnings.push(msg("Unknown VAT codes: {codes}. These bookings came without a VAT code.", { codes: [...unknown].slice(0, 10).join(", ") }));

  // An amount with a VAT code includes the VAT, unless the booking has rows for the VAT itself.
  const isVat = (id: number | null) => id !== null && (book.byAccount.has(id) || /^(117|220)/.test(book.accounts.get(id)?.number ?? ""));
  const withVat = new Set(out.filter((r) => isVat(r.debit) || isVat(r.credit)).map((r) => r.group));
  const splits: SourceRow[] = [];
  for (const r of out) {
    const tax = r.tax ? book.taxes.get(r.tax) : undefined;
    if (!tax || withVat.has(r.group)) {
      r.vat = null;
      continue;
    }
    const amount = Math.round(r.amount * 100);
    const self = !!tax.is_reverse_charge && !!tax.contra_account_id;
    const vat = !tax.rate || !tax.account_id ? 0 : r.vat !== null && r.vat !== undefined ? Math.round(r.vat * 100) : self ? vatFromNet(amount, tax.rate) : vatFromGross(amount, tax.rate);
    r.vat = vat / 100;
    if (!vat) continue;
    const side = r.debit && r.credit ? resolveTaxSide({ debit_account_id: r.debit, credit_account_id: r.credit }, book.accounts, tax) : r.debit ? "debit" : "credit";
    const from = self ? tax.contra_account_id! : side === "debit" ? r.debit : r.credit;
    splits.push({ id: `${r.id}:vat`, group: r.group, refClass: VAT_SPLIT, date: r.date, debit: side === "debit" ? tax.account_id : from, credit: side === "debit" ? from : tax.account_id, amount: vat / 100 });
  }
  out.push(...splits);

  // Years without a business year here become calendar years.
  const known = await ctx.db.all<{ start_date: string; end_date: string }>("SELECT start_date, end_date FROM business_years");
  const years = [...new Set(out.map((r) => r.date).filter((d) => !known.some((y) => d >= y.start_date && d <= y.end_date)).map((d) => d.slice(0, 4)))].sort();
  return startFromFile(ctx0, out, years.map((y) => ({ start: `${y}-01-01`, end: `${y}-12-31`, closed: false })), warnings);
}

// ---------------------------------------------------------------- comparing with a report

export interface ReportCheck {
  accounts: number;
  differences: AccountDifference[];
}

/** Compares a trial balance or balance sheet exported from the old program with the books here. */
export async function compareReport(ctx: Ctx, file: UploadedTable, date = today()): Promise<ReportCheck> {
  assertCan(ctx, "accounting", "read");
  const found = tables(file)
    .map((t) => locate(t, ["account", "nr", "debit_amount", "credit_amount", "debit", "credit", "balance", "name"], (m) => (m.account ?? m.nr) !== undefined && (m.balance !== undefined || (m.debit ?? m.debit_amount) !== undefined)))
    .find(Boolean);
  if (!found) throw new AppError("validation", "No balances found in this file. It needs columns for account number and balance.");
  const { mapping: m, rows } = found;
  const from = (await ctx.db.value<string>("SELECT start_date FROM business_years WHERE ? BETWEEN start_date AND end_date", date)) ?? `${date.slice(0, 4)}-01-01`;
  const balances = new Map<string, { name: string; cents: number }>();
  for (const b of await accountBalances(ctx, null, date)) if (b.type !== "revenue" && b.type !== "expense") balances.set(b.number, { name: b.name, cents: b.debit - b.credit });
  for (const b of await accountBalances(ctx, from, date, { excludeClosing: true, resultOnly: true })) if (b.type === "revenue" || b.type === "expense") balances.set(b.number, { name: b.name, cents: b.debit - b.credit });

  const theirs = new Map<string, number>();
  for (const row of rows) {
    const number = accountNumber(at(row, m, m.account !== undefined ? "account" : "nr"));
    if (!number || number.length < 4) continue;
    const ours = balances.get(number)?.cents ?? 0;
    const balance = looseNumber(at(row, m, "balance"));
    const cents = Math.round((balance ?? (looseNumber(at(row, m, m.debit_amount !== undefined ? "debit_amount" : "debit")) ?? 0) - (looseNumber(at(row, m, m.credit_amount !== undefined ? "credit_amount" : "credit")) ?? 0)) * 100);
    // Reports show liabilities and income either way round.
    theirs.set(number, balance !== null && cents === -ours ? ours : cents);
  }
  if (!theirs.size) throw new AppError("validation", "No balances found in this file. It needs columns for account number and balance.");
  const differences: AccountDifference[] = [];
  for (const number of new Set([...theirs.keys(), ...balances.keys()])) {
    const ours = balances.get(number);
    const [source, here] = [theirs.get(number) ?? 0, ours?.cents ?? 0];
    if (source === here || number.startsWith("9") || (!theirs.has(number) && number === SYSTEM_ACCOUNTS.annualProfit)) continue;
    differences.push({ number, name: ours?.name ?? "", source, here });
  }
  return { accounts: theirs.size, differences: differences.sort((a, b) => a.number.localeCompare(b.number)) };
}
