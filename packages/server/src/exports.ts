import { formatDate } from "@batzio/core/format";
import { getResource } from "./resources/registry";
import type { FieldDef, ResourceDef, Row } from "./resources/types";
import { VAT_FORM_DIGITS } from "@batzio/core/swiss/vat";
import { accountLedger, balanceSheet, incomeStatement, trialBalance, vatReport, type Report } from "./accounting";
import { verifyAuditLog } from "./audit";
import { parseJsonArray, refLabels } from "./crud";
import type { Ctx } from "./ctx";
import { openItems } from "./dashboard";
import { getSettings } from "./settings";
import type { CellType, Sheet } from "./xlsx";

type ReportLineWithPrior = Report["sections"][number]["lines"][number] & { priorAmount?: number | null };
type ExtendedReport = Report & {
  priorPeriod?: { from: string | null; to: string };
  provisionalCount?: number;
  currency?: string;
  sections: { title: string; lines: ReportLineWithPrior[]; total: number }[];
  result?: { label: string; amount: number; priorAmount?: number | null };
};
type ExtendedVatReport = Awaited<ReturnType<typeof vatReport>> & {
  method?: "effective" | "net_tax_rate";
  reconciliation?: { vatTurnover: number; glRevenue: number; difference: number };
};

const TYPE_MAP: Partial<Record<FieldDef["type"], CellType>> = {
  money: "money",
  decimal: "number",
  percent: "number",
  int: "integer",
  date: "date",
  boolean: "boolean",
};

/** Converts records into a spreadsheet with readable labels and typed cells. */
export async function resourceSheet(ctx: Ctx, res: ResourceDef, rows: Row[]): Promise<Sheet> {
  const fields = res.fields.filter((f) => (!f.hidden || f.name === "id") && f.type !== "json");
  const labels = await refLabels(ctx, res, rows, getResource);
  return {
    name: res.labelPlural,
    title: [`${res.labelPlural} — ${ctx.tenant.name}`, `Exported ${formatDate(new Date().toISOString().slice(0, 10))}`],
    columns: fields.map((f) => ({ header: f.label, type: f.type === "int" && f.ref ? "string" : (TYPE_MAP[f.type] ?? "string") })),
    rows: rows.map((row) =>
      fields.map((f) => {
        const v = row[f.name];
        if (v === null || v === undefined) return null;
        switch (f.type) {
          case "money":
            return Number(v) / 100;
          case "boolean":
            return Boolean(Number(v));
          case "ref":
            return labels[f.name]?.[String(v)] ?? `#${v}`;
          case "tags":
            return parseJsonArray<number>(v)
              .map((id) => labels[f.name]?.[String(id)] ?? `#${id}`)
              .join(", ");
          case "enum":
            return f.options?.find((o) => o.value === v)?.label ?? String(v);
          case "decimal":
          case "percent":
          case "int":
            return Number(v);
          default:
            return String(v);
        }
      }),
    ),
  };
}

const m = (cents: number) => cents / 100;

export function reportSheet(report: Report, company: string, currency?: string): Sheet {
  const ext = report as ExtendedReport;
  const ccy = currency ?? ext.currency ?? "CHF";
  const hasPrior = ext.sections.some((s) => s.lines.some((l) => l.priorAmount !== undefined && l.priorAmount !== null));
  const rows: Sheet["rows"] = [];
  for (const section of ext.sections) {
    rows.push({ cells: hasPrior ? [null, section.title, null, null] : [null, section.title, null], bold: true });
    for (const line of section.lines) {
      rows.push({
        cells: hasPrior
          ? [line.number ?? null, `${"    ".repeat(line.level)}${line.label}`, m(line.amount), line.priorAmount != null ? m(line.priorAmount) : null]
          : [line.number ?? null, `${"    ".repeat(line.level)}${line.label}`, m(line.amount)],
        bold: line.kind !== "account",
      });
    }
    rows.push(hasPrior ? [null, null, null, null] : [null, null, null]);
  }
  if (ext.result) {
    rows.push({
      cells: hasPrior
        ? [null, ext.result.label, m(ext.result.amount), ext.result.priorAmount != null ? m(ext.result.priorAmount) : null]
        : [null, ext.result.label, m(ext.result.amount)],
      bold: true,
    });
  }
  const period = report.period.from ? `${formatDate(report.period.from)} – ${formatDate(report.period.to)}` : `as of ${formatDate(report.period.to)}`;
  return {
    name: report.title,
    title: [`${report.title} — ${company}`, period],
    columns: [
      { header: "Account", width: 10 },
      { header: "Description", width: 52 },
      { header: `Amount ${ccy}`, type: "money", width: 16 },
      ...(hasPrior ? [{ header: `Prior period ${ccy}`, type: "money" as const, width: 16 }] : []),
    ],
    rows,
  };
}

