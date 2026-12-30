// What a chat's object decides, apart from the object (docs/specs/chats/v1.md, rules 9 to 19, 24, 31 and 33): each function reads the chat through `ChatView`,
// changes nothing, and gives what to store or throws `Refused`. The object runs each inside the one step that stores (./chat-object.ts). Every check of a
// signature, a hash or a sealed thing's form is the core's.
import type { ChatCard, ChatLine, ChatLog, ChatPerson, ObjectType, SyloCrypto, TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ChatRefusal, ChatRefused, ChatSend, ChatState, ChatTaken } from "@sylo/protocol/chat";
import type { GroupView, OutLeft } from "./group-rules.ts";
import type { AccountLine } from "./own-object.ts";

/** Rule 33's numbers. */
export const BURST_MESSAGES = 30;
export const MESSAGE_GAP_MS = 2000;
export const DAY_MESSAGES = 3000;
export const DAY_BYTES = 4_194_304;
export const PERSON_BYTES = 419_430_400;
export const OBJECT_BYTES = 9_663_676_416;
export const DAY_RUNS = 20;
export const DAY_ENTRY_BYTES = 3_145_728;
export const PASS_REQUESTS = 600;
/** Rule 31: a person's bell from one chat rings at most once in this long. */
export const BELL_GAP_MS = 5000;
/** Rule 17: a member's own object is asked again for a message refused for their pause at most once in this long. */
export const PAUSED_ASK_MS = 60_000;
const DAY_MS = 86_400_000;
/** Why a run that passed the core isn't taken: no line of its account was told, so nobody vouched for the one it carries. */
const NOT_VOUCHED = "not_vouched";
/** The bytes of an object's id. */
const ID_BYTES = 32;

/** The hash or id of nothing: 32 zero bytes. */
export const nothing = (): Uint8Array => new Uint8Array(32);

/** The part of the core a chat's object uses. None of it takes a secret. */
export type ChatCore = Pick<
  SyloCrypto,
  | "chatRun"
  | "checkChatKeySet"
  | "decodeCbor"
  | "decodeObject"
  | "directChat"
  | "encodeCbor"
  | "verifyChatEntries"
  | "verifyChatRemoval"
  | "verifyGroupLog"
  | "verifyPerson"
>;

/** One of the two people, as the object keeps them. */
export interface Member {
  readonly account: string;
  /** Whether their own object answered the chat yet (rule 15). */
  readonly answered: boolean;
  readonly line: AccountLine;
  readonly paused: boolean;
  /** The number of the newest head a pause, or its end, came with (rule 17). */
  readonly head: number;
  readonly gone: boolean;
  /** The bytes of their messages and key sets here; a removed message's don't count. */
  readonly bytes: number;
  /** The UTC day the next two count. */
  readonly day: number;
  readonly dayMessages: number;
  readonly dayBytes: number;
  /** When a message sent now would have its turn if they were sent one each `MESSAGE_GAP_MS`. */
  readonly paceAt: number;
}

export interface CardNumber {
  readonly rotations: number;
  readonly n: number;
}

/** A message's place in the chat (0 and zero bytes for none), and an entry's in its log. */
export interface Place {
  readonly seq: number;
  readonly run: Uint8Array;
}

/** What the log's newest entry about a person has: the number of their card. */
export interface LoggedPerson {
  readonly card: CardNumber;
}

/** The log as the core last checked it, each person with their newest card alone (the core reads no older one to check what comes next). */
export interface CheckedLog {
  readonly log: ChatLog;
  readonly people: Readonly<Record<string, LoggedPerson>>;
}

/**
 * The newest key set: whose it is, the cards it was sealed to, and whether the other person said it didn't open. A group's also has the entry it names and whom it
 * leaves out (rule 45).
 */
export interface NewestSet {
  readonly epoch: number;
  readonly maker: string;
  readonly to: readonly (CardNumber & { readonly account: string })[];
  readonly unopened: boolean;
  readonly log?: number;
  readonly out?: readonly OutLeft[];
}

