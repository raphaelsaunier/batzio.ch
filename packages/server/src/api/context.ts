import { recordUsage } from "../usage";
import { API_KEY_PREFIX, getMembership, getSessionUser, verifyApiKey, type UserRow } from "../control";
import { OAUTH_ACCESS_PREFIX, verifyOauthAccessToken } from "../oauth";
import type { Ctx, Source } from "../ctx";
import { openControlDb, openTenantDb } from "../db/connections";
import type { R2LikeBucket } from "../db/types";
import { getEnv } from "../env";
import { AppError } from "../errors";
import { SESSION_COOKIE } from "../session-cookie";

export function cookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function bearer(request: Request): string | null {
  const auth = request.headers.get("authorization");
  return auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
}

/** The signed-in person behind a browser cookie or an app's session token (no company yet). */
export async function userContext(request: Request): Promise<{ user: UserRow; token: string; control: Ctx["control"] }> {
  const control = await openControlDb(getEnv());
  const token = bearer(request) ?? cookie(request, SESSION_COOKIE);
  if (!token || token.startsWith(API_KEY_PREFIX)) throw new AppError("unauthorized", "Sign in first.");
  const user = await getSessionUser(control, token);
  if (!user) throw new AppError("unauthorized", "Your session has expired. Please sign in again.");
  return { user, token, control };
}

/** What the audit log keeps about the request itself: the call made by a script, and its retry key. */
function provenanceOf(request: Request, source: Source): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  if (source === "api" && request.method !== "GET") out.request = `${request.method} ${new URL(request.url).pathname}`;
  const key = request.headers.get("idempotency-key")?.trim();
  if (key) out.idempotency_key = key.slice(0, 120);
  return Object.keys(out).length ? out : undefined;
}

/**
 * Authenticates an API request.
 * - `Authorization: Bearer bz_…` API keys are bound to one company.
 * - Browser sessions (cookie) and the native apps' session tokens
 *   (`Authorization: Bearer <session>`) select the company via `?tenant=` or `X-Tenant`.
 */
export async function apiContext(request: Request, source: Source = "api"): Promise<Ctx> {
  const ctx = await authenticateRequest(request, source);
  recordUsage(ctx.control, ctx.tenant.id, { [`requests_${ctx.actor.source}`]: 1 });
  return ctx;
}

async function authenticateRequest(request: Request, source: Source): Promise<Ctx> {
  const env = getEnv();
  const control = await openControlDb(env);
  const meta = {
    ip: request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    userAgent: request.headers.get("user-agent"),
    context: provenanceOf(request, source),
  };
  const files = env.FILES as R2LikeBucket | undefined;

  const token = bearer(request);
  // OAuth access tokens (bzo_) also start with the API key prefix (bz_), so they are matched first.
  if (token?.startsWith(OAUTH_ACCESS_PREFIX)) {
    const verified = await verifyOauthAccessToken(control, token);
    if (!verified) throw new AppError("unauthorized", "Invalid, expired or revoked access token.");
    const db = await openTenantDb(env, verified.tenant);
    return {
      tenant: { id: verified.tenant.id, slug: verified.tenant.slug, name: verified.tenant.name, locale: verified.tenant.locale },
      user: { id: verified.user.id, name: verified.user.name, email: verified.user.email },
      role: verified.role,
      scope: verified.scope,
      auth: "oauth",
      actor: { type: "user", id: verified.user.id, name: `${verified.user.name} (${verified.clientName})`, source, ...meta },
      db,
      control,
      files,
    };
  }
  if (token?.startsWith(API_KEY_PREFIX)) {
    const verified = await verifyApiKey(control, token);
    if (!verified) throw new AppError("unauthorized", "Invalid, expired or revoked API key.");
    const db = await openTenantDb(env, verified.tenant);
    return {
      tenant: { id: verified.tenant.id, slug: verified.tenant.slug, name: verified.tenant.name, locale: verified.tenant.locale },
      user: { id: verified.user.id, name: verified.user.name, email: verified.user.email },
      role: verified.role,
      scope: verified.key.scope === "read" ? "read" : "write",
      auth: "api_key",
      actor: { type: "api_key", id: verified.key.id, name: `${verified.user.name} (${verified.key.name})`, source, ...meta },
      db,
      control,
      files,
    };
  }

  const session = token ?? cookie(request, SESSION_COOKIE);
  const user = session ? await getSessionUser(control, session) : null;
  if (!user) throw new AppError("unauthorized", "Authentication required. Send an API key as Bearer token.");
  const slug = new URL(request.url).searchParams.get("tenant") ?? request.headers.get("x-tenant");
  if (!slug) throw new AppError("validation", "Select a company with ?tenant=<slug> or the X-Tenant header.");
  const membership = await getMembership(control, user.id, slug);
  if (!membership) throw new AppError("forbidden", "You are not a member of this company.");
  const db = await openTenantDb(env, membership.tenant);
  return {
    tenant: { id: membership.tenant.id, slug: membership.tenant.slug, name: membership.tenant.name, locale: membership.tenant.locale },
    user: { id: user.id, name: user.name, email: user.email },
    role: membership.role,
    scope: "write",
    auth: "session",
    actor: { type: "user", id: user.id, name: user.name, source: source === "api" ? (token ? "app" : "ui") : source, ...meta },
    db,
    control,
    files,
  };
}
