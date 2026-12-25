"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Lang } from "@batzio/core/swiss/chart-of-accounts";
import {
  acceptInvitation,
  authenticate,
  changePassword,
  createSession,
  createUser,
  deleteSession,
  findUserByEmail,
  listMemberships,
  requestPasswordReset,
  resetPassword,
  slugify,
  updateUserName,
  type UserRow,
} from "@batzio/server/control";
import { assertNotDemo } from "@batzio/server/demo";
import { canSendEmail, sendSystemMail } from "@batzio/server/email/outbound";
import { getEnv, installationOrigin } from "@batzio/server/env";
import { AppError } from "@batzio/server/errors";
import { createCompany, signUp } from "@batzio/server/tenants";
import { isLocale, LOCALE_COOKIE } from "@batzio/i18n";
import { getLocale, getT, setLocaleCookie, tFor } from "@/lib/i18n/server";
import { safePath } from "@/lib/safe-path";
import { failed } from "@/lib/server/action";
import { clearSessionCookie, getControl, requestMeta, requireUser, SESSION_COOKIE, setSessionCookie } from "@/lib/server/session";

export interface FormState {
  error?: string;
  done?: string;
  fields?: Record<string, string>;
  values?: Record<string, string>;
}

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const LANGS: Lang[] = ["de", "fr", "it", "en"];
const lang = (value: string) => (LANGS.includes(value as Lang) ? value : "de") as Lang;

const rejected = async (error: unknown, values?: Record<string, string>): Promise<FormState> => {
  const { error: text, fields } = await failed(error);
  return { error: text, fields, values };
};

async function startSession(user: UserRow): Promise<void> {
  const meta = await requestMeta();
  const session = await createSession(await getControl(), user.id, { ip: meta.ip ?? undefined, userAgent: meta.userAgent ?? undefined });
  await setSessionCookie(session.token, session.expires);
}

/** The only company, or the list to choose from. */
async function homeOf(user: UserRow): Promise<string> {
  const memberships = await listMemberships(await getControl(), user.id);
  return memberships.length === 1 ? `/${memberships[0].tenant.slug}` : "/select";
}

export async function loginAction(_prev: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email");
  let target: string;
  try {
    const control = await getControl();
    const user = await authenticate(control, email, String(form.get("password") ?? ""), (await requestMeta()).ip ?? "unknown");
    const invite = str(form, "invite");
    const joined = invite ? await acceptInvitation(control, invite, user) : null;
    await startSession(user);
    if (!(await cookies()).get(LOCALE_COOKIE) && isLocale(user.locale)) await setLocaleCookie(user.locale);
    target = safePath(str(form, "next")) ?? (joined ? `/${joined.slug}` : await homeOf(user));
  } catch (error) {
    return rejected(error, { email });
  }
  redirect(target);
}

/** Signs in to the shared demo account; on a fresh installation it is created first, with a demo company. */
export async function demoLoginAction(_prev: FormState): Promise<FormState> {
  const { DEMO_LOGIN_EMAIL: email, DEMO_LOGIN_PASSWORD: password } = getEnv();
  let target: string;
  try {
    if (!email || !password) throw new AppError("not_found", "The demo is not available here.");
    const control = await getControl();
    if (!(await findUserByEmail(control, email))) {
      const created = await createUser(control, { email, name: "Demo Admin", password, locale: await getLocale() });
      await createCompany(getEnv(), control, created, { name: "Alpenblick Digital", slug: "alpenblick-digital", language: "de", demo: true });
    }
    // The button is the sign-in: no password is involved, so none has to be shown.
    const user = (await findUserByEmail(control, email))!;
    await startSession(user);
    target = await homeOf(user);
  } catch (error) {
    return rejected(error);
  }
  redirect(target);
}