/** What the decisions read of a chat. */
export interface ChatView {
  readonly chat: string;
  readonly closed: boolean;
  readonly members: readonly Member[];
  readonly newest: Place;
  readonly log: CheckedLog | undefined;
  readonly set: NewestSet | undefined;
  /** The bytes the object's storage takes. */
  readonly objectBytes: number;
  taken(id: string): ChatTaken | undefined;
  runAt(seq: number): Uint8Array | undefined;
  /** A person's newest message: their count, and the SHA-256 of its envelope. */
  newestOf(account: string): { readonly count: number; readonly hash: Uint8Array } | undefined;
  entryId(n: number): Uint8Array | undefined;
  /** A card the log has of `account`, the newest or an older one. */
  cardIn(account: string, card: CardNumber): Uint8Array | undefined;
  /** The `seq` of a person's newest message under a card earlier than this one, one that isn't removed. */
  newestBefore(account: string, card: CardNumber): number | undefined;
  /** Whose message `id` is. */
  senderOf(id: string): string | undefined;
  /** The runs of entries about `account` of one of its identity keys, and their bytes, taken on a UTC day. Each count of lock-outs has one identity key. */
  entriesOn(account: string, rotations: number, day: number): { readonly runs: number; readonly bytes: number };
  /** A group's, from 1.1: what rule 3 keeps of its people beside. */
  readonly group?: GroupView;
}

/** A refusal: its code, what its answer says beside it, and when to try again. */
export class Refused extends Error {
  readonly code: ChatRefusal;
  readonly says: Omit<ChatRefused, "error">;
  readonly waitMs: number | undefined;

  constructor(code: ChatRefusal, says: Omit<ChatRefused, "error"> = {}, waitMs?: number) {
    super(code);
    this.name = "Refused";
    this.code = code;
    this.says = says;
    this.waitMs = waitMs;
  }
}

/** Not a refusal yet: an entry's line isn't one `account`'s own object is known to vouch for, so it is asked once more (rule 13, step 3). */
export class AskFirst extends Error {
  readonly account: string;

  constructor(account: string) {
    super("the account's own object is asked first");
    this.name = "AskFirst";
    this.account = account;
  }
}

export function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  return a === undefined || b === undefined ? a === b : a.length === b.length && a.every((byte, at) => byte === b[at]);
}

/** The UTC day a moment falls in. */
export function utcDay(now: number): number {
  return Math.floor(now / DAY_MS);
}

export function memberOf(view: ChatView, account: string): Member {
  const member = view.members.find((each) => each.account === account);
  if (member === undefined) {
    throw new Error("a pass for someone who isn't in the chat");
  }
  return member;
}

export function otherThan(view: ChatView, account: string): Member {
  const other = view.members.find((each) => each.account !== account);
  if (other === undefined) {
    throw new Error("a chat of one");
  }
  return other;
}

export function decoded(core: ChatCore, type: ObjectType, data: Uint8Array): { readonly object: TapeMap; readonly id: Uint8Array } | { readonly code: string } {
  const outcome = core.decodeObject(type, data);
  return outcome.ok ? { object: outcome.object, id: outcome.id } : { code: outcome.code };
}

/** A member the core's decoding already holds to its form: another type here is a fault of ours. */
export function bytesIn(map: TapeMap, name: string): Uint8Array {
  const value = map[name];
  if (!(value instanceof Uint8Array)) {
    throw new TypeError(`${name} isn't bytes`);
  }
  return value;
}

export function numberIn(map: TapeMap, name: string): number {
  const value = map[name];
  if (typeof value !== "number") {
    throw new TypeError(`${name} isn't a number`);
  }
  return value;
}

export function mapIn(map: TapeMap, name: string): TapeMap {
  const value = map[name];
  if (typeof value !== "object" || value === null || value instanceof Uint8Array || Array.isArray(value)) {
    throw new TypeError(`${name} isn't a map`);
  }
  return value as TapeMap;
}

export const sameNumber = (a: CardNumber | undefined, b: CardNumber): boolean => a !== undefined && a.rotations === b.rotations && a.n === b.n;

/** Rule 16: whether the newest entry about a person states fewer lock-outs than their own object did, or there is none yet (rule 14). */
export function needsCard(log: CheckedLog | undefined, member: Member): boolean {
  const card = log?.people[member.account]?.card;
  return card === undefined || card.rotations < member.line.rotations;
}

