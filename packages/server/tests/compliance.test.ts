import { describe, expect, it } from "vitest";
import { calculateDocument, splitAmount } from "@batzio/core/calc/documents";
import { bvgLimits, calculatePayslip, coordinatedSalary } from "@batzio/core/calc/payroll";
import { vatFromGross, vatFromNet } from "@batzio/core/money";
import { sanitizeSpsText } from "@batzio/core/swiss/qr-bill";
import { createQrReference, isValidQrReference, isValidScorReference } from "@batzio/core/swiss/references";
import {
  accountBalances,
  accountIdByNumber,
  accountLedger,
  balanceSheet,
  carryForwardResult,
  closeBusinessYear,
  incomeStatement,
  postEntry,
  revalueForeignCurrency,
  reverseEntry,
  settleVat,
  trialBalance,
  vatReport,
} from "../src/accounting";
import { verifyAuditLog } from "../src/audit";
import { bookTransaction, exportPain001, importStatements, parseCamt } from "../src/banking";
import { createRecord, deleteRecord, getRecord, runAction, updateRecord } from "../src/crud";
import { openItems } from "../src/dashboard";
import { exportAuditArchive, exportVatXml } from "../src/exports";
import { storeFile } from "../src/files";
import { nextNumber } from "../src/numbering";
import { finalizePayslip, revertPayslip, runPayroll, scheduleSalaryPayment } from "../src/payroll";
import { bookBill, bookExpense, payBill } from "../src/purchases";
import { currentPeriod, reportYears } from "../src/reports";
import { getResource } from "../src/resources/registry";
import { applyCreditNote, createReminder, issueDocument, markSent, recordPayment, revertToDraft, sendReminder, writeOff } from "../src/sales";
import { seedDemo } from "../src/seed";
import { saveSettings } from "../src/settings";
import { makeCtx } from "./helpers/tenant";

/**
 * Swiss bookkeeping and VAT rules the engine must keep (OR 957 ff., GeBüV,
 * MWSTG/MWSTV, BVG/AHVG), checked against worked examples.
 */

describe("report periods", () => {
  it("opens on the business year we are in, also when it is not a calendar year", async () => {
    const ctx = await makeCtx();
    await ctx.db.run("DELETE FROM business_years");
    await ctx.db.run("INSERT INTO business_years (name, start_date, end_date, status) VALUES ('A', '2025-07-01', '2026-06-30', 'open'), ('B', '2026-07-01', '2027-06-30', 'open')");
    const years = await reportYears(ctx);
    expect(years.map((y) => y.label)).toEqual(["2026/27", "2025/26"]);
    expect(currentPeriod(years, "2026-03-31")).toEqual({ from: "2025-07-01", to: "2026-06-30" });
    expect(currentPeriod(years, "2026-07-01")).toEqual({ from: "2026-07-01", to: "2027-06-30" });
    expect(currentPeriod(years, "2024-02-01")).toEqual({ from: "2024-01-01", to: "2024-12-31" });
  });
});

describe("VAT amounts", () => {
  it("matches the ESTV examples for net and gross prices at every 2024+ rate", () => {
    expect(vatFromNet(10_000, 8.1)).toBe(810);
    expect(vatFromGross(10_810, 8.1)).toBe(810);
    expect(vatFromNet(10_000, 2.6)).toBe(260);
    expect(vatFromGross(10_380, 3.8)).toBe(380);
  });

  it("gives a credit note exactly the opposite VAT of its invoice", () => {
    for (const cents of [1, 5, 15, 123, 999, 12_345, 1_850, 6_185]) {
      for (const rate of [8.1, 2.6, 3.8]) {
        expect(vatFromNet(-cents, rate) + vatFromNet(cents, rate)).toBe(0);
        expect(vatFromGross(-cents, rate) + vatFromGross(cents, rate)).toBe(0);
      }
    }
    const invoice = calculateDocument([{ type: "custom", quantity: 3, unit_price: 61.85, tax_rate: 8.1 }], "excl", 0.05);
    const credit = calculateDocument([{ type: "custom", quantity: -3, unit_price: 61.85, tax_rate: 8.1 }], "excl", 0.05);
    expect(credit.totalVat).toBe(-invoice.totalVat);
    expect(credit.total).toBe(-invoice.total);
  });

  it("rounds only the total to 5 Rappen, never the VAT", () => {
    const r = calculateDocument([{ type: "custom", quantity: 1, unit_price: 99.99, tax_rate: 8.1 }], "excl", 0.05);
    expect(r.totalVat).toBe(810); // 8.0992 → 8.10
    expect(r.totalGross).toBe(10_809);
    expect(r.total).toBe(10_810);
    expect(r.rounding).toBe(1);
    const eur = calculateDocument([{ type: "custom", quantity: 1, unit_price: 99.99, tax_rate: 8.1 }], "excl", 0.01);
    expect(eur.total).toBe(10_809);
  });

  it("keeps net + VAT = gross for receipts entered with VAT included", () => {
    for (const cents of [100, 4_250, 8_760, 123_456]) {
      const s = splitAmount(cents, 8.1, "incl");
      expect(s.net + s.vat).toBe(cents);
    }
  });
});

