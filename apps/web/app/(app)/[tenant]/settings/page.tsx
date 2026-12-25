import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { InboxCard } from "@/components/settings/inbox-card";
import { SequenceRow, SettingsForm } from "@/components/settings/settings-form";
import { PageBody, PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { masterDataLinks } from "@batzio/server/navigation";
import { getT } from "@/lib/i18n/server";
import { translateField } from "@batzio/server/resources/client";
import { f } from "@batzio/server/resources/fields";
import { ACCOUNTING_FIELDS, COMPANY_FIELDS, TEXT_LABELS } from "@batzio/server/admin";
import { N_ } from "@batzio/i18n";
import { canCtx } from "@batzio/server/ctx";
import { DEFAULT_SEQUENCES, previewNumber, type SequenceRow as Seq } from "@batzio/server/numbering";
import { documentTextPreview, getSettings } from "@batzio/server/settings";
import { tenantCtx } from "@/lib/server/session";
import { ensureInboxToken, inboxAddress } from "@batzio/server/email/inbound";
import { getEnv } from "@batzio/server/env";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("Settings") };
}

export default async function SettingsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  const ctx = await tenantCtx(tenant);
  const t = await getT();
  const canWrite = canCtx(ctx, "settings", "write");
  const env = getEnv();
  const address = env.EMAIL_DOMAIN ? inboxAddress({ slug: tenant, inbox_token: await ensureInboxToken(ctx.control, ctx.tenant.id) }, env.EMAIL_DOMAIN) : null;
  const [company, accounting, texts] = await Promise.all([getSettings(ctx, "company"), getSettings(ctx, "accounting"), getSettings(ctx, "texts")]);
  const sequences = await ctx.db.all<Seq>("SELECT * FROM sequences");
  const lang = company.language;
  const textFields = (Object.keys(TEXT_LABELS) as (keyof typeof TEXT_LABELS)[]).map((k) =>
    translateField(f.text(k, TEXT_LABELS[k], { span: 3 }), t),
  ).map((x) => ({ ...x, description: t("Default: “{text}…” (in each document’s language)", { text: documentTextPreview(lang, x.name) }) }));

  return (
    <>
      <PageHeader title={t("Settings")} description={t("Or just tell Batzi: “change our address”, “invoices due in 20 days”, “number invoices RE-2026-001”.")} />
      <PageBody>
        <nav className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label={t("Settings")}>
          {(
            [
              { area: "users", title: N_("Users & roles"), href: "settings/users", icon: "Users", description: N_("Who works here, and what they may see and do.") },
              { area: "settings", title: N_("Connections"), href: "settings/api", icon: "KeyRound", description: N_("Claude, ChatGPT and your own tools, with the access you choose.") },
              { area: "settings", title: N_("Move in"), href: "settings/import", icon: "Truck", description: N_("Bring your books over from another program.") },
              { area: "audit", title: N_("Audit log"), href: "audit_log", icon: "ShieldCheck", description: N_("Who changed what, and when.") },
            ] as const
          )
            .filter((l) => canCtx(ctx, l.area, "read"))
            .map((l) => (
              <Link key={l.href} href={`/${tenant}/${l.href}`} className="neu-card hover:border-primary/40 flex items-start gap-3 p-4 transition-colors">
                <span className="bg-accent text-accent-foreground flex size-9 shrink-0 items-center justify-center rounded-lg">
                  <Icon name={l.icon} className="size-4.5" />
                </span>
                <span>
                  <span className="block text-sm font-semibold">{t(l.title)}</span>
                  <span className="text-muted-foreground block text-xs">{t(l.description)}</span>
                </span>
              </Link>
            ))}
        </nav>
        <Card>
          <CardHeader>
            <CardTitle>{t("Batzi & inbox")}</CardTitle>
            <CardDescription>{t("Everything here can also be set up by talking to Batzi or dropping a file.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <InboxCard tenant={tenant} address={address} agent={!!env.ANTHROPIC_API_KEY} canWrite={canWrite} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("Company profile")}</CardTitle>
            <CardDescription>{t("Shown on documents, QR-bills and payment files.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <SettingsForm tenant={tenant} group="company" fields={COMPANY_FIELDS.map((x) => translateField(x, t))} initial={company as unknown as Record<string, unknown>} disabled={!canWrite} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("Accounting & VAT")}</CardTitle>
            <CardDescription>{t("Defaults for documents, rounding and reminders.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <SettingsForm
              tenant={tenant}
              group="accounting"
              fields={ACCOUNTING_FIELDS.map((x) => translateField(x, t))}
              initial={{ ...accounting, chf_rounding: accounting.chf_rounding === 0.01 ? "0.01" : "0.05" } as unknown as Record<string, unknown>}
              disabled={!canWrite}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("Document texts")}</CardTitle>
            <CardDescription>{t("Leave empty to use the built-in texts in the customer’s language (DE/FR/IT/EN).")}</CardDescription>
          </CardHeader>
          <CardContent>
            <SettingsForm tenant={tenant} group="texts" fields={textFields} initial={texts as unknown as Record<string, unknown>} disabled={!canWrite} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("Number formats")}</CardTitle>
            <CardDescription>
              {t("Placeholders:")} <code>{"{YYYY}"}</code>, <code>{"{YY}"}</code>, <code>{"{MM}"}</code> {t("and a counter like")} <code>{"{####}"}</code>. {t("Formats with a year restart every year.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {await Promise.all(
              DEFAULT_SEQUENCES.map(async (d) => {
                const s = sequences.find((x) => x.key === d.key);
                return (
                  <SequenceRow
                    key={d.key}
                    tenant={tenant}
                    sequenceKey={d.key}
                    label={t(d.label)}
                    format={s?.format ?? d.format}
                    nextValue={s?.next_value ?? d.start ?? 1}
                    preview={await previewNumber(ctx, d.key)}
                    disabled={!canWrite}
                  />
                );
              }),
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("Master data")}</CardTitle>
            <CardDescription>{t("Lists used throughout Batzio.")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {masterDataLinks(tenant, ctx.role).map((l) => (
              <Link key={l.href} href={l.href} className="flex items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground">
                  <Icon name={l.icon} className="size-4" />
                </span>
                <span>
                  <span className="block text-sm font-medium">{t(l.title)}</span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{t(l.description)}</span>
                </span>
              </Link>
            ))}
            {[
              { title: N_("Chart of accounts"), href: `/${tenant}/accounts`, icon: "BookOpen", description: N_("Ledger accounts (Swiss SME chart).") },
              { title: N_("VAT codes"), href: `/${tenant}/taxes`, icon: "Percent", description: N_("VAT rates, accounts and form digits.") },
              { title: N_("Business years"), href: `/${tenant}/business_years`, icon: "CalendarRange", description: N_("Open and close financial years.") },
              { title: N_("Bank accounts"), href: `/${tenant}/bank_accounts`, icon: "Landmark", description: N_("IBAN, QR-IBAN and ledger accounts.") },
            ].map((l) => (
              <Link key={l.href} href={l.href} className="flex items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground">
                  <Icon name={l.icon} className="size-4" />
                </span>
                <span>
                  <span className="block text-sm font-medium">{t(l.title)}</span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{t(l.description)}</span>
                </span>
              </Link>
            ))}
          </CardContent>
        </Card>
      </PageBody>
    </>
  );
}
