import { roundCents } from "../money";

/** Swiss social security rates (employee share unless noted), 2025 to 2027. */
export interface PayrollRates {
  /** AHV/IV/EO employee share in %. */
  ahv: number;
  /** ALV (unemployment insurance) employee share in %. */
  alv: number;
  /** Monthly ALV/UVG insured salary ceiling in cents (CHF 148'200 / 12). */
  alvCeilingMonthly: number;
  /** Annual ALV/UVG insured salary ceiling in cents (CHF 148'200). */
  alvCeilingAnnual: number;
  /** Family compensation fund, employer only, in %. */
  fak: number;
  /** Occupational accident insurance (BU), employer only, in %. */
  uvgBu: number;
  /** AHV administrative cost surcharge, employer, % of AHV contributions. */
  adminCost: number;
}

/** Monthly AHV retirement allowance (Rentnerfreibetrag, AHVG Art. 6quater): CHF 1'400. */
export const RETIREMENT_ALLOWANCE_MONTHLY = 140_000;

export interface BvgLimits {
  /** Below this yearly salary there is no mandatory pension insurance. */
  entryThreshold: number;
  coordinationDeduction: number;
  /** Highest salary insured in the mandatory part. */
  upperLimit: number;
  minCoordinated: number;
  maxCoordinated: number;
}

/**
 * BVG thresholds for the mandatory occupational pension (yearly amounts in cents), by the year they
 * take effect. They follow the AHV pension: 6/8, 7/8, 24/8 and 1/8 of the maximum yearly pension.
 */
const BVG_LIMITS_FROM: [year: number, limits: BvgLimits][] = [
  [2027, { entryThreshold: 2_304_000, coordinationDeduction: 2_688_000, upperLimit: 9_216_000, minCoordinated: 384_000, maxCoordinated: 6_528_000 }],
  [2025, { entryThreshold: 2_268_000, coordinationDeduction: 2_646_000, upperLimit: 9_072_000, minCoordinated: 378_000, maxCoordinated: 6_426_000 }],
  [2023, { entryThreshold: 2_205_000, coordinationDeduction: 2_572_500, upperLimit: 8_820_000, minCoordinated: 367_500, maxCoordinated: 6_247_500 }],
  [2021, { entryThreshold: 2_151_000, coordinationDeduction: 2_509_500, upperLimit: 8_604_000, minCoordinated: 358_500, maxCoordinated: 6_094_500 }],
];

/** The BVG thresholds valid in a year (the latest known ones for years to come). */
export function bvgLimits(year?: number | null): BvgLimits {
  const y = year ?? new Date().getUTCFullYear();
  return (BVG_LIMITS_FROM.find(([from]) => y >= from) ?? BVG_LIMITS_FROM[BVG_LIMITS_FROM.length - 1])[1];
}

/**
 * The coordinated salary (koordinierter Lohn) a BVG contribution is based on: the
 * yearly salary minus the coordination deduction, kept between the minimum and
 * maximum; nothing below the entry threshold. Returned as a yearly amount in cents.
 */
export function coordinatedSalary(annualCents: number, year?: number | null): number {
  const limits = bvgLimits(year);
  if (annualCents < limits.entryThreshold) return 0;
  const coordinated = Math.min(annualCents, limits.upperLimit) - limits.coordinationDeduction;
  return Math.min(limits.maxCoordinated, Math.max(limits.minCoordinated, coordinated));
}

export const DEFAULT_PAYROLL_RATES: PayrollRates = {
  ahv: 5.3,
  alv: 1.1,
  alvCeilingMonthly: 1_235_000,
  alvCeilingAnnual: 14_820_000,
  fak: 1.2,
  uvgBu: 0.5,
  adminCost: 3,
};

export interface PayslipInput {
  /** Gross salary in cents (incl. 13th salary share if paid this month). */
  gross: number;
  bvgRate: number;
  nbuRate: number;
  ktgRate: number;
  withholdingTaxRate: number;
  /** Child/education allowances in cents (not subject to social contributions, but to withholding tax). */
  childAllowance: number;
  /**
   * The insured yearly salary in cents. When given, BVG is charged on the
   * coordinated salary (as the BVG defines it), a twelfth each month; otherwise
   * on this month's gross (pension funds that insure the full salary).
   */
  bvgAnnualSalary?: number | null;
  /** Employer BVG contribution rate in %. Defaults to `bvgRate` (50/50 split; BVG Art. 66 allows >50% employer share). */
  bvgEmployerRate?: number | null;
  /** Employer KTG contribution rate in %. Defaults to `ktgRate` (standard Swiss 50/50 split). */
  ktgEmployerRate?: number | null;
  /** Cumulative gross salary earned earlier in the same calendar year, in cents. */
  ytdGrossBefore?: number | null;
  /** Cumulative ALV/UVG-insured base already charged earlier in the year, in cents. */
  ytdAlvBaseBefore?: number | null;
  /** Months employed in the calendar year for pro-rata annual ALV/UVG ceiling (default 12). */
  employedMonthsInYear?: number | null;
  /** Contracted weekly hours; below 8 hours exempts the employee from NBU (UVG Art. 8). */
  weeklyHours?: number | null;
  /** Employee age for the pay year (takes precedence over `birthday` + `payYear`). */
  age?: number | null;
  /** Employee date of birth (YYYY-MM-DD) for age-based AHV/ALV/BVG exemptions. */
  birthday?: string | null;
  /** Calendar year of the payslip (used together with `birthday`). */
  payYear?: number | null;
  /** Month of the payslip (1-12): the reference age counts from the month after the 65th birthday. */
  payMonth?: number | null;
  /** True once the employee has reached reference retirement age (65+). */
  retired?: boolean | null;
  /** Set true if a retired employee opted to waive the CHF 1'400/month Rentnerfreibetrag. */
  waiveRetirementAllowance?: boolean | null;
}

