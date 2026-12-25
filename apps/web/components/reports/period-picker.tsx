"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { today } from "@batzio/core/format";
import type { TFunction } from "@batzio/i18n";
import { useT } from "@batzio/i18n/react";

export interface PickerYear {
  label: string;
  from: string;
  to: string;
}

interface Preset {
  id: string;
  label: string;
  from: string;
  to: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

function presets(t: TFunction, years: PickerYear[], mode: "range" | "date"): Preset[] {
  const now = today();
  const y = Number(now.slice(0, 4));
  const m = Number(now.slice(5, 7)) - 1;
  const q = Math.floor(m / 3);
  const range = (y1: number, m1: number, months: number) => ({ from: iso(new Date(Date.UTC(y1, m1, 1))), to: iso(new Date(Date.UTC(y1, m1 + months, 0))) });
  const quarter = (n: number) => {
    const start = new Date(Date.UTC(y, n * 3, 1));
    return { label: t("Quarter {q}, {y}", { q: start.getUTCMonth() / 3 + 1, y: start.getUTCFullYear() }), ...range(y, n * 3, 3) };
  };
  const list = years.length ? years : [y, y - 1].map((v) => ({ label: String(v), ...range(v, 0, 12) }));
  if (mode === "date") {
    const month = range(y, m - 1, 1);
    return [
      { id: "today", label: t("Today"), from: now, to: now },
      { id: "last_month", label: t("End of last month"), from: month.to, to: month.to },
      ...list.map((v) => ({ id: `year-${v.from}`, label: t("End of {y}", { y: v.label }), from: v.to, to: v.to })),
    ];
  }
  return [
    ...list.map((v) => ({ id: `year-${v.from}`, label: t("Year {y}", { y: v.label }), from: v.from, to: v.to })),
    { id: "quarter", ...quarter(q) },
    { id: "last_quarter", ...quarter(q - 1) },
    { id: "month", label: t("This month"), ...range(y, m, 1) },
    { id: "last_month", label: t("Last month"), ...range(y, m - 1, 1) },
  ];
}

export function PeriodPicker({ mode = "range", from, to, years = [] }: { mode?: "range" | "date"; from?: string; to?: string; years?: PickerYear[] }) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const shownFrom = mode === "date" ? to : from;
  const [first, setFirst] = useState(shownFrom ?? "");
  const [last, setLast] = useState(to ?? "");
  const all = presets(t, years, mode);
  const current = all.find((p) => p.from === shownFrom && p.to === to)?.id ?? "custom";
  // The Select shows the pick at once; the URL (and so `current`) only follows after router.replace.
  const [preset, setPreset] = useState(current);
  useEffect(() => setPreset(current), [current]);
  useEffect(() => {
    setFirst(shownFrom ?? "");
    setLast(to ?? "");
  }, [shownFrom, to]);

  const backwards = mode === "range" && !!first && !!last && first > last;
  const apply = (a: string, b: string) => {
    if (!b || (mode === "range" && (!a || a > b))) return;
    const next = new URLSearchParams(params.toString());
    next.delete("page");
    if (mode === "date") next.set("date", b);
    else {
      next.set("from", a);
      next.set("to", b);
    }
    start(() => router.replace(`${pathname}?${next.toString()}`));
  };

  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <Select
        value={preset}
        onValueChange={(id) => {
          const p = all.find((x) => x.id === id);
          if (!p) return;
          setPreset(p.id);
          setFirst(p.from);
          setLast(p.to);
          apply(p.from, p.to);
        }}
      >
        <SelectTrigger className="h-8 w-44" aria-label={mode === "date" ? t("Date") : t("Period")}>
          <SelectValue placeholder={t("Custom")} />
        </SelectTrigger>
        <SelectContent>
          {all.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.label}
            </SelectItem>
          ))}
          {preset === "custom" && (
            <SelectItem value="custom" disabled>
              {t("Custom")}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          apply(first, last);
        }}
      >
        {mode === "range" && (
          <>
            <Input type="date" required value={first} onChange={(e) => setFirst(e.target.value)} className="h-8 w-36" aria-label={t("From")} aria-invalid={backwards} />
            <span className="text-muted-foreground">–</span>
          </>
        )}
        <Input type="date" required value={last} onChange={(e) => setLast(e.target.value)} className="h-8 w-36" aria-label={mode === "date" ? t("Date") : t("To")} aria-invalid={backwards} />
        {(first !== shownFrom || last !== to || pending) && (
          <Button type="submit" size="sm" variant="outline" disabled={pending || backwards}>
            {pending && <Spinner />} {t("Apply")}
          </Button>
        )}
        {backwards && <span className="text-destructive text-xs">{t("The period ends before it starts.")}</span>}
      </form>
    </div>
  );
}
