// The key page's response headers (crypto objects Security considerations; backend API rule 147): its own origin, framed by the app's and, on
// production and staging, under HQ's too (HQ frames the app; a browser checks every ancestor), running only its own script and the crypto
// core's WebAssembly, fetching nothing but its own files, and allowed the passkey and nothing else.

import type { Origins } from "./config.ts";

/** The WebSocket origin of an https one: the same host under `wss:`. */
export function socketOrigin(origin: string): string {
  return origin.replace(/^https:/, "wss:");
}

/** Who may frame the page: the app, and HQ where the deployment names it. HQ is our own origin behind Access; an ancestor of another origin can't
 * read the page, can't ask for an assertion of its relying party (the page's own host), and can't cover its button unseen (src/page/visible.ts). */
function frameAncestors(origins: Origins): readonly string[] {
  return origins.hq === undefined ? [origins.app] : [origins.app, origins.hq];
}

/** The content policy: nothing but the page's own script, styles and module; framed only by the app, alone or inside HQ. Trusted Types are
 * required, so no string ever becomes script or markup through a DOM sink but the one policy, `keys-sw`, which gives `/sw.js` alone to
 * `navigator.serviceWorker.register` (src/page/register.ts). connect-src is the page's own origin, for the crypto core's module, which the
 * script fetches checked against its hash, and the backend's and the edge's https origins, which the page calls itself (the join's relay and
 * the device's routes, so the app's origin never carries them), and the edge's wss origin, which the fill connection (src/page/connection.ts) is. */
export function contentPolicy(origins: Origins): string {
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self'",
    `connect-src 'self' ${origins.api} ${origins.edge} ${socketOrigin(origins.edge)}`,
    "worker-src 'self'",
    "manifest-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    `frame-ancestors ${frameAncestors(origins).join(" ")}`,
    "require-trusted-types-for 'script'",
    "trusted-types keys-sw",
  ].join("; ");
}

/** Every response's headers. HSTS without preload or subdomains, as the app's: preload can't be taken back. COOP `same-origin` severs any
 * window that opens the page from it; CORP `same-site` lets only our own sites load what it serves. */
export function securityHeaders(origins: Origins): Record<string, string> {
  return {
    "Content-Security-Policy": contentPolicy(origins),
    "Strict-Transport-Security": "max-age=31536000",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-site",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy":
      "publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), clipboard-read=(), clipboard-write=()",
    "Cache-Control": "no-store",
  };
}
