// What your Sylo needs from the place it runs, the cloud, a person's computer or a server of their own, so feature code never asks which. Each capability is a
// field every place must fill: `cloud.ts`, `home.ts` and `standalone.ts` are the only files that know the difference, and `choose.ts` picks one, once. A place
// that has no such thing says so with `notHere`, so an absence is a decision someone wrote down rather than an undefined that a feature finds out about when
// a person tries it.

import type { FlightStatus, Places } from "@sylo/cli/context";
import type { CompiledModule, Environment } from "@sylo/crypto";
import { LIBRARY_TOTALS, type LibraryTotals } from "@sylo/loop/artifact-store";
import type { Ceiling } from "@sylo/loop/extract";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { ATTACH_LIMITS } from "@sylo/protocol/client/attachments";
import type { Counts } from "../analytics/counts.ts";
import type { ReportRoute } from "../errors.ts";
import type { PoolReader } from "../feed.ts";
import type { LocalPort } from "../model/local.ts";
import type { MusicMakers } from "../model/music-make.ts";
import type { UncensoredBoundary } from "../model/uncensored.ts";
import type { HubSource } from "./hub.ts";
import type { PeerRoute } from "./peers.ts";

/**
 * Why a place has no such service: a home was never given it, the cloud has no such computer, a standalone server (a person's own, with nothing of ours) has
 * none by design, or this deployment's configuration names none, as a local run may not.
 */
export type NotHereReason = "home" | "cloud" | "standalone" | "not_configured";

export interface NotHere {
  readonly notHere: NotHereReason;
}

/** A capability, or the place's word that it has none. */
export type Service<T extends object> = T | NotHere;

/** What a person may keep in all: the bytes of their attachments (client protocol, rule 551) and their Library's items and bytes (rules 430 and 913). */
export interface KeptTotals {
  readonly attachmentBytes: number;
  readonly library: LibraryTotals;
}

/** The totals as the client protocol states them, which a store made with no word from its place holds a person to. */
export const KEPT_TOTALS: KeptTotals = Object.freeze({ attachmentBytes: ATTACH_LIMITS.perPersonBytes, library: LIBRARY_TOTALS });

/** Where a custom connector's server runs: `sylo` for a remote server, which your Sylo's own code reaches from the object; `computer` for a package on the person's cloud computer. */
export interface CustomRunner {
  readonly runs: "sylo" | "computer";
}

export type CustomRunKind = "remote" | "package";

/** Sylo's own browser: the box, a Chrome of ours that a browser task opens in when it isn't in theirs (the browser-box spec). */
export interface OwnBrowser {
  readonly runs: "box";
}

/** Sylo's own computer: the person's box, where the coder runs code and keeps files in `~/Sylo`. */
export interface OwnComputer {
  readonly runs: "box";
}

/** The person's connected computers, which Sylo's coder reaches by name (`--computer`) through their hosts' `code_exec`: only a computer that is online and lists it is used. */
export interface ConnectedComputers {
  readonly reaches: "hosts";
}

/** A plan nobody sells: one ceiling over each account's paid work in a UTC day, set by the place's own configuration, over a week that never runs out. */
export interface ConfiguredPlan {
  readonly day: Ceiling;
}

/** Who says the account's plan: the place's own lookup, the account's relay, or the place's configuration. */
export type PlanSource = "own" | "relay" | ConfiguredPlan;

/** What a key release's receipt is checked against (the key release spec, rules 5 and 67): the key set the build carries, or the home device's own key. */
export interface ReleaseReceipts {
  readonly against: "key_set" | "home_device";
}

/** The way your Sylo's signed requests reach its backend at `BACKEND_URL`. */
export interface BackendTransport {
  readonly fetch: typeof fetch;
}

/**
 * A server's own identity (crypto objects spec, rules 363 and 368): the key a server a person runs by themselves made at its first start. Sylo's own
 * deployments and a home have none: their crypto instances are made with no server, and nothing there answers for one.
 */
export interface ServerIdentity {
  /** The key id (rule 12) of the identity key, a public value: every crypto instance here is made with it as its server (rule 367). */
  readonly server: Uint8Array;
  /**
   * A proof for one device's nonce asked over HTTP (rules 363 and 370), made now by the core, in an instance of `module` that holds the key for this
   * one proof; the core's code when it refuses. It says `proves`: this server proves every `welcome` and `rekey` of a connection that asks it to.
   */
  prove(module: CompiledModule, nonce: Uint8Array): ProofMade;
  /**
   * A connection proof for each of `asks`, in order (rule 363, `use` `"connection"`; the client protocol's rule 1168), made now by the core in one
   * instance of `module` that holds the key for this batch alone and is dropped before any is sent; the core's code for one it refused.
   */
  proveConnections(module: CompiledModule, asks: readonly ConnectionAsk[]): readonly ProofMade[];
}

