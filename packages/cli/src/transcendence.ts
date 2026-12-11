// Rule 72's `transcendence` row (docs/specs/commands/v1.md, rules 119 and 120): when a call goes out with no approval card. A consequential
// action is proposed with its card at every level; the one exception is a call the person's Transcendence envelope covers, while their level
// is `transcendence`, in a run nothing outside started. The core decides what the envelope covers (crypto objects spec, rules 168 and 169);
// what it can't see, the level and where the run came from, is decided here, before the core is asked. The envelope's use is recorded
// before the call is carried out, and a call that has one is never placed again.
//
// The host gives the pieces (the level as it reads it, the envelope it holds, the core, durable storage for uses) and carries the call out
// once the row says `place`; this file holds the order and nothing about a person.
import type { AutonomyLevel } from "@sylo/protocol/client/frames";
import type { ActionKind } from "./approval.ts";
import type { ModelError } from "./output.ts";

/**
 * Why an envelope doesn't cover a call, as `covers_call` names the first (crypto objects spec, rule 169): a number the person allowed, which no
 * envelope covers (rule 263), then the caps the call passes.
 */
export const ENVELOPE_CAPS = ["line", "own", "share", "minutes", "per_day"] as const;
export type EnvelopeCap = (typeof ENVELOPE_CAPS)[number];

/** What the core says of an envelope and a call: covered, or the first cap the call passes. */
export type Coverage = { readonly covers: true } | { readonly covers: false; readonly why: EnvelopeCap };

/** The host's side of the row: each answer its own, read now, never cached across calls. */
export interface Envelopes {
  /** The person's level as the server reads it now; undefined when it can't read it (the client protocol, rule 227). */
  level(): Promise<AutonomyLevel | undefined>;
  /** The newest envelope the person's Sylo holds, checked now against the pinned chain (rule 168): its id, or undefined for none or one that fails. */
  current(): Promise<string | undefined>;
  /** The calls placed under envelope `envelope` since the start of the person's day, in their time zone. */
  used(envelope: string): Promise<number>;
  /** `covers_call` (rule 169) for envelope `envelope` and the encoded call `action`, given `used`. */
  covers(envelope: string, action: Uint8Array, used: number): Promise<Coverage>;
  /**
   * Records, in durable storage and in one step, the use of envelope `envelope` for call `call`, before the call goes out, when the uses
   * under it today are still `used`: `recorded`; or, recording nothing, `placed` when that call has a use already (under any envelope), and
   * `moved` when another use came in since `used` was read, so two calls at once can't both take the day's last use.
   */
  record(envelope: string, call: string, used: number): Promise<"recorded" | "placed" | "moved">;
}

/** The action about to be proposed, as the row sees it. */
export interface RowAction {
  readonly kind: ActionKind;
  /** The action object's `connection`: for a call, its id. */
  readonly connection: string;
  /** The action object as the crypto core encoded it. */
  readonly encoded: Uint8Array;
  /** Whether the turn or run that called the command was started by outside content (rule 120): an email, a page or a post, a reaction. */
  readonly outside: boolean;
}

/**
 * Why a call opens its approval card after all: content-free, for logs and the card. `moved` is uses that kept coming in between the count
 * and the record, which a card settles rather than a longer wait.
 */
export type CardReason = "kind" | "level" | "outside" | "envelope" | EnvelopeCap | "moved";

export type EnvelopeRow =
  /** The use is recorded: carry the action out now, with no card. */
  | { readonly row: "place"; readonly envelope: string }
  /** Propose it with its approval card, as at `proactive`. */
  | { readonly row: "card"; readonly why: CardReason }
  /** This call has a use already: refuse it, and dial nothing (`PLACED_TWICE`). */
  | { readonly row: "twice" };

/** What the model reads of a call whose use was recorded before (rule 119). */
export const PLACED_TWICE: ModelError = Object.freeze({
  code: "interrupted",
  message: "This call was placed already, so it wasn't placed again.",
  hint: "Run sylo call get to see how it is going.",
});

/** How often the row counts the day's uses again when another use came in between its count and its record. */
const RECOUNTS = 3;

/**
 * Rule 119's checks, in its order: only a call, only at `transcendence`, only in a run nothing outside started, only under an envelope the
 * person's Sylo holds and the core verifies now, only when it covers the call with this day's uses counted. The use is recorded last, so a
 * `place` answer means it is in durable storage before anything is dialled.
 */
export async function envelopeRow(action: RowAction, envelopes: Envelopes): Promise<EnvelopeRow> {
  if (action.kind !== "call") {
    return { row: "card", why: "kind" };
  }
  if ((await envelopes.level()) !== "transcendence") {
    return { row: "card", why: "level" };
  }
  if (action.outside) {
    return { row: "card", why: "outside" };
  }
  const envelope = await envelopes.current();
  if (envelope === undefined) {
    return { row: "card", why: "envelope" };
  }
  for (let count = 0; count < RECOUNTS; count++) {
    const used = await envelopes.used(envelope);
    const coverage = await envelopes.covers(envelope, action.encoded, used);
    if (!coverage.covers) {
      return { row: "card", why: coverage.why };
    }
    const recorded = await envelopes.record(envelope, action.connection, used);
    if (recorded !== "moved") {
      return recorded === "recorded" ? { row: "place", envelope } : { row: "twice" };
    }
  }
  return { row: "card", why: "moved" };
}
