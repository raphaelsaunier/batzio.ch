import { CheckCircle2, FileDown, Sheet, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccountPicker } from "@/components/reports/account-picker";
import { PeriodPicker } from "@/components/reports/period-picker";
import { PageBody, PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAmount, formatDate, today } from "@batzio/core/format";
import { accountLedger, balanceSheet, incomeStatement, trialBalance, vatReport, type Report } from "@batzio/server/accounting";
import { assertCan } from "@batzio/server/ctx";
import { liquidityForecast, openItems } from "@batzio/server/dashboard";
import { salarySummary } from "@batzio/server/payroll";
import { tenantCtx } from "@/lib/server/session";
import { vatFormRows } from "@batzio/core/swiss/vat";
import { cn } from "@/lib/utils";
import { getT } from "@/lib/i18n/server";
import { Term } from "@/components/i18n/term";
import { currentPeriod, REPORT_CATALOG, reportYears } from "@batzio/server/reports";

type Params = { tenant: string; report: string };
type Search = Record<string, string | undefined>;

/** Report titles, from the catalogue every Batzio app shares. */
const TITLES: Record<string, string> = Object.fromEntries(REPORT_CATALOG.map((r) => [r.id, r.title]));

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { report } = await params;
  return { title: (await getT())(TITLES[report] ?? "Report") };
}

const Num = ({ v, strong, className }: { v: number; strong?: boolean; className?: string }) => (
  <span className={cn("num", strong && "font-semibold", v < 0 && "text-destructive", className)}>{formatAmount(v)}</span>
);

function Exports({ href, xlsx }: { href?: string; xlsx: string }) {
  return (
    <>
      {href && (
        <Button variant="outline" render={<a href={`${href}&format=pdf`} target="_blank" rel="noreferrer" />}>
          <FileDown /> PDF
        </Button>
      )}
      <Button variant="outline" render={<a href={`${xlsx}&format=xlsx`} />}>
        <Sheet /> Excel
      </Button>
    </>
  );
}

/** A table row saying that there is nothing to show. */
const Nothing = ({ span, children }: { span: number; children: React.ReactNode }) => (
  <TableRow>
    <TableCell colSpan={span} className="text-muted-foreground h-24 text-center whitespace-normal">
      {children}
    </TableCell>
  </TableRow>
);

/** Rows of a long list per page; the export always has all of them. */
const PAGE = 500;

async function Pages({ page, pages, href }: { page: number; pages: number; href: (page: number) => string }) {
  const t = await getT();
  if (pages < 2) return null;
  return (
    <nav className="flex items-center justify-between gap-3 text-sm print:hidden" aria-label={t("Pages")}>
      {page > 1 ? (
        <Button variant="outline" size="sm" render={<Link href={href(page - 1)} />}>
          {t("Previous")}
        </Button>
      ) : (
        <span />
      )}
      <span className="text-muted-foreground num">{t("Page {page} of {pages}", { page, pages })}</span>
      {page < pages ? (
        <Button variant="outline" size="sm" render={<Link href={href(page + 1)} />}>
          {t("Next")}
        </Button>
      ) : (
        <span />
      )}
    </nav>
  );
}

