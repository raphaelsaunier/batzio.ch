"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useT } from "@batzio/i18n/react";

/** The form on screen that has unsaved changes, if any. */
let guard: ((go: () => void) => void) | null = null;

/** Goes on at once, or once the person agreed to lose what they typed. For everything that isn't a link. */
export function leave(go: () => void) {
  if (guard) guard(go);
  else go();
}

/** Put this into a form: while `when` holds, leaving the page asks first. */
export function LeaveGuard({ when }: { when: boolean }) {
  const t = useT();
  const router = useRouter();
  const [next, setNext] = useState<(() => void) | null>(null);

  useEffect(() => {
    if (!when) return;
    const ask = (go: () => void) => setNext(() => go);
    guard = ask;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? (e.target.closest("a[href]") as HTMLAnchorElement | null) : null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download") || a.origin !== location.origin || a.pathname.startsWith("/api/")) return;
      if (a.pathname === location.pathname && a.search === location.search) return;
      e.preventDefault();
      e.stopPropagation();
      ask(() => router.push(`${a.pathname}${a.search}${a.hash}`));
    };
    window.addEventListener("beforeunload", onUnload);
    // Before the link's own handler, which would navigate.
    window.addEventListener("click", onClick, true);
    return () => {
      if (guard === ask) guard = null;
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("click", onClick, true);
    };
  }, [when, router]);

  return (
    <AlertDialog open={!!next} onOpenChange={(open) => !open && setNext(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Continue without saving?")}</AlertDialogTitle>
          <AlertDialogDescription>{t("What you changed on this page is not saved yet and would be lost.")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("Keep editing")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              guard = null;
              next?.();
            }}
          >
            {t("Discard changes")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