export async function signupAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = {
    name: str(form, "name"),
    email: str(form, "email"),
    company: str(form, "company"),
    slug: str(form, "slug"),
    language: str(form, "language") || "de",
  };
  const invite = str(form, "invite");
  let target: string;
  try {
    const { user, tenant } = await signUp(getEnv(), await getControl(), {
      name: values.name,
      email: values.email,
      password: String(form.get("password") ?? ""),
      locale: await getLocale(),
      invite: invite || null,
      ip: (await requestMeta()).ip,
      company: invite ? null : { name: values.company, slug: values.slug || slugify(values.company), language: lang(values.language), demo: form.get("demo") === "on" },
    });
    await startSession(user);
    target = `/${tenant.slug}`;
  } catch (error) {
    return rejected(error, values);
  }
  redirect(target);
}

/** Someone already signed in accepts an invitation with one click. */
export async function joinCompanyAction(_prev: FormState, form: FormData): Promise<FormState> {
  let target: string;
  try {
    const tenant = await acceptInvitation(await getControl(), str(form, "invite"), await requireUser());
    if (!tenant) throw new AppError("validation", "This invitation has expired or was withdrawn. Ask for a new one.");
    target = `/${tenant.slug}`;
  } catch (error) {
    return rejected(error);
  }
  redirect(target);
}

export async function createCompanyAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = { company: str(form, "company"), slug: str(form, "slug"), language: str(form, "language") || "de" };
  let target: string;
  try {
    const user = await requireUser();
    assertNotDemo(user.email);
    if (!values.company) throw new AppError("validation", "Please enter a company name.", { company: "Required" });
    const tenant = await createCompany(getEnv(), await getControl(), user, {
      name: values.company,
      slug: values.slug || slugify(values.company),
      language: lang(values.language),
      demo: form.get("demo") === "on",
    });
    target = `/${tenant.slug}`;
  } catch (error) {
    return rejected(error, values);
  }
  redirect(target);
}

/** Mails a link to choose a new password. The answer is the same whether or not the address is known. */
export async function forgotPasswordAction(_prev: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email");
  try {
    if (!canSendEmail()) throw new AppError("conflict", "This installation cannot send email. Ask whoever runs it to reset your password.");
    const meta = await requestMeta();
    const reset = await requestPasswordReset(await getControl(), email, meta.ip ?? "unknown");
    const origin = installationOrigin(meta.origin);
    if (reset && origin) {
      const t = tFor(isLocale(reset.user.locale) ? reset.user.locale : await getLocale());
      await sendSystemMail({
        to: reset.user.email,
        subject: t("Choose a new Batzio password"),
        text: [
          t("Someone asked for a new password for your Batzio account. If it was you, open this link (valid for one hour):"),
          `${origin}/reset?token=${reset.token}`,
          t("If it wasn’t you, you can ignore this email. Your password stays as it is."),
        ].join("\n\n"),
      });
    }
    return { done: (await getT())("If there is an account for {email}, a link is on its way.", { email }) };
  } catch (error) {
    return rejected(error, { email });
  }
}

export async function resetPasswordAction(_prev: FormState, form: FormData): Promise<FormState> {
  let target: string;
  try {
    const user = await resetPassword(await getControl(), str(form, "token"), String(form.get("password") ?? ""));
    await startSession(user);
    target = await homeOf(user);
  } catch (error) {
    return rejected(error);
  }
  redirect(target);
}

export async function saveProfileAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await requireUser();
    assertNotDemo(user.email);
    await updateUserName(await getControl(), user.id, str(form, "name"));
    return { done: (await getT())("Saved.") };
  } catch (error) {
    return rejected(error);
  }
}

export async function changePasswordAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await requireUser();
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    await changePassword(await getControl(), user.id, String(form.get("current") ?? ""), String(form.get("next") ?? ""), token);
    return { done: (await getT())("Password changed. Other devices were signed out.") };
  } catch (error) {
    return rejected(error);
  }
}

export async function logoutAction(): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) await deleteSession(await getControl(), token);
  await clearSessionCookie();
  redirect("/login");
}
