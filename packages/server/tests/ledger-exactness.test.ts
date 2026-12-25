import { describe, expect, it } from "vitest";
import { accountBalances, balanceSheet, closeBusinessYear, incomeStatement, revalueForeignCurrency, settleVat, vatReport } from "../src/accounting";
import { createRecord, getRecord } from "../src/crud";
import type { Ctx } from "../src/ctx";
import { bookBill, payBill } from "../src/purchases";
import { getResource } from "../src/resources/registry";
import type { Row } from "../src/resources/types";
import { issueDocument, recordPayment, writeOff } from "../src/sales";
import { saveSettings } from "../src/settings";
import { makeCtx } from "./helpers/tenant";

const YEAR = new Date().getUTCFullYear();
const res = (name: string) => getResource(name)!;
const tax = async (ctx: Ctx, code: string) => (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = ?", code))!;
const customer = (ctx: Ctx) => createRecord(ctx, res("contacts"), { type: "company", name_1: "Kunde AG" });
const supplier = (ctx: Ctx, extra: Row = {}) => createRecord(ctx, res("contacts"), { type: "company", name_1: "Lieferant AG", is_supplier: true, iban: "CH9300762011623852957", ...extra });
const reload = (ctx: Ctx, name: string, r: Row) => getRecord(ctx, res(name), Number(r.id));

async function invoice(ctx: Ctx, input: Row): Promise<Row> {
  const inv = await createRecord(ctx, res("invoices"), input);
  await issueDocument(ctx, await reload(ctx, "invoices", inv));
  return inv;
}
const pay = async (ctx: Ctx, inv: Row, input: Parameters<typeof recordPayment>[2]) => recordPayment(ctx, await reload(ctx, "invoices", inv), input);
const balanceOf = async (ctx: Ctx, number: string) => (await accountBalances(ctx, `${YEAR}-01-01`, `${YEAR}-12-31`)).find((b) => b.number === number)?.balance ?? 0;

describe("foreign currency", () => {
  it("shows unrealised FX results in the income statement and closes them with the year", async () => {
    const ctx = await makeCtx();
    await createRecord(ctx, res("exchange_rates"), { currency_code: "EUR", date: `${YEAR}-05-01`, rate: 0.95 });
    await createRecord(ctx, res("exchange_rates"), { currency_code: "EUR", date: `${YEAR}-12-31`, rate: 0.9 });
    const c = await customer(ctx);
    await invoice(ctx, { contact_id: c.id, date: `${YEAR}-05-10`, currency_code: "EUR", vat_mode: "none", positions: [{ type: "custom", text: "Work", quantity: 1, unit_price: 1000 }] });
    await revalueForeignCurrency(ctx, `${YEAR}-12-31`);

    const pl = await incomeStatement(ctx, `${YEAR}-01-01`, `${YEAR}-12-31`);
    expect(pl.result?.amount).toBe(95_000 - 5_000);
    const { profit } = await closeBusinessYear(ctx, (await ctx.db.value<number>("SELECT id FROM business_years WHERE start_date = ?", `${YEAR}-01-01`))!);
    expect(profit).toBe(90_000);
    expect(await balanceOf(ctx, "2979")).toBe(90_000);
    expect(await balanceOf(ctx, "6906")).toBe(0);
    expect((await balanceSheet(ctx, `${YEAR}-12-31`)).balanced).toBe(true);
  });

  it("does not revalue a settled invoice", async () => {
    const ctx = await makeCtx();
    await createRecord(ctx, res("exchange_rates"), { currency_code: "EUR", date: `${YEAR}-05-01`, rate: 0.95 });
    const c = await customer(ctx);
    const inv = await invoice(ctx, { contact_id: c.id, date: `${YEAR}-05-10`, currency_code: "EUR", vat_mode: "none", positions: [{ type: "custom", text: "Work", quantity: 1, unit_price: 1000 }] });
    await pay(ctx, inv, { date: `${YEAR}-06-05`, amount: 100_000, amount_base: 98_000 });
    expect(await balanceOf(ctx, "1100")).toBe(0);
    await revalueForeignCurrency(ctx, `${YEAR}-12-31`);
    expect(await balanceOf(ctx, "1100")).toBe(0);
  });

  it("clears an old revaluation once the invoice is paid", async () => {
    const ctx = await makeCtx();
    await createRecord(ctx, res("exchange_rates"), { currency_code: "EUR", date: `${YEAR}-01-01`, rate: 0.95 });
    await createRecord(ctx, res("exchange_rates"), { currency_code: "EUR", date: `${YEAR}-03-31`, rate: 0.9 });
    const c = await customer(ctx);
    const inv = await invoice(ctx, { contact_id: c.id, date: `${YEAR}-02-10`, currency_code: "EUR", vat_mode: "none", positions: [{ type: "custom", text: "Work", quantity: 1, unit_price: 1000 }] });
    await revalueForeignCurrency(ctx, `${YEAR}-03-31`);
    await pay(ctx, inv, { date: `${YEAR}-04-05`, amount: 100_000, amount_base: 90_000 });
    await revalueForeignCurrency(ctx, `${YEAR}-12-31`);
    expect(await balanceOf(ctx, "1100")).toBe(0);
    // In total only the real loss of CHF 50 remains.
    expect((await incomeStatement(ctx, `${YEAR}-01-01`, `${YEAR}-12-31`)).result?.amount).toBe(90_000);
  });

  it("leaves no rounding residue on receivables or payables", async () => {
    const ctx = await makeCtx();
    const [un, ur, vm] = await Promise.all([tax(ctx, "UN81"), tax(ctx, "UR26"), tax(ctx, "VM81")]);
    const c = await customer(ctx);
    const s = await supplier(ctx);
    for (const rate of [0.9333, 0.9417, 0.9561, 1.0373]) {
      const inv = await invoice(ctx, {
        contact_id: c.id, date: `${YEAR}-05-10`, currency_code: "EUR", exchange_rate: rate,
        positions: [
          { type: "custom", text: "A", quantity: 1, unit_price: 33.33, tax_id: un, account_id: await ctx.db.value("SELECT id FROM accounts WHERE number = '3200'") },
          { type: "custom", text: "B", quantity: 1, unit_price: 17.77, tax_id: un },
          { type: "custom", text: "C", quantity: 3, unit_price: 9.99, tax_id: ur },
        ],
      });
      const total = Number((await reload(ctx, "invoices", inv)).total);
      const part = Math.round(total / 3);
      for (const amount of [part, part, total - 2 * part]) await pay(ctx, inv, { date: `${YEAR}-05-20`, amount, exchange_rate: rate });
      const bill = await createRecord(ctx, res("bills"), { contact_id: s.id, date: `${YEAR}-05-10`, currency_code: "EUR", exchange_rate: rate, vat_mode: "excl", lines: [{ text: "x", amount: 33.33, tax_id: vm }, { text: "y", amount: 17.77, tax_id: vm }, { text: "z", amount: 9.99 }] });
      await bookBill(ctx, await reload(ctx, "bills", bill));
      const billTotal = Number((await reload(ctx, "bills", bill)).total);
      for (const amount of [Math.round(billTotal / 3), Math.round(billTotal / 3), null]) await payBill(ctx, await reload(ctx, "bills", bill), { date: `${YEAR}-05-20`, amount, exchange_rate: rate });
    }
    expect(await balanceOf(ctx, "1100")).toBe(0);
    expect(await balanceOf(ctx, "2000")).toBe(0);
  });
});

describe("VAT on collected consideration", () => {
  const q = (n: 1 | 2 | 3 | 4) => [`${YEAR}-${String(n * 3 - 2).padStart(2, "0")}-01`, `${YEAR}-${String(n * 3).padStart(2, "0")}-${n === 1 || n === 4 ? 31 : 30}`] as const;

  it("deducts input tax when supplier bills are paid", async () => {
    const ctx = await makeCtx();
    await saveSettings(ctx, "accounting", { vat_accounting_type: "collected" });
    const s = await supplier(ctx);
    const bill = await createRecord(ctx, res("bills"), { contact_id: s.id, date: `${YEAR}-02-10`, vat_mode: "excl", lines: [{ text: "x", amount: 1000, tax_id: await tax(ctx, "VM81") }] });
    await bookBill(ctx, await reload(ctx, "bills", bill));
    expect((await vatReport(ctx, ...q(1))).digits["400"]).toBe(0);
    await payBill(ctx, await reload(ctx, "bills", bill), { date: `${YEAR}-04-10` });
    expect((await vatReport(ctx, ...q(2))).digits["400"]).toBe(8_100);
  });

  it("declares what was received in each period, whatever happens later", async () => {
    const ctx = await makeCtx();
    await saveSettings(ctx, "accounting", { vat_accounting_type: "collected" });
    const c = await customer(ctx);
    const positions = [{ type: "custom", text: "Work", quantity: 1, unit_price: 1000, tax_id: await tax(ctx, "UN81") }];
    const half = await invoice(ctx, { contact_id: c.id, date: `${YEAR}-01-10`, positions });
    await pay(ctx, half, { date: `${YEAR}-02-01`, amount: 54_050 });
    expect((await vatReport(ctx, ...q(1))).digits["303"]).toBe(50_000);
    await writeOff(ctx, await reload(ctx, "invoices", half), `${YEAR}-07-01`);
    expect((await vatReport(ctx, ...q(1))).digits["303"]).toBe(50_000);
    expect((await vatReport(ctx, ...q(3))).digits["303"]).toBe(0);

    // 2 % cash discount: only the 98 % received is consideration.
    const discounted = await invoice(ctx, { contact_id: c.id, date: `${YEAR}-04-01`, positions });
    await pay(ctx, discounted, { date: `${YEAR}-04-10`, amount: 2_162, is_cash_discount: true });
    await pay(ctx, discounted, { date: `${YEAR}-04-10`, amount: 105_938 });
    const q2 = await vatReport(ctx, ...q(2));
    expect(q2.digits["303"]).toBe(98_000);
    expect(q2.digits["303_tax"]).toBe(7_938);
  });
});

describe("ESTV form", () => {
  it("uses the digits valid since 2024 and declares gross turnover with the net tax rate method", async () => {
    const ctx = await makeCtx();
    await saveSettings(ctx, "accounting", { vat_method: "net_tax_rate", vat_net_tax_rate_1: 6.2 });
    const c = await customer(ctx);
    await invoice(ctx, { contact_id: c.id, date: `${YEAR}-07-10`, positions: [{ type: "custom", text: "Work", quantity: 1, unit_price: 1000, tax_id: await tax(ctx, "UN81") }] });
    const s = await supplier(ctx, { country_code: "US" });
    const bill = await createRecord(ctx, res("bills"), { contact_id: s.id, date: `${YEAR}-07-12`, vat_mode: "excl", lines: [{ text: "Cloud", amount: 100, tax_id: await tax(ctx, "BS81") }] });
    await bookBill(ctx, await reload(ctx, "bills", bill));
    const r = await vatReport(ctx, `${YEAR}-07-01`, `${YEAR}-12-31`);
    expect(r.digits["200"]).toBe(108_100);
    expect(r.digits["299"]).toBe(108_100);
    expect(r.digits["323"]).toBe(108_100);
    expect(r.digits["323_tax"]).toBe(6_702);
    expect(r.digits["383"]).toBe(10_000);
    expect(r.digits["383_tax"]).toBe(810);
    expect(r.digits["500"]).toBe(7_512);

    // The settlement account owes exactly what the return says; the rest stays with the company.
    await settleVat(ctx, `${YEAR}-07-01`, `${YEAR}-12-31`);
    expect(await balanceOf(ctx, "2201")).toBe(7_512);
    expect(await balanceOf(ctx, "2200")).toBe(0);
    expect(await balanceOf(ctx, "1170")).toBe(0);
  });
});
