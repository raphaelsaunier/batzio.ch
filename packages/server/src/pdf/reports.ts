import { formatAmount, formatDate } from "@batzio/core/format";
import { VAT_FORM_DIGITS } from "@batzio/core/swiss/vat";
import type { accountLedger, Report, trialBalance, vatReport } from "../accounting";
import { getSettings } from "../settings";
import type { Ctx } from "../ctx";
import { A4, COLORS, MM, PdfWriter } from "./base";

interface Column {
  label: string;
  width: number;
  align?: "left" | "right";
}

async function start(ctx: Ctx, title: string, subtitle: string) {
  const company = await getSettings(ctx, "company");
  const w = await PdfWriter.create({ title: `${title} – ${company.name}`, author: company.name });
  const header = (writer: PdfWriter) => {
    writer.rect(0, 0, A4.width, 4, COLORS.accent);
    writer.text(company.name || ctx.tenant.name, writer.margin.left, 14 * MM, { size: 9, bold: true, color: COLORS.accent });
    writer.text(`${title} · ${subtitle}`, A4.width - writer.margin.right, 14 * MM, { size: 8, color: COLORS.muted, align: "right" });
    writer.y = 24 * MM;
  };
  header(w);
  w.text(title, w.margin.left, w.y, { size: 16, bold: true });
  w.y += 20;
  w.text(subtitle, w.margin.left, w.y, { size: 9, color: COLORS.muted });
  w.y += 22;
  w.onNewPage = header;
  return { w, company };
}

function table(w: PdfWriter, columns: Column[], rows: { cells: string[]; bold?: boolean; shade?: boolean }[]) {
  const total = columns.reduce((s, c) => s + c.width, 0);
  const scale = w.contentWidth / total;
  const xs: number[] = [];
  let x = w.margin.left;
  for (const c of columns) {
    xs.push(x);
    x += c.width * scale;
  }
  const head = () => {
    w.rect(w.margin.left - 2, w.y - 3, w.contentWidth + 4, 15, COLORS.accentLight);
    columns.forEach((c, i) =>
      w.text(c.label, c.align === "right" ? xs[i] + c.width * scale - 2 : xs[i], w.y, { size: 7.5, bold: true, color: COLORS.accent, align: c.align === "right" ? "right" : "left" }),
    );
    w.y += 17;
  };
  head();
  for (const row of rows) {
    if (w.remaining() < 14) {
      w.addPage();
      head();
    }
    if (row.shade) w.rect(w.margin.left - 2, w.y - 3, w.contentWidth + 4, 14, COLORS.accentLight);
    row.cells.forEach((cell, i) => {
      const c = columns[i];
      const width = c.width * scale - 4;
      let text = cell ?? "";
      while (text.length > 1 && w.font.widthOfTextAtSize(text, 8.5) > width) text = text.slice(0, -2) + "…";
      w.text(text, c.align === "right" ? xs[i] + c.width * scale - 2 : xs[i], w.y, { size: 8.5, bold: row.bold, align: c.align === "right" ? "right" : "left" });
    });
    w.y += 13;
  }
}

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

export async function renderReportPdf(ctx: Ctx, report: Report): Promise<Uint8Array> {
  const ext = report as ExtendedReport;
  const currency = ext.currency ?? (await getSettings(ctx, "accounting")).base_currency ?? "CHF";
  const hasPrior = ext.sections.some((s) => s.lines.some((l) => l.priorAmount !== undefined && l.priorAmount !== null));
  const subtitle = report.period.from ? `${formatDate(report.period.from)} – ${formatDate(report.period.to)}` : `As of ${formatDate(report.period.to)}`;
  const { w } = await start(ctx, report.title, subtitle);
  const rows: { cells: string[]; bold?: boolean; shade?: boolean }[] = [];
  for (const s of ext.sections) {
    rows.push({ cells: hasPrior ? ["", s.title, "", ""] : ["", s.title, ""], bold: true, shade: true });
    for (const l of s.lines) {
      rows.push({
        cells: hasPrior
          ? [l.number ?? "", `${"   ".repeat(l.level)}${l.label}`, formatAmount(l.amount), l.priorAmount != null ? formatAmount(l.priorAmount) : ""]
          : [l.number ?? "", `${"   ".repeat(l.level)}${l.label}`, formatAmount(l.amount)],
        bold: l.kind !== "account",
      });
    }
  }
  if (ext.result) {
    rows.push({
      cells: hasPrior
        ? ["", ext.result.label, formatAmount(ext.result.amount), ext.result.priorAmount != null ? formatAmount(ext.result.priorAmount) : ""]
        : ["", ext.result.label, formatAmount(ext.result.amount)],
      bold: true,
      shade: true,
    });
  }
  const columns: Column[] = hasPrior
    ? [
        { label: "Account", width: 12 },
        { label: "Description", width: 52 },
        { label: currency, width: 20, align: "right" },
        { label: `Prior period (${currency})`, width: 22, align: "right" },
      ]
    : [
        { label: "Account", width: 14 },
        { label: "Description", width: 70 },
        { label: currency, width: 22, align: "right" },
      ];
  table(w, columns, rows);
  w.finalizeFooters(`Generated by Batzio on ${formatDate(new Date().toISOString().slice(0, 10))}`);
  return w.save();
}

