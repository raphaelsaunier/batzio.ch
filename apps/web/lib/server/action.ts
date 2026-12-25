import { unstable_rethrow } from "next/navigation";
import { errorText, toAppError } from "@batzio/server/errors";
import { getT } from "@/lib/i18n/server";

export interface ActionFailure {
  ok: false;
  error: string;
  fields?: Record<string, string>;
}

/**
 * What a server action answers when something went wrong, in the user's language.
 * Redirects (an expired sign-in) are not failures: they go on to the browser.
 */
export async function failed(error: unknown): Promise<ActionFailure> {
  unstable_rethrow(error);
  const e = toAppError(error);
  const t = await getT();
  const fields = e.fields && Object.fromEntries(Object.entries(e.fields).map(([key, text]) => [key, t(text)]));
  return { ok: false, error: errorText(e, t), fields };
}
