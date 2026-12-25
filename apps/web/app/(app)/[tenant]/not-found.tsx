import Link from "next/link";
import { Problem } from "@/components/shell/problem";
import { Button } from "@/components/ui/button";
import { getT } from "@/lib/i18n/server";

export default async function NotFound() {
  const t = await getT();
  return (
    <Problem title={t("This page doesn’t exist.")} text={t("The link may be old, the record may have been deleted, or you don’t have access to it.")}>
      <Button render={<Link href="/" />}>{t("To the start page")}</Button>
    </Problem>
  );
}