/** Rule 17: what `account` is told of the chat. Their own state goes first, and the other person's is `waiting`, whichever it is. */
export function stateFor(view: ChatView, log: CheckedLog | undefined, account: string): ChatState {
  const own = memberOf(view, account);
  if (needsCard(log, own)) {
    return "card_needed";
  }
  if (own.paused) {
    return "paused";
  }
  const other = otherThan(view, account);
  return !other.gone && (other.paused || needsCard(log, other)) ? "waiting" : null;
}

/**
 * Rule 15: the line kept of an account once its own object said `said`. The count and the tip's number only go up. Another first id is a line started over, and
 * is taken, with the tip that came with it, only from an answer the chat `asked` for: a notice that comes late puts no old line back.
 */
export function heardLine(kept: AccountLine, said: AccountLine, asked: boolean): AccountLine {
  const rotations = Math.max(kept.rotations, said.rotations);
  if (said.first === undefined || !sameBytes(kept.first, said.first)) {
    return asked && said.first !== undefined ? { ...said, rotations } : { ...kept, rotations };
  }
  const newer = said.tip !== undefined && said.tip.n > (kept.tip?.n ?? -1);
  return { ...kept, rotations, ...(newer ? { tip: said.tip } : {}) };
}

/** An entry of the log to store. */
export interface AddedEntry {
  readonly n: number;
  readonly id: Uint8Array;
  readonly entry: Uint8Array;
}

/** A run of entries to store, or one alone, with the card its last one carries. */
export interface AddedRun {
  readonly account: string;
  readonly card: CardNumber & { readonly bytes: Uint8Array };
  readonly entries: readonly AddedEntry[];
}

/** The log with what a request brings, before any of it is stored. */
export interface LogDraft {
  readonly log: CheckedLog | undefined;
  readonly runs: readonly AddedRun[];
}

export interface ReadEntry {
  readonly entry: Uint8Array;
  readonly object: TapeMap;
  readonly id: Uint8Array;
}

/** The log once a run is in, and where that leaves the line of the account it is about. */
export interface CheckedRun {
  readonly log: CheckedLog;
  readonly line: AccountLine;
}

/**
 * Rule 381 of the crypto objects spec for one whole run: the one place that asks the core of an entry. The core is given the line told of the account the run is
 * about and nothing of the other person, whose line another first id there would refuse with it. A line that goes past the statement told passes the core, and
 * so does any line where none was told: `sameLine` holds what this gives against what was told.
 */
function checkRun(
  core: ChatCore,
  chat: string,
  held: CheckedLog | undefined,
  run: readonly ReadEntry[],
  of: Uint8Array,
  told: AccountLine,
): CheckedRun | string {
  const known = told.first === undefined ? [] : [{ account: of, id: told.first, statement: told.tip ?? null }];
  const checked = core.verifyChatEntries({ chat, entries: run.map(({ entry }) => entry), from: held?.log ?? null, first: known });
  if (!checked.ok) {
    return checked.code;
  }
  const { log } = checked;
  const read = lineIn(core, log, of);
  if (read === undefined) {
    return NOT_VOUCHED;
  }
  return {
    log: { log: { ...log, accounts: log.accounts.map(newestCardAlone) }, people: { ...held?.people, [encodeBase64url(of)]: { card: read.card } } },
    line: read.line,
  };
}

/**
 * Where a log the core checked leaves an account's line, and the number of its newest card, or nothing for a line nobody vouched for: what rule 13's step 3 holds
 * against what its own object told.
 */
export function lineIn(core: ChatCore, log: ChatLog, of: Uint8Array): { readonly line: AccountLine; readonly card: CardNumber } | undefined {
  const line = log.accounts.find((each) => sameBytes(each.account, of))?.lines.at(-1);
  const newest = vouchedCards(line)?.at(-1);
  if (line === undefined || newest === undefined) {
    return undefined;
  }
  const card = cardNumber(core, newest.card);
  return { line: { first: line.ids.slice(0, ID_BYTES), rotations: card.rotations, tip: newest.statement }, card };
}

/** The cards of a line in a checked log, oldest first, or nothing for a line nobody vouched for: the one place that reads them. */
function vouchedCards(line: ChatLine | undefined): readonly ChatCard[] | undefined {
  return typeof line?.held === "number" ? line.cards : undefined;
}

