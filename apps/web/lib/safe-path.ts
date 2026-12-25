/** A path on this site to continue to, or null: never another origin, whatever the link says. */
export function safePath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/")) return null;
  try {
    // The browser's own rules decide: "//host", "/\\host" and "/\thost" all leave the site.
    const base = "https://batzio.invalid";
    const url = new URL(next, base);
    return url.origin === base ? `${url.pathname}${url.search}${url.hash}` : null;
  } catch {
    return null;
  }
}
