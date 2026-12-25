"use client";

import { FileDown, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@ui-sdk/react/toast";
import { importStatementAction } from "@/app/(app)/[tenant]/ops-actions";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useT } from "@batzio/i18n/react";

interface Bank {
  id: number;
  name: string;
  iban: string | null;
  open: number;
}

export function StatementImportForm({ tenant, banks }: { tenant: string; banks: Bank[] }) {
  const t = useT();
  const router = useRouter();
  // The file says which account it belongs to; only a CSV without an IBAN needs a choice.
  const [bank, setBank] = useState<string>("auto");
  const [csv, setCsv] = useState(false);
  const [pending, start] = useTransition();
  return (
    <form
      className="space-y-4"
      action={(form) =>
        start(async () => {
          form.set("bank_account_id", bank === "auto" ? "" : bank);
          const r = await importStatementAction(tenant, form).catch(() => ({ ok: false as const, error: t("No connection. You can import the same file again: lines already in the books are skipped.") }));
          if (!r.ok) return void toast.error(r.error);
          toast.success(r.message);
          if (r.redirect) router.push(r.redirect);
        })
      }
    >
      <Field>
        <FieldLabel>{t("Statement file")}</FieldLabel>
        <Input
          name="file"
          type="file"
          accept=".xml,.camt,.csv,.txt"
          required
          onChange={(e) => {
            const isCsv = /\.(csv|txt)$/i.test(e.target.files?.[0]?.name ?? "");
            setCsv(isCsv);
            if (isCsv && bank === "auto" && banks.length === 1) setBank(String(banks[0].id));
          }}
        />
        <FieldDescription>{t("ISO 20022 camt.053 / camt.054 (XML) from any Swiss bank, or CSV with date;amount;text;reference.")}</FieldDescription>
      </Field>
      <Field>
        <FieldLabel>{t("Bank account")}</FieldLabel>
        <Select value={bank} onValueChange={(v) => setBank(v ?? "auto")}>
          <SelectTrigger className="w-full" aria-label={t("Bank account")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">{t("Recognise it from the file")}</SelectItem>
            {banks.map((b) => (
              <SelectItem key={b.id} value={String(b.id)}>
                {b.name}
                {b.iban ? ` · ${b.iban}` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {csv && bank === "auto" && <FieldDescription>{t("A CSV file often doesn’t say which account it is from. Choose it here.")}</FieldDescription>}
      </Field>
      <Field orientation="horizontal">
        <Switch id="auto-book" name="auto_book" defaultChecked />
        <FieldLabel htmlFor="auto-book" className="font-normal">
          {t("Book payments with an exact QR reference automatically")}
        </FieldLabel>
      </Field>
      <Button type="submit" disabled={pending}>
        {pending ? <Spinner /> : <Upload />} {t("Import")}
      </Button>
    </form>
  );
}

export function PaymentExportForm({ tenant, banks }: { tenant: string; banks: Bank[] }) {
  const t = useT();
  const router = useRouter();
  const withPayments = banks.filter((b) => b.open > 0);
  const [bank, setBank] = useState<string | null>(withPayments[0] ? String(withPayments[0].id) : banks[0] ? String(banks[0].id) : null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-4">
      <Field>
        <FieldLabel>{t("Debit account")}</FieldLabel>
        <Select value={bank} onValueChange={setBank}>
          <SelectTrigger className="w-full" aria-label={t("Debit account")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {banks.map((b) => (
              <SelectItem key={b.id} value={String(b.id)}>
                {b.name} · {b.open === 1 ? t("One open payment") : t("{n} open payments", { n: b.open })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Button
        disabled={pending || !banks.find((b) => String(b.id) === bank)?.open}
        onClick={() =>
          start(async () => {
            const res = await fetch(`/api/v1/banking/pain001?tenant=${encodeURIComponent(tenant)}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ bank_account_id: Number(bank) }),
            }).catch(() => null);
            if (!res) return void toast.error(t("No connection. Please check whether it went through before you try again."));
            if (!res.ok) {
              const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
              return void toast.error(body?.error?.message ?? t("Export failed."));
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "payments.xml";
            a.click();
            URL.revokeObjectURL(url);
            toast.success(t("Payment file created. Upload it to your e-banking."));
            router.refresh();
          })
        }
      >
        {pending ? <Spinner /> : <FileDown />} {t("Download payment file")}
      </Button>
    </div>
  );
}