export function trialBalanceSheet(tb: Awaited<ReturnType<typeof trialBalance>>, company: string): Sheet {
  return {
    name: "Trial balance",
    title: [`Trial balance — ${company}`, `${formatDate(tb.period.from)} – ${formatDate(tb.period.to)}`],
    columns: [
      { header: "Account", width: 10 },
      { header: "Name", width: 44 },
      { header: "Type", width: 12 },
      { header: "Opening", type: "money" },
      { header: "Debit", type: "money" },
      { header: "Credit", type: "money" },
      { header: "Balance", type: "money" },
    ],
    rows: [
      ...tb.rows.map((r) => [r.number, r.name, r.type, m(r.opening), m(r.debit), m(r.credit), m(r.balance)]),
      { cells: [null, "Total", null, null, m(tb.totals.debit), m(tb.totals.credit), null], bold: true },
    ],
  };
}

export function ledgerSheet(l: Awaited<ReturnType<typeof accountLedger>>, company: string): Sheet {
  return {
    name: `Ledger ${l.account.number}`,
    title: [`Account ${l.account.number} ${l.account.name} — ${company}`, `${formatDate(l.period.from)} – ${formatDate(l.period.to)}`],
    columns: [
      { header: "Date", type: "date", width: 12 },
      { header: "Reference", width: 14 },
      { header: "Description", width: 44 },
      { header: "Contra account", width: 30 },
      { header: "VAT", width: 8 },
      { header: "Debit", type: "money" },
      { header: "Credit", type: "money" },
      { header: "Balance", type: "money" },
    ],
    rows: [
      { cells: [null, null, "Opening balance", null, null, null, null, m(l.opening)], bold: true },
      ...l.rows.map((r) => [r.date, r.ref_nr, r.description, r.contra, r.tax_code, r.debit ? m(r.debit) : null, r.credit ? m(r.credit) : null, m(r.balance)]),
      { cells: [null, null, "Closing balance", null, null, m(l.totals.debit), m(l.totals.credit), m(l.closing)], bold: true },
    ],
  };
}

