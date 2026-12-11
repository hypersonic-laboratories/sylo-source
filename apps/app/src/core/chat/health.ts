// The edge's health check: a request with no token and no body, which says whether the phone reaches the edge at all. The connection asks it
// while its socket isn't open (./connection.ts), since a phone has no event for the network coming back or going away without a native module
// (NetInfo or expo-network), and adding one needs a new build of the app. An edge that answers says the failure was something else.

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

/** Whether anything answered. */
export function healthProbe(url: string, timeoutMs: number = PROBE_TIMEOUT_MS): () => Promise<boolean> {
  const check = healthCheck(url, timeoutMs);
  return async () => (await check()) === "reached";
}
