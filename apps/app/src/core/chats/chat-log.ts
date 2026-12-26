// A chat's log as this device checks it (the chats spec, rules 21 and 23): the crypto core says whether entries pass against the lines the device
// knows, and this finds what to give it, how far a log it refuses still passes, and what stands behind each card. Nothing here comes from a server's
// word: a line is known by the account's own chain, by a contact's pin, or by what the account's own entries say of the other person.
import type { ChatLog, ChatRunPlace, KnownLine, LinePlace, SyloCrypto, TapeMap } from "@sylo/crypto";
import { isNewer, type TalkNumber } from "../people/talk-keys.ts";
import { sameBytes } from "./bytes.ts";

/** The part of the crypto core that checks a chat. None of it takes a secret. */
export type ChatsCore = Pick<
  SyloCrypto,
  "chatCardGood" | "chatRun" | "checkChatKeySet" | "decodeObject" | "directChat" | "verifyChatEntries" | "verifyChatRemoval"
>;

/** Whose chat it is: its name, this device's account and the other person's. */
export interface ChatPair {
  readonly chat: string;
  readonly me: Uint8Array;
  readonly other: Uint8Array;
}

/** What this device bears out of the two people's lines itself (rule 21), each account's oldest first and the one it has now last. */
export interface ChatLines {
  readonly own: readonly KnownLine[];
  /** How many lock-outs this device's own chain has now. */
  readonly rotations: number;
  /** Where the contact's pins have stood; none for someone who isn't a contact any more, or on a device that never had one. */
  readonly pins: readonly KnownLine[];
}

/**
 * How a log stands: all of it passed (`whole`); its next entry begins a line this device doesn't know yet, or hasn't come (`waits`); a line ends before
 * the statement held and the ones between aren't here (`stale`); it holds something only a newer build reads (`update`); or it parted from what this
 * device knows, for good (`broken`).
 */
export type LogStand = "whole" | "waits" | "stale" | "update" | "broken";

/** An entry of the log, read: whom it is about, and for the last one of a run the card it carries and where the one before it ends. */
export interface ReadEntry {
  readonly id: Uint8Array;
  readonly mine: boolean;
  readonly step: "own" | "brought";
  /** The first id of a line that begins with this entry. */
  readonly begins?: Uint8Array;
  readonly card?: TalkNumber;
  readonly cut?: ChatRunPlace;
  readonly more: boolean;
}

/** A card the log has of one of the two, with the line it stands on. */
export interface LoggedCard extends TalkNumber {
  readonly mine: boolean;
  readonly card: Uint8Array;
  readonly cut: ChatRunPlace;
  readonly statement: LinePlace;
  /** Its line's first id, and the highest number there that this device bears out, or null for a line nobody vouched for. */
  readonly line: Uint8Array;
  readonly held: number | null;
}

/** The bytes of an object's id. */
const ID_BYTES = 32;
/** What the core says of an entry of a form only a later version writes (rule 36). */
const NEWER: readonly string[] = ["unknown_critical_extension", "unsupported_version", "wrong_type"];

const bytesIn = (map: TapeMap, name: string): Uint8Array => {
  const value = map[name];
  if (!(value instanceof Uint8Array)) {
    throw new TypeError(`${name} isn't bytes`);
  }
  return value;
};

const mapIn = (value: unknown): TapeMap => value as TapeMap;

/** The number of a talk card the core took, or of one it hasn't seen: undefined for bytes that are no card. */
export function cardNumber(core: ChatsCore, card: Uint8Array): TalkNumber | undefined {
  const read = core.decodeObject("talk-card", card);
  return read.ok ? { rotations: Number(read.object.rotations), n: Number(read.object.n) } : undefined;
}

/** One entry read, or the core's code for one that doesn't decode. */
function readEntry(core: ChatsCore, pair: ChatPair, entry: Uint8Array): ReadEntry | string {
  const read = core.decodeObject("chat-card", entry);
  if (!read.ok) {
    return read.code;
  }
  const { object, id } = read;
  const [first] = object.line as readonly Uint8Array[];
  const statement = first === undefined ? undefined : core.decodeObject("peer-line", first);
  const card = object.card instanceof Uint8Array ? cardNumber(core, object.card) : undefined;
  return {
    id,
    mine: sameBytes(bytesIn(object, "of"), pair.me),
    step: object.step === "own" ? "own" : "brought",
    ...(statement?.ok === true && statement.object.n === 0 ? { begins: statement.id } : {}),
    ...(card === undefined ? {} : { card, cut: { seq: Number(mapIn(object.cut).seq), run: bytesIn(mapIn(object.cut), "run") } }),
    more: object.more === true,
  };
}

