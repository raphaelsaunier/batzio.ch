"use server";

import { revalidatePath } from "next/cache";
import { getTenantById } from "@batzio/server/control";
import { getEnv } from "@batzio/server/env";
import { AppError } from "@batzio/server/errors";
import { refreshTenantStats, setTenantStatus } from "@batzio/server/operator";
import { getT } from "@/lib/i18n/server";
import { failed } from "@/lib/server/action";
import { getControl, requestMeta, requireOperator } from "@/lib/server/session";

export async function setTenantStatusAction(id: string, status: "active" | "suspended", reason?: string) {
  try {
    const operator = await requireOperator();
    if (status !== "active" && status !== "suspended") throw new AppError("validation", "Unknown status.");
    const [control, meta, t] = await Promise.all([getControl(), requestMeta(), getT()]);
    await setTenantStatus(control, operator, id, status, { reason, ip: meta.ip });
    revalidatePath("/admin");
    revalidatePath(`/admin/${id}`);
    return { ok: true as const, message: status === "suspended" ? t("The company is paused.") : t("The company is open again.") };
  } catch (e) {
    return failed(e);
  }
}

export async function refreshStatsAction(id: string) {
  try {
    await requireOperator();
    const [control, t] = await Promise.all([getControl(), getT()]);
    const tenant = await getTenantById(control, id);
    if (!tenant) throw new AppError("not_found", "Company not found.");
    await refreshTenantStats(getEnv(), control, tenant);
    revalidatePath(`/admin/${id}`);
    return { ok: true as const, message: t("Counted again.") };
  } catch (e) {
    return failed(e);
  }
}
