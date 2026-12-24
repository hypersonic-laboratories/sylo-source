// What a person's Sylo does with a sealed item another person's Sylo puts into it, while it holds no key (the people spec, rules 39 to 41; its operation
// `peer_store`). One step with no key and no clock of its own: the checks in the spec's order, answered with the first that applies, and what the Sylo then keeps.
//
// Rule 40 holds by how this file is cut, not by a check somewhere in it. The step is two functions:
//
//   `senderDecision`  answers the sender. It reads the sender's own state (its calls, its day's items, what it holds, the ids taken from it) and what everyone
//                     else has charged to the receiver, and it is never given the blocked list or admission: its input type has no such member.
//   `applyFlag`       reads the one flag, whether the sender is blocked or not admitted, and decides two things only: whether the envelope's bytes are stored,
//                     and whether the item is charged to the receiver's shared totals.
//
// So a sender's state is written the same whichever way the flag stands, and no answer to it can differ because of a block, then or later. What the flag does
// change is what OTHER senders are told once a shared total decides, which the rule states as its residue.
//
// It reads an envelope's header as the crypto core decoded it (the crypto objects spec, rule 48) and never its payload: the kind, the body, the signature and the
// sender's epoch are inside the seal (rule 37). Nothing here is the person's own gate, so every account runs it the same (rule 31).

/** The tables the route's desk keeps (peers.ts): the object's own, which no package carries and no import replaces (`OWN_TABLES`, package.ts). */
export const PEER_TABLES = [
  "peer_lists",
  "peer_contacts",
  "peer_items",
  "peer_seen",
  "peer_senders",
  "peer_opened",
  "peer_hellos",
  "peer_records",
  "peer_handed",
  "peer_told_blocks",
  "peer_staged",
  "peer_from_cloud",
  "peer_cards",
  "peer_outbox",
  "peer_waits",
  "peer_withdrawn",
  "peer_forgotten",
] as const;
/**
 * What of them a relay goes on keeping once the computer took the Sylo (the home spec, rule 13). The rest is the Sylo's own and goes at the wipe
 * (./home/wipe.ts): the ids it opened, its `hello`s and cards, and its outbox, which the computer makes again from the records it took, so that a
 * row left here can't be sent a second time.
 */
export const RELAY_PEER_TABLES: readonly (typeof PEER_TABLES)[number][] = [
  "peer_lists",
  "peer_contacts",
  "peer_items",
  "peer_seen",
  "peer_senders",
  "peer_records",
  "peer_handed",
  "peer_staged",
  "peer_from_cloud",
] as const;
/** The prefix of the desk's keys: the object's own too (`OWN_KEY_PREFIXES`, package.ts). */
export const PEER_KEY_PREFIX = "peers.";

/** Set once no to-do or reminder holds a card's id any more (peers-cards.ts), so that one who has no cards doesn't have the lists opened at every session. */
export const UNLINKED_KEY = `${PEER_KEY_PREFIX}unlinked`;

/** The longest envelope taken (rule 37). */
export const MAX_ENVELOPE_BYTES = 65_536;
/** The most calls one sender makes in an hour before it is answered `busy` (rule 39, step 4; rule 41). */
export const HOUR_CALLS = 120;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
/** The most items one sender has stored in a UTC day, and held at once with their bytes (rule 41): 270 is its 30 a day over the 9 UTC days an id can touch. */
export const SENDER_DAY_ITEMS = 30;
export const SENDER_HELD_ITEMS = 270;
export const SENDER_HELD_BYTES = 6_553_600;
/** The most items everyone together has stored in a UTC day, and held at once with their bytes (rule 41): 2700 is the 300 a day over 9 UTC days. */
export const DAY_ITEMS = 300;
export const HELD_ITEMS = 2700;
export const HELD_BYTES = 65_536_000;
/** How far an item's `exp` may be past its `at` (rule 39, step 6): 7 days. */
export const MAX_LIFE_MS = 604_800_000;
/** How far ahead of the Sylo's clock an item's `at` may be (rule 39, step 6). */
export const AT_AHEAD_MS = 300_000;
/** How far from the Sylo's clock, before or after, an epoch may be current and still be taken (rule 39, step 7). */
export const TAKEABLE_SLACK_MS = 120_000;
/** The most senders whose counts are kept at once (rule 41). */
export const MAX_SENDERS = 8192;

/** The five answers of the route, and no other (rule 39). */
export type PeerAnswer =
  | { readonly answer: "held" }
  | { readonly answer: "stale_key"; readonly card?: Uint8Array }
  | { readonly answer: "refused"; readonly code: "not_available" | "too_large" | "bad_envelope" }
  | { readonly answer: "busy" }
  | { readonly answer: "gone" };

