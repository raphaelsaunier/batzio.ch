import { formatDate } from "@batzio/core/format";
import { getResource } from "./resources/registry";
import type { FieldDef, ResourceDef, Row } from "./resources/types";
import { roundHalfAway } from "@batzio/core/money";
import { vatFormRows } from "@batzio/core/swiss/vat";
import { accountLedger, balanceSheet, incomeStatement, trialBalance, vatReport, type Report } from "./accounting";
import { verifyAuditLog } from "./audit";
import { parseJsonArray, refLabels } from "./crud";
import type { Ctx } from "./ctx";
import { openItems } from "./dashboard";
import { AppError } from "./errors";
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
  const methodLabel = ext.method === "net_tax_rate" ? "net tax rate method" : "effective method";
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
      rows: vatFormRows(v.digits, v.method).map((r) => {
        const cells = [r.digit, r.label, r.base === null ? null : m(r.base), r.tax === null ? null : m(r.tax)];
        return r.total ? { cells, bold: true } : cells;
      }),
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

/**
 * The VAT return as an eCH-0217 v2.0 file, for upload to the ESTV portal. The portal recomputes the
 * payable amount from turnover × rate, so it is derived the same way here (rounded once, at the end)
 * and can differ by some Rappen from the VAT booked invoice by invoice.
 */
export async function exportVatXml(ctx: Ctx, from: string, to: string): Promise<{ xml: string; filename: string }> {
  const [company, accounting, report] = await Promise.all([getSettings(ctx, "company"), getSettings(ctx, "accounting"), vatReport(ctx, from, to)]);
  const d = report.digits as Record<string, number>;
  const net = report.method === "net_tax_rate";
  const uid = /CHE\D*(\d{3})\D?(\d{3})\D?(\d{3})/i.exec(company.vat_number ?? "");
  if (!uid) throw new AppError("validation", "Enter your VAT number in the company settings first.", { vat_number: "Required" });

  const amt = (cents: number) => (cents / 100).toFixed(2);
  const el = (name: string, value: string | number) => `<eCH-0217:${name}>${xmlEsc(String(value))}</eCH-0217:${name}>`;
  const optional = (name: string, cents: number) => (cents ? [el(name, amt(cents))] : []);
  const block = (name: string, children: string[]) => [`<eCH-0217:${name}>`, ...children.map((c) => `  ${c}`), `</eCH-0217:${name}>`];

  let payable = 0; // in cents, unrounded
  const perRate = (name: string, rows: { rate: number; turnover: number; activity?: string }[]) =>
    rows.flatMap((r) => {
      payable += (r.turnover * r.rate) / 100;
      return block(name, [...(r.activity ? [el("activityID", r.activity)] : []), el("taxRate", r.rate.toFixed(2)), el("turnover", amt(r.turnover))]);
    });
  const byRate = (rows: { rate: number; base: number }[]) => {
    const sums = new Map<number, number>();
    for (const r of rows) sums.set(r.rate, (sums.get(r.rate) ?? 0) + r.base);
    return [...sums].filter(([rate, turnover]) => rate > 0 && turnover !== 0).sort(([x], [y]) => y - x).map(([rate, turnover]) => ({ rate, turnover }));
  };
  const acquisition = byRate(report.lines.filter((l) => l.is_reverse_charge));

  let method: string[];
  if (net) {
    // From 2025 the net tax rate method is declared per activity, with the code ESTV assigned to it.
    const simple = from >= "2025-01-01";
    const rates = [
      { rate: accounting.vat_net_tax_rate_1 ?? 0, activity: accounting.vat_activity_id_1, turnover: d["322"] + d["323"] },
      { rate: accounting.vat_net_tax_rate_2 ?? 0, activity: accounting.vat_activity_id_2, turnover: d["332"] + d["333"] },
    ].filter((r) => r.turnover !== 0);
    if (rates.some((r) => !r.rate)) throw new AppError("validation", "Enter your net tax rate in the accounting settings first.", { vat_net_tax_rate_1: "Required" });
    if (simple && rates.some((r) => !/^\S{5}$/.test(r.activity ?? ""))) {
      throw new AppError("validation", "Enter the 5-character activity code ESTV assigned to your net tax rate in the accounting settings first.", { vat_activity_id_1: "Required" });
    }
    method = block(simple ? "simpleTaxRateMethod" : "netTaxRateMethod", [
      ...perRate("suppliesPerTaxRate", rates.map((r) => ({ rate: r.rate, turnover: r.turnover, activity: simple ? r.activity! : undefined }))),
      ...perRate("acquisitionTax", acquisition),
    ]);
  } else {
    payable -= d["479"];
    method = block("effectiveReportingMethod", [
      el("grossOrNet", 1),
      ...optional("opted", d["205"]),
      ...perRate("suppliesPerTaxRate", byRate(report.lines.filter((l) => l.type === "sales" && l.digit !== "900" && l.digit !== "910"))),
      ...perRate("acquisitionTax", acquisition),
      ...optional("inputTaxMaterialAndServices", d["400"]),
      ...optional("inputTaxInvestments", d["405"]),
      ...optional("subsequentInputTaxDeduction", d["410"]),
      ...optional("inputTaxCorrections", d["415"]),
      ...optional("inputTaxReductions", d["420"]),
    ]);
  }

  const body = [
    ...block("generalInformation", [
      el("uid", `CHE${uid[1]}${uid[2]}${uid[3]}`),
      el("organisationName", company.name || ctx.tenant.name),
      el("generationTime", `${new Date().toISOString().slice(0, 19)}Z`),
      el("reportingPeriodFrom", from),
      el("reportingPeriodTill", to),
      el("typeOfSubmission", 1),
      el("formOfReporting", report.accountingType === "collected" ? 2 : 1),
      el("businessReferenceId", `VAT-${from}-${to}`),
      ...["<eCH-0217:sendingApplication>", "  <eCH-0058:manufacturer>Batzio</eCH-0058:manufacturer>", "  <eCH-0058:product>Batzio</eCH-0058:product>", "  <eCH-0058:productVersion>1.0</eCH-0058:productVersion>", "</eCH-0217:sendingApplication>"],
    ]),
    ...block("turnoverComputation", [
      el("totalConsideration", amt(d["200"])),
      ...optional("suppliesToForeignCountries", d["220"]),
      ...optional("suppliesAbroad", d["221"]),
      ...optional("transferNotificationProcedure", d["225"]),
      ...optional("suppliesExemptFromTax", d["230"]),
      ...optional("reductionOfConsideration", d["235"]),
      ...(d["280"] ? block("variousDeduction", [el("amountVariousDeduction", amt(d["280"])), el("descriptionVariousDeduction", "Diverses")]) : []),
    ]),
    ...method,
    el("payableTax", amt(roundHalfAway(payable))),
    ...(d["900"] || d["910"] ? block("otherFlowsOfFunds", [...optional("subsidies", d["900"]), ...optional("donations", d["910"])]) : []),
  ];
  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<eCH-0217:VATDeclaration xmlns:eCH-0217="http://www.ech.ch/xmlns/eCH-0217/2" xmlns:eCH-0058="http://www.ech.ch/xmlns/eCH-0058/5">`,
    ...body.map((line) => `  ${line}`),
    `</eCH-0217:VATDeclaration>`,
    ``,
  ].join("\n");
  return { xml, filename: `vat-return-${from}-${to}.xml` };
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
