import { splitAmount } from "@batzio/core/calc/documents";
import { addDays, today } from "@batzio/core/format";
import type { Row } from "./resources/types";
import { SYSTEM_ACCOUNTS } from "@batzio/core/swiss/chart-of-accounts";
import { absorbRounding, accountIdByNumber, assertPeriodOpen, exchangeRateFor, postEntry, reverseEntry, systemAccount, type EntryLineInput } from "./accounting";
import { patchColumns } from "./crud";
import type { Ctx } from "./ctx";
import { AppError } from "./errors";
import { loadContact } from "./sales";
import { getSettings } from "./settings";

async function resolveReversalDate(ctx: Ctx, docDate: string, checkVat: boolean, explicitDate?: string): Promise<string> {
  if (explicitDate) {
    await assertPeriodOpen(ctx, explicitDate, { checkVat });
    return explicitDate;
  }
  try {
    await assertPeriodOpen(ctx, docDate, { checkVat });
    return docDate;
  } catch {
    const fallback = today();
    await assertPeriodOpen(ctx, fallback, { checkVat });
    return fallback;
  }
}

export interface BillLine {
  id?: number;
  text: string | null;
  amount: number;
  tax_id: number | null;
  tax_rate: number;
  account_id: number | null;
}

export interface BillRow {
  id: number;
  nr: string | null;
  vendor_nr: string | null;
  contact_id: number | null;
  title: string | null;
  date: string;
  due_date: string | null;
  currency_code: string;
  exchange_rate: number;
  vat_mode: "incl" | "excl";
  status: string;
  total_net: number;
  total_vat: number;
  total: number;
  amount_paid: number;
  amount_open: number;
  iban: string | null;
  qr_reference: string | null;
  payment_message: string | null;
  journal_entry_id: number | null;
  lines: BillLine[];
}

export async function prepareBill(ctx: Ctx, data: Row, existing: Row | null): Promise<Row> {
  const out: Row = { ...data };
  const merged = { ...(existing ?? {}), ...data } as unknown as BillRow;
  const accounting = await getSettings(ctx, "accounting");
  const baseCurrency = accounting.base_currency || "CHF";
  if (merged.contact_id && (data.contact_id !== undefined || !existing)) {
    const supplier = await loadContact(ctx, merged.contact_id);
    if (!supplier) throw new AppError("validation", "Supplier not found.", { contact_id: "Unknown contact" });
    if (!merged.iban && supplier.iban) out.iban = supplier.iban;
    if (!existing && !data.due_date) {
      const days = supplier.payment_term_id
        ? await ctx.db.value<number>("SELECT days FROM payment_terms WHERE id = ?", supplier.payment_term_id)
        : null;
      out.due_date = addDays(String(merged.date ?? today()), days ?? accounting.default_payment_days);
    }
  }
  if (!existing) {
    out.date ??= today();
    out.currency_code ??= baseCurrency;
  }

  const currency = String(out.currency_code ?? merged.currency_code ?? baseCurrency);
  const billDate = String(out.date ?? merged.date ?? today());
  const currencyChanged = data.currency_code !== undefined && data.currency_code !== existing?.currency_code;
  const rateProvided = data.exchange_rate !== undefined && data.exchange_rate !== null;
  if (!rateProvided && (!existing || currencyChanged)) {
    out.exchange_rate = currency === baseCurrency ? 1 : await exchangeRateFor(ctx, currency, billDate);
  }

  const vatMode = (merged.vat_mode ?? "incl") as "incl" | "excl";
  const lines = (data.lines as BillLine[] | undefined) ?? (existing?.lines as BillLine[] | undefined) ?? [];
  if (data.lines !== undefined || data.vat_mode !== undefined || !existing) {
    const taxes = new Map(
      (await ctx.db.all<{ id: number; rate: number; is_reverse_charge: number }>("SELECT id, rate, is_reverse_charge FROM taxes")).map((t) => [t.id, t]),
    );
    const fallbackAccount = await accountIdByNumber(ctx, SYSTEM_ACCOUNTS.purchasedServices);
    const enriched = lines.map((l, i) => ({
      ...l,
      sort: i,
      tax_rate: l.tax_id ? (taxes.get(Number(l.tax_id))?.rate ?? 0) : 0,
      account_id: l.account_id ?? fallbackAccount,
      amount: Math.round(Number(l.amount ?? 0)),
    }));
    let net = 0;
    let vat = 0;
    for (const l of enriched) {
      const isRc = l.tax_id ? taxes.get(Number(l.tax_id))?.is_reverse_charge === 1 : false;
      if (isRc) {
        // Reverse-charge (Bezugsteuer): supplier invoices net with no Swiss VAT payable to the supplier.
        net += l.amount;
      } else {
        const s = splitAmount(l.amount, l.tax_rate, vatMode);
        net += s.net;
        vat += s.vat;
      }
    }
    if (data.lines !== undefined) out.lines = enriched;
    out.total_net = net;
    out.total_vat = vat;
    out.total = net + vat;
    out.amount_open = net + vat - Number(existing?.amount_paid ?? 0);
  }
  return out;
}

