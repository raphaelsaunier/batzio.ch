import { cn } from "@/lib/utils";

/** The Batzio coin: the brand mark, and Batzi's face. It spins while Batzi works. */
export function Coin({ className, working }: { className?: string; working?: boolean }) {
  return (
    <picture className={cn("inline-block size-8 shrink-0 rounded-full", working && "motion-safe:animate-coin", className)}>
      <source type="image/avif" srcSet="/brand/coin-front-160.avif" />
      <source type="image/webp" srcSet="/brand/coin-front-160.webp" />
      <img src="/brand/coin-front-160.png" alt="" width={160} height={160} className="size-full" />
    </picture>
  );
}

export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <Coin />
      <span className="font-display text-[1.375rem] leading-none font-bold tracking-[-0.02em]">Batzio</span>
    </span>
  );
}
