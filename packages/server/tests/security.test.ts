import { zipSync, strToU8 } from "fflate";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inviteToCompany, changeMemberRole, issueApiKey, removeCompanyMember, renewInboxAddress } from "../src/admin";
import { dropFiles } from "../src/agent/inbox";
import { parseXlsx } from "../src/agent/tables";
import { findTool, needsConfirmation, runTool } from "../src/agent/toolkit";
import { compatRoutes, dispatchCompat, writeArea } from "../src/compat/index";
import { acceptInvitation, authenticate, changePassword, createSession, createUser, findUserByEmail, getSessionUser, getTenantBySlug, requestPasswordReset, resetLinkWorks, resetPassword } from "../src/control";
import { findRecord, listRecords } from "../src/crud";
import type { Ctx } from "../src/ctx";
import { fileResponse, storeFile } from "../src/files";
import { handleApiRequest } from "../src/http";
import { getResource } from "../src/resources/registry";
import { signUp } from "../src/tenants";
import { MemoryBucket } from "./helpers/memory-bucket";
import { SqliteD1 } from "./helpers/sqlite-d1";
import { makeCtx } from "./helpers/tenant";
import { env } from "./helpers/workers-env";

/** Each test replays something an attacker (or a curious colleague) could try. */

const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const as = (ctx: Ctx, role: Ctx["role"], more: Partial<Ctx> = {}): Ctx => ({ ...ctx, role, ...more });