export async function renderTrialBalancePdf(ctx: Ctx, tb: Awaited<ReturnType<typeof trialBalance>>): Promise<Uint8Array> {
  const { w } = await start(ctx, "Trial balance", `${formatDate(tb.period.from)} – ${formatDate(tb.period.to)}`);
  table(
    w,
    [
      { label: "Account", width: 10 },
      { label: "Name", width: 40 },
      { label: "Opening", width: 16, align: "right" },
      { label: "Debit", width: 16, align: "right" },
      { label: "Credit", width: 16, align: "right" },
      { label: "Balance", width: 16, align: "right" },
    ],
    [
      ...tb.rows.map((r) => ({ cells: [r.number, r.name, formatAmount(r.opening), formatAmount(r.debit), formatAmount(r.credit), formatAmount(r.balance)] })),
      { cells: ["", "Total", "", formatAmount(tb.totals.debit), formatAmount(tb.totals.credit), ""], bold: true, shade: true },
    ],
  );
  w.finalizeFooters("Generated by Batzio");
  return w.save();
}

export async function renderLedgerPdf(ctx: Ctx, l: Awaited<ReturnType<typeof accountLedger>>): Promise<Uint8Array> {
  const { w } = await start(ctx, `Account ${l.account.number} ${l.account.name}`, `${formatDate(l.period.from)} – ${formatDate(l.period.to)}`);
  table(
    w,
    [
      { label: "Date", width: 13 },
      { label: "Ref.", width: 13 },
      { label: "Description", width: 38 },
      { label: "Contra", width: 22 },
      { label: "Debit", width: 15, align: "right" },
      { label: "Credit", width: 15, align: "right" },
      { label: "Balance", width: 16, align: "right" },
    ],
    [
      { cells: ["", "", "Opening balance", "", "", "", formatAmount(l.opening)], bold: true },
      ...l.rows.map((r) => ({
        cells: [formatDate(r.date), r.ref_nr ?? "", r.description ?? "", r.contra ?? "", r.debit ? formatAmount(r.debit) : "", r.credit ? formatAmount(r.credit) : "", formatAmount(r.balance)],
      })),
      { cells: ["", "", "Closing balance", "", formatAmount(l.totals.debit), formatAmount(l.totals.credit), formatAmount(l.closing)], bold: true, shade: true },
    ],
  );
  w.finalizeFooters("Generated by Batzio");
  return w.save();
}

