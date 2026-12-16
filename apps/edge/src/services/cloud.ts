// The services of a Sylo in the cloud: Cloudflare's, from the Worker's bindings. The only other places these are chosen are `home.ts` and `standalone.ts`.
import { type CountsDataset, countsInto } from "../analytics/counts.ts";
import { imagesFromEnv } from "../images.ts";
import { type MusicEnv, musicMakersFromEnv } from "../model/music-make.ts";
import { UNCENSORED_BOUNDARY } from "../model/uncensored.ts";
import { type NewsPool, poolReader } from "../news-pool.ts";
import { hubFor } from "./hub.ts";
import { peerRoute, type SyloOf } from "./peers.ts";
import { KEPT_TOTALS, notHere, OUTBOUND, type Services } from "./services.ts";

export interface CloudServicesEnv extends MusicEnv {
  readonly SYLO_ENV?: string | undefined;
  /** `off`: no live Hub is read (the tests have no network to it, and a turn would wait out its timeout); anything else reads the deployment's own. */
  readonly HUB_LIVE?: string | undefined;
  readonly IMAGES?: ImagesBinding | undefined;
  readonly COUNTS?: CountsDataset | undefined;
  readonly NEWS_POOL?: DurableObjectNamespace<NewsPool> | undefined;
}

/** `sylo` is the way to a Sylo's object by its name, which the object itself hands over (`syloStub`): the route between two Sylos goes through it. */
export function cloudServices(env: CloudServicesEnv, sylo?: SyloOf): Services {
  return {
    images: imagesFromEnv(env) ?? notHere("not_configured"),
    localModel: notHere("cloud"),
    newsPool: poolReader(env.NEWS_POOL) ?? notHere("not_configured"),
    keeperReports: notHere("cloud"),
    counts: env.COUNTS === undefined ? notHere("not_configured") : countsInto(env.COUNTS),
    // No provider yet: the cloud fills these when its places and flight-status commands land.
    places: notHere("not_configured"),
    flights: notHere("not_configured"),
    music: musicMakersFromEnv(env) ?? notHere("not_configured"),
    // The boundary is always here; what it builds is refused until the contract list, the key and the account allow it (`uncensoredConfig`).
    uncensored: UNCENSORED_BOUNDARY,
    keptTotals: KEPT_TOTALS,
    planSource: "own",
    customRuns: (kind) => (kind === "remote" ? { runs: "sylo" } : notHere("not_configured")),
    hub: (env.HUB_LIVE === "off" ? undefined : hubFor(env.SYLO_ENV)) ?? notHere("not_configured"),
    // Whether a box is there to reach right now is the container's, or a local Docker's, to say (`reachBox`).
    ownBrowser: { runs: "box" },
    ownComputer: { runs: "box" },
    computers: { reaches: "hosts" },
    receipts: { against: "key_set" },
    backendTransport: OUTBOUND,
    // Sylo's own deployments have no server key: their instances are made with no server, and no proof is asked of them.
    serverIdentity: notHere("cloud"),
    peers: peerRoute(env.SYLO_ENV, sylo) ?? notHere("not_configured"),
    // Cloudflare's rate limiting bindings count the open routes here (`PLACE_LIMIT`, `HOME_LIMIT`), read where the routes are: the edge counts nothing itself.
    sourceLimits: notHere("cloud"),
  };
}
