import { calculatePayslip, DEFAULT_PAYROLL_RATES, type PayrollRates } from "@batzio/core/calc/payroll";
import type { Row } from "./resources/types";
import { SYSTEM_ACCOUNTS } from "@batzio/core/swiss/chart-of-accounts";
import { accountIdByNumber, postEntry, reverseEntry, type EntryLineInput } from "./accounting";
import { audit } from "./audit";
import { patchColumns } from "./crud";
import type { Ctx } from "./ctx";
import { AppError } from "./errors";
import { getSettings } from "./settings";

export interface EmployeeRow {
  id: number;
  nr: string | null;
  firstname: string;
  lastname: string;
  birthday?: string | null;
  iban?: string | null;
  entry_date: string | null;
  exit_date: string | null;
  workload_percent?: number;
  weekly_hours?: number | null;
  salary_type: "monthly" | "hourly";
  monthly_salary: number;
  thirteenth_salary: number;
  bvg_rate: number;
  bvg_employer_rate?: number | null;
  nbu_rate: number;
  ktg_rate: number;
  ktg_employer_rate?: number | null;
  withholding_tax_rate: number;
  child_allowance: number;
  is_active: number;
}

export interface PayslipRow {
  id: number;
  employee_id: number;
  year: number;
  month: number;
  gross: number;
  net: number;
  status: string;
  journal_entry_id: number | null;
  details: string | null;
}

export interface PayslipOptions {
  rates?: PayrollRates;
  ytdGrossBefore?: number;
  ytdAlvBaseBefore?: number;
  employedMonthsInYear?: number;
  year?: number;
  month?: number;
  ktgEmployerDefault?: number | null;
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const monthEnd = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}-${String(daysInMonth(year, month)).padStart(2, "0")}`;
const monthStart = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}-01`;

function monthFraction(entryDate: string | null, exitDate: string | null, year: number, month: number): number {
  const mStart = monthStart(year, month);
  const mEnd = monthEnd(year, month);
  if (entryDate && entryDate > mEnd) return 0;
  if (exitDate && exitDate < mStart) return 0;
  const totalDays = daysInMonth(year, month);
  const startDay = entryDate && entryDate > mStart ? Number(entryDate.slice(8, 10)) : 1;
  const endDay = exitDate && exitDate < mEnd ? Number(exitDate.slice(8, 10)) : totalDays;
  const activeDays = Math.max(0, endDay - startDay + 1);
  return activeDays === totalDays ? 1 : activeDays / totalDays;
}

function employmentMonthsInYear(entryDate: string | null, exitDate: string | null, year: number): { exact: number; whole: number } {
  let exact = 0;
  let activeMonths = 0;
  for (let m = 1; m <= 12; m++) {
    const frac = monthFraction(entryDate, exitDate, year, m);
    if (frac > 0) {
      exact += frac;
      activeMonths++;
    }
  }
  return { exact, whole: Math.max(1, Math.min(12, activeMonths || 12)) };
}

async function loadPayrollConfig(ctx: Ctx): Promise<{ rates: PayrollRates; ktgEmployerDefault: number | null }> {
  const accounting = await getSettings(ctx, "accounting");
  const rates: PayrollRates = {
    ...DEFAULT_PAYROLL_RATES,
    fak: accounting.payroll_fak_rate ?? DEFAULT_PAYROLL_RATES.fak,
    uvgBu: accounting.payroll_uvg_bu_rate ?? DEFAULT_PAYROLL_RATES.uvgBu,
    adminCost: accounting.payroll_admin_cost_rate ?? DEFAULT_PAYROLL_RATES.adminCost,
  };
  return {
    rates,
    ktgEmployerDefault: accounting.payroll_ktg_employer_rate ?? null,
  };
}

