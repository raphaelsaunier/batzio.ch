import { XMLParser } from "fast-xml-parser";
import { today } from "@batzio/core/format";
import { toCents } from "@batzio/core/money";
import { getResource } from "./resources/registry";
import { isQrIban, normalizeIban } from "@batzio/core/swiss/iban";
import { createScorReference, isValidQrReference } from "@batzio/core/swiss/references";
import { looseDate, looseNumber, parseCsv as readCsv } from "./agent/tables";
import { accountIdByNumber, exchangeRateFor, postEntry } from "./accounting";
import { audit } from "./audit";
import { sha256Hex } from "./auth/crypto";
import { getRecord, patchColumns } from "./crud";
import { assertCan, type Ctx } from "./ctx";
import { AppError } from "./errors";
import { markOutgoingPaid } from "./purchases";
import { recordPayment } from "./sales";
import { getSettings } from "./settings";

export interface ParsedTransaction {
  bookingDate: string;
  valueDate: string | null;
  /** Signed cents: positive = incoming. */
  amount: number;
  currency: string;
  counterparty: string | null;
  counterpartyIban: string | null;
  reference: string | null;
  remittance: string | null;
  /** Identifies the line, so that importing it again changes nothing. */
  externalId: string;
  /** How earlier versions identified it; recognised together with date and amount. */
  legacyId?: string;
}

export interface ParsedStatement {
  iban: string | null;
  openingBalance?: number | null;
  closingBalance?: number | null;
  transactions: ParsedTransaction[];
}

const asArray = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const text = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === "object" && "#text" in (v as Record<string, unknown>)) return String((v as Record<string, unknown>)["#text"]);
  return String(v);
};
const cleanRef = (v: string | null): string | null => {
  const trimmed = v?.trim() ?? "";
  return trimmed && trimmed.toUpperCase() !== "NOTPROVIDED" ? trimmed : null;
};
const dateOf = (v: unknown): string | null => {
  const o = v as { Dt?: unknown; DtTm?: unknown } | undefined;
  const raw = text(o?.Dt) ?? text(o?.DtTm);
  return raw ? raw.slice(0, 10) : null;
};

/** Two different lines with the same id in one file are two payments, not a repetition. */
function numberRepeats(transactions: ParsedTransaction[]): void {
  const seen = new Map<string, number>();
  for (const tx of transactions) {
    const n = seen.get(tx.externalId) ?? 0;
    seen.set(tx.externalId, n + 1);
    if (n) tx.externalId = `${tx.externalId}#${n + 1}`;
  }
}

