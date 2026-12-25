"use client";

import { Check, ChevronRight, FileUp, Loader2, Scale, TriangleAlert, Truck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "@ui-sdk/react/toast";
import { compareReportAction, importJournalAction, importStepAction } from "@/app/(app)/[tenant]/settings/actions";
import { confetti } from "@/components/fun/confetti";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { formatDate, formatMoney, today } from "@batzio/core/format";
import { useT } from "@batzio/i18n/react";
import { IMPORT_PHASES, PHASE_LABELS, type AccountDifference, type ImportProgress, type Reconciliation } from "@batzio/server/importer-phases";

const FILE_PHASES = ["journal", "booking", "check"] as const;

/**
 * Moving in from other accounting software: with an access token everything
 * comes over, with journal files the books do. The import runs in short steps;
 * the token lives only in this page and is never stored. At the end the
 * reports of both sides are laid next to each other.
 */
export function MoveIn({ tenant, defaultUrl, last }: { tenant: string; defaultUrl: string; last: ImportProgress | null }) {
  const t = useT();
  const router = useRouter();
  const [token, setToken] = useState("");
  const [url, setUrl] = useState(defaultUrl);
  const [progress, setProgress] = useState<ImportProgress | null>(last);
  const [running, setRunning] = useState(false);
  const stop = useRef(false);

  const unfinished = progress && progress.phase !== "done" ? (progress.mode ?? "api") : null;

  /** Repeats short steps until everything is in, or someone presses pause. */
  const work = async (first: () => ReturnType<typeof importStepAction>, next: () => ReturnType<typeof importStepAction>) => {
    setRunning(true);
    stop.current = false;
    try {
      for (let step = first; ; step = next) {
        const r = await step().catch(() => ({ ok: false as const, error: t("No connection. What has arrived so far is saved; continue whenever you like.") }));
        if (!r.ok) return void toast.error(r.error);
        setProgress(r.progress);
        if (r.progress.phase === "done") {
          if (r.progress.report?.matches) {
            confetti({ count: 90 });
            toast.success(t("Welcome home! Everything has moved in."));
          } else toast.warning(t("Everything has arrived, but not all reports match. Have a look at the comparison."));
          return void router.refresh();
        }
        if (stop.current) return;
      }
    } finally {
      setRunning(false);
    }
  };

  const withToken = (restart: boolean) => () => importStepAction(tenant, { token, baseUrl: url, restart });
  const withFiles = () => importStepAction(tenant, {});

  const pause = running && (
    <Button type="button" size="lg" variant="outline" onClick={() => (stop.current = true)}>
      {t("Pause")}
    </Button>
  );

  return (
    <div className="space-y-6">
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <span className="bg-accent text-primary flex size-10 items-center justify-center rounded-lg">
              <Truck className="size-5" />
            </span>
            <CardTitle className="font-display pt-2 text-xl">{t("Bring your books over")}</CardTitle>
            <CardDescription>{t("Your bookings arrive exactly as they are, and at the end every report is compared, to the Rappen. Nothing is changed in your current software.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue={progress?.mode ?? "api"}>
              <TabsList aria-label={t("How to move in")} className="mb-4 w-full">
                <TabsTrigger value="api" disabled={running}>{t("Access token")}</TabsTrigger>
                <TabsTrigger value="file" disabled={running}>{t("Journal files")}</TabsTrigger>
              </TabsList>
              <TabsContent value="api">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void work(withToken(unfinished !== "api"), withToken(false));
                  }}
                >
                  <FieldGroup>
                    <p className="text-muted-foreground">{t("Everything comes along: contacts, products, projects, quotes, invoices with their payments, supplier bills, expenses, receipts and the whole journal.")}</p>
                    <Field>
                      <FieldLabel htmlFor="move-in-token">{t("Access token from your current software")}</FieldLabel>
                      <Input id="move-in-token" type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} required />
                      <FieldDescription>{t("Create a personal access token in your current software’s API settings. Batzio uses it only for this import and never stores it.")}</FieldDescription>
                    </Field>
                    <details open={!defaultUrl}>
                      <summary className="text-muted-foreground cursor-pointer select-none">{t("Advanced")}</summary>
                      <Field className="pt-3">
                        <FieldLabel htmlFor="move-in-url">{t("API address")}</FieldLabel>
                        <Input id="move-in-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" required />
                      </Field>
                    </details>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" size="lg" disabled={running || !token || !url}>
                        {running ? <Spinner /> : <Truck />}
                        {unfinished === "api" ? t("Continue import") : progress?.mode === "api" ? t("Bring over what is new") : t("Import everything")}
                      </Button>
                      {pause}
                    </div>
                  </FieldGroup>
                </form>
              </TabsContent>
              <TabsContent value="file">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = new FormData(e.currentTarget);
                    void work(() => importJournalAction(tenant, form), withFiles);
                  }}
                >
                  <FieldGroup>
                    <p className="text-muted-foreground">{t("Works with every accounting program: export the journal as CSV or Excel and drop it here.")}</p>
                    <Field>
                      <FieldLabel htmlFor="move-in-journal">{t("Journal")}</FieldLabel>
                      <Input id="move-in-journal" name="journal" type="file" accept=".csv,.txt,.xlsx" multiple required />
                      <FieldDescription>{t("With date, debit account, credit account, amount and text; receipt number and VAT code if you have them. Choose all years together: a later upload replaces this one.")}</FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="move-in-chart">{t("Chart of accounts (optional)")}</FieldLabel>
                      <Input id="move-in-chart" name="chart" type="file" accept=".csv,.txt,.xlsx" />
                      <FieldDescription>{t("With number and name, so that your accounts keep their names.")}</FieldDescription>
                    </Field>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" size="lg" disabled={running}>
                        {running ? <Spinner /> : <FileUp />}
                        {t("Import journal")}
                      </Button>
                      {unfinished === "file" && !running && (
                        <Button type="button" size="lg" variant="outline" onClick={() => void work(withFiles, withFiles)}>
                          {t("Continue import")}
                        </Button>
                      )}
                      {pause}
                    </div>
                  </FieldGroup>
                </form>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
        <Steps progress={progress} running={running} tenant={tenant} />
      </div>
      {progress?.report && <Comparison report={progress.report} tenant={tenant} />}
      {progress?.phase === "done" && <ReportCheck tenant={tenant} to={progress.report?.years.at(-1)?.to} />}
    </div>
  );
}

