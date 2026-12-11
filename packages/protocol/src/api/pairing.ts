// A pairing's states and times (docs/specs/backend-api/v1.md, rules 127 to 137): what each pairing route does to the pairing the backend holds,
// once rule 10 passed, as the spec's `pairing_step` gives it. The backend decides every pairing request with it, over what it stores.
import type { pairingKinds, pairingSides, pairingStates } from "./routes.ts";

export type PairingKind = (typeof pairingKinds)[number];
export type PairingSide = (typeof pairingSides)[number];
export type PairingState = (typeof pairingStates)[number];
export type PairingRoute = "post_pairing" | "find_pairing" | "post_answer" | "post_offer" | "poll_pairing" | "get_pairing" | "post_approval" | "delete_pairing";
export type PairingStepError = "pairing_not_found" | "pairing_taken" | "wrong_state" | "wrong_role" | "invalid_request" | "stale_request";

/** How far ahead of now a new pairing's `exp` may be (rule 129): the initiator picks its clock plus 60000. */
export const PAIRING_EXP_MIN_MS = 30_000;
export const PAIRING_EXP_MAX_MS = 90_000;
/** What an initiator picks: its clock plus this. */
export const PAIRING_CODE_MS = 60_000;
/** A pairing not approved this long after it was made is deleted, and an approved one this long after its approval (rule 128). */
export const PAIRING_APPROVAL_MS = 300_000;
export const PAIRING_CLAIM_MS = 120_000;
/** How long a pairing id stays taken (rule 128). */
export const PAIRING_ID_KEEP_MS = 86_400_000;
/** How often a joiner polls while it waits (rule 133). */
export const PAIRING_JOINER_POLL_MS = 2000;
/**
 * A joiner's requests a minute from one source address (rule 127, provisional), a lookup that finds nothing counting 5. Polling every 2
 * seconds, a join makes 31 requests a minute at most, its renewal or offer included, so four behind one address stay under it.
 */
export const PAIRING_JOINER_PER_MINUTE = 150;

/** Whether something the request names is the pairing's: its user or its ticket, `none` while the pairing holds none. */
export type Match = "same" | "other" | "none";

/** A pairing as the backend holds it, with the request's user and ticket matched against its own. */
export interface HeldPairing {
  readonly kind: PairingKind;
  readonly initiator: PairingSide;
  readonly state: PairingState;
  /** When its code stops working. */
  readonly exp: number;
  readonly made: number;
  /** When it was approved; null before. */
  readonly approved: number | null;
  /** Whether it is bound to the caller's user (rules 129 and 131). */
  readonly user: Match;
  /** Whether the request's ticket is the pairing's (rule 127). */
  readonly ticket: Match;
}

export interface PairingStep {
  readonly route: PairingRoute;
  readonly caller: "app" | "joiner";
  /** The pairing the request names (by id, or by lookup for `find_pairing`), or null for none. For `post_pairing`, one the id was taken for. */
  readonly pairing: HeldPairing | null;
  readonly now: number;
  /** `post_pairing`'s `exp`: when the new pairing's code stops working. */
  readonly exp?: number;
  /** Whether the request carries a `share`. */
  readonly share: boolean;
  /** `post_approval`'s member: a device's id, a grant, or both. */
  readonly kind?: "device" | "grant" | "both";
  /** Whether the body is byte for byte the one the pairing took. */
  readonly same: boolean;
}

export type PairingStepResult =
  | { readonly ok: true; readonly state: PairingState; readonly answered: boolean }
  | { readonly ok: false; readonly code: PairingStepError };

/** Rule 128: whether a pairing is past its time, and so deleted: unapproved 300000 ms after it was made, approved 120000 ms after its approval. */
export function pairingGone(pairing: Pick<HeldPairing, "made" | "approved">, now: number): boolean {
  return pairing.approved === null ? now - pairing.made >= PAIRING_APPROVAL_MS : now - pairing.approved >= PAIRING_CLAIM_MS;
}

/** Whether a pairing's code still works: it works until `exp`, and only while the pairing is open (rules 128 and 130). */
export function codeWorks(pairing: Pick<HeldPairing, "state" | "exp">, now: number): boolean {
  return pairing.state === "open" && now <= pairing.exp;
}

const refuse = (code: PairingStepError): PairingStepResult => ({ ok: false, code });
const left = (state: PairingState, answered = false): PairingStepResult => ({ ok: true, state, answered });

