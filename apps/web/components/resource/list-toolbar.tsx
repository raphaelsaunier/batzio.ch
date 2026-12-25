"use client";

import { Download, Filter, Search, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { FieldDef } from "@batzio/server/resources/types";
import { useT } from "@batzio/i18n/react";

const ALL = "__all";

export function ListToolbar({
  filters,
  exportHref,
  archivable,
  children,
}: {
  filters: FieldDef[];
  exportHref?: string;
  archivable?: boolean;
  children?: React.ReactNode;
}) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [pending, startTransition] = useTransition();
  // Picked filter values, shown at once while the URL catches up.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const search = params.toString();
  useEffect(() => setPicked({}), [search]);

  const push = (mutate: (p: URLSearchParams) => void) => {
    const next = new URLSearchParams(params.toString());
    mutate(next);
    next.delete("page");
    startTransition(() => router.replace(`${pathname}?${next.toString()}`));
  };

  const filterValue = (name: string) => picked[name] ?? params.get(name) ?? ALL;
  const pick = (name: string, v: string | null) => {
    if (v === null) return;
    setPicked((s) => ({ ...s, [name]: v }));
    push((p) => (v === ALL ? p.delete(name) : p.set(name, v)));
  };

  useEffect(() => {
    if ((params.get("q") ?? "") === q) return;
    const t = setTimeout(() => push((p) => (q ? p.set("q", q) : p.delete("q"))), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const active = filters.filter((f) => params.get(f.name));

  return (
    <div className="flex flex-wrap items-center gap-2">
      <InputGroup className="w-full sm:w-72">
        <InputGroupAddon>{pending ? <Spinner /> : <Search />}</InputGroupAddon>
        <InputGroupInput type="search" aria-label={t("Search…")} placeholder={t("Search…")} value={q} onChange={(e) => setQ(e.target.value)} />
        {q && (
          <InputGroupAddon align="inline-end">
            <button type="button" onClick={() => setQ("")} aria-label={t("Clear search")}>
              <X className="size-4" />
            </button>
          </InputGroupAddon>
        )}
      </InputGroup>
      {filters.map((f) => (
        <Select key={f.name} value={filterValue(f.name)} onValueChange={(v) => pick(f.name, v)}>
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
      {archivable && (
        <Select value={filterValue("archived")} onValueChange={(v) => pick("archived", v)}>
          <SelectTrigger size="sm" aria-label={t("Show archived")} className="h-8">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("Active")}</SelectItem>
            <SelectItem value="include">{t("Active & archived")}</SelectItem>
            <SelectItem value="only">{t("Archived")}</SelectItem>
          </SelectContent>
        </Select>
      )}
      {active.length > 0 && (
        <Button variant="ghost" size="sm" onClick={() => push((p) => active.forEach((f) => p.delete(f.name)))}>
          <X /> {t("Clear filters")}
        </Button>
      )}
      <div className="ml-auto flex items-center gap-2">
        {children}
        {exportHref && (
          <Button
            variant="outline"
            size="sm"
            render={<a href={`${exportHref}${exportHref.includes("?") ? "&" : "?"}${new URLSearchParams([...params.entries()].filter(([k]) => k !== "page")).toString()}`} />}
          >
            <Download /> {t("Export to Excel")}
          </Button>
        )}
      </div>
    </div>
  );
}
