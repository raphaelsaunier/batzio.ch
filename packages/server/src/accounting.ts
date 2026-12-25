import { vatFromGross, vatFromNet } from "@batzio/core/money";
import { SYSTEM_ACCOUNTS } from "@batzio/core/swiss/chart-of-accounts";
import { auditStatement, sealAuditLog } from "./audit";
import type { Ctx } from "./ctx";
import type { Statement } from "./db/db";
import { AppError } from "./errors";
import { nextNumber } from "./numbering";
import { getSettings } from "./settings";

export interface AccountRow {
  id: number;
  number: string;
  name: string;
  type: "asset" | "liability" | "equity" | "revenue" | "expense";
  group_id: number | null;
  currency_code?: string | null;
  is_active: number;
  is_system: number;
}

export interface TaxRow {
  id: number;
  code: string;
  name: string;
  rate: number;
  type: "sales" | "purchase";
  category: string;
  account_id: number | null;
  vat_form_digit: string | null;
  is_reverse_charge?: number;
  contra_account_id?: number | null;
  contra_vat_form_digit?: string | null;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: number;
}

export interface EntryLineInput {
  debit_account_id: number;
  credit_account_id: number;
  /** Gross amount in cents (VAT included when a tax is set; net amount for reverse-charge taxes). */
  amount: number;
  tax_id?: number | null;
  /** Exact VAT in cents; when omitted it is derived from the gross amount and tax rate (or net for reverse charge). */
  vat_amount?: number | null;
  tax_side?: "debit" | "credit" | null;
  amount_foreign?: number | null;
  currency_code?: string | null;
  description?: string | null;
  contact_id?: number | null;
}

export interface PostingRow {
  line_index: number;
  account_id: number;
  debit: number;
  credit: number;
  tax_id: number | null;
  tax_role: "base" | "tax" | "reverse_tax" | null;
  description: string | null;
  contra_account_id: number | null;
  currency_code?: string;
  exchange_rate?: number;
  amount_foreign?: number | null;
}

const VAT_ACCOUNT_NUMBERS = new Set<string>([
  SYSTEM_ACCOUNTS.inputVatMaterial,
  SYSTEM_ACCOUNTS.inputVatInvestment,
  SYSTEM_ACCOUNTS.vatPayable,
  SYSTEM_ACCOUNTS.vatSettlement,
]);

const EXCLUDE_CLOSING_ENTRIES_SQL = `SELECT id FROM journal_entries WHERE type = 'closing' OR reversal_of_id IN (SELECT id FROM journal_entries WHERE type = 'closing')`;

// ---------------------------------------------------------------- lookups

export async function loadAccounts(ctx: Ctx): Promise<Map<number, AccountRow>> {
  const rows = await ctx.db.all<AccountRow>("SELECT * FROM accounts");
  return new Map(rows.map((a) => [a.id, a]));
}

export async function loadTaxes(ctx: Ctx): Promise<Map<number, TaxRow>> {
  const rows = await ctx.db.all<TaxRow>("SELECT * FROM taxes");
  return new Map(rows.map((t) => [t.id, t]));
}

/** Account ids by number, for as long as this request's connection lives. */
const accountIds = new WeakMap<Ctx["db"], Map<string, number>>();

export async function accountIdByNumber(ctx: Ctx, number: string): Promise<number> {
  let known = accountIds.get(ctx.db);
  if (!known) accountIds.set(ctx.db, (known = new Map()));
  const hit = known.get(number);
  if (hit) return hit;
  const id = await ctx.db.value<number>("SELECT id FROM accounts WHERE number = ?", number);
  if (!id) throw new AppError("validation", "Account {number} is missing from the chart of accounts.", undefined, { number });
  known.set(number, id);
  return id;
}

export async function systemAccount(ctx: Ctx, key: keyof typeof SYSTEM_ACCOUNTS): Promise<number> {
  return accountIdByNumber(ctx, SYSTEM_ACCOUNTS[key]);
}

/** Historical exchange rate to base currency on or before `date`, falling back to `currencies.rate` and then 1. */
export async function exchangeRateFor(ctx: Ctx, currencyCode: string, date: string): Promise<number> {
  if (!currencyCode) return 1;
  const accounting = await getSettings(ctx, "accounting");
  const base = accounting.base_currency || "CHF";
  if (currencyCode === base) return 1;
  const dated = await ctx.db.value<number>(
    "SELECT rate FROM exchange_rates WHERE currency_code = ? AND date <= ? ORDER BY date DESC LIMIT 1",
    currencyCode,
    date,
  );
  if (dated !== null && dated !== undefined && Number.isFinite(Number(dated)) && Number(dated) > 0) return Number(dated);
  const fallback = await ctx.db.value<number>("SELECT rate FROM currencies WHERE code = ?", currencyCode);
  if (fallback !== null && fallback !== undefined && Number.isFinite(Number(fallback)) && Number(fallback) > 0) return Number(fallback);
  return 1;
}

// --------------------------------------------------------------- postings

export function resolveTaxSide(
  line: Pick<EntryLineInput, "debit_account_id" | "credit_account_id" | "tax_side">,
  accounts: Map<number, AccountRow>,
  tax: TaxRow,
): "debit" | "credit" {
  if (line.tax_side === "debit" || line.tax_side === "credit") return line.tax_side;
  const debitAcc = accounts.get(line.debit_account_id);
  const creditAcc = accounts.get(line.credit_account_id);
  if (tax.type === "sales") {
    return debitAcc?.type === "revenue" && creditAcc?.type !== "revenue" ? "debit" : "credit";
  }
  return creditAcc?.type === "expense" && debitAcc?.type !== "expense" ? "credit" : "debit";
}

/**
 * Turns booking lines (debit account / credit account / amount / tax)
 * into balanced postings, splitting out VAT onto the tax's account:
 *  - sales tax: the revenue side is reduced by the VAT, which is credited to 2200
 *  - input tax: the expense/asset side is reduced by the VAT, which is debited to 1170/1171
 *  - reverse charge (Bezugsteuer): net amount stays on expense/payable, VAT is debited to 1170/1171 and credited to 2200
 * Explicit `tax_side` overrides inference (used for reversals of asset/liability bookings).
 */
export function expandPostings(
  lines: EntryLineInput[],
  accounts: Map<number, AccountRow>,
  taxes: Map<number, TaxRow>,
  opts?: { currency?: string; exchangeRate?: number },
): PostingRow[] {
  const defaultCurrency = opts?.currency ?? "CHF";
  const defaultRate = opts?.exchangeRate ?? 1;
  const out: PostingRow[] = [];
  lines.forEach((line, index) => {
    const amount = Math.round(line.amount);
    const tax = line.tax_id ? taxes.get(line.tax_id) : undefined;
    const description = line.description ?? null;
    const currency_code = line.currency_code ?? defaultCurrency;
    const exchange_rate = defaultRate;
    const amountForeign = line.amount_foreign ?? null;
    const debit = (
      account_id: number,
      value: number,
      contra: number,
      tax_id: number | null = null,
      tax_role: PostingRow["tax_role"] = null,
      foreign: number | null = amountForeign,
    ) =>
      out.push({
        line_index: index,
        account_id,
        debit: value,
        credit: 0,
        tax_id,
        tax_role,
        description,
        contra_account_id: contra,
        currency_code,
        exchange_rate,
        amount_foreign: foreign,
      });
    const credit = (
      account_id: number,
      value: number,
      contra: number,
      tax_id: number | null = null,
      tax_role: PostingRow["tax_role"] = null,
      foreign: number | null = amountForeign,
    ) =>
      out.push({
        line_index: index,
        account_id,
        debit: 0,
        credit: value,
        tax_id,
        tax_role,
        description,
        contra_account_id: contra,
        currency_code,
        exchange_rate,
        amount_foreign: foreign,
      });

    if (!tax) {
      debit(line.debit_account_id, amount, line.credit_account_id);
      credit(line.credit_account_id, amount, line.debit_account_id);
      return;
    }

    const side = resolveTaxSide(line, accounts, tax);

    // Reverse charge / acquisition tax (Bezugsteuer, Art. 45 MWSTG): supplier bills net.
    if (tax.is_reverse_charge === 1 && tax.rate > 0 && tax.account_id && tax.contra_account_id) {
      const vat =
        line.vat_amount !== null && line.vat_amount !== undefined
          ? Math.round(line.vat_amount)
          : vatFromNet(amount, tax.rate);
      if (side === "debit") {
        debit(line.debit_account_id, amount, line.credit_account_id, tax.id, "base", amountForeign);
        credit(line.credit_account_id, amount, line.debit_account_id, null, null, amountForeign);
        if (vat) {
          debit(tax.account_id, vat, tax.contra_account_id, tax.id, "tax", null);
          credit(tax.contra_account_id, vat, tax.account_id, tax.id, "reverse_tax", null);
        }
      } else {
        debit(line.debit_account_id, amount, line.credit_account_id, null, null, amountForeign);
        credit(line.credit_account_id, amount, line.debit_account_id, tax.id, "base", amountForeign);
        if (vat) {
          debit(tax.contra_account_id, vat, tax.account_id, tax.id, "reverse_tax", null);
          credit(tax.account_id, vat, tax.contra_account_id, tax.id, "tax", null);
        }
      }
      return;
    }

    const vat =
      tax.rate > 0 && tax.account_id
        ? line.vat_amount !== null && line.vat_amount !== undefined
          ? Math.round(line.vat_amount)
          : vatFromGross(amount, tax.rate)
        : 0;
    const base = amount - vat;
    const vatForeign = amountForeign !== null && amount > 0 && vat ? Math.round((amountForeign * vat) / amount) : amountForeign !== null ? 0 : null;
    const baseForeign = amountForeign !== null && vatForeign !== null ? amountForeign - vatForeign : null;

    if (side === "credit") {
      debit(line.debit_account_id, amount, line.credit_account_id, null, null, amountForeign);
      credit(line.credit_account_id, base, line.debit_account_id, tax.id, "base", baseForeign);
      if (vat) credit(tax.account_id!, vat, line.debit_account_id, tax.id, "tax", vatForeign);
    } else {
      debit(line.debit_account_id, base, line.credit_account_id, tax.id, "base", baseForeign);
      if (vat) debit(tax.account_id!, vat, line.credit_account_id, tax.id, "tax", vatForeign);
      credit(line.credit_account_id, amount, line.debit_account_id, null, null, amountForeign);
    }
  });
  return out;
}