/** A person of a checked log with their lines whole and no card but their newest, which is the last of the line they have now. */
export function newestCardAlone(person: ChatPerson): ChatPerson {
  const now = person.lines.length - 1;
  const lines = person.lines.map((line, at) => {
    const cards = vouchedCards(line);
    return cards === undefined ? line : { ...line, cards: at === now ? cards.slice(-1) : [] };
  });
  return { ...person, lines };
}

/** What the core took decodes: anything else is a fault of ours. */
export function mustDecode(core: ChatCore, type: ObjectType, data: Uint8Array): { readonly object: TapeMap; readonly id: Uint8Array } {
  const read = decoded(core, type, data);
  if ("code" in read) {
    throw new Error(`the core took a ${type} that doesn't decode`);
  }
  return read;
}

/** The number of a card the core took. */
export function cardNumber(core: ChatCore, card: Uint8Array): CardNumber {
  const { object } = mustDecode(core, "talk-card", card);
  return { rotations: numberIn(object, "rotations"), n: numberIn(object, "n") };
}

/** Rule 13, step 3: whether an entry's line is the one its account's own object told, and ends at the statement told. Nobody vouches for what goes past it. */
export function sameLine(entry: AccountLine, told: AccountLine): boolean {
  return (
    told.tip !== undefined &&
    entry.rotations === told.rotations &&
    sameBytes(entry.first, told.first) &&
    entry.tip?.n === told.tip.n &&
    sameBytes(entry.tip.id, told.tip.id)
  );
}

/** The core's codes for a line that isn't the one told, which it gives last, once the entries passed by themselves: step 3's, not step 2's. */
export const LINE_CODES: readonly string[] = Object.freeze(["contact_mismatch", "stale_line", NOT_VOUCHED]);

export const placeOf = (log: CheckedLog | undefined): { readonly n: number; readonly id: Uint8Array } => log?.log ?? { n: 0, id: nothing() };

/** Rule 13's answer when an entry isn't the log's next: where the stored log is. */
export function logMoved(view: ChatView): Refused {
  const { n, id } = placeOf(view.log);
  return new Refused("log_moved", { n, id: encodeBase64url(id) });
}

/**
 * Who asks, when, and whose own object was asked again already for this request; and, whoever it was asked for, whose answered less than `LINE_FRESH_MS` ago and
 * whose failed to.
 */
export interface Asking {
  readonly by: string;
  readonly now: number;
  readonly asked: ReadonlySet<string>;
  readonly fresh: ReadonlySet<string>;
  readonly failed: ReadonlySet<string>;
}

/** Rule 13's step 3, with the codes of step 2 that are its own. When the line isn't the one told, `refusal` says what follows. */
export function checkLine(run: CheckedRun | string, member: Pick<Member, "line">, refusal: () => Error): CheckedRun {
  if (typeof run === "string" && !LINE_CODES.some((code) => code === run)) {
    throw new Refused("bad_entry", { detail: run });
  }
  if (typeof run !== "string" && sameLine(run.line, member.line)) {
    return run;
  }
  throw refusal();
}

/**
 * What comes of an entry about `account` whose line isn't the one its own object told: that is asked once more first. The other person's entry asks nothing of an
 * own object that answered a moment ago, or failed to: a made-up line costs them nothing, least of all while theirs is in trouble.
 */
export function wrongLine(account: string, brought: boolean, { asked, fresh, failed }: Asking): Error {
  if (asked.has(account) || (brought && fresh.has(account))) {
    return new Refused("bad_entry", { detail: "wrong_line" });
  }
  return brought && failed.has(account) ? new Refused("unavailable") : new AskFirst(account);
}

/** Rule 13's step 4: the cut of an entry that carries `card`. An entry leaves no message out: every reader hides what a later cut doesn't hold. */
export function checkCut(view: ChatView, member: Pick<Member, "account">, card: CardNumber, cut: TapeMap, brought: boolean): void {
  const seq = numberIn(cut, "seq");
  if (!sameBytes(seq === 0 ? nothing() : view.runAt(seq), bytesIn(cut, "run"))) {
    throw new Refused("bad_entry", { detail: "wrong_cut" });
  }
  if (brought ? seq !== view.newest.seq : seq < (view.newestBefore(member.account, card) ?? 0)) {
    throw new Refused("behind", { seq: view.newest.seq, run: encodeBase64url(view.newest.run) });
  }
}

