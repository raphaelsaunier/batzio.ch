import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ChangePasswordForm, ProfileForm } from "@/components/auth/forms";
import { AuthHeading } from "@/components/auth/heading";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n/server";
import { requireUser } from "@/lib/server/session";
import { isDemoAccount } from "@batzio/server/demo";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Your account") };
}

export default async function AccountPage() {
  const [t, user] = await Promise.all([getT(), requireUser()]);
  return (
    <div className="space-y-6">
      <Button render={<Link href="/select" />} variant="ghost" size="sm" className="-ml-2">
        <ArrowLeft /> {t("Your companies")}
      </Button>
      <AuthHeading title={t("Your account")} text={user.email} />
      {isDemoAccount(user.email) ? (
        <p className="text-sm text-muted-foreground">{t("The shared demo account can’t be changed.")}</p>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>{t("Profile")}</CardTitle>
            </CardHeader>
            <CardContent>
              <ProfileForm name={user.name} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("Password")}</CardTitle>
              <CardDescription>{t("Changing it signs you out on every other device.")}</CardDescription>
            </CardHeader>
            <CardContent>
              <ChangePasswordForm />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
