import { Brand } from "@/components/brand";

export function AuthHeading({ title, text }: { title: string; text?: string }) {
  return (
    <>
      <Brand className="lg:hidden" />
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {text && <p className="text-sm text-muted-foreground">{text}</p>}
      </div>
    </>
  );
}
