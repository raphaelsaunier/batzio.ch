import { isRole, type Role } from "@batzio/core/permissions";
import { createT, isLocale, N_, type TFunction } from "@batzio/i18n";
import { MESSAGES } from "@batzio/i18n/messages";
import { audit } from "./audit";
import { createApiKey, inviteMember, removeMember, renameTenant, revokeApiKey, setMemberRole, withdrawInvitation } from "./control";
import { revokeOauthGrant } from "./oauth";
import { assertCan, assertSignedIn, type Ctx } from "./ctx";
import { assertNotDemo } from "./demo";
import { inboxAddress, rotateInboxToken } from "./email/inbound";
import { canSendEmail, sendMail } from "./email/outbound";
import { attachFile, readFile } from "./files";
import { getEnv, installationOrigin } from "./env";
import { AppError } from "./errors";
import { renderNumber } from "./numbering";
import { translateField } from "./resources/client";
import { f, LANGUAGE_OPTIONS, opt } from "./resources/fields";
import type { FieldDef, Row } from "./resources/types";
import { documentTextPreview, getSettings, saveSettings, type DocumentTexts } from "./settings";

/**
 * Company administration shared by the web settings screens and the native
 * apps: settings forms, number formats, team members, API keys, inbox address.
 */

export const SETTINGS_GROUPS = ["company", "accounting", "texts"] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

export const COMPANY_FIELDS: FieldDef[] = [
  f.string("name", "Company name", { span: 4 }),
  f.string("legal_form", "Legal form", { span: 2, placeholder: "AG, GmbH, Sàrl…" }),
  f.string("street", "Street", { span: 4 }),
  f.string("house_number", "No.", { span: 2 }),
  f.string("postcode", "Postcode", { span: 2 }),
  f.string("city", "City", { span: 2 }),
  f.string("country_code", "Country", { span: 2, maxLength: 2 }),
  f.phone("phone", "Phone", { span: 2 }),
  f.email("email", "Email", { span: 2 }),
  f.string("website", "Website", { span: 2 }),
  f.string("vat_number", "UID / VAT number", { span: 3, placeholder: "CHE-123.456.789 MWST" }),
  f.string("commercial_register", "Commercial register no.", { span: 3 }),
  f.enum("language", "Default document language", LANGUAGE_OPTIONS, { span: 3 }),
  f.color("accent_color", "Accent colour", { span: 3 }),
  f.text("document_footer", "Page footer", {
    span: 6,
    placeholder: "Muster GmbH · Bahnhofstrasse 1 · 8000 Zürich   |   UID CHE-123.456.789 MWST   |   IBAN CH93 0076 2011 6238 5295 7",
    description: "Two lines at most, at the bottom of every page. Leave empty to print company, address, UID and IBAN.",
  }),
];

export const TEXT_LABELS: Record<keyof DocumentTexts, string> = {
  quote_header: N_("Quote: intro"),
  quote_footer: N_("Quote: closing"),
  order_header: N_("Order confirmation: intro"),
  invoice_header: N_("Invoice: intro"),
  invoice_footer: N_("Invoice: closing"),
  credit_note_header: N_("Credit note: intro"),
  delivery_header: N_("Delivery note: intro"),
  reminder_header: N_("Reminder: intro"),
};