/** Parses ISO 20022 camt.053 (statement) and camt.054 (notification) files. */
export async function parseCamt(xml: string): Promise<ParsedStatement[]> {
  const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, attributeNamePrefix: "@", parseTagValue: false });
  const doc = parser.parse(xml)?.Document;
  if (!doc) throw new AppError("validation", "Not an ISO 20022 camt document.");
  const container = doc.BkToCstmrStmt ?? doc.BkToCstmrDbtCdtNtfctn ?? doc.BkToCstmrAcctRpt;
  if (!container) throw new AppError("validation", "Unsupported camt message (expected camt.052, camt.053 or camt.054).");
  const statements = asArray(container.Stmt ?? container.Ntfctn ?? container.Rpt);

  const out: ParsedStatement[] = [];
  for (const stmt of statements) {
    const iban = text(stmt?.Acct?.Id?.IBAN);
    let openingBalance: number | null = null;
    let closingBalance: number | null = null;
    let prcdBalance: number | null = null;
    for (const bal of asArray(stmt?.Bal)) {
      const code = text(bal?.Tp?.CdOrPrtry?.Cd)?.toUpperCase();
      if (!code || bal?.Amt === undefined) continue;
      const balSign = text(bal?.CdtDbtInd) === "DBIT" ? -1 : 1;
      const balAmount = balSign * toCents(text(bal?.Amt) ?? 0);
      if (code === "OPBD") openingBalance = balAmount;
      else if (code === "CLBD") closingBalance = balAmount;
      else if (code === "PRCD") prcdBalance = balAmount;
    }
    if (closingBalance === null && prcdBalance !== null && openingBalance !== null) {
      closingBalance = prcdBalance;
    } else if (openingBalance === null && prcdBalance !== null) {
      openingBalance = prcdBalance;
    }

    const transactions: ParsedTransaction[] = [];
    for (const [ei, entry] of asArray(stmt?.Ntry).entries()) {
      const entryStatus = text(entry?.Sts?.Cd ?? entry?.Sts);
      if (entryStatus && entryStatus.toUpperCase() !== "BOOK") continue;

      let entrySign = text(entry?.CdtDbtInd) === "DBIT" ? -1 : 1;
      if (text(entry?.RvslInd)?.toLowerCase() === "true") entrySign = -entrySign;

      const bookingDate = dateOf(entry?.BookgDt) ?? today();
      const valueDate = dateOf(entry?.ValDt);
      const entryRef = cleanRef(text(entry?.AcctSvcrRef)) ?? cleanRef(text(entry?.NtryRef));
      const details = asArray(entry?.NtryDtls).flatMap((d: { TxDtls?: unknown }) => asArray(d?.TxDtls as unknown[]));
      const items = details.length ? details : [null];
      for (const [ti, tx] of items.entries()) {
        const t = tx as Record<string, any> | null;
        const txCdtDbt = text(t?.CdtDbtInd);
        const sign = txCdtDbt ? (txCdtDbt === "DBIT" ? -1 : 1) : entrySign;
        // What moved on the account counts: a detail in another currency is what the payer sent.
        const entryCurrency = entry?.Amt?.["@Ccy"];
        const inAccountCurrency = (a: any) => (a !== undefined && (!entryCurrency || !a?.["@Ccy"] || a["@Ccy"] === entryCurrency) ? a : undefined);
        const txAmount = items.length === 1 ? entry?.Amt : (inAccountCurrency(t?.Amt) ?? inAccountCurrency(t?.AmtDtls?.TxAmt?.Amt) ?? t?.Amt ?? t?.AmtDtls?.TxAmt?.Amt);
        const currency = String(txAmount?.["@Ccy"] ?? entryCurrency ?? "CHF");
        const amount = (items.length === 1 ? entrySign : sign) * toCents(text(txAmount ?? entry?.Amt) ?? 0);
        const parties = t?.RltdPties ?? {};
        const party = sign > 0 ? (parties.Dbtr ?? parties.UltmtDbtr) : (parties.Cdtr ?? parties.UltmtCdtr);
        const partyAcct = sign > 0 ? parties.DbtrAcct : parties.CdtrAcct;
        const strd = asArray(t?.RmtInf?.Strd)[0] as Record<string, any> | undefined;
        const reference = text(strd?.CdtrRefInf?.Ref);
        const normalizedRef = reference ? reference.replace(/\s+/g, "").toUpperCase() : null;
        const ustrd = asArray(t?.RmtInf?.Ustrd).map(text).filter(Boolean).join(" ") || text(entry?.AddtlNtryInf);
        // The payer chooses the end-to-end id, and a standing order repeats it every month.
        const bankRef = cleanRef(text(t?.Refs?.AcctSvcrRef));
        const payerRef = cleanRef(text(t?.Refs?.EndToEndId));
        const externalId =
          bankRef ??
          (payerRef ? `${payerRef}|${bookingDate}|${amount}` : null) ??
          (entryRef ? `${entryRef}-${ti}` : await sha256Hex(`${bookingDate}|${currency}|${amount}|${ei}|${ti}|${normalizedRef ?? ""}|${ustrd ?? ""}`));
        transactions.push({
          bookingDate,
          valueDate,
          amount,
          currency,
          counterparty: text(party?.Nm ?? party?.Pty?.Nm),
          counterpartyIban: text(partyAcct?.Id?.IBAN),
          reference: normalizedRef,
          remittance: ustrd ?? null,
          externalId,
          ...(!bankRef && payerRef ? { legacyId: payerRef } : {}),
        });
      }
      // The details of a collective entry can leave out charges; the account moved by the entry's amount.
      const booked = entrySign * toCents(text(entry?.Amt) ?? 0);
      const listed = transactions.slice(transactions.length - items.length);
      const rest = booked - listed.reduce((sum, x) => sum + x.amount, 0);
      if (items.length > 1 && rest !== 0 && listed.every((x) => x.currency === (entry?.Amt?.["@Ccy"] ?? x.currency))) {
        transactions.push({
          bookingDate,
          valueDate,
          amount: rest,
          currency: listed[0].currency,
          counterparty: null,
          counterpartyIban: null,
          reference: null,
          remittance: text(entry?.AddtlNtryInf) ?? "Charges / difference of a collective entry",
          externalId: `${entryRef ?? (await sha256Hex(`${bookingDate}|${booked}|${ei}`))}-rest`,
        });
      }
    }
    numberRepeats(transactions);
    out.push({ iban: iban ? normalizeIban(iban) : null, openingBalance, closingBalance, transactions });
  }
  return out;
}

