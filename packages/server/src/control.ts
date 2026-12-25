import { isRole, minRole, type Role } from "@batzio/core/permissions";
import { hashPassword, randomToken, sha256Hex, uuid, verifyPassword } from "./auth/crypto";
import type { DatabaseAllocation } from "./db/connections";
import type { Db } from "./db/db";
import { assertNotDemo, isDemoAccount } from "./demo";
import { AppError } from "./errors";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  locale: string;
  is_superadmin: number;
  last_login_at: string | null;
  created_at: string;
}

export interface TenantRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  plan: string;
  db_strategy: string;
  db_binding: string | null;
  d1_database_id: string | null;
  locale: string;
  created_at: string;
  inbox_token?: string | null;
}

export interface Membership {
  tenant: TenantRow;
  role: Role;
}

export interface ApiKeyRow {
  id: string;
  tenant_id: string;
  user_id: string;
  name: string;
  prefix: string;
  scope: "read" | "write";
  role: Role;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export const SESSION_TTL_DAYS = 30;

const RESERVED_SLUGS = new Set([
  "api", "app", "admin", "docs", "login", "logout", "signup", "select", "settings", "static",
  "assets", "_next", "mcp", "help", "status", "www", "new", "invite", "account", "favicon.ico", "pricing",
]);

export function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function validateSlug(slug: string): string | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug)) return "Use 3–40 lowercase letters, digits or dashes.";
  if (RESERVED_SLUGS.has(slug)) return "This address is reserved.";
  return null;
}

const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------------- users

export async function findUserByEmail(db: Db, email: string): Promise<UserRow | null> {
  return db.first<UserRow>("SELECT * FROM users WHERE email = ?", email.trim());
}

export async function getUser(db: Db, id: string): Promise<UserRow | null> {
  return db.first<UserRow>("SELECT * FROM users WHERE id = ?", id);
}

export async function createUser(db: Db, input: { email: string; name: string; password: string; locale?: string }) {
  const email = input.email.trim().toLowerCase();
  if (await findUserByEmail(db, email)) throw new AppError("conflict", "An account with this email already exists.");
  checkPassword(input.password);
  const id = uuid();
  await db.run(
    "INSERT INTO users (id, email, name, password_hash, locale) VALUES (?, ?, ?, ?, ?)",
    id,
    email,
    input.name.trim(),
    await hashPassword(input.password),
    input.locale ?? "en",
  );
  return (await getUser(db, id))!;
}

/** Long enough to resist guessing, short enough that hashing stays cheap. */
function checkPassword(password: string, field = "password") {
  if (password.length < 10) throw new AppError("validation", "Password must be at least 10 characters.", { [field]: "At least 10 characters." });
  if (password.length > 200) throw new AppError("validation", "Password must be at most 200 characters.", { [field]: "At most 200 characters." });
}

const WINDOW_MS = 15 * 60 * 1000;

/**
 * Counts an attempt and fails once `max` is exceeded in the window. The count goes up
 * before the work is done, so requests sent at the same moment cannot slip through together.
 */
export async function hitLimit(db: Db, key: string, max: number, windowMs = WINDOW_MS): Promise<void> {
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  const count = await db.value<number>(
    `INSERT INTO login_attempts (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start > ? THEN count + 1 ELSE 1 END,
       window_start = CASE WHEN window_start > ? THEN window_start ELSE excluded.window_start END
     RETURNING count`,
    key,
    nowIso(),
    cutoff,
    cutoff,
  );
  if ((count ?? 0) > max) throw new AppError("rate_limited", "Too many attempts. Try again later.");
}

/** Checked when the address is unknown, so that an answer takes equally long either way. */
const NO_USER_HASH = "pbkdf2-sha256$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** Per address and place, per address (distributed guessing) and per place (one password, many addresses). */
const LOGIN_LIMITS = { pair: 8, email: 50, ip: 100 };

