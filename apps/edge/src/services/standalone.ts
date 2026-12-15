// The services of a server a person runs by themselves with nothing of ours (`SYLO_ENV=standalone`): the cloud's object on workerd beside its own backend.
// What it has comes from its configuration, never from a Cloudflare binding; what it lacks by design is `notHere("standalone")`, and it reaches no service of
// ours. workerd runs no cron, so the Worker's `scheduled` never runs here: the news pool it refreshes is none (`newsPool`), and the model-credit probe, which
// tells our tracker of our model account, has nothing to tell (a person's own key that runs dry is said in the turn). The docs' table says the same in words
// (`docs/architecture/standalone.md`).
import type { Ceiling } from "@sylo/loop/extract";
import { cryptoEnvironment, type SigningEnv } from "../env.ts";
import { type Log, logEvent } from "../log.ts";
import type { HomeImagesEnv } from "./home.ts";
import { sandboxedImages } from "./image-sandbox.ts";
import { type BackendTransport, notHere, OUTBOUND, type Services } from "./services.ts";
import { readSpendDay } from "./spend-day.ts";

/** The bindings a standalone server's configuration gives the services; workerd binds a variable it was given no value for as null. */
export interface StandaloneEnv extends HomeImagesEnv {
  /** Each account's day of paid work, in dollars (`readSpendDay`): unset, 20; `off`, no ceiling; a value it cannot read, 20 with a warning. */
  readonly SPEND_DAY_USD?: string | null | undefined;
  /** The backend in the server's own container, as its configuration binds it (a workerd `external` service), so the global outbound stays public-only. */
  readonly BACKEND?: Pick<Fetcher, "fetch"> | null | undefined;
}

export function standaloneServices(env: StandaloneEnv, log: Log = logEvent): Services {
  const { LOADER, HOME_IMAGE_SANDBOX, HOME_IMAGE_WASM } = env;
  const hasEngine = LOADER !== undefined && HOME_IMAGE_SANDBOX !== undefined && HOME_IMAGE_WASM !== undefined;
  return {
    // The home's engine, which runs on workerd with no keys and no network; Cloudflare Images is not here, whatever is bound.
    images: hasEngine ? sandboxedImages(LOADER, HOME_IMAGE_SANDBOX, HOME_IMAGE_WASM) : notHere("not_configured"),
    localModel: notHere("standalone"),
    // Refreshed only by the cron, which workerd has none of: the Feed writes each edition from its own searches, as production's does.
    newsPool: notHere("standalone"),
    keeperReports: notHere("standalone"),
    // It sends no count to anyone, whatever is bound.
    counts: notHere("standalone"),
    places: notHere("not_configured"),
    flights: notHere("not_configured"),
    // Providers whose keys and written contracts are ours.
    music: notHere("standalone"),
    uncensored: notHere("standalone"),
    // What the person keeps lives on the server's own disk, which is its only limit, as at a home.
    keptTotals: notHere("standalone"),
    // No plans and no Sparks: one day ceiling per account from the configuration, enforced where every paid call already asks.
    planSource: { day: configuredDay(env.SPEND_DAY_USD, log) },
    customRuns: () => notHere("standalone"),
    // The Hub's host is ours: the build's own seed is the catalogue here, checked by the same pins.
    hub: notHere("standalone"),
    // The box is a container of our cloud.
    ownBrowser: notHere("standalone"),
    ownComputer: notHere("standalone"),
    computers: { reaches: "hosts" },
    // Our key-release Worker's keys are no server's own: no released key is taken here, so a receipt is checked against nothing.
    receipts: notHere("standalone"),
    backendTransport: backendOf(env.BACKEND),
  };
}

/**
 * Why a standalone server's own configuration fails its health check, as a content-free code: an environment it cannot sign under (`STANDALONE_ENVIRONMENT`).
 * What every deployment is asked besides is `main.ts`'s.
 */
export function standaloneMisconfiguration(env: StandaloneEnv & SigningEnv): string | undefined {
  return cryptoEnvironment("standalone", env) === undefined ? "standalone_environment_invalid" : undefined;
}

/** What a standalone server's health check warns of while it serves, as content-free codes: a day ceiling it could not read, taken as the default. */
export function standaloneWarnings(env: StandaloneEnv): readonly string[] {
  return readSpendDay(env.SPEND_DAY_USD).unreadable ? ["spend_day_unreadable"] : [];
}

// Said as each Sylo's services are made, once in its object's life (module scope holds no flag: every object of the isolate shares it), never per request
// and never with the value, which may be anything a person typed.
function configuredDay(value: string | null | undefined, log: Log): Ceiling {
  const read = readSpendDay(value);
  if (read.unreadable) {
    log("spend.day_unreadable", {});
  }
  return read.day;
}

/** The bound backend's own fetch, or the outbound one where none is bound (a backend elsewhere, and the tests). */
function backendOf(binding: StandaloneEnv["BACKEND"]): BackendTransport {
  return binding === undefined || binding === null ? OUTBOUND : { fetch: (input, init) => binding.fetch(input, init) };
}