function Steps({ progress, running, tenant }: { progress: ImportProgress | null; running: boolean; tenant: string }) {
  const t = useT();
  const current = progress?.phase ?? null;
  const phases = progress?.mode === "file" ? FILE_PHASES : IMPORT_PHASES;
  const index = current === "done" ? phases.length : current ? (phases as readonly string[]).indexOf(current) : -1;
  // The journal and its bookings are the same records seen twice more.
  const again = progress?.mode === "file" ? ["journal", "check"] : ["journal", "booking", "check"];
  const total = (k: "imported" | "skipped" | "failed") => Object.entries(progress?.counts ?? {}).reduce((s, [phase, c]) => s + (again.includes(phase) && k !== "failed" ? 0 : (c?.[k] ?? 0)), 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{current === "done" ? t("Moved in") : progress ? t("Moving in…") : t("What moves in")}</CardTitle>
        {progress && <CardDescription>{t("{n} imported · {s} already here · {f} failed", { n: total("imported"), s: total("skipped"), f: total("failed") })}</CardDescription>}
      </CardHeader>
      <CardContent>
        <ol className="space-y-1.5" aria-live="polite">
          {phases.map((phase, i) => {
            const c = progress?.counts[phase];
            const done = i < index;
            const active = i === index && running;
            return (
              <li key={phase} className={cn("flex items-center gap-2.5 text-sm", !done && !active && "text-muted-foreground")}>
                <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full border", done && "bg-success border-success text-white")}>
                  {done ? <Check className="size-3" /> : active ? <Loader2 className="size-3 animate-spin" /> : <ChevronRight className="size-3 opacity-40" />}
                </span>
                <span className="flex-1">{t(PHASE_LABELS[phase])}</span>
                {phase !== "check" && c && (c.imported || c.skipped || c.failed) ? (
                  <span className="num text-muted-foreground text-xs">
                    {c.imported || c.skipped}
                    {c.failed ? <span className="text-destructive"> · {t("{n} failed", { n: c.failed })}</span> : null}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
        {progress?.warnings.length ? (
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer select-none">{progress.warnings.length === 1 ? t("One note from the import") : t("{n} notes from the import", { n: progress.warnings.length })}</summary>
            <ul className="text-muted-foreground mt-2 list-disc space-y-1 pl-5">
              {progress.warnings.map(([template, vars], i) => (
                <li key={i}>{t(template, vars && Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, k === "area" || k === "error" ? t(String(v)) : k === "date" ? formatDate(String(v)) : v])))}</li>
              ))}
            </ul>
          </details>
        ) : null}
        {current === "done" && (
          <Button variant="outline" className="mt-4" render={<Link href={`/${tenant}`} />}>
            {t("Open Today")} <ChevronRight />
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function Verdict({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-medium", ok ? "text-success" : "text-warning")}>
      {ok ? <Check className="size-4" /> : <TriangleAlert className="size-4" />}
      {children}
    </span>
  );
}

function Differences({ rows }: { rows: AccountDifference[] }) {
  const t = useT();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("Account")}</TableHead>
          <TableHead className="text-right">{t("Previous software")}</TableHead>
          <TableHead className="text-right">Batzio</TableHead>
          <TableHead className="text-right">{t("Difference")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((d) => (
          <TableRow key={d.number}>
            <TableCell>
              <span className="num">{d.number}</span> {d.name}
            </TableCell>
            <TableCell className="num text-right">{formatMoney(d.source)}</TableCell>
            <TableCell className="num text-right">{formatMoney(d.here)}</TableCell>
            <TableCell className="num text-warning text-right">{formatMoney(d.here - d.source)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Comparison({ report, tenant }: { report: Reconciliation; tenant: string }) {
  const t = useT();
  const years = report.years.filter((y) => y.rows).reverse();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{report.matches ? t("All reports match") : t("Not all reports match yet")}</CardTitle>
        <CardDescription>{t("Every account of every year, compared with the journal of your previous software.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("Business year")}</TableHead>
              <TableHead>{t("Comparison")}</TableHead>
              <TableHead className="text-right">{t("Total assets")}</TableHead>
              <TableHead className="text-right">{t("Result")}</TableHead>
              <TableHead className="text-right">{t("Accounts")}</TableHead>
              <TableHead className="text-right">{t("Journal rows")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {years.map((y) => (
              <TableRow key={y.to}>
                <TableCell>
                  <Link className="font-medium hover:underline" href={`/${tenant}/reports/balance-sheet?from=${y.from}&to=${y.to}`}>
                    {y.name}
                  </Link>
                </TableCell>
                <TableCell>
                  <Verdict ok={!y.differences.length}>
                    {!y.differences.length ? t("Matches") : y.differences.length === 1 ? t("One account differs") : t("{n} accounts differ", { n: y.differences.length })}
                  </Verdict>
                </TableCell>
                <TableCell className="num text-right">{formatMoney(y.assets)}</TableCell>
                <TableCell className="num text-right">{formatMoney(y.profit)}</TableCell>
                <TableCell className="num text-right">{y.accounts}</TableCell>
                <TableCell className="num text-right">{y.rows}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {years
          .filter((y) => y.differences.length)
          .map((y) => (
            <details key={y.to} open className="text-sm">
              <summary className="cursor-pointer font-medium select-none">{y.name}</summary>
              <Differences rows={y.differences} />
            </details>
          ))}
        {report.outside > 0 && <p className="text-warning text-sm">{t("{n} journal rows lie outside every business year.", { n: report.outside })}</p>}
        {report.fractions > 0 && <p className="text-muted-foreground text-sm">{t("{n} journal rows had fractions of a Rappen and were rounded.", { n: report.fractions })}</p>}
        {report.own > 0 && <p className="text-muted-foreground text-sm">{t("{n} bookings made in Batzio are not part of this comparison.", { n: report.own })}</p>}
      </CardContent>
    </Card>
  );
}

/** The last word has a report printed by the old program itself. */
function ReportCheck({ tenant, to }: { tenant: string; to?: string }) {
  const t = useT();
  const [pending, start] = useTransition();
  const [date, setDate] = useState(to && to < today() ? to : today());
  const [result, setResult] = useState<{ date: string; accounts: number; differences: AccountDifference[] } | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Check against a report")}</CardTitle>
        <CardDescription>{t("Export a trial balance or balance sheet from your previous software and Batzio compares it account by account.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="grid items-end gap-4 sm:grid-cols-[minmax(0,1fr)_11rem_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            start(async () => {
              const r = await compareReportAction(tenant, form).catch(() => ({ ok: false as const, error: t("That didn’t work. Please try again.") }));
              if (!r.ok) return void toast.error(r.error);
              setResult({ date, ...r.check });
            });
          }}
        >
          <Field>
            <FieldLabel htmlFor="check-report">{t("Report (CSV or Excel)")}</FieldLabel>
            <Input id="check-report" name="report" type="file" accept=".csv,.txt,.xlsx" required />
          </Field>
          <Field>
            <FieldLabel htmlFor="check-date">{t("As of")}</FieldLabel>
            <Input id="check-date" name="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? <Spinner /> : <Scale />} {t("Compare")}
          </Button>
        </form>
        {result && (
          <div className="space-y-2 text-sm" aria-live="polite">
            <Verdict ok={!result.differences.length}>
              {result.differences.length
                ? result.differences.length === 1
                  ? t("One account differs")
                  : t("{n} accounts differ", { n: result.differences.length })
                : t("All {n} accounts match as of {date}.", { n: result.accounts, date: formatDate(result.date) })}
            </Verdict>
            {result.differences.length > 0 && <Differences rows={result.differences} />}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
