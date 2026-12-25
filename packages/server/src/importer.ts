import { today } from "@batzio/core/format";
import { msg, type Msg } from "@batzio/i18n";
import { SYSTEM_ACCOUNTS } from "@batzio/core/swiss/chart-of-accounts";
import { createRecord, deleteRecord, updateRecord } from "./crud";
import { assertCan, withProvenance, type Ctx } from "./ctx";
import type { Statement } from "./db/db";
import { AppError, toAppError } from "./errors";
import { storeFile } from "./files";
import { buildEntries, dropStale, finishEntries, groupRows, planYears, reconcile, stageRows, VAT_SPLIT, vatBook, type Boundary, type EntryNote, type SourceRow } from "./importer-ledger";
import { DEFAULT_SEQUENCES } from "./numbering";
import { getResource } from "./resources/registry";
import type { Row } from "./resources/types";
import { getSettings, saveSettings } from "./settings";
import { createWire, type Mapping } from "./compat/table";
import {
  activityMapping,
  addressMapping,
  contactMapping,
  countryMapping,
  groupMapping,
  noteMapping,
  relationMapping,
  salutationMapping,
  sectorMapping,
  taskMapping,
  titleMapping,
  unitMapping,
} from "./compat/v2-contacts";
import { documentInput, KINDS, resourceFor } from "./compat/v2-documents";
import { itemMapping } from "./compat/v2-items";
import { milestoneMapping, packageMapping, projectMapping, timesheetMapping } from "./compat/v2-projects";
import { purchaseOrderMapping } from "./compat/v3";
import { billInput, expenseInput } from "./compat/v4";
import { IMPORT_PHASES, PHASE_LABELS, type ImportPhase, type ImportProgress, type PhaseCount } from "./importer-phases";

/**
 * Moving in: copies a company out of other Swiss accounting software through
 * its REST API (the one Batzio's compatibility API speaks): master data,
 * documents with their payments, supplier bills, expenses, files and the whole
 * journal. It only ever reads from the source.
 *
 * Nothing is booked again. Documents take over the state they had, and the
 * bookings are built from the source's own journal (see importer-ledger.ts),
 * so that all reports come out the same; the last step proves it, account by
 * account and year by year.
 *
 * It runs in short steps the client repeats, so it fits any request time limit
 * and survives interruptions. Every source record is remembered in
 * `import_map`, so running it again only brings what is new or has changed.
 * The access token is never stored.
 */

export interface ImportSource {
  /** e.g. https://api.example.ch — the origin that serves /2.0, /3.0 and /4.0. */
  baseUrl: string;
  token: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

export { IMPORT_PHASES, PHASE_LABELS, type ImportPhase, type ImportProgress, type PhaseCount, type Reconciliation } from "./importer-phases";

const STATE_KEY = "import";
const PAGE = 100;
const JOURNAL_PAGE = 2000;
const MAX_ANSWER_BYTES = 30_000_000;

// ------------------------------------------------------------------ source

/** The address must be a public web server; a token is never sent anywhere unencrypted. */
export function sourceAddress(input: string): URL {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new AppError("validation", "Enter the address of your previous software’s API.");
  }
  const host = url.hostname.toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1";
  const isPrivate = /^[\d.]+$/.test(host) || host.startsWith("[") || !host.includes(".") || /\.(local|internal|localhost|lan|home|arpa)$/.test(host);
  if (url.username || url.password || !(local ? /^https?:$/.test(url.protocol) : url.protocol === "https:" && !isPrivate)) {
    throw new AppError("validation", "Enter the address of your previous software’s API.");
  }
  return url;
}

/** Reads from the source. There is no way to write: every request is a GET. */
class Source {
  constructor(private readonly s: ImportSource) {}