/** An epoch entry of the scope `peers` as the Sylo's pinned last head lists it (the crypto objects spec, rule 61). */
export interface PeersEpoch {
  readonly epoch: number;
  readonly kid: Uint8Array;
  readonly from: number;
}

/** The `peers` epochs of the pinned last head, and the scope's rotation epoch, 0 with none (the crypto objects spec, rule 339). */
export interface PeersEpochs {
  readonly rotation: number;
  readonly epochs: readonly PeersEpoch[];
}

/** An envelope's header as the core decoded it (the crypto objects spec, rules 34 and 48): its key id, whether it is marked authenticated, and its context. */
export interface EnvelopeHeader {
  readonly kid: Uint8Array;
  readonly auth: boolean;
  readonly ctx: Readonly<Record<string, unknown>>;
}

/**
 * What the store keeps of one sender (rules 39 to 41), the same whether or not the sender is blocked or admitted: every member is counted, kept and let go by the
 * same rule for an item that was stored and for one that was not (rule 40).
 */
export interface SenderState {
  /** Whether the store keeps counts for this sender now: a row among the at most `MAX_SENDERS`. */
  readonly known: boolean;
  /** When the sender's calls of the last hour came, at most the newest `HOUR_CALLS`. */
  readonly calls: readonly number[];
  /** The new ids taken from it this UTC day. */
  readonly items: number;
  /**
   * Its ids that count as held now: every id taken from it and not past its `exp`. Nothing a pass does lowers it, opening included, so it is the same for a
   * sender whose items are opened and one whose never are (rule 40, from a review of 1.6).
   */
  readonly held: number;
  /** The bytes of the same ids' envelopes, stored or not. An id taken before sizes were kept counts 0. */
  readonly heldBytes: number;
  /** Whether `(from, id)` was taken before and its `exp` hasn't passed. */
  seen(id: Uint8Array): boolean;
}

/**
 * The receiver's shared totals less this sender's own part of them: what everyone else has charged. A sender's answer reads these with its own counts on top,
 * so it comes out the same whether its own items were charged or not.
 */
export interface OthersTotals {
  /** Items charged to the day's total by everyone else. */
  readonly items: number;
  /** Items everyone else holds that count toward the held total: those charged to the receiver and not past their `exp`, opened or not. */
  readonly held: number;
  /** The bytes of those same items. */
  readonly heldBytes: number;
}

/** What `senderDecision` is given. It has no member that says whether the sender is blocked or admitted, and must never get one (peers-flag.guard.test.ts). */
export interface SenderView {
  readonly production: boolean;
  /** The Sylo's own account. */
  readonly account: Uint8Array;
  /** `held`: it holds a pinned chain. With none, what its one read of the backend gave: `deleted`, the account was deleted, or `unread`, anything else. */
  readonly chain: "held" | "deleted" | "unread";
  readonly peers: PeersEpochs;
  /** The account's own newest card, when the Sylo holds it. */
  readonly card: Uint8Array | undefined;
  readonly sender: SenderState;
  readonly others: OthersTotals;
  /** How many senders the store keeps counts for now. */
  readonly senders: number;
}

/** What one `peerPut` is checked against: the sender's view, and the one flag beside it. */
export interface StoreView extends SenderView {
  /** Whether `from` is on the blocked list or isn't admitted (rule 39, step 3). Read by `applyFlag` alone. */
  readonly hidden: boolean;
}

/** An item's row as the store keeps it (rule 39): nothing the header doesn't show. */
export interface StoredItem {
  readonly id: Uint8Array;
  readonly at: number;
  readonly exp: number;
  readonly size: number;
  readonly kid: Uint8Array;
}

/** The check that answered, for a test to name: the shared ones are where one sender's answer can depend on another's items (rule 40's residue). */
export type StoreCheck =
  | "production"
  | "chain"
  | "sender_table"
  | "hour"
  | "size"
  | "envelope"
  | "key"
  | "seen"
  | "sender_day"
  | "sender_held"
  | "sender_bytes"
  | "day_total"
  | "held_total"
  | "bytes_total"
  | "taken";

/** The checks that read what other senders charged. */
export const SHARED_CHECKS: readonly StoreCheck[] = Object.freeze(["sender_table", "day_total", "held_total", "bytes_total"] as const);

/** What the sender is answered, and what is kept of the call for that sender: all of it decided with no word of a block or of admission. */
export interface SenderDecision {
  readonly answer: PeerAnswer;
  readonly check: StoreCheck;
  /** Whether the call counts in the sender's hour: every call that reached step 4, whatever it was answered. */
  readonly counted: boolean;
  /** A new id taken: it enters the sender's seen ids until its `exp`, its day's items and its held count, stored or not. */
  readonly taken?: StoredItem;
  /** `stale_key` for a key id that is no epoch entry's of the pinned last head: the Sylo fetches newer heads once and runs the step again (rule 39, step 7). */
  readonly unknownKid: boolean;
}