/** Verifies credentials; guessing is limited per address and per place. */
export async function authenticate(db: Db, email: string, password: string, ip = "unknown"): Promise<UserRow> {
  const address = email.trim().toLowerCase();
  const pair = `${address}|${ip}`;
  await hitLimit(db, `ip:${ip}`, LOGIN_LIMITS.ip);
  await hitLimit(db, `email:${address}`, LOGIN_LIMITS.email);
  await hitLimit(db, pair, LOGIN_LIMITS.pair);

  const user = await findUserByEmail(db, address);
  const ok = await verifyPassword(password.slice(0, 200), user?.password_hash ?? NO_USER_HASH);
  if (!ok || !user) throw new AppError("unauthorized", "Invalid email or password.");
  await db.batch([
    { sql: "DELETE FROM login_attempts WHERE key IN (?, ?)", params: [pair, `email:${address}`] },
    { sql: "UPDATE login_attempts SET count = max(count - 1, 0) WHERE key = ?", params: [`ip:${ip}`] },
    { sql: "UPDATE users SET last_login_at = ? WHERE id = ?", params: [nowIso(), user.id] },
    // Expired sign-ins, codes and counters are cleared whenever someone signs in.
    ...purgeExpired(),
  ]);
  return user;
}

function purgeExpired() {
  const now = nowIso();
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  return [
    { sql: "DELETE FROM sessions WHERE expires_at < ?", params: [now] },
    { sql: "DELETE FROM login_attempts WHERE window_start < ?", params: [dayAgo] },
    { sql: "DELETE FROM oauth_codes WHERE expires_at < ?", params: [dayAgo] },
    { sql: "DELETE FROM oauth_tokens WHERE expires_at < ?", params: [dayAgo] },
    { sql: "DELETE FROM password_resets WHERE expires_at < ?", params: [dayAgo] },
  ];
}

/** Changes the password and signs out every other device (`keepToken` is the current sign-in). */
export async function changePassword(db: Db, userId: string, current: string, next: string, keepToken?: string | null) {
  const user = await getUser(db, userId);
  assertNotDemo(user?.email);
  await hitLimit(db, `password:${userId}`, 10);
  if (!user || !(await verifyPassword(current.slice(0, 200), user.password_hash))) {
    throw new AppError("validation", "Current password is incorrect.", { current: "Current password is incorrect." });
  }
  checkPassword(next, "next");
  await setPassword(db, userId, next, keepToken);
}

async function setPassword(db: Db, userId: string, password: string, keepToken?: string | null) {
  await db.batch([
    { sql: "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", params: [await hashPassword(password), nowIso(), userId] },
    { sql: "DELETE FROM sessions WHERE user_id = ? AND id != ?", params: [userId, keepToken ? await sha256Hex(keepToken) : ""] },
    { sql: "DELETE FROM password_resets WHERE user_id = ?", params: [userId] },
  ]);
}

export async function updateUserName(db: Db, userId: string, name: string): Promise<void> {
  if (!name.trim()) throw new AppError("validation", "Please enter your name.", { name: "Required" });
  await db.run("UPDATE users SET name = ?, updated_at = ? WHERE id = ?", name.trim().slice(0, 120), nowIso(), userId);
}

const RESET_MINUTES = 60;

/** A one-time token to choose a new password; null when nobody has that address (the caller must not tell). */
export async function requestPasswordReset(db: Db, email: string, ip = "unknown"): Promise<{ token: string; user: UserRow } | null> {
  const address = email.trim().toLowerCase();
  await hitLimit(db, `reset:${ip}`, 10, 60 * 60 * 1000);
  const user = await findUserByEmail(db, address);
  if (!user || isDemoAccount(user.email)) return null;
  await hitLimit(db, `reset:${address}`, 3, 60 * 60 * 1000);
  const token = randomToken(32);
  await db.run(
    "INSERT INTO password_resets (id, user_id, expires_at) VALUES (?, ?, ?)",
    await sha256Hex(token),
    user.id,
    new Date(Date.now() + RESET_MINUTES * 60_000).toISOString(),
  );
  return { token, user };
}

/** Whether a reset link still works, so its page can say so before anyone types a password. */
export async function resetLinkWorks(db: Db, token: string): Promise<boolean> {
  return !!(await db.value("SELECT 1 FROM password_resets WHERE id = ? AND expires_at > ?", await sha256Hex(token), new Date().toISOString()));
}

/** Sets a new password from a reset link; every device is signed out and the link stops working. */
export async function resetPassword(db: Db, token: string, password: string): Promise<UserRow> {
  checkPassword(password);
  const id = await sha256Hex(token);
  const row = await db.first<{ user_id: string; expires_at: string }>("SELECT user_id, expires_at FROM password_resets WHERE id = ?", id);
  if (!row || Date.parse(row.expires_at) < Date.now()) throw new AppError("validation", "This link has expired. Request a new one.");
  const claimed = await db.run("DELETE FROM password_resets WHERE id = ?", id);
  if (!claimed.changes) throw new AppError("validation", "This link has expired. Request a new one.");
  await setPassword(db, row.user_id, password);
  return (await getUser(db, row.user_id))!;
}