/**
 * Converting each line of a foreign-currency document on its own can leave the
 * control account (receivables/payables) a Rappen off the converted total. The
 * largest untaxed-side line absorbs the difference, so payments clear it to zero.
 * `target` is the signed amount the control account must be debited with.
 */
export function absorbRounding(lines: EntryLineInput[], controlAccount: number, target: number): EntryLineInput[] {
  const signed = (l: EntryLineInput) => (l.debit_account_id === controlAccount ? l.amount : l.credit_account_id === controlAccount ? -l.amount : 0);
  const diff = target - lines.reduce((sum, l) => sum + signed(l), 0);
  if (!diff || Math.abs(diff) > lines.length) return lines;
  const largest = lines.reduce((best, l) => (Math.abs(signed(l)) > Math.abs(signed(best)) ? l : best), lines[0]);
  return lines.map((l) => (l === largest ? { ...l, amount: l.amount + (signed(l) >= 0 ? diff : -diff) } : l));
}

export async function assertPeriodOpen(ctx: Ctx, date: string, opts?: { checkVat?: boolean }) {
  const closed = await ctx.db.first<{ name: string }>(
    "SELECT name FROM business_years WHERE status = 'closed' AND ? BETWEEN start_date AND end_date",
    date,
  );
  if (closed) throw new AppError("locked", "Fiscal year {year} is closed; nothing can be booked on {date}.", undefined, { year: closed.name, date });
  if (opts?.checkVat) {
    const submitted = await ctx.db.first<{ name: string }>(
      "SELECT name FROM vat_periods WHERE status IN ('submitted', 'closed') AND ? BETWEEN start_date AND end_date",
      date,
    );
    if (submitted) {
      throw new AppError("locked", "VAT period {period} is already submitted; nothing with VAT can be booked on {date}.", undefined, {
        period: submitted.name,
        date,
      });
    }
  }
}

/** Refuses lines that cannot be booked; returns the accounts and VAT codes it looked at. */
export async function validateLines(ctx: Ctx, lines: EntryLineInput[], date: string): Promise<{ accounts: Map<number, AccountRow>; taxes: Map<number, TaxRow> }> {
  if (!lines.length) throw new AppError("validation", "A journal entry needs at least one line.", { lines: "Add a line" });
  const [accounts, taxes] = await Promise.all([loadAccounts(ctx), loadTaxes(ctx)]);
  let touchesVat = false;
  lines.forEach((l, i) => {
    if (!l.debit_account_id || !l.credit_account_id) throw new AppError("validation", "Line {n}: debit and credit accounts are required.", undefined, { n: i + 1 });
    if (l.debit_account_id === l.credit_account_id) throw new AppError("validation", "Line {n}: debit and credit account must differ.", undefined, { n: i + 1 });
    const debitAcc = accounts.get(l.debit_account_id);
    const creditAcc = accounts.get(l.credit_account_id);
    if (!debitAcc || !creditAcc) throw new AppError("validation", "Line {n}: unknown account.", undefined, { n: i + 1 });
    if (debitAcc.is_active === 0 || creditAcc.is_active === 0) throw new AppError("validation", "Line {n}: account is inactive.", undefined, { n: i + 1 });
    if (!Number.isFinite(l.amount) || l.amount <= 0) throw new AppError("validation", "Line {n}: amount must be positive.", undefined, { n: i + 1 });
    if (l.tax_id) {
      const tax = taxes.get(l.tax_id);
      if (!tax) throw new AppError("validation", "Line {n}: unknown VAT code.", undefined, { n: i + 1 });
      if (tax.is_active === 0) throw new AppError("validation", "Line {n}: VAT code {code} is inactive.", undefined, { n: i + 1, code: tax.code });
      if (tax.valid_from && date < tax.valid_from) {
        throw new AppError("validation", "Line {n}: VAT code {code} is not valid before {date}.", undefined, { n: i + 1, code: tax.code, date: tax.valid_from });
      }
      if (tax.valid_to && date > tax.valid_to) {
        throw new AppError("validation", "Line {n}: VAT code {code} expired after {date}.", undefined, { n: i + 1, code: tax.code, date: tax.valid_to });
      }
      touchesVat = true;
    }
    if (VAT_ACCOUNT_NUMBERS.has(debitAcc.number) || VAT_ACCOUNT_NUMBERS.has(creditAcc.number)) {
      touchesVat = true;
    }
  });
  await assertPeriodOpen(ctx, date, { checkVat: touchesVat });
  return { accounts, taxes };
}

