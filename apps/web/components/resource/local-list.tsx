"use client";

import { and, eq, gt, gte, ilike, inArray, isNull, lt, lte, not, or, useLiveQuery } from "@tanstack/react-db";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowUpDown, CloudOff, Download, Filter, Plus, RefreshCw, Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Batzi } from "@/components/fun/batzi";
import { TermHint } from "@/components/i18n/term";
import { useLocalData } from "@/components/local/local-data";
import { prefetchPage } from "@/components/local/keyboard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@batzio/i18n/react";
import { daysBetween, formatDate, today } from "@batzio/core/format";
import type { FieldDef, Row } from "@batzio/server/resources/types";
import { fetchRecords, MAX_LOCAL_ROWS, recordsCollection, recordsKey, type Labels, type LocalRow } from "@/lib/local/store";
import { cn } from "@/lib/utils";
import { CellValue, isNumericField } from "./cell";
import { cardColumns, columnClasses, formatSums, sumByCurrency } from "./columns";

const ALL = "__all";
const STEP = 100;

export interface LocalListProps {
  tenant: string;
  resource: string;
  columns: FieldDef[];
  fields: FieldDef[];
  statusField?: FieldDef;
  filterFields: FieldDef[];
  defaultSort: { field: string; dir: "asc" | "desc" };
  canCreate: boolean;
  label: string;
  softDelete: boolean;
  empty: { title: string; text: string; mood?: string } | null;
  /** Statuses that get a “late” badge once the due date has passed. */
  lateStatuses?: string[];
  /** URL parameters the page was opened with (status, filters, sort, q). */
  params: Record<string, string>;
  /** Server-rendered first page, only on full page loads (so the HTML is complete). */
  initial: { rows: Row[]; labels: Labels; total: number } | null;
  /** When the server rendered the page: a router refresh (after a change) makes the list re-sync. */
  renderedAt: number;
}

/** Turns a URL value into the stored representation of a field (Rappen, 0/1, numbers). */
function stored(field: FieldDef, raw: string): unknown {
  switch (field.type) {
    case "money":
      return Math.round(Number(raw) * 100);
    case "boolean":
      return raw === "true" || raw === "1" ? 1 : 0;
    case "int":
    case "decimal":
    case "percent":
    case "ref":
      return Number(raw);
    default:
      return raw;
  }
}

type Clause = { field: FieldDef; op: string; raw: string };

function clausesFrom(params: Record<string, string>, fields: FieldDef[]): Clause[] {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const out: Clause[] = [];
  for (const [key, raw] of Object.entries(params)) {
    if (["q", "sort", "dir", "page", "per_page", "limit", "offset", "tenant"].includes(key) || raw === "") continue;
    let field = byName.get(key);
    let op = "eq";
    if (!field) {
      const m = /^(.*)_(gte|lte|gt|lt|in|ne|null)$/.exec(key);
      if (!m) continue;
      field = byName.get(m[1]);
      op = m[2];
    }
    if (!field || field.type === "json" || field.type === "text") continue;
    out.push({ field, op, raw });
  }
  return out;
}

/**
 * Any module's list, rendered from the local copy (TanStack DB): opening it,
 * searching, filtering and sorting never wait for the network. The copy is
 * revalidated in the background on every visit.
 */