// ---------------------------------------------------------------- sessions

export async function createSession(db: Db, userId: string, meta: { ip?: string; userAgent?: string } = {}) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000).toISOString();
  await db.run(
    "INSERT INTO sessions (id, user_id, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?)",
    await sha256Hex(token),
    userId,
    expires,
    meta.ip ?? null,
    meta.userAgent?.slice(0, 300) ?? null,
  );
  return { token, expires };
}

export async function getSessionUser(db: Db, token: string): Promise<UserRow | null> {
  if (!token) return null;
  const id = await sha256Hex(token);
  const row = await db.first<UserRow & { expires_at: string }>(
    `SELECT users.*, sessions.expires_at FROM sessions
     JOIN users ON users.id = sessions.user_id WHERE sessions.id = ?`,
    id,
  );
  if (!row) return null;
  if (Date.parse(row.expires_at) < Date.now()) {
    await db.run("DELETE FROM sessions WHERE id = ?", id);
    return null;
  }
  // Sliding expiry: extend sessions that are past half their lifetime.
  if (Date.parse(row.expires_at) - Date.now() < (SESSION_TTL_DAYS / 2) * 86_400_000) {
    const expires = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000).toISOString();
    await db.run("UPDATE sessions SET expires_at = ? WHERE id = ?", expires, id);
  }
  return row;
}

export async function deleteSession(db: Db, token: string) {
  await db.run("DELETE FROM sessions WHERE id = ?", await sha256Hex(token));
}

// ------------------------------------------------------- tenants & members

export async function listMemberships(db: Db, userId: string): Promise<Membership[]> {
  const rows = await db.all<TenantRow & { role: string }>(
    `SELECT tenants.*, memberships.role FROM memberships
     JOIN tenants ON tenants.id = memberships.tenant_id
     WHERE memberships.user_id = ? AND tenants.status = 'active'
     ORDER BY tenants.name`,
    userId,
  );
  return rows.map(({ role, ...tenant }) => ({ tenant, role: isRole(role) ? role : "viewer" }));
}

/** Companies the operator of this installation has paused; nobody can open them for now. */
export async function listPausedCompanies(db: Db, userId: string): Promise<{ id: string; slug: string; name: string }[]> {
  return db.all("SELECT t.id, t.slug, t.name FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? AND t.status != 'active' ORDER BY t.name", userId);
}

export async function getMembership(db: Db, userId: string, slug: string): Promise<Membership | null> {
  const row = await db.first<TenantRow & { role: string }>(
    `SELECT tenants.*, memberships.role FROM memberships
     JOIN tenants ON tenants.id = memberships.tenant_id
     WHERE memberships.user_id = ? AND tenants.slug = ? AND tenants.status = 'active'`,
    userId,
    slug,
  );
  if (!row) return null;
  const { role, ...tenant } = row;
  return { tenant, role: isRole(role) ? role : "viewer" };
}

export async function getTenantById(db: Db, id: string): Promise<TenantRow | null> {
  return db.first<TenantRow>("SELECT * FROM tenants WHERE id = ?", id);
}

export async function getTenantBySlug(db: Db, slug: string): Promise<TenantRow | null> {
  return db.first<TenantRow>("SELECT * FROM tenants WHERE slug = ?", slug);
}

