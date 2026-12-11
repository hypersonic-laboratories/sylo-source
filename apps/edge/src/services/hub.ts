// The way to the live Hub (the hub spec, rules 1 to 3): one plain GET of `head`, `index/<hash>` or `blob/<hash>` on the environment's own host, with no cookie, no account and
// no query (rule 2). Public signed data only: what comes back is checked by the keys and hashes the build pins before a byte of it is read, so this carries no trust. A plain
// GET to our own host is no paid call.
import { PRODUCTION_HUB_ORIGIN, STAGING_HUB_ORIGIN } from "@sylo/protocol/deployments";

/** A file of the Hub's `v1/` base: the head, an index or a blob by its hash. Nothing else is ever asked for. */
export type HubPath = "head" | `index/${string}` | `blob/${string}`;

export interface HubSource {
  readonly environment: "production" | "staging";
  /** The file's bytes, or undefined when it could not be had: any failure, a status other than 200, or a file past `maxBytes`. */
  /** `why` is told a content-free reason (`status_404`, `redirect`, `too_large`, or the error's name) when the file could not be had. */
  readonly get: (path: HubPath, maxBytes: number, why?: (reason: string) => void) => Promise<Uint8Array | undefined>;
}

const HOSTS = { production: `${PRODUCTION_HUB_ORIGIN}/v1/`, staging: `${STAGING_HUB_ORIGIN}/v1/` } as const;
const PATH = /^(?:head|(?:index|blob)\/[0-9a-f]{64})$/u;
const TIMEOUT_MS = 5000;

/** The Hub of `environment` over `fetchFn`; the headers are rule 2's and no others. */
export function hubSource(environment: "production" | "staging", fetchFn: typeof fetch = fetch): HubSource {
  return {
    environment,
    get: async (path, maxBytes, why) => {
      if (!PATH.test(path)) {
        why?.("bad_path");
        return undefined;
      }
      try {
        const reply = await fetchFn(`${HOSTS[environment]}${path}`, {
          method: "GET",
          headers: { accept: "application/octet-stream, application/json", "user-agent": "sylo-hub/1" },
          // workerd does not implement "error" (it throws on the call); a redirect is refused below by its status.
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (reply.status !== 200) {
          await reply.body?.cancel();
          why?.(reply.status >= 300 && reply.status < 400 ? "redirect" : `status_${reply.status}`);
          return undefined;
        }
        const bytes = new Uint8Array(await reply.arrayBuffer());
        if (bytes.length > maxBytes) {
          why?.("too_large");
          return undefined;
        }
        return bytes;
      } catch (error) {
        why?.(error instanceof Error ? error.name : "error");
        return undefined;
      }
    },
  };
}

/** The Hub a deployment reads: staging's for staging and local, production's for production; none for a deployment that carries no seed either. */
export function hubFor(environment: string | undefined): HubSource | undefined {
  if (environment === "production") {
    return hubSource("production");
  }
  return environment === "staging" || environment === "local" ? hubSource("staging") : undefined;
}
