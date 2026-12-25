import { TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { formatBytes, formatDate, formatDateTime, formatDecimal } from "@batzio/core/format";
import { isRole, ROLE_LABELS } from "@batzio/core/permissions";
import { N_ } from "@batzio/i18n";
import { getEnv } from "@batzio/server/env";
import { tenantDetail } from "@batzio/server/operator";
import { OperatorLog } from "@/components/admin/operator-log";
import { Stat, StatGrid } from "@/components/admin/stat";
import { TenantActions, TenantStatus } from "@/components/admin/tenant-actions";
import { UsageChart } from "@/components/admin/usage-chart";
import { PageBody, PageHeader } from "@/components/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getT } from "@/lib/i18n/server";
import { getControl, requireOperator } from "@/lib/server/session";

const count = (n: number | undefined) => (n === undefined ? "–" : formatDecimal(n));

const SOURCES: Record<string, string> = {
  ui: N_("Web app"),
  app: N_("Native apps"),
  api: N_("API"),
  mcp: N_("Connected agents"),
  agent: N_("Batzi"),
  email: N_("Email"),
  system: N_("Automatic"),
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Company") };
}

export default async function AdminTenantPage({ params }: { params: Promise<{ id: string }> }) {
  await requireOperator();
  const [t, control, { id }] = await Promise.all([getT(), getControl(), params]);
  const detail = await tenantDetail(getEnv(), control, id);
  if (!detail) notFound();
  const { overview: o, members } = detail;
  const s = o.stats;
  const facts: [string, string][] = [
    [t("Address"), `/${o.slug}`],
    [t("Created"), formatDate(o.created_at.slice(0, 10))],
    [t("Last used"), o.last_day ? formatDate(o.last_day) : t("Never")],
    [t("Last change"), s?.last_change ? formatDateTime(s.last_change) : "–"],
    [t("Database"), `${detail.database}${s?.db_bytes ? ` · ${formatBytes(s.db_bytes)}` : ""}`],
    [t("Database version"), s?.schema ? formatDecimal(s.schema) : "–"],
    [t("API keys"), formatDecimal(detail.api_keys)],
    [t("Connected apps"), formatDecimal(detail.connected_apps)],
    [t("Open invitations"), formatDecimal(detail.open_invitations)],
  ];
  const requests = detail.sources.reduce((sum, x) => sum + x.value, 0);
  return (
    <>
      <PageHeader
        crumbs={[{ label: t("Companies"), href: "/admin" }, { label: o.name }]}
        title={
          <span className="flex flex-wrap items-center gap-2">
            {o.name} <TenantStatus status={o.status} error={s?.error} />
          </span>
        }
        description={o.owner_email ? `${o.owner_name} · ${o.owner_email}` : t("No owner")}
        actions={<TenantActions id={o.id} name={o.name} status={o.status} />}
      />
      <PageBody>
        {s?.error && (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>{t("This company’s database can’t be opened. Nobody there can work right now.")}</AlertTitle>
            <AlertDescription>{s.error}</AlertDescription>
          </Alert>
        )}
        <StatGrid>
          <Stat label={t("Invoices")} value={count(s?.invoices)} />
          <Stat label={t("Supplier bills")} value={count(s?.bills)} />
          <Stat label={t("Journal entries")} value={count(s?.entries)} />
          <Stat label={t("Contacts")} value={count(s?.contacts)} />
          <Stat label={t("Files")} value={count(s?.files)} hint={s?.file_bytes ? formatBytes(s.file_bytes) : undefined} />
        </StatGrid>
        {o.stats_at && <p className="-mt-3 text-xs text-muted-foreground">{t("Counted {when}", { when: formatDateTime(o.stats_at) })}</p>}
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{t("Requests per day")}</CardTitle>
              <CardDescription>{t("{n} in the last 30 days", { n: formatDecimal(o.requests) })}</CardDescription>
            </CardHeader>
            <CardContent>
              <UsageChart data={detail.requests} label={t("Requests")} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("Assistant tokens per day")}</CardTitle>
              <CardDescription>
                {t("{tokens} tokens in {n} answers, last 30 days", { tokens: formatDecimal(o.agent_tokens), n: formatDecimal(o.agent_replies) })}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <UsageChart data={detail.tokens} label={t("Tokens")} />
            </CardContent>
          </Card>
        </div>
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle>{t("People")}</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Name")}</TableHead>
                    <TableHead>{t("Role")}</TableHead>
                    <TableHead>{t("Last sign-in")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell>
                        <span className="block font-medium">{m.name}</span>
                        <span className="block text-xs text-muted-foreground">{m.email}</span>
                      </TableCell>
                      <TableCell>{isRole(m.role) ? t(ROLE_LABELS[m.role]) : m.role}</TableCell>
                      <TableCell className="text-muted-foreground">{m.last_login_at ? formatDateTime(m.last_login_at) : t("Never")}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>{t("Details")}</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="space-y-2 text-sm">
                  {facts.map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 truncate text-right font-medium" title={value}>
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </CardContent>
            </Card>
            {requests > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>{t("Where requests come from")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-3 text-sm">
                    {detail.sources.map((x) => (
                      <li key={x.source} className="space-y-1">
                        <span className="flex justify-between gap-4">
                          <span>{SOURCES[x.source] ? t(SOURCES[x.source]) : x.source}</span>
                          <span className="num text-muted-foreground">{formatDecimal(x.value)}</span>
                        </span>
                        <span className="block h-1.5 overflow-hidden rounded-full bg-muted">
                          <span className="block h-full rounded-full bg-chart-1" style={{ width: `${Math.max(1, (x.value / requests) * 100)}%` }} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            )}
          </div>
        </div>
        <OperatorLog rows={detail.log} single />
      </PageBody>
    </>
  );
}