/** A decision with the flag applied. */
export interface StoreOutcome extends SenderDecision {
  /** Whether the envelope's bytes are stored: only for an id that was taken, from a sender that is admitted and not blocked. */
  readonly keep: boolean;
  /** Whether the item is charged to the receiver's shared totals: the day's total and the held total, its bytes with it. The same condition as `keep`. */
  readonly charge: boolean;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * The epoch current at `at` (the crypto objects spec, rules 24 and 339): of the epochs not older than the rotation epoch, the one with the latest `from` not after
 * `at`, the higher epoch of two with one `from`; and while none of them has begun, the rotation epoch itself.
 */
function currentAt(peers: PeersEpochs, at: number): PeersEpoch | undefined {
  const live = peers.epochs.filter((entry) => entry.epoch >= peers.rotation);
  const begun = live.filter((entry) => entry.from <= at);
  const latest = begun.reduce<PeersEpoch | undefined>(
    (best, entry) => (best === undefined || entry.from > best.from || (entry.from === best.from && entry.epoch > best.epoch) ? entry : best),
    undefined,
  );
  return latest ?? (peers.rotation === 0 ? undefined : live.find((entry) => entry.epoch === peers.rotation));
}

/**
 * The epochs a store takes items for at `now` (rule 39, step 7): listed by the pinned last head, current at some moment within `TAKEABLE_SLACK_MS` of the clock,
 * before or after, and not older than the rotation epoch. The current epoch changes only at an epoch's `from`, so the window's start and each `from` inside it are
 * every moment that matters.
 */
export function takeableEpochs(peers: PeersEpochs, now: number): readonly PeersEpoch[] {
  const [start, end] = [now - TAKEABLE_SLACK_MS, now + TAKEABLE_SLACK_MS];
  const moments = [start, ...peers.epochs.map((entry) => entry.from).filter((from) => from > start && from <= end)];
  const taken = new Map<number, PeersEpoch>();
  for (const moment of moments) {
    const current = currentAt(peers, moment);
    if (current !== undefined) {
      taken.set(current.epoch, current);
    }
  }
  return [...taken.values()];
}

/** A link of the pinned chain's `peers` scope (the crypto objects spec, rule 291): the secret of `to` opens the one of the older `epoch`. */
export interface PeersLink {
  readonly epoch: number;
  readonly to: number;
}

/**
 * Whether an opening pass can have, now, the secret of the `peers` epoch whose key id is `kid` (rule 43), as the core reaches one when it opens (the crypto
 * objects spec, rule 292; its `held_for`): the pinned last head lists an epoch with that key id, and its secret is held, or the chain's links climb from it, each
 * to an epoch the last head lists, to one whose secret is held. Key state alone: no envelope, no list and no flag. `held` says whether a live sub-intent holds
 * an epoch's secret. A rotation of the account's own reaches its older epochs the same way, through the links its head carries.
 */
export function reachable(peers: PeersEpochs, links: readonly PeersLink[], held: (epoch: number) => boolean, kid: Uint8Array): boolean {
  const entry = peers.epochs.find((each) => sameBytes(each.kid, kid));
  const climbed = new Set<number>();
  let epoch = entry?.epoch;
  while (epoch !== undefined && !climbed.has(epoch)) {
    if (held(epoch)) {
      return true;
    }
    climbed.add(epoch);
    const from = epoch;
    epoch = links.find((link) => link.epoch === from && link.to > from && peers.epochs.some((listed) => listed.epoch === link.to))?.to;
  }
  return false;
}

/** Rule 39's step 6: the context exactly `use`, `from`, `to`, `id`, `at` and `exp`, of this route, this sender, this account and a time the Sylo takes. */
function readContext(
  header: EnvelopeHeader,
  view: SenderView,
  from: Uint8Array,
  now: number,
): { readonly id: Uint8Array; readonly at: number; readonly exp: number } | undefined {
  const ctx = header.ctx;
  const names = Object.keys(ctx).sort();
  if (names.join(",") !== "at,exp,from,id,to,use" || ctx.use !== "peer-item") {
    return undefined;
  }
  const { id, at, exp } = ctx;
  if (!(ctx.from instanceof Uint8Array && sameBytes(ctx.from, from) && ctx.to instanceof Uint8Array && sameBytes(ctx.to, view.account))) {
    return undefined;
  }
  if (!(id instanceof Uint8Array && id.length === 16 && isTime(at) && isTime(exp))) {
    return undefined;
  }
  if (exp <= at || exp - at > MAX_LIFE_MS || at > now + AT_AHEAD_MS || exp <= now) {
    return undefined;
  }
  return { id, at, exp };
}

/**
 * Rules 39 to 41 for one sender: the first answer that applies, and what is kept of the call. `header` is the envelope's header as the core decoded it, or
 * undefined for bytes that are no envelope's. It changes nothing itself, and it is given nothing that says whether the sender is blocked or admitted (rule 40).
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: rule 39's nine steps in their order, each answering before the next is looked at
export function senderDecision(view: SenderView, from: Uint8Array, envelope: Uint8Array, header: EnvelopeHeader | undefined, now: number): SenderDecision {
  const plain = (answer: PeerAnswer, check: StoreCheck, counted: boolean): SenderDecision => ({ answer, check, counted, unknownKid: false });
  const { sender, others } = view;
  // 1. Production refuses the route in this version.
  if (view.production) {
    return plain({ answer: "refused", code: "not_available" }, "production", false);
  }
  // 2. No pinned chain: `gone` only of an account that is gone.
  if (view.chain !== "held") {
    return plain({ answer: view.chain === "deleted" ? "gone" : "busy" }, "chain", false);
  }
  // The hard bound of the senders counts are kept for (rule 41), before anything is counted.
  if (!sender.known && view.senders >= MAX_SENDERS) {
    return plain({ answer: "busy" }, "sender_table", false);
  }
  // 3. Whether the sender is blocked or not admitted is no part of its answer: `applyFlag` reads it, after this.
  // 4. The hour's calls, whatever they were answered.
  if (sender.calls.filter((at) => at > now - HOUR_MS).length >= HOUR_CALLS) {
    return plain({ answer: "busy" }, "hour", true);
  }
  // 5. The size.
  if (envelope.length > MAX_ENVELOPE_BYTES) {
    return plain({ answer: "refused", code: "too_large" }, "size", true);
  }
  // 6. The header and its context.
  const context = header === undefined || header.auth ? undefined : readContext(header, view, from, now);
  if (header === undefined || context === undefined) {
    return plain({ answer: "refused", code: "bad_envelope" }, "envelope", true);
  }
  // 7. The key it is sealed to.
  if (!takeableEpochs(view.peers, now).some((entry) => sameBytes(entry.kid, header.kid))) {
    return {
      answer: { answer: "stale_key", ...(view.card === undefined ? {} : { card: view.card }) },
      check: "key",
      counted: true,
      unknownKid: !view.peers.epochs.some((entry) => sameBytes(entry.kid, header.kid)),
    };
  }
  // 8. Taken before under the same id.
  if (sender.seen(context.id)) {
    return plain({ answer: "held" }, "seen", true);
  }
  // 9. The limits: the sender's own, then everyone's, which a sender reads as what the others charged plus its own counts.
  if (sender.items >= SENDER_DAY_ITEMS) {
    return plain({ answer: "busy" }, "sender_day", true);
  }
  if (sender.held >= SENDER_HELD_ITEMS) {
    return plain({ answer: "busy" }, "sender_held", true);
  }
  if (others.items + sender.items >= DAY_ITEMS) {
    return plain({ answer: "busy" }, "day_total", true);
  }
  if (others.held + sender.held >= HELD_ITEMS) {
    return plain({ answer: "busy" }, "held_total", true);
  }
  // The bytes: the item's own size with what is held. At the bound it is taken, and a shorter one may be where a longer one was not.
  if (sender.heldBytes + envelope.length > SENDER_HELD_BYTES) {
    return plain({ answer: "busy" }, "sender_bytes", true);
  }
  if (others.heldBytes + sender.heldBytes + envelope.length > HELD_BYTES) {
    return plain({ answer: "busy" }, "bytes_total", true);
  }
  const taken: StoredItem = { id: context.id, at: context.at, exp: context.exp, size: envelope.length, kid: header.kid };
  return { answer: { answer: "held" }, check: "taken", counted: true, unknownKid: false, taken };
}

/**
 * The one place the flag is read (rule 40): an id taken from a sender that is blocked or not admitted has no envelope stored and is charged to none of the
 * receiver's shared totals. Nothing else of the decision changes.
 */
export function applyFlag(decision: SenderDecision, hidden: boolean): StoreOutcome {
  const real = decision.taken !== undefined && !hidden;
  return { ...decision, keep: real, charge: real };
}

/** Rules 39 to 41 as one step: the sender's decision, then the flag. */
export function peerStore(view: StoreView, from: Uint8Array, envelope: Uint8Array, header: EnvelopeHeader | undefined, now: number): StoreOutcome {
  const { hidden, ...sender } = view;
  return applyFlag(senderDecision(sender, from, envelope, header, now), hidden);
}

/** The UTC day a moment falls in, as the day's counts name it. */
export function utcDay(now: number): number {
  return Math.floor(now / DAY_MS);
}