  private async request(path: string, query: Record<string, string | number>, accept: string): Promise<Response> {
    const url = new URL(`${this.s.baseUrl.replace(/\/+$/, "")}${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const doFetch = this.s.fetch ?? ((u: string, init?: RequestInit) => fetch(u, init));
    for (let attempt = 0; ; attempt++) {
      // Redirects are not followed: they could take the token to another server.
      const res = await doFetch(url.toString(), { method: "GET", redirect: "manual", headers: { Authorization: `Bearer ${this.s.token}`, Accept: accept } });
      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        const wait = Number(res.headers.get("retry-after") ?? res.headers.get("ratelimit-reset")) * 1000 || 500 * 2 ** attempt;
        await res.body?.cancel();
        await new Promise((r) => setTimeout(r, Math.min(wait, 20_000)));
        continue;
      }
      if (res.status === 401) throw new AppError("unauthorized", "Your previous software did not accept this access token.");
      if (res.status === 403) throw new AppError("forbidden", "The access token may not read {path}.", undefined, { path });
      if (!res.ok) throw new AppError(res.status === 404 ? "not_found" : "conflict", "Your previous software answered {status} for {path}.", undefined, { status: res.status, path });
      if (Number(res.headers.get("content-length") ?? 0) > MAX_ANSWER_BYTES) throw new AppError("validation", "The answer for {path} is too large.", undefined, { path });
      return res;
    }
  }

  async get<T = unknown>(path: string, query: Record<string, string | number> = {}): Promise<T> {
    return (await (await this.request(path, query, "application/json")).json()) as T;
  }

  /** A list that not every source offers; empty when it is not there. */
  async list(path: string, query: Record<string, string | number> = {}): Promise<Row[]> {
    try {
      return await this.get<Row[]>(path, query);
    } catch (error) {
      if (toAppError(error).code === "not_found") return [];
      throw error;
    }
  }

  /** A list that not every source or token offers; empty when it is not there. */
  async optional(path: string, query: Record<string, string | number> = {}): Promise<Row[]> {
    try {
      const rows = await this.get<unknown>(path, query);
      return Array.isArray(rows) ? (rows as Row[]) : [];
    } catch (error) {
      if (["not_found", "forbidden"].includes(toAppError(error).code)) return [];
      throw error;
    }
  }

  async download(path: string): Promise<{ bytes: ArrayBuffer; type: string }> {
    const res = await this.request(path, {}, "*/*");
    return { bytes: await res.arrayBuffer(), type: res.headers.get("content-type") ?? "" };
  }
}

// ------------------------------------------------------------------ id map

class IdMap {
  private cache = new Map<string, number | null>();
  constructor(private readonly ctx: Ctx) {}

  async get(kind: string, sourceId: unknown): Promise<number | null> {
    if (sourceId === null || sourceId === undefined || sourceId === "") return null;
    const key = `${kind}:${sourceId}`;
    if (!this.cache.has(key)) {
      const id = await this.ctx.db.value<number>("SELECT target_id FROM import_map WHERE kind = ? AND source_id = ?", kind, String(sourceId));
      this.cache.set(key, id ?? null);
    }
    return this.cache.get(key) ?? null;
  }

  async set(kind: string, sourceId: unknown, targetId: number) {
    if (sourceId === null || sourceId === undefined || sourceId === "") return;
    await this.ctx.db.run("INSERT OR REPLACE INTO import_map (kind, source_id, target_id) VALUES (?, ?, ?)", kind, String(sourceId), targetId);
    this.cache.set(`${kind}:${sourceId}`, targetId);
  }

  async all(kind: string): Promise<Map<string, number>> {
    const rows = await this.ctx.db.all<{ source_id: string; target_id: number }>("SELECT source_id, target_id FROM import_map WHERE kind = ?", kind);
    return new Map(rows.map((r) => [r.source_id, r.target_id]));
  }
}

/** Which kind of record a reference field points at. */
const REF_KINDS: Record<string, string> = {
  contact_id: "contact",
  contact_sub_id: "contact",
  supplier_id: "contact",
  contact_partner_id: "contact",
  main_contact_id: "contact",
  article_id: "item",
  unit_id: "unit",
  tax_id: "tax",
  tax_income_id: "tax",
  tax_expense_id: "tax",
  account_id: "account",
  expense_account_id: "account",
  booking_account_id: "account",
  debit_account_id: "account",
  credit_account_id: "account",
  tax_account_id: "account",
  country_id: "country",
  language_id: "language",
  currency_id: "currency",
  bank_account_id: "bank_account",
  salutation_id: "salutation",
  title_id: "title",
  titel_id: "title",
  project_id: "project",
  pr_project_id: "project",
  pr_package_id: "package",
  pr_milestone_id: "milestone",
  client_service_id: "activity",
  contact_group_ids: "group",
  contact_branch_ids: "sector",
};

/** Rewrites source ids to Batzio ids, everywhere in a wire object; source record ids are dropped. */
async function translate(map: IdMap, value: unknown, key = ""): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((v) => translate(map, v)));
  if (value && typeof value === "object") {
    const out: Row = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "id" || k === "uuid") continue;
      out[k] = await translate(map, v, k);
    }
    return out;
  }
  const kind = REF_KINDS[key];
  if (!kind || value === null || value === undefined || value === "") return value;
  if (kind === "group" || kind === "sector") {
    const ids = await Promise.all(String(value).split(",").map((s) => map.get(kind, s.trim())));
    return ids.filter(Boolean).join(",") || null;
  }
  return map.get(kind, value);
}

// ------------------------------------------------------------------ state

async function loadProgress(ctx: Ctx): Promise<ImportProgress | null> {
  const raw = await ctx.db.value<string>("SELECT value FROM settings WHERE key = ?", STATE_KEY);
  if (!raw) return null;
  const progress = JSON.parse(raw) as ImportProgress;
  return { ...progress, warnings: progress.warnings.map((w) => (typeof w === "string" ? [w] : w)) };
}

async function saveProgress(ctx: Ctx, p: ImportProgress) {
  await ctx.db.run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')",
    STATE_KEY,
    JSON.stringify(p),
  );
}

export async function importProgress(ctx: Ctx): Promise<ImportProgress | null> {
  assertCan(ctx, "settings", "read");
  return loadProgress(ctx);
}

const fresh = (mode: "api" | "file", last: ImportProgress | null): ImportProgress => ({
  phase: mode === "file" ? "booking" : IMPORT_PHASES[0],
  cursor: 0,
  counts: {},
  warnings: [],
  startedAt: new Date().toISOString(),
  finishedAt: null,
  mode,
  run: crypto.randomUUID(),
  since: last?.finishedAt ? last.startedAt : null,
  report: null,
});

// ------------------------------------------------------------------ notes

/** Facts from the source that a later phase needs. */
async function saveNotes(ctx: Ctx, kind: string, notes: [sourceId: unknown, data: unknown][]) {
  if (!notes.length) return;
  await ctx.db.run(
    `INSERT INTO import_notes (kind, source_id, data) SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE true
     ON CONFLICT(kind, source_id) DO UPDATE SET data = excluded.data`,
    kind,
    JSON.stringify(notes.map(([id, data]) => [String(id), JSON.stringify(data)])),
  );
}

async function readNotes<T>(ctx: Ctx, kind: string): Promise<Map<string, T>> {
  const rows = await ctx.db.all<{ source_id: string; data: string }>("SELECT source_id, data FROM import_notes WHERE kind = ? ORDER BY source_id", kind);
  return new Map(rows.map((r) => [r.source_id, JSON.parse(r.data) as T]));
}

// ------------------------------------------------------------------ step

interface Run {
  ctx: Ctx;
  api: Source;
  map: IdMap;
  progress: ImportProgress;
  deadline: number;
}

const timeLeft = (run: Run) => Date.now() < run.deadline;

function count(run: Run, phase: ImportPhase, what: keyof PhaseCount) {
  const c = (run.progress.counts[phase] ??= { imported: 0, skipped: 0, failed: 0 });
  c[what]++;
}

function warn(run: Run, message: Msg) {
  if (run.progress.warnings.length < 60) run.progress.warnings.push(message);
}

/**
 * Imports for about `budgetMs` and returns the progress; call again until
 * `phase` is "done". `restart` starts over (records already imported are kept
 * and only brought up to date). Without a source it goes on with a journal file.
 */
export async function importStep(ctx: Ctx, source: ImportSource | null, opts: { budgetMs?: number; restart?: boolean } = {}): Promise<ImportProgress> {
  assertCan(ctx, "settings", "write");
  assertCan(ctx, "accounting", "write");
  const last = await loadProgress(ctx);
  let progress = opts.restart ? null : last;
  if (source) {
    sourceAddress(source.baseUrl);
    if (!source.token.trim()) throw new AppError("validation", "Paste the access token from your previous software.");
    if (!progress || progress.phase === "done" || progress.mode !== "api") progress = fresh("api", last);
  } else if (!progress || progress.mode !== "file") throw new AppError("validation", "Paste the access token from your previous software.");
  // Everything this import creates says where it came from.
  const importCtx = withProvenance(ctx, { import: source ? new URL(source.baseUrl).host : "file" });
  const run: Run = { ctx: importCtx, api: new Source(source ?? { baseUrl: "", token: "" }), map: new IdMap(importCtx), progress, deadline: Date.now() + (opts.budgetMs ?? 8_000) };

  while (run.progress.phase !== "done" && timeLeft(run)) {
    const phase = run.progress.phase;
    const finished = await PHASES[phase](run);
    if (finished) {
      const next = run.progress.mode === "file" && phase === "check" ? undefined : IMPORT_PHASES[IMPORT_PHASES.indexOf(phase) + 1];
      run.progress.phase = next ?? "done";
      run.progress.cursor = 0;
      if (!next) {
        await continueSequences(ctx);
        run.progress.finishedAt = new Date().toISOString();
      }
    }
    await saveProgress(ctx, run.progress);
  }
  await saveProgress(ctx, run.progress);
  return run.progress;
}

/** Every import replaces the bookings of the one before, so books from elsewhere must not get in its way. */
export async function assertSameSource(ctx: Ctx, source: string) {
  const known = (await readNotes<string>(ctx, "source")).get("all");
  if (known && known !== source && (await ctx.db.value("SELECT 1 FROM journal_entries WHERE import_key IS NOT NULL LIMIT 1"))) {
    throw new AppError("conflict", "The books here were imported from somewhere else. Create a new company for this import.");
  }
  await saveNotes(ctx, "source", [["all", source]]);
}

/** Starts over from a journal that was read from a file; `importStep(ctx, null)` then books it. */
export async function startFromFile(ctx: Ctx, rows: SourceRow[], years: { start: string; end: string; closed: boolean }[], warnings: Msg[]): Promise<ImportProgress> {
  assertCan(ctx, "settings", "write");
  assertCan(ctx, "accounting", "write");
  const progress = fresh("file", null);
  progress.warnings = warnings.slice(0, 60);
  await saveYears(ctx, years);
  for (let i = 0; i < rows.length; i += JOURNAL_PAGE) await stageRows(ctx, progress.run!, rows.slice(i, i + JOURNAL_PAGE));
  await prepareBooking(ctx, progress.run!);
  progress.counts.journal = { imported: rows.filter((r) => r.refClass !== VAT_SPLIT).length, skipped: 0, failed: 0 };
  await saveProgress(ctx, progress);
  return progress;
}

/**
 * Walks a list endpoint from the saved cursor, one record at a time, until it
 * ends (true) or the step's time is up (false).
 */
async function walk(
  run: Run,
  phase: ImportPhase,
  fetchPage: (offset: number) => Promise<Row[]>,
  handle: (row: Row) => Promise<"imported" | "skipped">,
): Promise<boolean> {
  while (timeLeft(run)) {
    let rows: Row[];
    try {
      rows = await fetchPage(run.progress.cursor);
    } catch (error) {
      // Not part of the plan there, or not of the token's rights: said once, and the rest goes on.
      if (toAppError(error).code !== "forbidden") throw error;
      warn(run, msg("{area}: the access token may not read this area, so it was left out.", { area: PHASE_LABELS[phase] }));
      return true;
    }
    if (!rows.length) return true;
    for (const row of rows) {
      if (!timeLeft(run)) return false;
      try {
        count(run, phase, await handle(row));
      } catch (error) {
        count(run, phase, "failed");
        warn(run, msg("{area}, no. {id}: {error}", { area: PHASE_LABELS[phase], id: String(row.id ?? "?"), error: toAppError(error).message }));
      }
      run.progress.cursor++;
    }
    if (rows.length < PAGE) return true;
  }
  return false;
}

const offsetPage = (run: Run, path: string, query: Record<string, string | number> = {}) => (offset: number) =>
  run.api.get<Row[]>(path, { ...query, limit: PAGE, offset, order_by: "id" });

/** For lists that answer with an error when asked to sort. */
const unsortedPage = (run: Run, path: string) => (offset: number) => run.api.get<Row[]>(path, { limit: PAGE, offset });

const envelopePage = (run: Run, path: string) => async (offset: number) =>
  (await run.api.get<{ data: Row[] }>(path, { limit: PAGE, page: Math.floor(offset / PAGE) + 1, sort: "id", order: "asc" })).data.slice(offset % PAGE);

/** Creates a record unless it was imported before; numbers that already exist are dropped. */
async function once(run: Run, kind: string, sourceId: unknown, create: () => Promise<number>): Promise<"imported" | "skipped"> {
  if (await run.map.get(kind, sourceId)) return "skipped";
  const id = await create();
  await run.map.set(kind, sourceId, id);
  return "imported";
}

async function createNumbered(ctx: Ctx, m: Mapping, body: Row, numberKeys: string[], extra: Row = {}): Promise<number> {
  try {
    return Number((await createWire(ctx, m, body, extra)).id);
  } catch (error) {
    if (toAppError(error).code !== "conflict" || !numberKeys.some((k) => body[k])) throw error;
    const rest = Object.fromEntries(Object.entries(body).filter(([k]) => !numberKeys.includes(k)));
    return Number((await createWire(ctx, m, rest, extra)).id);
  }
}

// ------------------------------------------------------------------ phases

const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();

/** Lists matched by name, created when missing. */
async function matchByName(run: Run, kind: string, path: string, m: Mapping) {
  const rows = await run.api.get<Row[]>(path, { limit: 2000 });
  const ours = await run.ctx.db.all<Row>(`SELECT id, name FROM ${m.table}`);
  for (const r of rows) {
    if (await run.map.get(kind, r.id)) continue;
    const hit = ours.find((o) => lower(o.name) === lower(r.name));
    const id = hit ? Number(hit.id) : Number((await createWire(run.ctx, m, { name: r.name })).id);
    await run.map.set(kind, r.id, id);
  }
}

async function referencePhase(run: Run): Promise<boolean> {
  const { ctx, api, map } = run;
  // Countries and languages by ISO code.
  const countries = await ctx.db.all<Row>("SELECT id, code, name FROM countries");
  for (const c of await api.get<Row[]>("/2.0/country", { limit: 2000 })) {
    // The field is documented as iso3166_alpha2, but also arrives as iso_3166_alpha2.
    const code = [c.iso_3166_alpha2, c.iso3166_alpha2].map((v) => String(v ?? "").trim().toUpperCase()).find((v) => /^[A-Z]{2}$/.test(v));
    let hit = countries.find((o) => (code ? lower(o.code) === lower(code) : lower(o.name) === lower(c.name)));
    if (!hit && code) {
      hit = await createWire(ctx, countryMapping, { name: c.name || code, iso3166_alpha2: code });
      countries.push({ id: hit.id, code, name: c.name });
    }
    if (hit) await map.set("country", c.id, Number(hit.id));
    else warn(run, msg("Country “{name}” has no usable ISO code and was left out.", { name: String(c.name ?? c.id) }));
  }
  const languages = await ctx.db.all<Row>("SELECT id, code FROM languages");
  for (const l of await api.get<Row[]>("/2.0/language", { limit: 2000 })) {
    const hit = languages.find((o) => lower(o.code) === lower(l.iso_639_1));
    if (hit) await map.set("language", l.id, Number(hit.id));
  }
  await matchByName(run, "salutation", "/2.0/salutation", salutationMapping);
  await matchByName(run, "title", "/2.0/title", titleMapping);
  await matchByName(run, "group", "/2.0/contact_group", groupMapping);
  await matchByName(run, "sector", "/2.0/contact_branch", sectorMapping);
  await matchByName(run, "unit", "/2.0/unit", unitMapping);

  // Currencies by ISO code.
  const currencies = await ctx.db.all<Row>("SELECT id, code FROM currencies");
  for (const c of await api.get<Row[]>("/3.0/currencies", { limit: 2000 })) {
    let hit = currencies.find((o) => lower(o.code) === lower(c.name));
    if (!hit && /^[A-Z]{3}$/i.test(String(c.name))) {
      hit = await createRecord(ctx, getResource("currencies")!, { code: String(c.name).toUpperCase(), name: String(c.name).toUpperCase(), rounding: Number(c.round_factor ?? 0.01) });
    }
    if (hit) await map.set("currency", c.id, Number(hit.id));
  }

  await accountsAndTaxes(run);

  // Bank accounts by IBAN.
  const banks = await ctx.db.all<Row>("SELECT id, iban FROM bank_accounts");
  const iban = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toUpperCase();
  for (const b of await api.get<Row[]>("/3.0/banking/accounts", { limit: 2000 })) {
    let hit = banks.find((o) => iban(o.iban) && iban(o.iban) === iban(b.iban_nr));
    if (!hit) {
      hit = await createRecord(ctx, getResource("bank_accounts")!, {
        name: b.name || "Bank",
        bank_name: b.bank_name || null,
        iban: iban(b.iban_nr) || null,
        qr_iban: iban(b.qr_invoice_iban) || null,
        currency_code: (await ctx.db.value<string>("SELECT code FROM currencies WHERE id = ?", await map.get("currency", b.currency_id))) ?? "CHF",
        account_id: await map.get("account", b.account_id),
      });
    }
    await map.set("bank_account", b.id, Number(hit.id));
    if (b.uuid) await map.set("bank_account", b.uuid, Number(hit.id));
  }

  // Activities (for time tracking) by name.
  const activities = await ctx.db.all<Row>("SELECT id, name FROM business_activities");
  for (const a of await api.get<Row[]>("/2.0/client_service", { limit: 2000 })) {
    const hit = activities.find((o) => lower(o.name) === lower(a.name));
    const id = hit ? Number(hit.id) : Number((await createWire(ctx, activityMapping, (await translate(map, a)) as Row)).id);
    await map.set("activity", a.id, id);
  }
  return true;
}

const date = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}/.test(String(v ?? "")) ? String(v).slice(0, 10) : null);
const cents = (v: unknown): number => Math.round(Number(v ?? 0) * 100 + Math.sign(Number(v ?? 0)) * 1e-7) || 0;

/** The chart of accounts and the VAT codes as the source has them: reports are only the same if both are. */
async function accountsAndTaxes(run: Run) {
  const { ctx, api, map } = run;
  const ourGroups = await ctx.db.all<Row>("SELECT id, number FROM account_groups");
  const groups = await api.optional("/2.0/account_groups", { limit: 2000 });
  const typeOf = (kind: unknown, number: string) => {
    if (Number(kind) === 4) return /^(2[89]|9)/.test(number) ? "equity" : "liability";
    return ({ 1: "revenue", 2: "expense", 3: "asset", 5: "equity" } as Record<number, string>)[Number(kind)] ?? "asset";
  };
  const byDigit = (number: string) => ({ "1": "asset", "3": "revenue", "9": "equity" })[number[0]] ?? (number.startsWith("2") ? (/^2[89]/.test(number) ? "equity" : "liability") : "expense");
  for (const g of groups) {
    let hit = ourGroups.find((o) => String(o.number) === String(g.account_no));
    if (!hit && g.account_no) {
      const parent = await map.get("account_group", g.parent_fibu_account_group_id);
      const res = await ctx.db.run(
        "INSERT INTO account_groups (number, name, type, parent_id, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?)",
        String(g.account_no), String(g.name ?? g.account_no), byDigit(String(g.account_no)), parent, ctx.actor.name, ctx.actor.name,
      );
      hit = { id: res.lastRowId, number: g.account_no };
      ourGroups.push(hit);
    }
    if (hit) await map.set("account_group", g.id, Number(hit.id));
  }

  const ours = await ctx.db.all<Row>("SELECT id, number, type, group_id FROM accounts");
  const updates: unknown[][] = [];
  for (const a of await api.get<Row[]>("/2.0/accounts", { limit: 2000 })) {
    const number = String(a.account_no);
    const type = typeOf(a.account_type, number);
    let hit = ours.find((o) => String(o.number) === number);
    if (!hit) {
      hit = await createRecord(ctx, getResource("accounts")!, { number, name: a.name || number, type });
      ours.push(hit);
    }
    updates.push([hit.id, a.name || number, type, (await map.get("account_group", a.fibu_account_group_id)) ?? hit.group_id ?? null, a.is_active === false ? 0 : 1]);
    await map.set("account", a.id, Number(hit.id));
    if (a.uuid) await map.set("account", a.uuid, Number(hit.id));
  }
  await ctx.db.run(
    `UPDATE accounts SET name = x.name, type = x.type, group_id = x.grp, is_active = MAX(x.active, accounts.is_system)
       FROM (SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS name, json_extract(value, '$[2]') AS type, json_extract(value, '$[3]') AS grp, json_extract(value, '$[4]') AS active FROM json_each(?)) x
      WHERE accounts.id = x.id`,
    JSON.stringify(updates),
  );

  const numberOf = new Map(ours.map((o) => [Number(o.id), String(o.number)]));
  const idOf = (number: string) => Number(ours.find((o) => String(o.number) === number)?.id) || null;
  const taxes = await ctx.db.all<Row>("SELECT * FROM taxes ORDER BY is_active DESC, id");
  const netCodes: number[] = [];
  for (const t of await api.get<Row[]>("/3.0/taxes", { limit: 2000 })) {
    const kind = String(t.type ?? "");
    const rate = Number(t.value ?? 0);
    const until = t.end_year ? `${t.end_year}-${String(t.end_month || 12).padStart(2, "0")}` : null;
    const since = t.start_year ? `${t.start_year}-${String(t.start_month || 1).padStart(2, "0")}-01` : null;
    const validTo = until ? new Date(Date.UTC(Number(until.slice(0, 4)), Number(until.slice(5)), 0)).toISOString().slice(0, 10) : null;
    const purchase = kind.startsWith("pre_");
    const investment = kind.includes("investment");
    const reverse = kind.startsWith("pre_regards");
    const booked = await map.get("account", t.account_id);
    const outputSide = booked !== null && numberOf.get(booked)!.startsWith("2");
    const inputAccount = booked && !outputSide ? booked : idOf(investment ? SYSTEM_ACCOUNTS.inputVatInvestment : SYSTEM_ACCOUNTS.inputVatMaterial);
    const outputAccount = booked && outputSide ? booked : idOf(SYSTEM_ACCOUNTS.vatPayable);
    const digit = t.digit ? String(t.digit) : null;
    const reverseDigit = reverse && digit && /^38/.test(digit) ? digit : (validTo ?? "9999") < "2024-01-01" ? "382" : "383";
    const want = {
      type: purchase ? "purchase" : "sales",
      rate,
      account_id: purchase ? (reverse ? inputAccount : (booked ?? inputAccount)) : rate ? (booked ?? outputAccount) : null,
      vat_form_digit: purchase ? (digit && !/^38/.test(digit) ? digit : investment ? "405" : "400") : digit,
      is_reverse_charge: reverse ? 1 : 0,
      contra_account_id: reverse ? outputAccount : null,
    };
    const known = await map.get("tax", t.id);
    if (known) {
      if (kind === "net_tax") netCodes.push(known);
      continue;
    }
    let hit = kind === "net_tax" ? undefined : taxes.find((o) => (["type", "rate", "account_id", "vat_form_digit", "is_reverse_charge", "contra_account_id"] as const).every((k) => (o[k] ?? null) === (want[k] ?? null)));
    if (!hit) {
      const base = String(t.code || t.name || t.id);
      let code = base;
      for (let n = 2; taxes.some((o) => o.code === code); n++) code = `${base}-${n}`;
      const near = (...rates: number[]) => rates.some((r) => Math.abs(r - rate) < 0.001);
      hit = await createRecord(ctx, getResource("taxes")!, {
        ...want,
        is_reverse_charge: reverse,
        contra_vat_form_digit: reverse ? reverseDigit : null,
        code,
        name: t.display_name || t.name || code,
        category: investment ? "investment" : rate === 0 ? (["220", "221", "225"].includes(digit ?? "") ? "zero" : "exempt") : near(2.6, 2.5, 2.4) ? "reduced" : near(3.8, 3.7, 3.6) ? "accommodation" : "standard",
        valid_from: since,
        valid_to: validTo,
        is_active: t.is_active !== false,
      });
      taxes.push(hit);
    }
    await map.set("tax", t.id, Number(hit.id));
    if (kind === "net_tax") netCodes.push(Number(hit.id));
    if (kind === "net_tax" && Number(t.net_tax_value)) await saveNotes(ctx, "net_rate", [[hit.id, { rate: Number(t.net_tax_value), digit, from: since, to: validTo }]]);
  }
  await saveNotes(ctx, "net_codes", [["all", netCodes]]);
}

interface YearNote {
  status: string;
  closedAt: string | null;
}

/** Business years as the source has them. They stay open until everything is in. */
async function saveYears(ctx: Ctx, years: { start: string; end: string; closed: boolean; closedAt?: string | null }[]) {
  const ours = await ctx.db.all<{ id: number; start_date: string; end_date: string }>("SELECT id, start_date, end_date FROM business_years ORDER BY start_date");
  for (const y of years) {
    const hit = ours.find((o) => o.start_date <= y.end && o.end_date >= y.start);
    const name = y.start.slice(0, 4) === y.end.slice(0, 4) ? y.start.slice(0, 4) : `${y.start.slice(0, 4)}/${y.end.slice(2, 4)}`;
    if (hit && hit.start_date === y.start && hit.end_date === y.end) continue;
    if (hit) await ctx.db.run("UPDATE business_years SET name = ?, start_date = ?, end_date = ? WHERE id = ?", name, y.start, y.end, hit.id);
    else {
      const res = await ctx.db.run("INSERT INTO business_years (name, start_date, end_date, created_by, updated_by) VALUES (?, ?, ?, ?, ?)", name, y.start, y.end, ctx.actor.name, ctx.actor.name);
      ours.push({ id: res.lastRowId, start_date: y.start, end_date: y.end });
    }
  }
  await saveNotes(ctx, "year", years.map((y) => [y.end, { status: y.closed ? "closed" : "open", closedAt: y.closedAt ?? null } satisfies YearNote]));
}

const closedYears = async (ctx: Ctx) => new Map([...(await readNotes<YearNote>(ctx, "year"))].filter(([, y]) => y.status === "closed"));

async function yearsPhase(run: Run): Promise<boolean> {
  const { ctx, api } = run;
  const years = (await api.optional("/3.0/accounting/business_years", { limit: 2000 }))
    .map((y) => ({ start: date(y.start), end: date(y.end), closed: y.status === "closed" || y.status === "locked", closedAt: date(y.closed_at) }))
    .filter((y): y is { start: string; end: string; closed: boolean; closedAt: string | null } => !!y.start && !!y.end)
    .sort((a, b) => a.start.localeCompare(b.start));
  await saveYears(ctx, years);
  years.forEach(() => count(run, "years", "imported"));

  // The VAT method of every year; the current one is also the setting for what comes next.
  const rates = [...(await readNotes<{ rate: number; digit: string | null; from: string | null; to: string | null }>(ctx, "net_rate")).values()];
  const thisYear = Number(today().slice(0, 4));
  for (const c of await api.optional("/3.0/accounting/calendar_years", { limit: 2000 })) {
    const year = Number(date(c.start)?.slice(0, 4));
    if (!year) continue;
    const valid = rates.filter((r) => (!r.from || r.from <= `${year}-12-31`) && (!r.to || r.to >= `${year}-01-01`));
    const second = valid.find((r) => ["332", "333"].includes(r.digit ?? ""));
    const first = valid.find((r) => r !== second);
    const method = ["effective", ""].includes(String(c.vat_accounting_method ?? "")) ? "effective" : "net_tax";
    const type = c.vat_accounting_type === "collected" ? "collected" : "agreed";
    if (year < thisYear) {
      await ctx.db.run(
        `INSERT INTO calendar_years (year, is_vat_subject, is_annual_reporting, vat_accounting_method, vat_accounting_type, net_tax_rate_1, net_tax_rate_2, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(year) DO UPDATE SET is_vat_subject = excluded.is_vat_subject, is_annual_reporting = excluded.is_annual_reporting, vat_accounting_method = excluded.vat_accounting_method,
           vat_accounting_type = excluded.vat_accounting_type, net_tax_rate_1 = excluded.net_tax_rate_1, net_tax_rate_2 = excluded.net_tax_rate_2`,
        year, c.is_vat_subject === false ? 0 : 1, c.is_annual_reporting ? 1 : 0, method, type, first?.rate ?? null, second?.rate ?? null, ctx.actor.name, ctx.actor.name,
      );
    } else if (year === thisYear) {
      await saveSettings(ctx, "accounting", {
        vat_registered: c.is_vat_subject !== false,
        vat_method: method === "effective" ? "effective" : "net_tax_rate",
        vat_accounting_type: type,
        ...(first ? { vat_net_tax_rate_1: first.rate } : {}),
        ...(second ? { vat_net_tax_rate_2: second.rate } : {}),
      });
    }
  }

  const periods = (await api.optional("/3.0/accounting/vat_periods", { limit: 2000 })).filter((p) => p.status !== "open" && date(p.start) && date(p.end));
  await saveNotes(ctx, "vat_period", periods.map((p) => [date(p.start), { end: date(p.end), closedAt: date(p.closed_at) }]));
  return true;
}

async function companyPhase(run: Run): Promise<boolean> {
  const [profile] = await run.api.get<Row[]>("/2.0/company_profile");
  await assertSameSource(run.ctx, `api:${String(profile?.name ?? "").trim().toLowerCase()}`);
  if (!profile) return true;
  const own = await run.ctx.db.value<number>("SELECT COUNT(*) FROM journal_entries WHERE import_key IS NULL");
  if (own) warn(run, msg("This company already has bookings of its own. They stay and are not part of the comparison."));
  const current = await getSettings(run.ctx, "company");
  const patch: Row = {};
  const fill = (key: keyof typeof current, value: unknown) => {
    if (!current[key] && value) patch[key] = value;
  };
  fill("name", profile.name);
  fill("street", profile.address);
  fill("house_number", profile.address_nr);
  fill("postcode", profile.postcode);
  fill("city", profile.city);
  fill("email", profile.mail);
  fill("phone", profile.phone_fixed);
  fill("website", profile.url);
  fill("vat_number", profile.mwst_nr || profile.ust_id_nr);
  fill("commercial_register", profile.trade_register_nr);
  if (Object.keys(patch).length) {
    try {
      await saveSettings(run.ctx, "company", patch as Partial<typeof current>);
    } catch (error) {
      warn(run, msg("{area}: {error}", { area: PHASE_LABELS.company, error: toAppError(error).message }));
    }
  }
  count(run, "company", Object.keys(patch).length ? "imported" : "skipped");
  return true;
}

async function contactsPhase(run: Run, archived: boolean): Promise<boolean> {
  const phase = archived ? "archived_contacts" : "contacts";
  return walk(run, phase, offsetPage(run, "/2.0/contact", archived ? { show_archived: "true" } : {}), (c) =>
    once(run, "contact", c.id, async () => {
      const body = (await translate(run.map, c)) as Row;
      const id = await createNumbered(run.ctx, contactMapping, body, ["nr"]);
      for (const a of await run.api.get<Row[]>(`/2.0/contact/${c.id}/additional_address`, { limit: 2000 })) {
        await createWire(run.ctx, addressMapping, (await translate(run.map, a)) as Row, { contact_id: id });
      }
      if (archived) await deleteRecord(run.ctx, getResource("contacts")!, id);
      return id;
    }),
  );
}

const simple = (phase: ImportPhase, kind: string, path: string, m: Mapping, numberKeys?: string[], page = offsetPage) => (run: Run) =>
  walk(run, phase, page(run, path), (row) =>
    once(run, kind, row.id, async () => {
      const body = (await translate(run.map, row)) as Row;
      return numberKeys ? createNumbered(run.ctx, m, body, numberKeys) : Number((await createWire(run.ctx, m, body)).id);
    }),
  );

async function projectsPhase(run: Run): Promise<boolean> {
  return walk(run, "projects", offsetPage(run, "/2.0/pr_project"), (p) =>
    once(run, "project", p.id, async () => {
      const id = await createNumbered(run.ctx, projectMapping, (await translate(run.map, p)) as Row, ["nr", "document_nr"]);
      if (p.uuid) await run.map.set("project", p.uuid, id);
      for (const m of await run.api.get<Row[]>(`/3.0/projects/${p.id}/milestones`, { limit: 2000 })) {
        const mid = Number((await createWire(run.ctx, milestoneMapping, (await translate(run.map, m)) as Row, { project_id: id })).id);
        await run.map.set("milestone", m.id, mid);
      }
      for (const w of await run.api.get<Row[]>(`/3.0/projects/${p.id}/packages`, { limit: 2000 })) {
        const wid = Number((await createWire(run.ctx, packageMapping, (await translate(run.map, w)) as Row, { project_id: id })).id);
        await run.map.set("package", w.id, wid);
      }
      return id;
    }),
  );
}

type DocumentType = "kb_offer" | "kb_order" | "kb_delivery" | "kb_invoice";

/** Source status → Batzio status. */
const DOCUMENT_STATUS: Record<number, string> = {
  1: "draft", 2: "open", 3: "accepted", 4: "rejected",
  5: "open", 6: "done", 15: "open", 21: "cancelled",
  10: "draft", 18: "delivered", 20: "cancelled",
  7: "draft", 8: "open", 9: "paid", 16: "partial", 19: "cancelled", 31: "written_off",
  22: "draft", 23: "sent", 24: "confirmed", 25: "received", 26: "cancelled",
};

/** Records are read again if they changed after the last complete run began (a day of slack for time zones). */
function changedSince(run: Run, updatedAt: unknown): boolean {
  if (!run.progress.since) return true;
  const at = Date.parse(String(updatedAt ?? "").replace(" ", "T"));
  return Number.isNaN(at) || at >= Date.parse(run.progress.since) - 86_400_000;
}

/** Creates a record; a number that is taken is replaced by the next free one. */
async function createWithNumber(run: Run, res: ReturnType<typeof resourceFor>, input: Row): Promise<Row> {
  try {
    return await createRecord(run.ctx, res, input);
  } catch (error) {
    if (toAppError(error).code !== "conflict" || !input.nr) throw error;
    warn(run, msg("{area} {id}: this number exists already, a new one was given.", { area: res.label, id: String(input.nr) }));
    return createRecord(run.ctx, res, { ...input, nr: undefined });
  }
}

/** Brings the payments of a document or bill in line with the source, without booking them. */
async function syncPayments(run: Run, table: "document_payments" | "outgoing_payments", parentId: number, payments: { key: string; row: Row }[]) {
  const [kind, parent] = table === "document_payments" ? ["kb_payment", "document_id"] : ["bill_payment", "bill_id"];
  const keep: number[] = [];
  for (const p of payments) {
    const row: Row = { ...p.row, [parent]: parentId, updated_by: run.ctx.actor.name };
    const known = await run.map.get(kind, p.key);
    const columns = Object.keys(row);
    if (known && (await run.ctx.db.value(`SELECT id FROM ${table} WHERE id = ?`, known))) {
      await run.ctx.db.run(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, ...columns.map((c) => row[c]), known);
      keep.push(known);
    } else {
      const res = await run.ctx.db.run(
        `INSERT INTO ${table} (${columns.join(", ")}, created_by) VALUES (${columns.map(() => "?").join(", ")}, ?)`,
        ...columns.map((c) => row[c]),
        run.ctx.actor.name,
      );
      await run.map.set(kind, p.key, res.lastRowId);
      keep.push(res.lastRowId);
    }
  }
  // Payments taken back at the source; those recorded here stay.
  await run.ctx.db.run(
    `DELETE FROM ${table} WHERE ${parent} = ? AND id NOT IN (SELECT value FROM json_each(?)) AND id IN (SELECT target_id FROM import_map WHERE kind = ?)`,
    parentId,
    JSON.stringify(keep),
    kind,
  );
}

/** Sales documents keep their numbers, totals, payments and state. */
function documentsPhase(phase: ImportPhase, type: DocumentType) {
  const k = KINDS[type];
  return (run: Run) =>
    walk(run, phase, offsetPage(run, `/2.0/${type}`), async (listed) => {
      const known = await run.map.get(type, listed.id);
      if (known && !changedSince(run, listed.updated_at)) return "skipped";
      const full = await run.api.get<Row>(`/2.0/${type}/${listed.id}`);
      const status = DOCUMENT_STATUS[Number(full.kb_item_status_id)] ?? "open";
      const res = resourceFor(k.kind);
      const wire = { ...((await translate(run.map, full)) as Row), positions: await translate(run.map, full.positions ?? []) };
      const input = await documentInput(run.ctx, wire, null);
      input.nr = full.document_nr || undefined;
      let id = known;
      if (!id) {
        id = Number((await createWithNumber(run, res, input)).id);
        await run.map.set(type, listed.id, id);
      } else if ((await run.ctx.db.value("SELECT status FROM documents WHERE id = ?", id)) === "draft") {
        await updateRecord(run.ctx, res, id, input);
      }
      await settleDocument(run, type, full, id, status);
      return known ? "skipped" : "imported";
    });
}

async function settleDocument(run: Run, type: DocumentType, full: Row, id: number, status: string) {
  const doc = (await run.ctx.db.first<Row>("SELECT * FROM documents WHERE id = ?", id))!;
  // The totals on the paper count, even where the lines add up differently here.
  const total = has(full, "total") ? cents(full.total) : Number(doc.total);
  const vat = has(full, "total_taxes") ? cents(full.total_taxes) : Number(doc.total_vat);
  const rounding = cents(full.total_rounding_difference);
  const on = date(full.is_valid_from) ?? String(doc.date);
  const patch: Row = { status, total, total_vat: vat, rounding, total_net: total - vat - rounding };
  if (status !== "draft") Object.assign(patch, { issued_at: on, was_issued: 1 });
  if (status === "cancelled") patch.cancelled_at = date(full.updated_at) ?? on;
  if (status === "accepted") patch.accepted_at = date(full.updated_at) ?? on;
  if (status === "rejected") patch.rejected_at = date(full.updated_at) ?? on;

  if (type === "kb_invoice" && status !== "draft") {
    const rate = Number(doc.exchange_rate) || 1;
    const row = (at: string, amount: number, more: Row = {}): Row => ({ date: at, amount, amount_base: Math.round(amount * rate), exchange_rate: rate, bank_account_id: null, title: null, is_cash_discount: 0, is_write_off: 0, ...more });
    const payments: { key: string; row: Row }[] = [];
    if (status !== "open" || cents(full.total_received_payments)) {
      for (const p of await run.api.get<Row[]>(`/2.0/kb_invoice/${full.id}/payment`, { limit: 2000 })) {
        payments.push({
          key: String(p.id),
          row: row(date(p.date) ?? on, cents(p.value), { bank_account_id: await run.map.get("bank_account", p.bank_account_id), title: p.title ? String(p.title) : null, is_cash_discount: p.is_cash_discount ? 1 : 0 }),
        });
      }
    }
    const sum = () => payments.reduce((s, p) => s + Number(p.row.amount), 0);
    const lastDate = String(payments.at(-1)?.row.date ?? date(full.is_valid_to) ?? on);
    const settled = ["paid", "written_off"].includes(status);
    const open = status === "cancelled" || settled ? 0 : has(full, "total_remaining_payments") ? cents(full.total_remaining_payments) : total - sum();
    const vouchers = Math.min(cents(full.total_credit_vouchers), total - open - sum());
    if (vouchers > 0) payments.push({ key: `voucher:${full.id}`, row: row(lastDate, vouchers, { title: "Credit note" }) });
    // Whatever else is settled there without a payment of its own, so that later payments add up here.
    const rest = status === "cancelled" ? 0 : total - open - sum();
    if (rest) payments.push({ key: `rest:${full.id}`, row: row(lastDate, rest, { title: status === "written_off" ? "Write-off" : "Settled in the previous software", is_write_off: status === "written_off" ? 1 : 0 }) });
    await syncPayments(run, "document_payments", id, payments);
    Object.assign(patch, { amount_paid: status === "cancelled" ? 0 : total - open, amount_open: open, paid_at: settled ? lastDate : null });
    if (["open", "partial", "written_off"].includes(status)) await remindersOf(run, full, id);
  }
  const columns = Object.keys(patch);
  await run.ctx.db.run(`UPDATE documents SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, ...columns.map((c) => patch[c]), id);
}

const has = (o: Row, key: string) => o[key] !== undefined && o[key] !== null && o[key] !== "";

async function remindersOf(run: Run, full: Row, id: number) {
  const reminders = await run.api.optional(`/2.0/kb_invoice/${full.id}/kb_reminder`);
  if (!reminders.length) return;
  for (const r of reminders) {
    await once(run, "kb_reminder", r.id, async () => {
      const on = date(r.is_valid_from) ?? today();
      const res = await run.ctx.db.run(
        `INSERT INTO reminders (document_id, level, date, due_date, title, header, footer, status, sent_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, Number(r.reminder_level ?? 1), on, date(r.is_valid_to) ?? on, r.title ?? null, r.header ?? null, r.footer ?? null, r.is_sent ? "sent" : "draft", r.is_sent ? on : null, run.ctx.actor.name, run.ctx.actor.name,
      );
      return res.lastRowId;
    });
  }
  await run.ctx.db.run("UPDATE documents SET reminder_level = ? WHERE id = ?", Math.min(3, Math.max(...reminders.map((r) => Number(r.reminder_level ?? 1)))), id);
}

function purchaseOrdersPhase(run: Run): Promise<boolean> {
  return walk(run, "purchase_orders", async (offset) => run.api.list("/3.0/purchase_orders", { limit: PAGE, offset, order_by: "id" }), (listed) =>
    once(run, "purchase_order", listed.id, async () => {
      const full = await run.api.get<Row>(`/3.0/purchase_orders/${listed.id}`);
      const id = await createNumbered(run.ctx, purchaseOrderMapping, (await translate(run.map, full)) as Row, ["document_nr"]);
      await run.ctx.db.run("UPDATE documents SET status = ? WHERE id = ?", DOCUMENT_STATUS[Number(full.kb_item_status_id)] ?? "sent", id);
      return id;
    }),
  );
}

const PAID_THERE = ["PAID", "DISCOUNTED"];
const UNDERWAY = ["TRANSFERRED", "DOWNLOADED"];

function billsPhase(run: Run): Promise<boolean> {
  return walk(run, "bills", envelopePage(run, "/4.0/purchase/bills"), async (listed) => {
    const known = await run.map.get("bill", listed.id);
    const full = await run.api.get<Row>(`/4.0/purchase/bills/${listed.id}`);
    const res = getResource("bills")!;
    const draft = String(full.status ?? "DRAFT") === "DRAFT";
    const input = await billInput(run.ctx, (await translate(run.map, { ...full, attachment_ids: [] })) as Row);
    input.lines = ((input.lines as Row[]) ?? []).map(({ _discount, ...l }) => l);
    input.nr = full.document_no || undefined;
    let id = known;
    if (!id) {
      id = Number((await createWithNumber(run, res, input)).id);
      await run.map.set("bill", listed.id, id);
      await saveNotes(run.ctx, "attachment", ((full.attachment_ids as string[]) ?? []).map((f) => [f, { type: "bills", id }]));
    } else if ((await run.ctx.db.value("SELECT status FROM bills WHERE id = ?", id)) === "draft") {
      await updateRecord(run.ctx, res, id, input);
    }

    const bill = (await run.ctx.db.first<Row>("SELECT * FROM bills WHERE id = ?", id))!;
    const total = has(listed, "gross") ? cents(listed.gross) : cents(full.manual_amount ? full.amount_man : (full.amount_calc ?? full.amount_man));
    const net = has(listed, "net") ? cents(listed.net) : total - ((full.line_items as Row[]) ?? []).reduce((s, l) => s + cents(l.tax_calc), 0);
    const base = cents(full.base_currency_amount);
    const rate = String(bill.currency_code) === "CHF" ? 1 : base && total ? base / total : Number(full.exchange_rate) || 1;
    const patch: Row = { total, total_net: net, total_vat: total - net, exchange_rate: rate };
    if (draft) Object.assign(patch, { status: "draft", amount_paid: 0, amount_open: total });
    else {
      const { data } = await run.api.get<{ data: Row | Row[] }>("/4.0/purchase/outgoing-payments", { bill_id: String(listed.id), limit: PAGE });
      const list = (Array.isArray(data) ? data : data ? [data] : []).filter((p) => p.bill_id === undefined || p.bill_id === listed.id);
      const done = (p: Row) => PAID_THERE.includes(String(p.status));
      const payments = list
        .filter((p) => done(p) || (UNDERWAY.includes(String(p.status)) && full.status !== "PAID"))
        .map((p) => {
          const at = date(p.execution_date) ?? String(bill.due_date ?? bill.date);
          return {
            key: String(p.id),
            row: {
              contact_id: bill.contact_id, execution_date: at, amount: cents(p.amount), amount_base: Math.round(cents(p.amount) * rate), exchange_rate: rate, currency_code: bill.currency_code,
              iban: p.receiver_iban || null, message: p.payment_type === "CASH_DISCOUNT" ? "Cash discount" : null, status: done(p) ? "paid" : "exported", paid_at: done(p) ? at : null,
            } as Row,
          };
        });
      const paid = () => payments.reduce((s, p) => s + (p.row.status === "paid" ? Number(p.row.amount) : 0), 0);
      const rest = full.status === "PAID" ? total - paid() : 0;
      const lastDate = String(payments.at(-1)?.row.execution_date ?? bill.due_date ?? bill.date);
      if (rest) payments.push({ key: `rest:${listed.id}`, row: { contact_id: bill.contact_id, execution_date: lastDate, amount: rest, amount_base: Math.round(rest * rate), exchange_rate: rate, currency_code: bill.currency_code, iban: null, message: "Settled in the previous software", status: "paid", paid_at: lastDate } });
      await syncPayments(run, "outgoing_payments", id, payments);
      const open = total - paid();
      Object.assign(patch, { status: open <= 0 ? "paid" : paid() > 0 ? "partial" : "booked", amount_paid: paid(), amount_open: Math.max(0, open), booked_at: date(full.bill_date) });
    }
    const columns = Object.keys(patch);
    await run.ctx.db.run(`UPDATE bills SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, ...columns.map((c) => patch[c]), id);
    return known ? "skipped" : "imported";
  });
}

function expensesPhase(run: Run): Promise<boolean> {
  return walk(run, "expenses", envelopePage(run, "/4.0/expenses"), async (listed) => {
    const known = await run.map.get("expense", listed.id);
    if (known && (await run.ctx.db.value("SELECT status FROM expenses WHERE id = ?", known)) !== "draft") return "skipped";
    const full = await run.api.get<Row>(`/4.0/expenses/${listed.id}`);
    const input = await expenseInput(run.ctx, (await translate(run.map, { ...full, attachment_ids: [] })) as Row);
    input.title ||= String(full.lastname_company ?? full.document_no ?? "Expense");
    input.nr = full.document_no || undefined;
    const res = getResource("expenses")!;
    let id = known;
    if (id) await updateRecord(run.ctx, res, id, input);
    else {
      id = Number((await createWithNumber(run, res, input)).id);
      await run.map.set("expense", listed.id, id);
      await saveNotes(run.ctx, "attachment", ((full.attachment_ids as string[]) ?? []).map((f) => [f, { type: "expenses", id }]));
    }
    const base = cents(full.base_currency_amount);
    const rate = String(full.currency_code ?? "CHF") === "CHF" ? 1 : base && cents(full.amount) ? base / cents(full.amount) : Number(full.exchange_rate) || 1;
    await run.ctx.db.run("UPDATE expenses SET status = ?, exchange_rate = ? WHERE id = ?", full.status === "DONE" ? "booked" : "draft", rate, id);
    return known ? "skipped" : "imported";
  });
}

/** Manual entries know their VAT codes and receipt numbers; their amounts come with the journal. */
async function entriesPhase(run: Run): Promise<boolean> {
  while (timeLeft(run)) {
    const entries = await run.api.get<Row[]>("/3.0/accounting/manual_entries", { limit: 500, offset: run.progress.cursor });
    if (!entries.length) return true;
    const heads: [unknown, unknown][] = [];
    const lines: [unknown, unknown][] = [];
    for (const e of entries) {
      const parts = (e.entries as Row[]) ?? [];
      const note: EntryNote = { nr: String(e.reference_nr ?? "").trim() || null, date: date(e.date ?? parts[0]?.date) ?? "", accounts: [], hints: [] };
      for (const l of parts) {
        const [debit, credit, tax, taxAccount] = [await run.map.get("account", l.debit_account_id), await run.map.get("account", l.credit_account_id), await run.map.get("tax", l.tax_id), await run.map.get("account", l.tax_account_id)];
        for (const a of [debit, credit]) if (a) note.accounts.push(a);
        if (tax) note.hints.push({ tax, account: taxAccount && [debit, credit].includes(taxAccount) ? taxAccount : null });
      }
      heads.push([e.id, note]);
      for (const l of parts) lines.push([l.id, note]);
      count(run, "entries", "imported");
    }
    await saveNotes(run.ctx, "entry", heads);
    await saveNotes(run.ctx, "entry_line", lines);
    run.progress.cursor += entries.length;
  }
  return false;
}

/** The journal, exactly as it is booked there. */
async function journalPhase(run: Run): Promise<boolean> {
  const { ctx, api, map, progress } = run;
  const accounts = await map.all("account");
  const currencies = await map.all("currency");
  const codes = new Map((await ctx.db.all<{ id: number; code: string }>("SELECT id, code FROM currencies")).map((c) => [c.id, c.code]));
  while (timeLeft(run)) {
    const rows = await api.get<Row[]>("/3.0/accounting/journal", { limit: JOURNAL_PAGE, offset: progress.cursor });
    if (!rows.length) {
      const staged = (await ctx.db.value<number>("SELECT COUNT(*) FROM import_journal WHERE run = ?", progress.run)) ?? 0;
      if (staged !== progress.cursor) warn(run, msg("The journal has {n} rows, but only {m} different ones arrived. Run the import again.", { n: progress.cursor, m: staged }));
      await prepareBooking(ctx, progress.run!);
      return true;
    }
    const seen = new Map<string, number>();
    const out: SourceRow[] = [];
    for (const r of rows) {
      const n = (seen.get(String(r.id)) ?? 0) + 1;
      seen.set(String(r.id), n);
      const id = n === 1 ? String(r.id) : `${r.id}#${n}`;
      const at = date(r.date);
      const [debit, credit] = [accounts.get(String(r.debit_account_id)) ?? null, accounts.get(String(r.credit_account_id)) ?? null];
      if (!at || (!debit && r.debit_account_id) || (!credit && r.credit_account_id)) warn(run, msg("Journal row {id}: its account or date is unknown.", { id: String(r.id) }));
      const currency = codes.get(currencies.get(String(r.currency_id)) ?? 0) ?? "CHF";
      const isForeign = currency !== "CHF" && r.currency_id !== r.base_currency_id;
      const reference = r.ref_uuid || r.ref_id;
      out.push({
        id,
        group: reference ? `${r.ref_class}|${reference}|${at}` : `row|${id}`,
        refClass: r.ref_class ? String(r.ref_class) : null,
        refId: r.ref_id ? String(r.ref_id) : null,
        refUuid: r.ref_uuid ? String(r.ref_uuid) : null,
        date: at ?? "0000-00-00",
        debit,
        credit,
        amount: has(r, "base_currency_amount") ? Number(r.base_currency_amount) : Number(r.amount) * (Number(r.currency_factor) || 1),
        currency: isForeign ? currency : "CHF",
        rate: isForeign ? Number(r.currency_factor) || 1 : 1,
        foreign: isForeign ? Number(r.amount) : null,
        description: r.description ? String(r.description) : null,
      });
      count(run, "journal", "imported");
    }
    await stageRows(ctx, progress.run!, out);
    progress.cursor += rows.length;
    await saveProgress(ctx, progress);
  }
  return false;
}

/** After the last row: what became of old rows, where the years change, which bookings to build. */
async function prepareBooking(ctx: Ctx, run: string) {
  await dropStale(ctx, run);
  const boundaries = await planYears(ctx, new Set((await closedYears(ctx)).keys()));
  await saveNotes(ctx, "boundaries", [["all", boundaries]]);
  await groupRows(ctx);
}

async function bookingPhase(run: Run): Promise<boolean> {
  const { ctx, progress } = run;
  const netCodes = (await readNotes<number[]>(ctx, "net_codes")).get("all") ?? [];
  const book = await vatBook(ctx, { netCodes });
  while (timeLeft(run)) {
    const r = await buildEntries(ctx, book, progress.cursor, 150);
    const c = (progress.counts.booking ??= { imported: 0, skipped: 0, failed: 0 });
    c.imported += r.built;
    c.skipped += r.unchanged;
    c.failed += r.failed.length;
    for (const id of r.failed) warn(run, msg("Journal row {id}: debit and credit of this booking do not match.", { id }));
    for (const id of r.open) warn(run, msg("Journal row {id}: the VAT code could not be worked out. Balances are right, but this VAT is missing from the VAT return.", { id }));
    if (r.last === null) return true;
    progress.cursor = r.last;
    await saveProgress(ctx, progress);
  }
  return false;
}

async function checkPhase(run: Run): Promise<boolean> {
  const { ctx, progress } = run;
  const boundaries = (await readNotes<Boundary[]>(ctx, "boundaries")).get("all") ?? [];
  const closed = await closedYears(ctx);
  await finishEntries(ctx, boundaries, new Set(closed.keys()));
  for (const b of boundaries) if (!b.balanced) warn(run, msg("The opening bookings after {date} do not balance.", { date: b.end }));

  const statements: Statement[] = [...closed].map(([end, y]) => ({ sql: "UPDATE business_years SET status = 'closed', closed_at = COALESCE(closed_at, ?) WHERE end_date = ?", params: [y.closedAt ?? end, end] }));
  const methods = new Map((await ctx.db.all<{ year: number; m: string }>("SELECT year, vat_accounting_method AS m FROM calendar_years")).map((y) => [y.year, y.m]));
  for (const [start, p] of await readNotes<{ end: string; closedAt: string | null }>(ctx, "vat_period")) {
    const months = Math.round((Date.parse(p.end) - Date.parse(start)) / (30.4 * 86_400_000));
    const half = Number(start.slice(5, 7)) > 6 ? 2 : 1;
    const name = months > 7 ? start.slice(0, 4) : months > 4 ? `S${half} ${start.slice(0, 4)}` : months > 1 ? `Q${Math.ceil(Number(start.slice(5, 7)) / 3)} ${start.slice(0, 4)}` : start.slice(0, 7);
    const method = methods.get(Number(start.slice(0, 4))) === "net_tax" ? "net_tax_rate" : "effective";
    statements.push(
      { sql: "DELETE FROM vat_periods WHERE status = 'open' AND start_date <= ? AND end_date >= ?", params: [p.end, start] },
      {
        sql: "INSERT INTO vat_periods (name, start_date, end_date, method, status, submitted_at, created_by, updated_by) SELECT ?, ?, ?, ?, 'submitted', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM vat_periods WHERE start_date <= ? AND end_date >= ?)",
        params: [name, start, p.end, method, p.closedAt ?? p.end, ctx.actor.name, ctx.actor.name, p.end, start],
      },
    );
  }
  if (statements.length) await ctx.db.batch(statements);
  progress.report = await reconcile(ctx, boundaries);
  count(run, "check", progress.report.matches ? "imported" : "failed");
  return true;
}

/** What a file is attached to, by the source's class names. */
const FILE_REFS: [pattern: RegExp, kind: string, table: string][] = [
  [/invoice/i, "kb_invoice", "documents"],
  [/offer/i, "kb_offer", "documents"],
  [/order/i, "kb_order", "documents"],
  [/delivery/i, "kb_delivery", "documents"],
  [/bill/i, "bill", "bills"],
  [/expense/i, "expense", "expenses"],
  [/contact/i, "contact", "contacts"],
  [/article|item/i, "item", "items"],
  [/project/i, "project", "projects"],
];

async function filesPhase(run: Run): Promise<boolean> {
  const { ctx, api, map } = run;
  const attached = await readNotes<{ type: string; id: number }>(ctx, "attachment");
  return walk(run, "files", async (offset) => api.list("/3.0/files", { limit: PAGE, offset, order_by: "id", archived_state: "all" }), async (f) =>
    once(run, "file", f.id, async () => {
      let ref = attached.get(String(f.uuid)) ?? attached.get(String(f.id)) ?? null;
      if (!ref && f.is_referenced !== false) {
        const usage = await api.get<Row>(`/3.0/files/${f.id}/usage`).catch((error) => {
          if (toAppError(error).code === "not_found") return null;
          throw error;
        });
        const target = FILE_REFS.find(([pattern]) => pattern.test(String(usage?.ref_class ?? "")));
        const id = target && usage ? await map.get(target[1], usage.id) : null;
        if (target && id) ref = { type: target[2], id };
        else if (usage?.id && /entry/i.test(String(usage.ref_class ?? ""))) {
          const entry = await ctx.db.value<number>("SELECT e.id FROM journal_entries e JOIN import_journal i ON i.group_key = e.import_key WHERE i.ref_id = ? AND i.ref_class LIKE '%Entry%' LIMIT 1", String(usage.id));
          if (entry) ref = { type: "journal_entries", id: entry };
        }
      }
      const { bytes, type } = await api.download(`/3.0/files/${f.id}/download`);
      const ext = f.extension ? `.${String(f.extension).replace(/^\./, "")}` : "";
      const name = String(f.name ?? `file-${f.id}`);
      const file = await storeFile(ctx, { name: ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? `${name}${ext}` : name, type: String(f.mime_type || type), bytes }, ref ?? undefined);
      if (ref && ["bills", "expenses"].includes(ref.type)) await ctx.db.run(`UPDATE ${ref.type} SET file_id = COALESCE(file_id, ?) WHERE id = ?`, file.id, ref.id);
      return Number(file.id);
    }),
  );
}

const PHASES: Record<ImportPhase, (run: Run) => Promise<boolean>> = {
  company: companyPhase,
  reference: referencePhase,
  years: yearsPhase,
  contacts: (run) => contactsPhase(run, false),
  archived_contacts: (run) => contactsPhase(run, true),
  relations: simple("relations", "relation", "/2.0/contact_relation", relationMapping),
  items: simple("items", "item", "/2.0/article", itemMapping, ["intern_code"]),
  projects: projectsPhase,
  timesheets: simple("timesheets", "timesheet", "/2.0/timesheet", timesheetMapping),
  notes: simple("notes", "note", "/2.0/note", noteMapping),
  tasks: simple("tasks", "task", "/2.0/task", taskMapping, undefined, unsortedPage),
  quotes: documentsPhase("quotes", "kb_offer"),
  orders: documentsPhase("orders", "kb_order"),
  deliveries: documentsPhase("deliveries", "kb_delivery"),
  invoices: documentsPhase("invoices", "kb_invoice"),
  purchase_orders: purchaseOrdersPhase,
  bills: billsPhase,
  expenses: expensesPhase,
  entries: entriesPhase,
  journal: journalPhase,
  booking: bookingPhase,
  check: checkPhase,
  files: filesPhase,
};

// ------------------------------------------------------------------ numbering

const NUMBERED: [key: string, table: string, kind?: string][] = [
  ["contact", "contacts"],
  ["item", "items"],
  ["project", "projects"],
  ["quote", "documents", "quote"],
  ["order", "documents", "order"],
  ["invoice", "documents", "invoice"],
  ["delivery", "documents", "delivery"],
  ["credit_note", "documents", "credit_note"],
  ["bill", "bills"],
  ["expense", "expenses"],
];

/** Batzio's number sequences continue after the highest imported number. */
async function continueSequences(ctx: Ctx) {
  const now = new Date();
  const year = String(now.getUTCFullYear());
  for (const [key, table, kind] of NUMBERED) {
    const def = DEFAULT_SEQUENCES.find((s) => s.key === key);
    const seq = await ctx.db.first<Row>("SELECT * FROM sequences WHERE key = ?", key);
    const format = String(seq?.format ?? def?.format ?? "{####}");
    const escaped = format.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
      `^${escaped
        .replace(/\{YYYY\}/g, year)
        .replace(/\{YY\}/g, year.slice(2))
        .replace(/\{MM\}/g, String(now.getUTCMonth() + 1).padStart(2, "0"))
        .replace(/\{#+\}/, "(\\d+)")}$`,
    );
    const rows = await ctx.db.all<{ nr: string }>(`SELECT nr FROM ${table} WHERE nr IS NOT NULL${kind ? " AND kind = ?" : ""}`, ...(kind ? [kind] : []));
    const highest = rows.reduce((max, r) => Math.max(max, Number(pattern.exec(r.nr)?.[1] ?? 0)), 0);
    if (!highest) continue;
    if (!seq) {
      await ctx.db.run(
        "INSERT INTO sequences (key, format, next_value, reset, last_year) VALUES (?, ?, ?, ?, ?)",
        key,
        format,
        highest + 1,
        def?.reset ?? "yearly",
        now.getUTCFullYear(),
      );
    } else if (Number(seq.next_value) <= highest || (seq.reset === "yearly" && Number(seq.last_year) !== now.getUTCFullYear())) {
      await ctx.db.run("UPDATE sequences SET next_value = ?, last_year = ? WHERE key = ?", highest + 1, now.getUTCFullYear(), key);
    }
  }
}