export function billLockReason(record: Row): string | null {
  return record.status === "draft" ? null : "Booked bills cannot be edited. Revert the bill to draft first.";
}

async function bankLedger(ctx: Ctx, bankAccountId: number | null | undefined): Promise<{ bankAccountId: number | null; ledger: number }> {
  const id =
    bankAccountId ?? (await ctx.db.value<number>("SELECT id FROM bank_accounts ORDER BY is_default DESC, id LIMIT 1"));
  const ledger = id ? await ctx.db.value<number>("SELECT account_id FROM bank_accounts WHERE id = ?", id) : null;
  return { bankAccountId: id ?? null, ledger: ledger ?? (await accountIdByNumber(ctx, SYSTEM_ACCOUNTS.bank)) };
}

export async function bookBill(ctx: Ctx, record: Row): Promise<void> {
  const bill = record as unknown as BillRow;
  if (bill.status !== "draft") throw new AppError("conflict", "Only draft bills can be booked.");
  if (!bill.lines.length || !bill.total) throw new AppError("validation", "Add at least one line with an amount.");
  if (!bill.contact_id) throw new AppError("validation", "Select a supplier.", { contact_id: "Required" });
  const hasVat = bill.lines.some((l) => !!l.tax_id);
  await assertPeriodOpen(ctx, bill.date, { checkVat: hasVat });
  const payables = await accountIdByNumber(ctx, SYSTEM_ACCOUNTS.payables);
  const rcTaxes = new Set(
    (await ctx.db.all<{ id: number }>("SELECT id FROM taxes WHERE is_reverse_charge = 1")).map((t) => t.id),
  );
  const fx = bill.exchange_rate || 1;
  const lines: EntryLineInput[] = bill.lines
    .map((l): EntryLineInput | null => {
      const isRc = !!l.tax_id && rcTaxes.has(Number(l.tax_id));
      const s = isRc ? { net: l.amount, vat: 0, gross: l.amount } : splitAmount(l.amount, l.tax_rate, bill.vat_mode);
      if (!s.gross) return null;
      const neg = s.gross < 0;
      const absGross = Math.abs(s.gross);
      const absVat = Math.abs(s.vat);
      return {
        debit_account_id: neg ? payables : l.account_id!,
        credit_account_id: neg ? l.account_id! : payables,
        amount: Math.round(absGross * fx),
        amount_foreign: fx !== 1 ? absGross : null,
        tax_id: l.tax_id,
        tax_side: l.tax_id ? (neg ? "credit" : "debit") : null,
        // For reverse charge, let expandPostings compute Bezugsteuer from the net CHF amount.
        vat_amount: l.tax_id && !isRc ? Math.round(absVat * fx) : null,
        description: l.text ?? bill.title ?? null,
        contact_id: bill.contact_id,
      };
    })
    .filter((l): l is EntryLineInput => l !== null);
  const entryId = await postEntry(ctx, {
    date: bill.date,
    description: `Supplier bill ${bill.nr ?? bill.id}${bill.vendor_nr ? ` (${bill.vendor_nr})` : ""}${bill.title ? ` – ${bill.title}` : ""}`,
    type: "bill",
    sourceType: "bill",
    sourceId: bill.id,
    currency: bill.currency_code,
    exchangeRate: fx,
    lines: fx === 1 ? lines : absorbRounding(lines, payables, -Math.round(bill.total * fx)),
  });
  await patchColumns(ctx, { table: "bills" }, bill.id, {
    status: "booked",
    journal_entry_id: entryId,
    booked_at: new Date().toISOString(),
  });
}

