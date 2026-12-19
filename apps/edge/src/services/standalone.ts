// The services of a server a person runs by themselves with nothing of ours (`SYLO_ENV=standalone`): the cloud's object on workerd beside its own backend.
// What it has comes from its configuration, never from a Cloudflare binding; what it lacks by design is `notHere("standalone")`, and it reaches no service of
// ours. workerd runs no cron, so the Worker's `scheduled` never runs here: the news pool it refreshes is none (`newsPool`), and the model-credit probe, which
// tells our tracker of our model account, has nothing to tell (a person's own key that runs dry is said in the turn). The docs' table says the same in words
// (`docs/architecture/standalone.md`).
import { type CompiledModule, type Environment, type ServerProofMembers, SyloCrypto, SyloCryptoError } from "@sylo/crypto";
import type { Ceiling } from "@sylo/loop/extract";
import { API_VERSION } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { cryptoEnvironment, readStarted, type SigningEnv, type StartedEnv } from "../env.ts";
import { type Log, logEvent } from "../log.ts";
import { serverLimits } from "./address-limits.ts";
import type { HomeImagesEnv } from "./home.ts";
import { sandboxedImages } from "./image-sandbox.ts";
import {
  type BackendTransport,
  type ConnectionAsk,
  notHere,
  OUTBOUND,
  type ProofMade,
  type ServerIdentity,
  type Service,
  type Services,
  whenOffered,
} from "./services.ts";
import { readSpendDay } from "./spend-day.ts";

/** The bindings a standalone server's configuration gives the services; workerd binds a variable it was given no value for as null. */
export interface StandaloneEnv extends HomeImagesEnv, StartedEnv {
  /** Each account's day of paid work, in dollars (`readSpendDay`): unset, 20; `off`, no ceiling; a value it cannot read, 20 with a warning. */
  readonly SPEND_DAY_USD?: string | null | undefined;
  /** The backend in the server's own container, as its configuration binds it (a workerd `external` service), so the global outbound stays public-only. */
  readonly BACKEND?: Pick<Fetcher, "fetch"> | null | undefined;
  /** The server's identity key, base64url of its 32-byte seed: made at its first start, held by the edge alone, read only by the core (crypto objects spec, rule 368). */
  readonly SERVER_KEY?: string | null | undefined;
  /** That key's id (rule 12), base64url of 32 bytes: public, the same value the server's backend is given, and every crypto instance's server here. */
  readonly SERVER_KEY_ID?: string | null | undefined;
  /** The server's one public origin, as the core's normalisation writes one (rule 363): its proofs name it, and its edge and backend on it. */
  readonly SERVER_ORIGIN?: string | null | undefined;
  /** How a sign-in code reaches the person, which its proofs say: `email`, from a mail sender, or `printed`, in the server's own output. */
  readonly SIGN_IN_CODE?: string | null | undefined;
  /** The server's release, text of 1 to 64 characters, which its proofs name. */
  readonly SYLO_RELEASE?: string | undefined;
}

export function standaloneServices(env: StandaloneEnv & SigningEnv, log: Log = logEvent): Services {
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
    serverIdentity: standaloneIdentity(env),
    // The call to another person's Sylo is the cloud's binding to its Sylos (the people spec, rule 36): a server of a person's own has none.
    peers: notHere("standalone"),
    // No Cloudflare binding counts the open routes here: the edge counts them itself, by the address its front door writes.
    sourceLimits: serverLimits(),
  };
}

const KEY_TEXT = /^[A-Za-z0-9_-]{43}$/;

/** 32 bytes from their base64url, or undefined for anything else. */
function keyBytes(text: string | null | undefined): Uint8Array | undefined {
  const bytes = typeof text === "string" && KEY_TEXT.test(text) ? decodeBase64url(text) : undefined;
  return bytes?.length === 32 ? bytes : undefined;
}

/** What a proof states beside its use and its nonce, from the server's configuration. */
type Statement = Omit<ServerProofMembers, "use" | "nonce" | "aud" | "account" | "proves">;