/** Parses a simple CSV export: date;amount;description[;reference] (ISO or dd.mm.yyyy dates). */
export async function parseCsv(csv: string): Promise<ParsedStatement[]> {
  const table = readCsv(csv);
  const transactions: ParsedTransaction[] = [];
  for (const [i, cols] of [table.headers, ...table.rows].entries()) {
    const date = looseDate(cols[0]);
    const value = looseNumber(cols[1]);
    if (!date || value === null) continue; // header or junk
    const [, , description, reference] = cols.map((c) => (c === null || c === undefined ? null : String(c)));
    const line = cols.map((c) => c ?? "").join(";");
    transactions.push({
      bookingDate: date,
      valueDate: null,
      amount: toCents(value),
      currency: "CHF",
      counterparty: null,
      counterpartyIban: null,
      reference: reference?.replace(/\s+/g, "") || null,
      remittance: description || null,
      // Without the position in the file, overlapping exports recognise each other's lines.
      externalId: await sha256Hex(line),
      legacyId: await sha256Hex(`${i}|${line}`),
    });
  }
  numberRepeats(transactions);
  return [{ iban: null, transactions }];
}

interface BankAccountRow {
  id: number;
  name: string;
  iban: string | null;
  qr_iban: string | null;
  bic: string | null;
  account_id: number | null;
  currency_code: string;
}

export interface ImportResult {
  imported: number;
  duplicates: number;
  suggested: number;
  booked: number;
}

/** Which account a statement belongs to. The IBAN in the file decides; a choice only fills in where there is none. */
function accountOf(stmt: ParsedStatement, banks: BankAccountRow[], chosen?: number | null): BankAccountRow {
  if (!banks.length) throw new AppError("validation", "Create a bank account before importing statements.");
  if (stmt.iban) {
    const own = banks.find((b) => normalizeIban(b.iban) === stmt.iban || normalizeIban(b.qr_iban) === stmt.iban);
    if (own) return own;
    const blank = banks.find((b) => b.id === chosen && !b.iban);
    if (blank) return blank;
    throw new AppError("validation", "This statement is for {iban}, which is none of your bank accounts. Add the account first.", undefined, { iban: stmt.iban });
  }
  const picked = banks.find((b) => b.id === chosen) ?? (banks.length === 1 ? banks[0] : undefined);
  if (!picked) throw new AppError("validation", "Choose the bank account this file belongs to.", { bank_account_id: "Required" });
  return picked;
}

/** Imports parsed statements, de-duplicates by bank reference and auto-matches. */
export async function importStatements(
  ctx: Ctx,
  statements: ParsedStatement[],
  options: { bankAccountId?: number | null; autoBook?: boolean } = {},
): Promise<ImportResult> {
  assertCan(ctx, "banking", "write");
  const banks = await ctx.db.all<BankAccountRow>("SELECT * FROM bank_accounts");
  // Every statement finds its account before anything is written.
  const planned = statements.map((stmt) => ({ stmt, bank: accountOf(stmt, banks, options.bankAccountId) }));
  const batch = `import-${Date.now()}`;
  const result: ImportResult = { imported: 0, duplicates: 0, suggested: 0, booked: 0 };
  const added: number[] = [];

  for (const { stmt, bank } of planned) {
    for (let i = 0; i < stmt.transactions.length; i += 100) {
      const written = await ctx.db.batch(
        stmt.transactions.slice(i, i + 100).map((tx) => ({
          sql: `INSERT OR IGNORE INTO bank_transactions (bank_account_id, booking_date, value_date, amount, currency_code, counterparty, counterparty_iban, reference, remittance, external_id, import_batch, created_by, updated_by)
                SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                WHERE NOT EXISTS (SELECT 1 FROM bank_transactions WHERE bank_account_id = ? AND external_id = ? AND booking_date = ? AND amount = ?)`,
          params: [
            bank.id,
            tx.bookingDate,
            tx.valueDate,
            tx.amount,
            tx.currency,
            tx.counterparty,
            tx.counterpartyIban,
            tx.reference,
            tx.remittance,
            tx.externalId,
            batch,
            ctx.actor.name,
            ctx.actor.name,
            bank.id,
            tx.legacyId ?? tx.externalId,
            tx.bookingDate,
            tx.amount,
          ],
        })),
      );
      for (const w of written) {
        if (w.changes) added.push(w.lastRowId);
        else result.duplicates++;
      }
    }
  }
  result.imported = added.length;

  // Lines waiting from earlier imports get another chance: their invoice may exist by now.
  const waiting = await ctx.db.all<TxRow>("SELECT * FROM bank_transactions WHERE status = 'unmatched' ORDER BY booking_date, id");
  const matches = await matchTransactions(ctx, waiting);
  const isNew = new Set(added);
  for (const [id, match] of matches) {
    if (!isNew.has(id)) continue;
    result.suggested++;
    if (options.autoBook && match.exact) {
      await bookTransaction(ctx, id, { type: match.type, id: match.id });
      result.booked++;
    }
  }
  await audit(ctx, {
    action: "import",
    resource: "bank_transactions",
    summary: `Imported ${result.imported} bank transactions (${result.duplicates} duplicates, ${result.suggested} matched)`,
  });
  return result;
}

