// A full device's part in a browser's chats (crypto objects spec, change `web-talk`, rules 389 and 391; backend API spec, rules 152 and 244; the chats spec,
// rule 55): the talk wraps it posts for the person's browsers that were given chats, the turn of the account's talk card when a browser leaves, and taking a
// browser's chats back.
//
// - **Wraps.** A wrap holds one talk record's talk secret, sealed in the crypto core to the recipient the newest head this device verified lists for a web
//   entry, never a key anyone names here, and never the alert secret. One goes to each web entry that head lists whose `until` is still ahead, that is still
//   registered (a retired one isn't, rule 150) and whose sealed `device` record says `talk`: every record the account holds at the pairing that gave the
//   browser chats, and the newest card's record whenever a new one is made or a browser lacks it. The core wraps only under the account's newest card checked
//   on this device's own chain: while that card was made on a chain this device hasn't seen yet (`stale_bundle`), the chain is fetched first and the wrap
//   tried again, a bounded number of times.
// - **The turn.** When a browser that was listed when the newest card was made, or after, has left since (removed, signed out, past its 30 days), the core says
//   the card is owed a turn (`talkTurnOwed`); this module never reads the card's `head` itself. The next card is made as one is after a line starts over: the
//   number it must be past is noted first (./talk-owed.ts), so a stop anywhere is finished by the next look, and the look makes it. Of two devices that turn at
//   once, the backend takes one card for the number; the other takes that card as the newest and asks the core again whether a turn is still owed.
// - **Taking chats back.** The turn is noted first, then the browser's record is written with `talk` `false`, the newest card read and noted again, its wraps
//   deleted, the card turned past the second note, and its wraps deleted once more. The order is what keeps another full device from wrapping the card that
//   stands after for it: a device reads the newest card before the browsers' records, and reads the browser's record again before each wrap it puts, so one
//   that still saw `true` made its card, if any, before the record said no, and the read after the write sees that card; the turn goes past it. A wrap such a
//   device puts late holds only that older card's secret, or an older one, which the browser may hold. That takes back only what comes after the turn: the
//   browser stays listed, keeps every talk secret it opened, and can still open what was sealed before. Removing it is what ends its reach.
//
// No secret passes through here: what is handled is public, sealed, or a number.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import { isNewer, type TalkLook, type TalkNumber, type TalkReady } from "./talk-keys.ts";
import { newerOf, newestNoted, notePast } from "./talk-owed.ts";
import { inTurn } from "./turns.ts";

type Answer<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };

/** A talk record of the vault as the backend serves it (crypto objects spec, rule 373). */
export interface TalkRecord {
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** A web entry the last head of this device's chain lists (crypto objects spec, rule 246): its id, when it ends, and since when it has been listed. */
export interface WebEntry {
  readonly id: Uint8Array;
  readonly until: number;
  readonly since: number;
}

/** A request a proof signs (crypto objects spec, rule 96). */
export interface WrapRequest {
  readonly method: string;
  readonly target: string;
  readonly body: Uint8Array;
}

/** This device's part (core/device/app-device.ts `talkWrapDevice`): a full device's native core of version 7 or above, and no other. */
export interface TalkWrapDevice {
  account(): Uint8Array;
  /** The web entries the last head of this device's chain lists. */
  webEntries(): readonly WebEntry[];
  /** Takes `heads` as this device's chain when they keep its pin; false, keeping nothing, when they don't. */
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
  /** The account's talk card checked against this device's own chain (`verify_own_talk_card`, rule 376): its number. */
  cardNumber(card: Uint8Array): Answer<TalkNumber>;
  /** The number of the talk keys `record` holds, opened in the core against this device's chain; undefined for one that doesn't open here. */
  recordNumber(record: TalkRecord): TalkNumber | undefined;
  /** A talk wrap of `record`'s talk secret for the web entry `device`, under the account's newest card `newest` (`Talk.sealWrap`, rule 389). */
  wrap(input: {
    readonly record: TalkRecord;
    readonly newest: Uint8Array;
    readonly device: Uint8Array;
  }): Answer<{ readonly envelope: Uint8Array } & TalkNumber>;
  /** Whether the account's card `card` is owed a turn by this device's chain (`BundleChain.talkTurnOwed`, rule 391). */
  turnOwed(card: Uint8Array): Answer<{ readonly owed: boolean }>;
  requestProof(request: WrapRequest): Uint8Array;
}

type Routed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };

