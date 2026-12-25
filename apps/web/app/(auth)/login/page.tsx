import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DemoLogin, LoginForm } from "@/components/auth/forms";
import { AuthHeading } from "@/components/auth/heading";
import { ForgetLocalData } from "@/components/local/forget-local-data";
import { safePath } from "@/lib/safe-path";
import { currentUser, getControl } from "@/lib/server/session";
import { getT } from "@/lib/i18n/server";
import { findInvitation } from "@batzio/server/control";
import { getEnv } from "@batzio/server/env";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Sign in") };
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; invite?: string }> }) {
  const t = await getT();
  const params = await searchParams;
  // The invitation page knows whether to join, sign in or sign up.
  if (await currentUser()) redirect(params.invite ? `/signup?invite=${encodeURIComponent(params.invite)}` : (safePath(params.next) ?? "/select"));
  const invitation = params.invite ? await findInvitation(await getControl(), params.invite) : null;
  const env = getEnv();
  return (
    <div className="space-y-8">
      <AuthHeading
        title={invitation ? t("Join {company}", { company: invitation.tenant.name }) : t("Welcome back")}
        text={invitation ? t("Sign in to accept the invitation.") : t("Sign in to your Batzio account.")}
      />
      <LoginForm next={safePath(params.next) ?? undefined} invite={invitation ? params.invite : undefined} />
      {env.DEMO_LOGIN_EMAIL && env.DEMO_LOGIN_PASSWORD && !invitation && <DemoLogin />}
      <ForgetLocalData />
    </div>
  );
}