export const ACCOUNTING_FIELDS: FieldDef[] = [
  f.boolean("vat_registered", "Registered for VAT", { span: 2 }),
  f.enum("vat_method", "VAT method", [opt("effective", "Effective method"), opt("net_tax_rate", "Net tax rate method")], { span: 2 }),
  f.enum("vat_period", "VAT period", [opt("quarterly", "Quarterly"), opt("semiannual", "Semi-annual"), opt("monthly", "Monthly"), opt("annual", "Annual")], { span: 2 }),
  f.enum("vat_accounting_type", "VAT is due", [opt("agreed", "When invoiced (agreed consideration)"), opt("collected", "When paid (collected consideration)")], { span: 2 }),
  f.decimal("vat_net_tax_rate_1", "Net tax rate 1 (%)", { span: 2, description: "Only for the net tax rate method, as approved by the tax administration" }),
  f.decimal("vat_net_tax_rate_2", "Net tax rate 2 (%)", { span: 2 }),
  f.string("vat_activity_id_1", "Activity code 1", { span: 2, maxLength: 5, description: "5 characters, from the ESTV portal" }),
  f.string("vat_activity_id_2", "Activity code 2", { span: 2, maxLength: 5 }),
  f.enum("chf_rounding", "Rounding", [opt("0.05", "5 Rappen (0.05)"), opt("0.01", "1 Rappen (0.01)")], { span: 2 }),
  f.int("default_payment_days", "Payment terms", { span: 2, description: "Days" }),
  f.int("quote_validity_days", "Quote validity (days)", { span: 2 }),
  f.int("reminder_days", "Reminder payment period (days)", { span: 2 }),
];

/** The three settings forms, translated, with the current values. */
export async function settingsForms(ctx: Ctx, t: TFunction) {
  const [company, accounting, texts] = await Promise.all([getSettings(ctx, "company"), getSettings(ctx, "accounting"), getSettings(ctx, "texts")]);
  const lang = company.language;
  const textFields = (Object.keys(TEXT_LABELS) as (keyof DocumentTexts)[])
    .map((k) => translateField(f.text(k, TEXT_LABELS[k], { span: 3 }), t))
    .map((x) => ({ ...x, description: t("Default: “{text}…” (in each document’s language)", { text: documentTextPreview(lang, x.name) }) }));
  return {
    company: { fields: COMPANY_FIELDS.map((x) => translateField(x, t)), values: company as unknown as Row },
    accounting: { fields: ACCOUNTING_FIELDS.map((x) => translateField(x, t)), values: { ...accounting, chf_rounding: String(accounting.chf_rounding) } as unknown as Row },
    texts: { fields: textFields, values: texts as unknown as Row },
  };
}

export async function saveSettingsGroup(ctx: Ctx, group: SettingsGroup, values: Row): Promise<void> {
  if (!SETTINGS_GROUPS.includes(group)) throw new AppError("validation", "Unknown settings group.");
  assertCan(ctx, "settings", "write");
  const clean: Row = {};
  for (const [k, v] of Object.entries(values)) clean[k] = typeof v === "string" ? v.trim() : v;
  if (group === "accounting") {
    for (const k of ["chf_rounding", "default_payment_days", "quote_validity_days", "reminder_days"]) if (k in clean) clean[k] = Number(clean[k]);
    for (const k of ["vat_net_tax_rate_1", "vat_net_tax_rate_2"]) if (k in clean) clean[k] = clean[k] === null || clean[k] === "" ? null : Number(clean[k]);
    if (Array.isArray(clean.reminder_fees)) clean.reminder_fees = (clean.reminder_fees as unknown[]).map(Number);
    if ("vat_registered" in clean) clean.vat_registered = clean.vat_registered === true || clean.vat_registered === "true";
  }
  await saveSettings(ctx, group, clean as never);
  if (group === "company" && typeof clean.name === "string" && clean.name) await renameTenant(ctx.control, ctx.tenant.id, clean.name);
  await audit(ctx, { action: "update_settings", resource: "settings", resourceId: group, summary: `Updated ${group} settings`, changes: clean });
}

/** Puts an uploaded PNG or JPEG on every document as the logo, or removes it (`null`). */
export async function setCompanyLogo(ctx: Ctx, fileId: number | null): Promise<void> {
  assertCan(ctx, "settings", "write");
  if (fileId === null) {
    await saveSettings(ctx, "company", { logo_file_id: null });
    await audit(ctx, { action: "update_settings", resource: "settings", resourceId: "company", summary: "Logo removed", changes: { logo_file_id: null } });
    return;
  }
  const { row } = await readFile(ctx, fileId);
  if (!/^image\/(png|jpe?g)$/.test(row.mime_type ?? "")) throw new AppError("validation", "The logo must be a PNG or JPEG image.");
  await attachFile(ctx, row.id, "settings", 0);
  await saveSettings(ctx, "company", { logo_file_id: row.id });
  await audit(ctx, { action: "update_settings", resource: "settings", resourceId: "company", summary: `Logo set to ${row.name}`, changes: { logo_file_id: row.id } });
}