/** What posting and deleting wraps asks of the backend. Each read answers undefined when nothing came back. */
export interface TalkWrapRoutes {
  /** Every head of the account the backend stores. */
  chain(): Promise<readonly Uint8Array[] | undefined>;
  /** The account's newest talk card, as its person record serves it; `none` before its first. */
  newestCard(): Promise<Uint8Array | "none" | undefined>;
  /** Every live talk record of the vault. */
  talkRecords(): Promise<readonly TalkRecord[] | undefined>;
  /** The web devices the backend keeps a registration of, by id (base64url): a retired one has none (backend API spec, rule 150). */
  registered(): Promise<ReadonlySet<string> | undefined>;
  /** The web devices whose sealed `device` record says `talk` `true`, by id (base64url), as the records read now (backend API spec, rule 152). */
  givenChats(): Promise<ReadonlySet<string> | undefined>;
  /** A wrap stored (`put_talk_wrap`, rule 244), proven by this device. */
  put(wrap: { readonly device: Uint8Array; readonly rotations: number; readonly n: number; readonly envelope: Uint8Array }): Promise<Routed<unknown>>;
  /** Every wrap of `device` deleted (`delete_talk_wraps`, rule 244), proven by this device. */
  remove(device: Uint8Array): Promise<Routed<unknown>>;
}

export interface TalkWrapInput {
  readonly store: DeviceStore;
  readonly device: TalkWrapDevice;
  readonly routes: TalkWrapRoutes;
  readonly now: () => number;
  /**
   * Drops the web entries past their `until` in a head of this device's own (core/device/app-device.ts `dropLapsedAt`; crypto objects spec, rule 251), so the
   * chain shows that they left: true when none lapsed or the head went. Left out, an entry past its `until` waits for the next head anyone signs.
   */
  readonly dropLapsed?: () => Promise<boolean>;
}

/** What one ask to post wraps is for. */
export interface WrapAsk {
  /** Only this web device; every one due when left out. */
  readonly to?: Uint8Array;
  /** Every talk record the account holds, oldest first (the pairing that gave a browser chats), or the newest card's own. */
  readonly records: "all" | "newest";
  /** The account's newest card and its record as a look just found them: read from the backend when left out. */
  readonly ready?: Pick<TalkReady, "card" | "record">;
}

/** What posting came to: how many wraps were stored, or the first code that kept some back. */
export type Posted = { readonly ok: true; readonly count: number } | { readonly ok: false; readonly code: string };

/** How many times one ask fetches the chain again after the core said the newest card was made on a newer one. */
const TRIES = 3;
/** How many looks one look with wraps makes at most: after a drop of what lapsed, after a turn, and again when another device's card came first. */
const TURNS = 4;
/**
 * How long a web entry is listed with no registration before it counts as signed out (backend API spec, rule 150: a retired device's registration is removed):
 * a browser just approved registers seconds after it stores its head.
 */
export const SETTLE_MS = 3_600_000;
/** The web devices a card was turned for as signed out, kept at most this many: an account lists 4 at once. */
const MOST_TURNED = 16;

const b64 = encodeBase64url;

function noteKey(me: string): string {
  return `sylo.people.talk-wrapped.${me}`;
}

function numberText(number: TalkNumber): string {
  return `${number.rotations}.${number.n}`;
}

/** Which number's wrap was last stored for each web device, by id: so the catch-up after each look puts none twice. A note that doesn't read is none. */
async function readWrapped(store: DeviceStore, me: string): Promise<Record<string, string>> {
  try {
    const value: unknown = JSON.parse((await store.get(noteKey(me))) ?? "{}");
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return {};
    }
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

function turnedKey(me: string): string {
  return `sylo.people.talk-turned.${me}`;
}

/** The web devices, by id, that a card was turned for because they had signed out: each is turned for once, though it stays listed until its `until`. */
async function readTurned(store: DeviceStore, me: string): Promise<readonly string[]> {
  try {
    const value: unknown = JSON.parse((await store.get(turnedKey(me))) ?? "[]");
    return Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];
  } catch {
    return [];
  }
}

function noteTurned(store: DeviceStore, me: string, ids: readonly string[]): Promise<void> {
  return inTurn(store, turnedKey(me), async () => {
    const was = (await readTurned(store, me)).filter((each) => !ids.includes(each));
    await store.set(turnedKey(me), JSON.stringify([...was, ...ids].slice(-MOST_TURNED)));
  });
}

