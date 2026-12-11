// A backend request that failed, for the app's log: which route (its pattern, no id, no query), what status came back and how long it took.
// Wraps the `fetch` the app's backend calls go through, so every one is seen in one place, and changes nothing about it.
import type { AppLog } from "./app-log.ts";

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** A path segment worth keeping: a lower-case word, as the routes are spelled. Anything else (digits, capitals, a long run) is an id, a code or a name, and becomes `_`. */
const WORD = /^[a-z][a-z_-]{0,23}$/;

/** `url`'s path as a code: `/v1/devices/3f9a/approve` is `v1.devices._.approve`. Never the host, the query or the fragment. */
export function routeCode(url: string): string {
  const path = URL.parse(url, "https://base.invalid")?.pathname ?? "";
  const segments = path.split("/").filter((segment) => segment !== "");
  const code = segments.map((segment) => (/^v\d{1,2}$/.test(segment) || WORD.test(segment) ? segment : "_")).join(".");
  return code === "" ? "root" : code.slice(0, 64);
}

/** `fetchFn` writing a `net.failed` entry for each call that threw (status 0) or got a 4xx or 5xx answer. */
export function watchRequests(fetchFn: FetchFn, log: AppLog, now: () => number = Date.now): FetchFn {
  return async (url, init) => {
    const started = now();
    let response: Response;
    try {
      response = await fetchFn(url, init);
    } catch (error) {
      // A call the app itself gave up on is no failure of the network's.
      if (init.signal?.aborted !== true) {
        log.record("net.failed", { route: routeCode(url), status: 0, ms: now() - started });
      }
      throw error;
    }
    if (response.status >= 400) {
      log.record("net.failed", { route: routeCode(url), status: response.status, ms: now() - started });
    }
    return response;
  };
}
