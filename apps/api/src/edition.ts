// Where one edition of the backend differs from another: the code-send and pairing limits, the note of an account's day of use, its own routes, the
// end of an account's customer and of its renewal, the hourly jobs and the variables they read. Every edition fills every field; a part one lacks is a value saying so
// (a no-op, no route, `closed`, no job, `off`), never undefined.
import type { Hono } from "hono";
import type pg from "pg";
import type { SessionTokens } from "./auth/tokens.ts";
import type { BillingConfig, Config, EditionVariables } from "./config.ts";
import type { Logger } from "./log.ts";

type Queryable = Pick<pg.Pool, "query">;

/** Every edition's name: what `SYLO_EDITION` may say, and the one an entry's edition carries. */
export const EDITION_NAMES = ["commercial", "open"] as const;
export type EditionName = (typeof EDITION_NAMES)[number];

/** Whether an edition starts only where `SYLO_EDITION` names it (`required`), or also where it is unset (`optional`); `checkEdition` holds it. */
export type EditionNaming = "required" | "optional";

/** What the database says of the codes sent, all but the review address's (`codesSent`): how many in the last hour and in the last day. */
export interface GlobalCount {
  readonly hour: number;
  readonly day: number;
}

export type SendRefusal = { readonly limit: "source" | "address" | "domain" | "global"; readonly retryAfter: number };

/** What the email start route asks before it makes a code: the asker's own limits, then the backend's as a whole. A throw refuses the send. */
export interface CodeSendGate {
  /**
   * Counts an ask for a code to `email` from `source` (undefined when the request came with no source address), and the refusal that stops it,
   * or undefined. `review` is true only for the configured review address.
   */
  ask(source: string | undefined, email: string, now: number, review: boolean): SendRefusal | undefined;
  /** The email for an ask that went on went nowhere: the mailbox is not charged for it. */
  refused(email: string, now: number): void;
  /** The refusal for the backend as a whole, from the database's count of codes sent, or undefined. */
  overall(sent: GlobalCount): SendRefusal | undefined;
  /**
   * The seconds the asker at `source` waits before the review address takes a start or a code from them again, their own wrong codes on it having
   * reached the edition's limit; or undefined. Counts nothing.
   */
  reviewStopped(source: string | undefined, now: number): number | undefined;
  /** A wrong code on the review address came from `source`. */
  reviewWrong(source: string | undefined, now: number): void;
}

/** What the pairing routes count (backend API spec, rules 127 and 130). A throw refuses the request. */
export interface PairingGate {
  /** Counts a joiner's request from a source; the seconds to wait when it is past the limit, or undefined. */
  joiner(source: string, now: number): number | undefined;
  /** A joiner's lookup found nothing. */
  joinerMissed(source: string, now: number): void;
  /** The seconds an app user waits before looking up again, or undefined while they may. */
  appLookup(user: string, now: number): number | undefined;
  /** An app user's lookup found nothing. */
  appMissed(user: string, now: number): void;
}

/** Notes that the account was active at `now`, as a session is renewed. Never throws into the request. */
export type NoteActive = (db: Queryable, userId: string, now: number) => Promise<void>;

/**
 * Tells a maintainer, through the backend's own error tracker, of something they act on by hand. The tracker keeps the error's class name and its
 * `code` alone, never its message, so an alert names no person, customer or amount.
 */
export type Alert = (alert: Error) => void;

/** What an edition's calls to services outside the backend go out with. */
export interface OutboundDeps {
  /** Their transport: the global `fetch`, or a test's fake that keeps the calls. */
  readonly fetch: typeof fetch;
  readonly log: Logger;
  readonly alert: Alert;
}

/** What one backend gives the edition's own routes. */
export interface RouteDeps extends OutboundDeps {
  readonly pool: pg.Pool;
  /**
   * The deployment, the backend's own origin, the review address, which decides the one account production takes Apple's sandbox from, and the header
   * a requester's address is read from.
   */
  readonly config: Pick<Config, "deployment" | "origin" | "reviewLogin" | "clientAddressHeader">;
  readonly tokens: SessionTokens;
  readonly now: () => number;
}

