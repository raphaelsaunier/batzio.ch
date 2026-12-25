import { audit } from "./audit";
import { uuid } from "./auth/crypto";
import { contentDisposition, safeFileName } from "./disposition";
import { fileFingerprint, flagDuplicates } from "./duplicates";
import { can, type Area } from "@batzio/core/permissions";
import { assertCan, canCtx, type Ctx } from "./ctx";
import type { Row } from "./resources/types";
import { AppError } from "./errors";

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export interface FileRow {
  id: number;
  name: string;
  mime_type: string | null;
  size: number;
  storage_key: string;
  ref_type: string | null;
  ref_id: number | null;
  /** Content fingerprint: the same file always has the same one. */
  sha256: string | null;
  created_at: string;
}

function bucket(ctx: Ctx) {
  if (!ctx.files) throw new AppError("internal", "File storage (R2 binding FILES) is not configured.");
  return ctx.files;
}

/** Stores an upload in R2 under a tenant-scoped key and records it. */
export async function storeFile(
  ctx: Ctx,
  file: { name: string; type: string; bytes: ArrayBuffer },
  ref?: { type?: string | null; id?: number | null; description?: string | null },
): Promise<FileRow> {
  if (file.bytes.byteLength > MAX_FILE_BYTES) throw new AppError("validation", "Files must be smaller than 25 MB.");
  const safeName = safeFileName(file.name);
  const key = `${ctx.tenant.id}/${uuid()}/${safeName}`;
  const sha256 = await fileFingerprint(file.bytes);
  await bucket(ctx).put(key, file.bytes, { httpMetadata: { contentType: file.type || "application/octet-stream" } });
  const res = await ctx.db.run(
    `INSERT INTO files (name, mime_type, size, storage_key, ref_type, ref_id, description, sha256, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    safeName,
    file.type || null,
    file.bytes.byteLength,
    key,
    ref?.type ?? null,
    ref?.id ?? null,
    ref?.description ?? null,
    sha256,
    ctx.actor.name,
    ctx.actor.name,
  );
  await audit(ctx, { action: "upload", resource: "files", resourceId: res.lastRowId, summary: `Uploaded ${safeName}` });
  const row = (await ctx.db.first<FileRow>("SELECT * FROM files WHERE id = ?", res.lastRowId))!;
  await flagDuplicates(ctx, "files", row as unknown as Row);
  return row;
}

/** What a file is attached to decides who may open it: a payslip stays with those who may see payroll. */
const FILE_AREAS: Partial<Record<Area, string[]>> = {
  payroll: ["employees", "payslips", "absences"],
  banking: ["bank_accounts", "bank_transactions", "outgoing_payments"],
  accounting: ["journal_entries", "accounts", "business_years", "vat_periods", "assets"],
  purchases: ["bills", "expenses", "purchase_orders"],
  sales: ["documents", "invoices", "quotes", "orders", "deliveries", "credit_notes", "reminders"],
  projects: ["projects", "timesheets", "tasks"],
  contacts: ["contacts"],
  inventory: ["items"],
};

const hiddenRefTypes = (ctx: Ctx) => (Object.entries(FILE_AREAS) as [Area, string[]][]).filter(([area]) => !can(ctx.role, area, "read")).flatMap(([, types]) => types);

export function canOpenFile(ctx: Ctx, file: { ref_type?: unknown }): boolean {
  return canCtx(ctx, "files", "read") && (!file.ref_type || !hiddenRefTypes(ctx).includes(String(file.ref_type)));
}

/** The same rule as a condition for lists of files. */
export function visibleFilesSql(ctx: Ctx): string | null {
  const hidden = hiddenRefTypes(ctx);
  return hidden.length ? `(ref_type IS NULL OR ref_type NOT IN (${hidden.map((t) => `'${t}'`).join(", ")}))` : null;
}

/** Types a browser may show in place. Anything else could run scripts with the viewer's sign-in and is only offered as a download. */
const SHOWN_INLINE = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);

export async function fileResponse(ctx: Ctx, id: number, inline = true): Promise<Response> {
  assertCan(ctx, "files", "read");
  const row = await ctx.db.first<FileRow>("SELECT * FROM files WHERE id = ?", id);
  if (!row || !canOpenFile(ctx, row)) throw new AppError("not_found", "File not found.");
  if (!row.storage_key.startsWith(`${ctx.tenant.id}/`)) throw new AppError("forbidden", "File belongs to another company.");
  const object = await bucket(ctx).get(row.storage_key);
  if (!object) throw new AppError("not_found", "File content is missing from storage.");
  const type = (row.mime_type ?? object.httpMetadata?.contentType ?? "").split(";")[0].trim().toLowerCase();
  const shown = SHOWN_INLINE.has(type);
  return new Response(object.body, {
    headers: {
      "Content-Type": shown ? type : "application/octet-stream",
      "Content-Disposition": contentDisposition(row.name, inline && shown),
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      // Browsers refuse to show a PDF inside a sandbox; images need nothing but themselves.
      ...(type === "application/pdf" ? {} : { "Content-Security-Policy": "default-src 'none'; sandbox" }),
    },
  });
}

export async function deleteStoredObject(ctx: Ctx, key: string): Promise<void> {
  if (ctx.files && key.startsWith(`${ctx.tenant.id}/`)) await ctx.files.delete(key);
}

/** Loads a stored file's metadata and bytes (tenant-checked). */
export async function readFile(ctx: Ctx, id: number): Promise<{ row: FileRow & { anthropic_file_id?: string | null; sha256?: string | null }; bytes: Uint8Array }> {
  const row = await ctx.db.first<FileRow & { anthropic_file_id: string | null; sha256: string | null }>("SELECT * FROM files WHERE id = ?", id);
  if (!row || !canOpenFile(ctx, row)) throw new AppError("not_found", "File not found.");
  if (!row.storage_key.startsWith(`${ctx.tenant.id}/`)) throw new AppError("forbidden", "File belongs to another company.");
  const object = await bucket(ctx).get(row.storage_key);
  if (!object) throw new AppError("not_found", "File content is missing from storage.");
  return { row, bytes: new Uint8Array(await object.arrayBuffer()) };
}

/** Links a file to a record (e.g. a scanned bill to its bill). */
export async function attachFile(ctx: Ctx, fileId: number, refType: string, refId: number): Promise<void> {
  await ctx.db.run("UPDATE files SET ref_type = ?, ref_id = ?, updated_at = ?, updated_by = ? WHERE id = ?", refType, refId, new Date().toISOString(), ctx.actor.name, fileId);
}

/**
 * Why a file must be kept: a receipt of a booked bill or expense, or an attachment of
 * a record that can no longer change (an issued invoice, a posted entry). Swiss law
 * (Art. 958f CO) keeps business records and their vouchers for ten years.
 */
export async function retentionReason(ctx: Ctx, file: Pick<FileRow, "id" | "ref_type" | "ref_id">): Promise<string | null> {
  const voucher = await ctx.db.first<{ nr: string | null }>(
    `SELECT nr FROM bills WHERE file_id = ? AND status != 'draft'
     UNION ALL SELECT nr FROM expenses WHERE file_id = ? AND status = 'booked'
     UNION ALL SELECT ref_nr AS nr FROM journal_entries WHERE file_id = ? AND is_locked = 1
     LIMIT 1`,
    file.id,
    file.id,
    file.id,
  );
  if (voucher) return "This file is the receipt of a booked record and is kept for ten years (Art. 958f CO).";
  if (file.ref_type && file.ref_id) {
    const { getResource } = await import("./resources/registry");
    const { findRecord } = await import("./crud");
    const res = getResource(file.ref_type);
    const record = res ? await findRecord(ctx, res, Number(file.ref_id), false) : null;
    if (res && record && res.hooks?.lockReason?.(record)) return "This file belongs to a record that can no longer change and is kept for ten years (Art. 958f CO).";
  }
  return null;
}

