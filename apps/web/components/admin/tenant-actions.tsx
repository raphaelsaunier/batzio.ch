"use client";

import { CirclePause, CirclePlay, RefreshCw } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "@ui-sdk/react/toast";
import { refreshStatsAction, setTenantStatusAction } from "@/app/admin/actions";
import { ConfirmButton } from "@/components/confirm-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@batzio/i18n/react";

export function TenantStatus({ status, error }: { status: "active" | "suspended"; error?: string }) {
  const t = useT();
  if (error) return <Badge variant="destructive">{t("Can’t be opened")}</Badge>;
  return status === "active" ? <Badge variant="secondary">{t("Active")}</Badge> : <Badge variant="destructive">{t("Paused")}</Badge>;
}

export function TenantActions({ id, name, status }: { id: string; name: string; status: "active" | "suspended" }) {
  const t = useT();
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await refreshStatsAction(id);
            if (r.ok) toast.success(r.message);
            else toast.error(r.error);
          })
        }
      >
        {pending ? <Spinner /> : <RefreshCw />} {t("Count again")}
      </Button>
      {status === "active" ? (
        <ConfirmButton
          variant="outline"
          size="sm"
          icon={<CirclePause />}
          title={t("Pause {name}?", { name })}
          description={
            <span className="block space-y-4">
              <span className="block">{t("Nobody can open the company, and its API keys, apps and inbox stop working. All data stays as it is, and you can open it again at any time.")}</span>
              <Field>
                <FieldLabel htmlFor="pause-reason">{t("Reason (kept in the operator log)")}</FieldLabel>
                <Input id="pause-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
              </Field>
            </span>
          }
          confirm={t("Pause company")}
          run={() => setTenantStatusAction(id, "suspended", reason)}
        >
          {t("Pause")}
        </ConfirmButton>
      ) : (
        <ConfirmButton
          size="sm"
          icon={<CirclePlay />}
          destructive={false}
          title={t("Open {name} again?", { name })}
          description={t("Its people, API keys, apps and inbox work again right away.")}
          confirm={t("Open again")}
          run={() => setTenantStatusAction(id, "active")}
        >
          {t("Open again")}
        </ConfirmButton>
      )}
    </>
  );
}
