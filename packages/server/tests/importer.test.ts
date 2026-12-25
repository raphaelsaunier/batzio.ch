import { describe, expect, it } from "vitest";
import { balanceSheet, carryForwardResult, closeBusinessYear, incomeStatement, postEntry, revalueForeignCurrency, settleVat, trialBalance, vatReport } from "../src/accounting";
import { COMPAT_PREFIX, dispatchCompat } from "../src/compat/index";
import { createRecord, getRecord } from "../src/crud";
import type { Ctx } from "../src/ctx";
import { importStep, sourceAddress, type ImportProgress } from "../src/importer";
import { compareReport, importJournalFile } from "../src/importer-file";
import { tagVat, vatBook, type StagedRow } from "../src/importer-ledger";
import { bookBill, bookExpense, payBill } from "../src/purchases";
import { getResource } from "../src/resources/registry";
import type { Row } from "../src/resources/types";
import { issueDocument, recordPayment, writeOff } from "../src/sales";
import { seedDemo } from "../src/seed";
import { makeCtx } from "./helpers/tenant";

/** A source company reachable over "HTTP": Batzio's own compatibility API, in process. */
function serve(source: Ctx, token: string) {
  return async (url: string, init?: RequestInit) => {
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${token}`) return new Response("{}", { status: 401 });
    const path = new URL(url).pathname.slice(COMPAT_PREFIX.length);
    return dispatchCompat(async () => source, new Request(url, init), path);
  };
}

async function importAll(target: Ctx, fetch: ReturnType<typeof serve>, restart = false): Promise<ImportProgress> {
  let progress: ImportProgress;
  let steps = 0;
  do {
    progress = await importStep(target, { baseUrl: `https://source.test${COMPAT_PREFIX}`, token: "secret", fetch }, { budgetMs: 400, restart: restart && steps === 0 });
    steps++;
  } while (progress.phase !== "done" && steps < 500);
  return progress;
}

/** Everything a fiduciary would lay side by side, without internal ids. */
async function books(ctx: Ctx) {
  const years = await ctx.db.all<{ start_date: string; end_date: string }>("SELECT start_date, end_date FROM business_years ORDER BY start_date");
  const out: Record<string, unknown> = {};
  const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (["id", "group_id", "account_id", "tax_id", "accountId", "provisionalCount"].includes(k) ? undefined : x)));
  for (const { start_date: from, end_date: to } of years) {
    out[`balance sheet ${to}`] = plain(await balanceSheet(ctx, to));
    out[`income ${to}`] = plain(await incomeStatement(ctx, from, to));
    out[`trial balance ${to}`] = plain((await trialBalance(ctx, from, to)).rows);
    const year = from.slice(0, 4);
    for (const [a, b] of [["01-01", "03-31"], ["04-01", "06-30"], ["07-01", "09-30"], ["10-01", "12-31"]]) out[`VAT ${year}-${a}`] = plain((await vatReport(ctx, `${year}-${a}`, `${year}-${b}`)).digits);
  }
  return out;
}

const scalar = async (ctx: Ctx, sql: string) => Number(await ctx.db.value(sql)) || 0;

