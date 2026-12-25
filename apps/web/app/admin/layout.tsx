import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { LocaleSwitcher } from "@/components/i18n/locale-switcher";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n/server";
import { requireOperator } from "@/lib/server/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Operator console"), robots: { index: false } };
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireOperator();
  const t = await getT();
  return (
    <div className="flex min-h-svh flex-col">
      <header className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-3 px-4 sm:px-6">
          <Link href="/admin" className="flex items-center gap-3 rounded-md">
            <Brand />
            <Badge variant="secondary">{t("Operator")}</Badge>
          </Link>
          <div className="ml-auto flex items-center gap-1">
            <LocaleSwitcher compact className="max-sm:hidden" />
            <Button render={<Link href="/select" />} variant="ghost" size="sm">
              <ArrowLeft /> <span className="max-sm:sr-only">{t("Your companies")}</span>
            </Button>
          </div>
        </div>
      </header>
      <main className="flex-1">{children}</main>
    </div>
  );
}
