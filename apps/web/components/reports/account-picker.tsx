"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefSelect } from "@/components/resource/ref-select";
import { useT } from "@batzio/i18n/react";

export function AccountPicker({ tenant, accountId, label }: { tenant: string; accountId: number | null; label: string | null }) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <div className="w-full sm:w-80 print:hidden">
      <RefSelect
        tenant={tenant}
        resource="accounts"
        value={accountId}
        label={label}
        name={t("Account")}
        placeholder={t("Choose an account…")}
        onChange={(id) => {
          const next = new URLSearchParams(params.toString());
          if (id) next.set("account", String(id));
          else next.delete("account");
          next.delete("page");
          router.replace(`${pathname}?${next.toString()}`);
        }}
      />
    </div>
  );
}