/** `pairing_step`: rules 128 to 133, 136 and 137 for one request to a pairing route, after rule 10, refusing with the first code that applies. */
export function pairingStep(step: PairingStep): PairingStepResult {
  if (step.route === "post_pairing") {
    return makePairing(step);
  }
  const held = step.pairing === null || pairingGone(step.pairing, step.now) ? null : step.pairing;
  switch (step.route) {
    case "find_pairing":
      return findPairing(step, held);
    case "post_answer":
      return answer(step, held);
    case "post_offer":
      return offer(step, held);
    case "poll_pairing":
      return held === null || held.ticket !== "same" ? refuse("pairing_not_found") : poll(held);
    case "get_pairing":
      return held === null || held.user !== "same" ? refuse("pairing_not_found") : left(held.state);
    case "post_approval":
      return approve(step, held);
    case "delete_pairing":
      if (held === null || held.user !== "same") {
        return refuse("pairing_not_found");
      }
      return held.state === "declined" ? left("declined", true) : left("declined");
    default:
      throw new Error(`not a pairing route: ${String(step.route)}`);
  }
}

// Rule 129: an `exp` 30 to 90 seconds ahead, then an id no pairing took before.
function makePairing(step: PairingStep): PairingStepResult {
  const ahead = (step.exp ?? Number.NaN) - step.now;
  if (!(ahead >= PAIRING_EXP_MIN_MS && ahead <= PAIRING_EXP_MAX_MS)) {
    return refuse("stale_request");
  }
  return step.pairing === null ? left("open") : refuse("pairing_taken");
}

// Rule 130: a lookup finds only a pairing whose code works, and only for the other side. Finding changes nothing.
function findPairing(step: PairingStep, held: HeldPairing | null): PairingStepResult {
  if (held === null || !codeWorks(held, step.now)) {
    return refuse("pairing_not_found");
  }
  const side: PairingSide = step.caller === "app" ? "approver" : "joiner";
  return held.initiator === side ? refuse("wrong_role") : left(held.state);
}

// Rule 131: the approver's share, on a joiner's pairing whose code still works, once; the same share from the same user again is answered so.
function answer(step: PairingStep, held: HeldPairing | null): PairingStepResult {
  if (held === null || step.now > held.exp) {
    return refuse("pairing_not_found");
  }
  if (held.initiator !== "joiner") {
    return refuse("wrong_role");
  }
  if (held.state !== "open") {
    return held.user === "same" && step.same ? left(held.state, true) : refuse("pairing_taken");
  }
  return left("answered");
}

// Rule 132, steps 1 to 3: the joiner's offer, after the approver's answer on the joiner's pairing, or as the responder to the approver's.
function offer(step: PairingStep, held: HeldPairing | null): PairingStepResult {
  if (held === null) {
    return refuse("pairing_not_found");
  }
  return held.initiator === "joiner" ? offerOnOwn(step, held) : offerAsResponder(step, held);
}

// Rule 132, step 2: on the joiner's own pairing, by its ticket, once the approver answered.
function offerOnOwn(step: PairingStep, held: HeldPairing): PairingStepResult {
  if (held.ticket !== "same") {
    return refuse("pairing_not_found");
  }
  if (step.share) {
    return refuse("invalid_request");
  }
  if (held.state === "open") {
    return refuse("wrong_state");
  }
  if (held.state === "offered" && step.same) {
    return left("offered", true);
  }
  return held.state === "answered" ? left("offered") : refuse("pairing_taken");
}

// Rule 132, step 3: as the responder to an approver's pairing, with its share, while the code works.
function offerAsResponder(step: PairingStep, held: HeldPairing): PairingStepResult {
  if (!step.share) {
    return refuse("invalid_request");
  }
  if (step.now > held.exp) {
    return refuse("pairing_not_found");
  }
  if (held.state !== "open") {
    return held.state === "offered" && step.same ? left("offered", true) : refuse("pairing_taken");
  }
  return left("offered");
}

// Rule 133: the first poll that finds the pairing approved claims it; later ones answer what that one did.
function poll(held: HeldPairing): PairingStepResult {
  if (held.state === "approved") {
    return left("claimed");
  }
  return held.state === "claimed" ? left("claimed", true) : left(held.state);
}

// Rule 136, steps 1 to 3: the user's pairing, still within its approval time, offered; the same approval again is answered so.
function approve(step: PairingStep, held: HeldPairing | null): PairingStepResult {
  if (held === null || held.user !== "same") {
    return refuse("pairing_not_found");
  }
  if (held.state === "approved" && step.same) {
    return left("approved", true);
  }
  if (held.state !== "offered") {
    return refuse("wrong_state");
  }
  const needs = held.kind === "device" ? "device" : "grant";
  return step.kind === needs ? left("approved") : refuse("invalid_request");
}
