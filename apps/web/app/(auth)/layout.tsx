import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { LocaleSwitcher } from "@/components/i18n/locale-switcher";
import { ExperimentBanner } from "@/components/shell/experiment-banner";
import { getT } from "@/lib/i18n/server";
import { N_ } from "@batzio/i18n";
import { shareMetadata } from "@/lib/share";

const POINTS = [
  N_("Drop a bill, a receipt or a bank statement — Batzi books it"),
  N_("Swiss QR-bills, friendly reminders, VAT return filled in"),
  N_("Real double-entry books for your fiduciary, no jargon for you"),
  N_("Projects, time tracking and Swiss payroll"),
  N_("English, Deutsch, Français, Italiano"),
];

/** Shared links to sign-in and sign-up show the demo company. */
export const generateMetadata = (): Promise<Metadata> => shareMetadata("demo");

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getT();
  return (
    <div className="grid min-h-svh lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="bg-hero text-hero-foreground sticky top-0 hidden h-svh p-12 lg:flex lg:flex-col">
        <Link href="/">
          <Brand />
        </Link>
        <picture className="my-10 flex min-h-0 flex-1 items-center">
          <source type="image/avif" srcSet="/brand/coin-back-720.avif" />
          <source type="image/webp" srcSet="/brand/coin-back-720.webp" />
          <img src="/brand/coin-back-720.png" alt="" className="h-full max-h-[24rem] min-h-0 w-auto max-w-full object-contain" />
        </picture>
        <div className="max-w-md space-y-6">
          <h2 lang="en" className="font-display text-3xl leading-tight font-bold tracking-tight">Accounting, Sweet!</h2>
          <ul className="space-y-3 text-sm text-hero-foreground">
            {POINTS.map((p) => (
              <li key={p} className="flex gap-3">
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-hero-line" />
                {t(p)}
              </li>
            ))}
          </ul>
          <p className="text-xs text-hero-muted">{t("Every company runs on its own isolated database.")}</p>
        </div>
      </aside>
      <main className="relative flex flex-col">
        <ExperimentBanner />
        <div className="relative flex flex-1 items-center justify-center px-4 py-10 sm:px-10">
          <LocaleSwitcher compact className="absolute top-4 right-4" />
          <div className="w-full max-w-md">{children}</div>
        </div>
      </main>
    </div>
  );
}
