import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { createT, interpolate } from "@batzio/i18n";
import { CATALOG } from "@batzio/i18n/messages/catalog";
import { MESSAGES } from "@batzio/i18n/messages";
import { GLOSSARY, termFor } from "@batzio/i18n/glossary";
import { balanceSheet, incomeStatement } from "../src/accounting";
import { seedDemo, seedTenant } from "../src/seed";
import { makeCtx } from "./helpers/tenant";
import { nativeKeys, runtimeKeys, sourceKeys } from "./helpers/i18n-keys";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

let keys: Set<string>;

beforeAll(async () => {
  keys = new Set([...sourceKeys(), ...runtimeKeys()]);
  // Labels the report engine produces (sections, subtotals, results).
  const ctx = await makeCtx();
  await seedDemo(ctx);
  const year = new Date().getUTCFullYear();
  for (const report of [await balanceSheet(ctx, `${year}-12-31`), await incomeStatement(ctx, `${year}-01-01`, `${year}-12-31`)]) {
    for (const s of report.sections) {
      keys.add(s.title);
      for (const l of s.lines) if (l.kind === "total" || l.kind === "result") keys.add(l.label);
    }
    if (report.result) keys.add(report.result.label);
  }
});

describe("translations", () => {
  it("cover every UI string in DE, FR and IT", () => {
    const catalog = new Set(CATALOG.map((r) => r[0]));
    const missing = [...keys].filter((k) => !catalog.has(k) && /[A-Za-z]{2}/.test(k)).sort();
    if (process.env.I18N_DUMP) writeFileSync(process.env.I18N_DUMP, JSON.stringify(missing, null, 1));
    expect(missing).toEqual([]);
  });

  it("cover every string the native apps ask for", () => {
    const catalog = new Set(CATALOG.map((r) => r[0]));
    const missing = [...nativeKeys()].filter(([k]) => !catalog.has(k)).map(([k, file]) => `${file}: ${k}`).sort();
    if (process.env.I18N_DUMP) writeFileSync(`${process.env.I18N_DUMP}.native`, JSON.stringify(missing, null, 1));
    expect(missing).toEqual([]);
  });

  it("has no duplicates, gaps or broken placeholders", () => {
    const seen = new Set<string>();
    for (const row of CATALOG) {
      expect(seen.has(row[0]), `duplicate: ${row[0]}`).toBe(false);
      seen.add(row[0]);
      for (const tr of row.slice(1)) {
        expect(tr.trim(), `empty translation for ${row[0]}`).not.toBe("");
        expect(placeholders(tr), `placeholders in “${tr}”`).toBe(placeholders(row[0]));
      }
    }
  });

  it("translates and interpolates", () => {
    const t = createT(MESSAGES.de);
    expect(t("Unsaved changes")).not.toBe("Unsaved changes");
    expect(interpolate("{n} records", { n: 3 })).toBe("3 records");
    expect(createT(MESSAGES.fr)("never seen before")).toBe("never seen before");
  });

  it("explains jargon in four languages", () => {
    expect(termFor("Debit")).toBe("debit");
    expect(termFor("Input VAT")).toBe("input_tax");
    for (const entry of Object.values(GLOSSARY)) for (const l of ["en", "de", "fr", "it"] as const) expect(entry[l][1].length).toBeGreaterThan(20);
  });

  it("sets up a company in its own language", async () => {
    const names = async (language: "de" | "fr" | "it" | "en") => {
      const ctx = await makeCtx({ seed: false });
      await seedTenant(ctx, { name: "Test", language });
      const one = (sql: string) => ctx.db.value<string>(sql);
      return Promise.all([one("SELECT name FROM taxes WHERE code = 'UN81'"), one("SELECT name FROM countries WHERE code = 'CH'"), one("SELECT name FROM currencies WHERE code = 'CHF'"), one("SELECT name FROM payment_terms WHERE days = 30 AND discount_days IS NULL")]);
    };
    expect(await names("de")).toEqual(["MWST 8,1 % (Normalsatz)", "Schweiz", "Schweizer Franken", "30 Tage netto"]);
    expect(await names("fr")).toEqual(["TVA 8,1 % (taux normal)", "Suisse", "Franc suisse", "30 jours net"]);
    expect(await names("it")).toEqual(["IVA 8,1 % (aliquota normale)", "Svizzera", "Franco svizzero", "30 giorni netto"]);
    expect(await names("en")).toEqual(["VAT 8.1% (standard)", "Switzerland", "Swiss Franc", "30 days net"]);
  });
});
