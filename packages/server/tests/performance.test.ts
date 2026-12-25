import { describe, expect, it } from "vitest";
import { accountBalances, accountIdByNumber, postEntry } from "../src/accounting";
import { verifyAuditLog } from "../src/audit";
import { importStatements, parseCamt, parseCsv, type ParsedTransaction } from "../src/banking";
import { createRecord, listRecords } from "../src/crud";
import type { Ctx } from "../src/ctx";
import { Db } from "../src/db/db";
import { migrate } from "../src/db/migrate";
import { tenantMigrations } from "../src/db/migrations/tenant";
import { findDuplicates, scanDuplicates } from "../src/duplicates";
import { nextNumber } from "../src/numbering";
import { getResource } from "../src/resources/registry";
import { SqliteD1 } from "./helpers/sqlite-d1";
import { makeCtx } from "./helpers/tenant";

const IBAN = "CH9300762011623852957";
const contacts = getResource("contacts")!;
const invoices = getResource("invoices")!;

const camt = (entries: string) => `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Acct><Id><IBAN>${IBAN}</IBAN></Id></Acct>${entries}</Stmt></BkToCstmrStmt></Document>`;
const entry = (date: string, amount: string, details: string, sign = "CRDT") =>
  `<Ntry><Amt Ccy="CHF">${amount}</Amt><CdtDbtInd>${sign}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>${date}</Dt></BookgDt><NtryDtls>${details}</NtryDtls></Ntry>`;
const detail = (e2e: string, amount: string, ccy = "CHF") => `<TxDtls><Refs><EndToEndId>${e2e}</EndToEndId></Refs><Amt Ccy="${ccy}">${amount}</Amt></TxDtls>`;

async function withBank(): Promise<Ctx> {
  const ctx = await makeCtx();
  await ctx.db.run("UPDATE bank_accounts SET iban = ?, qr_iban = NULL WHERE is_default = 1", IBAN);
  return ctx;
}

const line = (over: Partial<ParsedTransaction>): ParsedTransaction => ({
  bookingDate: "2026-05-20",
  valueDate: null,
  amount: 10_000,
  currency: "CHF",
  counterparty: null,
  counterpartyIban: null,
  reference: null,
  remittance: null,
  externalId: crypto.randomUUID(),
  ...over,
});

describe("bank statements", () => {
  it("keeps every payment of a standing order, although the payer repeats the same id", async () => {
    const ctx = await withBank();
    const xml = camt(entry("2026-01-05", "50.00", detail("RENT", "50.00")) + entry("2026-02-05", "50.00", detail("RENT", "50.00")) + entry("2026-02-05", "50.00", detail("RENT", "50.00")));
    expect(await importStatements(ctx, await parseCamt(xml))).toMatchObject({ imported: 3, duplicates: 0 });
    expect(await importStatements(ctx, await parseCamt(xml))).toMatchObject({ imported: 0, duplicates: 3 });
  });

  it("recognises lines imported before ids included date and amount", async () => {
    const ctx = await withBank();
    const bank = await ctx.db.value<number>("SELECT id FROM bank_accounts WHERE is_default = 1");
    await ctx.db.run("INSERT INTO bank_transactions (bank_account_id, booking_date, amount, currency_code, external_id) VALUES (?, '2026-01-05', 5000, 'CHF', 'RENT')", bank);
    const xml = camt(entry("2026-01-05", "50.00", detail("RENT", "50.00")) + entry("2026-02-05", "50.00", detail("RENT", "50.00")));
    expect(await importStatements(ctx, await parseCamt(xml))).toMatchObject({ imported: 1, duplicates: 1 });
  });

  it("adds up to what moved on the account: charges and foreign details included", async () => {
    const [stmt] = await parseCamt(
      camt(entry("2026-03-01", "98.50", detail("A", "60.00") + detail("B", "40.00")) + entry("2026-03-02", "93.10", detail("C", "100.00", "EUR"))),
    );
    expect(stmt.transactions.map((t) => [t.amount, t.currency])).toEqual([
      [6_000, "CHF"],
      [4_000, "CHF"],
      [-150, "CHF"],
      [9_310, "CHF"],
    ]);
  });

  it("lets the IBAN in the file decide, never the preselected account", async () => {
    const ctx = await withBank();
    const other = await ctx.db.run("INSERT INTO bank_accounts (name, iban, currency_code) VALUES ('Savings', 'CH5604835012345678009', 'CHF')");
    await importStatements(ctx, [{ iban: IBAN, transactions: [line({})] }], { bankAccountId: other.lastRowId });
    expect(await ctx.db.value("SELECT b.iban FROM bank_transactions t JOIN bank_accounts b ON b.id = t.bank_account_id")).toBe(IBAN);
    await expect(importStatements(ctx, [{ iban: "CH3908704016075473007", transactions: [line({})] }], { bankAccountId: other.lastRowId })).rejects.toThrow(/none of your bank accounts/);
    await expect(importStatements(ctx, [{ iban: null, transactions: [line({})] }])).rejects.toThrow(/Choose the bank account/);
  });

  it("reads quoted amounts and recognises lines again in an overlapping export", async () => {
    const ctx = await withBank();
    const bankAccountId = await ctx.db.value<number>("SELECT id FROM bank_accounts WHERE is_default = 1");
    const first = await parseCsv("Datum;Betrag;Text\n01.03.2026;\"1'250.50\";\"Miete; März\"\n02.03.2026;-12,30;Kaffee");
    expect(first[0].transactions.map((t) => [t.bookingDate, t.amount, t.remittance])).toEqual([
      ["2026-03-01", 125_050, "Miete; März"],
      ["2026-03-02", -1_230, "Kaffee"],
    ]);
    await importStatements(ctx, first, { bankAccountId });
    const later = await parseCsv("Datum;Betrag;Text\n02.03.2026;-12,30;Kaffee\n03.03.2026;-5.00;Porto");
    expect(await importStatements(ctx, later, { bankAccountId })).toMatchObject({ imported: 1, duplicates: 1 });
  });

  it("imports hundreds of lines and gives each invoice to one payment only", async () => {
    const ctx = await withBank();
    const customer = await createRecord(ctx, contacts, { type: "company", name_1: "Kunde AG" });
    for (const nr of ["RE-1", "RE-12"]) {
      await ctx.db.run(
        "INSERT INTO documents (kind, nr, contact_id, date, status, currency_code, total, amount_open) VALUES ('invoice', ?, ?, '2026-05-01', 'open', 'CHF', 10000, 10000)",
        nr,
        customer.id,
      );
    }
    const noise = Array.from({ length: 350 }, (_, i) => line({ amount: 1_000 + i, remittance: `Noise ${i}` }));
    const result = await importStatements(ctx, [{ iban: IBAN, transactions: [line({ remittance: "Rechnung RE-12" }), line({ remittance: "Rechnung RE-1" }), line({ remittance: "again" }), ...noise] }]);
    expect(result).toMatchObject({ imported: 353, suggested: 2 });
    const matched = await ctx.db.all<{ remittance: string; nr: string }>("SELECT t.remittance, d.nr FROM bank_transactions t JOIN documents d ON d.id = t.match_id WHERE t.status = 'suggested' ORDER BY t.id");
    expect(matched).toEqual([
      { remittance: "Rechnung RE-12", nr: "RE-12" },
      { remittance: "Rechnung RE-1", nr: "RE-1" },
    ]);
  });
});