/** Rule 13 for one run of entries: its steps in their order. */
function admitRun(core: ChatCore, view: ChatView, draft: LogDraft, run: readonly Uint8Array[], asking: Asking): LogDraft {
  const { by, now } = asking;
  const read = run.map((entry): ReadEntry => {
    const each = decoded(core, "chat-card", entry);
    if ("code" in each) {
      throw new Refused("bad_entry", { detail: each.code });
    }
    return { entry, ...each };
  });
  const [opens] = read;
  const last = read.at(-1);
  if (opens === undefined || last === undefined) {
    throw new Refused("invalid_request");
  }
  // 1. The log's next. An entry inside a run that doesn't follow the one before it is the core's to refuse.
  const newest = placeOf(draft.log);
  if (numberIn(opens.object, "n") !== newest.n + 1 || !sameBytes(bytesIn(opens.object, "prev"), newest.id)) {
    throw logMoved(view);
  }
  // 2. Whose it is, and the core's check. From one entry the core can't tell that its person is in the chat.
  const brought = last.object.step === "brought";
  const of = bytesIn(last.object, "of");
  const member = brought ? otherThan(view, by) : memberOf(view, by);
  if (encodeBase64url(of) !== member.account) {
    throw new Refused("bad_entry", { detail: "wrong_account" });
  }
  // 3. The line its account's own object vouches for.
  const checked = checkLine(checkRun(core, view.chat, draft.log, read, of, member.line), member, () => wrongLine(member.account, brought, asking));
  // 4. The cut.
  const card = { ...cardNumber(core, bytesIn(last.object, "card")), bytes: bytesIn(last.object, "card") };
  checkCut(view, member, card, mapIn(last.object, "cut"), brought);
  // 5. The day's bound of this identity key's entries, those that came before it in the same request among them.
  const { rotations } = checked.line;
  const beside = draft.runs.filter((each) => each.account === member.account && each.card.rotations === rotations);
  const stored = view.entriesOn(member.account, rotations, utcDay(now));
  const size = [...beside.flatMap(({ entries }) => entries), ...read].reduce((sum, { entry }) => sum + entry.length, stored.bytes);
  if (stored.runs + beside.length >= DAY_RUNS || size > DAY_ENTRY_BYTES) {
    throw new Refused("day_full");
  }
  const added = read.map(({ entry, object, id }) => ({ n: numberIn(object, "n"), id, entry }));
  return { log: checked.log, runs: [...draft.runs, { account: member.account, card, entries: added }] };
}

/** The entries of a request, a run of `more` with the entry that ends it kept together. */
export function runsOf(core: ChatCore, entries: readonly Uint8Array[]): readonly (readonly Uint8Array[])[] {
  const runs: Uint8Array[][] = [];
  let open = false;
  for (const entry of entries) {
    if (open) {
      runs.at(-1)?.push(entry);
    } else {
      runs.push([entry]);
    }
    const read = decoded(core, "chat-card", entry);
    open = "object" in read && read.object.more === true;
  }
  return runs;
}

function admitRuns(core: ChatCore, view: ChatView, entries: readonly Uint8Array[], asking: Asking): LogDraft {
  return runsOf(core, entries).reduce((draft: LogDraft, run) => admitRun(core, view, draft, run, asking), { log: view.log, runs: [] });
}

export const isNewest = (log: CheckedLog | undefined, account: string, card: CardNumber): boolean => sameNumber(log?.people[account]?.card, card);

/** A card the log has of `account` once the entries of `draft` are in it, the newest or an older one. */
export function cardIn(view: ChatView, draft: LogDraft, account: string, card: CardNumber): Uint8Array | undefined {
  return draft.runs.find((run) => run.account === account && sameNumber(run.card, card))?.card.bytes ?? view.cardIn(account, card);
}

export function entryId(view: ChatView, draft: LogDraft, n: number): Uint8Array | undefined {
  return draft.runs.flatMap(({ entries }) => entries).find((entry) => entry.n === n)?.id ?? view.entryId(n);
}

/** Rule 11: whether the next message must bring a key set, with the log as the entries beside it leave it. */
export function setDue(view: ChatView, log: CheckedLog | undefined): boolean {
  const { set } = view;
  return set === undefined || set.unopened || set.to.some((card) => !isNewest(log, card.account, card));
}

