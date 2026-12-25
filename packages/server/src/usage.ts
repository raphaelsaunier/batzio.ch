import * as workers from "cloudflare:workers";
import type { Db } from "./db/db";

/**
 * What each company uses, counted per day in the control database: how many
 * requests from where, how much of the assistant, how many mails. Numbers only,
 * never what they were about.
 */
export type UsageMetric =
  | `requests_${"ui" | "app" | "api" | "mcp" | "agent" | "email" | "system"}`
  | "agent_replies"
  | "agent_tokens_in"
  | "agent_tokens_out"
  | "mail_out"
  | "mail_in";

/** A page load makes several requests; they are written together. */
const COLLECT_MS = 1500;
const pending = new Map<string, number>();
let collectingSince = 0;

const today = () => new Date().toISOString().slice(0, 10);

/** Runs after the answer has been sent (Workers), or right away where there is no such thing. */
export function later(work: () => Promise<unknown>): void {
  const task = work().catch((error) => console.error("background task failed", error));
  try {
    (workers as { waitUntil?: (p: Promise<unknown>) => void }).waitUntil?.(task);
  } catch {
    // Outside a request there is nothing to extend; the task still runs.
  }
}

export function recordUsage(control: Db | undefined, tenantId: string, amounts: Partial<Record<UsageMetric, number>>): void {
  if (!control) return;
  for (const [metric, value] of Object.entries(amounts)) {
    if (!value) continue;
    const key = `${tenantId}|${today()}|${metric}`;
    pending.set(key, (pending.get(key) ?? 0) + Math.round(value));
  }
  // A request that was cut off never flushes: after a while the next one takes over.
  if (!pending.size || Date.now() - collectingSince < COLLECT_MS * 4) return;
  collectingSince = Date.now();
  later(async () => {
    await new Promise((resolve) => setTimeout(resolve, COLLECT_MS));
    await flushUsage(control);
  });
}

/** Writes what was counted so far. */
export async function flushUsage(control: Db): Promise<void> {
  collectingSince = 0;
  const counted = [...pending];
  pending.clear();
  if (!counted.length) return;
  try {
    await control.batch(
      counted.map(([key, value]) => ({
        // A company deleted in the meantime is not counted any more.
        sql: `INSERT INTO tenant_usage (tenant_id, day, metric, value) SELECT id, ?, ?, ? FROM tenants WHERE id = ?
              ON CONFLICT (tenant_id, day, metric) DO UPDATE SET value = value + excluded.value`,
        params: [key.split("|")[1], key.split("|")[2], value, key.split("|")[0]],
      })),
    );
  } catch (error) {
    for (const [key, value] of counted) pending.set(key, (pending.get(key) ?? 0) + value);
    throw error;
  }
}
