import { Batzi } from "@/components/fun/batzi";

/** A page that says what went wrong and offers the way on. */
export function Problem({ title, text, detail, children }: { title: string; text: string; detail?: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-[70svh] max-w-md flex-col items-center justify-center gap-4 px-6 py-16 text-center">
      <Batzi mood="thinking" className="size-24" />
      <h1 className="font-display text-2xl font-semibold text-balance">{title}</h1>
      <p className="text-muted-foreground text-sm text-pretty">{text}</p>
      <div className="flex flex-wrap justify-center gap-2 pt-2">{children}</div>
      {detail && <p className="text-muted-foreground font-mono text-xs">{detail}</p>}
    </main>
  );
}
