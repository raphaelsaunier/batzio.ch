"use client";

import { ArrowUp, Loader2, Paperclip, Sparkles, X, Zap } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "@ui-sdk/react/toast";
import { planQuickAction, runQuickAction } from "@/app/(app)/[tenant]/agent-actions";
import { confetti } from "@/components/fun/confetti";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import type { QuickPlan } from "@batzio/server/agent/quick";
import { formatAmount } from "@batzio/core/format";
import { useMsg, useT } from "@batzio/i18n/react";
import { cn } from "@/lib/utils";
import { useBatzi } from "./batzi-provider";

type Attached = { id: number; name: string; mime: string | null };

export { QUICK_EXAMPLES as EXAMPLES } from "@batzio/server/agent/quick";
import { QUICK_EXAMPLES as EXAMPLES } from "@batzio/server/agent/quick";

/** One sentence, any language: a live preview for quick ones, Batzi for everything else. */
export function Composer({ className, compact }: { className?: string; compact?: boolean }) {
  const t = useT();
  const m = useMsg();
  const { tenant, agent, ask, busy, upload } = useBatzi();
  const [text, setText] = useState("");
  // A plan belongs to the sentence it was made for; while typing goes on, the old one doesn’t count.
  const [planned, setPlanned] = useState<{ text: string; plan: QuickPlan } | null>(null);
  const plan = planned?.plan ?? null;
  const current = planned?.text === text;
  const [files, setFiles] = useState<Attached[]>([]);
  const [uploading, setUploading] = useState(false);
  const [running, startRun] = useTransition();
  const [over, setOver] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (files.length || text.trim().length < 3) {
      setPlanned(null);
      return;
    }
    let latest = true;
    const handle = setTimeout(() => {
      planQuickAction(tenant, text)
        .then((p) => latest && setPlanned(p && { text, plan: p }))
        .catch(() => latest && setPlanned(null));
    }, 220);
    return () => {
      latest = false;
      clearTimeout(handle);
    };
  }, [text, files.length, tenant]);

  useEffect(() => {
    const onPrefill = (e: Event) => {
      const el = input.current;
      // Only the visible composer takes it.
      if (!el || !el.offsetParent) return;
      setText((e as CustomEvent<string>).detail);
      el.focus();
    };
    window.addEventListener("batzio:prefill", onPrefill);
    return () => window.removeEventListener("batzio:prefill", onPrefill);
  }, []);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const attach = async (list: File[]) => {
    if (!list.length) return;
    setUploading(true);
    try {
      const stored = await upload(list);
      setFiles((f) => [...f, ...stored]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
    }
  };

  const working = useRef(false);
  const runPlan = (actionId: string) => {
    if (working.current || !current) return;
    working.current = true;
    startRun(async () => {
      const res = await runQuickAction(tenant, text, actionId)
        .catch(() => ({ ok: false as const, error: t("No connection. Please check whether it went through before you try again.") }))
        .finally(() => (working.current = false));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const o = res.outcome;
      toast.success(m(o.message), {
        action: o.record ? { label: t("Open"), href: `/${tenant}/${o.record.resource}/${o.record.id}` } : undefined,
      });
      if (o.celebrate) confetti();
      setText("");
      setPlanned(null);
    });
  };

  const send = async () => {
    const value = text.trim();
    if (busy || running || uploading || (!value && !files.length)) return;
    if (!agent) {
      // Still reading the sentence: the preview is a moment away.
      if (!current && value.length >= 3 && plan) return;
      const primary = plan?.actions.find((a) => a.primary);
      if (primary && !plan?.warnings.length) return runPlan(primary.id);
      toast.info(t("Batzi is napping (no API key). Try a quick sentence like “paid 12.50 for coffee”."));
      return;
    }
    const sent = files;
    setText("");
    setFiles([]);
    setPlanned(null);
    await ask(value, { fileIds: sent.map((f) => f.id), files: sent });
  };

  return (
    <div className={cn("space-y-2", className)}>
      {plan && (
        <div className="bg-accent animate-in fade-in slide-in-from-bottom-1 rounded-xl p-4">
          <div className="flex items-start gap-2">
            <Zap className="text-primary mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-display text-sm font-semibold">{m(plan.headline)}</p>
              {plan.details.map((d, i) => (
                <p key={i} className="text-muted-foreground truncate text-xs">
                  {m(d)}
                </p>
              ))}
              {plan.warnings.map((w, i) => (
                <p key={i} className="text-warning mt-1 text-xs">
                  {m(w)}
                </p>
              ))}
            </div>
            {plan.total !== undefined && <span className="font-display num shrink-0 text-sm font-semibold">CHF {formatAmount(plan.total)}</span>}
          </div>
          {plan.actions.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {plan.actions.map((a) => (
                <Button key={a.id} size="sm" variant={a.primary ? "default" : "outline"} disabled={running || !current} onClick={() => runPlan(a.id)}>
                  {running && a.primary ? <Loader2 className="animate-spin" /> : a.primary ? <Zap /> : null}
                  {m(a.label)}
                </Button>
              ))}
              <span className="text-muted-foreground text-[11px]">{agent ? t("or press Enter to let Batzi handle it") : t("instant, no AI needed")}</span>
            </div>
          )}
        </div>
      )}
      <div
        data-batzi-composer
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes("Files")) {
            e.preventDefault();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void attach(Array.from(e.dataTransfer.files));
        }}
        className={cn(
          "focus-within:ring-ring/50 relative flex flex-wrap items-end rounded-xl p-2 transition-shadow focus-within:ring-3", compact ? "bg-muted" : "bg-card",
          over && "ring-primary ring-2",
        )}
      >
        {files.length > 0 && (
          <div className="flex w-full flex-wrap gap-1.5 px-2 pt-1 pb-1.5">
            {files.map((f) => (
              <span key={f.id} className="bg-secondary inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs">
                {f.name}
                <button type="button" className="-m-1 p-1" aria-label={t("Remove {name}", { name: f.name })} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}>
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        {!compact && <Sparkles aria-hidden className="text-primary mx-2 my-2.5 size-5 shrink-0 self-start max-sm:hidden" />}
        <textarea
          ref={input}
          rows={1}
          aria-label={t("Tell Batzi…")}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const pasted = Array.from(e.clipboardData.files);
            if (pasted.length) {
              e.preventDefault();
              void attach(pasted);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={agent ? t("Tell Batzi anything — or drop a file…") : t("Type a quick sentence: “invoice Muster AG 3h consulting at 180”")}
          className={cn("placeholder:text-muted-foreground block min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-base leading-6 outline-none")}
        />
        <div className="flex items-center gap-1.5">
          <input ref={picker} type="file" multiple hidden onChange={(e) => void attach(Array.from(e.target.files ?? []))} />
          <Button type="button" size="icon" variant="ghost" className="size-10" aria-label={t("Attach files")} title={t("Drop or paste files anywhere")} disabled={!agent || uploading} onClick={() => picker.current?.click()}>
            {uploading ? <Loader2 className="animate-spin" /> : <Paperclip />}
          </Button>
          {!compact && <Kbd className="max-sm:hidden">⌘J</Kbd>}
          <Button type="button" size="icon" className="size-10" aria-label={t("Send")} disabled={busy || running || uploading || (!text.trim() && !files.length)} onClick={() => void send()}>
            {busy || running ? <Loader2 className="animate-spin" /> : <ArrowUp />}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Puts text into the nearest composer (Today console or the Batzi panel). */
export function prefill(text: string) {
  window.dispatchEvent(new CustomEvent("batzio:prefill", { detail: text }));
}

export function ExampleChips({ className }: { className?: string }) {
  const t = useT();
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)}>
      {EXAMPLES.map((e) => (
        <button key={e} type="button" onClick={() => prefill(t(e))} className="bg-secondary text-secondary-foreground hover:bg-accent rounded-full px-3 py-1 text-left text-[0.8125rem] transition-colors pointer-coarse:py-1.5">
          {t(e)}
        </button>
      ))}
    </div>
  );
}