function postingInserts(postings: PostingRow[], date: string, entryIdSql: string, lineIdSql: (index: number) => string): Statement[] {
  return postings.map((p) => ({
    sql: `INSERT INTO postings (entry_id, line_id, date, account_id, debit, credit, tax_id, tax_role, description, contra_account_id, currency_code, exchange_rate, amount_foreign)
          VALUES (${entryIdSql}, ${lineIdSql(p.line_index)}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      date,
      p.account_id,
      p.debit,
      p.credit,
      p.tax_id,
      p.tax_role,
      p.description,
      p.contra_account_id,
      p.currency_code ?? "CHF",
      p.exchange_rate ?? 1,
      p.amount_foreign ?? null,
    ],
  }));
}

/** Recomputes the postings of an entry from its lines (atomic). */
export async function rebuildPostings(ctx: Ctx, entryId: number): Promise<void> {
  const entry = await ctx.db.first<{ date: string; currency_code: string; exchange_rate: number }>(
    "SELECT date, currency_code, exchange_rate FROM journal_entries WHERE id = ?",
    entryId,
  );
  if (!entry) return;
  const lines = await ctx.db.all<EntryLineInput & { id: number }>(
    "SELECT * FROM journal_lines WHERE entry_id = ? ORDER BY sort, id",
    entryId,
  );
  const [accounts, taxes] = await Promise.all([loadAccounts(ctx), loadTaxes(ctx)]);
  const postings = expandPostings(lines, accounts, taxes, {
    currency: entry.currency_code || "CHF",
    exchangeRate: entry.exchange_rate || 1,
  });
  const sideUpdates: Statement[] = [];
  for (const l of lines) {
    if (l.tax_id && !l.tax_side) {
      const tax = taxes.get(l.tax_id);
      if (tax) {
        const resolved = resolveTaxSide(l, accounts, tax);
        sideUpdates.push({ sql: "UPDATE journal_lines SET tax_side = ? WHERE id = ?", params: [resolved, l.id] });
      }
    }
  }
  await ctx.db.batch([
    ...sideUpdates,
    { sql: "DELETE FROM postings WHERE entry_id = ?", params: [entryId] },
    ...postingInserts(postings, entry.date, String(entryId), (i) => String(lines[i].id)),
    {
      sql: "UPDATE journal_entries SET total = ? WHERE id = ?",
      params: [lines.reduce((s, l) => s + l.amount, 0), entryId],
    },
  ]);
}

export interface PostEntryInput {
  date: string;
  description: string;
  type: string;
  sourceType?: string | null;
  sourceId?: number | null;
  lines: EntryLineInput[];
  currency?: string;
  exchangeRate?: number;
  locked?: boolean;
  reversalOfId?: number | null;
}

/** Books an automatic (system) journal entry with its lines and postings in one transaction. */
export async function postEntry(ctx: Ctx, input: PostEntryInput): Promise<number> {
  const lines = input.lines.filter((l) => Math.round(l.amount) !== 0);
  const { accounts, taxes } = await validateLines(ctx, lines, input.date);
  const currency = input.currency ?? "CHF";
  const exchangeRate = input.exchangeRate ?? (input.currency ? await exchangeRateFor(ctx, input.currency, input.date) : 1);
  const postings = expandPostings(lines, accounts, taxes, { currency, exchangeRate });
  const refNr = await nextNumber(ctx, "journal", new Date(`${input.date}T12:00:00Z`));
  const entryId = "(SELECT MAX(id) FROM journal_entries)";
  const statements: Statement[] = [
    {
      sql: `INSERT INTO journal_entries (ref_nr, date, description, type, source_type, source_id, currency_code, exchange_rate, total, is_locked, reversal_of_id, created_by, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        refNr,
        input.date,
        input.description,
        input.type,
        input.sourceType ?? null,
        input.sourceId ?? null,
        currency,
        exchangeRate,
        lines.reduce((s, l) => s + Math.round(l.amount), 0),
        input.locked === false ? 0 : 1,
        input.reversalOfId ?? null,
        ctx.actor.name,
        ctx.actor.name,
      ],
    },
  ];
  lines.forEach((l, i) => {
    const tax = l.tax_id ? taxes.get(l.tax_id) : undefined;
    const taxSide = tax ? resolveTaxSide(l, accounts, tax) : null;
    statements.push({
      sql: `INSERT INTO journal_lines (entry_id, sort, debit_account_id, credit_account_id, amount, tax_id, vat_amount, tax_side, description, contact_id)
            VALUES (${entryId}, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        i,
        l.debit_account_id,
        l.credit_account_id,
        Math.round(l.amount),
        l.tax_id ?? null,
        l.vat_amount ?? null,
        taxSide,
        l.description ?? null,
        l.contact_id ?? null,
      ],
    });
    statements.push(
      ...postingInserts(
        postings.filter((p) => p.line_index === i),
        input.date,
        entryId,
        () => "(SELECT MAX(id) FROM journal_lines)",
      ),
    );
  });
  statements.push(
    auditStatement(ctx, {
      action: "post",
      resource: "journal_entries",
      resourceIdSql: "SELECT MAX(id) FROM journal_entries",
      summary: `Booked ${refNr}: ${input.description}`,
    }),
  );
  const results = await ctx.db.batch(statements);
  await sealAuditLog(ctx).catch(() => undefined);
  return results[0].lastRowId;
}

/** Books the mirror image of an entry (used for cancellations). */
export async function reverseEntry(ctx: Ctx, entryId: number, date: string, description?: string): Promise<number> {
  const entry = await ctx.db.first<{
    id: number;
    ref_nr: string;
    description: string;
    type: string;
    source_type: string | null;
    source_id: number | null;
    currency_code: string;
    exchange_rate: number;
  }>("SELECT * FROM journal_entries WHERE id = ?", entryId);
  if (!entry) throw new AppError("not_found", "Journal entry not found.");
  const lines = await ctx.db.all<EntryLineInput & { id: number }>("SELECT * FROM journal_lines WHERE entry_id = ? ORDER BY sort, id", entryId);
  const [accounts, taxes, foreignRows] = await Promise.all([
    loadAccounts(ctx),
    loadTaxes(ctx),
    ctx.db.all<{ line_id: number; amount_foreign: number }>(
      "SELECT line_id, MAX(amount_foreign) AS amount_foreign FROM postings WHERE entry_id = ? AND line_id IS NOT NULL AND amount_foreign IS NOT NULL GROUP BY line_id",
      entryId,
    ),
  ]);
  const foreignByLine = new Map(foreignRows.map((r) => [r.line_id, r.amount_foreign]));
  return postEntry(ctx, {
    date,
    description: description ?? `Reversal of ${entry.ref_nr}: ${entry.description}`,
    type: "reversal",
    sourceType: entry.source_type,
    sourceId: entry.source_id,
    currency: entry.currency_code || "CHF",
    exchangeRate: entry.exchange_rate || 1,
    reversalOfId: entry.id,
    lines: lines.map((l) => {
      let reversedTaxSide: "debit" | "credit" | null = null;
      if (l.tax_id) {
        const tax = taxes.get(l.tax_id);
        if (tax) {
          const origSide = resolveTaxSide(l, accounts, tax);
          reversedTaxSide = origSide === "debit" ? "credit" : "debit";
        }
      }
      return {
        debit_account_id: l.credit_account_id,
        credit_account_id: l.debit_account_id,
        amount: l.amount,
        tax_id: l.tax_id ?? null,
        vat_amount: l.vat_amount ?? null,
        tax_side: reversedTaxSide,
        amount_foreign: foreignByLine.get(l.id) ?? null,
        description: l.description ?? null,
        contact_id: l.contact_id ?? null,
      };
    }),
  });
}

// ---------------------------------------------------------------- reports

export interface AccountBalance {
  id: number;
  number: string;
  name: string;
  type: AccountRow["type"];
  group_id: number | null;
  opening: number;
  debit: number;
  credit: number;
  /** Natural-sign balance: positive for normal balances (assets/expenses debit, others credit). */
  balance: number;
}

const debitNormal = (type: string) => type === "asset" || type === "expense";

function shiftDateYear(date: string, deltaYears: number): string {
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  const targetYear = y + deltaYears;
  const maxDay = new Date(Date.UTC(targetYear, m, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(Math.min(d, maxDay)).padStart(2, "0")}`;
}

/**
 * Balances per account for a period. Balance sheet accounts include their
 * opening balance (all postings before `from`, plus `opening` entries dated on `from`);
 * P&L accounts only the period.
 */
export async function accountBalances(
  ctx: Ctx,
  from: string | null,
  to: string,
  opts: { excludeClosing?: boolean; resultOnly?: boolean } = {},
): Promise<AccountBalance[]> {
  // Revenue and expenses only ever count within the period, so nothing earlier has to be read.
  const resultOnly = opts.resultOnly && from !== null;
  const closingFilter = opts.excludeClosing ? `AND p.entry_id NOT IN (${EXCLUDE_CLOSING_ENTRIES_SQL})` : "";
  const rows = await ctx.db.all<{
    id: number;
    number: string;
    name: string;
    type: AccountRow["type"];
    group_id: number | null;
    pre_debit: number | null;
    pre_credit: number | null;
    debit: number | null;
    credit: number | null;
  }>(
    `SELECT a.id, a.number, a.name, a.type, a.group_id,
       SUM(CASE WHEN ? IS NOT NULL AND (p.date < ? OR (p.date = ? AND e.type = 'opening')) THEN p.debit ELSE 0 END) AS pre_debit,
       SUM(CASE WHEN ? IS NOT NULL AND (p.date < ? OR (p.date = ? AND e.type = 'opening')) THEN p.credit ELSE 0 END) AS pre_credit,
       SUM(CASE WHEN (? IS NULL OR p.date > ? OR (p.date = ? AND COALESCE(e.type, '') != 'opening')) AND p.date <= ? THEN p.debit ELSE 0 END) AS debit,
       SUM(CASE WHEN (? IS NULL OR p.date > ? OR (p.date = ? AND COALESCE(e.type, '') != 'opening')) AND p.date <= ? THEN p.credit ELSE 0 END) AS credit
     FROM accounts a
     LEFT JOIN postings p ON p.account_id = a.id AND p.date <= ? ${resultOnly ? "AND p.date >= ?" : ""} ${closingFilter}
     LEFT JOIN journal_entries e ON e.id = p.entry_id
     ${resultOnly ? "WHERE a.type IN ('revenue', 'expense')" : ""}
     GROUP BY a.id ORDER BY a.number`,
    from, from, from, from, from, from, from, from, from, to, from, from, from, to, to, ...(resultOnly ? [from] : []),
  );
  return rows.map((r) => {
    const sign = debitNormal(r.type) ? 1 : -1;
    const isBalanceSheet = r.type === "asset" || r.type === "liability" || r.type === "equity";
    const opening = isBalanceSheet ? sign * ((r.pre_debit ?? 0) - (r.pre_credit ?? 0)) || 0 : 0;
    const debit = r.debit ?? 0;
    const credit = r.credit ?? 0;
    return {
      id: r.id,
      number: r.number,
      name: r.name,
      type: r.type,
      group_id: r.group_id,
      opening,
      debit,
      credit,
      balance: opening + sign * (debit - credit) || 0,
    };
  });
}

export interface ReportLine {
  label: string;
  number?: string;
  amount: number;
  priorAmount?: number | null;
  level: 0 | 1 | 2;
  kind: "group" | "account" | "total" | "result";
  accountId?: number;
}

export interface Report {
  title: string;
  period: { from: string | null; to: string };
  priorDate?: string;
  priorPeriod?: { from: string | null; to: string };
  currency?: string;
  provisionalCount?: number;
  sections: { title: string; lines: ReportLine[]; total: number; priorTotal?: number | null }[];
  result?: { label: string; amount: number; priorAmount?: number | null };
  balanced?: boolean;
}

export async function balanceSheet(ctx: Ctx, date: string, opts?: { compare?: boolean }): Promise<Report> {
  const priorDate = shiftDateYear(date, -1);
  const [balances, groups, provisionalCount, accounting, hasPriorPosting] = await Promise.all([
    accountBalances(ctx, null, date),
    ctx.db.all<{ id: number; number: string; name: string; parent_id: number | null }>(
      "SELECT id, number, name, parent_id FROM account_groups ORDER BY number",
    ),
    ctx.db.value<number>("SELECT COUNT(*) FROM journal_entries WHERE is_locked = 0 AND date <= ?", date),
    getSettings(ctx, "accounting"),
    opts?.compare === false
      ? Promise.resolve(0)
      : opts?.compare === true
        ? Promise.resolve(1)
        : ctx.db.value<number>("SELECT 1 FROM postings WHERE date <= ? LIMIT 1", priorDate),
  ]);
  const hasPrior = Boolean(hasPriorPosting);
  const priorBalances = hasPrior ? await accountBalances(ctx, null, priorDate) : [];
  const priorById = new Map(priorBalances.map((b) => [b.id, b.balance]));

  const byId = new Map(groups.map((g) => [g.id, g]));
  /** Class (2-digit) and group (3-digit) an account belongs to, following the group tree. */
  const lineage = (a: AccountBalance) => {
    let g = a.group_id ? byId.get(a.group_id) : undefined;
    const chain: { number: string; name: string }[] = [];
    while (g) {
      chain.unshift({ number: g.number, name: g.name });
      g = g.parent_id ? byId.get(g.parent_id) : undefined;
    }
    const cls = chain.find((c) => c.number.length === 2) ?? { number: a.number.slice(0, 2), name: a.number.slice(0, 2) };
    const grp = chain.find((c) => c.number.length === 3) ?? cls;
    return { cls, grp };
  };

  // Unclosed P&L becomes the current-year result inside equity.
  const profit =
    balances.filter((b) => b.type === "revenue").reduce((s, b) => s + b.balance, 0) -
    balances.filter((b) => b.type === "expense").reduce((s, b) => s + b.balance, 0);
  const priorProfit = hasPrior
    ? priorBalances.filter((b) => b.type === "revenue").reduce((s, b) => s + b.balance, 0) -
      priorBalances.filter((b) => b.type === "expense").reduce((s, b) => s + b.balance, 0)
    : 0;

  const section = (title: string, filter: (b: AccountBalance) => boolean, extra: ReportLine[] = []) => {
    const lines: ReportLine[] = [];
    const accounts = balances
      .filter((b) => filter(b) && (b.balance !== 0 || (hasPrior && (priorById.get(b.id) ?? 0) !== 0)))
      .sort((a, b) => a.number.localeCompare(b.number));
    const classes = new Map<string, { name: string; groups: Map<string, { name: string; accounts: AccountBalance[] }> }>();
    for (const a of accounts) {
      const { cls, grp } = lineage(a);
      const c = classes.get(cls.number) ?? { name: cls.name, groups: new Map() };
      const g = c.groups.get(grp.number) ?? { name: grp.name, accounts: [] };
      g.accounts.push(a);
      c.groups.set(grp.number, g);
      classes.set(cls.number, c);
    }
    for (const [clsNumber, c] of [...classes.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const clsAccounts = [...c.groups.values()].flatMap((g) => g.accounts);
      const clsSum = clsAccounts.reduce((s, a) => s + a.balance, 0);
      const clsPriorSum = hasPrior ? clsAccounts.reduce((s, a) => s + (priorById.get(a.id) ?? 0), 0) : undefined;
      lines.push({
        label: c.name,
        number: clsNumber,
        amount: clsSum,
        ...(hasPrior ? { priorAmount: clsPriorSum } : {}),
        level: 0,
        kind: "group",
      });
      for (const [grpNumber, g] of [...c.groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        if (grpNumber !== clsNumber && c.groups.size > 1) {
          lines.push({
            label: g.name,
            number: grpNumber,
            amount: g.accounts.reduce((s, a) => s + a.balance, 0),
            ...(hasPrior ? { priorAmount: g.accounts.reduce((s, a) => s + (priorById.get(a.id) ?? 0), 0) } : {}),
            level: 1,
            kind: "group",
          });
        }
        for (const a of g.accounts) {
          lines.push({
            label: a.name,
            number: a.number,
            amount: a.balance,
            ...(hasPrior ? { priorAmount: priorById.get(a.id) ?? 0 } : {}),
            level: 2,
            kind: "account",
            accountId: a.id,
          });
        }
      }
    }
    lines.push(...extra);
    const leafLines = lines.filter((l) => l.kind === "account" || l.kind === "result");
    const total = leafLines.reduce((s, l) => s + l.amount, 0);
    const priorTotal = hasPrior ? leafLines.reduce((s, l) => s + (l.priorAmount ?? 0), 0) : undefined;
    lines.push({
      label: `Total ${title.toLowerCase()}`,
      amount: total,
      ...(hasPrior ? { priorAmount: priorTotal } : {}),
      level: 0,
      kind: "total",
    });
    return { title, lines, total, ...(hasPrior ? { priorTotal } : {}) };
  };

  const assets = section("Assets", (b) => b.type === "asset");
  const liabilities = section("Liabilities", (b) => b.type === "liability");
  const equityExtra: ReportLine[] =
    profit !== 0 || (hasPrior && priorProfit !== 0)
      ? [{ label: "Profit / loss of the current period", amount: profit, ...(hasPrior ? { priorAmount: priorProfit } : {}), level: 2, kind: "result" }]
      : [];
  // Exclude Class 9 closing/opening accounts (9100/9200) from Equity so unbalanced clearing accounts are never hidden.
  const equity = section("Equity", (b) => b.type === "equity" && !b.number.startsWith("9"), equityExtra);
  const class9Unbalanced = balances.some((b) => b.number.startsWith("9") && b.balance !== 0);
  const passive = liabilities.total + equity.total;
  const priorPassive = hasPrior ? (liabilities.priorTotal ?? 0) + (equity.priorTotal ?? 0) : undefined;
  return {
    title: "Balance sheet",
    period: { from: null, to: date },
    ...(hasPrior ? { priorDate } : {}),
    currency: accounting.base_currency || "CHF",
    provisionalCount: Number(provisionalCount ?? 0),
    sections: [assets, liabilities, equity],
    result: { label: "Total liabilities and equity", amount: passive, ...(hasPrior ? { priorAmount: priorPassive } : {}) },
    balanced: !class9Unbalanced && assets.total === passive,
  };
}

/** Normalizes any P&L account number (4-digit, 5-digit, alphanumeric) into [3000, 9000) so no account is ever dropped. */
function classifyPlAccount(b: AccountBalance): number {
  const digits = b.number.replace(/\D/g, "");
  if (digits.length > 0) {
    const code = Number(digits.slice(0, 4).padEnd(4, "0"));
    if (code >= 3000 && code < 9000) return code;
  }
  return b.type === "revenue" ? 3600 : 6700;
}

/** Staged Swiss income statement (gross profit I/II, EBITDA, EBIT, EBT, net profit). */
export async function incomeStatement(ctx: Ctx, from: string, to: string, opts?: { compare?: boolean }): Promise<Report> {
  const priorFrom = shiftDateYear(from, -1);
  const priorTo = shiftDateYear(to, -1);
  const [allBalances, provisionalCount, accounting, hasPriorPosting] = await Promise.all([
    accountBalances(ctx, from, to, { excludeClosing: true, resultOnly: true }),
    ctx.db.value<number>("SELECT COUNT(*) FROM journal_entries WHERE is_locked = 0 AND date BETWEEN ? AND ?", from, to),
    getSettings(ctx, "accounting"),
    opts?.compare === false
      ? Promise.resolve(0)
      : opts?.compare === true
        ? Promise.resolve(1)
        : ctx.db.value<number>("SELECT 1 FROM postings WHERE date BETWEEN ? AND ? LIMIT 1", priorFrom, priorTo),
  ]);
  const balances = allBalances.filter((b) => b.type === "revenue" || b.type === "expense");
  const hasPrior = Boolean(hasPriorPosting);
  const priorBalances = hasPrior
    ? (await accountBalances(ctx, priorFrom, priorTo, { excludeClosing: true, resultOnly: true })).filter((b) => b.type === "revenue" || b.type === "expense")
    : [];
  const priorById = new Map(priorBalances.map((b) => [b.id, b]));
  const n = classifyPlAccount;
  const signed = (b: AccountBalance) => (b.type === "revenue" ? b.balance : -b.balance);

  const stages: { title: string; filter: (b: AccountBalance) => boolean; result: string }[] = [
    { title: "Operating revenue", filter: (b) => n(b) >= 3000 && n(b) < 4000, result: "Net revenue" },
    { title: "Cost of materials, goods and services", filter: (b) => n(b) >= 4000 && n(b) < 5000, result: "Gross profit I" },
    { title: "Personnel expenses", filter: (b) => n(b) >= 5000 && n(b) < 6000, result: "Gross profit II" },
    { title: "Other operating expenses", filter: (b) => n(b) >= 6000 && n(b) < 6800, result: "EBITDA" },
    { title: "Depreciation and impairment", filter: (b) => n(b) >= 6800 && n(b) < 6900, result: "EBIT (operating result)" },
    { title: "Financial result", filter: (b) => n(b) >= 6900 && n(b) < 7000, result: "Operating result after financial result" },
    { title: "Ancillary operating result", filter: (b) => n(b) >= 7000 && n(b) < 8000, result: "Operating result incl. ancillary activities" },
    { title: "Non-operating and extraordinary result", filter: (b) => n(b) >= 8000 && n(b) < 8900, result: "Profit before taxes (EBT)" },
    { title: "Direct taxes", filter: (b) => n(b) >= 8900 && n(b) < 9000, result: "Net profit / loss" },
  ];

  let running = 0;
  let priorRunning = 0;
  const sections: Report["sections"] = [];
  for (const stage of stages) {
    const accounts = balances.filter((b) => {
      if (!stage.filter(b)) return false;
      if (b.debit || b.credit) return true;
      if (hasPrior) {
        const p = priorById.get(b.id);
        return Boolean(p && (p.debit || p.credit));
      }
      return false;
    });
    const total = accounts.reduce((s, b) => s + signed(b), 0);
    const priorTotal = hasPrior
      ? accounts.reduce((s, b) => {
          const p = priorById.get(b.id);
          return s + (p ? signed(p) : 0);
        }, 0)
      : 0;
    running += total;
    priorRunning += priorTotal;
    if (!accounts.length && stage.title !== "Operating revenue") {
      continue;
    }
    sections.push({
      title: stage.title,
      lines: [
        ...accounts.map((a) => {
          const p = priorById.get(a.id);
          return {
            label: a.name,
            number: a.number,
            amount: signed(a),
            ...(hasPrior ? { priorAmount: p ? signed(p) : 0 } : {}),
            level: 1 as const,
            kind: "account" as const,
            accountId: a.id,
          };
        }),
        {
          label: stage.result,
          amount: running,
          ...(hasPrior ? { priorAmount: priorRunning } : {}),
          level: 0,
          kind: "result",
        },
      ],
      total,
      ...(hasPrior ? { priorTotal } : {}),
    });
  }
  return {
    title: "Income statement",
    period: { from, to },
    ...(hasPrior ? { priorPeriod: { from: priorFrom, to: priorTo } } : {}),
    currency: accounting.base_currency || "CHF",
    provisionalCount: Number(provisionalCount ?? 0),
    sections,
    result: { label: "Net profit / loss", amount: running, ...(hasPrior ? { priorAmount: priorRunning } : {}) },
  };
}

export async function trialBalance(ctx: Ctx, from: string, to: string) {
  const balances = await accountBalances(ctx, from, to);
  const rows = balances.filter((b) => b.opening || b.debit || b.credit);
  return {
    period: { from, to },
    rows,
    totals: {
      debit: rows.reduce((s, r) => s + r.debit, 0),
      credit: rows.reduce((s, r) => s + r.credit, 0),
    },
  };
}

export interface LedgerRow {
  posting_id: number;
  entry_id: number;
  date: string;
  ref_nr: string | null;
  description: string | null;
  contra: string | null;
  debit: number;
  credit: number;
  balance: number;
  tax_code: string | null;
}

export async function accountLedger(ctx: Ctx, accountId: number, from: string, to: string) {
  const account = await ctx.db.first<AccountRow>("SELECT * FROM accounts WHERE id = ?", accountId);
  if (!account) throw new AppError("not_found", "Account not found.");
  const sign = debitNormal(account.type) ? 1 : -1;
  const isBalanceSheet = !["revenue", "expense"].includes(account.type);

  let opening = 0;
  if (isBalanceSheet) {
    const pre = await ctx.db.first<{ d: number | null; c: number | null }>(
      `SELECT SUM(p.debit) AS d, SUM(p.credit) AS c
       FROM postings p
       JOIN journal_entries e ON e.id = p.entry_id
       WHERE p.account_id = ? AND (p.date < ? OR (p.date = ? AND e.type = 'opening'))`,
      accountId,
      from,
      from,
    );
    opening = pre ? sign * ((pre.d ?? 0) - (pre.c ?? 0)) || 0 : 0;
  } else {
    const year = await ctx.db.first<{ start_date: string }>(
      "SELECT start_date FROM business_years WHERE ? BETWEEN start_date AND end_date ORDER BY start_date DESC LIMIT 1",
      from,
    );
    if (year && from > year.start_date) {
      const pre = await ctx.db.first<{ d: number | null; c: number | null }>(
        `SELECT SUM(p.debit) AS d, SUM(p.credit) AS c
         FROM postings p
         JOIN journal_entries e ON e.id = p.entry_id
         WHERE p.account_id = ? AND p.date >= ? AND p.date < ? AND p.entry_id NOT IN (${EXCLUDE_CLOSING_ENTRIES_SQL})`,
        accountId,
        year.start_date,
        from,
      );
      opening = pre ? sign * ((pre.d ?? 0) - (pre.c ?? 0)) || 0 : 0;
    }
  }

  const rows = isBalanceSheet
    ? await ctx.db.all<Omit<LedgerRow, "balance">>(
        `SELECT p.id AS posting_id, p.entry_id, p.date, e.ref_nr,
                COALESCE(p.description, e.description) AS description,
                ca.number || ' ' || ca.name AS contra, p.debit, p.credit, t.code AS tax_code
         FROM postings p
         JOIN journal_entries e ON e.id = p.entry_id
         LEFT JOIN accounts ca ON ca.id = p.contra_account_id
         LEFT JOIN taxes t ON t.id = p.tax_id
         WHERE p.account_id = ? AND p.date BETWEEN ? AND ? AND NOT (p.date = ? AND e.type = 'opening')
         ORDER BY p.date, p.entry_id, p.id`,
        accountId,
        from,
        to,
        from,
      )
    : await ctx.db.all<Omit<LedgerRow, "balance">>(
        `SELECT p.id AS posting_id, p.entry_id, p.date, e.ref_nr,
                COALESCE(p.description, e.description) AS description,
                ca.number || ' ' || ca.name AS contra, p.debit, p.credit, t.code AS tax_code
         FROM postings p
         JOIN journal_entries e ON e.id = p.entry_id
         LEFT JOIN accounts ca ON ca.id = p.contra_account_id
         LEFT JOIN taxes t ON t.id = p.tax_id
         WHERE p.account_id = ? AND p.date BETWEEN ? AND ?
         ORDER BY p.date, p.entry_id, p.id`,
        accountId,
        from,
        to,
      );
  let balance = opening;
  const out: LedgerRow[] = rows.map((r) => {
    balance = balance + sign * (r.debit - r.credit) || 0;
    return { ...r, balance };
  });
  return {
    account,
    period: { from, to },
    opening,
    rows: out,
    closing: balance,
    totals: { debit: rows.reduce((s, r) => s + r.debit, 0), credit: rows.reduce((s, r) => s + r.credit, 0) },
  };
}

export interface VatReportLine {
  tax_id: number;
  code: string;
  name: string;
  rate: number;
  type: "sales" | "purchase";
  digit: string | null;
  contra_digit?: string | null;
  is_reverse_charge?: boolean;
  base: number;
  tax: number;
  reverse_tax?: number;
}

interface RawVatRow {
  tax_id: number;
  code: string;
  name: string;
  rate: number;
  type: "sales" | "purchase";
  digit: string | null;
  is_reverse_charge: number;
  contra_digit: string | null;
  base_credit: number | null;
  base_debit: number | null;
  tax_credit: number | null;
  tax_debit: number | null;
  rev_tax_credit: number | null;
  rev_tax_debit: number | null;
}

async function queryVatRowsAgreed(ctx: Ctx, from: string, to: string): Promise<RawVatRow[]> {
  return ctx.db.all<RawVatRow>(
    `SELECT t.id AS tax_id, t.code, t.name, t.rate, t.type, t.vat_form_digit AS digit,
       COALESCE(t.is_reverse_charge, 0) AS is_reverse_charge,
       t.contra_vat_form_digit AS contra_digit,
       SUM(CASE WHEN p.tax_role = 'base' THEN p.credit ELSE 0 END) AS base_credit,
       SUM(CASE WHEN p.tax_role = 'base' THEN p.debit ELSE 0 END) AS base_debit,
       SUM(CASE WHEN p.tax_role = 'tax' THEN p.credit ELSE 0 END) AS tax_credit,
       SUM(CASE WHEN p.tax_role = 'tax' THEN p.debit ELSE 0 END) AS tax_debit,
       SUM(CASE WHEN p.tax_role = 'reverse_tax' THEN p.credit ELSE 0 END) AS rev_tax_credit,
       SUM(CASE WHEN p.tax_role = 'reverse_tax' THEN p.debit ELSE 0 END) AS rev_tax_debit
     FROM postings p JOIN taxes t ON t.id = p.tax_id
     WHERE p.date BETWEEN ? AND ?
     GROUP BY t.id ORDER BY t.type DESC, t.code`,
    from,
    to,
  );
}

async function queryVatRowsCollected(ctx: Ctx, from: string, to: string): Promise<RawVatRow[]> {
  // Direct (non-document, non-bill) postings are recognized by posting date.
  const direct = await ctx.db.all<RawVatRow>(
    `SELECT t.id AS tax_id, t.code, t.name, t.rate, t.type, t.vat_form_digit AS digit,
       COALESCE(t.is_reverse_charge, 0) AS is_reverse_charge,
       t.contra_vat_form_digit AS contra_digit,
       SUM(CASE WHEN p.tax_role = 'base' THEN p.credit ELSE 0 END) AS base_credit,
       SUM(CASE WHEN p.tax_role = 'base' THEN p.debit ELSE 0 END) AS base_debit,
       SUM(CASE WHEN p.tax_role = 'tax' THEN p.credit ELSE 0 END) AS tax_credit,
       SUM(CASE WHEN p.tax_role = 'tax' THEN p.debit ELSE 0 END) AS tax_debit,
       SUM(CASE WHEN p.tax_role = 'reverse_tax' THEN p.credit ELSE 0 END) AS rev_tax_credit,
       SUM(CASE WHEN p.tax_role = 'reverse_tax' THEN p.debit ELSE 0 END) AS rev_tax_debit
     FROM postings p
     JOIN journal_entries e ON e.id = p.entry_id
     JOIN taxes t ON t.id = p.tax_id
     WHERE p.date BETWEEN ? AND ? AND (e.source_type IS NULL OR e.source_type NOT IN ('document', 'bill'))
     GROUP BY t.id`,
    from,
    to,
  );

  // Documents and bills count as far as they were really paid (discounts and write-offs are no
  // consideration). Working with cumulated shares keeps the periods adding up to the Rappen.
  type PaidRow = RawVatRow & { paid_before: number; paid_until: number; total: number };
  const vatColumns = `t.id AS tax_id, t.code, t.name, t.rate, t.type, t.vat_form_digit AS digit,
       COALESCE(t.is_reverse_charge, 0) AS is_reverse_charge,
       t.contra_vat_form_digit AS contra_digit,
       SUM(CASE WHEN p.tax_role = 'base' THEN p.credit ELSE 0 END) AS base_credit,
       SUM(CASE WHEN p.tax_role = 'base' THEN p.debit ELSE 0 END) AS base_debit,
       SUM(CASE WHEN p.tax_role = 'tax' THEN p.credit ELSE 0 END) AS tax_credit,
       SUM(CASE WHEN p.tax_role = 'tax' THEN p.debit ELSE 0 END) AS tax_debit,
       SUM(CASE WHEN p.tax_role = 'reverse_tax' THEN p.credit ELSE 0 END) AS rev_tax_credit,
       SUM(CASE WHEN p.tax_role = 'reverse_tax' THEN p.debit ELSE 0 END) AS rev_tax_debit`;
  const [documents, bills] = await Promise.all([
    ctx.db.all<PaidRow>(
      `WITH paid AS (
         SELECT document_id AS id,
           SUM(CASE WHEN date < ? THEN amount ELSE 0 END) AS paid_before, SUM(amount) AS paid_until
         FROM document_payments
         WHERE date <= ? AND is_cash_discount = 0 AND is_write_off = 0
         GROUP BY document_id HAVING MAX(date) >= ?
       )
       SELECT paid.paid_before, paid.paid_until,
         d.total - COALESCE((SELECT SUM(r.fee) FROM reminders r WHERE r.document_id = d.id AND r.status = 'sent'), 0) AS total,
         ${vatColumns}
       FROM paid JOIN documents d ON d.id = paid.id
       JOIN postings p ON p.entry_id = d.journal_entry_id
       JOIN taxes t ON t.id = p.tax_id
       WHERE d.total != 0
       GROUP BY d.id, t.id`,
      from,
      to,
      from,
    ),
    ctx.db.all<PaidRow>(
      `WITH paid AS (
         SELECT bill_id AS id,
           SUM(CASE WHEN paid_at < ? THEN amount ELSE 0 END) AS paid_before, SUM(amount) AS paid_until
         FROM outgoing_payments
         WHERE status = 'paid' AND bill_id IS NOT NULL AND paid_at <= ?
         GROUP BY bill_id HAVING MAX(paid_at) >= ?
       )
       SELECT paid.paid_before, paid.paid_until, b.total, ${vatColumns}
       FROM paid JOIN bills b ON b.id = paid.id
       JOIN postings p ON p.entry_id = b.journal_entry_id
       JOIN taxes t ON t.id = p.tax_id
       WHERE b.total != 0
       GROUP BY b.id, t.id`,
      from,
      to,
      from,
    ),
  ]);

  const AMOUNTS = ["base_credit", "base_debit", "tax_credit", "tax_debit", "rev_tax_credit", "rev_tax_debit"] as const;
  const byTax = new Map<number, RawVatRow>();
  const addRow = (r: RawVatRow, share: (amount: number) => number) => {
    const sum = byTax.get(r.tax_id) ?? { ...r, base_credit: 0, base_debit: 0, tax_credit: 0, tax_debit: 0, rev_tax_credit: 0, rev_tax_debit: 0 };
    for (const key of AMOUNTS) sum[key] = (sum[key] ?? 0) + share(r[key] ?? 0);
    byTax.set(r.tax_id, sum);
  };
  for (const r of direct) addRow(r, (amount) => amount);
  for (const r of [...documents, ...bills]) {
    const part = (paid: number, amount: number) => Math.round(amount * Math.min(1, paid / (r.total || 1)));
    addRow(r, (amount) => part(r.paid_until, amount) - part(r.paid_before, amount));
  }

  return [...byTax.values()].sort((a, b) => b.type.localeCompare(a.type) || a.code.localeCompare(b.code));
}

/** The VAT rules that applied in the year of a date: earlier years may have used another method. */
export async function vatRules(ctx: Ctx, date: string) {
  const [settings, year] = await Promise.all([
    getSettings(ctx, "accounting"),
    ctx.db.first<{ vat_accounting_method: string; vat_accounting_type: string; net_tax_rate_1: number | null; net_tax_rate_2: number | null }>(
      "SELECT * FROM calendar_years WHERE year = ?",
      Number(date.slice(0, 4)),
    ),
  ]);
  if (!year) return settings;
  return {
    ...settings,
    vat_method: year.vat_accounting_method === "effective" ? ("effective" as const) : ("net_tax_rate" as const),
    vat_accounting_type: year.vat_accounting_type === "collected" ? ("collected" as const) : ("agreed" as const),
    vat_net_tax_rate_1: year.net_tax_rate_1 ?? settings.vat_net_tax_rate_1,
    vat_net_tax_rate_2: year.net_tax_rate_2 ?? settings.vat_net_tax_rate_2,
  };
}

/** VAT return figures (effective or net tax rate / Saldosteuersatz) for a period, by tax code and ESTV form digit. */
export async function vatReport(ctx: Ctx, from: string, to: string) {
  const accounting = await vatRules(ctx, to);
  const [rows, glRevenueRaw] = await Promise.all([
    accounting.vat_accounting_type === "collected" ? queryVatRowsCollected(ctx, from, to) : queryVatRowsAgreed(ctx, from, to),
    ctx.db.value<number>(
      `SELECT COALESCE(SUM(p.credit - p.debit), 0)
       FROM postings p
       JOIN accounts a ON a.id = p.account_id
       WHERE a.number LIKE '3%' AND p.date BETWEEN ? AND ? AND p.entry_id NOT IN (${EXCLUDE_CLOSING_ENTRIES_SQL})`,
      from,
      to,
    ),
  ]);

  const lines: VatReportLine[] = rows.map((r) => {
    const salesSign = r.type === "sales" ? 1 : -1;
    const isReverseCharge = r.is_reverse_charge === 1;
    const reverseTax = (r.rev_tax_credit ?? 0) - (r.rev_tax_debit ?? 0);
    return {
      tax_id: r.tax_id,
      code: r.code,
      name: r.name,
      rate: r.rate,
      type: r.type,
      digit: r.digit,
      contra_digit: r.contra_digit,
      is_reverse_charge: isReverseCharge,
      base: salesSign * ((r.base_credit ?? 0) - (r.base_debit ?? 0)) || 0,
      tax: salesSign * ((r.tax_credit ?? 0) - (r.tax_debit ?? 0)) || 0,
      reverse_tax: reverseTax || 0,
    };
  });

  const sales = lines.filter((l) => l.type === "sales");
  const purchases = lines.filter((l) => l.type === "purchase");
  const isNetTaxRate = accounting.vat_method === "net_tax_rate";
  const byDigit = (d: string, key: "base" | "tax") => lines.filter((l) => l.digit === d).reduce((s, l) => s + l[key], 0);
  // The effective method declares turnover net of VAT, the net tax rate method including VAT.
  const turnover = (l: VatReportLine) => (isNetTaxRate ? l.base + l.tax : l.base);
  const turnoverOf = (d: string) => sales.filter((l) => l.digit === d).reduce((s, l) => s + turnover(l), 0);

  const taxableSales = sales.filter((l) => l.digit !== "900" && l.digit !== "910");
  const digit200 = taxableSales.reduce((s, l) => s + turnover(l), 0);
  const digit205 = sales.filter((l) => l.contra_digit === "205" || l.digit === "205").reduce((s, l) => s + turnover(l), 0);
  const digit220 = turnoverOf("220");
  const digit221 = turnoverOf("221");
  const digit225 = turnoverOf("225");
  const digit230 = turnoverOf("230");
  const digit235 = turnoverOf("235");
  const digit280 = turnoverOf("280");
  const digit289 = digit220 + digit221 + digit225 + digit230 + digit235 + digit280;
  const digit299 = digit200 - digit289;

  // Acquisition tax: 382 for the rates until 31.12.2023, 383 since.
  const reverseLines = lines.filter((l) => l.is_reverse_charge || ["382", "383"].includes(l.contra_digit ?? "") || ["382", "383"].includes(l.digit ?? ""));
  const isOldRate = (l: VatReportLine) => [l.contra_digit, l.digit].includes("382");
  const sumReverse = (old: boolean, key: "base" | "reverse_tax") => reverseLines.filter((l) => isOldRate(l) === old).reduce((s, l) => s + (l[key] ?? 0), 0);
  const digit382 = sumReverse(true, "base");
  const digit382_tax = sumReverse(true, "reverse_tax");
  const digit383 = sumReverse(false, "base");
  const digit383_tax = sumReverse(false, "reverse_tax");

  const digit900 = byDigit("900", "base");
  const digit910 = byDigit("910", "base");

  let digit302 = 0;
  let digit302_tax = 0;
  let digit303 = 0;
  let digit303_tax = 0;
  let digit312 = 0;
  let digit312_tax = 0;
  let digit313 = 0;
  let digit313_tax = 0;
  // Net tax rates 1 and 2 (322/332 until 31.12.2023, 323/333 since).
  let netRate1 = 0;
  let netRate1Tax = 0;
  let netRate2 = 0;
  let netRate2Tax = 0;
  let digit342 = 0;
  let digit342_tax = 0;
  let digit343 = 0;
  let digit343_tax = 0;
  let digit400 = 0;
  let digit405 = 0;
  let digit410 = 0;
  let digit415 = 0;
  let digit420 = 0;
  let taxDue = 0;
  let inputTax = 0;

  if (isNetTaxRate) {
    // Saldosteuersatz (SSS, Art. 37 MWSTG): the net tax rate applies to turnover including VAT; no input VAT deduction.
    netRate2 = sales.filter((l) => l.digit === "332" || l.digit === "333").reduce((s, l) => s + turnover(l), 0);
    netRate1 = digit299 - netRate2;
    netRate1Tax = vatFromNet(netRate1, accounting.vat_net_tax_rate_1 ?? 0);
    netRate2Tax = vatFromNet(netRate2, accounting.vat_net_tax_rate_2 ?? 0);
    taxDue = netRate1Tax + netRate2Tax + digit382_tax + digit383_tax;
    inputTax = 0;
  } else {
    digit302 = byDigit("302", "base");
    digit302_tax = byDigit("302", "tax");
    digit303 = byDigit("303", "base");
    digit303_tax = byDigit("303", "tax");
    digit312 = byDigit("312", "base");
    digit312_tax = byDigit("312", "tax");
    digit313 = byDigit("313", "base");
    digit313_tax = byDigit("313", "tax");
    digit342 = byDigit("342", "base");
    digit342_tax = byDigit("342", "tax");
    digit343 = byDigit("343", "base");
    digit343_tax = byDigit("343", "tax");

    const salesTaxDue = sales.reduce((s, l) => s + l.tax, 0);
    taxDue = salesTaxDue + digit382_tax + digit383_tax;

    digit400 = byDigit("400", "tax");
    digit405 = byDigit("405", "tax");
    digit410 = byDigit("410", "tax");
    digit415 = byDigit("415", "tax");
    digit420 = byDigit("420", "tax");
    const knownInputDigits = new Set(["400", "405", "410", "415", "420"]);
    const otherPurchaseInputTax = purchases.filter((l) => !l.digit || !knownInputDigits.has(l.digit)).reduce((s, l) => s + l.tax, 0);
    inputTax = digit400 + digit405 + digit410 - digit415 - digit420 + otherPurchaseInputTax;
  }

  const oldForm = to < "2024-01-01";
  const digits = {
    "200": digit200,
    "205": digit205,
    "220": digit220,
    "221": digit221,
    "225": digit225,
    "230": digit230,
    "235": digit235,
    "280": digit280,
    "289": digit289,
    "299": digit299,
    "302": digit302,
    "302_tax": digit302_tax,
    "303": digit303,
    "303_tax": digit303_tax,
    "312": digit312,
    "312_tax": digit312_tax,
    "313": digit313,
    "313_tax": digit313_tax,
    "322": oldForm ? netRate1 : 0,
    "322_tax": oldForm ? netRate1Tax : 0,
    "323": oldForm ? 0 : netRate1,
    "323_tax": oldForm ? 0 : netRate1Tax,
    "332": oldForm ? netRate2 : 0,
    "332_tax": oldForm ? netRate2Tax : 0,
    "333": oldForm ? 0 : netRate2,
    "333_tax": oldForm ? 0 : netRate2Tax,
    "342": digit342,
    "342_tax": digit342_tax,
    "343": digit343,
    "343_tax": digit343_tax,
    "382": digit382,
    "382_tax": digit382_tax,
    "383": digit383,
    "383_tax": digit383_tax,
    "399": taxDue,
    "400": digit400,
    "405": digit405,
    "410": digit410,
    "415": digit415,
    "420": digit420,
    "479": inputTax,
    "500": Math.max(0, taxDue - inputTax),
    "510": Math.max(0, inputTax - taxDue),
    "900": digit900,
    "910": digit910,
  };

  const glRevenue = Number(glRevenueRaw ?? 0);
  // Revenue accounts are kept net of VAT whatever the method.
  const netTurnover = taxableSales.reduce((s, l) => s + l.base, 0);
  return {
    period: { from, to },
    method: accounting.vat_method,
    accountingType: accounting.vat_accounting_type,
    lines,
    totals: { taxDue, inputTax, payable: taxDue - inputTax },
    digits,
    reconciliation: {
      vatTurnover: netTurnover,
      glRevenue,
      difference: netTurnover - glRevenue,
    },
  };
}

/** Moves the VAT balances of a period (including reverse-charge output VAT) to the settlement account (2201). */
export async function settleVat(ctx: Ctx, from: string, to: string): Promise<number | null> {
  const report = await vatReport(ctx, from, to);
  const taxes = await loadTaxes(ctx);
  const settlement = await systemAccount(ctx, "vatSettlement");
  const lines: EntryLineInput[] = [];
  const byAccount = new Map<number, number>();
  for (const l of report.lines) {
    const taxRow = taxes.get(l.tax_id);
    if (!taxRow) continue;
    if (taxRow.account_id && l.tax) {
      byAccount.set(taxRow.account_id, (byAccount.get(taxRow.account_id) ?? 0) + (l.type === "sales" ? l.tax : -l.tax));
    }
    if (taxRow.is_reverse_charge === 1 && taxRow.contra_account_id && l.reverse_tax) {
      byAccount.set(taxRow.contra_account_id, (byAccount.get(taxRow.contra_account_id) ?? 0) + l.reverse_tax);
    }
  }
  for (const [account, amount] of byAccount) {
    if (!amount) continue;
    // Credit balance (output VAT) is debited out; debit balance (input VAT) is credited out.
    lines.push(
      amount > 0
        ? { debit_account_id: account, credit_account_id: settlement, amount, description: "VAT settlement" }
        : { debit_account_id: settlement, credit_account_id: account, amount: -amount, description: "VAT settlement" },
    );
  }
  // With the net tax rate method less is owed than was charged: the difference stays as income, so that
  // the settlement account owes exactly what the return declares.
  const moved = [...byAccount.values()].reduce((s, amount) => s + amount, 0);
  const kept = moved - report.totals.payable;
  if (report.method === "net_tax_rate" && kept) {
    const income = await ctx.db.value<number>("SELECT id FROM accounts WHERE number IN ('3809', '3800') ORDER BY number DESC LIMIT 1");
    if (!income) throw new AppError("validation", "Account {number} is missing from the chart of accounts.", undefined, { number: "3809" });
    lines.push(
      kept > 0
        ? { debit_account_id: settlement, credit_account_id: income, amount: kept, description: "Net tax rate difference" }
        : { debit_account_id: income, credit_account_id: settlement, amount: -kept, description: "Net tax rate difference" },
    );
  }
  if (!lines.length) return null;
  return postEntry(ctx, { date: to, description: `VAT settlement ${from} – ${to}`, type: "vat_settlement", lines });
}

/**
 * Closes a business year: books every P&L balance to 9200, transfers the net
 * result to 2979 (profit/loss for the year) when non-zero, and locks all
 * bookings dated inside the year.
 */
export async function closeBusinessYear(ctx: Ctx, yearId: number): Promise<{ profit: number; entryId: number | null }> {
  const year = await ctx.db.first<{ id: number; name: string; start_date: string; end_date: string; status: string }>(
    "SELECT * FROM business_years WHERE id = ?",
    yearId,
  );
  if (!year) throw new AppError("not_found", "Business year not found.");
  if (year.status === "closed") throw new AppError("conflict", "This business year is already closed.");
  const open = await ctx.db.value<number>(
    "SELECT COUNT(*) FROM business_years WHERE status = 'open' AND end_date < ?",
    year.start_date,
  );
  if (open) throw new AppError("conflict", "Close earlier business years first.");

  const statement = await incomeStatement(ctx, year.start_date, year.end_date, { compare: false });
  const profit = statement.result?.amount ?? 0;
  const balances = (await accountBalances(ctx, year.start_date, year.end_date, { excludeClosing: true, resultOnly: true })).filter(
    (b) => (b.type === "revenue" || b.type === "expense") && b.balance !== 0,
  );
  let entryId: number | null = null;
  if (balances.length > 0) {
    const [pl, annual] = await Promise.all([systemAccount(ctx, "profitLoss"), systemAccount(ctx, "annualProfit")]);
    // Transfer each P&L account balance to 9200, then 9200 to 2979 when profit != 0.
    const lines: EntryLineInput[] = balances.map((b) => {
      const debitBalance = b.debit - b.credit;
      return debitBalance > 0
        ? { debit_account_id: pl, credit_account_id: b.id, amount: debitBalance, description: `Closing ${b.number}` }
        : { debit_account_id: b.id, credit_account_id: pl, amount: -debitBalance, description: `Closing ${b.number}` };
    });
    if (profit !== 0) {
      lines.push(
        profit > 0
          ? { debit_account_id: pl, credit_account_id: annual, amount: profit, description: "Result for the year" }
          : { debit_account_id: annual, credit_account_id: pl, amount: -profit, description: "Result for the year" },
      );
    }
    entryId = await postEntry(ctx, { date: year.end_date, description: `Year-end closing ${year.name}`, type: "closing", lines });
  }
  await ctx.db.batch([
    { sql: "UPDATE journal_entries SET is_locked = 1 WHERE date BETWEEN ? AND ?", params: [year.start_date, year.end_date] },
    {
      sql: "UPDATE business_years SET status = 'closed', closed_at = ?, closing_entry_id = ?, updated_by = ? WHERE id = ?",
      params: [new Date().toISOString(), entryId, ctx.actor.name, yearId],
    },
  ]);
  return { profit, entryId };
}

/**
 * Carries forward the balance of 2979 (annual profit/loss) into statutory
 * reserve (2950), dividends payable (2261), and retained earnings (2970).
 */
export async function carryForwardResult(
  ctx: Ctx,
  input: { date: string; reserveAmount?: number; dividendAmount?: number },
): Promise<number | null> {
  const reserve = Math.round(input.reserveAmount ?? 0);
  const dividend = Math.round(input.dividendAmount ?? 0);
  if (reserve < 0 || dividend < 0) {
    throw new AppError("validation", "Reserve and dividend amounts must not be negative.");
  }
  const [annual, retained] = await Promise.all([systemAccount(ctx, "annualProfit"), systemAccount(ctx, "retainedEarnings")]);
  const totals = await ctx.db.first<{ d: number | null; c: number | null }>(
    "SELECT SUM(debit) AS d, SUM(credit) AS c FROM postings WHERE account_id = ? AND date <= ?",
    annual,
    input.date,
  );
  // 2979 is equity (credit-normal): positive = profit, negative = loss.
  const balance = (totals?.c ?? 0) - (totals?.d ?? 0);
  if (balance === 0) return null;

  const lines: EntryLineInput[] = [];
  if (reserve > 0) {
    const reserveAccount = await accountIdByNumber(ctx, "2950");
    lines.push({ debit_account_id: annual, credit_account_id: reserveAccount, amount: reserve, description: "Allocation to statutory reserve" });
  }
  if (dividend > 0) {
    const dividendAccount = await accountIdByNumber(ctx, "2261");
    lines.push({ debit_account_id: annual, credit_account_id: dividendAccount, amount: dividend, description: "Dividend distribution" });
  }
  const remainder = balance - reserve - dividend;
  if (remainder > 0) {
    lines.push({ debit_account_id: annual, credit_account_id: retained, amount: remainder, description: "Carry forward to retained earnings" });
  } else if (remainder < 0) {
    lines.push({ debit_account_id: retained, credit_account_id: annual, amount: -remainder, description: "Carry forward loss to retained earnings" });
  }
  if (!lines.length) return null;
  return postEntry(ctx, { date: input.date, description: "Carry forward annual result", type: "closing", lines });
}

/** Balance sheet accounts that are not converted at the closing rate: VAT is owed in CHF, stock and fixed assets are carried at cost. */
const NON_MONETARY_SQL = `(a.number LIKE '117%' OR a.number LIKE '220%' OR a.number LIKE '12%' OR a.number LIKE '13%' OR a.number LIKE '15%' OR a.number LIKE '16%' OR a.number LIKE '17%')`;

/**
 * Revalues open foreign-currency monetary positions at the closing rate on `date`,
 * booking unrealized FX losses to 6906 and unrealized FX gains to 6956. Positions settled
 * since the last revaluation are brought back to zero.
 */
export async function revalueForeignCurrency(ctx: Ctx, date: string): Promise<number | null> {
  const accounting = await getSettings(ctx, "accounting");
  const baseCurrency = accounting.base_currency || "CHF";
  const [fxLoss, fxGain] = await Promise.all([systemAccount(ctx, "financialFxLoss"), systemAccount(ctx, "financialFxGain")]);

  const lines: EntryLineInput[] = [];
  const rateCache = new Map<string, number>();
  const getRate = async (code: string) => {
    const cached = rateCache.get(code);
    if (cached !== undefined) return cached;
    const rate = await exchangeRateFor(ctx, code, date);
    rateCache.set(code, rate);
    return rate;
  };

  // 1. Dedicated foreign-currency balance sheet accounts (accounts.currency_code != baseCurrency).
  const fxAccounts = await ctx.db.all<{ id: number; number: string; currency_code: string }>(
    `SELECT id, number, currency_code FROM accounts
     WHERE type IN ('asset', 'liability') AND currency_code IS NOT NULL AND currency_code != '' AND currency_code != ?`,
    baseCurrency,
  );
  for (const acc of fxAccounts) {
    const row = await ctx.db.first<{ carrying: number | null; foreign_bal: number | null }>(
      `SELECT
         SUM(p.debit - p.credit) AS carrying,
         SUM(
           CASE
             WHEN p.amount_foreign IS NOT NULL THEN CASE WHEN p.debit > 0 THEN p.amount_foreign ELSE -p.amount_foreign END
             WHEN p.currency_code = ? AND p.exchange_rate > 0 THEN CAST(ROUND((p.debit - p.credit) / p.exchange_rate) AS INTEGER)
             ELSE 0
           END
         ) AS foreign_bal
       FROM postings p
       WHERE p.account_id = ? AND p.date <= ?`,
      acc.currency_code,
      acc.id,
      date,
    );
    const carrying = Number(row?.carrying ?? 0);
    const foreignBal = Number(row?.foreign_bal ?? 0);
    if (carrying === 0 && foreignBal === 0) continue;
    const rate = await getRate(acc.currency_code);
    const target = Math.round(foreignBal * rate);
    const diff = target - carrying;
    if (diff > 0) {
      lines.push({
        debit_account_id: acc.id,
        credit_account_id: fxGain,
        amount: diff,
        currency_code: baseCurrency,
        amount_foreign: null,
        description: `FX revaluation ${acc.number} (${acc.currency_code})`,
      });
    } else if (diff < 0) {
      lines.push({
        debit_account_id: fxLoss,
        credit_account_id: acc.id,
        amount: -diff,
        currency_code: baseCurrency,
        amount_foreign: null,
        description: `FX revaluation ${acc.number} (${acc.currency_code})`,
      });
    }
  }

  // 2. Multi-currency balance sheet accounts (e.g. 1100/2000) with open foreign-currency postings.
  const multiRows = await ctx.db.all<{
    account_id: number;
    number: string;
    currency_code: string;
    carrying: number | null;
    foreign_bal: number | null;
  }>(
    `SELECT p.account_id, a.number, p.currency_code,
       SUM(p.debit - p.credit) AS carrying,
       SUM(
         CASE
           WHEN p.amount_foreign IS NOT NULL THEN CASE WHEN p.debit > 0 THEN p.amount_foreign ELSE -p.amount_foreign END
           WHEN p.exchange_rate > 0 THEN CAST(ROUND((p.debit - p.credit) / p.exchange_rate) AS INTEGER)
           ELSE 0
         END
       ) AS foreign_bal
     FROM postings p
     JOIN accounts a ON a.id = p.account_id
     WHERE a.type IN ('asset', 'liability') AND NOT ${NON_MONETARY_SQL}
       AND (a.currency_code IS NULL OR a.currency_code = '' OR a.currency_code = ?)
       AND p.currency_code != ?
       AND p.date <= ?
     GROUP BY p.account_id, p.currency_code`,
    baseCurrency,
    baseCurrency,
    date,
  );
  for (const r of multiRows) {
    const foreignBal = Number(r.foreign_bal ?? 0);
    const carrying = Number(r.carrying ?? 0);
    const target = foreignBal ? Math.round(foreignBal * (await getRate(r.currency_code))) : 0;
    const diff = target - carrying;
    if (diff > 0) {
      lines.push({
        debit_account_id: r.account_id,
        credit_account_id: fxGain,
        amount: diff,
        currency_code: r.currency_code,
        amount_foreign: 0,
        description: `FX revaluation ${r.number} (${r.currency_code})`,
      });
    } else if (diff < 0) {
      lines.push({
        debit_account_id: fxLoss,
        credit_account_id: r.account_id,
        amount: -diff,
        currency_code: r.currency_code,
        amount_foreign: 0,
        description: `FX revaluation ${r.number} (${r.currency_code})`,
      });
    }
  }

  if (!lines.length) return null;
  return postEntry(ctx, {
    date,
    description: `Foreign currency revaluation ${date}`,
    type: "fx_revaluation",
    currency: baseCurrency,
    exchangeRate: 1,
    lines,
  });
}
