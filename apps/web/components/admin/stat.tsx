import { TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

export function StatGrid({ children }: { children: React.ReactNode }) {
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{children}</dl>;
}

export function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "warning" }) {
  return (
    <div className={cn("flex flex-col gap-1 rounded-xl border bg-card p-4 shadow-xs", tone === "warning" && "border-warning/50 bg-warning/10")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="num text-2xl font-semibold tracking-tight">{value}</dd>
      {hint && (
        <dd className="flex items-center gap-1 text-xs text-muted-foreground">
          {tone === "warning" && <TriangleAlert className="size-3 shrink-0" />} {hint}
        </dd>
      )}
    </div>
  );
}
