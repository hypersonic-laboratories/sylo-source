// A group's key sets as this device holds them to its log (the chats spec, rules 44 to 46; the crypto objects spec, rule 386): whom a set must name, when the
// next one is due, and what the next one this device makes holds. The core checks a set's form and signature and opens it; whether it names the right people
// and epochs is this, against the log this device checked, the line notes it checked itself and the gone marks the object shows.
import type { ChatGroup, ChatKeySet } from "@sylo/crypto";
import { sameBytes } from "./bytes.ts";
import { b64, cardCounts, type GroupCard, type MemberEntry, newestCardOf } from "./group-log.ts";

/** The most `missed` in one set (rule 52); the rest follow in the sets after. */
export const MOST_MISSED = 128;
/** The maker was never invited: what they missed counts from entry 2, `make` (rule 45). */
const MAKE_ENTRY = 2;

/** What this device knows of an epoch's set: the entry it names, whom its `to` has, its `check`, and whether it opened here. */
export interface KnownEpoch {
  readonly epoch: number;
  readonly log: number;
  readonly to: readonly string[];
  readonly check: Uint8Array;
  readonly opens: boolean;
  /** What its `missed` handed on, each `account:epoch`: an epoch handed to someone once isn't handed to them again. */
  readonly handed?: readonly string[];
  /** Whom it left out (rule 44), each account. */
  readonly out?: readonly string[];
}

/** A gone mark (rule 46): from the epoch after `epoch` on, the account is sealed to no more. */
export interface GoneMark {
  readonly account: string;
  readonly epoch: number;
}

/** A line note this device checked itself (rule 44): its last statement, and how many lock-outs it counts. */
export interface CheckedNote {
  readonly account: string;
  readonly n: number;
  readonly id: Uint8Array;
  readonly rotations: number;
}

/** The gone accounts for a set of `epoch`: a mark counts for the epoch after the one kept with it, and every later one. */
export function goneFor(marks: readonly GoneMark[], epoch: number): ReadonlySet<string> {
  return new Set(marks.filter((mark) => epoch > mark.epoch).map(({ account }) => account));
}

/** The entry from which an account's `missed` count: its newest invite, or `make` for the maker. */
export function missedFrom(group: ChatGroup, account: Uint8Array): number | undefined {
  const member = group.members.find((each) => sameBytes(each.account, account));
  return member === undefined ? undefined : (member.invite ?? MAKE_ENTRY);
}

/** A note that leaves `account` out: one this device checked whose count of lock-outs is above that of their newest card in the log. */
export function noteAbove(notes: readonly CheckedNote[], cards: readonly GroupCard[], account: Uint8Array): CheckedNote | undefined {
  const card = newestCardOf(cards, account);
  const note = notes.find((each) => each.account === b64(account));
  return note !== undefined && note.rotations > (card?.rotations ?? 0) ? note : undefined;
}

export interface SetFacts {
  /** Who was in at the entry the set names; undefined when that is older than what this device kept. */
  readonly group: ChatGroup | undefined;
  readonly marks: readonly GoneMark[];
  readonly notes: readonly CheckedNote[];
  readonly cards: readonly GroupCard[];
  /** Every earlier epoch's set this device knows. */
  readonly epochs: readonly KnownEpoch[];
  /**
   * The count of lock-outs of `account`'s newest card in the log up to entry `n`, the set's: what someone left out is held to (rule 45). Without it, their
   * newest card in the whole log, as for a set made now.
   */
  readonly rotationsAt?: (account: Uint8Array, n: number) => number | undefined;
}

/**
 * How a set stands by rule 45: `good`; `old`, it names an entry older than this device kept, so it is only opened; `waits`, an earlier set it hands on isn't
 * known yet; `note`, it leaves out someone with no note this device checked (rule 44, step 4: nothing is sent here, and the notes are read again); or `bad`.
 */
export type SetStand = "good" | "old" | "waits" | "note" | "bad";

export function setStand(set: ChatKeySet, { group, marks, notes, cards, epochs, rotationsAt }: SetFacts): SetStand {
  if (group === undefined) {
    return "old";
  }
  if (!namesTheMembers(set, group, marks) || !isSigner(set, group, marks, cards)) {
    return "bad";
  }
  const stands = [
    ...(set.out ?? []).map((left) => outStand(left, notes, rotationsAt?.(left.account, set.log.n) ?? newestCardOf(cards, left.account)?.rotations ?? 0)),
    ...(set.missed ?? []).map((missed) => missedStand(missed, set, group, epochs)),
  ];
  // the worst of them: bad, then note, then waits
  return (["bad", "note", "waits"] as const).find((stand) => stands.includes(stand)) ?? "good";
}

