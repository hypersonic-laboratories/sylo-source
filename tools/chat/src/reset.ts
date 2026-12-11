// `--reset`: asks the edge to clear the user's Sylo, through the dev-only route beside `/connect`.
import type { Paint, Target } from "./render.ts";

/** `/dev/reset` on the host `/connect` is on: https for wss, http for ws. */
export function resetUrl(connectUrl: string): string {
  const url = new URL(connectUrl);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = "/dev/reset";
  url.search = "";
  url.hash = "";
  return url.href;
}

/** The status the edge answered, or undefined when it couldn't be reached in time. */
export async function requestReset(connectUrl: string, token: string, timeoutMs: number): Promise<number | undefined> {
  try {
    const response = await fetch(resetUrl(connectUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return undefined;
  }
}

/** What to print for the edge's answer. */
export function resetLines(status: number | undefined, target: Target, paint: Paint): string[] {
  switch (status) {
    case 204:
      return [`Cleared ${target.user}'s Sylo on ${target.host}: the thread, its notes and everything else it held.`];
    case 401:
      return [paint("red", `! ${target.host} refused ${target.tokenSource} (HTTP 401)`)];
    case 404:
      return [paint("red", `! ${target.host} offers no reset: production never does, nor does an edge deployed before it could`)];
    case undefined:
      return [paint("red", `! couldn't reach ${target.host}`)];
    default:
      return [paint("red", `! ${target.host} answered the reset with HTTP ${status}`)];
  }
}
