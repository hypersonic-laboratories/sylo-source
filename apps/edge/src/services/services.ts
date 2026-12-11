// What your Sylo needs from the place it runs, the cloud or a person's computer, so feature code never asks which. Each capability is a field every place
// must fill: `cloud.ts` and `home.ts` are the only files that know the difference, and `choose.ts` picks one, once. A place that has no such thing says so
// with `notHere`, so an absence is a decision someone wrote down rather than an undefined that a feature finds out about when a person tries it.

import type { FlightStatus, Places } from "@sylo/cli/context";
import { LIBRARY_TOTALS, type LibraryTotals } from "@sylo/loop/artifact-store";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { ATTACH_LIMITS } from "@sylo/protocol/client/attachments";
import type { Counts } from "../analytics/counts.ts";
import type { ReportRoute } from "../errors.ts";
import type { PoolReader } from "../feed.ts";
import type { LocalPort } from "../model/local.ts";
import type { MusicMakers } from "../model/music-make.ts";
import type { UncensoredBoundary } from "../model/uncensored.ts";
import type { HubSource } from "./hub.ts";

/**
 * Why a place has no such service: a home was never given it, the cloud has no such computer, or this deployment's configuration names none, as a local run
 * may not.
 */
export type NotHereReason = "home" | "cloud" | "not_configured";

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
   * with the ledger (the home spec, rule 28). A home has no `ADMIN_ACCOUNTS` and no backend of its own to ask, so it never decides a plan itself.
   */
  readonly planSource: "own" | "relay";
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
}

export function notHere(reason: NotHereReason): NotHere {
  return { notHere: reason };
}

/** Whether the person's own Chrome is the only browser here: this place has none of Sylo's own (the commands spec, rule 214). */
export function onlyTheirChrome(services: Pick<Services, "ownBrowser">): boolean {
  return whenOffered(services.ownBrowser) === undefined;
}

/** The service itself, or undefined where this place has none, for a feature whose own words say what that means to the person. */
export function whenOffered<T extends object>(service: Service<T>): T | undefined {
  return "notHere" in service ? undefined : service;
}