export async function insertTenant(
  db: Db,
  input: { slug: string; name: string; locale: string; ownerId: string; allocation: DatabaseAllocation },
): Promise<TenantRow> {
  const error = validateSlug(input.slug);
  if (error) throw new AppError("validation", error, { slug: error });
  if (await getTenantBySlug(db, input.slug)) {
    throw new AppError("conflict", "This company address is already taken.", { slug: "Already taken" });
  }
  const id = uuid();
  await db.batch([
    {
      sql: `INSERT INTO tenants (id, slug, name, locale, db_strategy, db_binding, d1_database_id, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        id,
        input.slug,
        input.name,
        input.locale,
        input.allocation.db_strategy,
        input.allocation.db_binding,
        input.allocation.d1_database_id,
        input.ownerId,
      ],
    },
    { sql: "INSERT INTO memberships (user_id, tenant_id, role) VALUES (?, ?, 'owner')", params: [input.ownerId, id] },
  ]);
  return (await getTenantById(db, id))!;
}

export async function renameTenant(db: Db, tenantId: string, name: string) {
  await db.run("UPDATE tenants SET name = ?, updated_at = ? WHERE id = ?", name, nowIso(), tenantId);
}

export interface MemberRow {
  user_id: string;
  email: string;
  name: string;
  role: Role;
  last_login_at: string | null;
  created_at: string;
}

export async function listMembers(db: Db, tenantId: string): Promise<MemberRow[]> {
  return db.all<MemberRow>(
    `SELECT users.id AS user_id, users.email, users.name, memberships.role, users.last_login_at, memberships.created_at
     FROM memberships JOIN users ON users.id = memberships.user_id
     WHERE memberships.tenant_id = ? ORDER BY users.name`,
    tenantId,
  );
}

export async function setMemberRole(db: Db, tenantId: string, userId: string, role: Role) {
  if (role !== "owner") {
    const owners = await db.value<number>(
      "SELECT COUNT(*) FROM memberships WHERE tenant_id = ? AND role = 'owner' AND user_id != ?",
      tenantId,
      userId,
    );
    const current = await db.value<string>(
      "SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?",
      tenantId,
      userId,
    );
    if (current === "owner" && !owners) throw new AppError("validation", "A company needs at least one owner.");
  }
  await db.run("UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?", role, tenantId, userId);
}

export async function removeMember(db: Db, tenantId: string, userId: string) {
  const role = await db.value<string>(
    "SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?",
    tenantId,
    userId,
  );
  if (role === "owner") {
    const owners = await db.value<number>(
      "SELECT COUNT(*) FROM memberships WHERE tenant_id = ? AND role = 'owner'",
      tenantId,
    );
    if ((owners ?? 0) <= 1) throw new AppError("validation", "The last owner cannot be removed.");
  }
  await db.batch([
    { sql: "DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?", params: [tenantId, userId] },
    { sql: "UPDATE api_keys SET revoked_at = ? WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL", params: [nowIso(), tenantId, userId] },
    {
      sql: "UPDATE oauth_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND grant_id IN (SELECT id FROM oauth_grants WHERE tenant_id = ? AND user_id = ?)",
      params: [nowIso(), tenantId, userId],
    },
    { sql: "UPDATE oauth_grants SET revoked_at = ? WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL", params: [nowIso(), tenantId, userId] },
  ]);
}

/**
 * Invites someone by email. The person joins by opening the link and signing in with that
 * address, also when they already have an account: nobody is added without saying yes, and
 * an account somebody else registered under the address gains nothing.
 */
export async function inviteMember(db: Db, input: { tenantId: string; email: string; role: Role; invitedBy: string }): Promise<{ token: string }> {
  const email = input.email.trim().toLowerCase();
  const member = await db.value<number>(
    "SELECT 1 FROM memberships JOIN users ON users.id = memberships.user_id WHERE memberships.tenant_id = ? AND users.email = ?",
    input.tenantId,
    email,
  );
  if (member) throw new AppError("conflict", "{email} already belongs to this company.", { email: "Already a member" }, { email });
  const token = randomToken(24);
  await db.batch([
    // A new invitation replaces an open one to the same address.
    { sql: "DELETE FROM invitations WHERE tenant_id = ? AND email = ? AND accepted_at IS NULL", params: [input.tenantId, email] },
    {
      sql: `INSERT INTO invitations (id, tenant_id, email, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [uuid(), input.tenantId, email, input.role, await sha256Hex(token), input.invitedBy, new Date(Date.now() + 14 * 86_400_000).toISOString()],
    },
  ]);
  return { token };
}

export interface InvitationInfo {
  id: string;
  email: string;
  role: Role;
  tenant: TenantRow;
}

/** The open invitation behind a link, or null when it expired, was used or was withdrawn. */
export async function findInvitation(db: Db, token: string): Promise<InvitationInfo | null> {
  if (!token) return null;
  const inv = await db.first<{ id: string; tenant_id: string; email: string; role: string; expires_at: string; accepted_at: string | null }>(
    "SELECT * FROM invitations WHERE token_hash = ?",
    await sha256Hex(token),
  );
  if (!inv || inv.accepted_at || Date.parse(inv.expires_at) < Date.now()) return null;
  const tenant = await getTenantById(db, inv.tenant_id);
  if (!tenant || tenant.status !== "active") return null;
  return { id: inv.id, email: inv.email, role: isRole(inv.role) ? inv.role : "viewer", tenant };
}

/** Joins the inviting company. The link only works for the address it was sent to. */
export async function acceptInvitation(db: Db, token: string, user: Pick<UserRow, "id" | "email">): Promise<TenantRow | null> {
  const inv = await findInvitation(db, token);
  if (!inv) return null;
  if (inv.email.toLowerCase() !== user.email.toLowerCase()) {
    throw new AppError("forbidden", "This invitation is for {email}. Sign in with that address to accept it.", undefined, { email: inv.email });
  }
  await db.batch([
    { sql: "INSERT INTO memberships (user_id, tenant_id, role) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", params: [user.id, inv.tenant.id, inv.role] },
    { sql: "UPDATE invitations SET accepted_at = ? WHERE id = ?", params: [nowIso(), inv.id] },
  ]);
  return inv.tenant;
}

export async function withdrawInvitation(db: Db, tenantId: string, id: string): Promise<{ email: string } | null> {
  const inv = await db.first<{ email: string }>("SELECT email FROM invitations WHERE id = ? AND tenant_id = ? AND accepted_at IS NULL", id, tenantId);
  if (inv) await db.run("DELETE FROM invitations WHERE id = ?", id);
  return inv;
}

export async function listInvitations(db: Db, tenantId: string) {
  return db.all<{ id: string; email: string; role: string; expires_at: string; created_at: string }>(
    "SELECT id, email, role, expires_at, created_at FROM invitations WHERE tenant_id = ? AND accepted_at IS NULL ORDER BY created_at DESC",
    tenantId,
  );
}

// ---------------------------------------------------------------- API keys

export const API_KEY_PREFIX = "bz_";

export async function createApiKey(
  db: Db,
  input: { tenantId: string; userId: string; userRole: Role; name: string; scope: "read" | "write"; role?: Role; expiresAt?: string | null },
): Promise<{ key: string; record: ApiKeyRow }> {
  const secret = randomToken(30);
  const key = `${API_KEY_PREFIX}${secret}`;
  const id = uuid();
  const role = minRole(input.role ?? input.userRole, input.userRole);
  await db.run(
    `INSERT INTO api_keys (id, tenant_id, user_id, name, prefix, key_hash, scope, role, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.tenantId,
    input.userId,
    input.name.trim() || "API key",
    key.slice(0, 10),
    await sha256Hex(key),
    input.scope,
    role,
    input.expiresAt ?? null,
  );
  const record = (await db.first<ApiKeyRow>("SELECT * FROM api_keys WHERE id = ?", id))!;
  return { key, record };
}

export async function listApiKeys(db: Db, tenantId: string) {
  return db.all<ApiKeyRow & { user_name: string }>(
    `SELECT api_keys.*, users.name AS user_name FROM api_keys
     JOIN users ON users.id = api_keys.user_id
     WHERE api_keys.tenant_id = ? ORDER BY api_keys.created_at DESC`,
    tenantId,
  );
}

export async function revokeApiKey(db: Db, tenantId: string, id: string) {
  await db.run("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND tenant_id = ?", nowIso(), id, tenantId);
}

export interface VerifiedApiKey {
  key: ApiKeyRow;
  tenant: TenantRow;
  user: UserRow;
  role: Role;
}

export async function verifyApiKey(db: Db, raw: string): Promise<VerifiedApiKey | null> {
  if (!raw.startsWith(API_KEY_PREFIX)) return null;
  const key = await db.first<ApiKeyRow>("SELECT * FROM api_keys WHERE key_hash = ?", await sha256Hex(raw));
  if (!key || key.revoked_at) return null;
  if (key.expires_at && Date.parse(key.expires_at) < Date.now()) return null;
  const [tenant, user] = await Promise.all([getTenantById(db, key.tenant_id), getUser(db, key.user_id)]);
  if (!tenant || tenant.status !== "active" || !user) return null;
  const membership = await db.value<string>(
    "SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?",
    tenant.id,
    user.id,
  );
  if (!membership || !isRole(membership)) return null;
  // Never exceed the creator's current role.
  const role = minRole(isRole(key.role) ? key.role : "viewer", membership);
  if (!key.last_used_at || Date.now() - Date.parse(key.last_used_at) > 60_000) {
    await db.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", nowIso(), key.id);
  }
  return { key, tenant, user, role };
}