describe("payroll (2026)", () => {
  it("bases BVG on the coordinated salary of the mandatory scheme", () => {
    expect(bvgLimits(2026)).toMatchObject({ entryThreshold: 2_268_000, coordinationDeduction: 2_646_000, maxCoordinated: 6_426_000, minCoordinated: 378_000 });
    expect(coordinatedSalary(8_000_000, 2026)).toBe(5_354_000); // 80'000 − 26'460
    expect(coordinatedSalary(2_000_000, 2026)).toBe(0); // below the entry threshold
    expect(coordinatedSalary(2_800_000, 2026)).toBe(378_000); // at least the minimum
    expect(coordinatedSalary(15_000_000, 2026)).toBe(6_426_000); // capped
    // 2027: threshold 23'040, deduction 26'880, coordinated 3'840 to 65'280.
    expect(coordinatedSalary(2_303_999, 2027)).toBe(0);
    expect(coordinatedSalary(2_304_000, 2027)).toBe(384_000);
    expect(coordinatedSalary(8_000_000, 2027)).toBe(5_312_000);
    expect(coordinatedSalary(15_000_000, 2027)).toBe(6_528_000);
    const slip = calculatePayslip({ gross: 650_000, bvgRate: 5, nbuRate: 0, ktgRate: 0, withholdingTaxRate: 0, childAllowance: 0, bvgAnnualSalary: 650_000 * 13 });
    // (84'500 − 26'460) / 12 × 5 % = 241.83 → 241.85
    expect(slip.bvg).toBe(24_185);
  });

  it("deducts AHV/IV/EO and ALV at the 2026 rates, ALV up to the ceiling", () => {
    const slip = calculatePayslip({ gross: 1_500_000, bvgRate: 0, nbuRate: 0, ktgRate: 0, withholdingTaxRate: 0, childAllowance: 0 });
    expect(slip.ahv).toBe(79_500); // 5.3 %
    expect(slip.alv).toBe(13_585); // 1.1 % of 12'350
  });

  it("charges withholding tax on family allowances too, social contributions not", () => {
    const slip = calculatePayslip({ gross: 500_000, bvgRate: 0, nbuRate: 0, ktgRate: 0, withholdingTaxRate: 10, childAllowance: 21_500 });
    expect(slip.ahv).toBe(26_500);
    expect(slip.withholding_tax).toBe(52_150);
    expect(slip.net).toBe(500_000 - slip.totalDeductions + 21_500);
  });
});