/** Sets a document number format; returns the next number it will produce. */
export async function saveSequence(ctx: Ctx, key: string, format: string, nextValue: number): Promise<string> {
  assertCan(ctx, "settings", "write");
  if (!/\{#+\}/.test(format)) throw new AppError("validation", "The format needs a counter such as {####}.");
  if (!Number.isInteger(nextValue) || nextValue < 1) throw new AppError("validation", "The next number must be a positive integer.");
  await ctx.db.run(
    `INSERT INTO sequences (key, format, next_value, reset, last_year) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET format = excluded.format, next_value = excluded.next_value, reset = excluded.reset`,
    key,
    format,
    nextValue,
    /\{YY(YY)?\}/.test(format) ? "yearly" : "never",
    new Date().getUTCFullYear(),
  );
  await audit(ctx, { action: "update_sequence", resource: "sequences", resourceId: key, summary: `Number format for ${key}: ${format}` });
  return renderNumber(format, nextValue);
}

/** Owners are only changed by owners: an administrator can neither appoint, demote nor remove one. */
async function assertMayChange(ctx: Ctx, userId: string): Promise<void> {
  if (ctx.role === "owner") return;
  const role = await ctx.control.value<string>("SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?", ctx.tenant.id, userId);
  if (role === "owner" || userId === ctx.user?.id) throw new AppError("forbidden", "Only owners can change this role.");
}

/** Creates an invitation and mails its link when this installation can send email. */
export async function inviteToCompany(ctx: Ctx, email: string, role: string, origin?: string): Promise<{ token: string; sent: boolean }> {
  assertCan(ctx, "users", "write");
  assertNotDemo(ctx.user?.email);
  if (!isRole(role)) throw new AppError("validation", "Unknown role.");
  if (role === "owner" && ctx.role !== "owner") throw new AppError("forbidden", "Only owners can invite owners.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError("validation", "Enter a valid email.", { email: "Invalid" });
  const { token } = await inviteMember(ctx.control, { tenantId: ctx.tenant.id, email, role, invitedBy: ctx.user?.id ?? ctx.actor.id ?? "system" });
  await audit(ctx, { action: "invite_member", resource: "users", summary: `Invited ${email} as ${role}` });
  const sent = await sendInvitation(ctx, email, token, origin).catch((error) => {
    console.error("invitation mail failed", error);
    return false;
  });
  return { token, sent };
}

async function sendInvitation(ctx: Ctx, email: string, token: string, origin?: string): Promise<boolean> {
  const base = installationOrigin(origin);
  if (!base || !canSendEmail()) return false;
  const company = await getSettings(ctx, "company");
  const t = createT(MESSAGES[isLocale(company.language) ? company.language : "en"]);
  const vars = { name: ctx.user?.name ?? ctx.tenant.name, company: ctx.tenant.name };
  await sendMail(ctx, {
    to: email,
    subject: t("{name} invited you to {company} on Batzio", vars),
    text: [t("{name} invited you to work on {company} in Batzio.", vars), t("Accept the invitation (valid for 14 days):"), `${base}/signup?invite=${token}`].join("\n\n"),
  });
  return true;
}

export async function withdrawCompanyInvitation(ctx: Ctx, id: string): Promise<void> {
  assertCan(ctx, "users", "write");
  const inv = await withdrawInvitation(ctx.control, ctx.tenant.id, id);
  if (!inv) throw new AppError("not_found", "This invitation no longer exists.");
  await audit(ctx, { action: "withdraw_invitation", resource: "users", summary: `Invitation for ${inv.email} withdrawn` });
}

export async function changeMemberRole(ctx: Ctx, userId: string, role: string): Promise<void> {
  assertCan(ctx, "users", "write");
  if (!isRole(role)) throw new AppError("validation", "Unknown role.");
  assertNotDemo(ctx.user?.email);
  if (role === "owner" && ctx.role !== "owner") throw new AppError("forbidden", "Only owners can change this role.");
  await assertMayChange(ctx, userId);
  await setMemberRole(ctx.control, ctx.tenant.id, userId, role as Role);
  await audit(ctx, { action: "change_role", resource: "users", resourceId: userId, summary: `Role changed to ${role}` });
}

export async function removeCompanyMember(ctx: Ctx, userId: string): Promise<void> {
  assertCan(ctx, "users", "write");
  assertNotDemo(ctx.user?.email);
  await assertMayChange(ctx, userId);
  await removeMember(ctx.control, ctx.tenant.id, userId);
  await audit(ctx, { action: "remove_member", resource: "users", resourceId: userId, summary: "Member removed" });
}

export async function issueApiKey(ctx: Ctx, name: string, scope: "read" | "write", role: string) {
  assertCan(ctx, "settings", "read");
  assertSignedIn(ctx);
  assertNotDemo(ctx.user?.email);
  if (!isRole(role)) throw new AppError("validation", "Unknown role.");
  const issued = await createApiKey(ctx.control, {
    tenantId: ctx.tenant.id,
    userId: ctx.user!.id,
    userRole: ctx.role,
    name: name || "API key",
    scope,
    role: role as Role,
  });
  await audit(ctx, { action: "create_api_key", resource: "api_keys", resourceId: issued.record.id, summary: `API key “${issued.record.name}” (${scope}, ${issued.record.role}) created` });
  return issued;
}

export async function revokeOauthConnection(ctx: Ctx, id: string): Promise<void> {
  assertCan(ctx, "settings", "read");
  const owner = await ctx.control.value<string>("SELECT user_id FROM oauth_grants WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL", id, ctx.tenant.id);
  if (!owner) throw new AppError("not_found", "Connection not found.");
  if (owner !== ctx.user?.id && ctx.role !== "owner" && ctx.role !== "admin") throw new AppError("forbidden", "You can only disconnect your own connections.");
  await revokeOauthGrant(ctx.control, ctx.tenant.id, id);
  await audit(ctx, { action: "revoke_oauth", resource: "oauth_grants", resourceId: id, summary: "Assistant disconnected" });
}

export async function revokeCompanyApiKey(ctx: Ctx, id: string): Promise<void> {
  assertCan(ctx, "settings", "read");
  const owner = await ctx.control.value<string>("SELECT user_id FROM api_keys WHERE id = ? AND tenant_id = ?", id, ctx.tenant.id);
  if (!owner) throw new AppError("not_found", "API key not found.");
  if (owner !== ctx.user?.id && ctx.role !== "owner" && ctx.role !== "admin") throw new AppError("forbidden", "You can only revoke your own keys.");
  await revokeApiKey(ctx.control, ctx.tenant.id, id);
  await audit(ctx, { action: "revoke_api_key", resource: "api_keys", resourceId: id, summary: "API key revoked" });
}

/** Issues a new secret inbox address; the old one stops working immediately. */
export async function renewInboxAddress(ctx: Ctx): Promise<string | null> {
  assertCan(ctx, "settings", "write");
  assertSignedIn(ctx);
  assertNotDemo(ctx.user?.email);
  const token = await rotateInboxToken(ctx.control, ctx.tenant.id);
  await audit(ctx, { action: "update", resource: "settings", summary: "Inbox address renewed" });
  return inboxAddress({ slug: ctx.tenant.slug, inbox_token: token }, getEnv().EMAIL_DOMAIN);
}
