import handler from "vinext/server/fetch-handler";
import { handleEmail } from "@batzio/server/http";
import { NAVIGATION_HEADER } from "../lib/navigation";

/** Set on every answer unless the route chose its own. */
const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "geolocation=(), payment=(), usb=()",
  "Content-Security-Policy": "base-uri 'self'; object-src 'none'; frame-ancestors 'self'",
};

function secured(response: Response, https: boolean): Response {
  // Upgrades (WebSocket in development) cannot be copied.
  if (response.status === 101) return response;
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) if (!copy.headers.has(name)) copy.headers.set(name, value);
  if (https) copy.headers.set("Strict-Transport-Security", "max-age=31536000");
  return copy;
}

/**
 * Worker entry: the vinext app handles HTTP; email() receives mail routed to
 * the company inbox addresses by Cloudflare Email Routing.
 */
export default {
  ...handler,
  async fetch(...[request, ...rest]: Parameters<typeof handler.fetch>) {
    // Flag client-side navigations so layouts can leave out what the browser already holds.
    if (request.headers.get("rsc") === "1") {
      const headers = new Headers(request.headers);
      headers.set(NAVIGATION_HEADER, "1");
      request = new Request(request, { headers });
    }
    return secured(await handler.fetch(request, ...rest), new URL(request.url).protocol === "https:");
  },
  email: handleEmail,
};