/** Rule 11 for the key set a message of `epoch` brings, in the order its codes tell apart: another epoch, none due, one that is wrong, one the log overtook. */
export function admitSet(core: ChatCore, view: ChatView, draft: LogDraft, set: Uint8Array, epoch: number, sender: string): NewestSet {
  const read = decoded(core, "chat-keys", set);
  if ("code" in read || numberIn(read.object, "epoch") !== epoch) {
    throw new Refused("bad_set");
  }
  const newest = view.set?.epoch ?? 0;
  if (epoch <= newest) {
    throw new Refused("old_set");
  }
  if (epoch !== newest + 1 || !setDue(view, draft.log)) {
    throw new Refused("not_due");
  }
  const by = mapIn(read.object, "by");
  const signer = { rotations: numberIn(by, "rotations"), n: numberIn(by, "n") };
  const card = encodeBase64url(bytesIn(by, "account")) === sender ? cardIn(view, draft, sender, signer) : undefined;
  const checked = card === undefined ? undefined : core.checkChatKeySet({ chat: view.chat, epoch, set, card });
  if (checked === undefined || !checked.ok) {
    throw new Refused("bad_set");
  }
  const { log } = checked.set;
  const to = checked.set.to.map(({ account, rotations, n }) => ({ account: encodeBase64url(account), rotations, n }));
  const forBoth = to.length === view.members.length && view.members.every(({ account }) => to.some((each) => each.account === account));
  if (!forBoth || !to.every((each) => cardIn(view, draft, each.account, each) !== undefined) || !sameBytes(entryId(view, draft, log.n), log.id)) {
    throw new Refused("bad_set");
  }
  if (log.n !== placeOf(draft.log).n || ![...to, { account: sender, ...signer }].every((each) => isNewest(draft.log, each.account, each))) {
    throw new Refused("old_set");
  }
  return { epoch, maker: sender, to, unopened: false };
}

/** Rule 33's counts of a person once a message of `size` bytes, its key set's among them, is taken; or the bound it is past. */
export function counted(view: ChatView, sender: Member, size: number, now: number): Pick<Member, "bytes" | "day" | "dayMessages" | "dayBytes" | "paceAt"> {
  const burst = BURST_MESSAGES * MESSAGE_GAP_MS;
  // Further ahead than a whole burst is a clock that went back: it holds nobody.
  const paceAt = sender.paceAt > now + burst ? now : Math.max(sender.paceAt, now);
  const early = paceAt - now - (burst - MESSAGE_GAP_MS);
  if (early > 0) {
    throw new Refused("slow_down", {}, early);
  }
  const day = utcDay(now);
  const [messages, bytes] = sender.day === day ? [sender.dayMessages, sender.dayBytes] : [0, 0];
  if (messages >= DAY_MESSAGES || bytes + size > DAY_BYTES) {
    throw new Refused("day_full");
  }
  if (sender.bytes + size > PERSON_BYTES || view.objectBytes + size > OBJECT_BYTES) {
    throw new Refused("chat_full");
  }
  return { bytes: sender.bytes + size, day, dayMessages: messages + 1, dayBytes: bytes + size, paceAt: paceAt + MESSAGE_GAP_MS };
}

/** Rule 9, step 1's last part: the envelope's form and its context, against the plain members and the pass's account. */
export function checkEnvelope(core: ChatCore, chat: string, send: Pick<ChatSend, "envelope" | "epoch" | "id">, sender: string): void {
  const read = decoded(core, "envelope", send.envelope);
  if ("code" in read) {
    throw new Refused("invalid_request");
  }
  const ctx = mapIn(read.object, "ctx");
  const from = ctx.from instanceof Uint8Array ? encodeBase64url(ctx.from) : undefined;
  const id = ctx.id instanceof Uint8Array ? ctx.id : undefined;
  const members = Object.keys(ctx).length === 5 && ctx.use === "chat-message" && ctx.chat === chat && ctx.epoch === send.epoch;
  if (!members || from !== sender || id === undefined || !sameBytes(id, send.id)) {
    throw new Refused("invalid_request");
  }
}

/** What a message that is taken stores. */
export interface AdmittedMessage {
  readonly draft: LogDraft;
  readonly set: NewestSet | undefined;
  readonly place: Place;
  readonly counts: Pick<Member, "bytes" | "day" | "dayMessages" | "dayBytes" | "paceAt">;
}

