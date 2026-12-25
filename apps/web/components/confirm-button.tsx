"use client";

import { useState, useTransition, type ComponentProps, type ReactNode } from "react";
import { toast } from "@ui-sdk/react/toast";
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
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@batzio/i18n/react";

type Outcome = { ok: boolean; message?: string; error?: string };

/** A button for something that cannot simply be undone: it asks first, then says how it went. */
export function ConfirmButton({
  title,
  description,
  confirm,
  run,
  onDone,
  icon,
  children,
  destructive = true,
  ...button
}: {
  title: string;
  description: ReactNode;
  /** The verb on the confirming button. */
  confirm: string;
  run: () => Promise<Outcome>;
  onDone?: (outcome: Outcome) => void;
  icon?: ReactNode;
  children?: ReactNode;
  destructive?: boolean;
} & Omit<ComponentProps<typeof Button>, "onClick" | "title" | "children">) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <>
      <Button type="button" {...button} disabled={button.disabled || pending} onClick={() => setOpen(true)}>
        {pending ? <Spinner /> : icon} {children}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant={destructive ? "destructive" : "default"}
              onClick={() =>
                start(async () => {
                  const outcome = await run();
                  if (outcome.ok) toast.success(outcome.message ?? t("Done."));
                  else toast.error(outcome.error ?? t("Action failed."));
                  onDone?.(outcome);
                })
              }
            >
              {confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
