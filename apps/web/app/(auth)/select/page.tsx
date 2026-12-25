import { Building2, ChevronRight, CirclePause, LogOut, ServerCog, UserRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { logoutAction } from "@/app/(auth)/actions";
import { CreateCompanyForm } from "@/components/auth/forms";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ROLE_LABELS } from "@batzio/core/permissions";
import { listMemberships, listPausedCompanies } from "@batzio/server/control";
import { isOperator } from "@batzio/server/operator";
import { getControl, requireUser } from "@/lib/server/session";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Companies") };
}

export default async function SelectCompanyPage() {
  const t = await getT();
  const user = await requireUser();
  const control = await getControl();
  const [memberships, paused] = await Promise.all([listMemberships(control, user.id), listPausedCompanies(control, user.id)]);
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{t("Your companies")}</h1>
          <p className="text-sm text-muted-foreground">{t("Signed in as {email}", { email: user.email })}</p>
        </div>
        <div className="-mx-2 flex flex-wrap items-center gap-1">
          {isOperator(user) && (
            <Button render={<Link href="/admin" />} variant="ghost" size="sm">
              <ServerCog /> {t("Operator console")}
            </Button>
          )}
          <Button render={<Link href="/account" />} variant="ghost" size="sm">
            <UserRound /> {t("Account")}
          </Button>
          <form action={logoutAction}>
            <Button type="submit" variant="ghost" size="sm">
              <LogOut /> {t("Sign out")}
            </Button>
          </form>
        </div>
      </div>
      {paused.map((p) => (
        <p key={p.id} className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          <CirclePause className="mt-0.5 size-4 shrink-0" />
          {t("{name} is paused at the moment. Its data is safe; please contact the operator of this installation.", { name: p.name })}
        </p>
      ))}
      {memberships.length > 0 && (
        <div className="divide-y rounded-xl border bg-card">
          {memberships.map(({ tenant, role }) => (
            <Link key={tenant.id} href={`/${tenant.slug}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/60">
              <span className="flex size-9 items-center justify-center rounded-lg bg-metal text-white">
                <Building2 className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{tenant.name}</span>
                <span className="block truncate text-xs text-muted-foreground">/{tenant.slug}</span>
              </span>
              <Badge variant="secondary">{t(ROLE_LABELS[role])}</Badge>
              <ChevronRight className="size-4 text-muted-foreground" />
            </Link>
          ))}
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{t("New company")}</CardTitle>
          <CardDescription>{t("Each company gets its own isolated database, chart of accounts and VAT setup.")}</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateCompanyForm />
        </CardContent>
      </Card>
    </div>
  );
}