/** Entries that passed the core, read. */
export function readEntries(core: ChatsCore, pair: ChatPair, entries: readonly Uint8Array[]): readonly ReadEntry[] {
  return entries.map((entry) => {
    const read = readEntry(core, pair, entry);
    if (typeof read === "string") {
      throw new TypeError(`the core took an entry that doesn't decode: ${read}`);
    }
    return read;
  });
}

/** One entry with a card, and the ones of its run before it. */
interface Run {
  readonly entries: readonly Uint8Array[];
  readonly opens: ReadEntry;
}

/** The entries in runs, each whole, up to one that doesn't read or a run with no end, and how the log stands with that one. */
function runsOf(core: ChatsCore, pair: ChatPair, entries: readonly Uint8Array[]): { readonly runs: readonly Run[]; readonly end?: "update" | "broken" } {
  const runs: Run[] = [];
  let open: { readonly entries: Uint8Array[]; readonly opens: ReadEntry } | undefined;
  for (const entry of entries) {
    const read = readEntry(core, pair, entry);
    if (typeof read === "string") {
      return { runs, end: NEWER.includes(read) ? "update" : "broken" };
    }
    open ??= { entries: [], opens: read };
    open.entries.push(entry);
    if (!read.more) {
      runs.push(open);
      open = undefined;
    }
  }
  return open === undefined ? { runs } : { runs, end: "broken" };
}

/** The first ids of the lines a checked log has of `account`, oldest first. */
function linesIn(log: ChatLog, account: Uint8Array): readonly Uint8Array[] {
  const person = log.accounts.find((each) => sameBytes(each.account, account));
  return (person?.lines ?? []).map(({ ids }) => ids.slice(0, ID_BYTES));
}

/** Those of the lines known that go in: up to the last one the log has, and none when it has none (rule 23, step 2). */
function upToLog(log: ChatLog, account: Uint8Array, known: readonly KnownLine[]): readonly KnownLine[] {
  const there = linesIn(log, account);
  return known.slice(0, known.findLastIndex(({ id }) => there.some((each) => sameBytes(each, id))) + 1);
}

/** The cards a checked log has of the two people, each one's oldest first, those on a line nobody vouched for among them. */
export function cardsIn(core: ChatsCore, pair: ChatPair, log: ChatLog | null): readonly LoggedCard[] {
  return (log?.accounts ?? []).flatMap(({ account, lines }) =>
    lines.flatMap((line) =>
      (line.held === null ? line.unvouched : line.cards).flatMap(({ card, cut, statement }): LoggedCard[] => {
        const number = cardNumber(core, card);
        const place = { cut, statement, line: line.ids.slice(0, ID_BYTES), held: line.held };
        return number === undefined ? [] : [{ ...number, mine: sameBytes(account, pair.me), card, ...place }];
      }),
    ),
  );
}

/** What the account's own entries say the other person's line begins with, where they count for this device (rule 21); nothing otherwise. */
function toldLine(core: ChatsCore, pair: ChatPair, log: ChatLog, lines: ChatLines): readonly KnownLine[] {
  const { other } = log.accounts.find((each) => sameBytes(each.account, pair.me)) ?? {};
  const newest = cardsIn(core, pair, log).findLast(({ mine }) => mine);
  return other === undefined || newest?.rotations !== lines.rotations ? [] : [{ account: pair.other, id: other, statement: null }];
}

/** Every line this device knows of the two, for what it asks of a message (`chatCardGood`). `log` is one that passed with these. */
export function everyLine(core: ChatsCore, pair: ChatPair, log: ChatLog, lines: ChatLines): readonly KnownLine[] {
  return [...lines.own, ...(lines.pins.length > 0 ? lines.pins : toldLine(core, pair, log, lines))];
}

interface Pass {
  readonly log: ChatLog;
  /** The other person's lines this went by, and how many of each person's went in. */
  readonly others: readonly KnownLine[];
  readonly given: { readonly own: number; readonly others: number };
}