export interface PayslipResult {
  gross: number;
  ahv: number;
  alv: number;
  bvg: number;
  nbu: number;
  ktg: number;
  withholding_tax: number;
  allowances: number;
  totalDeductions: number;
  net: number;
  employer: { ahv: number; alv: number; fak: number; bvg: number; uvg: number; ktg: number; admin: number; total: number };
  employer_cost: number;
}

const pct = (base: number, rate: number) => roundCents(Math.round((base * rate) / 100), 0.05);

function resolveAge(input: PayslipInput): number | null {
  if (input.age !== undefined && input.age !== null && Number.isFinite(input.age)) return input.age;
  if (input.birthday && input.payYear !== undefined && input.payYear !== null) {
    const birthYear = Number(input.birthday.slice(0, 4));
    if (Number.isFinite(birthYear)) return input.payYear - birthYear;
  }
  return null;
}

/** Contributions as a pensioner start in the month after the 65th birthday, not with the calendar year. */
function reachedReferenceAge(input: PayslipInput, age: number | null): boolean {
  if (age === null) return false;
  const birthMonth = input.birthday ? Number(input.birthday.slice(5, 7)) : 0;
  if (age === 65 && birthMonth && input.payMonth) return input.payMonth > birthMonth;
  return age >= 65;
}

export function calculatePayslip(input: PayslipInput, rates: PayrollRates = DEFAULT_PAYROLL_RATES): PayslipResult {
  const gross = Math.max(0, Math.round(input.gross));
  const age = resolveAge(input);
  const isUnder18 = age !== null && age <= 17;
  const isRetired =
    input.retired !== undefined && input.retired !== null
      ? Boolean(input.retired)
      : reachedReferenceAge(input, age);

  const annualCeiling = rates.alvCeilingAnnual ?? rates.alvCeilingMonthly * 12;
  let cappedBase: number;
  if (input.ytdGrossBefore !== undefined && input.ytdGrossBefore !== null) {
    const months = Math.max(1, Math.min(12, Math.round(input.employedMonthsInYear ?? 12)));
    const proRataCeiling = Math.round((annualCeiling * months) / 12);
    const prevGross = Math.max(0, Math.round(input.ytdGrossBefore));
    const prevBase =
      input.ytdAlvBaseBefore !== undefined && input.ytdAlvBaseBefore !== null
        ? Math.max(0, Math.round(input.ytdAlvBaseBefore))
        : Math.min(prevGross, proRataCeiling);
    cappedBase = Math.max(0, Math.min(prevGross + gross, proRataCeiling) - prevBase);
  } else {
    cappedBase = Math.min(gross, rates.alvCeilingMonthly);
  }

  // AHV/IV/EO: exempt under 18; retired employees get CHF 1'400/month Rentnerfreibetrag unless waived.
  const ahvBase = isUnder18
    ? 0
    : isRetired && !input.waiveRetirementAllowance
      ? Math.max(0, gross - RETIREMENT_ALLOWANCE_MONTHLY)
      : gross;
  // ALV: exempt under 18 and after reference retirement age.
  const alvBase = isUnder18 || isRetired ? 0 : cappedBase;
  // BVG: exempt under 18 and after reference retirement age.
  const bvgBase =
    isUnder18 || isRetired
      ? 0
      : input.bvgAnnualSalary
        ? Math.round(coordinatedSalary(input.bvgAnnualSalary, input.payYear) / 12)
        : gross;

  const ahv = pct(ahvBase, rates.ahv);
  const alv = pct(alvBase, rates.alv);
  const bvg = pct(bvgBase, input.bvgRate);
  // NBU (UVG Art. 8): exempt when working fewer than 8 hours per week.
  const nbuExempt = input.weeklyHours !== undefined && input.weeklyHours !== null && input.weeklyHours < 8;
  const nbu = nbuExempt ? 0 : pct(cappedBase, input.nbuRate);
  const ktg = pct(gross, input.ktgRate);
  const allowances = Math.max(0, Math.round(input.childAllowance));
  // Family allowances are free of AHV/ALV but count for withholding tax.
  const withholding_tax = pct(gross + allowances, input.withholdingTaxRate);
  const totalDeductions = ahv + alv + bvg + nbu + ktg + withholding_tax;
  const net = gross - totalDeductions + allowances;

  const employerAhv = pct(ahvBase, rates.ahv);
  const employerBvgRate = input.bvgEmployerRate ?? input.bvgRate;
  const employerKtgRate = input.ktgEmployerRate ?? input.ktgRate;

  const employer = {
    ahv: employerAhv,
    alv: pct(alvBase, rates.alv),
    fak: pct(ahvBase, rates.fak),
    bvg: pct(bvgBase, employerBvgRate),
    uvg: pct(cappedBase, rates.uvgBu),
    ktg: pct(gross, employerKtgRate),
    admin: roundCents(Math.round(((ahv + employerAhv) * rates.adminCost) / 100), 0.05),
    total: 0,
  };
  employer.total = employer.ahv + employer.alv + employer.fak + employer.bvg + employer.uvg + employer.ktg + employer.admin;
  return {
    gross,
    ahv,
    alv,
    bvg,
    nbu,
    ktg,
    withholding_tax,
    allowances,
    totalDeductions,
    net,
    employer,
    employer_cost: gross + employer.total,
  };
}
