import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { balanceSheet, trialBalance } from "../src/accounting";
import { verifyAuditLog } from "../src/audit";
import { createRecord, runAction } from "../src/crud";
import type { Ctx } from "../src/ctx";
import { D1HttpDatabase } from "../src/db/d1-http";
import { Db } from "../src/db/db";
import { migrate, type Migration } from "../src/db/migrate";
import { controlMigrations } from "../src/db/migrations/control";
import { tenantMigrations } from "../src/db/migrations/tenant";
import { getResource } from "../src/resources/registry";
import { SqliteD1 } from "./helpers/sqlite-d1";
import { makeCtx } from "./helpers/tenant";

/**
 * Every released step with the first characters of its SHA-256. A new step gets a
 * line here; a line that no longer matches means a released step was changed.
 */
const RELEASED = {
  control: {
    1: "98d4c136e36fc4e8",
    2: "0212d1872acf7caf",
    3: "e548f081ea0b0eab",
    4: "7f12465799ccb677",
  },
  tenant: {
    1: "0e3e2ab85a6f87f4",
    2: "d54698d09a1bc22f",
    3: "4f3db4b2aa43a4ae",
    4: "0ee829ec6366a80f",
    5: "dfeda19ce75f5b48",
    6: "7c576f1c9f78edd7",
    7: "5412dd3ad70bad5a",
  },
} as Record<string, Record<number, string>>;

const FIXTURES = join(__dirname, "fixtures");
/** Demo companies as earlier versions left them (`company-v4` stands at step 4). */
const companies = readdirSync(FIXTURES).filter((f) => /^company-v\d+\.sql\.gz$/.test(f));

function open(file: string): Db {
  const raw = new SqliteD1();
  raw.db.exec(gunzipSync(readFileSync(join(FIXTURES, file))).toString("utf8"));
  raw.db.exec("PRAGMA foreign_keys = ON");
  return new Db(raw);
}

const schemaOf = (db: Db) => db.all("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
const balancesOf = (db: Db) =>
  db.all("SELECT a.number, SUM(p.debit) AS debit, SUM(p.credit) AS credit FROM postings p JOIN accounts a ON a.id = p.account_id GROUP BY a.id ORDER BY a.number");
const documentsOf = (db: Db) => db.all("SELECT id, kind, nr, status, total, amount_paid FROM documents ORDER BY id");

describe("the steps of the schema", () => {
  it.each([
    ["control", controlMigrations],
    ["tenant", tenantMigrations],
  ])("%s: count up and stay as they were released", (name, migrations: Migration[]) => {
    expect(migrations.map((m) => m.id)).toEqual(migrations.map((_, i) => i + 1));
    const now = Object.fromEntries(migrations.map((m) => [m.id, createHash("sha256").update(m.sql).digest("hex").slice(0, 16)]));
    expect(now, "Databases that took a released step never run it again: put the change into a new one.").toEqual(RELEASED[name]);
  });
});

describe("upgrading a database", () => {
  it.each(companies)("%s keeps its books and works on", async (file) => {
    const db = open(file);
    const from = await db.value<number>("SELECT MAX(id) FROM _migrations");
    const before = { balances: await balancesOf(db), documents: await documentsOf(db) };
    expect(before.balances.length).toBeGreaterThan(5);

    expect(await migrate(db, tenantMigrations)).toBe(tenantMigrations.length - from!);
    expect(await migrate(db, tenantMigrations)).toBe(0);

    expect({ balances: await balancesOf(db), documents: await documentsOf(db) }).toEqual(before);
    expect(await db.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(await db.value("PRAGMA integrity_check")).toBe("ok");
    const fresh = await makeCtx({ seed: false });
    expect(await schemaOf(db)).toEqual(await schemaOf(fresh.db));

    const ctx: Ctx = { ...fresh, db };
    expect(await verifyAuditLog(ctx)).toMatchObject({ ok: true });
    const invoices = getResource("invoices")!;
    const draft = await createRecord(ctx, invoices, { contact_id: 1, positions: [{ type: "custom", text: "After the upgrade", quantity: 2, unit_price: 50 }] });
    await runAction(ctx, invoices, Number(draft.id), "issue");
    const year = new Date().getUTCFullYear();
    const { totals } = await trialBalance(ctx, `${year}-01-01`, `${year}-12-31`);
    expect(totals.debit).toBe(totals.credit);
    expect((await balanceSheet(ctx, `${year}-12-31`)).balanced).toBe(true);
  });

  it("survives several requests arriving at once after a deploy", async () => {
    for (const migrations of [tenantMigrations, controlMigrations]) {
      const raw = new SqliteD1();
      await migrate(new Db(raw), migrations.filter((m) => m.id < 3));
      await Promise.all([1, 2, 3, 4].map(() => migrate(new Db(raw), migrations)));
      expect((await new Db(raw).all<{ id: number }>("SELECT id FROM _migrations ORDER BY id")).map((r) => r.id)).toEqual(migrations.map((m) => m.id));
    }
  });

  it("leaves everything as it was when a step fails, and says which", async () => {
    const db = new Db(new SqliteD1());
    const good = { id: 1, name: "good", sql: "CREATE TABLE a (id INTEGER);" };
    const bad = { id: 2, name: "bad", sql: "CREATE TABLE b (id INTEGER);\nINSERT INTO missing VALUES (1);" };
    await expect(migrate(db, [good, bad])).rejects.toThrow(/Database upgrade 2 \(bad\) failed: .*missing/);
    expect((await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((r) => r.name)).toEqual(["_migrations", "a"]);
    expect(await migrate(db, [good, { ...bad, sql: "CREATE TABLE b (id INTEGER);" }])).toBe(1);
  });

  it("sends a step as one call to databases reached over HTTP", async () => {
    const calls: { sql?: string; batch?: { sql: string; params: unknown[] }[] }[] = [];
    const raw = new SqliteD1();
    const run = (s: { sql: string; params: unknown[] }) => raw.prepare(s.sql).bind(...s.params);
    const http = async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body));
      calls.push(body);
      try {
        const result = body.batch ? await raw.batch(body.batch.map(run)) : [await run(body).run()];
        return Response.json({ success: true, result });
      } catch (e) {
        return Response.json({ success: false, errors: [{ message: (e as Error).message }] }, { status: 400 });
      }
    };
    const db = new Db(new D1HttpDatabase({ accountId: "a", databaseId: "d", token: "t", fetch: http as typeof fetch }));
    expect(await migrate(db, tenantMigrations)).toBe(tenantMigrations.length);
    expect(calls.filter((c) => c.batch)).toHaveLength(tenantMigrations.length);
    expect(await schemaOf(new Db(raw))).toEqual(await schemaOf((await makeCtx({ seed: false })).db));
    await expect(migrate(db, [{ id: 99, name: "bad", sql: "CREATE TABLE b (id INTEGER);\nINSERT INTO missing VALUES (1);" }])).rejects.toThrow(/upgrade 99/);
    expect(await db.value("SELECT name FROM sqlite_master WHERE name = 'b'")).toBeNull();
  });
});
