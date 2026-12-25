import type { Metadata } from "next";
import Link from "next/link";
import { logoutAction } from "@/app/(auth)/actions";
import { JoinCompanyForm, LoginForm, SignupForm } from "@/components/auth/forms";
import { AuthHeading } from "@/components/auth/heading";
import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n/server";
import { currentUser, getControl } from "@/lib/server/session";
import { findInvitation, findUserByEmail } from "@batzio/server/control";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Create account") };
}

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  const { invite } = await searchParams;
  if (invite) return <InvitationPage invite={invite} />;
  const t = await getT();
  return (
    <div className="space-y-8">
      <AuthHeading title={t("Start with Batzio")} text={t("Create your account and your first company. Free to try, no card required.")} />
      <SignupForm />
    </div>
  );
}

/** One link for everyone invited: join, sign in or create an account, whichever is left to do. */
async function InvitationPage({ invite }: { invite: string }) {
  const [t, control, user] = await Promise.all([getT(), getControl(), currentUser()]);
  const invitation = await findInvitation(control, invite);
  if (!invitation) {
    return (
      <div className="space-y-8">
        <AuthHeading title={t("This invitation is no longer valid")} text={t("It has expired, was withdrawn or has been used. Ask your colleague for a new one.")} />
        <Button render={<Link href={user ? "/select" : "/login"} />} variant="outline" className="w-full" size="lg">
          {user ? t("Your companies") : t("Sign in")}
        </Button>
      </div>
    );
  }
  const title = t("Join {company}", { company: invitation.tenant.name });
  if (user && user.email.toLowerCase() === invitation.email.toLowerCase()) {
    return (
      <div className="space-y-8">
        <AuthHeading title={title} text={t("Signed in as {email}", { email: user.email })} />
        <JoinCompanyForm invite={invite} company={invitation.tenant.name} />
      </div>
    );
  }
  if (user) {
    return (
      <div className="space-y-8">
        <AuthHeading title={title} text={t("This invitation is for {email}, but you are signed in as {current}. Sign out, then open the link again.", { email: invitation.email, current: user.email })} />
        <form action={logoutAction}>
          <Button type="submit" variant="outline" className="w-full" size="lg">
            {t("Sign out")}
          </Button>
        </form>
      </div>
    );
  }
  const known = !!(await findUserByEmail(control, invitation.email));
  return (
    <div className="space-y-8">
      <AuthHeading title={title} text={known ? t("Sign in to accept the invitation.") : t("Create your account to accept the invitation.")} />
      {known ? <LoginForm invite={invite} email={invitation.email} /> : <SignupForm invite={invite} email={invitation.email} />}
    </div>
  );
}
