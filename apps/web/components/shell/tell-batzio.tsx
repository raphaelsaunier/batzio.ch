"use client";

import { Sparkles } from "lucide-react";
import { usePathname } from "next/navigation";
import { openQuickEntry } from "@/components/shell/app-sidebar";
import { Button } from "@/components/ui/button";
import { useT } from "@batzio/i18n/react";

/** Opens Batzi from every page. Today has the full field, so the button steps aside there. */
export function TellBatzio({ tenant }: { tenant: string }) {
  const t = useT();
  if (usePathname() === `/${tenant}`) return null;
  return (
    <Button onClick={openQuickEntry} title={t("Tell Batzio (⌘J)")} className="ml-auto max-sm:size-9 max-sm:px-0">
      <Sparkles />
      <span className="max-sm:sr-only">{t("Tell Batzio…")}</span>
    </Button>
  );
}
