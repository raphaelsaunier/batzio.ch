import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/auth/forms";
import { AuthHeading } from "@/components/auth/heading";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Forgot your password?") };
}

export default async function ForgotPasswordPage() {
  const t = await getT();
  return (
    <div className="space-y-8">
      <AuthHeading title={t("Forgot your password?")} text={t("Enter your email and we’ll send you a link to choose a new one.")} />
      <ForgotPasswordForm />
    </div>
  );
}