export function LocalResourceList(props: LocalListProps) {
  const { tenant, resource, columns, fields, statusField, filterFields, defaultSort, canCreate, label, softDelete, empty, lateStatuses, initial, renderedAt } = props;
  const t = useT();
  const router = useRouter();
  const { queryClient } = useLocalData();
  const collection = useMemo(() => recordsCollection(queryClient, tenant, resource), [queryClient, tenant, resource]);
  const snapshot = useQuery({ queryKey: recordsKey(tenant, resource), queryFn: ({ signal }) => fetchRecords(tenant, resource, signal) });

  const [q, setQ] = useState(props.params.q ?? "");
  const [filters, setFilters] = useState<Record<string, string>>(() => {
    const { q: _q, sort: _s, dir: _d, page: _p, ...rest } = props.params;
    return rest;
  });
  const [sort, setSort] = useState(props.params.sort ?? defaultSort.field);
  const [dir, setDir] = useState<"asc" | "desc">((props.params.dir as "asc" | "desc") ?? (props.params.sort ? "asc" : defaultSort.dir));
  const [limit, setLimit] = useState(STEP);
  const search = useRef<HTMLInputElement>(null);
  const base = `/${tenant}/${resource}`;

  // Revalidate on every visit and after every refresh; the local copy is shown meanwhile.
  useEffect(() => {
    void collection.utils.refetch();
  }, [collection, renderedAt]);

  // Keep the address shareable without a server round trip.
  useEffect(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
    if (q) p.set("q", q);
    if (sort !== defaultSort.field || dir !== defaultSort.dir) {
      p.set("sort", sort);
      p.set("dir", dir);
    }
    const next = `${base}${p.size ? `?${p}` : ""}`;
    if (next !== `${location.pathname}${location.search}`) window.history.replaceState(window.history.state, "", next);
    setLimit(STEP);
  }, [filters, q, sort, dir, base, defaultSort.field, defaultSort.dir]);

  const clauses = useMemo(() => clausesFrom(filters, fields), [filters, fields]);
  const needle = q.trim().toLowerCase();

  const live = useLiveQuery({
    query: (qb) => {
      let query = qb.from({ r: collection });
      for (const { field, op, raw } of clauses) {
        query = query.where(({ r }) => {
          const col = (r as unknown as Record<string, Parameters<typeof eq>[0]>)[field.name];
          if (field.type === "tags") return ilike(col as never, `%${raw}%`);
          switch (op) {
            case "gte":
              return gte(col, stored(field, raw));
            case "lte":
              return lte(col, stored(field, raw));
            case "gt":
              return gt(col, stored(field, raw));
            case "lt":
              return lt(col, stored(field, raw));
            case "ne":
              return or(isNull(col), not(eq(col, stored(field, raw))));
            case "null":
              return raw === "false" || raw === "0" ? not(isNull(col)) : isNull(col);
            case "in":
              return inArray(col, raw.split(",").map((v) => stored(field, v.trim())));
            default:
              return eq(col, stored(field, raw));
          }
        });
      }
      if (needle) query = query.where(({ r }) => (/^\d+$/.test(needle) ? or(ilike(r._search, `%${needle}%`), eq(r.id, Number(needle))) : ilike(r._search, `%${needle}%`)));
      return query
        .orderBy(({ r }) => (r as unknown as Record<string, Parameters<typeof eq>[0]>)[sort], dir)
        .orderBy(({ r }) => r.id, "desc");
    },
  });

  const ready = live.isReady && snapshot.data !== undefined;
  const rows: Row[] = ready ? (live.data as LocalRow[]) : (initial?.rows ?? []);
  const labels: Labels = ready ? snapshot.data!.labels : (initial?.labels ?? {});
  const total = ready ? rows.length : (initial?.total ?? 0);
  const failed = !ready && !initial && snapshot.isError;
  const loading = !ready && !initial && !failed;
  const truncated = ready && !snapshot.data!.complete;

  const money = columns.filter((c) => c.type === "money").map((c) => c.name);
  // Before the local copy is here, only the first page is known: no total rather than a wrong one.
  // Drafts and cancelled records are not money yet or no longer: next to real ones they don't count.
  const counted = useMemo(() => {
    const real = statusField ? rows.filter((r) => !["draft", "cancelled"].includes(String(r[statusField.name]))) : rows;
    return real.length ? real : rows;
  }, [rows, statusField]);
  const totals = useMemo(() => (money.length && rows.length && ready && !truncated ? sumByCurrency(counted, money) : null), [counted, rows, ready, truncated, money.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const totalLabel = counted.length === rows.length ? t("Total") : t("Total without drafts and cancelled");
  const visibility = useMemo(() => columnClasses(columns, statusField?.name), [columns, statusField?.name]);
  const card = useMemo(() => cardColumns(columns, statusField?.name), [columns, statusField?.name]);

  const shown = rows.slice(0, limit);
  const now = today();
  const status = statusField ? (filters[statusField.name] ?? null) : null;
  const setFilter = (name: string, value: string | null) =>
    setFilters((f) => {
      const next = { ...f };
      if (value === null) delete next[name];
      else next[name] = value;
      return next;
    });
  const clearFilters = () => {
    setFilters({});
    setQ("");
  };
  const lateDays = (row: Row) => {
    const due = row.due_date as string | null;
    return statusField && lateStatuses?.includes(String(row[statusField.name])) && due && due < now ? daysBetween(due, now) : 0;
  };

  // Filters a link brought along that have no control on this page (a period, an account, …).
  const offPage = clauses.filter(({ field }) => field.name !== statusField?.name && !filterFields.some((f) => f.name === field.name));
  const clauseText = ({ field, op, raw }: Clause) => {
    const show = (v: string) =>
      field.type === "date" || field.type === "datetime"
        ? formatDate(v)
        : field.type === "boolean"
          ? t(v === "true" || v === "1" ? "Yes" : "No")
          : (field.options?.find((o) => o.value === v)?.label ?? labels[field.name]?.[v] ?? v);
    if (op === "null") return `${field.label}: ${t(raw === "false" || raw === "0" ? "Yes" : "No")}`;
    const sign = { gte: "≥", lte: "≤", gt: ">", lt: "<", ne: "≠" }[op];
    return `${field.label}${sign ? ` ${sign}` : ":"} ${raw.split(op === "in" ? "," : "\u0000").map(show).join(", ")}`;
  };
  const clauseKey = ({ field, op }: Clause) => (op === "eq" ? field.name : `${field.name}_${op}`);

  const exportHref = useMemo(() => {
    const p = new URLSearchParams({ format: "xlsx", tenant });
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
    if (q.trim()) p.set("q", q.trim());
    p.set("sort", sort);
    p.set("dir", dir);
    return `/api/v1/${resource}?${p}`;
  }, [filters, q, sort, dir, resource, tenant]);

  // Superhuman-style keys: j/k (or ↓/↑) move, Enter opens, / searches, c creates. Moving puts the
  // focus on the row's link, so Enter is the browser's own and never competes with a focused button.
  useEffect(() => {
    const links = () => [...document.querySelectorAll<HTMLAnchorElement>("a[data-row-link]")].filter((a) => a.offsetParent !== null);
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement;
      if (e.key === "Escape" && target === search.current) return search.current?.blur();
      if (e.metaKey || e.ctrlKey || e.altKey || target.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu], [role=listbox], [popover]")) return;
      const onRow = target.closest("a[data-row-link]");
      const arrow = e.key === "ArrowDown" || e.key === "ArrowUp";
      // Arrows belong to whatever has the focus, unless that is a row or nothing at all.
      if (arrow && !onRow && target !== document.body) return;
      if (e.key === "/") {
        e.preventDefault();
        search.current?.focus();
      } else if (e.key === "j" || e.key === "k" || arrow) {
        const all = links();
        if (!all.length) return;
        e.preventDefault();
        const at = onRow ? all.indexOf(onRow as HTMLAnchorElement) : -1;
        const next = all[Math.min(Math.max(at + (e.key === "j" || e.key === "ArrowDown" ? 1 : -1), 0), all.length - 1)];
        next.focus({ preventScroll: true });
        next.closest("[data-row]")?.scrollIntoView({ block: "nearest" });
        prefetchPage(router, next.pathname);
      } else if (e.key === "o" && onRow) {
        e.preventDefault();
        router.push((onRow as HTMLAnchorElement).pathname);
      } else if (e.key === "c" && canCreate) {
        e.preventDefault();
        router.push(`${base}/new`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [base, router, canCreate]);

  // Render more rows as the end of the table comes into view.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setLimit((l) => l + STEP);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [rows.length]);

  return (
    <div className="space-y-4">
      {statusField?.options && (
        <div className="no-scrollbar -mt-1 flex gap-1 overflow-x-auto border-b" role="group" aria-label={statusField.label}>
          {[{ value: null as string | null, label: t("All") }, ...statusField.options].map((o) => {
            const active = status === o.value;
            return (
              <button
                key={o.value ?? "all"}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(statusField.name, o.value)}
                className={cn(
                  "border-b-2 px-3 pb-2.5 text-sm whitespace-nowrap transition-colors",
                  active ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="w-full sm:w-72">
          <InputGroupAddon>{snapshot.isFetching && !ready ? <Spinner /> : <Search />}</InputGroupAddon>
          <InputGroupInput ref={search} type="search" aria-label={t("Search…")} placeholder={t("Search…")} value={q} onChange={(e) => setQ(e.target.value)} />
          {q ? (
            <InputGroupAddon align="inline-end">
              <button type="button" onClick={() => setQ("")} aria-label={t("Clear search")} className="hover:text-foreground -m-1.5 p-1.5">
                <X className="size-4" />
              </button>
            </InputGroupAddon>
          ) : (
            <InputGroupAddon align="inline-end" className="hidden sm:flex">
              <kbd className="text-muted-foreground rounded border px-1.5 text-[10px]">/</kbd>
            </InputGroupAddon>
          )}
        </InputGroup>
        {filterFields.map((f) => (
          <Select key={f.name} value={filters[f.name] ?? ALL} onValueChange={(v) => setFilter(f.name, v === ALL ? null : v)}>
            <SelectTrigger size="sm" aria-label={f.label} className="h-8 min-w-32">
              <Filter className="size-3.5 opacity-60" />
              <SelectValue placeholder={f.label} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{f.label}</SelectItem>
              {f.type === "boolean" ? (
                <>
                  <SelectItem value="true">{f.label}: {t("Yes")}</SelectItem>
                  <SelectItem value="false">{f.label}: {t("No")}</SelectItem>
                </>
              ) : (
                (f.options ?? []).map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
        ))}
        {offPage.map((c) => (
          <button
            key={clauseKey(c)}
            type="button"
            onClick={() => setFilter(clauseKey(c), null)}
            title={t("Remove filter")}
            className="bg-primary/10 text-primary hover:bg-primary/15 inline-flex h-8 max-w-full items-center gap-1.5 rounded-full px-3 text-sm"
          >
            <span className="truncate">{clauseText(c)}</span>
            <X className="size-3.5 shrink-0" aria-label={t("Remove filter")} />
          </button>
        ))}
        {(q || clauses.length > 0) && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            {t("Clear filters")}
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {softDelete && (
            <Button variant="ghost" size="sm" render={<Link href={`${base}?archived=include`} />}>
              {t("Show archived")}
            </Button>
          )}
          <Button variant="outline" size="sm" render={<a href={exportHref} />}>
            <Download /> {t("Export to Excel")}
          </Button>
        </div>
      </div>

      {failed && (
        <div className="neu-card flex flex-col items-center gap-3 px-6 py-12 text-center">
          <CloudOff className="text-muted-foreground size-8" />
          <div>
            <p className="font-display text-base font-semibold">{t("This list could not be loaded.")}</p>
            <p className="text-muted-foreground text-sm">{t("Check your connection, then try again.")}</p>
          </div>
          <Button variant="outline" size="sm" disabled={snapshot.isFetching} onClick={() => void snapshot.refetch()}>
            {snapshot.isFetching ? <Spinner /> : <RefreshCw />} {t("Try again")}
          </Button>
        </div>
      )}

      {/* Phones: one card per row, so the amount is never off to the side. */}
      {!failed && shown.length > 0 && (
        <ul className="neu-card divide-y overflow-hidden sm:hidden">
          {shown.map((row) => {
            const late = lateDays(row);
            return (
              <li key={String(row.id)} data-row={String(row.id)} className="has-focus-visible:bg-accent/70 active:bg-accent/70 relative flex items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0 space-y-1">
                  <Link href={`${base}/${row.id}`} data-row-link className="block truncate font-medium outline-none after:absolute after:inset-0">
                    <CellValue field={card.headline} value={row[card.headline.name]} labels={labels} />
                  </Link>
                  <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    {card.details
                      .filter((c) => row[c.name] !== null && row[c.name] !== "" && row[c.name] !== undefined)
                      .map((c) => (
                        <span key={c.name} className="max-w-48 truncate">
                          <CellValue field={c} value={row[c.name]} labels={labels} />
                        </span>
                      ))}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {card.amount && (
                    <span className="font-medium">
                      {card.amount.type === "money" && row.currency_code && row.currency_code !== "CHF" ? <span className="text-muted-foreground text-xs">{String(row.currency_code)} </span> : null}
                      <CellValue field={card.amount} value={row[card.amount.name]} labels={labels} />
                    </span>
                  )}
                  {statusField && <CellValue field={statusField} value={row[statusField.name]} labels={labels} />}
                  {late ? <span className="text-destructive text-xs font-medium">{t("late {n}d", { n: late })}</span> : null}
                </div>
              </li>
            );
          })}
          {totals && card.amount && totals[card.amount.name] && (
            <li className="bg-muted/40 flex items-baseline justify-between gap-3 px-4 py-3 text-sm font-semibold">
              <span>{totalLabel}</span>
              <span className="num text-right">
                {formatSums(totals[card.amount.name]).map((line) => (
                  <span key={line} className="block">
                    {line}
                  </span>
                ))}
              </span>
            </li>
          )}
        </ul>
      )}

      <div className={cn("neu-card @container overflow-hidden", failed && "hidden", shown.length > 0 && "max-sm:hidden")}>
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow className="hover:bg-transparent">
              {columns.map((c) => {
                const numeric = isNumericField(c);
                const active = sort === c.name;
                return (
                  <TableHead
                    key={c.name}
                    aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
                    className={cn("h-10 text-xs font-semibold tracking-wide text-muted-foreground uppercase", numeric && "text-right", visibility[c.name])}
                  >
                    <span className={cn("inline-flex items-center gap-1", numeric && "flex-row-reverse")}>
                      <button
                        type="button"
                        onClick={() => {
                          if (active) setDir(dir === "asc" ? "desc" : "asc");
                          else {
                            setSort(c.name);
                            setDir("asc");
                          }
                        }}
                        className={cn("inline-flex items-center gap-1 uppercase hover:text-foreground", numeric && "flex-row-reverse")}
                      >
                        {c.label}
                        {active ? dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : <ArrowUpDown className="size-3 opacity-30" />}
                      </button>
                      {c.term && <TermHint id={c.term} className="normal-case" />}
                    </span>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              Array.from({ length: 8 }, (_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  {columns.map((c) => (
                    <TableCell key={c.name} className={cn("py-3", visibility[c.name])}>
                      <div className="bg-muted h-3.5 w-3/4 animate-pulse rounded" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : shown.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columns.length} className="h-40 text-center text-muted-foreground">
                  {q || clauses.length ? (
                    <div className="flex flex-col items-center gap-3 py-6">
                      <p>{t("Nothing found")}</p>
                      <Button variant="outline" size="sm" onClick={clearFilters}>
                        <X /> {t("Clear filters")}
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-3 py-6">
                      <Batzi mood={(empty?.mood as "sleepy") ?? "sleepy"} className="size-16" />
                      <div>
                        <p className="font-display text-foreground text-base font-semibold">{empty?.title ?? t("Nothing here yet")}</p>
                        {empty?.text && <p className="mx-auto max-w-sm text-sm">{empty.text}</p>}
                      </div>
                      {canCreate && (
                        <Button variant="outline" size="sm" render={<Link href={`${base}/new`} />}>
                          <Plus /> {t("Create the first one")}
                        </Button>
                      )}
                    </div>
                  )}
                </TableCell>
              </TableRow>
            ) : (
              shown.map((row) => {
                const href = `${base}/${row.id}`;
                const late = lateDays(row);
                return (
                  <TableRow
                    key={String(row.id)}
                    data-row={String(row.id)}
                    className="has-[[data-row-link]:focus-visible]:bg-accent/70 has-[[data-row-link]:focus-visible]:outline-primary/50 relative scroll-my-16 cursor-pointer has-[[data-row-link]:focus-visible]:outline-2 has-[[data-row-link]:focus-visible]:-outline-offset-2"
                  >
                    {columns.map((c, i) => (
                      <TableCell key={c.name} className={cn("py-2.5", isNumericField(c) && "text-right", "max-w-72 truncate", visibility[c.name])}>
                        {i === 0 ? (
                          <Link href={href} data-row-link className="outline-none after:absolute after:inset-0">
                            <CellValue field={c} value={row[c.name]} labels={labels} />
                          </Link>
                        ) : (
                          <>
                            {c.type === "money" && row.currency_code && row.currency_code !== "CHF" && row[c.name] !== null ? (
                              <span className="text-muted-foreground text-xs">{String(row.currency_code)} </span>
                            ) : null}
                            <CellValue field={c} value={row[c.name]} labels={labels} tenant={tenant} />
                          </>
                        )}
                        {late && c.name === statusField?.name ? (
                          <Badge variant="outline" className="border-destructive/25 bg-destructive/10 text-destructive ml-1.5 font-medium">
                            {t("late {n}d", { n: late })}
                          </Badge>
                        ) : null}
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })
            )}
          </TableBody>
          {totals && shown.length > 0 && (
            <TableFooter className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                {columns.map((c, i) => (
                  <TableCell key={c.name} className={cn("py-2.5 align-top font-semibold", i === 0 && "max-w-0 overflow-visible whitespace-nowrap", isNumericField(c) && "text-right num", visibility[c.name])}>
                    {i === 0
                      ? totalLabel
                      : totals[c.name] &&
                        formatSums(totals[c.name]).map((line) => (
                          <span key={line} className="block">
                            {line}
                          </span>
                        ))}
                  </TableCell>
                ))}
              </TableRow>
            </TableFooter>
          )}
        </Table>
      </div>
      <div ref={sentinel} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span aria-live="polite">
          {t(total === 1 ? "{n} record" : "{n} records", { n: total })}
          {truncated && ` · ${t("the latest {n} are on this device", { n: MAX_LOCAL_ROWS })}`}
          {ready && snapshot.isError && ` · ${t("not up to date: no connection")}`}
        </span>
        <span className="hidden gap-3 sm:flex">
          <span><kbd className="rounded border px-1">j</kbd> <kbd className="rounded border px-1">k</kbd> {t("move")}</span>
          <span><kbd className="rounded border px-1">↵</kbd> {t("open")}</span>
          {canCreate && <span><kbd className="rounded border px-1">c</kbd> {t("create")}</span>}
          <span><kbd className="rounded border px-1">/</kbd> {t("search")}</span>
        </span>
      </div>
    </div>
  );
}