/** Rule 23's steps 1 and 2 for these entries: the log that passes, or the code; `bare` when it is refused whoever's line it carries. */
function pass(
  core: ChatsCore,
  pair: ChatPair,
  from: ChatLog | null,
  entries: readonly Uint8Array[],
  lines: ChatLines,
): Pass | { readonly code: string; readonly bare: boolean } {
  const check = (first: readonly KnownLine[]): ReturnType<ChatsCore["verifyChatEntries"]> =>
    core.verifyChatEntries({ chat: pair.chat, entries: [...entries], from, first: [...first] });
  const bare = check([]);
  if (!bare.ok) {
    return { code: bare.code, bare: true };
  }
  const own = upToLog(bare.log, pair.me, lines.own);
  let others = lines.pins;
  if (others.length === 0) {
    const alone = check(own);
    if (!alone.ok) {
      return { code: alone.code, bare: false };
    }
    others = toldLine(core, pair, alone.log, lines);
  }
  const theirs = upToLog(bare.log, pair.other, others);
  const checked = check([...own, ...theirs]);
  return checked.ok ? { log: checked.log, others, given: { own: own.length, others: theirs.length } } : { code: checked.code, bare: false };
}

export interface LogChecked {
  /** The log up to where it passes; the one given back, when nothing new does. */
  readonly log: ChatLog | null;
  /** How many of the entries given are in it. */
  readonly taken: number;
  readonly stand: LogStand;
}

/** Whether an entry left out begins a line this device doesn't know, or one it knows as earlier than those that went in (rule 23, step 4). */
function beginsElse({ opens }: Run, passed: Pass, lines: ChatLines): boolean {
  const { begins, mine } = opens;
  if (begins === undefined) {
    return false;
  }
  const [known, given] = mine ? [lines.own, passed.given.own] : [passed.others, passed.given.others];
  const at = known.findIndex(({ id }) => sameBytes(id, begins));
  return at === -1 || at < given - 1;
}

/** Whether the log's newest entry about the other person isn't of the line this device knows them by now. */
function behind(pair: ChatPair, { log, others }: Pass): boolean {
  const [now, known] = [linesIn(log, pair.other).at(-1), others.at(-1)];
  return now !== undefined && known !== undefined && !sameBytes(now, known.id);
}

/** How the log stands once `passed` is what passes of it, and `left` the first run that had to be left out. */
function standOf(pair: ChatPair, passed: Pass, left: Run | undefined, lines: ChatLines): LogStand {
  if (left === undefined) {
    return behind(pair, passed) ? "waits" : "whole";
  }
  return beginsElse(left, passed, lines) ? "waits" : "broken";
}

/** Checks these runs after `from`, then all but the last one, and so on, until a check passes: that one, and how many of the runs it took. */
function longestPass(
  core: ChatsCore,
  pair: ChatPair,
  from: ChatLog | null,
  runs: readonly Run[],
  lines: ChatLines,
): { readonly passed: Pass; readonly count: number } | "stale" | undefined {
  const least = from === null ? 1 : 0;
  for (let count = runs.length; count >= least; count -= 1) {
    const entries = runs.slice(0, count).flatMap((run) => run.entries);
    const passed = pass(core, pair, from, entries, lines);
    if ("log" in passed) {
      return { passed, count };
    }
    if (passed.code === "stale_line") {
      return "stale";
    }
    if (passed.bare) {
      return;
    }
  }
  return;
}

/**
 * Checks `entries`, the log's next after `from`, as rule 23 says when a check refuses: with the lines this device knows, up to the last one the log has;
 * then without the last entry, and so on, until a check passes. With no entries it holds the log kept against lines that moved.
 */
export function checkLog(core: ChatsCore, pair: ChatPair, from: ChatLog | null, entries: readonly Uint8Array[], lines: ChatLines): LogChecked {
  const { runs, end } = runsOf(core, pair, entries);
  if (from === null && runs.length === 0) {
    return { log: null, taken: 0, stand: end ?? "whole" };
  }
  const longest = longestPass(core, pair, from, runs, lines);
  if (longest === undefined || longest === "stale") {
    return { log: from, taken: 0, stand: longest ?? "broken" };
  }
  const { passed, count } = longest;
  const taken = runs.slice(0, count).reduce((sum, run) => sum + run.entries.length, 0);
  const stand = standOf(pair, passed, runs[count], lines);
  return { log: passed.log, taken, stand: count === runs.length ? (end ?? stand) : stand };
}

/** Of two cards of one person's, whether they are one. */
export const sameNumber = (one: TalkNumber, two: TalkNumber): boolean => one.rotations === two.rotations && one.n === two.n;

/** Whether `card` is under one of a person's cards before `than`. */
export const isEarlier = (card: TalkNumber, than: TalkNumber): boolean => isNewer(than, card);
