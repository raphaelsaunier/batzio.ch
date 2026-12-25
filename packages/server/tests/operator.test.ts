import { beforeAll, describe, expect, it } from "vitest";
import { createApiKey, createSession, createUser, findUserByEmail, listMemberships, listPausedCompanies, type UserRow } from "../src/control";
import { Db } from "../src/db/db";
import { openControlDb } from "../src/db/connections";
import { latestMigrationId } from "../src/db/migrate";
import { tenantMigrations } from "../src/db/migrations/tenant";
import { handleApiRequest } from "../src/http";
import { installationOverview, isOperator, listTenantOverviews, operatorLog, refreshStaleStats, setTenantStatus, tenantDetail } from "../src/operator";
import { signUp } from "../src/tenants";
import { flushUsage, recordUsage } from "../src/usage";
import { MemoryBucket } from "./helpers/memory-bucket";
import { SqliteD1 } from "./helpers/sqlite-d1";
import { env } from "./helpers/workers-env";

let control: Db;
let boss: UserRow;
const company = (name: string) => ({ name, language: "de" as const });
const account = (name: string) => ({ name, email: `${name.toLowerCase()}@example.com`, password: "a long password", locale: "de" });

beforeAll(async () => {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, { DB: new SqliteD1(), TENANT_DB_001: new SqliteD1(), TENANT_DB_002: new SqliteD1(), TENANT_DB_003: new SqliteD1(), TENANT_DB_004: new SqliteD1(), TENANT_DB_005: new SqliteD1(), FILES: new MemoryBucket() });
  control = await openControlDb(env as never);
  await createUser(control, { name: "Operator", email: "op@example.com", password: "a long password", locale: "en" });
  await control.run("UPDATE users SET is_superadmin = 1 WHERE email = 'op@example.com'");
  boss = (await findUserByEmail(control, "op@example.com"))!;
});

describe("operators", () => {
  it("are made on purpose, never by signing up, and never the demo account", async () => {
    const { user } = await signUp(env as never, control, { ...account("Anna"), company: company("Erste AG") });
    expect(isOperator(user)).toBe(false);
    expect(isOperator(boss)).toBe(true);
    Object.assign(env, { APP_URL: "https://batzio.example", DEMO_LOGIN_EMAIL: "OP@example.com" });
    expect(isOperator(boss)).toBe(false);
    delete env.APP_URL;
    await expect(setTenantStatus(control, user, "x", "suspended")).rejects.toThrow(/Only operators/);
  });

  it("see who uses how much, as counts", async () => {
    const { tenant } = await signUp(env as never, control, { ...account("Berta"), company: company("Fleissig AG") });
    const other = await signUp(env as never, control, { ...account("Carl"), company: company("Ruhig GmbH") });
    recordUsage(control, tenant.id, { requests_ui: 1 });
    recordUsage(control, tenant.id, { requests_ui: 1, agent_replies: 1, agent_tokens_in: 1200, agent_tokens_out: 300 });
    recordUsage(control, tenant.id, { requests_api: 1, mail_out: 2 });
    recordUsage(control, "gone", { requests_api: 5 });
    await flushUsage(control);
    await control.run("INSERT INTO tenant_usage (tenant_id, day, metric, value) VALUES (?, '2020-01-01', 'requests_ui', 99)", other.tenant.id);

    const list = await listTenantOverviews(control);
    expect(list.find((t) => t.id === tenant.id)).toMatchObject({ requests: 3, agent_replies: 1, agent_tokens: 1500, mails: 2, members: 1, owner_email: "berta@example.com" });
    expect(list.find((t) => t.id === other.tenant.id)).toMatchObject({ requests: 0, last_day: "2020-01-01" });
    const overview = await installationOverview(env as never, control, list);
    expect(overview).toMatchObject({ companies: 3, active: 1, suspended: 0, users: 4, freeSlots: 2, slots: 5 });
    expect(overview.requests).toHaveLength(30);
    expect(overview.requests.at(-1)?.value).toBe(3);

    const detail = (await tenantDetail(env as never, control, tenant.id))!;
    expect(detail.overview.stats).toMatchObject({ invoices: 0, files: 0, file_bytes: 0 });
    expect(detail.sources).toEqual([
      { source: "ui", value: 2 },
      { source: "api", value: 1 },
    ]);
    expect(detail.members).toHaveLength(1);
    expect(JSON.stringify(detail)).not.toMatch(/password|key_hash|token_hash/);
    expect(await tenantDetail(env as never, control, "missing")).toBeNull();
  });

  it("bring companies nobody has opened since a deploy to the current version", async () => {
    const { tenant } = await signUp(env as never, control, { ...account("Emil"), company: company("Schlafend AG") });
    const latest = latestMigrationId(tenantMigrations);
    const find = async () => (await listTenantOverviews(control)).find((t) => t.id === tenant.id)!;
    // A new company has not been looked at, which does not make it out of date.
    expect((await installationOverview(env as never, control, [await find()])).outdated).toBe(0);
    await tenantDetail(env as never, control, tenant.id);
    expect((await find()).stats?.schema).toBe(latest);

    // As if counted just now, by the version before.
    await control.run("UPDATE tenant_stats SET stats = json_set(stats, '$.schema', ?), taken_at = ? WHERE tenant_id = ?", latest - 1, new Date().toISOString(), tenant.id);
    const before = await find();
    expect((await installationOverview(env as never, control, [before])).outdated).toBe(1);
    expect(refreshStaleStats(env as never, control, [before])).toBe(1);
    await expect.poll(async () => (await find()).stats?.schema).toBe(latest);
    expect((await installationOverview(env as never, control, [await find()])).outdated).toBe(0);
    expect(refreshStaleStats(env as never, control, [await find()])).toBe(0);
  });

  it("can pause a company: nobody and nothing gets in until it is opened again", async () => {
    const { user, tenant } = await signUp(env as never, control, { ...account("Dora"), company: company("Muster AG") });
    const { key } = await createApiKey(control, { tenantId: tenant.id, userId: user.id, userRole: "owner", name: "Till", scope: "write" });
    const session = await createSession(control, user.id, {});
    const call = async (token: string) => (await handleApiRequest(new Request(`https://x.test/api/v1/contacts?tenant=${tenant.slug}`, { headers: { Authorization: `Bearer ${token}` } })))!.status;
    expect([await call(key), await call(session.token)]).toEqual([200, 200]);

    await setTenantStatus(control, boss, tenant.id, "suspended", { reason: "Unpaid", ip: "1.2.3.4" });
    expect([await call(key), await call(session.token)]).toEqual([401, 403]);
    expect(await listMemberships(control, user.id)).toEqual([]);
    expect(await listPausedCompanies(control, user.id)).toEqual([{ id: tenant.id, slug: tenant.slug, name: "Muster AG" }]);

    await setTenantStatus(control, boss, tenant.id, "active");
    expect([await call(key), await call(session.token)]).toEqual([200, 200]);
    expect((await operatorLog(control, tenant.id)).map((r) => [r.action, r.user_email, r.detail])).toEqual([
      ["reactivate", "op@example.com", null],
      ["suspend", "op@example.com", "Unpaid"],
    ]);
  });
});
