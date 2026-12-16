// The services of a Sylo on a person's computer, where nothing of ours is bound: what a home does in the cloud's place, or its word that it has none. The
// docs' table says the same in words (`docs/architecture/home.md`, "How it differs from the cloud").
import type { ReportsEnv } from "../errors.ts";
import type { HomeGatewayEnv } from "../model/home-gateway.ts";
import type { LocalEnv } from "../model/local.ts";
import { gatewayPool } from "./home-pool.ts";
import { hubFor } from "./hub.ts";
import { sandboxedImages } from "./image-sandbox.ts";
import { notHere, type Services } from "./services.ts";

export interface HomeImagesEnv {
  readonly LOADER?: WorkerLoader | undefined;
  /** The picture engine's code and its library, from a home's configuration: both or neither. */
  readonly HOME_IMAGE_SANDBOX?: string | undefined;
  readonly HOME_IMAGE_WASM?: ArrayBuffer | undefined;
}

export function homeServices(env: LocalEnv & HomeImagesEnv & HomeGatewayEnv & ReportsEnv & { readonly HOME_ENVIRONMENT?: string | undefined }): Services {
  const { LOADER, HOME_IMAGE_SANDBOX, HOME_IMAGE_WASM } = env;
  const hasEngine = LOADER !== undefined && HOME_IMAGE_SANDBOX !== undefined && HOME_IMAGE_WASM !== undefined;
  return {
    images: hasEngine ? sandboxedImages(LOADER, HOME_IMAGE_SANDBOX, HOME_IMAGE_WASM) : notHere("home"),
    localModel: env.HOME_LOCAL ?? notHere("not_configured"),
    newsPool: env.HOME_GATEWAY === undefined ? notHere("not_configured") : gatewayPool(env.HOME_GATEWAY),
    keeperReports: env.HOME_REPORTS ?? notHere("not_configured"),
    // A self-hosted Sylo sends no counts to anyone.
    counts: notHere("home"),
    // Keyed providers the cloud holds; a home has no key for them in v1.
    places: notHere("home"),
    flights: notHere("home"),
    music: notHere("home"),
    // The Uncensored model is the cloud's key under the cloud's contract: a computer's Sylo has none in v1.
    uncensored: notHere("home"),
    // What the person keeps lives on their own disk, which is its only limit (the home spec, rule 36).
    keptTotals: notHere("home"),
    // The relay's gateway holds the week and the day with the plan it knows; the ledger it tells carries that plan (rule 28).
    planSource: "relay",
    // A plain GET of the account's environment's Hub over the computer's own network: the same public files the cloud reads, checked by the same pins.
    // A remote server is reached by the same code on the computer; a package runs only where it is isolated, which a home is not yet (rule 130).
    // A home has no public-only outbound yet, so a custom server is not reached from it.
    customRuns: () => notHere("home"),
    hub: hubFor(env.HOME_ENVIRONMENT) ?? notHere("not_configured"),
    // A box would hold the person's sessions in our cloud: their own Chrome is the only browser on their computer (rule 214).
    ownBrowser: notHere("home"),
    // No box at a home: the commands of `sylo computer` that write and run there answer in the home's own words (rule 217).
    ownComputer: notHere("home"),
    computers: notHere("home"),
    // The keeper releases, and its receipts are checked against the home device's key (the key release spec, rule 67).
    receipts: { against: "home_device" },
    // The account's routes go through the keeper (`HomeBackend`), never a backend's address.
    backendTransport: notHere("home"),
    // A home serves an account of Sylo's cloud, whose chain names no server.
    serverIdentity: notHere("home"),
    // The call to another person's Sylo is the relay's, with its tunnel's account (the people spec, rule 48): a home has none of its own.
    peers: notHere("home"),
    // A home's own Worker serves neither `/v1/place` nor the tunnel's route: they are the cloud edge's, and its relay's.
    sourceLimits: notHere("home"),
  };
}
