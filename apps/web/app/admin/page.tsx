import { getEnv } from "@batzio/server/env";
import { installationOverview, listTenantOverviews, operatorLog, refreshStaleStats } from "@batzio/server/operator";
import { formatBytes, formatDecimal } from "@batzio/core/format";
import { OperatorLog } from "@/components/admin/operator-log";
import { Stat, StatGrid } from "@/components/admin/stat";
import { TenantTable } from "@/components/admin/tenant-table";
import { UsageChart } from "@/components/admin/usage-chart";
import { PageBody, PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n/server";
import { getControl, requireOperator } from "@/lib/server/session";

export default async function AdminPage() {
  await requireOperator();
  const [t, control] = await Promise.all([getT(), getControl()]);
  const env = getEnv();
  const tenants = await listTenantOverviews(control);
  const [overview, log] = await Promise.all([installationOverview(env, control, tenants), operatorLog(control, undefined, 10)]);
  refreshStaleStats(env, control, tenants);
  const scarce = overview.freeSlots !== null && overview.freeSlots <= 2;
  return (
    <>
      <PageHeader title={t("Companies on this installation")} description={t("Who is here and how much they use. You see counts and sizes, never a company’s records.")} />
      <PageBody>
        <StatGrid>
          <Stat label={t("Companies")} value={formatDecimal(overview.companies)} hint={overview.suspended ? t("{n} paused", { n: overview.suspended }) : undefined} />
          <Stat label={t("Active in the last 30 days")} value={formatDecimal(overview.active)} />
          <Stat label={t("People")} value={formatDecimal(overview.users)} />
          <Stat
            label={t("Stored data")}
            value={formatBytes(overview.bytes)}
            hint={overview.outdated ? t("Database upgrades under way: {n}", { n: overview.outdated }) : undefined}
          />
          <Stat
            label={t("Free databases")}
            value={overview.freeSlots === null ? "∞" : formatDecimal(overview.freeSlots)}
            tone={scarce ? "warning" : undefined}
            hint={overview.freeSlots === null ? t("Created on demand") : scarce ? t("Add more with pnpm db:slots add") : t("of {n}", { n: overview.slots })}
          />
        </StatGrid>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{t("Requests per day")}</CardTitle>
              <CardDescription>{t("Web, apps and interfaces, last 30 days")}</CardDescription>
            </CardHeader>
            <CardContent>
              <UsageChart data={overview.requests} label={t("Requests")} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("Assistant tokens per day")}</CardTitle>
              <CardDescription>{t("What Batzi read and wrote, last 30 days")}</CardDescription>
            </CardHeader>
            <CardContent>
              <UsageChart data={overview.tokens} label={t("Tokens")} />
            </CardContent>
          </Card>
        </div>
        <TenantTable tenants={tenants} />
        <OperatorLog rows={log} />
      </PageBody>
    </>
  );
}