interface TxRow {
  id: number;
  bank_account_id: number;
  booking_date: string;
  amount: number;
  currency_code: string;
  counterparty: string | null;
  counterparty_iban: string | null;
  reference: string | null;
  remittance: string | null;
  status: string;
  match_type: string | null;
  match_id: number | null;
}

export interface Match {
  type: "invoice" | "outgoing_payment";
  id: number;
  /** Certain enough to book without asking. */
  exact: boolean;
}

/** A document number as a word of its own: “INV-1” is not in “INV-12”. */
const mentions = (haystack: string, nr: string) => new RegExp(`(^|[^A-Za-z0-9])${nr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9])`, "i").test(haystack);

/**
 * Finds the most likely counterpart of each transaction and stores it as a suggestion.
 * What one line settles is no longer open for the next, so two equal payments never
 * both claim the same invoice.
 */
export async function matchTransactions(ctx: Ctx, transactions: TxRow[]): Promise<Map<number, Match>> {
  const matches = new Map<number, Match>();
  const open = transactions.filter((tx) => tx.status !== "booked");
  if (!open.length) return matches;
  const [invoices, payments, claimed] = await Promise.all([
    ctx.db.all<{ id: number; nr: string | null; amount_open: number; currency_code: string; qr_reference: string | null }>(
      "SELECT id, nr, amount_open, currency_code, qr_reference FROM documents WHERE kind = 'invoice' AND status IN ('open','partial') ORDER BY date, id",
    ),
    ctx.db.all<{ id: number; iban: string | null; amount: number; bank_account_id: number; currency_code: string }>(
      "SELECT id, iban, amount, bank_account_id, currency_code FROM outgoing_payments WHERE status IN ('open','exported') ORDER BY execution_date, id",
    ),
    ctx.db.all<{ id: number; match_type: string; match_id: number; amount: number }>("SELECT id, match_type, match_id, amount FROM bank_transactions WHERE status = 'suggested' AND match_id IS NOT NULL"),
  ]);
  const own = new Set(open.map((tx) => tx.id));
  const taken = new Set<number>();
  const byId = new Map(invoices.map((i) => [i.id, i]));
  for (const c of claimed) {
    if (own.has(c.id)) continue;
    if (c.match_type === "outgoing_payment") taken.add(c.match_id);
    const invoice = c.match_type === "invoice" ? byId.get(c.match_id) : undefined;
    if (invoice) invoice.amount_open -= c.amount;
  }
  const byReference = new Map<string, (typeof invoices)[number]>();
  for (const i of invoices) {
    if (i.qr_reference) byReference.set(i.qr_reference.replace(/\s+/g, "").toUpperCase(), i);
    const body = (i.nr ?? "").replace(/[^A-Za-z0-9]/g, "").slice(-21);
    const scor = body ? createScorReference(body) : null;
    if (scor && !byReference.has(scor)) byReference.set(scor, i);
  }

  for (const tx of open) {
    let match: Match | null = null;
    if (tx.amount > 0) {
      const byRef = tx.reference ? byReference.get(tx.reference.replace(/\s+/g, "").toUpperCase()) : undefined;
      if (byRef && byRef.amount_open > 0) {
        match = { type: "invoice", id: byRef.id, exact: byRef.currency_code === tx.currency_code && byRef.amount_open >= tx.amount };
      } else {
        const candidates = invoices.filter((i) => i.amount_open === tx.amount && i.currency_code === tx.currency_code);
        const search = `${tx.remittance ?? ""} ${tx.reference ?? ""}`;
        const byNumber = candidates.find((c) => c.nr && mentions(search, c.nr));
        const pick = byNumber ?? (candidates.length === 1 ? candidates[0] : undefined);
        if (pick) match = { type: "invoice", id: pick.id, exact: !!byNumber };
      }
      if (match) byId.get(match.id)!.amount_open -= tx.amount;
    } else if (tx.amount < 0) {
      const candidates = payments.filter((p) => !taken.has(p.id) && p.amount === -tx.amount && p.bank_account_id === tx.bank_account_id && p.currency_code === tx.currency_code);
      const byIban = candidates.find((c) => c.iban && tx.counterparty_iban && normalizeIban(c.iban) === normalizeIban(tx.counterparty_iban));
      const pick = byIban ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (pick) {
        match = { type: "outgoing_payment", id: pick.id, exact: !!byIban };
        taken.add(pick.id);
      }
    }
    if (match) matches.set(tx.id, match);
  }

  const updates = [...matches].map(([id, m]) => ({
    sql: "UPDATE bank_transactions SET status = 'suggested', match_type = ?, match_id = ?, updated_at = ?, updated_by = ? WHERE id = ? AND status != 'booked'",
    params: [m.type, m.id, new Date().toISOString(), ctx.actor.name, id],
  }));
  for (let i = 0; i < updates.length; i += 100) await ctx.db.batch(updates.slice(i, i + 100));
  return matches;
}