/** Rule 9's step 6: the log entry, the card and the epoch a message names, and the key set it brings, which it gives. */
function admitKeys(core: ChatCore, view: ChatView, draft: LogDraft, send: ChatSend, sender: string): NewestSet | undefined {
  // The other person's device waits for an entry it hasn't got, and one that never comes would stop it here for good.
  if (send.log > placeOf(draft.log).n) {
    throw new Refused("invalid_request");
  }
  if (!isNewest(draft.log, sender, send.card)) {
    throw new Refused("old_card");
  }
  const set = send.set === undefined ? undefined : admitSet(core, view, draft, send.set, send.epoch, sender);
  if (set === undefined && (setDue(view, draft.log) || send.epoch !== view.set?.epoch)) {
    throw new Refused("old_set");
  }
  return set;
}

/** Rule 9's steps 2 to 8. `hash` is the SHA-256 of the envelope. An id that is known has the answer it got the first time. */
export function admitSend(core: ChatCore, view: ChatView, send: ChatSend, hash: Uint8Array, asking: Asking): { readonly taken: ChatTaken } | AdmittedMessage {
  const { by: sender, now } = asking;
  const taken = view.taken(encodeBase64url(send.id));
  if (taken !== undefined) {
    return { taken };
  }
  if (otherThan(view, sender).gone) {
    throw new Refused("gone");
  }
  if (view.closed) {
    throw new Refused("closed");
  }
  const draft = admitRuns(core, view, send.entries ?? [], asking);
  const state = stateFor(view, draft.log, sender);
  if (state !== null) {
    throw new Refused(state);
  }
  const set = admitKeys(core, view, draft, send, sender);
  const before = view.newestOf(sender);
  if (send.count !== (before?.count ?? 0) + 1) {
    throw new Refused("out_of_step", { count: before?.count ?? 0, hash: encodeBase64url(before?.hash ?? nothing()) });
  }
  const counts = counted(view, memberOf(view, sender), send.envelope.length + (send.set?.length ?? 0), now);
  const seq = view.newest.seq + 1;
  const run = core.chatRun({ chat: view.chat, before: view.newest.run, seq, hash });
  if (!run.ok) {
    throw new Error(`the core refused a running hash: ${run.code}`);
  }
  return { draft, set, place: { seq, run: run.run }, counts };
}

/** Rule 13 for `POST /chat/{name}/log`: one entry, or one run, and nothing beside it. */
export function admitEntries(core: ChatCore, view: ChatView, entries: readonly Uint8Array[], asking: Asking): LogDraft {
  if (runsOf(core, entries).length > 1) {
    throw new Refused("invalid_request");
  }
  return admitRuns(core, view, entries, asking);
}

/** Rule 24: whether the sender signed this under their newest card in the log, and whose the message is. Gives the message's id. */
export function admitRemoval(core: ChatCore, view: ChatView, removal: Uint8Array, sender: string): string {
  const newest = view.log?.people[sender]?.card;
  const card = newest === undefined ? undefined : view.cardIn(sender, newest);
  if (card === undefined) {
    throw new Refused("bad_removal", { detail: "unknown_key" });
  }
  const checked = core.verifyChatRemoval({ removal, chat: view.chat, sender: decodeBase64url(sender) ?? nothing(), card });
  if (!checked.ok) {
    throw new Refused("bad_removal", { detail: checked.code });
  }
  const id = encodeBase64url(checked.id);
  const from = view.senderOf(id);
  if (from !== sender) {
    throw new Refused("bad_removal", { detail: from === undefined ? "unknown_message" : "wrong_account" });
  }
  return id;
}

/** Rule 11: whether "it didn't open" counts: for the newest set alone, once, and never from the person who made it. */
export function unopenedCounts(view: ChatView, epoch: number, account: string): boolean {
  return view.set !== undefined && view.set.epoch === epoch && view.set.maker !== account && !view.set.unopened;
}

/** Rule 31: when a person's bell may ring for the messages that wait for them: now, or once `BELL_GAP_MS` went by since it last rang. */
export function bellDue(rangAt: number | undefined, now: number): number {
  // A last ring that is still to come is a clock that went back.
  return rangAt === undefined || rangAt > now ? now : Math.max(now, rangAt + BELL_GAP_MS);
}