export function vatSheets(v: Awaited<ReturnType<typeof vatReport>>, company: string, currency = "CHF"): Sheet[] {
  const ext = v as ExtendedVatReport;
  const period = `${formatDate(v.period.from)} – ${formatDate(v.period.to)}`;
  const digits = v.digits as Record<string, number>;
  const num = (key: string) => digits[key] ?? 0;
  const nz = (key: string) => num(key) !== 0;
  const nzPair = (key: string) => num(key) !== 0 || num(`${key}_tax`) !== 0;
  const isNetTaxRate = ext.method === "net_tax_rate";
  const methodLabel = isNetTaxRate ? "net tax rate method" : "effective method";
  const row = (digit: string, base: number | null, tax: number | null, bold = false): Sheet["rows"][number] => {
    const cells = [digit, VAT_FORM_DIGITS[digit] ?? digit, base === null ? null : m(base), tax === null ? null : m(tax)];
    return bold ? { cells, bold: true } : cells;
  };
  const sheets: Sheet[] = [
    {
      name: "VAT return",
      title: [`VAT return (${methodLabel}) — ${company}`, period],
      columns: [
        { header: "Digit", width: 8 },
        { header: "Description", width: 56 },
        { header: `Turnover / base ${currency}`, type: "money" },
        { header: `Tax ${currency}`, type: "money" },
      ],
      rows: [
        row("200", num("200"), null),
        ...(nz("205") ? [row("205", num("205"), null)] : []),
        row("220", num("220"), null),
        row("221", num("221"), null),
        ...(nz("225") ? [row("225", num("225"), null)] : []),
        row("230", num("230"), null),
        ...(nz("235") ? [row("235", num("235"), null)] : []),
        ...(nz("280") ? [row("280", num("280"), null)] : []),
        row("289", num("289"), null),
        row("299", num("299"), null, true),
        ...(nzPair("302") ? [row("302", num("302"), num("302_tax"))] : []),
        row("303", num("303"), num("303_tax")),
        ...(nzPair("312") ? [row("312", num("312"), num("312_tax"))] : []),
        row("313", num("313"), num("313_tax")),
        ...(isNetTaxRate || nzPair("322") ? [row("322", num("322"), num("322_tax"))] : []),
        ...(isNetTaxRate || nzPair("332") ? [row("332", num("332"), num("332_tax"))] : []),
        ...(nzPair("342") ? [row("342", num("342"), num("342_tax"))] : []),
        row("343", num("343"), num("343_tax")),
        row("382", num("382"), num("382_tax")),
        row("399", null, num("399"), true),
        row("400", null, num("400")),
        row("405", null, num("405")),
        ...(nz("410") ? [row("410", null, num("410"))] : []),
        ...(nz("415") ? [row("415", null, num("415"))] : []),
        ...(nz("420") ? [row("420", null, num("420"))] : []),
        row("479", null, num("479"), true),
        row("500", null, num("500"), true),
        row("510", null, num("510"), true),
        ...(nz("900") ? [row("900", num("900"), null)] : []),
        ...(nz("910") ? [row("910", num("910"), null)] : []),
      ],
    },
    {
      name: "By VAT code",
      title: [`VAT by code — ${company}`, period],
      columns: [
        { header: "Code", width: 8 },
        { header: "Name", width: 40 },
        { header: "Rate %", type: "number" },
        { header: "Digit", width: 8 },
        { header: `Base ${currency}`, type: "money" },
        { header: `Tax ${currency}`, type: "money" },
      ],
      rows: v.lines.map((l) => [l.code, l.name, l.rate, l.digit, m(l.base), m(l.tax)]),
    },
  ];
  if (ext.reconciliation) {
    sheets.push({
      name: "VAT reconciliation",
      title: [`VAT reconciliation — ${company}`, period],
      columns: [
        { header: "Description", width: 44 },
        { header: `Amount ${currency}`, type: "money", width: 16 },
      ],
      rows: [
        ["VAT turnover (digit 200)", m(ext.reconciliation.vatTurnover)],
        ["GL revenue (class 3)", m(ext.reconciliation.glRevenue)],
        { cells: ["Difference", m(ext.reconciliation.difference)], bold: true },
      ],
    });
  }
  return sheets;
}

