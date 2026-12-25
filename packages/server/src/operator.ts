import { addDays, today } from "@batzio/core/format";
import type { TenantRow, UserRow } from "./control";
import { isDemoAccount } from "./demo";
import { freeSlotCount, openTenantDb, tenantSlotBindings, type DbEnv } from "./db/connections";
import type { Db } from "./db/db";
import { latestMigrationId } from "./db/migrate";
import { tenantMigrations } from "./db/migrations/tenant";
import { AppError } from "./errors";
import { later } from "./usage";

/**
 * The operator's view of an installation: which companies exist, who runs them
 * and how much they use. Operators see counts and sizes, never a company's
 * records; to look inside, they need an invitation like everybody else.
 * Made with `pnpm operator add <email>`.
 */
export function isOperator(user: UserRow | null | undefined): boolean {
  return !!user && user.is_superadmin === 1 && !isDemoAccount(user.email);
}

export function assertOperator(user: UserRow): void {
  if (!isOperator(user)) throw new AppError("forbidden", "Only operators of this installation can do this.");
}

export interface TenantStats {
  contacts: number;
  invoices: number;
  bills: number;
  entries: number;
  bank_lines: number;
  employees: number;
  files: number;
  /** Bytes of stored files. */
  file_bytes: number;
  /** Bytes of the company's database, where the platform reports it. */
  db_bytes: number | null;
  /** When someone last changed something. */
  last_change: string | null;
  /** The last upgrade the database took; missing on counts from before this was kept. */
  schema?: number;
  /** Why the company's database could not be opened, for operators to act on. */
  error?: string;
}

export interface TenantOverview {
  id: string;
  slug: string;
  name: string;
  status: "active" | "suspended";
  created_at: string;
  owner_name: string | null;
  owner_email: string | null;
  members: number;
  last_day: string | null;
  requests: number;
  agent_replies: number;
  agent_tokens: number;
  mails: number;
  stats: TenantStats | null;
  stats_at: string | null;
}

const PERIOD_DAYS = 30;
/** Counts older than this are read again when someone looks. */
const STATS_MAX_AGE_MS = 6 * 3_600_000;

/** Whether a company's database still waits for an upgrade. Opening it is all it takes. */
export const isOutdated = (t: Pick<TenantOverview, "stats">) => (t.stats?.schema ?? 0) < latestMigrationId(tenantMigrations);

const OVERVIEW_SQL = `
  SELECT t.id, t.slug, t.name, t.status, t.created_at, o.name AS owner_name, o.email AS owner_email,
         (SELECT COUNT(*) FROM memberships m WHERE m.tenant_id = t.id) AS members,
         u.last_day, COALESCE(u.requests, 0) AS requests, COALESCE(u.agent_replies, 0) AS agent_replies,
         COALESCE(u.agent_tokens, 0) AS agent_tokens, COALESCE(u.mails, 0) AS mails,
         s.stats, s.taken_at AS stats_at
  FROM tenants t
  LEFT JOIN users o ON o.id = (SELECT user_id FROM memberships m WHERE m.tenant_id = t.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1)
  LEFT JOIN (
    SELECT tenant_id, MAX(CASE WHEN metric LIKE 'requests%' THEN day END) AS last_day,
           SUM(CASE WHEN day > ? AND metric LIKE 'requests%' THEN value ELSE 0 END) AS requests,
           SUM(CASE WHEN day > ? AND metric = 'agent_replies' THEN value ELSE 0 END) AS agent_replies,
           SUM(CASE WHEN day > ? AND metric LIKE 'agent_tokens%' THEN value ELSE 0 END) AS agent_tokens,
           SUM(CASE WHEN day > ? AND metric LIKE 'mail%' THEN value ELSE 0 END) AS mails
    FROM tenant_usage GROUP BY tenant_id
  ) u ON u.tenant_id = t.id
  LEFT JOIN tenant_stats s ON s.tenant_id = t.id`;

type OverviewRow = Omit<TenantOverview, "stats"> & { stats: string | null };
const toOverview = (row: OverviewRow): TenantOverview => ({ ...row, stats: row.stats ? (JSON.parse(row.stats) as TenantStats) : null });

export async function listTenantOverviews(control: Db): Promise<TenantOverview[]> {
  const since = addDays(today(), -PERIOD_DAYS);
  return (await control.all<OverviewRow>(`${OVERVIEW_SQL} ORDER BY t.created_at DESC, t.id`, since, since, since, since)).map(toOverview);
}

export interface InstallationOverview {
  companies: number;
  /** Used within the last 30 days. */
  active: number;
  suspended: number;
  /** Databases that are not on the current version yet, without those never looked at or that cannot be opened. */
  outdated: number;
  users: number;
  /** Databases left for new companies; null when they are created on demand. */
  freeSlots: number | null;
  slots: number;
  bytes: number;
  requests: DayValue[];
  tokens: DayValue[];
}