/**
 * The web entries the chain still lists that signed out (retired, rule 258) and that no card was turned for yet: no registration, though listed for longer than
 * a new browser takes to register. The chain keeps a retired entry until its `until` (core/device/app-device.ts `dropLapsed` takes no server's word to drop
 * a live computer), so the backend's word decides this turn alone, which costs a card and gives nobody anything. Undefined when the registrations weren't read.
 */
async function signedOut(input: TalkWrapInput, me: string): Promise<readonly string[] | undefined> {
  const settled = input.now() - SETTLE_MS;
  const listed = input.device.webEntries().filter((entry) => entry.since <= settled);
  if (listed.length === 0) {
    return [];
  }
  const registered = await input.routes.registered();
  const given = registered === undefined ? undefined : await input.routes.givenChats();
  if (registered === undefined || given === undefined) {
    return undefined;
  }
  const turned = await readTurned(input.store, me);
  // only a browser given chats ever held a talk secret for the turn to keep things from
  return listed.map((entry) => b64(entry.id)).filter((id) => !registered.has(id) && given.has(id) && !turned.includes(id));
}

function noteWrapped(store: DeviceStore, me: string, device: string, number: TalkNumber): Promise<void> {
  return inTurn(store, noteKey(me), async () => {
    const was = await readWrapped(store, me);
    await store.set(noteKey(me), JSON.stringify({ ...was, [device]: numberText(number) }));
  });
}

/** The newest card and the records to wrap, or what kept them from being read. */
interface Wrapping {
  readonly newest: Uint8Array;
  readonly number: TalkNumber;
  readonly records: readonly { readonly record: TalkRecord; readonly number: TalkNumber }[];
  /** None of `records` is the newest card's: its record is sealed under an epoch this device's chain may not list yet, so the chain is fetched once more. */
  readonly lacksNewest: boolean;
}

function isSame(left: TalkNumber, right: TalkNumber): boolean {
  return left.rotations === right.rotations && left.n === right.n;
}

/** Oldest first: the count of rotations, then the number. */
function order(left: TalkNumber, right: TalkNumber): number {
  if (isNewer(left, right)) {
    return 1;
  }
  return isNewer(right, left) ? -1 : 0;
}

/** The records `ask` names, under the newest card: `card` where the caller read it already, else the look's, else the backend's. */
async function wrapping(input: TalkWrapInput, ask: WrapAsk, card?: Uint8Array): Promise<Wrapping | Posted | "again"> {
  const { device, routes } = input;
  const newest = card ?? ask.ready?.card ?? (await routes.newestCard());
  if (newest === undefined) {
    return { ok: false, code: "network" };
  }
  if (newest === "none") {
    return { ok: true, count: 0 };
  }
  const checked = device.cardNumber(newest);
  if (!checked.ok) {
    return { ok: false, code: checked.code };
  }
  const number = { rotations: checked.rotations, n: checked.n };
  const served = ask.records === "newest" && ask.ready !== undefined ? [ask.ready.record] : await routes.talkRecords();
  if (served === undefined) {
    return { ok: false, code: "network" };
  }
  const opened = served.flatMap((record) => {
    const of = device.recordNumber(record);
    return of === undefined ? [] : [{ record, number: of }];
  });
  const lacksNewest = !opened.some((each) => isSame(each.number, number));
  if (ask.records === "all") {
    return { newest, number, records: opened.sort((left, right) => order(left.number, right.number)), lacksNewest };
  }
  const records = opened.filter((each) => isSame(each.number, number)).slice(0, 1);
  // the newest card's record is sealed under an epoch this device's chain may not list yet (a removal adds one of `vault`): the chain is fetched first
  return records.length === 0 ? "again" : { newest, number, records, lacksNewest };
}

/**
 * The web devices due a wrap now: listed by the last head of this device's chain, not past their `until`, still registered, given chats, and `ask.to` where
 * it names one. Read after the newest card, never before it (the comment at the top says why).
 */
