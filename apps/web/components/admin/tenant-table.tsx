"use client";

import { ArrowDown, ArrowUp, Search } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { formatBytes, formatDate, formatDecimal } from "@batzio/core/format";
import type { TenantOverview } from "@batzio/server/operator";
import { TenantStatus } from "@/components/admin/tenant-actions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { useT } from "@batzio/i18n/react";

type Column = { key: string; label: string; value: (t: TenantOverview) => string | number; show: (t: TenantOverview) => React.ReactNode; numeric?: boolean };

const count = (n: number | undefined) => (n === undefined ? "–" : formatDecimal(n));
const storage = (t: TenantOverview) => (t.stats?.file_bytes === undefined ? -1 : t.stats.file_bytes + (t.stats.db_bytes ?? 0));

export function TenantTable({ tenants }: { tenants: TenantOverview[] }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "last", dir: -1 });
  const columns: Column[] = [
    {
      key: "name",
      label: t("Company"),
      value: (x) => x.name.toLowerCase(),
      show: (x) => (
        <span className="flex items-center gap-2">
          <span className="min-w-0">
            {/* The link covers the whole row. */}
            <Link href={`/admin/${x.id}`} className="block max-w-64 truncate font-medium after:absolute after:inset-0">
              {x.name}
            </Link>
            <span className="block max-w-64 truncate text-xs text-muted-foreground">{x.owner_email ?? `/${x.slug}`}</span>
          </span>
          {(x.status === "suspended" || x.stats?.error) && <TenantStatus status={x.status} error={x.stats?.error} />}
        </span>
      ),
    },
    { key: "last", label: t("Last used"), value: (x) => x.last_day ?? "", show: (x) => (x.last_day ? formatDate(x.last_day) : <span className="text-muted-foreground">{t("Never")}</span>) },
    { key: "members", label: t("People"), numeric: true, value: (x) => x.members, show: (x) => formatDecimal(x.members) },
    { key: "requests", label: t("Requests"), numeric: true, value: (x) => x.requests, show: (x) => formatDecimal(x.requests) },
    { key: "tokens", label: t("Tokens"), numeric: true, value: (x) => x.agent_tokens, show: (x) => formatDecimal(x.agent_tokens) },
    { key: "mails", label: t("Mails"), numeric: true, value: (x) => x.mails, show: (x) => formatDecimal(x.mails) },
    { key: "entries", label: t("Journal entries"), numeric: true, value: (x) => x.stats?.entries ?? -1, show: (x) => count(x.stats?.entries) },
    { key: "storage", label: t("Storage"), numeric: true, value: storage, show: (x) => (storage(x) < 0 ? "–" : formatBytes(storage(x))) },
    { key: "created", label: t("Created"), value: (x) => x.created_at, show: (x) => formatDate(x.created_at.slice(0, 10)) },
  ];
  const rows = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const value = columns.find((c) => c.key === sort.key)!.value;
    return tenants
      .filter((x) => words.every((w) => `${x.name} ${x.slug} ${x.owner_name ?? ""} ${x.owner_email ?? ""}`.toLowerCase().includes(w)))
      .sort((a, b) => {
        const [x, y] = [value(a), value(b)];
        return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.name.localeCompare(b.name);
      });
    // The columns only change with the language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenants, query, sort]);
  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle>{t("Companies")}</CardTitle>
        <InputGroup className="w-full sm:w-72">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Name, address or owner")} aria-label={t("Search companies")} />
        </InputGroup>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((c) => {
                const active = sort.key === c.key;
                return (
                  <TableHead key={c.key} aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : undefined} className={cn(c.numeric && "text-right")}>
                    <button
                      type="button"
                      className={cn("inline-flex h-8 items-center gap-1 rounded-sm hover:text-foreground", !active && "text-muted-foreground", c.numeric && "flex-row-reverse")}
                      onClick={() => setSort(active ? { key: c.key, dir: sort.dir === 1 ? -1 : 1 } : { key: c.key, dir: c.key === "name" ? 1 : -1 })}
                    >
                      {c.label}
                      {active && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                    </button>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((x) => (
              <TableRow key={x.id} className="relative">
                {columns.map((c) => (
                  <TableCell key={c.key} className={cn(c.numeric && "num text-right")}>
                    {c.show(x)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
            {!rows.length && (
              <TableRow>
                <TableCell colSpan={columns.length} className="py-10 text-center text-muted-foreground">
                  {tenants.length ? t("No company matches “{query}”.", { query }) : t("No companies yet.")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <p className="mt-3 text-xs text-muted-foreground">{t("Requests, tokens and mails cover the last 30 days.")}</p>
      </CardContent>
    </Card>
  );
}
