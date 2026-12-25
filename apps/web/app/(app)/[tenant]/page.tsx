import type { Metadata } from "next";
import Link from "next/link";
import { Composer, ExampleChips } from "@/components/batzi/composer";
import { RevenueChart } from "@/components/dashboard/revenue-chart";
import { Term } from "@/components/i18n/term";
import { PageBody } from "@/components/shell/page-header";
import { InboxAddress } from "@/components/today/inbox-address";
import { MoneyWeather } from "@/components/today/money-weather";
import { NudgeList, type ClientNudge } from "@/components/today/nudges";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { greeting } from "@batzio/server/friendly";
import { formatAmount, formatDateTime, formatDuration } from "@batzio/core/format";
import { intlLocale, renderMsg } from "@batzio/i18n";
import { getLocale, getT } from "@/lib/i18n/server";
import { canCtx } from "@batzio/server/ctx";
import { getDashboard } from "@batzio/server/dashboard";
import { ensureInboxToken, inboxAddress } from "@batzio/server/email/inbound";
import { getEnv } from "@batzio/server/env";
import { getNudges, moneyWeather } from "@batzio/server/nudges";
import { tenantCtx } from "@/lib/server/session";
import { cn } from "@/lib/utils";
import { N_ } from "@batzio/i18n";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Today") };
}

const SOURCE: Record<string, string> = { ui: N_("You"), api: N_("API"), mcp: N_("MCP"), agent: N_("Batzi"), email: N_("Email"), system: N_("Batzio") };