async function dueBrowsers(input: TalkWrapInput, ask: WrapAsk): Promise<readonly WebEntry[] | Posted> {
  const now = input.now();
  const listed = input.device.webEntries().filter((entry) => entry.until > now && (ask.to === undefined || b64(entry.id) === b64(ask.to)));
  if (listed.length === 0) {
    return [];
  }
  const [registered, given] = [await input.routes.registered(), await input.routes.givenChats()];
  if (registered === undefined || given === undefined) {
    return { ok: false, code: "network" };
  }
  return listed.filter((entry) => registered.has(b64(entry.id)) && given.has(b64(entry.id)));
}

/** One pass of an ask: `again` when the core says the newest card was made on a chain newer than this device's. */
async function onePass(input: TalkWrapInput, ask: WrapAsk): Promise<Posted | "again"> {
  const read = await wrapping(input, ask);
  if (read === "again" || "ok" in read) {
    return read;
  }
  const due = await dueBrowsers(input, ask);
  if ("ok" in due) {
    return due;
  }
  const wrapped = ask.records === "newest" ? await readWrapped(input.store, b64(input.device.account())) : undefined;
  const history = await historyFor(input, read, due, wrapped);
  if (history === "again" || "ok" in history) {
    return history;
  }
  const posted = await wrapDue(input, due, { read, history }, wrapped);
  return posted !== "again" && posted.ok && due.length > 0 && history.lacksNewest ? "again" : posted;
}

/**
 * The wraps of every browser due: none for one noted as wrapped the newest card's record already, every record (`history`) for one this device never wrapped
 * for, since its pairing's wraps may not all have gone, and the newest alone (`read`) for any other.
 */
async function wrapDue(
  input: TalkWrapInput,
  due: readonly WebEntry[],
  { read, history }: { readonly read: Wrapping; readonly history: Wrapping },
  wrapped: Readonly<Record<string, string>> | undefined,
): Promise<Posted | "again"> {
  const me = b64(input.device.account());
  let count = 0;
  for (const entry of due) {
    const id = b64(entry.id);
    const was = wrapped?.[id];
    if (was === numberText(read.number)) {
      continue;
    }
    const each = await wrapFor(input, entry, was === undefined ? history : read);
    if (each === "again" || !each.ok) {
      return each;
    }
    count += each.count;
    if (each.whole) {
      await noteWrapped(input.store, me, id, read.number);
    }
  }
  return { ok: true, count };
}

/**
 * Every record the account holds, with the same newest card, for the browsers due that this device has no note of wrapping for: a pairing whose wraps didn't
 * all go (the browser registered late, or its record wasn't written yet) is made whole by the next look. `read` itself when it holds them already or none is due.
 */
async function historyFor(
  input: TalkWrapInput,
  read: Wrapping,
  due: readonly WebEntry[],
  wrapped: Readonly<Record<string, string>> | undefined,
): Promise<Wrapping | Posted | "again"> {
  if (wrapped === undefined || !due.some((entry) => wrapped[b64(entry.id)] === undefined)) {
    return read;
  }
  const all = await wrapping(input, { records: "all" }, read.newest);
  if (all === "again" || "ok" in all) {
    return all;
  }
  const records = [...all.records, ...read.records.filter((each) => !all.records.some((other) => isSame(other.number, each.number)))];
  return { ...all, records: records.sort((left, right) => order(left.number, right.number)), lacksNewest: false };
}

/** What one wrap came to: stored, skipped (a record newer than the card), `stop` for this browser, `again` as for a pass, or a code that ends the ask. */
type OneWrap = "stored" | "skipped" | "stop" | "again" | { readonly code: string };

/** One record wrapped for one browser and put. */
async function wrapOne({ device, routes }: TalkWrapInput, entry: WebEntry, record: TalkRecord, newest: Uint8Array): Promise<OneWrap> {
  // the browser's record read again before each wrap: one whose chats were taken back since this pass began gets nothing more
  const given = await routes.givenChats();
  if (given === undefined) {
    return { code: "network" };
  }
  if (!given.has(b64(entry.id))) {
    return "stop";
  }
  const sealed = device.wrap({ record, newest, device: entry.id });
  if (!sealed.ok) {
    // a record newer than the newest card (`stale_card`): one whose card never went out, or one made since, which its maker wraps; an entry the last head
    // this device holds no longer lists, or that ended (`wrong_device`): nothing is wrapped for it
    const as: Readonly<Record<string, OneWrap>> = { stale_bundle: "again", stale_card: "skipped", wrong_device: "stop" };
    return as[sealed.code] ?? { code: sealed.code };
  }
  const put = await routes.put({ device: entry.id, rotations: sealed.rotations, n: sealed.n, envelope: sealed.envelope });
  if (put.ok) {
    return "stored";
  }
  // dropped by a head this device hasn't read, or retired: the backend holds none for it
  return put.code === "unknown_device" ? "stop" : { code: put.code };
}

