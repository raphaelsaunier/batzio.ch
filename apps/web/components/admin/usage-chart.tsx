"use client";

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { formatDate, formatDecimal } from "@batzio/core/format";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { useT } from "@batzio/i18n/react";

const short = (v: number) => (v >= 1_000_000 ? `${formatDecimal(v / 1_000_000, 1)}M` : v >= 1000 ? `${formatDecimal(v / 1000, 1)}k` : String(v));

/** One measure per day. The same numbers follow as a table for screen readers. */
export function UsageChart({ data, label }: { data: { day: string; value: number }[]; label: string }) {
  const t = useT();
  if (!data.some((d) => d.value)) {
    return <p className="flex h-48 items-center justify-center rounded-lg bg-muted/40 text-sm text-muted-foreground">{t("Nothing recorded yet.")}</p>;
  }
  return (
    <>
      <ChartContainer config={{ value: { label, color: "var(--chart-1)" } }} className="aspect-auto h-48 w-full" aria-hidden>
        <BarChart data={data} margin={{ left: 0, right: 4, top: 8 }} barCategoryGap={2}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} fontSize={11} minTickGap={32} tickFormatter={(d: string) => `${Number(d.slice(8))}.${Number(d.slice(5, 7))}.`} />
          <YAxis tickLine={false} axisLine={false} width={44} fontSize={11} allowDecimals={false} tickCount={4} tickFormatter={short} />
          <ChartTooltip
            content={
              <ChartTooltipContent
                hideIndicator
                labelFormatter={(d) => formatDate(String(d))}
                formatter={(value) => (
                  <span className="flex w-full justify-between gap-6">
                    <span className="text-muted-foreground">{label}</span>
                    <span className="font-medium tabular-nums">{formatDecimal(Number(value))}</span>
                  </span>
                )}
              />
            }
          />
          <Bar dataKey="value" fill="var(--color-value)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>
          {data
            .filter((d) => d.value)
            .map((d) => (
              <tr key={d.day}>
                <th scope="row">{formatDate(d.day)}</th>
                <td>{formatDecimal(d.value)}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </>
  );
}
