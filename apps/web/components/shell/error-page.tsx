"use client";

import { useEffect } from "react";
import { Problem } from "@/components/shell/problem";
import { Button } from "@/components/ui/button";
import { useT } from "@batzio/i18n/react";

/** What an `error.tsx` shows: nothing technical, but a reference that can be found in the logs. */
export function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT();
  useEffect(() => console.error(error), [error]);
  return (
    <Problem title={t("Something went wrong on this page.")} text={t("Your books are safe. Try again; if it keeps happening, tell us what you were doing.")} detail={error.digest ? t("Reference: {id}", { id: error.digest }) : undefined}>
      <Button onClick={reset}>{t("Try again")}</Button>
      <Button variant="outline" onClick={() => location.assign("/")}>
        {t("To the start page")}
      </Button>
    </Problem>
  );
}