export async function revertBill(ctx: Ctx, record: Row, date?: string): Promise<void> {
  const bill = record as unknown as BillRow;
  if (bill.amount_paid) throw new AppError("conflict", "Bills with payments cannot be reverted.");
  if (bill.journal_entry_id) {
    const revDate = await resolveReversalDate(ctx, bill.date, bill.lines.some((l) => !!l.tax_id), date);
    await reverseEntry(ctx, bill.journal_entry_id, revDate, `Revert bill ${bill.nr ?? bill.id}`);
  }
  await ctx.db.run("UPDATE outgoing_payments SET status = 'cancelled' WHERE bill_id = ? AND status IN ('open','exported')", bill.id);
  await patchColumns(ctx, { table: "bills" }, bill.id, { status: "draft", journal_entry_id: null, booked_at: null });
}

export async function cancelBill(ctx: Ctx, record: Row, date?: string): Promise<void> {
  const bill = record as unknown as BillRow;
  if (bill.amount_paid) throw new AppError("conflict", "Bills with payments cannot be cancelled.");
  if (bill.journal_entry_id) {
    const revDate = await resolveReversalDate(ctx, bill.date, bill.lines.some((l) => !!l.tax_id), date);
    await reverseEntry(ctx, bill.journal_entry_id, revDate, `Cancel bill ${bill.nr ?? bill.id}`);
  }
  await ctx.db.run("UPDATE outgoing_payments SET status = 'cancelled' WHERE bill_id = ? AND status IN ('open','exported')", bill.id);
  await patchColumns(ctx, { table: "bills" }, bill.id, { status: "cancelled", amount_open: 0 });
}

export async function refreshBillStatus(ctx: Ctx, billId: number) {
  const bill = await ctx.db.first<{ total: number; status: string }>("SELECT total, status FROM bills WHERE id = ?", billId);
  if (!bill || bill.status === "draft" || bill.status === "cancelled") return;
  const paid =
    (await ctx.db.value<number>("SELECT COALESCE(SUM(amount), 0) FROM outgoing_payments WHERE bill_id = ? AND status = 'paid'", billId)) ?? 0;
  const open = bill.total - paid;
  await patchColumns(ctx, { table: "bills" }, billId, {
    amount_paid: paid,
    amount_open: Math.max(0, open),
    status: open <= 0 ? "paid" : paid > 0 ? "partial" : "booked",
  });
}