async function StatementView({ report, tenant }: { report: Report; tenant: string }) {
  const t = await getT();
  // Last year next to this one, where there is a last year.
  const prior = report.priorDate ? formatDate(report.priorDate) : report.priorPeriod ? t("Prior year") : null;
  const Prior = ({ v, strong }: { v: number | null | undefined; strong?: boolean }) =>
    prior ? (
      <span className="hidden w-28 text-right sm:block">
        <Num v={v ?? 0} className={cn("text-muted-foreground", strong && "font-medium")} />
      </span>
    ) : null;
  return (
    <div className="space-y-4">
      {prior && (
        <div className="text-muted-foreground hidden justify-end gap-4 px-4 text-xs sm:flex">
          <span className="w-28 text-right">{report.period.from ? t("This period") : formatDate(report.period.to)}</span>
          <span className="w-28 text-right">{prior}</span>
        </div>
      )}
      {report.sections.map((s) => (
        <Card key={s.title} className="gap-0 overflow-hidden py-0">
          <div className="flex items-center justify-between bg-muted/50 px-4 py-2.5">
            <span className="text-sm font-semibold">
              <Term label={s.title}>{t(s.title)}</Term>
            </span>
            <span className="flex items-center gap-4">
              <span className="text-right sm:w-28">
                <Num v={s.total} strong />
              </span>
              <Prior v={s.priorTotal} strong />
            </span>
          </div>
          <div className="divide-y [--indent:0.5rem] sm:[--indent:1.25rem]">
            {s.lines.map((l, i) => (
              <div
                key={i}
                className={cn(
                  "flex items-center justify-between gap-4 px-4 py-1.5 text-sm",
                  l.kind !== "account" && "font-semibold",
                  (l.kind === "result" || l.kind === "total") && "bg-accent/40",
                )}
                style={{ paddingLeft: `calc(1rem + ${l.level} * var(--indent))` }}
              >
                <span className="flex min-w-0 items-baseline gap-2 sm:gap-3">
                  {l.number && <span className="w-9 sm:w-12 shrink-0 font-mono text-xs text-muted-foreground">{l.number}</span>}
                  {l.accountId ? (
                    <Link className="min-w-0 hover:text-primary hover:underline sm:truncate" href={`/${tenant}/reports/ledger?account=${l.accountId}&from=${report.period.from ?? `${report.period.to.slice(0, 4)}-01-01`}&to=${report.period.to}`}>
                      {l.label}
                    </Link>
                  ) : (
                    <span className="min-w-0 sm:truncate">
                      <Term label={l.label}>{t(l.label)}</Term>
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-4">
                  <span className="text-right sm:w-28">
                    <Num v={l.amount} strong={l.kind !== "account"} />
                  </span>
                  <Prior v={l.priorAmount} strong={l.kind !== "account"} />
                </span>
              </div>
            ))}
          </div>
        </Card>
      ))}
      {report.result && (
        <div className="flex items-center justify-between rounded-xl bg-metal px-5 py-3 text-white">
          <span className="font-semibold">
            <Term label={report.result.label}>{t(report.result.label)}</Term>
          </span>
          <span className="text-right">
            <span className="block text-lg font-semibold num">
              {report.currency ?? "CHF"} {formatAmount(report.result.amount)}
            </span>
            {prior && report.result.priorAmount != null && (
              <span className="num block text-xs opacity-80">
                {prior}: {formatAmount(report.result.priorAmount)}
              </span>
            )}
          </span>
        </div>
      )}
    </div>
  );
}

export default async function ReportPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  const t = await getT();
  const { tenant, report } = await params;
  const search = await searchParams;
  if (!TITLES[report]) notFound();
  const ctx = await tenantCtx(tenant);
  const year = today().slice(0, 4);
  const years = await reportYears(ctx);
  const period = currentPeriod(years);
  const from = search.from ?? period.from;
  const to = search.to ?? period.to;
  const page = Math.max(1, Math.floor(Number(search.page)) || 1);
  const pageHref = (n: number) => `?${new URLSearchParams({ ...(search.account ? { account: search.account } : {}), from, to, page: String(n) }).toString()}`;
  // Every report as a workbook, from the same figures as the page.
  const xlsx = (extra = "") => `/api/v1/app/reports/${report}?tenant=${tenant}${extra}`;
  const api = (path: string, extra = "") => `/api/v1/reports/${path}?tenant=${tenant}${extra}`;
  const crumbs = [{ label: t("Insights"), href: `/${tenant}/reports` }, { label: t(TITLES[report]) }];

  let content: React.ReactNode = null;
  let actions: React.ReactNode = null;
  let filters: React.ReactNode = <PeriodPicker from={from} to={to} years={years} />;

  switch (report) {
    case "balance-sheet": {
      assertCan(ctx, "accounting", "read");
      const date = search.date ?? today();
      const r = await balanceSheet(ctx, date);
      filters = <PeriodPicker mode="date" to={date} years={years} />;
      actions = <Exports href={api("balance-sheet", `&date=${date}`)} xlsx={xlsx(`&date=${date}`)} />;
      content = (
        <>
          <div className="flex items-center gap-2 text-sm">
            {r.balanced ? (
              <Badge variant="outline" className="border-success/30 bg-success/10 text-success">
                <CheckCircle2 /> {t("Balanced")}
              </Badge>
            ) : (
              <Badge variant="destructive">
                <TriangleAlert /> {t("Not balanced")}
              </Badge>
            )}
          </div>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <StatementView report={{ ...r, sections: r.sections.slice(0, 1), result: undefined }} tenant={tenant} />
            <StatementView report={{ ...r, sections: r.sections.slice(1) }} tenant={tenant} />
          </div>
        </>
      );
      break;
    }
    case "income-statement": {
      assertCan(ctx, "accounting", "read");
      const r = await incomeStatement(ctx, from, to);
      actions = <Exports href={api("income-statement", `&from=${from}&to=${to}`)} xlsx={xlsx(`&from=${from}&to=${to}`)} />;
      content = <StatementView report={r} tenant={tenant} />;
      break;
    }
    case "trial-balance": {
      assertCan(ctx, "accounting", "read");
      const r = await trialBalance(ctx, from, to);
      actions = <Exports href={api("trial-balance", `&from=${from}&to=${to}`)} xlsx={xlsx(`&from=${from}&to=${to}`)} />;
      content = (
        <Card className="overflow-hidden py-0">
          <Table>
            <TableHeader className="bg-muted/50">
              <TableRow>
                <TableHead><Term label="Account">{t("Account")}</Term></TableHead>
                <TableHead><Term label="Name">{t("Name")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Opening">{t("Opening")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Debit">{t("Debit")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Credit">{t("Credit")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Balance">{t("Balance")}</Term></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!r.rows.length && <Nothing span={6}>{t("Nothing was booked in this period.")}</Nothing>}
              {r.rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="font-mono text-xs">{row.number}</TableCell>
                  <TableCell>
                    <Link className="hover:text-primary hover:underline" href={`/${tenant}/reports/ledger?account=${row.id}&from=${from}&to=${to}`}>
                      {row.name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right"><Num v={row.opening} /></TableCell>
                  <TableCell className="text-right"><Num v={row.debit} /></TableCell>
                  <TableCell className="text-right"><Num v={row.credit} /></TableCell>
                  <TableCell className="text-right"><Num v={row.balance} strong /></TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell colSpan={3} className="font-semibold">{t("Total")}</TableCell>
                <TableCell className="text-right"><Num v={r.totals.debit} strong /></TableCell>
                <TableCell className="text-right"><Num v={r.totals.credit} strong /></TableCell>
                <TableCell />
              </TableRow>
            </TableFooter>
          </Table>
        </Card>
      );
      break;
    }
    case "vat": {
      assertCan(ctx, "accounting", "read");
      const r = await vatReport(ctx, from, to);
      actions = <Exports href={api("vat", `&from=${from}&to=${to}`)} xlsx={xlsx(`&from=${from}&to=${to}`)} />;
      content = (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Card className="overflow-hidden py-0">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead className="w-16"><Term label="Digit">{t("Digit")}</Term></TableHead>
                  <TableHead><Term label="Description">{t("Description")}</Term></TableHead>
                  <TableHead className="text-right"><Term label="Turnover / base">{t("Turnover / base")}</Term></TableHead>
                  <TableHead className="text-right"><Term label="Tax">{t("Tax")}</Term></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {vatFormRows(r.digits, r.method).map(({ digit, label, base, tax, total }) => (
                  <TableRow key={digit} className={cn(total && "bg-accent/40 font-semibold")}>
                    <TableCell className="font-mono">{digit}</TableCell>
                    <TableCell className="whitespace-normal">{t(label)}</TableCell>
                    <TableCell className="text-right">{base !== null && <Num v={base} strong={total} />}</TableCell>
                    <TableCell className="text-right">{tax !== null && <Num v={tax} strong={total} />}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("By VAT code")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {r.lines.length === 0 && <p className="text-sm text-muted-foreground">{t("No VAT postings in this period.")}</p>}
              {r.lines.map((l) => (
                <div key={l.tax_id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0">
                    <span className="font-mono text-xs">{l.code}</span> <span className="text-muted-foreground">{l.name}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <Num v={l.tax} strong /> <span className="text-xs text-muted-foreground">{t("on {amount}", { amount: formatAmount(l.base) })}</span>
                  </span>
                </div>
              ))}
              <div className="mt-3 border-t pt-3">
                <div className="flex justify-between text-sm font-semibold">
                  <span>{r.totals.payable >= 0 ? t("VAT payable") : t("VAT credit")}</span>
                  <Num v={Math.abs(r.totals.payable)} strong />
                </div>
              </div>
              <p className="pt-2 text-xs text-muted-foreground">
                {t("Book the settlement and mark the return as submitted in the VAT periods.")}{" "}
                <Link className="text-primary hover:underline" href={`/${tenant}/vat_periods`}>
                  {t("VAT periods")}
                </Link>
              </p>
            </CardContent>
          </Card>
        </div>
      );
      break;
    }
    case "ledger": {
      assertCan(ctx, "accounting", "read");
      const accountId = Number(search.account) || (await ctx.db.value<number>("SELECT id FROM accounts WHERE number = '1020'"));
      const account = accountId ? await ctx.db.first<{ id: number; number: string; name: string }>("SELECT id, number, name FROM accounts WHERE id = ?", accountId) : null;
      filters = (
        <div className="flex flex-wrap items-center gap-2">
          <AccountPicker tenant={tenant} accountId={account?.id ?? null} label={account ? `${account.number} ${account.name}` : null} />
          <PeriodPicker from={from} to={to} years={years} />
        </div>
      );
      if (account) {
        const r = await accountLedger(ctx, account.id, from, to);
        actions = <Exports href={api("ledger", `&account_id=${account.id}&from=${from}&to=${to}`)} xlsx={xlsx(`&account_id=${account.id}&from=${from}&to=${to}`)} />;
        const pages = Math.max(1, Math.ceil(r.rows.length / PAGE));
        const opening = page > 1 ? (r.rows[(page - 1) * PAGE - 1]?.balance ?? r.closing) : r.opening;
        const shown = r.rows.slice((page - 1) * PAGE, page * PAGE);
        content = (
          <>
          <Card className="overflow-hidden py-0">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead><Term label="Date">{t("Date")}</Term></TableHead>
                  <TableHead className="max-md:hidden"><Term label="Reference">{t("Reference")}</Term></TableHead>
                  <TableHead><Term label="Description">{t("Description")}</Term></TableHead>
                  <TableHead className="max-md:hidden"><Term label="Contra account">{t("Contra account")}</Term></TableHead>
                  <TableHead className="max-md:hidden"><Term label="VAT">{t("VAT")}</Term></TableHead>
                  <TableHead className="text-right max-md:hidden"><Term label="Debit">{t("Debit")}</Term></TableHead>
                  <TableHead className="text-right max-md:hidden"><Term label="Credit">{t("Credit")}</Term></TableHead>
                  <TableHead className="text-right"><Term label="Balance">{t("Balance")}</Term></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow className="bg-accent/30 font-medium">
                  <TableCell colSpan={2}>{page > 1 ? t("Carried forward") : t("Opening balance")}</TableCell>
                  <TableCell colSpan={3} className="max-md:hidden" />
                  <TableCell colSpan={2} className="max-md:hidden" />
                  <TableCell className="text-right"><Num v={opening} strong /></TableCell>
                </TableRow>
                {!r.rows.length && <Nothing span={8}>{t("Nothing was booked on this account in this period.")}</Nothing>}
                {shown.map((row, n) => (
                  <TableRow key={row.posting_id}>
                    <TableCell className="num whitespace-nowrap">{formatDate(row.date)}</TableCell>
                    <TableCell className="max-md:hidden">
                      <Link className="font-mono text-xs hover:text-primary hover:underline" href={`/${tenant}/journal_entries/${row.entry_id}`}>
                        {row.ref_nr}
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-72 max-md:whitespace-normal max-md:wrap-anywhere md:truncate" title={row.description ?? undefined}>{row.description}</TableCell>
                    <TableCell className="max-w-56 truncate text-muted-foreground max-md:hidden" title={row.contra ?? undefined}>{row.contra}</TableCell>
                    <TableCell className="font-mono text-xs max-md:hidden">{row.tax_code}</TableCell>
                    <TableCell className="text-right max-md:hidden">{row.debit ? <Num v={row.debit} /> : null}</TableCell>
                    <TableCell className="text-right max-md:hidden">{row.credit ? <Num v={row.credit} /> : null}</TableCell>
                    <TableCell className="text-right">
                      <span className="block md:hidden">
                        <Num v={row.balance - (shown[n - 1]?.balance ?? opening)} />
                      </span>
                      <Num v={row.balance} className="max-md:text-muted-foreground max-md:text-xs" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={2} className="font-semibold">{t("Closing balance")}</TableCell>
                  <TableCell colSpan={3} className="max-md:hidden" />
                  <TableCell className="text-right max-md:hidden"><Num v={r.totals.debit} strong /></TableCell>
                  <TableCell className="text-right max-md:hidden"><Num v={r.totals.credit} strong /></TableCell>
                  <TableCell className="text-right"><Num v={r.closing} strong /></TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </Card>
          <Pages page={page} pages={pages} href={pageHref} />
          </>
        );
      } else {
        content = <Card className="text-muted-foreground p-8 text-center text-sm">{t("Choose an account to see its postings.")}</Card>;
      }
      break;
    }
    case "journal": {
      assertCan(ctx, "accounting", "read");
      const total = (await ctx.db.value<number>("SELECT COUNT(*) FROM journal_entries WHERE date BETWEEN ? AND ?", from, to)) ?? 0;
      const onPage = "SELECT id FROM journal_entries WHERE date BETWEEN ? AND ? ORDER BY date, id LIMIT ? OFFSET ?";
      const range = [from, to, PAGE, (page - 1) * PAGE];
      const [entries, lines] = await Promise.all([
        ctx.db.all<{ id: number; ref_nr: string; date: string; description: string }>(`SELECT id, ref_nr, date, description FROM journal_entries WHERE id IN (${onPage}) ORDER BY date, id`, ...range),
        ctx.db.all<{ entry_id: number; debit: string; credit: string; amount: number; tax: string | null; description: string | null }>(
          `SELECT l.entry_id, da.number || ' ' || da.name AS debit, ca.number || ' ' || ca.name AS credit, l.amount, t.code AS tax, l.description
           FROM journal_lines l JOIN accounts da ON da.id = l.debit_account_id JOIN accounts ca ON ca.id = l.credit_account_id
           LEFT JOIN taxes t ON t.id = l.tax_id
           WHERE l.entry_id IN (${onPage}) ORDER BY l.entry_id, l.sort`,
          ...range,
        ),
      ]);
      const linesOf = new Map<number, typeof lines>();
      for (const l of lines) linesOf.set(l.entry_id, [...(linesOf.get(l.entry_id) ?? []), l]);
      actions = <Exports xlsx={xlsx(`&from=${from}&to=${to}`)} />;
      content = (
        <>
        <Card className="overflow-hidden py-0">
          <Table>
            <TableHeader className="bg-muted/50">
              <TableRow>
                <TableHead><Term label="Date">{t("Date")}</Term></TableHead>
                <TableHead className="max-md:hidden"><Term label="Ref.">{t("Ref.")}</Term></TableHead>
                <TableHead><Term label="Description">{t("Description")}</Term></TableHead>
                <TableHead className="max-md:hidden"><Term label="Debit">{t("Debit")}</Term></TableHead>
                <TableHead className="max-md:hidden"><Term label="Credit">{t("Credit")}</Term></TableHead>
                <TableHead className="max-md:hidden"><Term label="VAT">{t("VAT")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Amount">{t("Amount")}</Term></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!entries.length && <Nothing span={7}>{t("Nothing was booked in this period.")}</Nothing>}
              {entries.flatMap((e) =>
                (linesOf.get(e.id) ?? [])
                  .map((l, i) => (
                    <TableRow key={`${e.id}-${i}`} className={cn(i === 0 && "border-t-2")}>
                      <TableCell className="num align-top whitespace-nowrap">{i === 0 ? formatDate(e.date) : ""}</TableCell>
                      <TableCell className="max-md:hidden">
                        {i === 0 && (
                          <Link className="font-mono text-xs hover:text-primary hover:underline" href={`/${tenant}/journal_entries/${e.id}`}>
                            {e.ref_nr}
                          </Link>
                        )}
                      </TableCell>
                      <TableCell className="max-w-72 max-md:whitespace-normal max-md:wrap-anywhere md:truncate" title={(i === 0 ? e.description : l.description) ?? undefined}>
                        {i === 0 ? (
                          <Link className="md:pointer-events-none" href={`/${tenant}/journal_entries/${e.id}`}>
                            {e.description}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">{l.description}</span>
                        )}
                        <span className="text-muted-foreground block text-xs md:hidden">
                          {l.debit} / {l.credit}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-48 truncate text-xs max-md:hidden" title={l.debit}>{l.debit}</TableCell>
                      <TableCell className="max-w-48 truncate text-xs max-md:hidden" title={l.credit}>{l.credit}</TableCell>
                      <TableCell className="font-mono text-xs max-md:hidden">{l.tax}</TableCell>
                      <TableCell className="text-right align-top"><Num v={l.amount} /></TableCell>
                    </TableRow>
                  )),
              )}
            </TableBody>
          </Table>
        </Card>
        <Pages page={page} pages={Math.max(1, Math.ceil(total / PAGE))} href={pageHref} />
        </>
      );
      break;
    }
    case "receivables":
    case "payables": {
      const type = report;
      assertCan(ctx, type === "receivables" ? "sales" : "purchases", "read");
      const r = await openItems(ctx, type);
      filters = null;
      actions = <Exports xlsx={xlsx()} />;
      content = (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {(Object.entries(r.buckets) as [string, number][]).map(([bucket, amount]) => (
              <Card key={bucket} className="gap-1 py-3">
                <CardContent className="px-4">
                  <div className="text-xs text-muted-foreground uppercase">{bucket === "current" ? t("Not yet due") : t("{range} days", { range: bucket })}</div>
                  <div className={cn("text-lg font-semibold num", bucket !== "current" && amount > 0 && "text-destructive")}>{formatAmount(amount)}</div>
                </CardContent>
              </Card>
            ))}
          </div>
          <Card className="overflow-hidden py-0">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead><Term label="Number">{t("Number")}</Term></TableHead>
                  <TableHead>{type === "receivables" ? t("Customer") : t("Supplier")}</TableHead>
                  <TableHead><Term label="Date">{t("Date")}</Term></TableHead>
                  <TableHead><Term label="Due">{t("Due")}</Term></TableHead>
                  <TableHead className="text-right"><Term label="Days overdue">{t("Days overdue")}</Term></TableHead>
                  <TableHead className="text-right"><Term label="Total">{t("Total")}</Term></TableHead>
                  <TableHead className="text-right"><Term label="Open">{t("Open")}</Term></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!r.items.length && <Nothing span={7}>{type === "receivables" ? t("Nobody owes you anything right now.") : t("You don’t owe anything right now.")}</Nothing>}
                {r.items.map((i) => (
                  <TableRow key={`${i.kind ?? ""}${i.id}`}>
                    <TableCell>
                      <Link className="font-mono text-xs hover:text-primary hover:underline" href={`/${tenant}/${i.kind === "credit_note" ? "credit_notes" : type === "receivables" ? "invoices" : "bills"}/${i.id}`}>
                        {i.nr}
                      </Link>
                    </TableCell>
                    <TableCell>{i.contact}</TableCell>
                    <TableCell className="num">{formatDate(i.date)}</TableCell>
                    <TableCell className="num">{formatDate(i.due_date)}</TableCell>
                    <TableCell className={cn("text-right num", i.days_overdue > 0 && "text-destructive")}>{i.days_overdue || "—"}</TableCell>
                    <TableCell className="text-right"><Num v={i.total} /></TableCell>
                    <TableCell className="text-right"><Num v={i.open} strong /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
              {r.items.length > 0 && (
                <TableFooter>
                  <TableRow>
                    <TableCell colSpan={6} className="font-semibold">{t("Total")}</TableCell>
                    <TableCell className="text-right"><Num v={r.items.reduce((sum, i) => sum + i.open, 0)} strong /></TableCell>
                  </TableRow>
                </TableFooter>
              )}
            </Table>
          </Card>
        </>
      );
      break;
    }
    case "liquidity": {
      assertCan(ctx, "banking", "read");
      const r = await liquidityForecast(ctx);
      filters = null;
      actions = <Exports xlsx={xlsx()} />;
      content = (
        <Card className="overflow-hidden py-0">
          <Table>
            <TableHeader className="bg-muted/50">
              <TableRow>
                <TableHead><Term label="Week starting">{t("Week starting")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Expected receipts">{t("Expected receipts")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Expected payments">{t("Expected payments")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Projected balance">{t("Projected balance")}</Term></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow className="bg-accent/30 font-medium">
                <TableCell colSpan={3}>{t("Liquid funds today")}</TableCell>
                <TableCell className="text-right"><Num v={r.opening} strong /></TableCell>
              </TableRow>
              {r.weeks.map((w) => (
                <TableRow key={w.week}>
                  <TableCell className="num">{formatDate(w.week)}</TableCell>
                  <TableCell className="text-right text-success"><Num v={w.receipts} /></TableCell>
                  <TableCell className="text-right"><Num v={w.payments ? -w.payments : 0} /></TableCell>
                  <TableCell className="text-right"><Num v={w.balance} strong /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      );
      break;
    }
    case "salaries": {
      assertCan(ctx, "payroll", "read");
      const y = Math.floor(Number(search.year)) || Number(year);
      const rows = await salarySummary(ctx, y);
      const sum = (key: string) => rows.reduce((total, r) => total + Number(r[key]), 0);
      actions = <Exports xlsx={xlsx(`&year=${y}`)} />;
      filters = (
        <div className="flex gap-1 print:hidden">
          {[y - 1, y, y + 1].map((v) => (
            <Button key={v} variant={v === y ? "default" : "outline"} size="sm" render={<Link href={`?year=${v}`} />}>
              {v}
            </Button>
          ))}
        </div>
      );
      content = (
        <Card className="overflow-hidden py-0">
          <Table>
            <TableHeader className="bg-muted/50">
              <TableRow>
                <TableHead><Term label="Employee">{t("Employee")}</Term></TableHead>
                <TableHead><Term label="AHV number">{t("AHV number")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Months">{t("Months")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Gross">{t("Gross")}</Term></TableHead>
                <TableHead className="text-right"><Term label="AHV/ALV">{t("AHV/ALV")}</Term></TableHead>
                <TableHead className="text-right"><Term label="BVG">{t("BVG")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Withholding tax">{t("Withholding tax")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Net">{t("Net")}</Term></TableHead>
                <TableHead className="text-right"><Term label="Employer cost">{t("Employer cost")}</Term></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={9} className="h-24 text-center text-muted-foreground">
                    {t("No finalised payslips in {y}.", { y })}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((r) => (
                <TableRow key={String(r.id)}>
                  <TableCell>
                    <Link className="hover:text-primary hover:underline" href={`/${tenant}/employees/${r.id}`}>
                      {String(r.firstname)} {String(r.lastname)}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{String(r.ahv_number ?? "")}</TableCell>
                  <TableCell className="text-right num">{String(r.months)}</TableCell>
                  <TableCell className="text-right"><Num v={Number(r.gross)} /></TableCell>
                  <TableCell className="text-right"><Num v={Number(r.social)} /></TableCell>
                  <TableCell className="text-right"><Num v={Number(r.bvg)} /></TableCell>
                  <TableCell className="text-right"><Num v={Number(r.withholding_tax)} /></TableCell>
                  <TableCell className="text-right"><Num v={Number(r.net)} strong /></TableCell>
                  <TableCell className="text-right"><Num v={Number(r.employer_cost)} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
            {rows.length > 1 && (
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={3} className="font-semibold">{t("Total")}</TableCell>
                  {["gross", "social", "bvg", "withholding_tax", "net", "employer_cost"].map((k) => (
                    <TableCell key={k} className="text-right"><Num v={sum(k)} strong /></TableCell>
                  ))}
                </TableRow>
              </TableFooter>
            )}
          </Table>
        </Card>
      );
      break;
    }
  }

  const shown =
    report === "balance-sheet"
      ? t("As of {date}", { date: formatDate(search.date ?? today()) })
      : report === "salaries"
        ? String(Math.floor(Number(search.year)) || year)
        : filters
          ? `${formatDate(from)} – ${formatDate(to)}`
          : t("As of {date}", { date: formatDate(today()) });

  return (
    <>
      <PageHeader title={<Term label={TITLES[report]}>{t(TITLES[report])}</Term>} description={`${ctx.tenant.name} · ${shown}`} crumbs={crumbs} actions={actions} />
      <PageBody className="space-y-4">
        {filters && <div className="flex flex-wrap items-center gap-3">{filters}</div>}
        {content}
        <p className="text-xs text-muted-foreground">{t("Amounts in CHF.")}</p>
      </PageBody>
    </>
  );
}
