"use client";

import { Area, AreaChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CountUp } from "@/components/fun/count-up";
import { Term } from "@/components/i18n/term";
import { formatAmount, formatDate, today } from "@batzio/core/format";
import { intlLocale } from "@batzio/i18n";
import { useLocale, useT } from "@batzio/i18n/react";
import type { MoneyWeather as Weather } from "@batzio/server/nudges";

/** Cash today in large figures, and where it is heading over the next eight weeks. */
export function MoneyWeather({ weather }: { weather: Weather }) {
  const t = useT();
  const locale = useLocale();
  const day = (iso: string, month: "long" | "short") => new Intl.DateTimeFormat(intlLocale(locale), { day: "numeric", month, timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  const forecast =
    weather.mood === "rainy"
      ? t("Rain ahead: cash could dip to CHF {amount} around {date}.", { amount: formatAmount(weather.low.balance), date: formatDate(weather.low.week) })
      : weather.mood === "cloudy"
        ? t("Cloudy: more is going out than coming in over the next 8 weeks.")
        : t("Sunny: you’re covered for the next 8 weeks.");
  const data = weather.weeks.map((w) => ({ week: w.week, balance: w.balance / 100 }));
  const balances = data.map((d) => d.balance);
  const span = Math.max(...balances) - Math.min(...balances) || Math.abs(balances[0]) || 1;
  // The lowest week gets a mark, unless that is today: its figure is already the headline.
  const low = data.findIndex((d) => d.week === weather.low.week);
  return (
    <section className="bg-hero text-hero-foreground @container overflow-hidden rounded-2xl">
      <div className="grid @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="flex flex-col justify-between gap-5 p-6 @3xl:p-8">
          <div>
            <h2 className="font-sans text-base font-normal tracking-normal">
              <Term id="liquidity">{t("Cash on {date}", { date: day(today(), "long") })}</Term>
            </h2>
            <p className="font-display text-[clamp(2.5rem,13cqw,4.5rem)] leading-[1.1] font-semibold tracking-[-0.015em] whitespace-nowrap">
              <CountUp cents={weather.cash} />
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="max-w-sm text-[1.0625rem] leading-snug">{forecast}</p>
            <p className="text-hero-muted num text-sm">
              {t("next 8 weeks")}: +{formatAmount(weather.incoming)} {t("in")}, −{formatAmount(weather.outgoing)} {t("out")}
            </p>
          </div>
        </div>
        <div className="h-36 min-w-0 @3xl:h-full @3xl:min-h-52">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 24, right: 0, bottom: 0, left: 0 }}>
              <XAxis dataKey="week" hide />
              <YAxis hide domain={[Math.min(...balances) - span * 0.55, Math.max(...balances)]} />
              {weather.low.balance < 0 && <ReferenceLine y={0} stroke="var(--hero-muted)" strokeDasharray="3 3" />}
              <Tooltip
                cursor={{ stroke: "var(--hero-line)", strokeOpacity: 0.5 }}
                content={({ active, payload }) =>
                  active && payload?.length ? (
                    <div className="bg-popover text-popover-foreground shadow-float num rounded-md px-2.5 py-1.5 text-xs">
                      {t("{amount} on {date}", { amount: formatAmount(Math.round(Number(payload[0].value) * 100)), date: day(String(payload[0].payload.week), "short") })}
                    </div>
                  ) : null
                }
              />
              <Area type="linear" dataKey="balance" stroke="var(--hero-line)" strokeWidth={3} strokeLinejoin="round" fill="var(--hero-fill)" fillOpacity={1} activeDot={{ r: 5, fill: "#fff", stroke: "var(--hero-line)", strokeWidth: 3 }} isAnimationActive={false} />
              {low > 0 && (
                <ReferenceDot
                  x={data[low].week}
                  y={data[low].balance}
                  r={5.5}
                  fill="#fff"
                  stroke="var(--hero-line)"
                  strokeWidth={3}
                  label={{
                    value: t("{amount} on {date}", { amount: formatAmount(weather.low.balance).replace(/\.\d\d$/, ""), date: day(weather.low.week, "short") }),
                    position: low === data.length - 1 ? "left" : "bottom",
                    offset: 12,
                    fill: "#fff",
                    fontSize: 14,
                  }}
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </section>
  );
}