/** The wraps of one web device: how many were stored, and whether every one due was (`whole`); `again` as for a pass. */
async function wrapFor(
  input: TalkWrapInput,
  entry: WebEntry,
  read: Wrapping,
): Promise<({ readonly ok: true; readonly count: number; readonly whole: boolean } | { readonly ok: false; readonly code: string }) | "again"> {
  let count = 0;
  for (const { record } of read.records) {
    const one = await wrapOne(input, entry, record, read.newest);
    if (one === "again") {
      return one;
    }
    if (typeof one === "object") {
      return { ok: false, code: one.code };
    }
    if (one === "stop") {
      return { ok: true, count, whole: false };
    }
    count += one === "stored" ? 1 : 0;
  }
  return { ok: true, count, whole: true };
}

/**
 * Posts the talk wraps `ask` names to the web devices due them. A wrap stored already is put again harmlessly (the backend replaces it), so a retry after a lost
 * answer is the same call. While the core says the newest card was made on a chain this device hasn't verified, the chain is fetched and the ask tried again,
 * `TRIES` times at most.
 */
export async function postTalkWraps(input: TalkWrapInput, ask: WrapAsk): Promise<Posted> {
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const pass = await onePass(input, ask);
    if (pass !== "again") {
      return pass;
    }
    const chain = await input.routes.chain();
    if (chain === undefined) {
      return { ok: false, code: "network" };
    }
    if (!(await input.device.adoptChain(chain))) {
      return { ok: false, code: "chain" };
    }
  }
  return { ok: false, code: "stale_bundle" };
}

/** What a look with wraps came to: the look's own outcome, and the code of what kept the turn or the wraps back, if anything. */
export interface WrapsLook {
  readonly look: TalkLook;
  readonly problem?: string;
}

/**
 * The look at the account's talk keys (`look`, ./talk-owed.ts `lookAndNote`), then the turn the card is owed, and the wraps of the newest card's record for every
 * browser given chats that lacks it. A browser leaves by a head that drops it (removed, or past its `until`, which is dropped here first) and the core says the
 * card is owed a turn; or it signed out, which the chain doesn't show and the backend's registrations do. The turn notes the number its card must be past and
 * looks again, which makes the card; a card another device got in first with is taken by that look, and the core is asked again whether a turn is still owed.
 */
export async function keepTalkWraps(input: TalkWrapInput & { readonly look: () => Promise<TalkLook> }): Promise<WrapsLook> {
  let isDropped = false;
  for (let turn = 0; turn < TURNS; turn += 1) {
    const look = await input.look();
    if (look.state !== "ready") {
      return { look };
    }
    if (!isDropped && (await droppedLapsed(input))) {
      // a browser past its 30 days left by the head that dropped it, which the next look reads
      isDropped = true;
      continue;
    }
    isDropped = true;
    const turned = await turnIfOwed(input, look);
    if (turned === "turned") {
      continue;
    }
    if (turned !== "none") {
      return { look, problem: turned.code };
    }
    const posted = await postTalkWraps(input, { records: "newest", ready: look });
    return posted.ok ? { look } : { look, problem: posted.code };
  }
  return { look: { state: "waiting", why: "turn" } };
}

/** Whether a head of this device's own just dropped the web entries past their `until`; false when none had lapsed, or it didn't go. */
async function droppedLapsed(input: TalkWrapInput): Promise<boolean> {
  const now = input.now();
  if (input.dropLapsed === undefined || !input.device.webEntries().some((entry) => entry.until <= now)) {
    return false;
  }
  return input.dropLapsed().catch(() => false);
}

/**
 * Notes the turn the card `look` found is owed, for the next look to make: by a browser the chain dropped, as the core says, or by one that signed out.
 * `none` when nothing is owed, or the core's code.
 */
async function turnIfOwed(input: TalkWrapInput, look: TalkReady): Promise<"turned" | "none" | { readonly code: string }> {
  const me = b64(input.device.account());
  const owed = input.device.turnOwed(look.card);
  if (!owed.ok) {
    return { code: owed.code };
  }
  if (owed.owed) {
    await notePast(input.store, me, look.number);
    return "turned";
  }
  const out = await signedOut(input, me);
  if (out === undefined || out.length === 0) {
    return "none";
  }
  // noted past first: a stop between the two turns once more, never not at all
  await notePast(input.store, me, look.number);
  await noteTurned(input.store, me, out);
  return "turned";
}

