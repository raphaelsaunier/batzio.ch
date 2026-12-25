"use client";

import { BellRing, Copy, FileDown, Repeat, ShieldCheck, Upload, Banknote } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "@ui-sdk/react/toast";
import type { ActionResponse } from "@/app/(app)/[tenant]/actions";
import { remindOverdueAction, runRecurringAction, scanDuplicatesAction, verifyAuditAction } from "@/app/(app)/[tenant]/ops-actions";
import { ConfirmButton } from "@/components/confirm-button";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@batzio/i18n/react";

function OpButton({ label, icon, run }: { label: string; icon: React.ReactNode; run: () => Promise<ActionResponse> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await run();
          if (r.ok) toast.success(r.message);
          else toast.error(r.error);
          if (r.redirect) router.push(r.redirect);
          else router.refresh();
        })
      }
    >
      {pending ? <Spinner /> : icon} {label}
    </Button>
  );
}

/** Resource-specific bulk operations shown in list headers. */
export function ListExtras({ tenant, resource }: { tenant: string; resource: string }) {
  const t = useT();
  const router = useRouter();
  switch (resource) {
    case "invoices":
      return (
        <ConfirmButton
          variant="outline"
          destructive={false}
          icon={<BellRing />}
          title={t("Create reminders for all late invoices?")}
          description={t("Every invoice past its due date gets its next reminder as a draft. Nothing is sent until you send it.")}
          confirm={t("Create reminders")}
          run={() => remindOverdueAction(tenant)}
          onDone={() => router.refresh()}
        >
          {t("Remind overdue")}
        </ConfirmButton>
      );
    case "orders":
      return (
        <ConfirmButton
          variant="outline"
          destructive={false}
          icon={<Repeat />}
          title={t("Create the recurring invoices that are due?")}
          description={t("Every confirmed order with recurring billing gets its invoices up to today, as drafts for you to check.")}
          confirm={t("Create invoices")}
          run={() => runRecurringAction(tenant)}
          onDone={() => router.refresh()}
        >
          {t("Run recurring billing")}
        </ConfirmButton>
      );
    case "audit_log":
      return <OpButton label={t("Verify integrity")} icon={<ShieldCheck />} run={() => verifyAuditAction(tenant)} />;
    case "duplicates":
      return <OpButton label={t("Look for duplicates")} icon={<Copy />} run={() => scanDuplicatesAction(tenant)} />;
    case "bank_transactions":
      return (
        <Button variant="outline" render={<Link href={`/${tenant}/banking/import`} />}>
          <Upload /> {t("Import statement")}
        </Button>
      );
    case "outgoing_payments":
      return (
        <Button variant="outline" render={<Link href={`/${tenant}/banking/import#pain001`} />}>
          <FileDown /> {t("Payment file for your bank")}
        </Button>
      );
    case "payslips":
    case "employees":
      return (
        <Button variant="outline" render={<Link href={`/${tenant}/payroll`} />}>
          <Banknote /> {t("Run payroll")}
        </Button>
      );
    default:
      return null;
  }
}