/**
 * Ends the account's customer at the payment provider, which cancels what it pays for at once; one already gone is done. A throw leaves the account
 * to the purge's next pass.
 */
export type CustomerEnd = (customer: string) => Promise<void>;

/** The edition's way to end a customer, or `closed` where it has none: a purge then waits on any account with a customer (`v1/deletion.ts`). */
export type EndCustomer = CustomerEnd | "closed";

/** A pending deletion, named by its user and by when it was asked for, so one cancelled and asked again is another. */
export interface PendingDeletion {
  readonly user: string;
  readonly requested: number;
}

/**
 * Stops what the account pays for from renewing as `deletion` waits: each live subscription ends at the close of the period paid for, and the account's
 * summary of it is read again. `ended` once done, an account with nothing to stop included, with no call out; `gone` when that deletion is no longer
 * pending (cancelled, asked again or started), with no call out. A throw leaves it to a later pass.
 */
export type RenewalEnd = (deletion: PendingDeletion) => Promise<"ended" | "gone">;

/** The edition's way to stop an account's renewal, or `closed` where it has none: a deletion then asks nothing of it (`v1/deletion.ts`). */
export type EndRenewal = RenewalEnd | "closed";

/** What an edition's renewal end works with: its calls out, and the backend's database and clock. */
export interface RenewalDeps extends OutboundDeps {
  readonly pool: pg.Pool;
  readonly now: () => number;
}

/** What an edition's hourly jobs run with. */
export interface HourlyDeps extends OutboundDeps {
  readonly pool: pg.Pool;
  readonly now: () => number;
}

/** One of the jobs the sweep runs each hour, after its own: a failure is the sweep's to log, and stops nothing else. */
export type HourlyJob = () => Promise<unknown>;

export type Switch = "on" | "off";

/** How a startup line says a part is set up. */
export const switchOf = (part: unknown): Switch => (part === undefined ? "off" : "on");

/** What the startup line says of an edition's own parts, after the core's, in this order: Stripe's billing and its mode, Apple's, and the counts' pull. */
export interface EditionSwitches {
  readonly billing: Switch;
  /** The mode Stripe's billing runs in, which the deployment decides (`live` in production, `test` elsewhere), or `off` where it is not set up. */
  readonly stripe: BillingConfig["mode"] | "off";
  readonly apple_billing: Switch;
  readonly counts_pull: Switch;
}

export interface Edition<Settings extends object = object> {
  readonly name: EditionName;
  readonly naming: EditionNaming;
  /** Makes the gate one backend's sign-in codes pass: its counts are that backend's own, so two backends in one process never share them. */
  readonly codeSends: () => CodeSendGate;
  /** Makes the gate one backend's pairing routes count with, likewise its own. */
  readonly pairing: () => PairingGate;
  readonly noteActive: NoteActive;
  /** Adds the edition's own routes to one backend's app, after sign-in's; where it adds none, every path they would take is a 404. */
  readonly routes: (app: Hono, deps: RouteDeps, settings: Settings) => void;
  /** Makes one backend's way to end an account's customer as the purge removes the account, or says `closed`. */
  readonly endCustomer: (deps: OutboundDeps, settings: Settings) => EndCustomer;
  /** Makes one backend's way to stop an account's renewal once its deletion is asked for, or says `closed`. */
  readonly endRenewal: (deps: RenewalDeps, settings: Settings) => EndRenewal;
  /** The variables this edition reads, in the same pass as the core's at start (what `hourly` and `startup` are given), and another's it refuses. */
  readonly variables: EditionVariables<Settings>;
  /** The jobs the sweep runs each hour after its own, in this order; none is an empty list. */
  readonly hourly: (deps: HourlyDeps, settings: Settings) => readonly HourlyJob[];
  readonly startup: (settings: Settings) => EditionSwitches;
}