export interface DayValue {
  day: string;
  value: number;
}

/** One value per day, days without use included. */
async function daily(control: Db, metricPattern: string, tenantId?: string): Promise<DayValue[]> {
  const from = addDays(today(), 1 - PERIOD_DAYS);
  const rows = await control.all<DayValue>(
    `SELECT day, SUM(value) AS value FROM tenant_usage WHERE metric LIKE ? AND day >= ? ${tenantId ? "AND tenant_id = ?" : ""} GROUP BY day`,
    metricPattern,
    from,
    ...(tenantId ? [tenantId] : []),
  );
  const byDay = new Map(rows.map((r) => [r.day, r.value]));
  return Array.from({ length: PERIOD_DAYS }, (_, i) => addDays(from, i)).map((day) => ({ day, value: byDay.get(day) ?? 0 }));
}

export async function installationOverview(env: DbEnv, control: Db, tenants: TenantOverview[]): Promise<InstallationOverview> {
  const since = addDays(today(), -PERIOD_DAYS);
  const [users, free, requests, tokens] = await Promise.all([
    control.value<number>("SELECT COUNT(*) FROM users"),
    freeSlotCount(env, control),
    daily(control, "requests%"),
    daily(control, "agent_tokens%"),
  ]);
  return {
    companies: tenants.length,
    active: tenants.filter((t) => t.last_day && t.last_day > since).length,
    suspended: tenants.filter((t) => t.status === "suspended").length,
    outdated: tenants.filter((t) => t.stats && !t.stats.error && isOutdated(t)).length,
    users: users ?? 0,
    freeSlots: env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_D1_TOKEN ? null : free,
    slots: tenantSlotBindings(env).length,
    bytes: tenants.reduce((sum, t) => sum + (t.stats?.file_bytes ?? 0) + (t.stats?.db_bytes ?? 0), 0),
    requests,
    tokens,
  };
}

/** Counts a company's records and measures its storage. Reads totals only. */
export async function refreshTenantStats(env: DbEnv, control: Db, tenant: TenantRow): Promise<TenantStats> {
  try {
    return await countTenant(env, control, tenant);
  } catch (error) {
    // Nobody at this company can work right now: say so instead of showing old counts as if all were well.
    const before = await control.value<string>("SELECT stats FROM tenant_stats WHERE tenant_id = ?", tenant.id);
    const stats = { ...(before ? JSON.parse(before) : {}), error: error instanceof Error ? error.message.slice(0, 300) : "Unknown error" } as TenantStats;
    await saveStats(control, tenant.id, stats);
    console.error(`stats of ${tenant.slug} failed`, error);
    return stats;
  }
}

async function saveStats(control: Db, tenantId: string, stats: TenantStats): Promise<void> {
  await control.run(
    `INSERT INTO tenant_stats (tenant_id, stats, taken_at) VALUES (?, ?, ?)
     ON CONFLICT (tenant_id) DO UPDATE SET stats = excluded.stats, taken_at = excluded.taken_at`,
    tenantId,
    JSON.stringify(stats),
    new Date().toISOString(),
  );
}

async function countTenant(env: DbEnv, control: Db, tenant: TenantRow): Promise<TenantStats> {
  const db = await openTenantDb(env, tenant);
  const counted = await db.first<Omit<TenantStats, "db_bytes">>(
    `SELECT (SELECT COUNT(*) FROM contacts WHERE archived_at IS NULL) AS contacts,
            (SELECT COUNT(*) FROM documents WHERE kind = 'invoice') AS invoices,
            (SELECT COUNT(*) FROM bills) AS bills,
            (SELECT COUNT(*) FROM journal_entries) AS entries,
            (SELECT COUNT(*) FROM bank_transactions) AS bank_lines,
            (SELECT COUNT(*) FROM employees WHERE is_active = 1) AS employees,
            (SELECT COUNT(*) FROM files) AS files,
            (SELECT COALESCE(SUM(size), 0) FROM files) AS file_bytes,
            (SELECT at FROM audit_log ORDER BY id DESC LIMIT 1) AS last_change,
            (SELECT MAX(id) FROM _migrations) AS schema`,
  );
  const stats: TenantStats = { ...counted!, db_bytes: await db.size() };
  await saveStats(control, tenant.id, stats);
  return stats;
}

/**
 * Reads old counts again in the background, a few companies at a time; the next
 * look shows them. Counting opens the database, which upgrades it, so companies
 * nobody has used since the last deploy get there too; they come first.
 */
export function refreshStaleStats(env: DbEnv, control: Db, tenants: TenantOverview[], max = 10): number {
  const limit = new Date(Date.now() - STATS_MAX_AGE_MS).toISOString();
  const stale = tenants
    .filter((t) => !t.stats_at || t.stats_at < limit || (isOutdated(t) && !t.stats?.error))
    .sort((a, b) => Number(isOutdated(b)) - Number(isOutdated(a)) || (a.stats_at ?? "").localeCompare(b.stats_at ?? ""));
  if (stale.length) {
    later(async () => {
      for (const t of stale.slice(0, max)) {
        const tenant = await control.first<TenantRow>("SELECT * FROM tenants WHERE id = ?", t.id);
        if (tenant) await refreshTenantStats(env, control, tenant);
      }
    });
  }
  return stale.length;
}

