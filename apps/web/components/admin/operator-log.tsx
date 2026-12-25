import { formatDateTime } from "@batzio/core/format";
import type { OperatorLogRow } from "@batzio/server/operator";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n/server";

/** What operators did; `single` leaves out the company's name on its own page. */
export async function OperatorLog({ rows, single }: { rows: OperatorLogRow[]; single?: boolean }) {
  const t = await getT();
  if (!rows.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Operator actions")}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0">
              <span>
                <span className="font-medium">{r.action === "suspend" ? t("Paused") : r.action === "reactivate" ? t("Opened again") : r.action}</span>
                {!single && r.tenant_name ? ` · ${r.tenant_name}` : ""}
                {r.detail ? <span className="text-muted-foreground"> — {r.detail}</span> : null}
              </span>
              <span className="text-xs text-muted-foreground">
                {r.user_email} · {formatDateTime(r.at)}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