/**
 * Whether the set's signer may make it (rule 45): a member at the entry it names, not marked gone, not left out, in its own `to`, under the card `to` names
 * for them, on a line held. Anyone else's set, a removed member's or an invited account's among them, is taken by no device.
 */
function isSigner(set: ChatKeySet, group: ChatGroup, marks: readonly GoneMark[], cards: readonly GroupCard[]): boolean {
  const { by } = set;
  const isMember = group.members.some((member) => sameBytes(member.account, by.account));
  const isOut = (set.out ?? []).some((each) => sameBytes(each.account, by.account));
  const to = set.to.find((each) => sameBytes(each.account, by.account));
  const card = cards.find((each) => sameBytes(each.account, by.account) && each.rotations === by.rotations && each.n === by.n);
  // on a line with `held` (rule 45), as `cardCounts` says: of a member who isn't the person's contact that is the line the newest invite names, held at 0
  const isHeld = card !== undefined && cardCounts(card);
  return isMember && !goneFor(marks, set.epoch).has(b64(by.account)) && !isOut && to !== undefined && to.rotations === by.rotations && to.n === by.n && isHeld;
}

/** Whether `to` and `out` together name exactly the members at the set's entry who aren't marked gone for its epoch, each once (rule 45). */
function namesTheMembers(set: ChatKeySet, group: ChatGroup, marks: readonly GoneMark[]): boolean {
  const gone = goneFor(marks, set.epoch);
  const named = [...set.to, ...(set.out ?? [])].map(({ account }) => b64(account));
  const members = group.members.map(({ account }) => b64(account)).filter((account) => !gone.has(account));
  return named.length === new Set(named).size && named.length === members.length && members.every((account) => named.includes(account));
}

/**
 * Someone left out stands only on a note this device checked, whose count of lock-outs is higher than that of their newest card in the log at the set's entry
 * (`rotations`), and whose last statement is the one `out` names (rule 44, step 4; rule 45). A card of theirs that came in after the set, with the note's count,
 * doesn't make it wrong: their own device reads it only once that card went in, and must open it to be taken back.
 */
function outStand(left: NonNullable<ChatKeySet["out"]>[number], notes: readonly CheckedNote[], rotations: number): SetStand {
  const note = notes.find((each) => each.account === b64(left.account));
  if (note === undefined || note.rotations <= rotations) {
    return "note";
  }
  return note.n === left.n && sameBytes(note.id, left.id) ? "good" : "bad";
}

/** An epoch handed on to someone in `to` who had no box in it, whose set names an entry from their newest invite on (rule 45). */
function missedStand(
  { account, epoch }: NonNullable<ChatKeySet["missed"]>[number],
  set: ChatKeySet,
  group: ChatGroup,
  epochs: readonly KnownEpoch[],
): SetStand {
  const from = missedFrom(group, account);
  const earlier = epochs.find((each) => each.epoch === epoch);
  if (!set.to.some((each) => sameBytes(each.account, account)) || from === undefined || epoch >= set.epoch) {
    return "bad";
  }
  if (earlier === undefined) {
    return "waits";
  }
  return earlier.log < from || earlier.to.includes(b64(account)) ? "bad" : "good";
}

/** The kinds of member entry after which a set is due (rule 45): who is a member changed, or the name, or an invite began. */
const MAKES_DUE: readonly MemberEntry["kind"][] = ["invite", "join", "leave", "remove", "rename"];

export interface DueFacts {
  readonly newest: ChatKeySet | undefined;
  /** The member entries of the log. */
  readonly entries: readonly MemberEntry[];
  /** Who is in now, at the log's newest entry. */
  readonly group: ChatGroup | undefined;
  readonly marks: readonly GoneMark[];
  readonly notes: readonly CheckedNote[];
  readonly cards: readonly GroupCard[];
  /** Somebody said they lack an epoch, or that the newest set didn't open for them, since it came. */
  readonly lacked: boolean;
}