describe("books", () => {
  it("stay balanced and every VAT return adds up", async () => {
    const ctx = await makeCtx();
    await seedDemo(ctx);
    const year = new Date().getFullYear();
    const tb = await trialBalance(ctx, `${year}-01-01`, `${year}-12-31`);
    const debit = tb.rows.reduce((s: number, r: { debit: number }) => s + r.debit, 0);
    const credit = tb.rows.reduce((s: number, r: { credit: number }) => s + r.credit, 0);
    expect(debit).toBe(credit);
    const vat = await vatReport(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(vat.digits["299"]).toBe(vat.digits["200"] - vat.digits["289"]);
    expect(vat.digits["399"]).toBe(vat.digits["303_tax"] + vat.digits["313_tax"] + vat.digits["343_tax"]);
    expect(vat.digits["500"] - vat.digits["510"]).toBe(vat.digits["399"] - vat.digits["479"]);
  });

  it("never change once booked: corrections are reversals", async () => {
    const ctx = await makeCtx();
    const date = `${new Date().getFullYear()}-03-31`;
    const cash = await accountIdByNumber(ctx, "1000");
    const office = await accountIdByNumber(ctx, "6500");
    const id = await postEntry(ctx, { date, description: "Office supplies", type: "manual", locked: true, lines: [{ debit_account_id: office, credit_account_id: cash, amount: 4_250 }] });
    const entries = getResource("journal_entries")!;
    await expect(updateRecord(ctx, entries, id, { description: "Changed" })).rejects.toThrow(/locked/i);
    await expect(deleteRecord(ctx, entries, id)).rejects.toThrow(/reversal/i);
    const reversal = await reverseEntry(ctx, id, date);
    const lines = (await getRecord(ctx, entries, reversal)).lines as { debit_account_id: number; credit_account_id: number; amount: number }[];
    expect(lines[0]).toMatchObject({ debit_account_id: cash, credit_account_id: office, amount: 4_250 });
  });

  it("refuse anything dated in a closed business year", async () => {
    const ctx = await makeCtx();
    const year = await ctx.db.first<{ id: number; start_date: string }>("SELECT id, start_date FROM business_years ORDER BY start_date LIMIT 1");
    await closeBusinessYear(ctx, year!.id);
    const cash = await accountIdByNumber(ctx, "1000");
    const office = await accountIdByNumber(ctx, "6500");
    await expect(postEntry(ctx, { date: year!.start_date, description: "Late", type: "manual", lines: [{ debit_account_id: office, credit_account_id: cash, amount: 100 }] })).rejects.toThrow(/closed/);
  });

  it("keep receipts of booked records (ten years, Art. 958f CO)", async () => {
    const ctx = await makeCtx();
    const supplier = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "Papeterie AG", is_supplier: true });
    const receipt = await storeFile(ctx, { name: "receipt.pdf", type: "application/pdf", bytes: new TextEncoder().encode("%PDF receipt").buffer as ArrayBuffer });
    const bill = await createRecord(ctx, getResource("bills")!, { contact_id: supplier.id, file_id: receipt.id, lines: [{ text: "Paper", amount: 42.5 }] });
    await runAction(ctx, getResource("bills")!, Number(bill.id), "book");
    await expect(deleteRecord(ctx, getResource("files")!, receipt.id)).rejects.toThrow(/958f/);
    const draft = await storeFile(ctx, { name: "draft.pdf", type: "application/pdf", bytes: new TextEncoder().encode("%PDF draft").buffer as ArrayBuffer });
    await deleteRecord(ctx, getResource("files")!, draft.id);
  });

  it("keep an unbroken, tamper-evident trail of every change (GeBüV)", async () => {
    const ctx = await makeCtx();
    await seedDemo(ctx);
    const v = await verifyAuditLog(ctx);
    expect(v.ok).toBe(true);
    expect(v.checked).toBeGreaterThan(50);
  });

  it("reverses CapEx/asset and liability VAT entries without doubling VAT", async () => {
    const ctx = await makeCtx();
    const year = new Date().getUTCFullYear();
    const supplier = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "IT Hardware AG", is_supplier: true });
    const vi81 = (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = 'VI81'"))!;
    const acc1520 = await accountIdByNumber(ctx, "1520");
    const bill = await createRecord(ctx, getResource("bills")!, {
      contact_id: supplier.id,
      date: `${year}-04-10`,
      vat_mode: "incl",
      lines: [{ text: "Laptop", amount: 5405, tax_id: vi81, account_id: acc1520 }],
    });
    await bookBill(ctx, await getRecord(ctx, getResource("bills")!, Number(bill.id)));
    await runAction(ctx, getResource("bills")!, Number(bill.id), "cancel");
    const bal = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(bal.find((b) => b.number === "1520")?.balance ?? 0).toBe(0);
    expect(bal.find((b) => b.number === "1171")?.balance ?? 0).toBe(0);
    expect(bal.find((b) => b.number === "2000")?.balance ?? 0).toBe(0);

    // Also customer prepayment liability 2030 + UN81 reversal
    const un81 = (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = 'UN81'"))!;
    const acc1020 = await accountIdByNumber(ctx, "1020");
    const acc2030 = await accountIdByNumber(ctx, "2030");
    const prepayId = await postEntry(ctx, {
      date: `${year}-05-01`,
      description: "Customer prepayment",
      type: "manual",
      lines: [{ debit_account_id: acc1020, credit_account_id: acc2030, amount: 108_100, tax_id: un81 }],
    });
    await reverseEntry(ctx, prepayId, `${year}-05-02`);
    const bal2 = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(bal2.find((b) => b.number === "2030")?.balance ?? 0).toBe(0);
    expect(bal2.find((b) => b.number === "2200")?.balance ?? 0).toBe(0);
  });

  it("enforces GeBüV immutability: VAT period locks, lock action, reopen via reversal, sent/issued guards", async () => {
    const ctx = await makeCtx();
    const year = new Date().getUTCFullYear();
    const cash = await accountIdByNumber(ctx, "1000");
    const rev = await accountIdByNumber(ctx, "3400");
    const un81 = (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = 'UN81'"))!;

    // Manual entry lock action
    const entry = await createRecord(ctx, getResource("journal_entries")!, {
      date: `${year}-02-15`,
      description: "Cash sale",
      lines: [{ debit_account_id: cash, credit_account_id: rev, amount: 108.1, tax_id: un81 }],
    });
    await runAction(ctx, getResource("journal_entries")!, Number(entry.id), "lock");
    await expect(updateRecord(ctx, getResource("journal_entries")!, Number(entry.id), { description: "Tamper" })).rejects.toThrow(/locked/i);

    // Submitted VAT period blocks new VAT postings and period edits/deletes
    const q1 = (await ctx.db.first<{ id: number }>("SELECT id FROM vat_periods ORDER BY start_date LIMIT 1"))!;
    await runAction(ctx, getResource("vat_periods")!, q1.id, "submit");
    await expect(updateRecord(ctx, getResource("vat_periods")!, q1.id, { name: "Tampered Q1" })).rejects.toThrow(/submitted/i);
    await expect(deleteRecord(ctx, getResource("vat_periods")!, q1.id)).rejects.toThrow(/submitted/i);
    await expect(
      postEntry(ctx, { date: `${year}-03-15`, description: "Late Q1 VAT", type: "manual", lines: [{ debit_account_id: cash, credit_account_id: rev, amount: 10_810, tax_id: un81 }] }),
    ).rejects.toThrow(/VAT period/i);

    // Reopening a closed business year reverses (never deletes) the closing entry
    const by = (await ctx.db.first<{ id: number }>("SELECT id FROM business_years ORDER BY start_date LIMIT 1"))!;
    const closed = await closeBusinessYear(ctx, by.id);
    expect(closed.entryId).toBeTruthy();
    await runAction(ctx, getResource("business_years")!, by.id, "reopen");
    const stillExists = await ctx.db.first<{ id: number }>("SELECT id FROM journal_entries WHERE id = ?", closed.entryId);
    expect(stillExists).toBeTruthy();
    const reversalRow = await ctx.db.first<{ id: number }>("SELECT id FROM journal_entries WHERE reversal_of_id = ?", closed.entryId);
    expect(reversalRow).toBeTruthy();

    // Sent invoice cannot be reverted to draft; reverted unsent invoice cannot be deleted
    const cust = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "Kunde AG" });
    const inv1 = await createRecord(ctx, getResource("invoices")!, { contact_id: cust.id, date: `${year}-05-10`, positions: [{ type: "custom", text: "Work", quantity: 1, unit_price: 100 }] });
    await issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv1.id)));
    await markSent(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv1.id)));
    await expect(revertToDraft(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv1.id)))).rejects.toThrow(/Sent invoices/i);

    const inv2 = await createRecord(ctx, getResource("invoices")!, { contact_id: cust.id, date: `${year}-05-11`, positions: [{ type: "custom", text: "Work", quantity: 1, unit_price: 100 }] });
    await issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv2.id)));
    await revertToDraft(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv2.id)));
    await expect(deleteRecord(ctx, getResource("invoices")!, Number(inv2.id))).rejects.toThrow(/already issued/i);
  });

  it("keeps yearly journal sequence counters isolated across fiscal year transitions", async () => {
    const ctx = await makeCtx();
    const n1 = await nextNumber(ctx, "journal", new Date("2026-12-30T12:00:00Z"));
    const n2 = await nextNumber(ctx, "journal", new Date("2027-01-02T12:00:00Z"));
    const n3 = await nextNumber(ctx, "journal", new Date("2026-12-31T12:00:00Z"));
    const n4 = await nextNumber(ctx, "journal", new Date("2027-01-03T12:00:00Z"));
    expect(n1).toBe("2026-00001");
    expect(n2).toBe("2027-00001");
    expect(n3).toBe("2026-00002");
    expect(n4).toBe("2027-00002");
  });

  it("handles foreign currency auto-rates, realized FX gain/loss (3806/4906), and year-end revaluation", async () => {
    const ctx = await makeCtx();
    const year = new Date().getUTCFullYear();
    await createRecord(ctx, getResource("exchange_rates")!, { currency_code: "EUR", date: `${year}-05-01`, rate: 0.95 });
    await createRecord(ctx, getResource("exchange_rates")!, { currency_code: "EUR", date: `${year}-06-01`, rate: 0.98 });

    const cust = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "EU Kunde GmbH", country_code: "DE" });
    const inv = await createRecord(ctx, getResource("invoices")!, {
      contact_id: cust.id,
      date: `${year}-05-10`,
      currency_code: "EUR",
      vat_mode: "none",
      positions: [{ type: "custom", text: "Consulting", quantity: 1, unit_price: 1000 }],
    });
    expect(Number(inv.exchange_rate)).toBe(0.95);
    await issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv.id)));
    // Pay at 0.98 → CHF 980 received vs CHF 950 booked = CHF 30 FX gain on 3806
    await recordPayment(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv.id)), { date: `${year}-06-05`, amount: 100_000, amount_base: 98_000 });
    const bal = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(bal.find((b) => b.number === "1100")?.balance ?? 0).toBe(0);
    expect(bal.find((b) => b.number === "1020")?.balance ?? 0).toBe(98_000);
    expect(bal.find((b) => b.number === "3806")?.balance ?? 0).toBe(3_000);

    // EUR supplier bill booked at 0.95, paid at 0.98 → CHF 30 FX loss on 4906
    const sup = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "EU Vendor GmbH", is_supplier: true, iban: "DE89370400440532013000", country_code: "DE" });
    const bill = await createRecord(ctx, getResource("bills")!, {
      contact_id: sup.id,
      date: `${year}-05-15`,
      currency_code: "EUR",
      vat_mode: "excl",
      lines: [{ text: "Hosting", amount: 500 }],
    });
    expect(Number(bill.exchange_rate)).toBe(0.95);
    await bookBill(ctx, await getRecord(ctx, getResource("bills")!, Number(bill.id)));
    await payBill(ctx, await getRecord(ctx, getResource("bills")!, Number(bill.id)), { date: `${year}-06-10` });
    const bal2 = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(bal2.find((b) => b.number === "2000")?.balance ?? 0).toBe(0);
    expect(bal2.find((b) => b.number === "4906")?.balance ?? 0).toBe(1_500);

    // Foreign expense converts to CHF
    const exp = await createRecord(ctx, getResource("expenses")!, { title: "EU train", date: `${year}-06-12`, currency_code: "EUR", amount: 100 });
    expect(Number(exp.exchange_rate)).toBe(0.98);
    await bookExpense(ctx, await getRecord(ctx, getResource("expenses")!, Number(exp.id)));
    const bal3 = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(bal3.find((b) => b.number === "6500")?.balance ?? 0).toBe(9_800);

    // Foreign currency account year-end revaluation is idempotent
    const eurBank = await createRecord(ctx, getResource("accounts")!, { number: "1021", name: "EUR Bank", type: "asset", currency_code: "EUR" });
    const cap = await accountIdByNumber(ctx, "2800");
    await postEntry(ctx, {
      date: `${year}-05-01`,
      description: "EUR deposit",
      type: "manual",
      currency: "EUR",
      exchangeRate: 0.95,
      lines: [{ debit_account_id: Number(eurBank.id), credit_account_id: cap, amount: 95_000, amount_foreign: 100_000 }],
    });
    const r1 = await revalueForeignCurrency(ctx, `${year}-12-31`);
    expect(r1).toBeTruthy();
    const r2 = await revalueForeignCurrency(ctx, `${year}-12-31`);
    expect(r2).toBeNull();
  });

  it("applies cumulative YTD ALV/UVG ceiling, age/hours rules, salary clearing 2050, and split social accounts", async () => {
    // 10'000/mo × 13 = 130'000/yr (< 148'200 ceiling): December 20'000 must NOT be capped at 12'350
    const dec = calculatePayslip({
      gross: 2_000_000,
      bvgRate: 5,
      bvgEmployerRate: 6,
      nbuRate: 1.0,
      ktgRate: 0.5,
      withholdingTaxRate: 0,
      childAllowance: 0,
      ytdGrossBefore: 11_000_000,
      ytdAlvBaseBefore: 11_000_000,
      employedMonthsInYear: 12,
    });
    expect(dec.alv).toBe(22_000); // 1.1% of full 20'000 (not capped at 12'350!)
    expect(dec.employer.ktg).toBe(10_000); // 50/50 employer KTG share
    expect(dec.employer.bvg).toBeGreaterThan(dec.bvg);

    // Part-time < 8h/week exempt from NBU
    const pt = calculatePayslip({ gross: 100_000, bvgRate: 0, nbuRate: 1.2, ktgRate: 0, withholdingTaxRate: 0, childAllowance: 0, weeklyHours: 6 });
    expect(pt.nbu).toBe(0);

    // Retired 65+ gets CHF 1'400/mo Freibetrag & ALV exemption
    const ret = calculatePayslip({ gross: 300_000, bvgRate: 0, nbuRate: 0, ktgRate: 0, withholdingTaxRate: 0, childAllowance: 0, retired: true });
    expect(ret.alv).toBe(0);
    expect(ret.ahv).toBe(8_480); // 5.3% of (3'000 - 1'400) = 84.80

    // The reference age counts from the month after the 65th birthday, not from January.
    const turning65 = (payMonth: number) =>
      calculatePayslip({ gross: 300_000, bvgRate: 0, nbuRate: 0, ktgRate: 0, withholdingTaxRate: 0, childAllowance: 0, birthday: "1961-06-15", payYear: 2026, payMonth });
    expect(turning65(6).ahv).toBe(15_900);
    expect(turning65(6).alv).toBeGreaterThan(0);
    expect(turning65(7).ahv).toBe(8_480);
    expect(turning65(7).alv).toBe(0);

    // Payroll finalization credits 2050 (not 1020) and splits 2270/2271/2272/2273
    const ctx = await makeCtx();
    const year = new Date().getUTCFullYear();
    await ctx.db.run("UPDATE bank_accounts SET iban = 'CH9300762011623852957', bic = 'ZKBKCHZZ80A' WHERE is_default = 1");
    await saveSettings(ctx, "company", { name: "Test GmbH", postcode: "8001", city: "Zürich", country_code: "CH" });
    await createRecord(ctx, getResource("employees")!, {
      firstname: "Lukas",
      lastname: "Brunner",
      entry_date: `${year}-01-01`,
      monthly_salary: 10000,
      thirteenth_salary: true,
      bvg_rate: 5,
      nbu_rate: 1.0,
      ktg_rate: 0.5,
      iban: "CH5604835012345678009",
    });
    await runPayroll(ctx, year, 1);
    const slip = (await ctx.db.first<{ id: number }>("SELECT id FROM payslips WHERE month = 1"))!;
    await finalizePayslip(ctx, await getRecord(ctx, getResource("payslips")!, slip.id));
    const bal = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(bal.find((b) => b.number === "1020")?.balance ?? 0).toBe(0); // Bank NOT credited yet!
    expect(bal.find((b) => b.number === "2050")?.balance ?? 0).toBeGreaterThan(0);
    expect(bal.find((b) => b.number === "2271")?.balance ?? 0).toBeGreaterThan(0);
    expect(bal.find((b) => b.number === "2272")?.balance ?? 0).toBeGreaterThan(0);
    expect(bal.find((b) => b.number === "2273")?.balance ?? 0).toBeGreaterThan(0);
    expect(bal.find((b) => b.number === "5720")?.balance ?? 0).toBeGreaterThan(0);
    expect(bal.find((b) => b.number === "5740")?.balance ?? 0).toBeGreaterThan(0);

    // Schedule SALA pain.001 payment and mark paid → clears 2050 against 1020
    const payId = await scheduleSalaryPayment(ctx, await getRecord(ctx, getResource("payslips")!, slip.id));
    const bankId = (await ctx.db.value<number>("SELECT id FROM bank_accounts WHERE is_default = 1"))!;
    const pain = await exportPain001(ctx, bankId, [payId]);
    expect(pain.xml).toContain("<Cd>SALA</Cd>");
    expect(pain.xml).toContain("<PstlAdr>");
    await runAction(ctx, getResource("outgoing_payments")!, payId, "mark_paid", { date: `${year}-01-31` });
    const balAfter = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(balAfter.find((b) => b.number === "2050")?.balance ?? 0).toBe(0);

    // A payslip whose salary went out cannot quietly turn back into a draft.
    await expect(revertPayslip(ctx, await getRecord(ctx, getResource("payslips")!, slip.id))).rejects.toThrow("already exported or paid");
  });

  it("supports Bezugsteuer (383), 220 vs 221, Saldosteuersatz (323), mixed-VAT Skonto/write-off, and Umsatzabstimmung", async () => {
    const ctx = await makeCtx();
    const year = new Date().getUTCFullYear();
    const cust = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "Mixed Corp" });
    const sup = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "Foreign Cloud Inc", is_supplier: true, country_code: "US" });
    const un81 = (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = 'UN81'"))!;
    const ur26 = (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = 'UR26'"))!;
    const uex = (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = 'UEX'"))!;
    const ual = (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = 'UAL'"))!;
    const bs81 = (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = 'BS81'"))!;

    // Export (220) + Abroad (221) + Mixed VAT invoice with Skonto
    const expInv = await createRecord(ctx, getResource("invoices")!, {
      contact_id: cust.id,
      date: `${year}-04-05`,
      positions: [
        { type: "custom", text: "Export goods", quantity: 1, unit_price: 500, tax_id: uex },
        { type: "custom", text: "Foreign service", quantity: 1, unit_price: 300, tax_id: ual },
      ],
    });
    await issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(expInv.id)));

    const mixInv = await createRecord(ctx, getResource("invoices")!, {
      contact_id: cust.id,
      date: `${year}-04-10`,
      positions: [
        { type: "custom", text: "Consulting", quantity: 1, unit_price: 1000, tax_id: un81 },
        { type: "custom", text: "Books", quantity: 1, unit_price: 1000, tax_id: ur26 },
        { type: "custom", text: "Optional huge", quantity: 1, unit_price: 99999, tax_id: uex, is_optional: true },
      ],
    });
    await issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(mixInv.id)));
    // 10% cash discount across BOTH 8.1% and 2.6%
    await recordPayment(ctx, await getRecord(ctx, getResource("invoices")!, Number(mixInv.id)), {
      date: `${year}-04-15`,
      amount: 21_070,
      is_cash_discount: true,
    });
    // Write off remainder across BOTH 8.1% and 2.6%
    await writeOff(ctx, await getRecord(ctx, getResource("invoices")!, Number(mixInv.id)), `${year}-04-20`);

    // Reverse charge (Bezugsteuer 383)
    const bsBill = await createRecord(ctx, getResource("bills")!, {
      contact_id: sup.id,
      date: `${year}-04-12`,
      vat_mode: "excl",
      lines: [{ text: "AWS cloud", amount: 1000, tax_id: bs81 }],
    });
    await bookBill(ctx, await getRecord(ctx, getResource("bills")!, Number(bsBill.id)));

    const vr = await vatReport(ctx, `${year}-04-01`, `${year}-06-30`);
    expect(vr.digits["220"]).toBe(50_000);
    expect(vr.digits["221"]).toBe(30_000);
    expect(vr.digits["383"]).toBe(100_000);
    expect(vr.digits["383_tax"]).toBe(8_100);
    expect(vr.digits["400"]).toBe(8_100);
    // Mixed invoice fully discounted + written off → 303_tax and 313_tax both reduced back to 0!
    expect(vr.digits["303_tax"]).toBe(0);
    expect(vr.digits["313_tax"]).toBe(0);
    expect(vr.digits["500"]).toBe(0);
    expect(vr.digits["510"]).toBe(0);
    expect(vr.reconciliation).toBeDefined();

    // Settle VAT clears both 2200 and 1170
    const settledId = await settleVat(ctx, `${year}-04-01`, `${year}-06-30`);
    expect(settledId).toBeTruthy();

    // ESTV XML export (eCH-0217)
    await expect(exportVatXml(ctx, `${year}-04-01`, `${year}-06-30`)).rejects.toThrow(/VAT number/);
    await saveSettings(ctx, "company", { vat_number: "CHE-109.322.551 MWST" });
    const vatXml = await exportVatXml(ctx, `${year}-04-01`, `${year}-06-30`);
    const compact = vatXml.xml.replace(/\s*\n\s*/g, "");
    expect(compact).toContain("<eCH-0217:uid>CHE109322551</eCH-0217:uid>");
    expect(compact).toContain("<eCH-0217:acquisitionTax><eCH-0217:taxRate>8.10</eCH-0217:taxRate><eCH-0217:turnover>1000.00</eCH-0217:turnover></eCH-0217:acquisitionTax>");
    expect(compact).toContain("<eCH-0217:payableTax>0.00</eCH-0217:payableTax>");

    // Saldosteuersatz (SSS) mode
    await saveSettings(ctx, "accounting", { vat_method: "net_tax_rate", vat_net_tax_rate_1: 6.2 });
    const sssInv = await createRecord(ctx, getResource("invoices")!, {
      contact_id: cust.id,
      date: `${year}-07-10`,
      positions: [{ type: "custom", text: "Service", quantity: 1, unit_price: 1000, tax_id: un81 }],
    });
    await issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(sssInv.id)));
    const sss = await vatReport(ctx, `${year}-07-01`, `${year}-09-30`);
    expect(sss.method).toBe("net_tax_rate");
    expect(sss.digits["479"]).toBe(0);
    expect(sss.digits["323_tax"]).toBe(Math.round((108_100 * 6.2) / 100));
  });

  it("fixes QR prefix placement, SPS charset, SCOR persistence, camt.053 edge cases, overpayments & reminder fees", async () => {
    // BESR-ID prefix stays on the left, zero-padded in the middle
    const qrRef = createQrReference("12345", "210000");
    expect(qrRef).toHaveLength(27);
    expect(qrRef.startsWith("21000000000000000000012345")).toBe(true);
    expect(isValidQrReference(qrRef)).toBe(true);
    expect(sanitizeSpsText("Rechnung – März ’26 🚀", 40)).toBe("Rechnung - März '26");

    // camt.053: NOTPROVIDED never collapses transactions, RvslInd flips sign, PDNG skipped, OPBD/CLBD parsed
    const camtXml = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt>
      <Acct><Id><IBAN>CH9300762011623852957</IBAN></Id></Acct>
      <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
      <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">1200.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
      <Ntry><Amt Ccy="CHF">100.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-05-01</Dt></BookgDt>
        <NtryDtls><TxDtls><Refs><EndToEndId>NOTPROVIDED</EndToEndId></Refs><Amt Ccy="CHF">100.00</Amt><RmtInf><Ustrd>First</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
      <Ntry><Amt Ccy="CHF">150.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-05-02</Dt></BookgDt>
        <NtryDtls><TxDtls><Refs><EndToEndId>NOTPROVIDED</EndToEndId></Refs><Amt Ccy="CHF">150.00</Amt><RmtInf><Ustrd>Second</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
      <Ntry><Amt Ccy="CHF">50.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><RvslInd>true</RvslInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-05-03</Dt></BookgDt></Ntry>
      <Ntry><Amt Ccy="CHF">999.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>PDNG</Cd></Sts><BookgDt><Dt>2026-05-04</Dt></BookgDt></Ntry>
    </Stmt></BkToCstmrStmt></Document>`;
    const [stmt] = await parseCamt(camtXml);
    expect(stmt.openingBalance).toBe(100_000);
    expect(stmt.closingBalance).toBe(120_000);
    expect(stmt.transactions).toHaveLength(3);
    expect(stmt.transactions[0].externalId).not.toBe("NOTPROVIDED");
    expect(stmt.transactions[0].externalId).not.toBe(stmt.transactions[1].externalId);
    expect(stmt.transactions[2].amount).toBe(-5_000); // Reversed CRDT → negative

    // SCOR reference persisted on non-QR-IBAN invoice + overpayment booked to 2030 + reminder fee booked
    const ctx = await makeCtx();
    const year = new Date().getUTCFullYear();
    await ctx.db.run("UPDATE bank_accounts SET iban = 'CH9300762011623852957', qr_iban = NULL WHERE is_default = 1");
    const cust = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "Kunde AG" });
    const inv = await createRecord(ctx, getResource("invoices")!, {
      contact_id: cust.id,
      date: `${year}-05-01`,
      vat_mode: "none",
      positions: [{ type: "custom", text: "Service", quantity: 1, unit_price: 100 }],
    });
    const issued = await issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv.id)));
    expect(isValidScorReference(issued.qr_reference)).toBe(true);

    // Send reminder with CHF 20 fee → books Debit 1100 / Credit 3600 and updates amount_open to CHF 120
    await createReminder(ctx, await getRecord(ctx, getResource("invoices")!, issued.id)); // level 1 (fee 0)
    const rem2Id = await createReminder(ctx, await getRecord(ctx, getResource("invoices")!, issued.id)); // level 2 (fee 20)
    await sendReminder(ctx, rem2Id);
    const afterRem = await getRecord(ctx, getResource("invoices")!, issued.id);
    expect(afterRem.amount_open).toBe(12_000);

    // Customer pays CHF 150 (CHF 30 overpayment) → Bank 1020 gets full CHF 150, 2030 gets CHF 30
    const bankId = (await ctx.db.value<number>("SELECT id FROM bank_accounts WHERE is_default = 1"))!;
    const imp = await importStatements(ctx, [{
      iban: "CH9300762011623852957",
      transactions: [{ bookingDate: `${year}-05-20`, valueDate: `${year}-05-20`, amount: 15_000, currency: "CHF", counterparty: "Kunde AG", counterpartyIban: null, reference: issued.qr_reference, remittance: null, externalId: "SCOR-OVERPAY-1" }],
    }], { bankAccountId: bankId });
    expect(imp.suggested).toBe(1);
    const txId = (await ctx.db.value<number>("SELECT id FROM bank_transactions WHERE external_id = 'SCOR-OVERPAY-1'"))!;
    await bookTransaction(ctx, txId, { type: "invoice", id: issued.id });
    const bal = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(bal.find((b) => b.number === "1020")?.balance ?? 0).toBe(15_000);
    expect(bal.find((b) => b.number === "1100")?.balance ?? 0).toBe(0);
    expect(bal.find((b) => b.number === "2030")?.balance ?? 0).toBe(3_000);
  });

  it("closes break-even years, carries forward 2979, keeps atomic issuing, historical OP-Liste, 5-digit P&L, retention & archive", async () => {
    const ctx = await makeCtx();
    const year = new Date().getUTCFullYear();
    const cash = await accountIdByNumber(ctx, "1000");
    const rev = await accountIdByNumber(ctx, "3400");
    const exp = await accountIdByNumber(ctx, "6500");

    // Break-even closing (profit === 0 still closes P&L accounts!)
    await postEntry(ctx, { date: `${year}-03-01`, description: "Rev", type: "manual", lines: [{ debit_account_id: cash, credit_account_id: rev, amount: 50_000 }] });
    await postEntry(ctx, { date: `${year}-03-02`, description: "Exp", type: "manual", lines: [{ debit_account_id: exp, credit_account_id: cash, amount: 50_000 }] });
    const by = (await ctx.db.first<{ id: number }>("SELECT id FROM business_years ORDER BY start_date LIMIT 1"))!;
    const closed = await closeBusinessYear(ctx, by.id);
    expect(closed.profit).toBe(0);
    expect(closed.entryId).toBeTruthy();
    const postClose = await accountBalances(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(postClose.find((b) => b.number === "3400")?.balance ?? 0).toBe(0);
    expect(postClose.find((b) => b.number === "6500")?.balance ?? 0).toBe(0);

    // Atomic issuing failure in closed year leaves invoice in draft
    const cust = await createRecord(ctx, getResource("contacts")!, { type: "company", name_1: "Late GmbH" });
    const badInv = await createRecord(ctx, getResource("invoices")!, { contact_id: cust.id, date: `${year}-06-01`, positions: [{ type: "custom", text: "Late", quantity: 1, unit_price: 100 }] });
    await expect(issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(badInv.id)))).rejects.toThrow(/closed/i);
    expect((await getRecord(ctx, getResource("invoices")!, Number(badInv.id))).status).toBe("draft");

    // Reopen and verify historical OP-Liste + credit notes + 5-digit P&L + opening balance + file retention + UID validation + archive
    await runAction(ctx, getResource("business_years")!, by.id, "reopen");
    await expect(saveSettings(ctx, "company", { vat_number: "CHE-123.456.789 MWST" })).rejects.toThrow(/UID/i);

    const acc5 = await createRecord(ctx, getResource("accounts")!, { number: "34000", name: "SaaS Revenue", type: "revenue" });
    await postEntry(ctx, { date: `${year}-05-01`, description: "SaaS", type: "manual", lines: [{ debit_account_id: cash, credit_account_id: Number(acc5.id), amount: 25_000 }] });
    const pl = await incomeStatement(ctx, `${year}-01-01`, `${year}-12-31`);
    const bs = await balanceSheet(ctx, `${year}-12-31`);
    expect(pl.result?.amount).toBe(25_000);
    expect(bs.balanced).toBe(true);

    // Account type mutation blocked once postings exist
    await expect(updateRecord(ctx, getResource("accounts")!, Number(acc5.id), { type: "expense" })).rejects.toThrow(/Account type/i);

    // Opening balance dated Jan 1 shows in opening, not period movement
    const acc9100 = await accountIdByNumber(ctx, "9100");
    const acc2800 = await accountIdByNumber(ctx, "2800");
    await postEntry(ctx, {
      date: `${year}-01-01`,
      description: "Opening",
      type: "opening",
      lines: [
        { debit_account_id: cash, credit_account_id: acc9100, amount: 100_000 },
        { debit_account_id: acc9100, credit_account_id: acc2800, amount: 100_000 },
      ],
    });
    const led = await accountLedger(ctx, cash, `${year}-01-01`, `${year}-12-31`);
    expect(led.opening).toBe(100_000);

    // Historical OP-Liste as of May 15 includes open invoice & credit note before June payment, and credit note offsetting works
    const inv = await createRecord(ctx, getResource("invoices")!, { contact_id: cust.id, date: `${year}-05-10`, vat_mode: "none", positions: [{ type: "custom", text: "A", quantity: 1, unit_price: 200 }] });
    await issueDocument(ctx, await getRecord(ctx, getResource("invoices")!, Number(inv.id)));
    const cn = await createRecord(ctx, getResource("credit_notes")!, { contact_id: cust.id, date: `${year}-05-12`, vat_mode: "none", positions: [{ type: "custom", text: "Credit", quantity: 1, unit_price: 50 }] });
    await issueDocument(ctx, await getRecord(ctx, getResource("credit_notes")!, Number(cn.id)));
    await applyCreditNote(ctx, await getRecord(ctx, getResource("credit_notes")!, Number(cn.id)), Number(inv.id), `${year}-06-01`);
    const opMay = await openItems(ctx, "receivables", `${year}-05-15`);
    expect(opMay.items.reduce((s, i) => s + i.open, 0)).toBe(15_000); // 200 invoice - 50 open credit note!
    const opJun = await openItems(ctx, "receivables", `${year}-06-15`);
    expect(opJun.items.reduce((s, i) => s + i.open, 0)).toBe(15_000); // 150 invoice after offset, 0 credit note

    // File retention on journal_entries.file_id & ref_type unlink guard
    const f = await storeFile(ctx, { name: "voucher.pdf", type: "application/pdf", bytes: new TextEncoder().encode("%PDF-v").buffer as ArrayBuffer });
    const je = await createRecord(ctx, getResource("journal_entries")!, {
      date: `${year}-07-01`,
      description: "With voucher",
      file_id: f.id,
      lines: [{ debit_account_id: exp, credit_account_id: cash, amount: 10 }],
    });
    await runAction(ctx, getResource("journal_entries")!, Number(je.id), "lock");
    await expect(deleteRecord(ctx, getResource("files")!, f.id)).rejects.toThrow(/958f/);

    // Carry forward 2979 after closing + GeBüV audit archive
    await closeBusinessYear(ctx, by.id);
    const cfId = await carryForwardResult(ctx, { date: `${year + 1}-01-01`, reserveAmount: 1_000, dividendAmount: 0 });
    expect(cfId).toBeTruthy();
    const archive = await exportAuditArchive(ctx, year);
    expect((archive.audit_verification as { ok: boolean }).ok).toBe(true);
    expect((archive.vouchers as unknown[]).length).toBeGreaterThanOrEqual(1);
  });
});
