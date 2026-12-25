"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@ui-sdk/react/toast";
import { dismissInboxAction } from "@/app/(app)/[tenant]/agent-actions";
import { runRecordAction } from "@/app/(app)/[tenant]/actions";
import { remindOverdueAction } from "@/app/(app)/[tenant]/ops-actions";
import { useBatzi } from "@/components/batzi/batzi-provider";
import { Coin } from "@/components/brand";
import { confetti } from "@/components/fun/confetti";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { formatAmount } from "@batzio/core/format";
import { useT } from "@batzio/i18n/react";
import type { NudgeActionKind } from "@batzio/server/nudges";
import { cn } from "@/lib/utils";

export interface ClientNudgeAction {
  kind: NudgeActionKind;
  label: string;
  href?: string;
  resource?: string;
  id?: number;
  action?: string;
  prompt?: string;
  fileId?: number | null;
  inboxId?: number;
  primary?: boolean;
  agent?: boolean;
}

export interface ClientNudge {
  key: string;
  icon: string;
  tone: "info" | "warning" | "danger" | "success";
  title: string;
  text?: string;
  amount?: number;
  actions: ClientNudgeAction[];
}

const TONE: Record<ClientNudge["tone"], string> = {
  info: "bg-accent text-primary",
  warning: "bg-warning-soft text-warning",
  danger: "bg-destructive-soft text-destructive",
  success: "bg-success-soft text-success",
};

function NudgeRow({ nudge, first }: { nudge: ClientNudge; first: boolean }) {
  const t = useT();
  const router = useRouter();
  const { tenant, agent, ask } = useBatzi();
  const [pending, start] = useTransition();
  const [gone, setGone] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  if (gone) return null;

  const run = (a: ClientNudgeAction) => {
    if (pending) return;
    setActive(a.label);
    start(async () => {
      if (a.kind === "ask" && a.prompt) {
        await ask(a.prompt);
      } else if (a.kind === "process_inbox") {
        await ask("", { fileIds: a.fileId ? [a.fileId] : [], inboxIds: a.inboxId ? [a.inboxId] : [] });
      } else if (a.kind === "dismiss_inbox" && a.inboxId) {
        const ok = await dismissInboxAction(tenant, a.inboxId).then(() => true, () => false);
        if (ok) setGone(true);
        else toast.error(t("That didn’t work. Please try again."));
      } else if (a.kind === "record_action" && a.resource && a.id && a.action) {
        const res = await runRecordAction(tenant, a.resource, a.id, a.action).catch(() => ({ ok: false as const, error: t("No connection. Please check whether it went through before you try again.") }));
        if (res.ok) {
          toast.success(res.message ?? t("Done."));
          confetti({ count: 40 });
          setGone(true);
        } else toast.error(res.error);
      } else if (a.kind === "remind_overdue") {
        const res = await remindOverdueAction(tenant).catch(() => ({ ok: false as const, error: t("No connection. Please check whether it went through before you try again.") }));
        if (res.ok) {
          toast.success(res.message ?? t("Done."));
          setGone(true);
        } else toast.error(res.error);
      }
      router.refresh();
      setActive(null);
    });
  };

  const actions = nudge.actions.filter((a) => agent || !a.agent);
  const main = actions.find((a) => a.primary) ?? actions[0];
  const button = (a: ClientNudgeAction) => {
    const look = a === main ? { variant: first ? ("default" as const) : ("secondary" as const) } : { variant: "ghost" as const, size: "sm" as const, className: "text-primary" };
    return a.kind === "link" && a.href ? (
      <Button key={a.label} {...look} render={<Link href={a.href} target={a.href.startsWith("/api/") ? "_blank" : undefined} />}>
        {a.label}
      </Button>
    ) : (
      <Button key={a.label} {...look} disabled={pending} onClick={() => run(a)}>
        {pending && active === a.label && <Loader2 className="animate-spin" />}
        {a.label}
      </Button>
    );
  };
  const others = actions.filter((a) => a !== main);
  // Most sentences already name the amount.
  const amount = nudge.amount !== undefined && !nudge.text?.includes(formatAmount(nudge.amount)) ? formatAmount(nudge.amount) : null;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 py-4">
      <span className={cn("flex size-10 shrink-0 items-center justify-center self-start rounded-lg", TONE[nudge.tone])}>
        <Icon name={nudge.icon} className="size-5" />
      </span>
      <div className="min-w-0 flex-1 basis-52">
        <h3 className="font-sans text-base leading-snug font-semibold tracking-normal">{nudge.title}</h3>
        {(nudge.text || amount) && (
          <p className="text-muted-foreground line-clamp-3 text-[0.9375rem] leading-snug">
            {nudge.text}
            {amount && <span className="num text-foreground whitespace-nowrap"> CHF {amount}</span>}
          </p>
        )}
        {others.length > 0 && <div className="mt-1 -ml-[13px] flex flex-wrap">{others.map(button)}</div>}
      </div>
      {main && <div className="max-sm:w-full max-sm:pl-14">{button(main)}</div>}
    </li>
  );
}

export function NudgeList({ nudges }: { nudges: ClientNudge[] }) {
  const t = useT();
  if (!nudges.length) {
    return (
      <div className="flex flex-1 items-center gap-4 py-6">
        <Coin className="size-14" />
        <div>
          <p className="text-base font-semibold">{t("All clear. Nothing needs you.")}</p>
          <p className="text-muted-foreground text-[0.9375rem]">{t("Go outside. Batzi will hold the fort.")}</p>
        </div>
      </div>
    );
  }
  return (
    <ul className="divide-y">
      {nudges.map((n, i) => (
        <NudgeRow key={n.key} nudge={n} first={i === 0} />
      ))}
    </ul>
  );
}