/** Loads year-to-date gross & ALV/UVG-insured base before `beforeMonth` plus employed months in `year`. */
export async function loadYtdPayroll(
  ctx: Ctx,
  employeeId: number,
  year: number,
  beforeMonth: number,
): Promise<{ ytdGrossBefore: number; ytdAlvBaseBefore: number; employedMonthsInYear: number }> {
  const employee = await ctx.db.first<Pick<EmployeeRow, "entry_date" | "exit_date">>(
    "SELECT entry_date, exit_date FROM employees WHERE id = ?",
    employeeId,
  );
  const { whole: employedMonthsInYear } = employmentMonthsInYear(
    employee?.entry_date ?? null,
    employee?.exit_date ?? null,
    year,
  );
  const priorSlips = await ctx.db.all<{ gross: number; details: string | null }>(
    "SELECT gross, details FROM payslips WHERE employee_id = ? AND year = ? AND month < ? ORDER BY month ASC",
    employeeId,
    year,
    beforeMonth,
  );
  let ytdGrossBefore = 0;
  let ytdAlvBaseBefore = 0;
  for (const slip of priorSlips) {
    ytdGrossBefore += slip.gross;
    let alvBase: number | null = null;
    if (slip.details) {
      try {
        const parsed = JSON.parse(slip.details) as { alvBase?: unknown };
        if (typeof parsed.alvBase === "number" && Number.isFinite(parsed.alvBase)) {
          alvBase = parsed.alvBase;
        }
      } catch {
        alvBase = null;
      }
    }
    if (alvBase === null) {
      alvBase = Math.min(slip.gross, DEFAULT_PAYROLL_RATES.alvCeilingMonthly);
    }
    ytdAlvBaseBefore += alvBase;
  }
  return { ytdGrossBefore, ytdAlvBaseBefore, employedMonthsInYear };
}

export function payslipValues(employee: EmployeeRow, gross: number, opts?: PayslipOptions) {
  const rates = opts?.rates ?? DEFAULT_PAYROLL_RATES;
  const roundedGross = Math.max(0, Math.round(gross));
  const annualCeiling = rates.alvCeilingAnnual ?? rates.alvCeilingMonthly * 12;
  let alvBase: number;
  if (opts?.ytdGrossBefore !== undefined && opts?.ytdGrossBefore !== null) {
    const months = Math.max(1, Math.min(12, Math.round(opts.employedMonthsInYear ?? 12)));
    const proRataCeiling = Math.round((annualCeiling * months) / 12);
    const prevGross = Math.max(0, Math.round(opts.ytdGrossBefore));
    const prevBase =
      opts.ytdAlvBaseBefore !== undefined && opts.ytdAlvBaseBefore !== null
        ? Math.max(0, Math.round(opts.ytdAlvBaseBefore))
        : Math.min(prevGross, proRataCeiling);
    alvBase = Math.max(0, Math.min(prevGross + roundedGross, proRataCeiling) - prevBase);
  } else {
    alvBase = Math.min(roundedGross, rates.alvCeilingMonthly);
  }

  const result = calculatePayslip(
    {
      gross,
      bvgRate: employee.bvg_rate,
      bvgEmployerRate: employee.bvg_employer_rate ?? null,
      nbuRate: employee.nbu_rate,
      ktgRate: employee.ktg_rate,
      ktgEmployerRate: employee.ktg_employer_rate ?? opts?.ktgEmployerDefault ?? null,
      withholdingTaxRate: employee.withholding_tax_rate,
      childAllowance: employee.child_allowance,
      // The salary the pension fund insures: twelve (or thirteen) monthly salaries; hourly wages extrapolated.
      bvgAnnualSalary: employee.salary_type === "hourly" ? gross * 12 : employee.monthly_salary * (employee.thirteenth_salary ? 13 : 12),
      ytdGrossBefore: opts?.ytdGrossBefore,
      ytdAlvBaseBefore: opts?.ytdAlvBaseBefore,
      employedMonthsInYear: opts?.employedMonthsInYear,
      weeklyHours: employee.weekly_hours ?? null,
      birthday: employee.birthday ?? null,
      payYear: opts?.year,
      payMonth: opts?.month,
    },
    rates,
  );
  return {
    gross: result.gross,
    ahv: result.ahv,
    alv: result.alv,
    bvg: result.bvg,
    nbu: result.nbu,
    ktg: result.ktg,
    withholding_tax: result.withholding_tax,
    allowances: result.allowances,
    net: result.net,
    employer_cost: result.employer_cost,
    details: JSON.stringify({ employer: result.employer, rates, alvBase }),
  };
}

