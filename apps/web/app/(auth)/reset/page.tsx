import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { resetLinkWorks } from "@batzio/server/control";
import { ForgotPasswordForm, ResetPasswordForm } from "@/components/auth/forms";
import { AuthHeading } from "@/components/auth/heading";
import { getT } from "@/lib/i18n/server";
import { getControl } from "@/lib/server/session";

export async function generateMetadata(): Promise<Metadata> {
  // The address carries the one-time token: don't pass it on to other sites.
  return { title: (await getT())("Choose a new password"), referrer: "no-referrer" };
}

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const [t, { token }] = await Promise.all([getT(), searchParams]);
  if (!token) redirect("/forgot");
  if (!(await resetLinkWorks(await getControl(), token))) {
    return (
      <div className="space-y-8">
        <AuthHeading title={t("This link no longer works")} text={t("It has expired or was already used. Enter your email and we’ll send you a new one.")} />
        <ForgotPasswordForm />
      </div>
    );
  }
  return (
    <div className="space-y-8">
      <AuthHeading title={t("Choose a new password")} text={t("You’ll be signed out everywhere else.")} />
      <ResetPasswordForm token={token} />
    </div>
  );
}