describe("roles", () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await makeCtx();
  });

  it("refuses every write of the compatibility API to a viewer", async () => {
    const viewer = as(ctx, "viewer");
    const writes = compatRoutes().filter((r) => writeArea(r));
    expect(writes.length).toBeGreaterThan(150);
    const let_through: string[] = [];
    for (const route of writes) {
      const path = route.path.replace(/\{\w+\}/g, "1");
      const res = await dispatchCompat(async () => viewer, new Request(`https://batzio.test/api/compat${path}`, { method: route.method, headers: { "content-type": "application/json" }, body: route.method === "DELETE" ? undefined : "{}" }), path);
      if (res.status !== 403) let_through.push(`${route.method} ${route.path} ${res.status}`);
    }
    expect(let_through).toEqual([]);
  });

  it("imports nothing for a viewer who drops a file", async () => {
    await expect(dropFiles(as(ctx, "viewer"), [{ name: "kontakte.csv", type: "text/csv", bytes: enc("Firma;E-Mail\nEvil AG;a@evil.example\n") }])).rejects.toThrow();
    expect(await ctx.db.value("SELECT COUNT(*) FROM contacts WHERE name_1 = 'Evil AG'")).toBe(0);
  });

  it("keeps files with the records they belong to", async () => {
    const payslip = await storeFile(ctx, { name: "lohn.pdf", type: "application/pdf", bytes: enc("%PDF-1.4 salary") }, { type: "payslips", id: 1 });
    const bill = await storeFile(ctx, { name: "bill.pdf", type: "application/pdf", bytes: enc("%PDF-1.4 bill") }, { type: "bills", id: 1 });
    const member = as(ctx, "member");
    await expect(fileResponse(member, Number(payslip.id))).rejects.toThrow("not found");
    expect((await fileResponse(member, Number(bill.id))).status).toBe(200);
    const files = getResource("files")!;
    expect((await listRecords(member, files)).rows.map((r) => r.id)).not.toContain(payslip.id);
    expect((await listRecords(ctx, files)).rows.map((r) => r.id)).toContain(payslip.id);
    await expect(findRecord(member, files, Number(payslip.id))).resolves.toBeNull();
  });

  it("never lets a stored file run as a page", async () => {
    for (const [name, type] of [["x.html", "text/html"], ["x.svg", "image/svg+xml"], ["x.xml", "application/xhtml+xml"], ["x.pdf", "TEXT/HTML; charset=utf-8"]]) {
      const file = await storeFile(ctx, { name, type, bytes: enc(`<script>alert("${name}")</script>`) });
      const res = await fileResponse(ctx, Number(file.id));
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("refuses a spreadsheet that unpacks to gigabytes", () => {
    const bomb = zipSync({ "xl/workbook.xml": strToU8("<workbook/>"), "xl/worksheets/sheet1.xml": new Uint8Array(90 * 1024 * 1024) }, { level: 9 });
    expect(bomb.length).toBeLessThan(200_000);
    expect(() => parseXlsx(bomb)).toThrow("too large");
  });
});

describe("accounts and team", () => {
  let ctx: Ctx;
  const password = "correct horse battery";
  beforeEach(async () => {
    ctx = await makeCtx({ seed: true });
    const { control } = ctx;
    await control.run("INSERT INTO tenants (id, slug, name) VALUES ('t1', 'test', 'Test AG')");
    const owner = await createUser(control, { email: "owner@test.example", name: "Owner", password });
    await control.run("INSERT INTO memberships (user_id, tenant_id, role) VALUES (?, 't1', 'owner')", owner.id);
    ctx.user = { id: owner.id, name: owner.name, email: owner.email };
  });

  it("adds nobody who has not accepted, and only the person invited", async () => {
    const { control } = ctx;
    const guest = await createUser(control, { email: "guest@test.example", name: "Guest", password });
    const other = await createUser(control, { email: "other@test.example", name: "Other", password });
    const { token } = await inviteToCompany(ctx, "guest@test.example", "accountant");
    expect(await control.value("SELECT COUNT(*) FROM memberships")).toBe(1);
    await expect(acceptInvitation(control, token, other)).rejects.toThrow("guest@test.example");
    expect((await acceptInvitation(control, token, guest))?.slug).toBe("test");
    expect(await control.value("SELECT role FROM memberships WHERE user_id = ?", guest.id)).toBe("accountant");
    expect(await acceptInvitation(control, token, guest)).toBeNull();
    await expect(inviteToCompany(ctx, "guest@test.example", "owner")).rejects.toThrow("already belongs");
  });

  it("protects owners from administrators", async () => {
    const { control } = ctx;
    const admin = await createUser(control, { email: "admin@test.example", name: "Admin", password });
    await control.run("INSERT INTO memberships (user_id, tenant_id, role) VALUES (?, 't1', 'admin')", admin.id);
    const adminCtx = as(ctx, "admin", { user: { id: admin.id, name: "Admin", email: admin.email } });
    await expect(changeMemberRole(adminCtx, ctx.user!.id, "viewer")).rejects.toThrow("Only owners");
    await expect(removeCompanyMember(adminCtx, ctx.user!.id)).rejects.toThrow("Only owners");
    await expect(changeMemberRole(adminCtx, admin.id, "owner")).rejects.toThrow("Only owners");
  });

  it("does not let a key create keys, nor an assistant new inbox addresses", async () => {
    await expect(issueApiKey(as(ctx, "owner", { auth: "api_key" }), "Backdoor", "write", "owner")).rejects.toThrow("Sign in to Batzio yourself");
    await expect(renewInboxAddress(as(ctx, "owner", { auth: "oauth" }))).rejects.toThrow("Sign in to Batzio yourself");
    expect((await issueApiKey(ctx, "Mine", "read", "viewer")).key).toMatch(/^bz/);
  });

  it("limits password guessing, also when the guesses arrive together", async () => {
    const { control } = ctx;
    const guesses = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => authenticate(control, "owner@test.example", `guess number ${i}`, "203.0.113.7")));
    const reasons = guesses.map((g) => (g.status === "rejected" ? g.reason.code : "ok"));
    expect(reasons.filter((r) => r === "unauthorized").length).toBe(8);
    expect(reasons.filter((r) => r === "rate_limited").length).toBe(12);
    await expect(authenticate(control, "owner@test.example", password, "203.0.113.7")).rejects.toMatchObject({ code: "rate_limited" });
    // The owner, elsewhere, is not locked out.
    expect((await authenticate(control, "owner@test.example", password, "198.51.100.1")).email).toBe("owner@test.example");
  });

  it("signs out other devices when the password changes", async () => {
    const { control } = ctx;
    const [here, stolen] = [await createSession(control, ctx.user!.id), await createSession(control, ctx.user!.id)];
    await expect(changePassword(control, ctx.user!.id, "wrong password", "a new long password", here.token)).rejects.toThrow("incorrect");
    await changePassword(control, ctx.user!.id, password, "a new long password", here.token);
    expect(await getSessionUser(control, here.token)).toBeTruthy();
    expect(await getSessionUser(control, stolen.token)).toBeNull();
  });

  it("resets a password once, with a link nobody can guess", async () => {
    const { control } = ctx;
    const session = await createSession(control, ctx.user!.id);
    expect(await requestPasswordReset(control, "nobody@test.example")).toBeNull();
    const reset = (await requestPasswordReset(control, "OWNER@test.example"))!;
    expect(await control.value("SELECT COUNT(*) FROM password_resets WHERE id = ?", reset.token)).toBe(0);
    await expect(resetPassword(control, "made-up", "a new long password")).rejects.toThrow("expired");
    expect(await resetLinkWorks(control, "made-up")).toBe(false);
    expect(await resetLinkWorks(control, reset.token)).toBe(true);
    await resetPassword(control, reset.token, "a new long password");
    await expect(resetPassword(control, reset.token, "another long password")).rejects.toThrow("expired");
    expect(await resetLinkWorks(control, reset.token)).toBe(false);
    expect(await getSessionUser(control, session.token)).toBeNull();
    expect((await authenticate(control, "owner@test.example", "a new long password")).id).toBe(ctx.user!.id);
  });
});