export default async function TodayPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  const ctx = await tenantCtx(tenant);
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const base = `/${tenant}`;
  const finance = canCtx(ctx, "accounting", "read");
  const env = getEnv();
  const [d, nudges, weather] = await Promise.all([getDashboard(ctx), getNudges(ctx, base, locale), finance ? moneyWeather(ctx) : null]);
  const address = env.EMAIL_DOMAIN && canCtx(ctx, "files", "write") ? inboxAddress({ slug: tenant, inbox_token: await ensureInboxToken(ctx.control, ctx.tenant.id) }, env.EMAIL_DOMAIN) : null;

  const clientNudges: ClientNudge[] = nudges.map((n) => ({
    ...n,
    title: renderMsg(t, n.title),
    text: n.text && renderMsg(t, n.text),
    actions: n.actions.map((a) => ({ ...a, label: renderMsg(t, a.label), prompt: a.prompt && renderMsg(t, a.prompt) })),
  }));
  const firstName = ctx.user?.name.split(" ")[0] ?? "";
  const dateLine = new Intl.DateTimeFormat(intlLocale(locale), { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Zurich" }).format(new Date());

  const numbers = [
    finance && { term: "revenue", label: t("Revenue this year"), value: d.revenueYtd, href: `${base}/reports/income-statement` },
    finance && { term: "profit", label: t("Profit this year"), value: d.profitYtd, href: `${base}/reports/income-statement`, tone: d.profitYtd < 0 ? "text-destructive" : undefined },
    { term: "receivables", label: t("Customers owe you"), value: d.receivables.open, href: `${base}/invoices?status=open` },
    { term: "payables", label: t("You owe suppliers"), value: d.payables.open, href: `${base}/bills?status=booked` },
    finance && { term: "vat", label: t("VAT this quarter"), value: d.vat.payable, href: `${base}/reports/vat?from=${d.vat.from}&to=${d.vat.to}` },
  ].filter(Boolean) as { term: string; label: string; value: number; href: string; tone?: string }[];

  return (
    <PageBody className="space-y-4 pt-1">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h1 className="text-[1.75rem] leading-tight font-semibold">
          {greeting()}, {firstName}
        </h1>
        <p className="text-muted-foreground capitalize-first text-[0.9375rem]">{dateLine}</p>
      </header>

      <div className="space-y-2">
        <Composer />
        <ExampleChips className="max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:whitespace-nowrap max-sm:[scrollbar-width:none]" />
      </div>

      {weather && <MoneyWeather weather={weather} />}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
        <section className="panel flex flex-col px-6 pt-5 pb-2">
          <h2 className="text-[1.375rem] font-semibold">{t("Needs you")}</h2>
          <p className="text-muted-foreground text-[0.9375rem]">{t("Only the things Batzi can’t decide for you.")}</p>
          <NudgeList nudges={clientNudges} />
        </section>
        <div className="grid content-start gap-4 md:max-xl:grid-cols-2">
          <section className="panel px-6 pt-5 pb-2">
            <h2 className="mb-1 text-[1.375rem] font-semibold">{t("This year")}</h2>
            <dl className="divide-y">
              {numbers.map((n) => (
                <div key={n.term} className="flex min-h-14 items-center justify-between gap-3 py-2">
                  <dt className="text-muted-foreground min-w-0 text-[0.9375rem]">
                    <Term id={n.term} portal>{n.label}</Term>
                  </dt>
                  <dd>
                    <Link href={n.href} className={cn("font-display num hover:text-primary text-xl font-semibold", n.tone)}>
                      {formatAmount(n.value)}
                    </Link>
                  </dd>
                </div>
              ))}
              {!finance && (
                <div className="flex min-h-14 items-center justify-between gap-3 py-2">
                  <dt className="text-muted-foreground min-w-0 text-[0.9375rem]">
                    <Term id="billable">{t("Unbilled time")}</Term>
                  </dt>
                  <dd className="font-display num text-xl font-semibold">{formatDuration(d.unbilled.minutes)}</dd>
                </div>
              )}
            </dl>
          </section>
          {finance && (
            <Card>
              <CardHeader>
                <CardTitle>{t("Favourite customers")}</CardTitle>
                <CardDescription>{t("Invoiced this year, before VAT")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {d.topCustomers.length === 0 && <p className="text-muted-foreground text-sm">{t("No invoices yet.")}</p>}
                {d.topCustomers.map((c) => {
                  const max = d.topCustomers[0]?.revenue || 1;
                  return (
                    <Link key={c.id} href={`${base}/contacts/${c.id}`} className="block space-y-1">
                      <div className="flex justify-between text-sm">
                        <span className="truncate font-medium">{c.name}</span>
                        <span className="num text-muted-foreground">{formatAmount(c.revenue)}</span>
                      </div>
                      <div className="bg-secondary h-1.5 overflow-hidden rounded-full">
                        <div className="bg-primary h-full rounded-full" style={{ width: `${Math.max(4, (c.revenue / max) * 100)}%` }} />
                      </div>
                    </Link>
                  );
                })}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {address && <InboxAddress address={address} />}

      {finance && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Money in, money out")}</CardTitle>
            <CardDescription>{t("Last 12 months, straight from the books")}</CardDescription>
          </CardHeader>
          <CardContent>
            <RevenueChart data={d.monthly} />
          </CardContent>
        </Card>
      )}

      {canCtx(ctx, "audit", "read") && d.activity.length > 0 && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>{t("What happened lately")}</CardTitle>
              <CardDescription>{t("Every change is in the tamper-proof log — who, what, when, and how.")}</CardDescription>
            </div>
            <Button variant="ghost" size="sm" render={<Link href={`${base}/audit_log`} />}>
              {t("See all")}
            </Button>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {d.activity.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-4 py-2 text-sm">
                  <span className="truncate">{a.summary}</span>
                  <span className="text-muted-foreground shrink-0 text-xs">
                    <span className={cn("mr-2 rounded-full px-2 py-0.5 font-semibold", a.source === "agent" ? "bg-accent text-accent-foreground" : "bg-neutral-soft text-neutral")}>{t(SOURCE[a.source] ?? a.source)}</span>
                    {a.actor_name} · {formatDateTime(a.at)}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </PageBody>
  );
}