/** A server proof the core made, or the code it refused one with. */
export type ProofMade = { readonly ok: true; readonly proof: Uint8Array } | { readonly ok: false; readonly code: string };

/** What a connection proof names (crypto objects spec, rule 363): the connection's nonce, the frame's activation key object's id and the account. */
export interface ConnectionAsk {
  readonly nonce: Uint8Array;
  readonly aud: Uint8Array;
  readonly account: Uint8Array;
}

/** The place's own outbound fetch, read at each call, so a test's stand-in for the global one is the one used. */
export const OUTBOUND: BackendTransport = Object.freeze({ fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init) });

export interface Services {
  /** What measures a picture and makes it again, so that only its pixels are kept. */
  readonly images: Service<ImageEngine>;
  /** The way to a model app on the person's own computer, through its keeper: only a home with a keeper has one (rule 1070). */
  readonly localModel: Service<LocalPort>;
  /** The shared news pool the Feed chooses from. A place without one has the model write each edition from its own searches. */
  readonly newsPool: Service<PoolReader>;
  /** The way to the error tracker through a home's keeper, which holds its address: only a home with a keeper has one. The cloud's is its own DSN. */
  readonly keeperReports: Service<ReportRoute>;
  /** The anonymous product counts (`docs/architecture/counts.md`): the cloud writes them to its own Analytics Engine dataset, and a home sends nothing anywhere. */
  readonly counts: Service<Counts>;
  /** Place search and routes behind lab's `places` capability: a keyed provider the cloud fills; a home has none in v1, and nothing is offered without it. */
  readonly places: Service<Places>;
  /** Flight status behind lab's `flights` capability: same terms as `places`. */
  readonly flights: Service<FlightStatus>;
  /** Songs behind lab's `music` capability: what builds a maker for one piece of work with that work's own guard (a maker cannot be built here, where no work is in hand). A home has none in v1. */
  readonly music: Service<MusicMakers>;
  /** The Uncensored model's one boundary (`uncensoredConfig`), behind lab's Uncensored mode: the cloud fills it; a home has none in v1 (the model is the cloud's key and contract). */
  readonly uncensored: Service<UncensoredBoundary>;
  /**
   * The totals of what a person keeps, and with them the plan's storage over all of it. A place whose own disk holds what they keep has none, the disk being
   * the limit there; a file's, a message's and a turn's limits hold in every place.
   */
  readonly keptTotals: Service<KeptTotals>;
  /**
   * Who says which plan the account is on: this place's own lookup (the cloud's, with its backend and `ADMIN_ACCOUNTS`), or the account's relay, which tells it
   * with the ledger (the home spec, rule 28). A home has no `ADMIN_ACCOUNTS` and no backend of its own to ask, so it never decides a plan itself. A standalone
   * server sells no plans: its configuration sets the day's ceiling (`SPEND_DAY_USD`), and nothing is asked of anyone.
   */
  readonly planSource: PlanSource;
  /**
   * The live Hub of this deployment's environment (the hub spec, rules 1 to 3): public signed files by plain GET, checked against the build's pinned keys and hashes.
   * Filled the same in the cloud and at a home, which reaches the same host over its own network; none where the build carries no seed either.
   */
  readonly hub: Service<HubSource>;
  /**
   * What starts a custom connector's server of a kind (the connectors spec, rule 130): a remote one is reached the same way in both places; a package never runs in the
   * object or the Worker, so it is the cloud computer's alone, and a home has none until its own design lands.
   */
  readonly customRuns: (kind: CustomRunKind) => Service<CustomRunner>;
  /**
   * Sylo's own browser. The cloud has it, reached through the object's container (or Docker locally) when one is there; a home has none, as the box would hold
   * the person's sessions in our cloud, so their own Chrome is the only browser there (the commands spec, rule 214).
   */
  readonly ownBrowser: Service<OwnBrowser>;
  /**
   * Sylo's own computer, which its coder works on (`sylo computer exec`, `read`, `write`, `edit`). The cloud has it, the one box; a home has none, as there is no
   * box there, and the person's own computer is reached through a coding session instead.
   */
  readonly ownComputer: Service<OwnComputer>;
  /**
   * The person's connected computers (their Mac or PC running the Sylo app), which the coder's `--computer` reaches through the same exec, read, write and edit.
   * The cloud has them through the devices linked to the person's object; a home is one of them, with no others to name and no coder commands of its own.
   */
  readonly computers: Service<ConnectedComputers>;
  /**
   * What a key release's receipt is checked against: in the cloud the key-release key set the build carries; at a home the home device's key, as its keeper
   * releases. A standalone server has neither: our key-release Worker is not its own, so no released key is taken there.
   */
  readonly receipts: Service<ReleaseReceipts>;
  /**
   * How the account's signed requests reach the backend: the outbound fetch in the cloud, and on a standalone server the backend its configuration binds in the
   * same container, so its outbound can stay public-only. A home's records and routes go through its keeper (`HomeBackend`), so it has none.
   */
  readonly backendTransport: Service<BackendTransport>;
  /**
   * The server's own identity key, which only a server a person runs by themselves has: its proofs are made with it, and every crypto instance the place
   * makes is made for its server. The cloud and a home have none, by design; a standalone server not given one it can read is `not_configured`, and makes
   * no crypto instance at all (`instanceServer`).
   */
  readonly serverIdentity: Service<ServerIdentity>;
  /**
   * The way to another person's Sylo (the people spec, rule 36): the cloud's is the Worker's own binding to its Sylos. A Sylo on the person's computer has none
   * of its own: its relay makes the call with its tunnel's account (rule 48), which is not built yet, so a home sends nothing and says so. A standalone
   * server has none either: the route is our cloud's.
   */
  readonly peers: Service<PeerRoute>;
  /**
   * The edge's own count of requests per source on its routes that take no credential, `/v1/place`, the tunnel's and the server's proof's. The cloud counts
   * the first two with its rate limiting bindings (`PLACE_LIMIT`, `HOME_LIMIT`), which the routes read as before, and has no proof's route; a home serves
   * none of the three. A standalone server has no binding, so its edge counts them itself, in memory, by the address its front door writes.
   */
  readonly sourceLimits: Service<SourceLimits>;
}

