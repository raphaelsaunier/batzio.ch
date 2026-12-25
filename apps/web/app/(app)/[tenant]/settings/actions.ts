"use server";

import { revalidatePath } from "next/cache";
import type { Row } from "@batzio/server/resources/types";
import {
  changeMemberRole,
  inviteToCompany,
  issueApiKey,
  removeCompanyMember,
  renewInboxAddress,
  revokeCompanyApiKey,
  revokeOauthConnection,
  saveSequence,
  saveSettingsGroup,
  setCompanyLogo,
  withdrawCompanyInvitation,
  type SettingsGroup,
} from "@batzio/server/admin";
import { AppError } from "@batzio/server/errors";
import { importStep, type ImportProgress } from "@batzio/server/importer";
import { compareReport, importJournalFile, type ReportCheck, type UploadedTable } from "@batzio/server/importer-file";
import { failed } from "@/lib/server/action";
import { getT } from "@/lib/i18n/server";
import { requestMeta, tenantCtx } from "@/lib/server/session";
import type { ActionResponse } from "../actions";

export async function saveSettingsAction(tenant: string, group: SettingsGroup, values: Row): Promise<ActionResponse> {
  try {
    await saveSettingsGroup(await tenantCtx(tenant), group, values);
    revalidatePath(`/${tenant}`, "layout");
    return { ok: true, message: (await getT())("Settings saved.") };
  } catch (e) {
    return failed(e);
  }
}

/** Uses an uploaded image as the logo on every document, or removes it (`null`). */
export async function setLogoAction(tenant: string, fileId: number | null): Promise<ActionResponse> {
  try {
    await setCompanyLogo(await tenantCtx(tenant), fileId);
    revalidatePath(`/${tenant}`, "layout");
    const t = await getT();
    return { ok: true, message: fileId ? t("Logo saved.") : t("Logo removed.") };
  } catch (e) {
    return failed(e);
  }
}

export async function saveSequenceAction(tenant: string, key: string, format: string, nextValue: number): Promise<ActionResponse> {
  try {
    const nr = await saveSequence(await tenantCtx(tenant), key, format, nextValue);
    revalidatePath(`/${tenant}/settings`);
    return { ok: true, message: (await getT())("Next number: {nr}", { nr }) };
  } catch (e) {
    return failed(e);
  }
}

export async function inviteMemberAction(tenant: string, email: string, role: string): Promise<ActionResponse & { link?: string }> {
  try {
    const r = await inviteToCompany(await tenantCtx(tenant), email, role, (await requestMeta()).origin ?? undefined);
    revalidatePath(`/${tenant}/settings/users`);
    const t = await getT();
    return { ok: true, message: r.sent ? t("Invitation sent to {email}.", { email }) : t("Invitation created. Share the link with your colleague."), link: `/signup?invite=${r.token}` };
  } catch (e) {
    return failed(e);
  }
}

export async function withdrawInvitationAction(tenant: string, id: string): Promise<ActionResponse> {
  try {
    await withdrawCompanyInvitation(await tenantCtx(tenant), id);
    revalidatePath(`/${tenant}/settings/users`);
    return { ok: true, message: (await getT())("Invitation withdrawn.") };
  } catch (e) {
    return failed(e);
  }
}

export async function setRoleAction(tenant: string, userId: string, role: string): Promise<ActionResponse> {
  try {
    await changeMemberRole(await tenantCtx(tenant), userId, role);
    revalidatePath(`/${tenant}/settings/users`);
    return { ok: true, message: (await getT())("Role updated.") };
  } catch (e) {
    return failed(e);
  }
}

export async function removeMemberAction(tenant: string, userId: string): Promise<ActionResponse> {
  try {
    await removeCompanyMember(await tenantCtx(tenant), userId);
    revalidatePath(`/${tenant}/settings/users`);
    return { ok: true, message: (await getT())("Member removed.") };
  } catch (e) {
    return failed(e);
  }
}

export async function createApiKeyAction(tenant: string, name: string, scope: "read" | "write", role: string): Promise<ActionResponse & { key?: string }> {
  try {
    const { key } = await issueApiKey(await tenantCtx(tenant), name, scope, role);
    revalidatePath(`/${tenant}/settings/api`);
    return { ok: true, message: (await getT())("API key created. Copy it now — it will not be shown again."), key };
  } catch (e) {
    return failed(e);
  }
}

export async function revokeOauthAction(tenant: string, id: string): Promise<ActionResponse> {
  try {
    await revokeOauthConnection(await tenantCtx(tenant), id);
    revalidatePath(`/${tenant}/settings/api`);
    return { ok: true, message: (await getT())("Disconnected.") };
  } catch (e) {
    return failed(e);
  }
}

export async function revokeApiKeyAction(tenant: string, id: string): Promise<ActionResponse> {
  try {
    await revokeCompanyApiKey(await tenantCtx(tenant), id);
    revalidatePath(`/${tenant}/settings/api`);
    return { ok: true, message: (await getT())("API key revoked.") };
  } catch (e) {
    return failed(e);
  }
}

/** Issues a new secret inbox address; the old one stops working immediately. */
export async function rotateInboxAction(tenant: string): Promise<ActionResponse & { address?: string | null }> {
  try {
    const address = await renewInboxAddress(await tenantCtx(tenant));
    revalidatePath(`/${tenant}/settings`);
    return { ok: true, message: (await getT())("New address ready. The old one no longer works."), address };
  } catch (e) {
    return failed(e);
  }
}

/** One step of moving in from other software; the client repeats it until the import is done. */
export async function importStepAction(
  tenant: string,
  input: { token?: string; baseUrl?: string; restart?: boolean },
): Promise<{ ok: true; progress: ImportProgress } | { ok: false; error: string }> {
  try {
    const progress = await importStep(await tenantCtx(tenant), input.token ? { baseUrl: (input.baseUrl ?? "").trim(), token: input.token.trim() } : null, { restart: input.restart });
    if (progress.phase === "done") revalidatePath(`/${tenant}`, "layout");
    return { ok: true, progress };
  } catch (e) {
    return failed(e);
  }
}

const upload = async (file: FormDataEntryValue | null): Promise<UploadedTable | null> =>
  file instanceof File && file.size ? { name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) } : null;

/** Reads journal files; `importStepAction` without a token then books them step by step. */
export async function importJournalAction(tenant: string, form: FormData): Promise<{ ok: true; progress: ImportProgress } | { ok: false; error: string }> {
  try {
    const journals = (await Promise.all(form.getAll("journal").map(upload))).filter((f) => f !== null);
    return { ok: true, progress: await importJournalFile(await tenantCtx(tenant), journals, await upload(form.get("chart"))) };
  } catch (e) {
    return failed(e);
  }
}

/** Compares a report exported from the previous software with the books here. */
export async function compareReportAction(tenant: string, form: FormData): Promise<{ ok: true; check: ReportCheck } | { ok: false; error: string }> {
  try {
    const file = await upload(form.get("report"));
    if (!file) throw new AppError("validation", "Choose the report file.");
    return { ok: true, check: await compareReport(await tenantCtx(tenant), file, String(form.get("date") || "") || undefined) };
  } catch (e) {
    return failed(e);
  }
}
