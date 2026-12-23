// The edge's health check: a request with no token and no body, which says whether the phone reaches the edge at all. The connection asks it
// while its socket isn't open (./connection.ts), since a phone has no event for the network coming back or going away without a native module
// (NetInfo or expo-network), and adding one needs a new build of the app. An edge that answers says the failure was something else.
import { SERVER_PROOF_PATH } from "@sylo/protocol/server-proof";

const PROBE_TIMEOUT_MS = 1500;

/** The edge's health check beside the connection's address: `wss://host/connect` asks `https://host/health`. */
export function healthUrlOf(url: string): string | undefined {
  // read, never set: React Native's URL reads its parts but sets none of them
  const parsed = URL.parse(url);
  if (parsed === null || parsed.host === "") {
    return undefined;
  }
  return `${parsed.protocol === "ws:" ? "http:" : "https:"}//${parsed.host}/health`;
}

/** What asking the edge came to: `reached` (anything answered), `failed` (the request failed at once: no route, no DNS), or `timeout` (nothing in time). */
export type HealthResult = "reached" | "failed" | "timeout";

/** Asks the edge's health check, giving up after a moment. A slow answer and a failed request are told apart: only the second is surely no network. */
export function healthCheck(url: string, timeoutMs: number = PROBE_TIMEOUT_MS): () => Promise<HealthResult> {
  return async () => {
    const controller = new AbortController();
    let isTimedOut = false;
    const timer = setTimeout(() => {
      isTimedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      await fetch(url, { method: "GET", cache: "no-store", signal: controller.signal });
      return "reached";
    } catch {
      return isTimedOut ? "timeout" : "failed";
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * The health check a chat's connection asks, where it asks one. A phone's, as it hears of no network change. The desktop window's only when pinned
 * to the server at `server` (its origin): the web hears the browser's network events, but that server's restart refuses the tokens it issued before,
 * and the connection hands a refused token back only on the health check's word (./connection.ts `#closedUnopened`). A browser tab, and the window
 * on Sylo's own servers, ask none, as before.
 *
 * The window's page is another origin, so its check must be an answer it can read. A server's `/health` is not one: it is the backend's, same-origin,
 * and refuses another origin even an opaque read (`Cross-Origin-Resource-Policy`). Its proof's route is, on every server since the route's first
 * release (crypto objects spec, rule 370): the edge answers a GET there with a 404 open to any page, makes no proof and counts none against the
 * source's limit. So the window is told its server is reached only by its edge's own answer; until the edge answers, the front door's refusal, which
 * no page may read, is no network.
 */
export function chatProbe(platform: string, url: string, server: string | undefined): (() => Promise<HealthResult>) | undefined {
  if (platform === "web") {
    return server === undefined ? undefined : healthCheck(`${server}${SERVER_PROOF_PATH}`);
  }
  const health = healthUrlOf(url);
  return health === undefined ? undefined : healthCheck(health);
}

/** Whether anything answered. */
export function healthProbe(url: string, timeoutMs: number = PROBE_TIMEOUT_MS): () => Promise<boolean> {
  const check = healthCheck(url, timeoutMs);
  return async () => (await check()) === "reached";
}