/**
 * The routes a stranger reaches with no credential that the edge counts per source, each apart: `edge_place`, the tunnel's (home spec, rules 1, 63), and
 * the one a server proves its identity on (crypto objects spec, rule 370).
 */
export type CountedRoute = "place" | "home" | "proof";

/** A count of requests per source over a window. */
export interface SourceLimits {
  /** Whether one more of this request's source to `route` may go on, counting it; one refused is not counted. */
  admit(route: CountedRoute, request: Request, now: number): boolean;
  /**
   * How long from `now` until `route`'s window ends and each source's count on it starts afresh, in milliseconds: what a refused source waits. Never
   * more than one window, also after the clock stepped back.
   */
  waitMs(route: CountedRoute, now: number): number;
}

export function notHere(reason: NotHereReason): NotHere {
  return { notHere: reason };
}

/** A crypto instance asked for where the place should have a server's identity and has none it can read: none is made, so nothing opens. */
export class ServerIdentityMissing extends Error {
  override readonly name = "ServerIdentityMissing";
}

/**
 * What every crypto instance here is made with beside its environment (crypto objects spec, rule 367): its server where the place has an identity, and
 * nothing where it has none by design, so every other place's instances are made exactly as before. Where the identity is missing it throws: an instance
 * with no server would open accounts made for none, which a server of a person's own never holds.
 */
export function instanceServer(services: Pick<Services, "serverIdentity">): { readonly server?: Uint8Array } {
  const identity = services.serverIdentity;
  if (!("notHere" in identity)) {
    return { server: identity.server.slice() };
  }
  if (identity.notHere === "not_configured") {
    throw new ServerIdentityMissing("this server's identity key is not configured, so no crypto instance is made");
  }
  return {};
}

/** A crypto instance's options as this place makes every one: the environment it serves, and its server where the place has one (`instanceServer`). */
export interface InstanceFor {
  readonly environment: Environment;
  readonly server?: Uint8Array;
}

/** The options every crypto instance the edge makes is made with: `{ environment }` alone wherever the place has no server's identity, as before. */
export function instanceOptions(environment: Environment, services: Pick<Services, "serverIdentity">): InstanceFor {
  return { environment, ...instanceServer(services) };
}

/** Whether the person's own Chrome is the only browser here: this place has none of Sylo's own (the commands spec, rule 214). */
export function onlyTheirChrome(services: Pick<Services, "ownBrowser">): boolean {
  return whenOffered(services.ownBrowser) === undefined;
}

/** The service itself, or undefined where this place has none, for a feature whose own words say what that means to the person. */
export function whenOffered<T extends object>(service: Service<T>): T | undefined {
  return "notHere" in service ? undefined : service;
}