/** The same for a single transaction. */
export async function suggestMatch(ctx: Ctx, txId: number): Promise<Match | null> {
  const tx = await ctx.db.first<TxRow>("SELECT * FROM bank_transactions WHERE id = ?", txId);
  return tx ? ((await matchTransactions(ctx, [tx])).get(txId) ?? null) : null;
}

export interface BookTarget {
  type: "invoice" | "outgoing_payment" | "account";
  id?: number | null;
  account_id?: number | null;
  tax_id?: number | null;
  description?: string | null;
}

export async function bookTransaction(ctx: Ctx, txId: number, target: BookTarget): Promise<void> {
  const tx = await ctx.db.first<TxRow>("SELECT * FROM bank_transactions WHERE id = ?", txId);
  if (!tx) throw new AppError("not_found", "Transaction not found.");
  if (tx.status === "booked") throw new AppError("conflict", "Transaction is already booked.");
  const bank = await ctx.db.first<BankAccountRow>("SELECT * FROM bank_accounts WHERE id = ?", tx.bank_account_id);
  const ledger = bank?.account_id ?? (await accountIdByNumber(ctx, "1020"));
  const accounting = await getSettings(ctx, "accounting");
  const baseCurrency = accounting.base_currency || "CHF";
  let entryId: number | null = null;

  if (target.type === "invoice") {
    if (!target.id) throw new AppError("validation", "Select an invoice.");
    if (tx.amount <= 0) throw new AppError("validation", "Only incoming payments can settle invoices.");
    const record = await getRecord(ctx, getResource("invoices")!, target.id);
    const open = Number(record.amount_open);
    const invCurrency = String(record.currency_code ?? baseCurrency);
    const title = tx.remittance ?? tx.counterparty ?? "Bank payment";

    if (invCurrency === tx.currency_code) {
      const applied = Math.min(tx.amount, open);
      const excess = tx.amount - applied;
      const fx = tx.currency_code === baseCurrency ? 1 : await exchangeRateFor(ctx, tx.currency_code, tx.booking_date);
      const totalBase = tx.currency_code === baseCurrency ? tx.amount : Math.round(tx.amount * fx);
      const appliedBase = tx.currency_code === baseCurrency ? applied : Math.round(applied * fx);
      const doc = await recordPayment(ctx, record, {
        date: tx.booking_date,
        amount: applied,
        bank_account_id: tx.bank_account_id,
        title,
        bank_transaction_id: tx.id,
        amount_base: appliedBase,
        exchange_rate: fx,
      });
      entryId = (await ctx.db.value<number>(
        "SELECT journal_entry_id FROM document_payments WHERE bank_transaction_id = ? ORDER BY id DESC LIMIT 1",
        tx.id,
      )) ?? null;
      if (excess > 0) {
        const excessBase = totalBase - appliedBase;
        if (excessBase > 0) {
          const prepayments = await accountIdByNumber(ctx, "2030");
          const overpaymentEntryId = await postEntry(ctx, {
            date: tx.booking_date,
            description: `Overpayment ${record.nr ?? record.id}`,
            type: "payment",
            sourceType: "bank_transaction",
            sourceId: tx.id,
            currency: tx.currency_code,
            exchangeRate: fx,
            lines: [
              {
                debit_account_id: ledger,
                credit_account_id: prepayments,
                amount: excessBase,
                amount_foreign: fx !== 1 ? excess : null,
                description: `Overpayment ${record.nr ?? record.id}`,
                contact_id: (record.contact_id as number | null) ?? null,
              },
            ],
          });
          entryId ??= overpaymentEntryId;
        }
      }
      void doc;
    } else {
      const txFx = tx.currency_code === baseCurrency ? 1 : await exchangeRateFor(ctx, tx.currency_code, tx.booking_date);
      const txBase = tx.currency_code === baseCurrency ? tx.amount : Math.round(tx.amount * txFx);
      const invFx = invCurrency === baseCurrency ? 1 : await exchangeRateFor(ctx, invCurrency, tx.booking_date);
      const converted = invFx > 0 ? Math.round(txBase / invFx) : open;
      const applied = converted >= open * 0.9 ? open : Math.min(open, converted);
      const effectiveRate = applied > 0 ? txBase / applied : invFx;
      const doc = await recordPayment(ctx, record, {
        date: tx.booking_date,
        amount: applied,
        bank_account_id: tx.bank_account_id,
        title,
        bank_transaction_id: tx.id,
        amount_base: txBase,
        exchange_rate: effectiveRate,
      });
      entryId = (await ctx.db.value<number>(
        "SELECT journal_entry_id FROM document_payments WHERE bank_transaction_id = ? ORDER BY id DESC LIMIT 1",
        tx.id,
      )) ?? null;
      void doc;
    }
  } else if (target.type === "outgoing_payment") {
    if (!target.id) throw new AppError("validation", "Select a payment.");
    const payment = await ctx.db.first("SELECT * FROM outgoing_payments WHERE id = ?", target.id);
    if (!payment) throw new AppError("not_found", "Payment not found.");
    const payOpts =
      tx.currency_code === baseCurrency
        ? { amount_base: Math.abs(tx.amount) }
        : { exchange_rate: await exchangeRateFor(ctx, tx.currency_code, tx.booking_date) };
    await markOutgoingPaid(ctx, payment, tx.booking_date, payOpts);
    entryId = await ctx.db.value<number>("SELECT journal_entry_id FROM outgoing_payments WHERE id = ?", target.id);
  } else {
    if (!target.account_id) throw new AppError("validation", "Select a contra account.", { account_id: "Required" });
    const incoming = tx.amount > 0;
    const fx = tx.currency_code === baseCurrency ? 1 : await exchangeRateFor(ctx, tx.currency_code, tx.booking_date);
    const absAmount = Math.abs(tx.amount);
    entryId = await postEntry(ctx, {
      date: tx.booking_date,
      description: target.description ?? tx.remittance ?? tx.counterparty ?? "Bank transaction",
      type: "bank",
      sourceType: "bank_transaction",
      sourceId: tx.id,
      currency: tx.currency_code,
      exchangeRate: fx,
      lines: [
        {
          debit_account_id: incoming ? ledger : target.account_id,
          credit_account_id: incoming ? target.account_id : ledger,
          amount: Math.round(absAmount * fx),
          amount_foreign: fx !== 1 ? absAmount : null,
          tax_id: target.tax_id ?? null,
          description: target.description ?? tx.remittance ?? null,
        },
      ],
    });
  }
  await patchColumns(ctx, { table: "bank_transactions" }, tx.id, {
    status: "booked",
    match_type: target.type,
    match_id: target.id ?? target.account_id ?? null,
    journal_entry_id: entryId,
  });
}

