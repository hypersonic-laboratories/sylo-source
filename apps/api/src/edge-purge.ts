// The backend's one call to the edge (docs/specs/backend-api/v1.md, rule 122): once it purged an account, it asks the edge's `edge_purge` to
// wipe the person's Durable Object and key-release object, with a purge token its session-token key signs, which the edge checks with the
// public keys it already holds. The token goes in a header and nowhere else; only the answer's status is kept.
import { purgeTarget } from "@sylo/protocol/api/routes";
import type { SessionTokens } from "./auth/tokens.ts";
import type { EdgeWipe } from "./v1/deletion.ts";

/** How long the edge has to wipe both objects before this pass gives up on the account; the next pass asks again. */
const WIPE_TIMEOUT_MS = 30_000;

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export function edgeWipe(origin: string, tokens: SessionTokens, now: () => number, fetchFn: FetchFn = (url, init) => fetch(url, init)): EdgeWipe {
  return async (purged) => {
    const token = tokens.purgeToken(purged, now());
    try {
      const response = await fetchFn(`${origin}${purgeTarget(purged.account)}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(WIPE_TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.status === 200 ? { ok: true } : { ok: false, status: response.status };
    } catch {
      return { ok: false, status: 0 };
    }
  };
}
