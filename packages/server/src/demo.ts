import { getEnv } from "./env";
import { AppError } from "./errors";

/**
 * The shared demo account: its password is on the sign-in page, so whoever uses it
 * must not be able to lock others out, create access for later or use up databases.
 * Only on the public installation (`APP_URL`); a local copy is yours to change.
 */
export function isDemoAccount(email: string | null | undefined): boolean {
  let env: ReturnType<typeof getEnv> | undefined;
  try {
    env = getEnv();
  } catch {
    return false;
  }
  return !!email && !!env?.APP_URL && !!env.DEMO_LOGIN_EMAIL && email.toLowerCase() === env.DEMO_LOGIN_EMAIL.toLowerCase();
}

export function assertNotDemo(email: string | null | undefined): void {
  if (isDemoAccount(email)) throw new AppError("forbidden", "This is not possible in the shared demo. Create your own account to try it.");
}