describe("large companies", () => {
  it("scans for duplicates with the same outcome as checking record by record", async () => {
    const ctx = await makeCtx();
    const add = (name: string, email: string | null, uid: string | null) =>
      ctx.db.run("INSERT INTO contacts (type, name_1, email, vat_number) VALUES ('company', ?, ?, ?)", name, email, uid);
    await add("Alpha AG", "a@alpha.ch", "CHE-123.456.789");
    await add("ALPHA gmbh", null, null);
    await add("Beta", "A@ALPHA.ch", null);
    await add("Gamma", null, "CHE123456789 MWST");
    for (let i = 0; i < 300; i++) await add(`Firma ${i % 250}`, null, null);
    const expected: [number, number, string][] = [];
    for (const row of await ctx.db.all<Record<string, unknown>>("SELECT * FROM contacts ORDER BY id")) {
      const [best] = await findDuplicates(ctx, "contacts", row);
      if (best) expected.push([Number(row.id), best.originalId, best.reason]);
    }
    expect(expected).toHaveLength(53);
    expect(await scanDuplicates(ctx)).toBe(53);
    const flagged = await ctx.db.all<{ record_id: number; original_id: number; reason: string }>("SELECT record_id, original_id, reason FROM duplicates WHERE resource = 'contacts' ORDER BY record_id");
    expect(flagged.map((d) => [d.record_id, d.original_id, d.reason])).toEqual(expected);
    expect(await scanDuplicates(ctx)).toBe(0);
  });

  it("verifies an audit log with thousands of unsealed rows", async () => {
    const ctx = await makeCtx();
    await ctx.db.run(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6500)
       INSERT INTO audit_log (actor_type, actor_name, source, action, summary, hash_version) SELECT 'system', 'Import', 'import', 'create', 'Row ' || i, 2 FROM n`,
    );
    const check = await verifyAuditLog(ctx);
    expect(check.ok).toBe(true);
    expect(check.checked).toBeGreaterThanOrEqual(6500);
  });

  it("filters by more ids than one statement may bind", async () => {
    const ctx = await makeCtx();
    const ids = Array.from({ length: 250 }, (_, i) => i + 1);
    await ctx.db.run("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 150) INSERT INTO contacts (type, name_1) SELECT 'company', 'C' || i FROM n");
    const page = await listRecords(ctx, contacts, { ids, limit: 10 });
    expect(page.total).toBe(150);
    expect((await listRecords(ctx, contacts, { limit: 10 }, { count: false })).total).toBe(-1);
  });

  it("invoices more than a hundred different products at once", async () => {
    const ctx = await makeCtx();
    const customer = await createRecord(ctx, contacts, { type: "company", name_1: "Kunde AG" });
    await ctx.db.run("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120) INSERT INTO items (name, sale_price) SELECT 'Item ' || i, 10 FROM n");
    const items = await ctx.db.all<{ id: number }>("SELECT id FROM items ORDER BY id");
    const doc = await createRecord(ctx, invoices, { contact_id: customer.id, vat_mode: "none", positions: items.map((i) => ({ type: "item", item_id: i.id, quantity: 1 })) });
    expect(doc.total).toBe(120_000);
  });

  it("numbers without gaps or repeats, also when the next number is moved", async () => {
    const ctx = await makeCtx();
    const at = new Date("2026-04-01T12:00:00Z");
    const next = async () => Number((await nextNumber(ctx, "invoice", at)).split("-").at(-1));
    const start = await next();
    expect([await next(), await next()]).toEqual([start + 1, start + 2]);
    await ctx.db.run("UPDATE sequences SET next_value = 500 WHERE key = 'invoice'");
    expect([await next(), await next()]).toEqual([500, 501]);
  });

  it("answers balances from the index alone", async () => {
    const ctx = await makeCtx();
    const [bank, sales] = [await accountIdByNumber(ctx, "1020"), await accountIdByNumber(ctx, "3400")];
    await postEntry(ctx, { date: "2025-06-01", description: "Before", type: "manual", lines: [{ debit_account_id: bank, credit_account_id: sales, amount: 100 }] });
    await postEntry(ctx, { date: "2026-06-01", description: "Within", type: "manual", lines: [{ debit_account_id: bank, credit_account_id: sales, amount: 250 }] });
    await postEntry(ctx, { date: "2027-06-01", description: "After", type: "manual", lines: [{ debit_account_id: bank, credit_account_id: sales, amount: 900 }] });
    const all = await accountBalances(ctx, "2026-01-01", "2026-12-31");
    expect(all.find((b) => b.id === bank)).toMatchObject({ opening: 100, debit: 250, balance: 350 });
    const result = await accountBalances(ctx, "2026-01-01", "2026-12-31", { resultOnly: true });
    expect(result.find((b) => b.id === sales)).toMatchObject({ credit: 250, balance: 250 });
    expect(result.some((b) => b.type === "asset")).toBe(false);
    const plan = await ctx.db.all<{ detail: string }>("EXPLAIN QUERY PLAN SELECT SUM(debit), SUM(credit) FROM postings WHERE account_id = ? AND date <= ?", bank, "2026-12-31");
    expect(plan[0].detail).toContain("COVERING INDEX postings_account");
  });
});

describe("companies from earlier versions", () => {
  it("are upgraded although two journal entries share a number, and book on without clashes", async () => {
    const db = new Db(new SqliteD1());
    await migrate(db, tenantMigrations.filter((m) => m.id < 5));
    const entry = (nr: string) => db.run("INSERT INTO journal_entries (ref_nr, date, description, type) VALUES (?, '2026-03-01', 'x', 'manual')", nr);
    for (const nr of ["2026-00001", "2026-00002", "2026-00002", "2026-00003", "2026-00002"]) await entry(nr);
    await db.run("INSERT INTO sequences (key, format, next_value, reset, last_year) VALUES ('journal', '{YYYY}-{#####}', 2, 'yearly', 2026)");

    await migrate(db, tenantMigrations);
    expect((await db.all<{ ref_nr: string }>("SELECT ref_nr FROM journal_entries ORDER BY id")).map((r) => r.ref_nr)).toEqual(["2026-00001", "2026-00002", "2026-00002/2", "2026-00003", "2026-00002/3"]);
    expect(await db.value("SELECT summary FROM audit_log ORDER BY id LIMIT 1")).toBe("Number 2026-00002 was used twice, now 2026-00002/2");

    const ctx = { db } as Ctx;
    const at = new Date("2026-05-01T12:00:00Z");
    expect(await nextNumber(ctx, "journal", at)).toBe("2026-00004");
    expect(await nextNumber(ctx, "journal", at)).toBe("2026-00005");
  });

  it("skip invoice numbers brought along from another tool", async () => {
    const ctx = await makeCtx();
    const at = new Date("2026-05-01T12:00:00Z");
    const first = await nextNumber(ctx, "invoice", at);
    const [, year, counter] = /-(\d{4})-(\d+)$/.exec(first)!;
    const nr = (n: number) => first.replace(/\d+$/, String(n).padStart(counter.length, "0"));
    for (const n of [2, 3, 417]) await ctx.db.run("INSERT INTO documents (kind, nr, date, status) VALUES ('invoice', ?, '2026-01-01', 'paid')", nr(Number(counter) + n - 1));
    expect(year).toBe("2026");
    expect(await nextNumber(ctx, "invoice", at)).toBe(nr(Number(counter) + 417));
  });
});
