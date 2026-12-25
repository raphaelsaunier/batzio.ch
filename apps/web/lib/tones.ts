import type { Tone } from "@batzio/server/resources/types";
import type { badgeVariants } from "@/components/ui/badge";
import type { VariantProps } from "class-variance-authority";

/** The badge a status option's tone gets. */
export const TONE_BADGE: Record<Tone, NonNullable<VariantProps<typeof badgeVariants>["variant"]>> = {
  neutral: "neutral",
  muted: "neutral",
  info: "info",
  primary: "info",
  success: "success",
  warning: "warning",
  danger: "destructive",
};