export interface TenantDetail {
  overview: TenantOverview;
  database: string;
  members: { id: string; name: string; email: string; role: string; last_login_at: string | null; joined_at: string }[];
  api_keys: number;
  connected_apps: number;
  open_invitations: number;
  requests: DayValue[];
  tokens: DayValue[];
  /** Requests of the last 30 days by where they came from. */
  sources: { source: string; value: number }[];
  log: OperatorLogRow[];
}

export interface OperatorLogRow {
  id: number;
  at: string;
  user_email: string;
  action: string;
  tenant_id: string | null;
  tenant_name: string | null;
  detail: string | null;
}

export async function tenantDetail(env: DbEnv, control: Db, id: string): Promise<TenantDetail | null> {
  const tenant = await control.first<TenantRow>("SELECT * FROM tenants WHERE id = ?", id);
  if (!tenant) return null;
  const known = await control.first<{ stats: string; taken_at: string }>("SELECT stats, taken_at FROM tenant_stats WHERE tenant_id = ?", id);
  if (!known || known.taken_at < new Date(Date.now() - STATS_MAX_AGE_MS).toISOString() || isOutdated({ stats: JSON.parse(known.stats) })) {
    await refreshTenantStats(env, control, tenant);
  }
  const since = addDays(today(), -PERIOD_DAYS);
  const now = new Date().toISOString();
  const [row, members, counts, requests, tokens, sources, log] = await Promise.all([
    control.first<OverviewRow>(`${OVERVIEW_SQL} WHERE t.id = ?`, since, since, since, since, id),
    control.all<TenantDetail["members"][number]>(
      `SELECT u.id, u.name, u.email, m.role, u.last_login_at, m.created_at AS joined_at FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.name`,
      id,
    ),
    control.first<{ api_keys: number; connected_apps: number; open_invitations: number }>(
      `SELECT (SELECT COUNT(*) FROM api_keys WHERE tenant_id = ?1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?2)) AS api_keys,
              (SELECT COUNT(*) FROM oauth_grants WHERE tenant_id = ?1 AND revoked_at IS NULL) AS connected_apps,
              (SELECT COUNT(*) FROM invitations WHERE tenant_id = ?1 AND accepted_at IS NULL AND expires_at > ?2) AS open_invitations`,
      id,
      now,
    ),
    daily(control, "requests%", id),
    daily(control, "agent_tokens%", id),
    control.all<{ source: string; value: number }>(
      "SELECT substr(metric, 10) AS source, SUM(value) AS value FROM tenant_usage WHERE tenant_id = ? AND day > ? AND metric LIKE 'requests%' GROUP BY metric ORDER BY value DESC",
      id,
      since,
    ),
    operatorLog(control, id),
  ]);
  return {
    overview: toOverview(row!),
    database: tenant.db_binding ?? tenant.d1_database_id ?? "–",
    members,
    api_keys: counts?.api_keys ?? 0,
    connected_apps: counts?.connected_apps ?? 0,
    open_invitations: counts?.open_invitations ?? 0,
    requests,
    tokens,
    sources,
    log,
  };
}

export async function operatorLog(control: Db, tenantId?: string, limit = 50): Promise<OperatorLogRow[]> {
  return control.all<OperatorLogRow>(
    `SELECT id, at, user_email, action, tenant_id, tenant_name, detail FROM operator_log ${tenantId ? "WHERE tenant_id = ?" : ""} ORDER BY id DESC LIMIT ?`,
    ...(tenantId ? [tenantId] : []),
    limit,
  );
}

/**
 * Pauses a company (nobody can open it, no key or mail gets in) or opens it
 * again. Its data stays as it is.
 */
export async function setTenantStatus(
  control: Db,
  operator: UserRow,
  id: string,
  status: "active" | "suspended",
  opts: { reason?: string | null; ip?: string | null } = {},
): Promise<void> {
  assertOperator(operator);
  const tenant = await control.first<TenantRow>("SELECT * FROM tenants WHERE id = ?", id);
  if (!tenant) throw new AppError("not_found", "Company not found.");
  if (tenant.status === status) return;
  await control.batch([
    { sql: "UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?", params: [status, new Date().toISOString(), id] },
    {
      sql: "INSERT INTO operator_log (user_id, user_email, action, tenant_id, tenant_name, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
      params: [operator.id, operator.email, status === "suspended" ? "suspend" : "reactivate", id, tenant.name, opts.reason?.trim().slice(0, 300) || null, opts.ip ?? null],
    },
  ]);
}