/** Schedules a payment order for a booked bill (exported later as pain.001). */
export async function schedulePayment(
  ctx: Ctx,
  record: Row,
  input: { execution_date?: string | null; amount?: number | null; bank_account_id?: number | null },
  /** Payments that already happened (cash, card, e-banking) need no IBAN. */
  opts: { executed?: boolean } = {},
): Promise<number> {
  const bill = record as unknown as BillRow;
  if (!["booked", "partial"].includes(bill.status)) throw new AppError("conflict", "Book the bill before scheduling a payment.");
  const scheduled =
    (await ctx.db.value<number>("SELECT COALESCE(SUM(amount), 0) FROM outgoing_payments WHERE bill_id = ? AND status IN ('open','exported')", bill.id)) ?? 0;
  const amount = input.amount ?? bill.amount_open - scheduled;
  if (amount <= 0) throw new AppError("conflict", "The bill is already fully scheduled or paid.");
  if (!bill.iban && !opts.executed) throw new AppError("validation", "The bill has no IBAN to pay to.", { iban: "Required" });
  const supplier = await loadContact(ctx, bill.contact_id);
  const { bankAccountId } = await bankLedger(ctx, input.bank_account_id);
  const res = await ctx.db.run(
    `INSERT INTO outgoing_payments (bill_id, contact_id, execution_date, amount, currency_code, bank_account_id, recipient_name, iban, qr_reference, message, status, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    bill.id,
    bill.contact_id,
    input.execution_date ?? (bill.due_date && bill.due_date > today() ? bill.due_date : today()),
    amount,
    bill.currency_code,
    bankAccountId,
    supplier ? (supplier.type === "person" ? `${supplier.name_2 ?? ""} ${supplier.name_1}`.trim() : supplier.name_1) : null,
    bill.iban,
    bill.qr_reference,
    bill.payment_message ?? bill.vendor_nr ?? bill.nr,
    ctx.actor.name,
    ctx.actor.name,
  );
  return res.lastRowId;
}

export interface OutgoingPaymentRow {
  id: number;
  bill_id: number | null;
  payslip_id?: number | null;
  contact_id: number | null;
  execution_date: string;
  amount: number;
  amount_base?: number | null;
  exchange_rate?: number | null;
  currency_code: string;
  bank_account_id: number | null;
  recipient_name: string | null;
  iban: string | null;
  qr_reference: string | null;
  message: string | null;
  status: string;
  paid_at?: string | null;
  journal_entry_id: number | null;
}

export async function markOutgoingPaid(
  ctx: Ctx,
  record: Row,
  date: string,
  opts?: { amount_base?: number | null; exchange_rate?: number | null },
): Promise<void> {
  const p = record as unknown as OutgoingPaymentRow;
  if (p.status === "paid") throw new AppError("conflict", "Payment is already marked as paid.");
  if (p.status === "cancelled") throw new AppError("conflict", "Cancelled payments cannot be paid.");
  await assertPeriodOpen(ctx, date);

  const accounting = await getSettings(ctx, "accounting");
  const baseCurrency = accounting.base_currency || "CHF";
  const isSalary = !!p.payslip_id;
  const debitAccount = isSalary
    ? await systemAccount(ctx, "salaryPayable")
    : await accountIdByNumber(ctx, SYSTEM_ACCOUNTS.payables);
  const { ledger } = await bankLedger(ctx, p.bank_account_id);
  const bill = p.bill_id
    ? await ctx.db.first<{ exchange_rate: number; amount_paid: number }>("SELECT exchange_rate, amount_paid FROM bills WHERE id = ?", p.bill_id)
    : null;
  const billFx = bill?.exchange_rate || 1;
  const paidBefore = bill?.amount_paid ?? 0;
  // Cumulated, so that partial payments add up to the booked total.
  const bookAmount = Math.round((paidBefore + p.amount) * billFx) - Math.round(paidBefore * billFx);

  let settledBase = bookAmount;
  if (opts?.amount_base !== null && opts?.amount_base !== undefined) {
    settledBase = Math.round(opts.amount_base);
  } else if (opts?.exchange_rate) {
    settledBase = Math.round(p.amount * opts.exchange_rate);
  } else if (p.currency_code && p.currency_code !== baseCurrency) {
    const payFx = await exchangeRateFor(ctx, p.currency_code, date);
    settledBase = Math.round(p.amount * payFx);
  }
  const effectiveFx = p.amount ? settledBase / p.amount : 1;
  const amountForeign = p.currency_code && p.currency_code !== baseCurrency ? p.amount : null;

  const lines: EntryLineInput[] = [
    {
      debit_account_id: debitAccount,
      credit_account_id: ledger,
      amount: settledBase,
      amount_foreign: amountForeign,
      contact_id: p.contact_id,
    },
  ];
  if (p.bill_id && settledBase !== bookAmount) {
    const fxAccount = await systemAccount(ctx, "purchaseExchangeDifferences");
    const diff = settledBase - bookAmount;
    lines.push(
      diff > 0
        ? { debit_account_id: fxAccount, credit_account_id: debitAccount, amount: diff, amount_foreign: 0, description: "Exchange rate difference", contact_id: p.contact_id }
        : { debit_account_id: debitAccount, credit_account_id: fxAccount, amount: -diff, amount_foreign: 0, description: "Exchange rate difference", contact_id: p.contact_id },
    );
  }

  const entryId = await postEntry(ctx, {
    date,
    description: `Payment to ${p.recipient_name ?? "supplier"}${p.message ? ` – ${p.message}` : ""}`,
    type: "bill_payment",
    sourceType: "outgoing_payment",
    sourceId: p.id,
    currency: p.currency_code,
    exchangeRate: effectiveFx,
    lines,
  });
  await patchColumns(ctx, { table: "outgoing_payments" }, p.id, {
    status: "paid",
    paid_at: date,
    amount_base: settledBase,
    exchange_rate: effectiveFx,
    journal_entry_id: entryId,
  });
  if (p.bill_id) await refreshBillStatus(ctx, p.bill_id);
}

export async function cancelOutgoing(ctx: Ctx, record: Row, date?: string): Promise<void> {
  const p = record as unknown as OutgoingPaymentRow;
  if (p.status === "paid" && p.journal_entry_id) {
    const revDate = await resolveReversalDate(ctx, p.paid_at ?? p.execution_date, false, date);
    await reverseEntry(ctx, p.journal_entry_id, revDate, "Payment cancelled");
  }
  await patchColumns(ctx, { table: "outgoing_payments" }, p.id, { status: "cancelled" });
  if (p.bill_id) await refreshBillStatus(ctx, p.bill_id);
}

/** Records an already executed payment on a bill. */
export async function payBill(
  ctx: Ctx,
  record: Row,
  input: {
    date: string;
    amount?: number | null;
    bank_account_id?: number | null;
    amount_base?: number | null;
    exchange_rate?: number | null;
  },
) {
  const bill = record as unknown as BillRow;
  const id = await schedulePayment(ctx, record, { execution_date: input.date, amount: input.amount ?? bill.amount_open, bank_account_id: input.bank_account_id }, { executed: true });
  const payment = await ctx.db.first<Row>("SELECT * FROM outgoing_payments WHERE id = ?", id);
  await markOutgoingPaid(ctx, payment!, input.date, {
    amount_base: input.amount_base,
    exchange_rate: input.exchange_rate,
  });
}

// --------------------------------------------------------------- expenses

export interface ExpenseRow {
  id: number;
  nr: string | null;
  title: string;
  date: string;
  contact_id: number | null;
  amount: number;
  currency_code: string;
  exchange_rate: number;
  tax_id: number | null;
  account_id: number | null;
  payment_account_id: number | null;
  status: string;
  journal_entry_id: number | null;
}

export async function prepareExpense(ctx: Ctx, data: Row, existing: Row | null): Promise<Row> {
  const out: Row = { ...data };
  const accounting = await getSettings(ctx, "accounting");
  const baseCurrency = accounting.base_currency || "CHF";
  if (!existing) {
    out.date ??= today();
    out.currency_code ??= baseCurrency;
    out.account_id ??= await accountIdByNumber(ctx, SYSTEM_ACCOUNTS.adminExpense);
    out.payment_account_id ??= await accountIdByNumber(ctx, SYSTEM_ACCOUNTS.cash);
  }
  const currency = String(out.currency_code ?? existing?.currency_code ?? baseCurrency);
  const expDate = String(out.date ?? existing?.date ?? today());
  const currencyChanged = data.currency_code !== undefined && data.currency_code !== existing?.currency_code;
  const rateProvided = data.exchange_rate !== undefined && data.exchange_rate !== null;
  if (!rateProvided && (!existing || currencyChanged)) {
    out.exchange_rate = currency === baseCurrency ? 1 : await exchangeRateFor(ctx, currency, expDate);
  }
  return out;
}

export async function bookExpense(ctx: Ctx, record: Row): Promise<void> {
  const e = record as unknown as ExpenseRow;
  if (e.status !== "draft") throw new AppError("conflict", "Only draft expenses can be booked.");
  if (!e.amount) throw new AppError("validation", "Enter an amount.", { amount: "Required" });
  await assertPeriodOpen(ctx, e.date, { checkVat: !!e.tax_id });
  const fx = e.exchange_rate || 1;
  const entryId = await postEntry(ctx, {
    date: e.date,
    description: `Expense ${e.nr ?? e.id} – ${e.title}`,
    type: "expense",
    sourceType: "expense",
    sourceId: e.id,
    currency: e.currency_code,
    exchangeRate: fx,
    lines: [
      {
        debit_account_id: e.account_id!,
        credit_account_id: e.payment_account_id!,
        amount: Math.round(e.amount * fx),
        amount_foreign: fx !== 1 ? e.amount : null,
        tax_id: e.tax_id,
        tax_side: e.tax_id ? "debit" : null,
        description: e.title,
        contact_id: e.contact_id,
      },
    ],
  });
  await patchColumns(ctx, { table: "expenses" }, e.id, { status: "booked", journal_entry_id: entryId });
}

export async function revertExpense(ctx: Ctx, record: Row, date?: string): Promise<void> {
  const e = record as unknown as ExpenseRow;
  if (e.journal_entry_id) {
    const revDate = await resolveReversalDate(ctx, e.date, !!e.tax_id, date);
    await reverseEntry(ctx, e.journal_entry_id, revDate, `Revert expense ${e.nr ?? e.id}`);
  }
  await patchColumns(ctx, { table: "expenses" }, e.id, { status: "draft", journal_entry_id: null });
}