// --------------------------------------------------------------- pain.001

const xmlEscape = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
/** SPS allows a restricted Latin character set; strip anything else. */
const spsText = (v: string | null | undefined, max = 70) =>
  xmlEscape(
    (v ?? "")
      .normalize("NFC")
      .replace(/[^A-Za-z0-9 .,:'+\-/()?&;!"#%*=<>@\[\]{}^_`|~$£€äöüÄÖÜàâæçéèêëîïôœùûüÿÀÂÆÇÉÈÊËÎÏÔŒÙÛÜŸßñÑ]/g, " ")
      .trim()
      .slice(0, max),
  );

const SEPA_COUNTRIES = new Set([
  "AD", "AT", "BE", "BG", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI",
  "FR", "GB", "GR", "HR", "HU", "IE", "IS", "IT", "LI", "LT", "LU", "LV",
  "MC", "MT", "NL", "NO", "PL", "PT", "RO", "SE", "SI", "SK", "SM", "VA",
]);

interface PainPayment {
  id: number;
  bill_id: number | null;
  payslip_id: number | null;
  execution_date: string;
  amount: number;
  currency_code: string;
  recipient_name: string | null;
  iban: string | null;
  qr_reference: string | null;
  message: string | null;
  contact_id: number | null;
}

const isSalaryPayment = (p: PainPayment) => Boolean(p.payslip_id);

/** Generates a Swiss Payment Standards pain.001.001.09 credit transfer file. */
export async function exportPain001(ctx: Ctx, bankAccountId: number, paymentIds?: number[]): Promise<{ xml: string; count: number; filename: string }> {
  const bank = await ctx.db.first<BankAccountRow>("SELECT * FROM bank_accounts WHERE id = ?", bankAccountId);
  if (!bank?.iban) throw new AppError("validation", "The bank account needs an IBAN.");
  const company = await getSettings(ctx, "company");
  const rows = await ctx.db.all<PainPayment>(
    `SELECT * FROM outgoing_payments WHERE status = 'open' AND bank_account_id = ?${paymentIds?.length ? " AND id IN (SELECT value FROM json_each(?))" : ""} ORDER BY execution_date, id`,
    bankAccountId,
    ...(paymentIds?.length ? [JSON.stringify(paymentIds)] : []),
  );
  const payments = rows.filter((p) => p.iban);
  if (!payments.length) throw new AppError("conflict", "There are no open payments with an IBAN for this bank account.");

  for (const p of payments) {
    if (isQrIban(p.iban) && (!p.qr_reference || !isValidQrReference(p.qr_reference))) {
      throw new AppError("validation", "Payments to a QR-IBAN require a valid QR reference.");
    }
  }

  const contacts = new Map<number, Record<string, string | null>>();
  for (const c of await ctx.db.all<Record<string, string | null> & { id: number }>(
    "SELECT * FROM contacts WHERE id IN (SELECT value FROM json_each(?))",
    JSON.stringify([...new Set(payments.map((p) => p.contact_id).filter(Boolean))]),
  )) {
    contacts.set(c.id, c);
  }
  const msgId = `BZ${Date.now()}`;
  const total = (list: PainPayment[]) => (list.reduce((s, p) => s + p.amount, 0) / 100).toFixed(2);
  const groups = new Map<string, { date: string; currency: string; isSalary: boolean; list: PainPayment[] }>();
  for (const p of payments) {
    const salary = isSalaryPayment(p);
    const key = `${p.execution_date}|${p.currency_code}|${salary ? "SALA" : "SUPP"}`;
    const g = groups.get(key);
    if (g) g.list.push(p);
    else groups.set(key, { date: p.execution_date, currency: p.currency_code, isSalary: salary, list: [p] });
  }

  const address = (
    a: { street?: string | null; house_number?: string | null; postcode?: string | null; city?: string | null; country_code?: string | null },
    fallbackCountry = "CH",
  ) =>
    `<PstlAdr>${a.street ? `<StrtNm>${spsText(a.street)}</StrtNm>` : ""}${a.house_number ? `<BldgNb>${spsText(a.house_number, 16)}</BldgNb>` : ""}${a.postcode ? `<PstCd>${spsText(a.postcode, 16)}</PstCd>` : ""}<TwnNm>${spsText(a.city || "-", 35)}</TwnNm><Ctry>${spsText(a.country_code || fallbackCountry, 2)}</Ctry></PstlAdr>`;

  const blocks = [...groups.values()].map(({ date, isSalary, list }, bi) => {
    const pmtTpInf = isSalary ? "<PmtTpInf><CtgyPurp><Cd>SALA</Cd></CtgyPurp></PmtTpInf>" : "";
    const txs = list
      .map((p) => {
        const ref = p.qr_reference?.replace(/\s+/g, "").toUpperCase();
        const remittance = ref
          ? `<RmtInf><Strd><CdtrRefInf><Tp><CdOrPrtry>${ref.startsWith("RF") ? "<Cd>SCOR</Cd>" : "<Prtry>QRR</Prtry>"}</CdOrPrtry></Tp><Ref>${xmlEscape(ref)}</Ref></CdtrRefInf></Strd></RmtInf>`
          : p.message
            ? `<RmtInf><Ustrd>${spsText(p.message, 140)}</Ustrd></RmtInf>`
            : "";
        const normIban = normalizeIban(p.iban);
        const ibanPrefix = normIban.slice(0, 2);
        const ibanCountry = /^[A-Z]{2}$/.test(ibanPrefix) ? ibanPrefix : "CH";
        const c = p.contact_id ? contacts.get(p.contact_id) : undefined;
        const creditorAddr = c ? address(c, ibanCountry) : `<PstlAdr><TwnNm>-</TwnNm><Ctry>${ibanCountry}</Ctry></PstlAdr>`;
        const chrgBr =
          p.currency_code === "EUR" && SEPA_COUNTRIES.has(ibanCountry)
            ? "<ChrgBr>SLEV</ChrgBr>"
            : ibanCountry !== "CH" && ibanCountry !== "LI"
              ? "<ChrgBr>SHAR</ChrgBr>"
              : "";
        return `<CdtTrfTxInf><PmtId><InstrId>BZ-${p.id}</InstrId><EndToEndId>BZ-${p.id}</EndToEndId></PmtId><Amt><InstdAmt Ccy="${xmlEscape(p.currency_code)}">${(p.amount / 100).toFixed(2)}</InstdAmt></Amt>${chrgBr}<Cdtr><Nm>${spsText(p.recipient_name || "Unknown")}</Nm>${creditorAddr}</Cdtr><CdtrAcct><Id><IBAN>${normIban}</IBAN></Id></CdtrAcct>${remittance}</CdtTrfTxInf>`;
      })
      .join("");
    return `<PmtInf><PmtInfId>${msgId}-${bi + 1}</PmtInfId><PmtMtd>TRF</PmtMtd><BtchBookg>true</BtchBookg><NbOfTxs>${list.length}</NbOfTxs><CtrlSum>${total(list)}</CtrlSum>${pmtTpInf}<ReqdExctnDt><Dt>${date < today() ? today() : date}</Dt></ReqdExctnDt><Dbtr><Nm>${spsText(company.name || "Company")}</Nm>${address(company)}</Dbtr><DbtrAcct><Id><IBAN>${normalizeIban(bank.iban)}</IBAN></Id></DbtrAcct><DbtrAgt><FinInstnId>${bank.bic ? `<BICFI>${xmlEscape(bank.bic)}</BICFI>` : "<Othr><Id>NOTPROVIDED</Id></Othr>"}</FinInstnId></DbtrAgt>${txs}</PmtInf>`;
  });

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"><CstmrCdtTrfInitn><GrpHdr><MsgId>${msgId}</MsgId><CreDtTm>${new Date().toISOString().slice(0, 19)}</CreDtTm><NbOfTxs>${payments.length}</NbOfTxs><CtrlSum>${total(payments)}</CtrlSum><InitgPty><Nm>${spsText(company.name || "Company")}</Nm></InitgPty></GrpHdr>${blocks.join("")}</CstmrCdtTrfInitn></Document>
`;
  await ctx.db.batch(
    payments.map((p) => ({
      sql: "UPDATE outgoing_payments SET status = 'exported', exported_at = ?, updated_by = ? WHERE id = ?",
      params: [new Date().toISOString(), ctx.actor.name, p.id],
    })),
  );
  await audit(ctx, { action: "export_pain001", resource: "outgoing_payments", summary: `Exported ${payments.length} payments (pain.001)` });
  return { xml, count: payments.length, filename: `payments-${today()}.xml` };
}