/** The server's identity as its configuration gives it, or `not_configured` when any part of it is missing or out of form: then no instance is made. */
export function standaloneIdentity(env: StandaloneEnv & SigningEnv): Service<ServerIdentity> {
  const environment = cryptoEnvironment("standalone", env);
  const server = keyBytes(env.SERVER_KEY_ID);
  const { SERVER_KEY: secret, SERVER_ORIGIN: origin, SIGN_IN_CODE: code, SYLO_RELEASE: release } = env;
  // The edge and the backend share the server's one origin, routed by path at its front door: so `api` is the origin, and `connect` the edge's on it.
  const host = typeof origin === "string" && origin.startsWith("https://") ? origin.slice("https://".length) : undefined;
  if (
    environment === undefined ||
    server === undefined ||
    typeof secret !== "string" ||
    keyBytes(secret) === undefined ||
    typeof origin !== "string" ||
    host === undefined ||
    (code !== "email" && code !== "printed") ||
    typeof release !== "string" ||
    release === ""
  ) {
    return notHere("not_configured");
  }
  const states: Statement = { origin, connect: `wss://${host}/connect`, api: origin, release, apiVersion: API_VERSION, code };
  const key = { environment, server, secret };
  return {
    server,
    prove: (module, nonce) => proveWith(module, key, [{ use: "server", nonce }], states)[0] ?? { ok: false, code: "refused" },
    proveConnections: (module, asks) =>
      proveWith(
        module,
        key,
        asks.map((ask): Asked => ({ use: "connection", ...ask })),
        states,
      ),
  };
}

/** What one proof is asked for: over HTTP, a nonce alone; in a connection, its nonce, the frame's activation and the account (rule 363). */
type Asked = { readonly use: "server"; readonly nonce: Uint8Array } | ({ readonly use: "connection" } & ConnectionAsk);

/**
 * The proofs asked for, in order, in one instance of their own made for the server and dropped before any answer goes: it holds the key and nothing else,
 * and nothing of it stays between requests. Each says `proves`, as this server proves every `welcome` and `rekey` of a connection that asks it to (rule
 * 369). The core checks every member's form, and signs only on the instance of the key's own server (rule 368).
 */
function proveWith(
  module: CompiledModule,
  key: { readonly environment: Environment; readonly server: Uint8Array; readonly secret: string },
  asked: readonly Asked[],
  states: Statement,
): readonly ProofMade[] {
  if (asked.length === 0) {
    return [];
  }
  const seed = keyBytes(key.secret);
  if (seed === undefined) {
    return asked.map(() => ({ ok: false, code: "invalid_key" }));
  }
  let crypto: SyloCrypto | undefined;
  try {
    crypto = SyloCrypto.instantiate(module, { environment: key.environment, server: key.server });
    const held = crypto.importServerKey(seed);
    return asked.map((one): ProofMade => {
      const made = held.prove({ ...one, ...states, proves: true });
      return made.ok ? { ok: true, proof: made.proof } : { ok: false, code: made.code };
    });
  } catch (error) {
    // The core refusing a misuse (a key that isn't this server's): no proof, and nothing of the error in the answer.
    if (error instanceof SyloCryptoError) {
      return asked.map(() => ({ ok: false, code: "refused" }));
    }
    throw error;
  } finally {
    // On every path, a throw included: the key's handle goes with its instance now, not when the instance is collected.
    seed.fill(0);
    crypto?.dropAll();
  }
}

/**
 * Why a standalone server's own configuration fails its health check, as a content-free code: an environment it cannot sign under (`STANDALONE_ENVIRONMENT`);
 * an identity key it cannot read (`server_key_invalid`) or whose id isn't the one its configuration names, which its backend's core is made for
 * (`server_key_mismatch`); what its proofs state out of form, so the core makes no proof (`server_proof_unconfigured`); or a start it cannot read, before
 * which it takes no token, so it would take none (`server_start_invalid`). Without its identity no app can set the server up or reach it, and its object
 * makes no crypto instance. What every deployment is asked besides is `main.ts`'s.
 */
export function standaloneMisconfiguration(env: StandaloneEnv & SigningEnv, module: CompiledModule): string | undefined {
  const environment = cryptoEnvironment("standalone", env);
  if (environment === undefined) {
    return "standalone_environment_invalid";
  }
  const server = keyBytes(env.SERVER_KEY_ID);
  const seed = keyBytes(env.SERVER_KEY);
  if (server === undefined || seed === undefined) {
    return "server_key_invalid";
  }
  const crypto = SyloCrypto.instantiate(module, { environment, server });
  try {
    if (encodeBase64url(crypto.importServerKey(seed).public().server) !== env.SERVER_KEY_ID) {
      return "server_key_mismatch";
    }
    const origin = typeof env.SERVER_ORIGIN === "string" ? crypto.normaliseOrigin(env.SERVER_ORIGIN) : undefined;
    const identity = whenOffered(standaloneIdentity(env));
    // One proof, as the route makes one: the core checks every member's form, so a server that passes here answers a device.
    const proved = origin?.ok === true && origin.origin === env.SERVER_ORIGIN ? identity?.prove(module, new Uint8Array(32)) : undefined;
    if (proved?.ok !== true) {
      return "server_proof_unconfigured";
    }
    return readStarted(env.SERVER_STARTED) === undefined ? "server_start_invalid" : undefined;
  } finally {
    seed.fill(0);
    crypto.dropAll();
  }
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