describe("moving in from other software", () => {
  it("copies a whole company through the API, in resumable steps, without duplicates", async () => {
    const source = await makeCtx();
    await seedDemo(source);
    const target = await makeCtx();
    const fetch = serve(source, "secret");

    const progress = await importAll(target, fetch);
    expect(progress.phase).toBe("done");
    expect(Object.values(progress.counts).map((c) => c.failed)).toEqual(Object.values(progress.counts).map(() => 0));
    expect(progress.warnings).toEqual([]);

    // Master data arrives complete.
    for (const table of ["contacts", "items", "projects", "timesheets", "tasks"]) {
      expect(await scalar(target, `SELECT count(*) FROM ${table}`), table).toBe(await scalar(source, `SELECT count(*) FROM ${table}`));
    }
    // Documents keep their numbers, totals and states.
    const documents = (ctx: Ctx) =>
      ctx.db.all<{ kind: string; nr: string; status: string; total: number; amount_open: number }>(
        "SELECT kind, nr, status, total, amount_open FROM documents WHERE kind IN ('quote', 'order', 'invoice') ORDER BY kind, nr",
      );
    // (A draft order has no counterpart on the wire: orders there are open or done.)
    const wire = (d: { kind: string; status: string }) => ({ ...d, status: d.kind === "order" && d.status === "draft" ? "open" : d.status });
    expect(await documents(target)).toEqual((await documents(source)).map(wire));
    expect(await scalar(target, "SELECT count(*) FROM journal_entries WHERE type = 'invoice'")).toBe(await scalar(source, "SELECT count(*) FROM journal_entries WHERE type = 'invoice'"));
    // Supplier bills and expenses with their amounts.
    expect(await scalar(target, "SELECT sum(total) FROM bills")).toBe(await scalar(source, "SELECT sum(total) FROM bills"));
    expect(await scalar(target, "SELECT sum(amount) FROM expenses")).toBe(await scalar(source, "SELECT sum(amount) FROM expenses"));

    // Nothing is booked twice or differently: every report is the same, to the Rappen.
    expect(progress.report?.years.flatMap((y) => y.differences)).toEqual([]);
    expect(progress.report?.matches).toBe(true);
    expect(await scalar(target, "SELECT count(*) FROM postings")).toBeGreaterThan(100);
    const [there, here] = [await books(source), await books(target)];
    for (const report of Object.keys(there)) expect(here[report], report).toEqual(there[report]);

    // New numbers continue after the imported ones.
    const highest = await target.db.value<string>("SELECT max(nr) FROM documents WHERE kind = 'invoice'");
    const { nextNumber } = await import("../src/numbering");
    expect(await nextNumber(target, "invoice") > String(highest)).toBe(true);

    // Running it again adds nothing.
    const before = await scalar(target, "SELECT count(*) FROM contacts");
    const again = await importAll(target, fetch, true);
    expect(again.counts.contacts?.imported ?? 0).toBe(0);
    expect(await scalar(target, "SELECT count(*) FROM contacts")).toBe(before);
  });

  it("refuses a wrong token without touching the books", async () => {
    const source = await makeCtx();
    const target = await makeCtx();
    await expect(importStep(target, { baseUrl: `https://source.test${COMPAT_PREFIX}`, token: "wrong", fetch: serve(source, "secret") })).rejects.toThrow(/access token/);
    expect(await scalar(target, "SELECT count(*) FROM import_map")).toBe(0);
  });

  /** Two closed years and an open one with everything that makes books difficult. */
  async function difficultCompany(): Promise<Ctx> {
    const ctx = await makeCtx();
    const res = (name: string) => getResource(name)!;
    const reload = (name: string, r: Row) => getRecord(ctx, res(name), Number(r.id));
    const account = async (nr: string) => (await ctx.db.value<number>("SELECT id FROM accounts WHERE number = ?", nr))!;
    const tax = async (code: string) => (await ctx.db.value<number>("SELECT id FROM taxes WHERE code = ?", code))!;
    await ctx.db.run("DELETE FROM business_years");
    for (const y of [2024, 2025, 2026]) await ctx.db.run("INSERT INTO business_years (name, start_date, end_date) VALUES (?, ?, ?)", String(y), `${y}-01-01`, `${y}-12-31`);
    await postEntry(ctx, { date: "2024-01-01", type: "opening", description: "Opening", lines: [
      { debit_account_id: await account("1020"), credit_account_id: await account("9100"), amount: 5_000_000 },
      { debit_account_id: await account("9100"), credit_account_id: await account("2800"), amount: 5_000_000 },
    ] });
    const customer = await createRecord(ctx, res("contacts"), { type: "company", name_1: "Bergsicht Hotels AG" });
    const supplier = await createRecord(ctx, res("contacts"), { type: "company", name_1: "Druckerei Muster" });
    const codes = { UN81: await tax("UN81"), UR26: await tax("UR26"), UEX: await tax("UEX"), VM81: await tax("VM81"), VI81: await tax("VI81"), BS81: await tax("BS81"), VM26: await tax("VM26") };
    for (const y of [2024, 2025, 2026]) {
      for (const [d, rate] of [["01-01", 0.95], ["12-31", 0.9]] as const) await createRecord(ctx, res("exchange_rates"), { currency_code: "EUR", date: `${y}-${d}`, rate });
      const invoice = async (day: string, positions: Row[], more: Row = {}) => {
        const inv = await createRecord(ctx, res("invoices"), { contact_id: customer.id, date: `${y}-${day}`, positions, ...more });
        await issueDocument(ctx, await reload("invoices", inv));
        return inv;
      };
      const pay = async (inv: Row, day: string, amount: number, more = {}) => recordPayment(ctx, await reload("invoices", inv), { date: `${y}-${day}`, amount, ...more } as Parameters<typeof recordPayment>[2]);
      const line = (unit_price: number, tax_id: number, more: Row = {}): Row => ({ type: "custom", text: "Work", quantity: 1, unit_price, tax_id, ...more });
      // Two rates on one invoice, paid with a discount; an export; a gross price; one lost; one half paid; one in euros.
      const mixed = await invoice("02-10", [line(1234.55, codes.UN81), line(77.15, codes.UR26), line(99.95, codes.UN81)]);
      const open = Number((await reload("invoices", mixed)).amount_open);
      await pay(mixed, "03-01", Math.round(open * 0.02), { is_cash_discount: true });
      await pay(mixed, "03-01", Number((await reload("invoices", mixed)).amount_open));
      await invoice("03-15", [line(2500, codes.UEX)]);
      await invoice("04-02", [line(333.33, codes.UN81)], { vat_mode: "incl" });
      const lost = await invoice("05-05", [line(410, codes.UN81)]);
      await writeOff(ctx, await reload("invoices", lost), `${y}-11-30`);
      await pay(await invoice("06-20", [line(880, codes.UN81)]), "07-10", 40_000);
      const euro = await invoice("08-10", [line(1000, codes.UN81)], { currency_code: "EUR" });
      await pay(euro, "09-20", 50_000);
      // Bills: two rates, investment, acquisition tax, paid and half paid; an expense in cash.
      const bill = async (day: string, lines: Row[], paid?: number) => {
        const b = await createRecord(ctx, res("bills"), { contact_id: supplier.id, date: `${y}-${day}`, vat_mode: "incl", lines });
        await bookBill(ctx, await reload("bills", b));
        if (paid) await payBill(ctx, await reload("bills", b), { date: `${y}-${day.slice(0, 3)}28`, amount: paid });
      };
      await bill("02-05", [{ text: "Paper", amount: 216.2, tax_id: codes.VM81, account_id: await account("4400") }, { text: "Books", amount: 51.3, tax_id: codes.VM26, account_id: await account("6500") }], 26_750);
      await bill("05-06", [{ text: "Machine", amount: 5405, tax_id: codes.VI81, account_id: await account("1500") }], 200_000);
      await bill("07-07", [{ text: "Ads abroad", amount: 700, tax_id: codes.BS81, account_id: await account("6600") }]);
      const expense = await createRecord(ctx, res("expenses"), { title: "Train", date: `${y}-06-12`, amount: 43.2, tax_id: codes.VM81, account_id: await account("6640"), payment_account_id: await account("1000") });
      await bookExpense(ctx, await reload("expenses", expense));
      // By hand: compound, with VAT, and a correction with a negative sign turned around.
      await postEntry(ctx, { date: `${y}-08-31`, type: "manual", description: "Private use", lines: [
        { debit_account_id: await account("2850"), credit_account_id: await account("3400"), amount: 32_430, tax_id: codes.UN81 },
        { debit_account_id: await account("2850"), credit_account_id: await account("1020"), amount: 10_000 },
      ] });
      await revalueForeignCurrency(ctx, `${y}-12-31`);
      for (const [from, to] of [["01-01", "03-31"], ["04-01", "06-30"], ["07-01", "09-30"], ["10-01", "12-31"]]) await settleVat(ctx, `${y}-${from}`, `${y}-${to}`);
      if (y < 2026) await closeBusinessYear(ctx, (await ctx.db.value<number>("SELECT id FROM business_years WHERE name = ?", String(y)))!);
      if (y === 2024) await carryForwardResult(ctx, { date: "2025-05-20", reserveAmount: 10_000 });
    }
    return ctx;
  }

  /** The same journal as programs keep it that close and reopen all accounts every year. */
  function reopening(source: Ctx, inner: ReturnType<typeof serve>, withClosing: boolean) {
    return async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (!u.pathname.endsWith("/3.0/accounting/journal")) return inner(url, init);
      if (Number(u.searchParams.get("offset"))) return Response.json([]);
      const rows: Row[] = [];
      for (let offset = 0; ; offset += 2000) {
        u.searchParams.set("offset", String(offset));
        const page = (await (await inner(u.toString(), init)).json()) as Row[];
        rows.push(...page);
        if (page.length < 2000) break;
      }
      const clearing = await source.db.value<number>("SELECT id FROM accounts WHERE number = '9100'");
      const [chf] = rows.map((r) => r.base_currency_id);
      let id = 5_000_000;
      const extra: Row[] = [];
      for (const [end, start] of [["2024-12-31", "2025-01-01"], ["2025-12-31", "2026-01-01"]]) {
        for (const b of (await trialBalance(source, "2024-01-01", end)).rows) {
          const balance = (await source.db.value<number>("SELECT SUM(debit - credit) FROM postings WHERE account_id = ? AND date <= ?", b.id, end)) ?? 0;
          if (!balance) continue;
          const row = (at: string, debit: number, credit: number, cls: string): Row => ({ id: id++, ref_id: Number(at.slice(0, 4)), ref_uuid: null, ref_class: cls, date: at, debit_account_id: debit, credit_account_id: credit, description: "Saldo", amount: Math.abs(balance) / 100, currency_id: chf, currency_factor: 1, base_currency_id: chf, base_currency_amount: Math.abs(balance) / 100 });
          const [d, c] = balance > 0 ? [b.id, clearing!] : [clearing!, b.id];
          extra.push(row(start, d, c, "OpeningEntry"));
          if (withClosing) extra.push(row(end, c, d, "ClosingEntry"));
        }
      }
      return Response.json([...rows, ...extra]);
    };
  }

  it("keeps difficult books exactly: closed years, euros, discounts, losses, acquisition tax", async () => {
    const source = await difficultCompany();
    const target = await makeCtx();
    const progress = await importAll(target, serve(source, "secret"));
    expect(progress.warnings).toEqual([]);
    expect(progress.report?.years.map((y) => [y.name, y.differences])).toEqual([["2024", []], ["2025", []], ["2026", []]]);
    expect(progress.report?.matches).toBe(true);
    const [there, here] = [await books(source), await books(target)];
    for (const report of Object.keys(there)) expect(here[report], report).toEqual(there[report]);
    expect(await target.db.all("SELECT name, status FROM business_years ORDER BY name")).toEqual([{ name: "2024", status: "closed" }, { name: "2025", status: "closed" }, { name: "2026", status: "open" }]);

    // What changes at the source changes here, and nothing else does.
    await source.db.run("UPDATE journal_lines SET amount = amount + 100 WHERE entry_id = (SELECT id FROM journal_entries WHERE description = 'Private use' AND date = '2026-08-31') AND tax_id IS NULL");
    await source.db.run("UPDATE postings SET debit = CASE WHEN debit THEN debit + 100 ELSE 0 END, credit = CASE WHEN credit THEN credit + 100 ELSE 0 END WHERE tax_id IS NULL AND line_id IN (SELECT id FROM journal_lines WHERE amount = 10100)");
    const again = await importAll(target, serve(source, "secret"), true);
    expect(again.counts.booking).toMatchObject({ imported: 1, failed: 0 });
    expect(again.report?.matches).toBe(true);
    expect((await books(target))["trial balance 2026-12-31"]).toEqual((await books(source))["trial balance 2026-12-31"]);
  }, 60_000);

  it.each([true, false])("does not count balances twice when a program reopens every year (with closing bookings: %s)", async (withClosing) => {
    const source = await difficultCompany();
    const target = await makeCtx();
    const progress = await importAll(target, reopening(source, serve(source, "secret"), withClosing));
    expect(progress.warnings).toEqual([]);
    expect(progress.report?.years.map((y) => [y.name, y.differences])).toEqual([["2024", []], ["2025", []], ["2026", []]]);
    const [there, here] = [await books(source), await books(target)];
    for (const report of Object.keys(there).filter((k) => /balance sheet|income|VAT/.test(k))) expect(here[report], report).toEqual(there[report]);
  }, 60_000);

  const csv = (rows: unknown[][], name = "journal.csv") => ({ name, bytes: new TextEncoder().encode(rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n")) });
  async function finishFile(target: Ctx): Promise<ImportProgress> {
    let progress: ImportProgress;
    do progress = await importStep(target, null, { budgetMs: 500 });
    while (progress.phase !== "done");
    return progress;
  }

  it("copes with a server that differs from its own documentation", async () => {
    const source = await makeCtx();
    await seedDemo(source);
    await source.db.run("INSERT INTO countries (code, name) VALUES ('MV', 'Malediven')");
    const target = await makeCtx();
    const base = serve(source, "secret");
    const progress = await importAll(target, async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/2.0/pr_project") || pathname.endsWith("/2.0/timesheet")) return new Response("{}", { status: 403 });
      if (pathname.endsWith("/2.0/task") && searchParams.has("order_by")) return new Response("{}", { status: 404 });
      const res = await base(url, init);
      if (!pathname.endsWith("/2.0/country")) return res;
      const rows = (await res.json()) as Row[];
      return Response.json([...rows.map(({ iso3166_alpha2, ...c }) => ({ ...c, iso_3166_alpha2: iso3166_alpha2 })), { id: 9999, name: "Atlantis", name_short: "ATL" }]);
    });
    expect(progress.phase).toBe("done");
    expect(progress.warnings.map((w) => (typeof w === "string" ? w : [w[0], (w[1] as Row).area ?? (w[1] as Row).name]))).toEqual([
      ["Country “{name}” has no usable ISO code and was left out.", "Atlantis"],
      ["{area}: the access token may not read this area, so it was left out.", "Projects"],
      ["{area}: the access token may not read this area, so it was left out.", "Time tracking"],
    ]);
    expect(await target.db.value("SELECT name FROM countries WHERE code = 'MV'")).toBe("Malediven");
    expect(await scalar(target, "SELECT count(*) FROM countries WHERE length(code) != 2")).toBe(0);
    expect(await scalar(target, "SELECT count(*) FROM tasks")).toBe(await scalar(source, "SELECT count(*) FROM tasks"));
    expect(progress.report?.matches).toBe(true);
  });

  it("finds the VAT of an invoice whose discount is booked the other way round", async () => {
    const ctx = await makeCtx();
    const book = await vatBook(ctx);
    const account = (number: string) => [...book.accounts.values()].find((a) => a.number === number)!.id;
    const row = (debit: string, credit: string, cents: number) =>
      ({ date: "2026-05-10", debit_account_id: account(debit), credit_account_id: account(credit), cents, foreign_cents: null, description: null, tax_id: null, vat_cents: null }) as unknown as StagedRow;
    // CHF 900 less a discount of 50 %, and 8.1 % VAT on the CHF 450 that are left.
    const { lines, open } = tagVat([row("1100", "3400", 90_000), row("3400", "1100", 45_000), row("1100", "2200", 3_645)], [], book);
    expect(open).toBe(0);
    expect(lines.map((l) => [l.amount, l.vat_amount, l.tax_side])).toEqual([
      [97_290, 7_290, "credit"],
      [48_645, 3_645, "debit"],
    ]);
  });

  it("takes a journal file from any program and gives the same reports", async () => {
    const source = await difficultCompany();
    const rows = (await (await serve(source, "secret")(`https://source.test${COMPAT_PREFIX}/3.0/accounting/journal?limit=2000`, { headers: { authorization: "Bearer secret" } })).json()) as Row[];
    const numbers = new Map((await source.db.all<{ id: number; number: string; name: string }>("SELECT id, number, name FROM accounts")).map((a) => [a.id, a]));
    const swiss = (date: unknown) => String(date).split("-").reverse().join(".");
    const journal = csv([["Muster AG", "", "", "", "", ""], ["Buchungsjournal 2024 bis 2026"], ["Datum", "Beleg-Nr.", "Soll", "Haben", "Betrag CHF", "Buchungstext"], ...rows.map((r) => [swiss(r.date), r.ref_uuid, numbers.get(Number(r.debit_account_id))!.number, numbers.get(Number(r.credit_account_id))!.number, Number(r.base_currency_amount).toLocaleString("de-CH", { minimumFractionDigits: 2 }), r.description])]);
    const chart = csv([["Konto", "Bezeichnung"], ...[...numbers.values()].map((a) => [a.number, a.name])], "kontenplan.csv");

    const target = await makeCtx();
    await target.db.run("DELETE FROM business_years");
    expect((await importJournalFile(target, [journal], chart)).phase).toBe("booking");
    const progress = await finishFile(target);
    expect(progress.warnings).toEqual([]);
    expect(progress.report?.matches).toBe(true);
    expect(progress.report?.years.map((y) => y.name)).toEqual(["2024", "2025", "2026"]);
    const [there, here] = [await books(source), await books(target)];
    for (const report of Object.keys(there).filter((k) => /balance sheet|income/.test(k))) expect(here[report], report).toEqual(there[report]);
    // VAT is recognised from the amounts alone.
    const vat = (b: Record<string, unknown>) => Object.keys(b).filter((k) => k.startsWith("VAT")).map((k) => (b[k] as Record<string, number>)["500"]);
    expect(vat(here)).toEqual(vat(there));

    // The old program's own balance sheet is the last word.
    const balance = async (change = 0) => {
      const list = (await trialBalance(source, "2026-01-01", "2026-12-31")).rows.filter((r) => ["asset", "liability", "equity"].includes(r.type));
      return csv([["Konto", "Bezeichnung", "Saldo"], ...list.map((r, i) => [r.number, r.name, ((r.balance + (i ? 0 : change)) / 100).toFixed(2)])], "bilanz.csv");
    };
    const results = (await compareReport(target, await balance(), "2026-12-31")).differences.filter((d) => /^[12]/.test(d.number));
    expect(results).toEqual([]);
    expect((await compareReport(target, await balance(500), "2026-12-31")).differences.filter((d) => /^[12]/.test(d.number))).toHaveLength(1);

    // The same file again changes nothing.
    await importJournalFile(target, [journal], chart);
    expect((await finishFile(target)).counts.booking).toMatchObject({ imported: 0, failed: 0 });

    // Books from one place are never replaced by an import from another.
    await expect(importAll(target, serve(source, "secret"), true)).rejects.toThrow(/imported from somewhere else/);
    expect((await books(target))["balance sheet 2026-12-31"]).toEqual(here["balance sheet 2026-12-31"]);
  }, 60_000);

  it("reads gross amounts with VAT codes, compound bookings and account sheets", async () => {
    const target = await makeCtx();
    const run = async (rows: unknown[][]) => {
      await importJournalFile(target, [csv(rows)]);
      const progress = await finishFile(target);
      if (!progress.counts.booking?.failed) expect(progress.report?.years.flatMap((y) => y.differences)).toEqual([]);
      return progress;
    };
    const balance = async (nr: string) => target.db.value("SELECT SUM(p.debit - p.credit) FROM postings p JOIN accounts a ON a.id = p.account_id WHERE a.number = ?", nr);
    await run([["Date", "Pièce", "Compte débit", "Compte crédit", "Montant", "Code TVA", "Libellé"], ["03.02.2026", "1", "1020", "3400", "1'081.00", "UN81", "Vente"], ["04.02.2026", "2", "6500", "1020", "108.10", "8.1%", "Bureau"]]);
    expect([await balance("1020"), await balance("3400"), await balance("2200"), await balance("6500")]).toEqual([97_290, -100_000, -8_100, 10_000]);
    // One debit, two credits, each on its own row; the date is only on the first.
    const split = await run([["Datum", "Beleg", "Konto", "Betrag Soll", "Betrag Haben", "Text"], ["05.02.2026", "9", "1020", "300", "", "Miete"], ["", "", "3600", "", "200", "Miete"], ["", "", "3601", "", "100", "Nebenkosten"]]);
    expect(split.counts.booking?.failed).toBe(0);
    expect([await balance("1020"), await balance("3600"), await balance("3601")]).toEqual([30_000, -20_000, -10_000]);
    // The same with VAT in one of the parts, over two payments.
    await run([["Datum", "Beleg", "Konto", "Betrag Soll", "Betrag Haben", "MWST", "MWST-Betrag"], ["05.02.2026", "9", "1000", "81", "", "", ""], ["", "", "1020", "1000", "", "", ""], ["", "", "3400", "", "1081", "UN81", "81"]]);
    expect([await balance("1000"), await balance("1020"), await balance("3400"), await balance("2200")]).toEqual([8_100, 100_000, -100_000, -8_100]);
    // Account sheets list a booking on both accounts.
    await run([["Datum", "Beleg", "Konto", "Gegenkonto", "Soll", "Haben", "Text"], ["06.02.2026", "3", "1000", "1020", "50", "", "Bezug"], ["06.02.2026", "3", "1020", "1000", "", "50", "Bezug"]]);
    expect([await balance("1000"), await balance("1020")]).toEqual([5_000, -5_000]);
    // Half a booking is refused, not guessed.
    expect((await run([["Datum", "Beleg", "Konto", "Betrag Soll", "Betrag Haben"], ["07.02.2026", "4", "1020", "300", ""], ["07.02.2026", "4", "3600", "", "200"]])).counts.booking?.failed).toBe(1);
    await expect(importJournalFile(target, [csv([["Name", "Ort"], ["Anna", "Bern"]])])).rejects.toThrow(/No journal/);
  }, 60_000);

  it("only talks to public servers, encrypted, and only reads", async () => {
    for (const bad of ["http://api.example.ch", "https://10.0.0.1", "https://[::1]/", "https://intranet", "https://db.internal", "https://user:pw@api.example.ch", "ftp://api.example.ch", "nonsense"]) {
      expect(() => sourceAddress(bad), bad).toThrow(/address/);
    }
    expect(sourceAddress("https://api.example.ch").host).toBe("api.example.ch");
    const source = await makeCtx();
    await seedDemo(source);
    const inner = serve(source, "secret");
    const methods = new Set<string>();
    const redirects = new Set<string | undefined>();
    await importAll(await makeCtx(), async (url, init) => {
      methods.add(init?.method ?? "GET");
      redirects.add(init?.redirect);
      return inner(url, init);
    });
    expect([...methods]).toEqual(["GET"]);
    expect([...redirects]).toEqual(["manual"]);
  }, 60_000);
});