/** Whether a set with the next epoch is due (rules 11, 44 and 45). */
export function isSetDue({ newest, entries, group, marks, notes, cards, lacked }: DueFacts): boolean {
  if (newest === undefined || lacked) {
    return true;
  }
  if (entries.some(({ n, kind }) => n > newest.log.n && MAKES_DUE.includes(kind))) {
    return true;
  }
  const gone = goneFor(marks, newest.epoch + 1);
  for (const to of newest.to) {
    const card = newestCardOf(cards, to.account);
    // sealed to a card that isn't the newest, to someone to be left out, or to someone marked gone since
    if (gone.has(b64(to.account)) || (card !== undefined && (card.rotations !== to.rotations || card.n !== to.n))) {
      return true;
    }
    if (noteAbove(notes, cards, to.account) !== undefined) {
      return true;
    }
  }
  // someone left out whose card with the count of the note is in now, to be taken back
  return (newest.out ?? []).some(
    ({ account }) => group?.members.some((member) => sameBytes(member.account, account)) === true && !noteAbove(notes, cards, account),
  );
}

export interface NextSet {
  /** The others it is sealed to, each by the card this device seals to. */
  readonly to: readonly GroupCard[];
  readonly out: readonly { readonly account: Uint8Array; readonly n: number; readonly id: Uint8Array }[];
  readonly missed: readonly { readonly account: Uint8Array; readonly epoch: number }[];
}

/**
 * Whom the next set is for, by the log now (rule 45): every member who isn't gone, those with a note above their card left out on it, and each of the others by
 * the newest card this device checked of them, `held` among `cards`; with what each missed of the epochs whose secrets this device holds.
 */
export function nextSet(
  me: Uint8Array,
  { group, marks, notes, cards, epochs }: Omit<SetFacts, "group"> & { readonly group: ChatGroup },
  epoch: number,
): NextSet | undefined {
  const gone = goneFor(marks, epoch);
  const to: GroupCard[] = [];
  const out: NextSet["out"][number][] = [];
  const missed: NextSet["missed"][number][] = [];
  const wanted: { readonly account: Uint8Array; readonly epochs: readonly number[] }[] = [];
  const living = group.members.filter(({ account }) => !gone.has(b64(account))).toSorted((one, two) => compareBytes(one.account, two.account));
  for (const member of living) {
    const note = noteAbove(notes, cards, member.account);
    if (note !== undefined) {
      out.push({ account: member.account, n: note.n, id: note.id });
      continue;
    }
    const card = newestCardOf(cards, member.account);
    if (card === undefined) {
      // a member this device can't seal to yet: nobody is sealed to by a card it hasn't checked
      return;
    }
    if (!sameBytes(member.account, me)) {
      to.push(card);
    }
    if (!sameBytes(member.account, me)) {
      wanted.push({ account: member.account, epochs: missedOf(member.account, member.invite ?? MAKE_ENTRY, epochs, epoch) });
    }
  }
  missed.push(...takeTurns(wanted));
  missed.sort((one, two) => compareBytes(one.account, two.account) || one.epoch - two.epoch);
  return { to, out, missed };
}

/** At most 128 of what everyone wants handed on, taken a turn each so that no one waits behind another; the rest follow in the sets after (rule 45). */
function takeTurns(wanted: readonly { readonly account: Uint8Array; readonly epochs: readonly number[] }[]): NextSet["missed"] {
  const taken: NextSet["missed"][number][] = [];
  const most = Math.max(0, ...wanted.map((each) => each.epochs.length));
  for (let turn = 0; turn < most && taken.length < MOST_MISSED; turn += 1) {
    const round = wanted.flatMap(({ account, epochs }) => (epochs[turn] === undefined ? [] : [{ account, epoch: epochs[turn] as number }]));
    taken.push(...round.slice(0, MOST_MISSED - taken.length));
  }
  return taken;
}

/** The epochs `account` had no box in from `from` on, that this device holds and no set handed them already, oldest first. */
function missedOf(account: Uint8Array, from: number, epochs: readonly KnownEpoch[], epoch: number): readonly number[] {
  const handed = new Set(epochs.flatMap((each) => each.handed ?? []));
  return epochs
    .filter(
      (known) => known.opens && known.epoch < epoch && known.log >= from && !known.to.includes(b64(account)) && !handed.has(`${b64(account)}:${known.epoch}`),
    )
    .map((known) => known.epoch)
    .toSorted((one, two) => one - two);
}

export function compareBytes(one: Uint8Array, two: Uint8Array): number {
  const at = one.findIndex((byte, index) => byte !== two[index]);
  return at === -1 ? one.length - two.length : (one[at] ?? 0) - (two[at] ?? 0);
}