/** The account's newest card as far as this device can tell: the one served, checked on its own chain, or the newest it ever checked. */
async function newestNumber(input: TalkWrapInput): Promise<TalkNumber | undefined | "unread"> {
  const served = await input.routes.newestCard();
  if (served === undefined) {
    return "unread";
  }
  const checked = served === "none" ? undefined : input.device.cardNumber(served);
  const noted = await newestNoted(input.store, b64(input.device.account()));
  return newerOf(noted, checked?.ok === true ? { rotations: checked.rotations, n: checked.n } : undefined);
}

/** What taking a browser's chats back came to: done, or the first code that kept a step back. Its record says `false` from the step that writes it on. */
export type TakenBack = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** How many looks taking chats back makes at most for a card past the one it noted: a look that ran already, or another device's card, come back short. */
const TAKE_LOOKS = 3;

/**
 * Takes the chats back from the listed web device `browser` (the chats spec, rule 55, item 1; crypto objects spec, rule 391): the turn noted, its record written
 * with `talk` `false` (`writeOff`), the newest card read and noted again, its wraps deleted, the card turned by `look` (a look with wraps, `keepTalkWraps`,
 * which makes the card the note asks for and wraps it for the browsers still given chats), and its wraps deleted again.
 *
 * The second note is what the turn is held to. A device that still read the browser's record as `true` made its card, if any, before that record said no, so
 * the read after `writeOff` sees it, and the turn goes past it: the browser may be handed that card's secret by a wrap that lands late, never the card that
 * stands after. Only a look whose card is newer than the second note counts: one that ran already, which read the note before it was written, comes back
 * with the card from before, and is looked at again, `TAKE_LOOKS` times at most. The first note is for a stop: from it on, the next look turns the card.
 */
export async function takeChatsBack(
  input: TalkWrapInput & {
    readonly browser: Uint8Array;
    readonly writeOff: () => Promise<TakenBack>;
    readonly look: () => Promise<WrapsLook | TalkLook | undefined>;
  },
): Promise<TakenBack> {
  const me = b64(input.device.account());
  const before = await newestNumber(input);
  if (before === "unread") {
    return { ok: false, code: "network" };
  }
  if (before !== undefined) {
    // first: the browser holds this card's secret, so from here on the next look makes another whatever stops in between
    await notePast(input.store, me, before);
  }
  const written = await input.writeOff();
  if (!written.ok) {
    return written;
  }
  const after = await newestNumber(input);
  if (after === "unread") {
    return { ok: false, code: "network" };
  }
  const past = newerOf(before, after);
  if (past !== undefined) {
    await notePast(input.store, me, past);
  }
  const first = await input.routes.remove(input.browser);
  const look = past === undefined ? undefined : await turnedPast(input, past);
  // a wrap put by a device that read the browser's record before it said `false` may have landed after the first delete
  const second = await input.routes.remove(input.browser);
  if (!second.ok) {
    return { ok: false, code: first.ok ? second.code : first.code };
  }
  return past === undefined || (look?.state === "ready" && isNewer(look.number, past)) ? { ok: true } : { ok: false, code: whyNot(look) };
}

/** Looks until one comes to a card newer than `past`, `TAKE_LOOKS` times at most: what the last came to. */
async function turnedPast(input: { readonly look: () => Promise<WrapsLook | TalkLook | undefined> }, past: TalkNumber): Promise<TalkLook | undefined> {
  let look: TalkLook | undefined;
  for (let attempt = 0; attempt < TAKE_LOOKS; attempt += 1) {
    const looked = await input.look();
    look = looked !== undefined && "look" in looked ? looked.look : looked;
    if (look?.state !== "ready" || isNewer(look.number, past)) {
      return look;
    }
  }
  return look;
}

/** A look that didn't come to the card, as a code. */
function whyNot(look: TalkLook | undefined): string {
  if (look === undefined) {
    return "no_look";
  }
  if (look.state === "ready") {
    // a card still at or before the one noted: the next look turns it
    return "not_turned";
  }
  return look.state === "waiting" ? look.why : look.state;
}