describe("over HTTP", () => {
  const BASE = "https://batzio.test";
  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    handleApiRequest(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })) as Promise<Response>;
  let owner: Record<string, string>;
  beforeAll(async () => {
    Object.assign(env, { DB: new SqliteD1(), TENANT_DB_001: new SqliteD1(), TENANT_DB_002: new SqliteD1(), FILES: new MemoryBucket() });
    const res = await post("/api/v1/auth/signup", { name: "Anna", email: "anna@example.ch", password: "correct horse battery", company: "Muster GmbH" }, {});
    owner = { authorization: `Bearer ${(await res.json() as any).data.token}`, "x-tenant": "muster-gmbh" };
  });

  it("does not replay one person's answer to another", async () => {
    const made = await post("/api/v1/app/api-keys", { name: "Reader", scope: "read", role: "viewer" }, { ...owner, "idempotency-key": "same-key" });
    const key = ((await made.json()) as any).data.key as string;
    const contact = { type: "company", name_1: "Geheim AG" };
    expect((await post("/api/v1/contacts", contact, { ...owner, "idempotency-key": "k1" })).status).toBe(201);
    const replay = await post("/api/v1/contacts", contact, { authorization: `Bearer ${key}`, "idempotency-key": "k1" });
    expect(replay.status).toBe(403);
    expect(await replay.text()).not.toContain("Geheim");
    // The same person sending something else under a used key is told so.
    expect((await post("/api/v1/contacts", { type: "company", name_1: "Andere AG" }, { ...owner, "idempotency-key": "k1" })).status).toBeGreaterThanOrEqual(409);
  });

  it("keeps a sign-up correctable: a taken address leaves no account behind", async () => {
    const { openControlDb } = await import("../src/db/connections");
    const { getEnv } = await import("../src/env");
    const control = await openControlDb(getEnv());
    const input = { name: "Beat", email: "beat@example.ch", password: "correct horse battery", locale: "de", ip: "203.0.113.9" };
    await expect(signUp(getEnv(), control, { ...input, company: { name: "Muster GmbH", language: "de" } })).rejects.toThrow("already taken");
    expect(await findUserByEmail(control, input.email)).toBeNull();
    const { tenant } = await signUp(getEnv(), control, { ...input, company: { name: "Muster Zwei GmbH", language: "de" } });
    expect((await getTenantBySlug(control, "muster-zwei-gmbh"))?.id).toBe(tenant.id);
    // Both databases are taken now: refused without leaving an account without a company.
    await expect(signUp(getEnv(), control, { ...input, email: "carla@example.ch", company: { name: "Dritte GmbH", language: "de" } })).rejects.toThrow("right now");
    expect(await findUserByEmail(control, "carla@example.ch")).toBeNull();
  });

  it("asks a person before money can go somewhere else", async () => {
    const ctx = await makeCtx();
    const asks = (name: string, input: Record<string, unknown>) => needsConfirmation(findTool(name)!, input);
    expect(asks("update_record", { resource: "contacts", id: 1, data: { iban: "CH5604835012345678009" } })).toBe(true);
    expect(asks("update_record", { resource: "employees", id: 1, data: { iban: "CH5604835012345678009" } })).toBe(true);
    expect(asks("create_record", { resource: "bank_accounts", data: { name: "New" } })).toBe(true);
    expect(asks("export_payment_file", { bank_account_id: 1 })).toBe(true);
    expect(asks("update_record", { resource: "contacts", id: 1, data: { email: "a@b.ch" } })).toBe(false);

    const bill = (iban: string, nr: string) =>
      runTool(ctx, findTool("create_bill")!, { supplier: { name: "Lieferant AG" }, iban, vendor_invoice_number: nr, lines: [{ text: "Material", amount: 100 }], book: true }) as Promise<{ warning?: string }>;
    expect((await bill("CH9300762011623852957", "1")).warning).toBeUndefined();
    expect((await bill("CH93 0076 2011 6238 5295 7", "2")).warning).toBeUndefined();
    expect((await bill("CH5604835012345678009", "3")).warning).toMatch(/never used for this supplier/);
  });
});