/** Creates draft payslips for every employee active in the given month. */
export async function runPayroll(ctx: Ctx, year: number, month: number): Promise<{ created: number; skipped: number }> {
  if (month < 1 || month > 12) throw new AppError("validation", "Month must be between 1 and 12.");
  const start = monthStart(year, month);
  const end = monthEnd(year, month);
  const { rates, ktgEmployerDefault } = await loadPayrollConfig(ctx);
  const employees = await ctx.db.all<EmployeeRow>(
    `SELECT * FROM employees WHERE is_active = 1 AND (entry_date IS NULL OR entry_date <= ?) AND (exit_date IS NULL OR exit_date >= ?)`,
    end,
    start,
  );
  let created = 0;
  let skipped = 0;
  for (const e of employees) {
    const exists = await ctx.db.value<number>("SELECT id FROM payslips WHERE employee_id = ? AND year = ? AND month = ?", e.id, year, month);
    if (exists) {
      skipped++;
      continue;
    }
    const frac = monthFraction(e.entry_date, e.exit_date, year, month);
    const months = employmentMonthsInYear(e.entry_date, e.exit_date, year);
    let gross =
      e.salary_type === "monthly"
        ? frac === 1
          ? e.monthly_salary
          : Math.round(e.monthly_salary * frac)
        : 0;
    const isExitMonth = Boolean(e.exit_date && e.exit_date >= start && e.exit_date <= end);
    if (e.thirteenth_salary && e.salary_type === "monthly" && (month === 12 || isExitMonth)) {
      gross += months.exact === 12 ? e.monthly_salary : Math.round((e.monthly_salary * months.exact) / 12);
    }
    const ytd = await loadYtdPayroll(ctx, e.id, year, month);
    const v = payslipValues(e, gross, {
      rates,
      ktgEmployerDefault,
      year,
      month,
      ...ytd,
    });
    await ctx.db.run(
      `INSERT INTO payslips (employee_id, year, month, gross, ahv, alv, bvg, nbu, ktg, withholding_tax, allowances, net, employer_cost, details, status, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
      e.id, year, month, v.gross, v.ahv, v.alv, v.bvg, v.nbu, v.ktg, v.withholding_tax, v.allowances, v.net, v.employer_cost, v.details,
      ctx.actor.name, ctx.actor.name,
    );
    created++;
  }
  await audit(ctx, { action: "payroll_run", resource: "payslips", summary: `Payroll ${month}/${year}: ${created} payslips created` });
  return { created, skipped };
}

/** `prepare` hook: recalculates deductions whenever the gross amount changes. */
export async function preparePayslip(ctx: Ctx, data: Row, existing: Row | null): Promise<Row> {
  const employeeId = Number(data.employee_id ?? existing?.employee_id);
  const employee = await ctx.db.first<EmployeeRow>("SELECT * FROM employees WHERE id = ?", employeeId);
  if (!employee) throw new AppError("validation", "Employee not found.", { employee_id: "Unknown employee" });
  const gross = Number(data.gross ?? existing?.gross ?? employee.monthly_salary);
  const year = Number(data.year ?? existing?.year ?? new Date().getUTCFullYear());
  const month = Number(data.month ?? existing?.month ?? new Date().getUTCMonth() + 1);
  const [{ rates, ktgEmployerDefault }, ytd] = await Promise.all([
    loadPayrollConfig(ctx),
    loadYtdPayroll(ctx, employeeId, year, month),
  ]);
  return {
    ...data,
    ...payslipValues(employee, gross, {
      rates,
      ktgEmployerDefault,
      year,
      month,
      ...ytd,
    }),
  };
}

interface EmployerDetails {
  ahv?: number;
  alv?: number;
  fak?: number;
  bvg?: number;
  uvg?: number;
  ktg?: number;
  admin?: number;
}

export async function finalizePayslip(ctx: Ctx, record: Row): Promise<void> {
  const slip = record as unknown as PayslipRow & Record<string, number>;
  if (slip.status !== "draft") throw new AppError("conflict", "Only draft payslips can be finalised.");
  const employee = await ctx.db.first<EmployeeRow>("SELECT * FROM employees WHERE id = ?", slip.employee_id);
  const [
    salaries,
    salaryPayable,
    withholding,
    socialAhv,
    socialBvg,
    socialUvg,
    socialKtg,
    expAhv,
    expBvg,
    expUvg,
    expKtg,
  ] = await Promise.all([
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.salaries),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.salaryPayable),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.withholdingTax),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.socialSecurity),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.socialBvg),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.socialUvg),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.socialKtg),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.socialSecurityExpense),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.socialBvgExpense),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.socialUvgExpense),
    accountIdByNumber(ctx, SYSTEM_ACCOUNTS.socialKtgExpense),
  ]);

  const name = employee ? `${employee.firstname} ${employee.lastname}` : `#${slip.employee_id}`;
  const label = `${String(slip.month).padStart(2, "0")}/${slip.year}`;
  const employeeSocial = slip.ahv + slip.alv + slip.bvg + slip.nbu + slip.ktg;
  const netSalary = slip.gross - employeeSocial - slip.withholding_tax;
  const employerShare = slip.employer_cost - slip.gross;

  let employer: EmployerDetails | null = null;
  if (slip.details) {
    try {
      const parsed = JSON.parse(slip.details) as { employer?: EmployerDetails };
      if (parsed?.employer && typeof parsed.employer === "object") {
        employer = parsed.employer;
      }
    } catch {
      employer = null;
    }
  }

  const lines: EntryLineInput[] = [
    // Employee deductions
    { debit_account_id: salaries, credit_account_id: socialAhv, amount: slip.ahv + slip.alv, description: `AHV/IV/EO & ALV employee ${name}` },
    { debit_account_id: salaries, credit_account_id: socialBvg, amount: slip.bvg, description: `BVG employee ${name}` },
    { debit_account_id: salaries, credit_account_id: socialUvg, amount: slip.nbu, description: `NBU employee ${name}` },
    { debit_account_id: salaries, credit_account_id: socialKtg, amount: slip.ktg, description: `KTG employee ${name}` },
    { debit_account_id: salaries, credit_account_id: withholding, amount: slip.withholding_tax, description: `Withholding tax ${name}` },
    // Net salary & family allowances to Salary Payable (2050)
    { debit_account_id: salaries, credit_account_id: salaryPayable, amount: netSalary, description: `Net salary ${name}` },
    { debit_account_id: socialAhv, credit_account_id: salaryPayable, amount: slip.allowances, description: `Family allowances ${name}` },
  ];

  // Employer contributions split per insurer (with fallback for legacy details)
  if (employer) {
    const empAhv = (employer.ahv ?? 0) + (employer.alv ?? 0) + (employer.fak ?? 0) + (employer.admin ?? 0);
    const empBvg = employer.bvg ?? 0;
    const empUvg = employer.uvg ?? 0;
    const empKtg = employer.ktg ?? 0;
    const remainder = employerShare - (empAhv + empBvg + empUvg + empKtg);
    lines.push(
      { debit_account_id: expAhv, credit_account_id: socialAhv, amount: empAhv + remainder, description: `Employer AHV/ALV/FAK ${name}` },
      { debit_account_id: expBvg, credit_account_id: socialBvg, amount: empBvg, description: `Employer BVG ${name}` },
      { debit_account_id: expUvg, credit_account_id: socialUvg, amount: empUvg, description: `Employer UVG ${name}` },
      { debit_account_id: expKtg, credit_account_id: socialKtg, amount: empKtg, description: `Employer KTG ${name}` },
    );
  } else {
    lines.push({
      debit_account_id: expAhv,
      credit_account_id: socialAhv,
      amount: employerShare,
      description: `Employer contributions ${name}`,
    });
  }

  const entryId = await postEntry(ctx, {
    date: monthEnd(slip.year, slip.month),
    description: `Payroll ${label} – ${name}`,
    type: "payroll",
    sourceType: "payslip",
    sourceId: slip.id,
    // A negative amount (e.g. deductions above the pay of the month) is booked the other way round.
    lines: lines
      .filter((l) => l.amount !== 0)
      .map((l) => (l.amount < 0 ? { ...l, debit_account_id: l.credit_account_id, credit_account_id: l.debit_account_id, amount: -l.amount } : l)),
  });
  await patchColumns(ctx, { table: "payslips" }, slip.id, { status: "final", journal_entry_id: entryId });
}

export async function revertPayslip(ctx: Ctx, record: Row): Promise<void> {
  const slip = record as unknown as PayslipRow;
  const payment = await ctx.db.first<{ status: string }>(
    "SELECT status FROM outgoing_payments WHERE payslip_id = ? AND status IN ('exported', 'paid') LIMIT 1",
    slip.id,
  );
  if (payment) throw new AppError("conflict", "The salary payment was already exported or paid. Cancel that payment first.");
  await ctx.db.run("UPDATE outgoing_payments SET status = 'cancelled' WHERE payslip_id = ? AND status = 'open'", slip.id);
  if (slip.journal_entry_id) await reverseEntry(ctx, slip.journal_entry_id, monthEnd(slip.year, slip.month), "Payslip reverted");
  await patchColumns(ctx, { table: "payslips" }, slip.id, { status: "draft", journal_entry_id: null });
}

/** Schedules an outgoing salary payment (pain.001 SALA) for a finalised payslip. */
export async function scheduleSalaryPayment(
  ctx: Ctx,
  record: Row,
  opts?: { bank_account_id?: number | null; execution_date?: string | null },
): Promise<number> {
  const slip = record as unknown as PayslipRow;
  if (slip.status !== "final") throw new AppError("conflict", "Finalise the payslip before scheduling a salary payment.");
  if (!slip.net || slip.net <= 0) throw new AppError("validation", "Payslip net salary must be positive.");
  const employee = await ctx.db.first<EmployeeRow>("SELECT * FROM employees WHERE id = ?", slip.employee_id);
  if (!employee) throw new AppError("not_found", "Employee not found.");
  if (!employee.iban) throw new AppError("validation", "The employee has no salary IBAN.", { iban: "Required" });

  const name = `${employee.firstname} ${employee.lastname}`.trim();
  const label = `${String(slip.month).padStart(2, "0")}/${slip.year}`;
  const message = `Salary ${label} – ${name}`;
  const executionDate = opts?.execution_date ?? monthEnd(slip.year, slip.month);

  const existing = await ctx.db.value<number>(
    "SELECT id FROM outgoing_payments WHERE payslip_id = ? AND status IN ('open', 'exported', 'paid')",
    slip.id,
  );
  if (existing) throw new AppError("conflict", "A salary payment is already scheduled for this payslip.");

  const bankAccountId =
    opts?.bank_account_id ??
    (await ctx.db.value<number>("SELECT id FROM bank_accounts ORDER BY is_default DESC, id LIMIT 1"));
  const accounting = await getSettings(ctx, "accounting");
  const currency = accounting.base_currency || "CHF";

  const res = await ctx.db.run(
    `INSERT INTO outgoing_payments (bill_id, payslip_id, contact_id, execution_date, amount, currency_code, bank_account_id, recipient_name, iban, qr_reference, message, status, created_by, updated_by)
     VALUES (NULL, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?, 'open', ?, ?)`,
    slip.id,
    executionDate,
    slip.net,
    currency,
    bankAccountId ?? null,
    name,
    employee.iban,
    message,
    ctx.actor.name,
    ctx.actor.name,
  );
  await audit(ctx, {
    action: "schedule_payment",
    resource: "payslips",
    resourceId: slip.id,
    summary: `Scheduled salary payment ${label} – ${name}`,
  });
  return res.lastRowId;
}

/** Year-to-date totals per employee, the basis for the annual salary certificate (Lohnausweis). */
export async function salarySummary(ctx: Ctx, year: number) {
  return ctx.db.all<Row>(
    `SELECT e.id, e.nr, e.firstname, e.lastname, e.ahv_number,
            COUNT(p.id) AS months, SUM(p.gross) AS gross, SUM(p.ahv + p.alv) AS social,
            SUM(p.bvg) AS bvg, SUM(p.nbu + p.ktg) AS insurance, SUM(p.withholding_tax) AS withholding_tax,
            SUM(p.allowances) AS allowances, SUM(p.net) AS net, SUM(p.employer_cost) AS employer_cost
     FROM employees e JOIN payslips p ON p.employee_id = e.id AND p.year = ? AND p.status != 'draft'
     GROUP BY e.id ORDER BY e.lastname, e.firstname`,
    year,
  );
}