export async function renderVatPdf(ctx: Ctx, v: Awaited<ReturnType<typeof vatReport>>): Promise<Uint8Array> {
  const ext = v as ExtendedVatReport;
  const currency = (await getSettings(ctx, "accounting")).base_currency ?? "CHF";
  const isNetTaxRate = ext.method === "net_tax_rate";
  const methodLabel = isNetTaxRate ? "net tax rate method" : "effective method";
  const { w, company } = await start(ctx, `VAT return (${methodLabel})`, `${formatDate(v.period.from)} – ${formatDate(v.period.to)}`);
  if (company.vat_number) {
    w.text(`VAT number: ${company.vat_number}`, w.margin.left, w.y, { size: 9 });
    w.y += 18;
  }
  const d = v.digits as Record<string, number>;
  const num = (key: string) => d[key] ?? 0;
  const nz = (key: string) => num(key) !== 0;
  const nzPair = (key: string) => num(key) !== 0 || num(`${key}_tax`) !== 0;
  const row = (digit: string, base: number | null, tax: number | null, bold = false) => ({
    cells: [digit, VAT_FORM_DIGITS[digit] ?? "", base === null ? "" : formatAmount(base), tax === null ? "" : formatAmount(tax)],
    bold,
    shade: bold,
  });
  table(
    w,
    [
      { label: "Digit", width: 10 },
      { label: "Description", width: 60 },
      { label: `Turnover / base (${currency})`, width: 20, align: "right" },
      { label: `Tax (${currency})`, width: 18, align: "right" },
    ],
    [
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
  );
  if (w.remaining() < 60) w.addPage();
  w.y += 16;
  w.text("Details by VAT code", w.margin.left, w.y, { size: 11, bold: true });
  w.y += 18;
  table(
    w,
    [
      { label: "Code", width: 12 },
      { label: "Name", width: 52 },
      { label: `Base (${currency})`, width: 22, align: "right" },
      { label: `Tax (${currency})`, width: 22, align: "right" },
    ],
    v.lines.map((l) => ({ cells: [l.code, l.name, formatAmount(l.base), formatAmount(l.tax)] })),
  );
  if (ext.reconciliation) {
    if (w.remaining() < 70) w.addPage();
    w.y += 16;
    w.text("VAT reconciliation", w.margin.left, w.y, { size: 11, bold: true });
    w.y += 18;
    table(
      w,
      [
        { label: "Description", width: 78 },
        { label: currency, width: 30, align: "right" },
      ],
      [
        { cells: ["VAT turnover (digit 200)", formatAmount(ext.reconciliation.vatTurnover)] },
        { cells: ["GL revenue (class 3)", formatAmount(ext.reconciliation.glRevenue)] },
        { cells: ["Difference", formatAmount(ext.reconciliation.difference)], bold: true, shade: true },
      ],
    );
  }
  w.finalizeFooters("Figures for the ESTV VAT return. Please verify before submission.");
  return w.save();
}

export interface PayslipPdfData {
  employee: Record<string, unknown>;
  slip: Record<string, unknown>;
}

export async function renderPayslipPdf(ctx: Ctx, { employee, slip }: PayslipPdfData): Promise<Uint8Array> {
  const period = `${String(slip.month).padStart(2, "0")}/${slip.year}`;
  const currency = (await getSettings(ctx, "accounting")).base_currency ?? "CHF";
  const { w } = await start(ctx, `Payslip ${period}`, `${employee.firstname} ${employee.lastname}`);
  const lines: [string, string][] = [
    ["Employee", `${employee.firstname} ${employee.lastname}${employee.nr ? ` (${employee.nr})` : ""}`],
    ["AHV number", String(employee.ahv_number ?? "—")],
    ["Job title", String(employee.job_title ?? "—")],
    ["Workload", `${employee.workload_percent ?? 100}%`],
    ["Salary IBAN", String(employee.iban ?? "—")],
  ];
  for (const [k, v] of lines) {
    w.text(k, w.margin.left, w.y, { size: 9, color: COLORS.muted });
    w.text(v, w.margin.left + 40 * MM, w.y, { size: 9 });
    w.y += 13;
  }
  w.y += 10;
  const money = (key: string) => formatAmount(Number(slip[key] ?? 0));
  const neg = (key: string) => (Number(slip[key]) ? `- ${money(key)}` : "");
  table(
    w,
    [
      { label: "Item", width: 70 },
      { label: currency, width: 30, align: "right" },
    ],
    [
      { cells: ["Gross salary", money("gross")], bold: true },
      { cells: ["AHV/IV/EO contribution", neg("ahv")] },
      { cells: ["Unemployment insurance (ALV)", neg("alv")] },
      { cells: ["Occupational pension (BVG)", neg("bvg")] },
      { cells: ["Non-occupational accident insurance (NBU)", neg("nbu")] },
      { cells: ["Daily sickness allowance insurance (KTG)", neg("ktg")] },
      { cells: ["Withholding tax", neg("withholding_tax")] },
      { cells: ["Family allowances", Number(slip.allowances) ? `+ ${money("allowances")}` : ""] },
      { cells: ["Net salary", money("net")], bold: true, shade: true },
    ],
  );
  w.finalizeFooters("Confidential");
  return w.save();
}
