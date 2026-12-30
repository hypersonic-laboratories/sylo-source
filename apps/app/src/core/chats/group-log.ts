// A group's log as this device checks it (the chats spec, rules 39, 41 and 49; the crypto objects spec, rules 384 and 385): card entries and member entries in
// one numbering, held by the crypto core against the lines this device bears out itself, its own and its contacts' by their pins. Who is in, who is an admin,
// the name's hash and every member's card come from what passed here and from nothing a server says. The log is checked a step at a time, so that where it
// stops passing is known, and who was in at each member entry is kept for the key sets that name it (rule 45).
import type { ChatGroup, ChatLog, ChatRunPlace, KnownLine, LinePlace, SyloCrypto, TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { TalkNumber } from "../people/talk-keys.ts";
import { sameBytes } from "./bytes.ts";
import type { LogStand } from "./chat-log.ts";

/** The part of the crypto core that checks a group. None of it takes a secret. */
export type GroupCore = Pick<SyloCrypto, "chatCardGood" | "chatRun" | "checkChatKeySet" | "decodeObject" | "verifyChatRemoval"> &
  Partial<Pick<SyloCrypto, "decodeCbor" | "verifyGroupLog" | "verifyPerson">>;

/** The kinds of member entry this build knows (rule 384). One of another kind stops the device in that group (the chats spec, rule 49). */
export const MEMBER_KINDS = ["make", "invite", "join", "decline", "leave", "remove", "admin", "rename", "name"] as const;
export type MemberKind = (typeof MEMBER_KINDS)[number];

/** An invite's 30 days (the chats spec, rule 40). */
export const INVITE_MS = 2_592_000_000;
/** The most people in a group, members and open invites together (rule 52). */
export const MOST_IN_GROUP = 20;
/** How many points of who was in a group are kept: a set naming an older entry is only opened, never sealed under (rule 45). */
const AGES_KEPT = 64;
const ID_BYTES = 32;

/** A member entry, read. */
export interface MemberEntry {
  readonly id: Uint8Array;
  readonly n: number;
  readonly kind: MemberKind;
  /** The card that signed it. */
  readonly by: TalkNumber & { readonly account: Uint8Array };
  readonly of: Uint8Array;
  readonly at: number;
  readonly first?: Uint8Array;
  readonly named?: Uint8Array;
  readonly box?: Uint8Array;
  readonly epoch?: number;
  readonly me?: Uint8Array;
  readonly self?: Uint8Array;
}

/** A card entry, read: whom it is about, whether a run goes on after it, and for the last one of a run the card it carries. */
export interface CardEntry {
  readonly id: Uint8Array;
  readonly n: number;
  readonly of: Uint8Array;
  readonly step: "own" | "brought";
  readonly more: boolean;
  /** The first id of a line that begins in it. */
  readonly begins?: Uint8Array;
  readonly card?: TalkNumber & { readonly bytes: Uint8Array };
}

export type GroupEntry = { readonly member: MemberEntry } | { readonly card: CardEntry };

/** Who was in at a member entry: the group as the log stood just after it. */
export interface GroupAge {
  readonly n: number;
  readonly group: ChatGroup;
}

/** A card a group's log has of someone, with the line it stands on. */
export interface GroupCard extends TalkNumber {
  readonly account: Uint8Array;
  readonly card: Uint8Array;
  readonly cut: ChatRunPlace;
  readonly statement: LinePlace;
  /** Its line's first id, and the highest number there this device bears out, or null for a line nobody vouched for. */
  readonly line: Uint8Array;
  readonly held: number | null;
  /** On the line the account has now, the log's last of theirs; not one they had before. */
  readonly current: boolean;
}

/** What is known of a group's log: the log that passed, how it stands past it, and who was in at its latest member entries. */
export interface CheckedGroup {
  readonly log: ChatLog | null;
  /** How many of the entries given are in it. */
  readonly taken: number;
  readonly stand: LogStand;
  readonly ages: readonly GroupAge[];
}

/** What the core says of an entry of a form only a later version writes (rule 36). */
const NEWER: readonly string[] = ["unknown_critical_extension", "unsupported_version", "wrong_type"];

const isBytes = (value: unknown): value is Uint8Array => value instanceof Uint8Array;
const numberIn = (map: TapeMap, name: string): number => Number(map[name]);
const bytesOf = (map: TapeMap, name: string): Uint8Array | undefined => (isBytes(map[name]) ? map[name] : undefined);
export const b64 = (bytes: Uint8Array): string => encodeBase64url(bytes);

/** One member entry read; undefined for bytes that aren't one, and the core's code for one of a kind or a form this build doesn't know. */
export function readMember(core: Pick<GroupCore, "decodeObject">, entry: Uint8Array): MemberEntry | string | undefined {
  const read = core.decodeObject("chat-member", entry);
  if (!read.ok) {
    return read.code === "wrong_type" ? undefined : read.code;
  }
  const { object, id } = read;
  const kind = String(object.kind);
  const by = object.by as TapeMap;
  const of = bytesOf(object, "of");
  const account = bytesOf(by, "account");
  if (!MEMBER_KINDS.some((known) => known === kind) || of === undefined || account === undefined) {
    return "unknown_kind";
  }
  const optional = (name: string): Record<string, Uint8Array> => {
    const value = bytesOf(object, name);
    return value === undefined ? {} : { [name]: value };
  };
  return {
    id,
    n: numberIn(object, "n"),
    kind: kind as MemberKind,
    by: { account, rotations: numberIn(by, "rotations"), n: numberIn(by, "n") },
    of,
    at: numberIn(object, "at"),
    ...optional("first"),
    ...optional("named"),
    ...optional("box"),
    ...optional("me"),
    ...optional("self"),
    ...(object.epoch === undefined ? {} : { epoch: numberIn(object, "epoch") }),
  };
}

function readCard(core: Pick<GroupCore, "decodeObject">, entry: Uint8Array): CardEntry | string {
  const read = core.decodeObject("chat-card", entry);
  if (!read.ok) {
    return read.code;
  }
  const { object, id } = read;
  const of = bytesOf(object, "of");
  if (of === undefined) {
    return "invalid_object";
  }
  const [first] = (object.line ?? []) as readonly Uint8Array[];
  const statement = first === undefined ? undefined : core.decodeObject("peer-line", first);
  const bytes = bytesOf(object, "card");
  const card = bytes === undefined ? undefined : core.decodeObject("talk-card", bytes);
  return {
    id,
    n: numberIn(object, "n"),
    of,
    step: object.step === "own" ? "own" : "brought",
    more: object.more === true,
    ...(statement?.ok === true && statement.object.n === 0 ? { begins: statement.id } : {}),
    ...(bytes !== undefined && card?.ok === true ? { card: { rotations: Number(card.object.rotations), n: Number(card.object.n), bytes } } : {}),
  };
}

/** One entry of a group's log read, or the core's code for one that doesn't read. */
export function readGroupEntry(core: Pick<GroupCore, "decodeObject">, entry: Uint8Array): GroupEntry | string {
  const member = readMember(core, entry);
  if (member !== undefined) {
    return typeof member === "string" ? member : { member };
  }
  const card = readCard(core, entry);
  return typeof card === "string" ? card : { card };
}

/** The entries in the steps they are checked in: a run of card entries whole, a member entry alone, the first run with `make`, an invite with the card it brings. */
function stepsOf(read: readonly GroupEntry[], from: ChatLog | null): readonly (readonly number[])[] {
  const steps: number[][] = [];
  let at = 0;
  while (at < read.length) {
    const step: number[] = [];
    const runFrom = (start: number): number => {
      let end = start;
      while (end < read.length) {
        const one = read[end];
        step.push(end);
        end += 1;
        if (one === undefined || !("card" in one) || !one.card.more) {
          break;
        }
      }
      return end;
    };
    const first = read[at];
    if (first !== undefined && "card" in first) {
      at = runFrom(at);
      const next = read[at];
      // the log begins with its maker's card and `make` (rule 385, step 1)
      if (from === null && steps.length === 0 && next !== undefined && "member" in next && next.member.kind === "make") {
        step.push(at);
        at += 1;
      }
    } else if (first !== undefined) {
      step.push(at);
      at += 1;
      const next = read[at];
      // an invite with the card it brings (rule 385, step 5)
      if (first.member.kind === "invite" && next !== undefined && "card" in next && sameBytes(next.card.of, first.member.of)) {
        at = runFrom(at);
      }
    }
    steps.push(step);
  }
  return steps;
}

/** How a log stands past an entry the core refused, by its code. */
function standOf(code: string): LogStand {
  if (code === "stale_line") {
    return "stale";
  }
  if (code === "contact_mismatch") {
    // a line this device's pin doesn't name yet: someone invited anew on a line they started over, before this device linked with them again. It waits, and
    // is checked again with each read of the log, so it passes once the pin moves (rule 21)
    return "waits";
  }
  return NEWER.includes(code) || code === "unknown_kind" ? "update" : "broken";
}

/** The entries read, up to one that doesn't read, and how the log stands with that one. */
function readAll(core: Pick<GroupCore, "decodeObject">, entries: readonly Uint8Array[]): { readonly read: readonly GroupEntry[]; readonly end?: LogStand } {
  const read: GroupEntry[] = [];
  for (const entry of entries) {
    const one = readGroupEntry(core, entry);
    if (typeof one === "string") {
      return { read, end: standOf(one) };
    }
    read.push(one);
  }
  return { read };
}

/**
 * Checks `entries`, the log's next after `from`, step by step with the lines this device knows (rule 49), until a step doesn't pass: the log up to there, and how
 * it stands. Each member entry that passed adds who was in just after it to `ages`.
 */
export function checkGroupLog(
  core: Pick<GroupCore, "decodeObject" | "verifyGroupLog">,
  chat: string,
  from: ChatLog | null,
  entries: readonly Uint8Array[],
  first: readonly KnownLine[],
  ages: readonly GroupAge[] = [],
): CheckedGroup {
  const verify = core.verifyGroupLog;
  if (verify === undefined) {
    return { log: from, taken: 0, stand: "update", ages };
  }
  const { read, end } = readAll(core, entries);
  let log = from;
  let taken = 0;
  const kept = [...ages];
  for (const step of stepsOf(read, from)) {
    const given = step.map((at) => entries[at] as Uint8Array);
    const checked = verify.call(core, { chat, entries: given, from: log, first: [...first] });
    if (!checked.ok) {
      return { log, taken, stand: standOf(checked.code), ages: kept.slice(-AGES_KEPT) };
    }
    log = checked.log;
    taken += given.length;
    if (step.some((at) => "member" in (read[at] as GroupEntry)) && checked.log.group !== undefined) {
      kept.push({ n: checked.log.n, group: checked.log.group });
    }
  }
  return { log, taken, stand: end ?? "whole", ages: kept.slice(-AGES_KEPT) };
}

/** Who was in at entry `n`, by the newest member entry at or before it; undefined where that is older than what is kept. */
export function groupAt(ages: readonly GroupAge[], log: ChatLog | null, n: number): ChatGroup | undefined {
  if (log === null || n > log.n) {
    return undefined;
  }
  // the kept points are the newest ones, so where one is at or before `n`, the newest such is the member entry that `n` stands after
  return ages.findLast((each) => each.n <= n)?.group;
}

/** The cards a checked group's log has of everyone, each one's oldest first, those on a line nobody vouched for among them. */
export function groupCards(core: Pick<GroupCore, "decodeObject">, log: ChatLog | null): readonly GroupCard[] {
  return (log?.accounts ?? []).flatMap(({ account, lines }) =>
    lines.flatMap((line, at) =>
      (line.held === null ? line.unvouched : line.cards).flatMap(({ card, cut, statement }): GroupCard[] => {
        const read = core.decodeObject("talk-card", card);
        if (!read.ok) {
          return [];
        }
        const place = { cut, statement, line: line.ids.slice(0, ID_BYTES), held: line.held, current: at === lines.length - 1 };
        return [{ account, rotations: Number(read.object.rotations), n: Number(read.object.n), card, ...place }];
      }),
    ),
  );
}

/**
 * Whether a card counts (the chats spec, rules 45 and 49): on a line with `held`. On the account's line now, one this device gave or the one the newest invite
 * names, it isn't held to a statement this device bears out: of the latter `held` is 0 (the crypto objects spec, rule 385, step 4) and its statements past 0
 * are the log's, so no card past statement 0 of a member who isn't the person's contact would count, nor a set they make. On a line the account had before,
 * ended, a card past `held` is void (rule 381, `card_good` step 3), and stays so.
 */
export function cardCounts(card: GroupCard): boolean {
  return card.held !== null && (card.current || card.statement.n <= card.held);
}

/** The newest card the log has of `account` that counts (`cardCounts`). */
export function newestCardOf(cards: readonly GroupCard[], account: Uint8Array): GroupCard | undefined {
  return cards.findLast((card) => sameBytes(card.account, account) && cardCounts(card));
}

/** The statements of `account`'s line that the log's card entries carry, from its newest statement 0 on: what a line note goes on from (rule 44). */
export function carriedLine(core: Pick<GroupCore, "decodeObject">, entries: readonly Uint8Array[], account: Uint8Array): readonly Uint8Array[] {
  const lines: Uint8Array[][] = [];
  for (const entry of entries) {
    const read = core.decodeObject("chat-card", entry);
    if (!(read.ok && isBytes(read.object.of) && sameBytes(read.object.of, account))) {
      continue;
    }
    for (const statement of (read.object.line ?? []) as readonly Uint8Array[]) {
      const said = core.decodeObject("peer-line", statement);
      if (said.ok && said.object.n === 0) {
        lines.push([]);
      }
      lines.at(-1)?.push(statement);
    }
  }
  return lines.at(-1) ?? [];
}

/** Whether an invite is still open at `now`, by the object's clock: 30 days from its own time (rule 40). */
export const isOpenInvite = ({ at }: { readonly at: number }, now: number): boolean => now - at < INVITE_MS;

/** Where `account` stands in a group by its log at `now`: a member, an admin among them, invited, or neither. */
export function standingIn(group: ChatGroup | undefined, account: Uint8Array, now: number): "admin" | "member" | "invited" | undefined {
  const member = group?.members.find((each) => sameBytes(each.account, account));
  if (member !== undefined) {
    return member.admin ? "admin" : "member";
  }
  const invited = group?.invited.find((each) => sameBytes(each.account, account));
  return invited !== undefined && isOpenInvite(invited, now) ? "invited" : undefined;
}

/** The admins of a group who aren't marked gone: none left, and nobody can invite, take out, make an admin or rename (rule 47). */
export function adminsOf(group: ChatGroup | undefined, gone: ReadonlySet<string>): readonly Uint8Array[] {
  return (group?.members ?? []).filter(({ admin, account }) => admin && !gone.has(b64(account))).map(({ account }) => account);
}

/** The member the app proposes as the next admin when the last one leaves: the oldest `join` of those in the group now, gone ones left out (rule 47). */
export function nextAdmin(group: ChatGroup | undefined, me: Uint8Array, gone: ReadonlySet<string>): Uint8Array | undefined {
  const others = (group?.members ?? []).filter(({ account }) => !sameBytes(account, me) && !gone.has(b64(account)));
  return others.toSorted((one, two) => one.since - two.since)[0]?.account;
}

/** The members of `group` and those it invited whose invite is open at `now`: together at most 20 (rule 52). */
export function peopleIn(group: ChatGroup | undefined, now: number): number {
  return (group?.members.length ?? 0) + (group?.invited.filter((each) => isOpenInvite(each, now)).length ?? 0);
}

/** The member entries among `entries`, read: the ones that passed the core, so each reads. */
export function membersIn(core: Pick<GroupCore, "decodeObject">, entries: readonly Uint8Array[]): readonly MemberEntry[] {
  return entries.flatMap((entry) => {
    const read = readMember(core, entry);
    return read === undefined || typeof read === "string" ? [] : [read];
  });
}