const xmlEsc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Generates an ESTV-structured XML VAT return (eCH-0217) for the given period. */
export async function exportVatXml(ctx: Ctx, from: string, to: string): Promise<{ xml: string; filename: string }> {
  const [company, accounting, report] = await Promise.all([
    getSettings(ctx, "company"),
    getSettings(ctx, "accounting"),
    vatReport(ctx, from, to) as Promise<ExtendedVatReport>,
  ]);
  const d = report.digits as Record<string, number>;
  const num = (key: string) => d[key] ?? 0;
  const nz = (key: string) => num(key) !== 0;
  const nzPair = (key: string) => num(key) !== 0 || num(`${key}_tax`) !== 0;
  const amt = (cents: number) => (cents / 100).toFixed(2);
  const method = report.method ?? accounting.vat_method ?? "effective";
  const isNetTaxRate = method === "net_tax_rate";
  const currency = accounting.base_currency || "CHF";
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<eCH-0217:vatDeclaration xmlns:eCH-0217="http://www.ech.ch/xmlns/eCH-0217/2" version="2.0">`,
    `  <header>`,
    `    <companyName>${xmlEsc(company.name || ctx.tenant.name)}</companyName>`,
    ...(company.vat_number ? [`    <uid>${xmlEsc(company.vat_number)}</uid>`] : []),
    `    <currency>${xmlEsc(currency)}</currency>`,
    `    <periodFrom>${xmlEsc(from)}</periodFrom>`,
    `    <periodTo>${xmlEsc(to)}</periodTo>`,
    `    <accountingMethod>${xmlEsc(method)}</accountingMethod>`,
    `    <accountingType>${xmlEsc(accounting.vat_accounting_type ?? "agreed")}</accountingType>`,
    `    <generatedAt>${new Date().toISOString()}</generatedAt>`,
    `  </header>`,
    `  <turnover>`,
    `    <digit200>${amt(num("200"))}</digit200>`,
    ...(nz("205") ? [`    <digit205>${amt(num("205"))}</digit205>`] : []),
    `    <digit220>${amt(num("220"))}</digit220>`,
    `    <digit221>${amt(num("221"))}</digit221>`,
    ...(nz("225") ? [`    <digit225>${amt(num("225"))}</digit225>`] : []),
    `    <digit230>${amt(num("230"))}</digit230>`,
    ...(nz("235") ? [`    <digit235>${amt(num("235"))}</digit235>`] : []),
    ...(nz("280") ? [`    <digit280>${amt(num("280"))}</digit280>`] : []),
    `    <digit289>${amt(num("289"))}</digit289>`,
    `    <digit299>${amt(num("299"))}</digit299>`,
    `  </turnover>`,
    `  <taxCalculation>`,
  ];
  const pairTag = (digit: string) =>
    `    <digit${digit}><base>${amt(num(digit))}</base><tax>${amt(num(`${digit}_tax`))}</tax></digit${digit}>`;
  if (nzPair("302")) lines.push(pairTag("302"));
  lines.push(pairTag("303"));
  if (nzPair("312")) lines.push(pairTag("312"));
  lines.push(pairTag("313"));
  if (isNetTaxRate || nzPair("322")) lines.push(pairTag("322"));
  if (isNetTaxRate || nzPair("332")) lines.push(pairTag("332"));
  if (nzPair("342")) lines.push(pairTag("342"));
  lines.push(pairTag("343"));
  lines.push(pairTag("382"));
  lines.push(
    `    <digit399>${amt(num("399"))}</digit399>`,
    `  </taxCalculation>`,
    `  <inputTax>`,
    `    <digit400>${amt(num("400"))}</digit400>`,
    `    <digit405>${amt(num("405"))}</digit405>`,
    ...(nz("410") ? [`    <digit410>${amt(num("410"))}</digit410>`] : []),
    ...(nz("415") ? [`    <digit415>${amt(num("415"))}</digit415>`] : []),
    ...(nz("420") ? [`    <digit420>${amt(num("420"))}</digit420>`] : []),
    `    <digit479>${amt(num("479"))}</digit479>`,
    `  </inputTax>`,
    `  <settlement>`,
    `    <digit500>${amt(num("500"))}</digit500>`,
    `    <digit510>${amt(num("510"))}</digit510>`,
    `  </settlement>`,
  );
  if (nz("900") || nz("910")) {
    lines.push(
      `  <otherFlows>`,
      ...(nz("900") ? [`    <digit900>${amt(num("900"))}</digit900>`] : []),
      ...(nz("910") ? [`    <digit910>${amt(num("910"))}</digit910>`] : []),
      `  </otherFlows>`,
    );
  }
  lines.push(`</eCH-0217:vatDeclaration>`, ``);
  return { xml: lines.join("\n"), filename: `vat-return-${from}-${to}.xml` };
}

/** Generates a complete GeBüV / OR Art. 958f archival package for a fiscal year. */
export async function exportAuditArchive(ctx: Ctx, year: number): Promise<Record<string, unknown>> {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const [
    company,
    accounting,
    audit_verification,
    balance_sheet,
    income_statement,
    trial_balance,
    vat_return,
    open_receivables,
    open_payables,
    entries,
    lines,
    vouchers,
  ] = await Promise.all([
    getSettings(ctx, "company"),
    getSettings(ctx, "accounting"),
    verifyAuditLog(ctx),
    balanceSheet(ctx, to),
    incomeStatement(ctx, from, to),
    trialBalance(ctx, from, to),
    vatReport(ctx, from, to),
    openItems(ctx, "receivables", to),
    openItems(ctx, "payables", to),
    ctx.db.all<{
      id: number;
      ref_nr: string | null;
      date: string;
      description: string;
      type: string;
      source_type: string | null;
      source_id: number | null;
      currency_code: string;
      exchange_rate: number;
      total: number;
      is_locked: number;
      reversal_of_id: number | null;
      file_id: number | null;
      created_at: string;
      created_by: string | null;
    }>(
      `SELECT id, ref_nr, date, description, type, source_type, source_id, currency_code, exchange_rate, total, is_locked, reversal_of_id, file_id, created_at, created_by
       FROM journal_entries WHERE date BETWEEN ? AND ? ORDER BY date, id`,
      from,
      to,
    ),
    ctx.db.all<{
      id: number;
      entry_id: number;
      sort: number;
      debit_account_id: number;
      debit_account: string;
      credit_account_id: number;
      credit_account: string;
      amount: number;
      tax_id: number | null;
      tax_code: string | null;
      vat_amount: number | null;
      description: string | null;
      contact_id: number | null;
    }>(
      `SELECT l.id, l.entry_id, l.sort, l.debit_account_id, da.number AS debit_account,
              l.credit_account_id, ca.number AS credit_account, l.amount, l.tax_id,
              t.code AS tax_code, l.vat_amount, l.description, l.contact_id
       FROM journal_lines l
       JOIN accounts da ON da.id = l.debit_account_id
       JOIN accounts ca ON ca.id = l.credit_account_id
       LEFT JOIN taxes t ON t.id = l.tax_id
       WHERE l.entry_id IN (SELECT id FROM journal_entries WHERE date BETWEEN ? AND ?)
       ORDER BY l.entry_id, l.sort, l.id`,
      from,
      to,
    ),
    ctx.db.all<{
      id: number;
      name: string;
      sha256: string | null;
      ref_type: string | null;
      ref_id: number | null;
    }>(
      `SELECT id, name, sha256, ref_type, ref_id
       FROM files
       WHERE id IN (
         SELECT file_id FROM bills WHERE file_id IS NOT NULL AND date BETWEEN ? AND ?
         UNION
         SELECT file_id FROM expenses WHERE file_id IS NOT NULL AND date BETWEEN ? AND ?
         UNION
         SELECT file_id FROM journal_entries WHERE file_id IS NOT NULL AND date BETWEEN ? AND ?
       )
       OR (ref_type = 'bills' AND ref_id IN (SELECT id FROM bills WHERE date BETWEEN ? AND ?))
       OR (ref_type = 'expenses' AND ref_id IN (SELECT id FROM expenses WHERE date BETWEEN ? AND ?))
       OR (ref_type = 'journal_entries' AND ref_id IN (SELECT id FROM journal_entries WHERE date BETWEEN ? AND ?))
       OR (ref_type IN ('invoices', 'credit_notes', 'quotes', 'orders', 'deliveries', 'purchase_orders', 'documents')
           AND ref_id IN (SELECT id FROM documents WHERE date BETWEEN ? AND ?))
       OR (ref_type IS NOT NULL AND ref_id IS NOT NULL
           AND ref_type NOT IN ('bills', 'expenses', 'journal_entries', 'invoices', 'credit_notes', 'quotes', 'orders', 'deliveries', 'purchase_orders', 'documents')
           AND substr(created_at, 1, 4) = ?)
       ORDER BY id`,
      from,
      to,
      from,
      to,
      from,
      to,
      from,
      to,
      from,
      to,
      from,
      to,
      from,
      to,
      String(year),
    ),
  ]);
  const linesByEntry = new Map<number, typeof lines>();
  for (const l of lines) {
    const list = linesByEntry.get(l.entry_id);
    if (list) list.push(l);
    else linesByEntry.set(l.entry_id, [l]);
  }
  const journal = entries.map((e) => ({ ...e, lines: linesByEntry.get(e.id) ?? [] }));
  return {
    standard: "GeBüV / OR Art. 958f",
    year,
    period: { from, to },
    generated_at: new Date().toISOString(),
    company: {
      name: company.name || ctx.tenant.name,
      legal_form: company.legal_form,
      vat_number: company.vat_number,
      commercial_register: company.commercial_register,
      street: company.street,
      house_number: company.house_number,
      postcode: company.postcode,
      city: company.city,
      country_code: company.country_code,
      base_currency: accounting.base_currency || "CHF",
    },
    audit_verification,
    balance_sheet,
    income_statement,
    trial_balance,
    vat_return,
    open_receivables,
    open_payables,
    journal,
    vouchers,
  };
}
