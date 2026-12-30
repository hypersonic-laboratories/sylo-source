// A browser's talk secrets in its key page (crypto objects rules 389 and 390; client protocol rules 917, 918 and 1176; the chats spec, rule 55). At an unlock
// the page opens what it kept, sealed under the purpose `talk`, then reads its own talk wraps from the backend and opens each one it doesn't hold, keeping
// it sealed the same way. The secrets stay in the crypto core behind talk handles, held in memory while the page is unlocked and dropped at its lock.
//
// After its chats are taken back (rule 389): a page that has held talk secrets and is answered no talk wrap at all wipes them and from then on refuses,
// for good, any wrap served for this device's id. A page that never held one refuses nothing and takes the first wraps it is served. The refusal names
// the device's id, so the same browser paired again, as a new device, may be given chats anew. An answer that isn't one (the network, a refusal such as
// production's `closed`) changes nothing.
//
// Every answer is built here from what the core's calls gave, member by member, as base64url: never a handle, a key or a secret.

import type { BundleChain, ChatMessage, GroupName, GroupNames, RestKey, Result, TalkCard, WebDevice, WebTalkKeys } from "@sylo/crypto";
import { concat, sameBytes } from "./bytes.ts";
import {
  b64,
  type ChatsResult,
  codeOf,
  type MakeItem,
  type OpenItem,
  ownChatsTarget,
  type WireMade,
  type WireMessage,
  type WireName,
  type WireNumber,
  type WireOpened,
} from "./chats-protocol.ts";
import type { OpenedTalk, TalkHandle, WebTalkCore } from "./core.ts";
import { STORED } from "./device.ts";
import { type Clock, SYSTEM_CLOCK } from "./lock.ts";
import type { ProvenRequest, Relay } from "./relay.ts";
import type { Store } from "./store.ts";

/** The part of the unlocked device the chats use: its ids, its handle and chain, its tokens and its background key's proofs. */
export interface ChatsVault {
  readonly account: Uint8Array;
  readonly device: Uint8Array;
  readonly webDevice: WebDevice;
  chain(): BundleChain;
  tokens(): Promise<{ readonly backendToken: string }>;
  requestProof(method: string, target: string, body: Uint8Array): Promise<Uint8Array>;
}

export interface ChatKeysDeps {
  readonly talk: WebTalkCore;
  readonly vault: ChatsVault;
  /** This device's key of the purpose `talk`, made at the unlock; the chats own it, and drop it at the lock. */
  readonly rest: RestKey;
  readonly store: Store;
  readonly relay: Relay;
  /** The page's clock, in milliseconds: the store of chats is sealed to the epoch of `vault` current then. */
  readonly now: () => number;
  /** The clock the reuse of a fetched card is timed by, its monotonic reading: the system's unless given. */
  readonly clock?: Pick<Clock, "monotonic">;
}

/**
 * How long the account's newest card, once fetched, stands for the makes after it before the page fetches it again (backend API rule 204's
 * count of a web device's reads). A card turned within it can pass until the next fetch; the mark still refuses anything older than one seen.
 */
export const NEWEST_REUSE_MS = 10_000;

/** What a chat op gives the page: its result, or a code of the protocol's. */
export type ChatsOutcome =
  | { readonly ok: true; readonly chats: ChatsResult }
  | { readonly ok: false; readonly code: "locked" | "no_chats" | "bad_request" | "unsupported" };

export interface TalkNumber {
  readonly rotations: number;
  readonly n: number;
}

/** Whether `a` is a newer number than `b`: more rotations, or as many and a higher `n`. */
function newer(a: TalkNumber, b: TalkNumber): boolean {
  return a.rotations > b.rotations || (a.rotations === b.rotations && a.n > b.n);
}

function sameNumber(a: TalkNumber, b: TalkNumber): boolean {
  return a.rotations === b.rotations && a.n === b.n;
}

interface SealedTalk extends TalkNumber {
  readonly sealed: Uint8Array;
}

/** The sealed talk secrets as stored: a count (two bytes), then for each its `rotations` and `n` (four bytes each), the seal's length and the seal. */
export function encodeTalk(rows: readonly SealedTalk[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const count = new Uint8Array(2);
  new DataView(count.buffer).setUint16(0, rows.length);
  parts.push(count);
  for (const row of rows) {
    const header = new Uint8Array(12);
    const view = new DataView(header.buffer);
    view.setUint32(0, row.rotations);
    view.setUint32(4, row.n);
    view.setUint32(8, row.sealed.length);
    parts.push(header, row.sealed);
  }
  return concat(...parts);
}

export function decodeTalk(bytes: Uint8Array): readonly SealedTalk[] | undefined {
  if (bytes.length < 2) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(0);
  const out: SealedTalk[] = [];
  let at = 2;
  for (let each = 0; each < count; each += 1) {
    if (at + 12 > bytes.length) {
      return undefined;
    }
    const [rotations, n, size] = [view.getUint32(at), view.getUint32(at + 4), view.getUint32(at + 8)];
    if (at + 12 + size > bytes.length) {
      return undefined;
    }
    out.push({ rotations, n, sealed: bytes.slice(at + 12, at + 12 + size) });
    at += 12 + size;
  }
  return at === bytes.length ? out : undefined;
}

/** The high-water mark as stored: the device's id it is of (16 bytes), then the card's `rotations` and `n`, four big-endian bytes each. */
export function encodeMark(device: Uint8Array, mark: TalkNumber): Uint8Array {
  const tail = new Uint8Array(8);
  const view = new DataView(tail.buffer);
  view.setUint32(0, mark.rotations);
  view.setUint32(4, mark.n);
  return concat(device, tail);
}

/** The mark of `device`, or undefined for none, another device's or a row that doesn't read. */
export function decodeMark(bytes: Uint8Array | undefined, device: Uint8Array): TalkNumber | undefined {
  if (bytes?.length !== device.length + 8 || !sameBytes(bytes.subarray(0, device.length), device)) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + device.length, 8);
  return { rotations: view.getUint32(0), n: view.getUint32(4) };
}

/** A core call that refuses by its code, or throws for the caller's misuse: both are a code here. */
function attempt<T>(call: () => Result<T>): Result<T> {
  try {
    return call();
  } catch {
    return { ok: false, code: "refused" };
  }
}

function wireNumber(keys: WebTalkKeys): WireNumber {
  return { rotations: keys.rotations, n: keys.n, pk: b64(keys.pk), spk: b64(keys.spk) };
}

function wireName(name: GroupName): WireName {
  return { name: name.name, salt: b64(name.salt), n: name.n };
}

function wireMessage(message: ChatMessage): WireMessage {
  return {
    chat: message.chat,
    epoch: message.epoch,
    from: b64(message.from),
    card: { rotations: message.card.rotations, n: message.card.n },
    id: b64(message.id),
    count: message.count,
    prev: b64(message.prev),
    words: message.words,
    ...(message.reply === undefined ? {} : { reply: b64(message.reply) }),
    seen: { seq: message.seen.seq, run: b64(message.seen.run) },
    log: { n: message.log.n, id: b64(message.log.id) },
    at: message.at,
    ...(message.mentions === undefined ? {} : { mentions: message.mentions.map(b64) }),
  };
}

function wireNames(names: GroupNames): WireName & { readonly people: readonly (WireName & { readonly account: string })[] } {
  return { ...wireName(names), people: names.people.map((one) => ({ ...wireName(one), account: b64(one.account) })) };
}

/** One open, by its kind, under `talk`: what the core gave, member by member, or its code. */
function openOne(talk: TalkHandle, item: OpenItem): WireOpened {
  const refused = (code: string): WireOpened => ({ ok: false, code: codeOf(code) });
  switch (item.kind) {
    case "key_set": {
      const { chat, epoch, set, card, checks } = item;
      const opened = attempt(() => talk.openKeySet({ chat, epoch, set, card, ...(checks === undefined ? {} : { checks }) }));
      return opened.ok ? { ok: true, kind: "key_set" } : refused(opened.code);
    }
    case "message": {
      const { chat, epoch, from, id, envelope, card } = item;
      const opened = attempt(() => talk.openMessage({ chat, epoch, from, id, envelope, card }));
      return opened.ok
        ? { ok: true, kind: "message", message: wireMessage(opened.message), signed: b64(opened.signed), hash: b64(opened.hash) }
        : refused(opened.code);
    }
    case "invite": {
      const { chat, invite, box, named } = item;
      const opened = attempt(() => talk.openInvite({ chat, invite, box, named }));
      return opened.ok ? { ok: true, kind: "invite", ...wireName(opened) } : refused(opened.code);
    }
    case "group_name": {
      const { chat, epoch, set, card, named, people } = item;
      const opened = attempt(() => talk.openGroupName({ chat, epoch, set, card, named, people }));
      return opened.ok ? { ok: true, kind: "group_name", ...wireNames(opened) } : refused(opened.code);
    }
    case "member_name": {
      const { chat, account, n, sealed, me, epoch, invite } = item;
      const opened = attempt(() => talk.openMemberName({ chat, account, n, sealed, me, epoch, ...(invite === undefined ? {} : { invite }) }));
      return opened.ok ? { ok: true, kind: "member_name", name: opened.name, salt: b64(opened.salt) } : refused(opened.code);
    }
  }
}

/** One make, by its kind, under `talk` with the account's newest card on the page's own chain: what the core made, or its code. */
function makeOne(talk: TalkHandle, newest: { readonly chain: BundleChain; readonly newest: Uint8Array }, item: MakeItem): Result<{ readonly made: WireMade }> {
  const done = <T>(made: Result<T>, wire: (value: T) => WireMade): Result<{ readonly made: WireMade }> =>
    made.ok ? { ok: true, made: wire(made) } : { ok: false, code: codeOf(made.code) };
  switch (item.kind) {
    case "key_set": {
      const { chat, epoch, others, log, at, group } = item;
      return done(
        attempt(() => talk.makeKeySet({ ...newest, chat, epoch, others, log, at, ...(group === undefined ? {} : { group }) })),
        (made) => ({ kind: "key_set", set: b64(made.set) }),
      );
    }
    case "message": {
      const { chat, epoch, id, count, prev, words, reply, seen, log, at, mentions } = item;
      const input = { ...newest, chat, epoch, id, count, prev, words, seen, log, at };
      return done(
        attempt(() => talk.sealMessage({ ...input, ...(reply === undefined ? {} : { reply }), ...(mentions === undefined ? {} : { mentions }) })),
        (made) => ({ kind: "message", id: b64(made.id), envelope: b64(made.envelope), hash: b64(made.hash) }),
      );
    }
    case "removal": {
      const { chat, id, at } = item;
      return done(
        attempt(() => talk.makeRemoval({ ...newest, chat, id, at })),
        (made) => ({ kind: "removal", removal: b64(made.removal) }),
      );
    }
    case "card_entries": {
      // `brings` is the other person's card: the reader takes no null, so no entry of this account's own card is ever asked (rule 1176).
      const { chat, log, brings, line, cut, at } = item;
      return done(
        attempt(() => talk.makeCardEntries({ ...newest, chat, log, brings, line, cut, at })),
        (made) => ({
          kind: "card_entries",
          entries: made.entries.map(b64),
        }),
      );
    }
    case "alert": {
      const { chat, id, words, to, at } = item;
      return done(
        attempt(() => talk.makeAlert({ ...newest, chat, id, words, to, at })),
        (made) => ({ kind: "alert", alert: b64(made.alert) }),
      );
    }
    case "group_alert": {
      const { chat, id, words, to, at } = item;
      return done(
        attempt(() => talk.makeGroupAlert({ ...newest, chat, id, words, to, at })),
        (made) => ({
          kind: "group_alert",
          body: b64(made.body),
          parts: made.parts.map((part) => ({ account: b64(part.account), part: b64(part.part) })),
        }),
      );
    }
  }
}

export class ChatKeys {
  readonly #deps: ChatKeysDeps;
  #held: OpenedTalk[] = [];
  /** Whether this device's talk wraps are refused for good (rule 389): read through `#isRefused`, as it changes across awaits. */
  #refused = false;
  get #isRefused(): boolean {
    return this.#refused;
  }
  /**
   * The high-water mark: the highest number of any card that passed `verify_own_talk_card` on the page's own chain, kept in the store (`talk-newest`) so it
   * outlives every lock and reload. A card below it makes nothing. Only a checked card raises it, never the number of a secret held, which anyone's wrap
   * may name. Read in `#load`, or at the first make when that failed: `#markRead` says which.
   */
  #newest: TalkNumber | undefined;
  #markRead = false;
  /**
   * The newest card the page fetched for its own account this unlock (backend API rules 148 and 237) that passed `verify_own_talk_card` on its own
   * chain. A card below it makes nothing, as below the mark, which it raises too; it is held here as well, so the refusal stands even where the store
   * didn't take the raise. The backend can't lower it: a card it serves below what the page knows changes nothing.
   */
  #fetched: TalkNumber | undefined;
  /** The fetch under way, which a make asked meanwhile shares. */
  #fetching: Promise<void> | undefined;
  /** When the last fetch the backend answered began, on the monotonic clock: makes within `NEWEST_REUSE_MS` of it fetch nothing. */
  #fetchedAt: number | undefined;
  /** The raise under way, which the next waits for. */
  #raising: Promise<void> = Promise.resolve();
  get #hasMark(): boolean {
    return this.#markRead;
  }
  #refreshing: Promise<void> | undefined;
  #dropped = false;
  get #lost(): boolean {
    return this.#dropped;
  }

  private constructor(deps: ChatKeysDeps) {
    this.#deps = deps;
  }

  /** The chats of the unlocked device: what it kept, then its wraps. They are additive: a store or a backend that fails leaves what was opened, and the
   * unlock goes on. */
  static async open(deps: ChatKeysDeps): Promise<ChatKeys> {
    const keys = new ChatKeys(deps);
    try {
      await keys.#load();
    } catch {
      // What opened is held; the next unlock reads the wraps again.
    }
    return keys;
  }

  /** Whether the page holds a talk secret: only then does it answer a chat op. */
  get holds(): boolean {
    return !this.#lost && this.#held.length > 0;
  }

  async #load(): Promise<void> {
    const { store, talk, vault, rest } = this.#deps;
    const [refused, sealed, mark] = await Promise.all([store.get(STORED.talkRefused), store.get(STORED.talk), store.get(STORED.talkNewest)]);
    if (this.#lost) {
      return;
    }
    this.#newest = decodeMark(mark, vault.device);
    this.#markRead = true;
    if (refused !== undefined && sameBytes(refused, vault.device)) {
      this.#refused = true;
      if (sealed !== undefined) {
        await store.remove([STORED.talk]);
      }
      return;
    }
    for (const row of sealed === undefined ? [] : (decodeTalk(sealed) ?? [])) {
      const opened = attempt(() => talk.openTalkRest(vault.webDevice, { rest, rotations: row.rotations, n: row.n, sealed: row.sealed }));
      if (opened.ok) {
        this.#held.push({ keys: opened.keys, talk: opened.talk });
      }
    }
    // The newest card is fetched only by a page that holds talk secrets, beside the wraps when it kept some, so the unlock waits on no second read.
    const early = this.#held.length > 0 ? this.#fetchNewest() : undefined;
    await this.#wraps(sealed !== undefined);
    if (early !== undefined) {
      await early;
    } else if (this.holds) {
      await this.#fetchNewest();
    }
  }

  /** Reads the device's talk wraps and opens those it doesn't hold; on an answer with none, wipes and refuses once it has held one. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one read of the wraps, each step ending it, with the refusal of rule 389.
  async #wraps(heldBefore: boolean): Promise<void> {
    const { store, talk, vault, rest, relay } = this.#deps;
    if (this.#isRefused) {
      return;
    }
    const { backendToken } = await vault.tokens();
    const wraps = await relay.getTalkWraps(backendToken, vault.device, (request: ProvenRequest) =>
      vault.requestProof(request.method, request.target, request.body),
    );
    if (!wraps.ok || this.#lost) {
      return;
    }
    if (wraps.value.length === 0) {
      if (heldBefore || this.#held.length > 0) {
        this.#dropTalk();
        this.#refused = true;
        // The refusal first: a wipe that fails after it is finished at the next unlock.
        await store.replace({ [STORED.talkRefused]: new Uint8Array(vault.device) });
        await store.remove([STORED.talk]);
      }
      return;
    }
    let added = false;
    for (const wrap of wraps.value) {
      if (this.#held.some((held) => sameNumber(held.keys, wrap))) {
        continue;
      }
      // A wrap the core refuses (another device's, account's or number's, or not a talk secret alone) is left: it opens nothing.
      const opened = attempt(() => talk.openTalkWrap(vault.webDevice, { rotations: wrap.rotations, n: wrap.n, envelope: wrap.envelope }));
      if (opened.ok) {
        this.#held.push({ keys: opened.keys, talk: opened.talk });
        added = true;
      }
    }
    if (!added || this.#lost) {
      return;
    }
    const rows: SealedTalk[] = [];
    for (const held of this.#held) {
      const sealed = attempt(() => talk.sealTalkRest(vault.webDevice, { talk: held.talk, rest }));
      if (!sealed.ok) {
        return;
      }
      rows.push({ rotations: held.keys.rotations, n: held.keys.n, sealed: sealed.sealed });
    }
    await store.replace({ [STORED.talk]: encodeTalk(rows) });
  }

  /**
   * Fetches the account's newest talk card from the backend and checks it on the page's own chain: one that passes is the newest the page knows of,
   * and raises the mark. Where the fetch fails, the card doesn't pass or there is none, nothing changes and the page goes by the mark alone, as it did
   * before it fetched: never further. Makes asked while one is under way share it, and for `NEWEST_REUSE_MS` after a fetch the backend answered
   * the page goes by what it fetched; one that failed is tried again at the next make.
   */
  #fetchNewest(): Promise<void> {
    const at = this.#fetchedAt;
    const now = this.#monotonic();
    if (at !== undefined && now >= at && now - at < NEWEST_REUSE_MS) {
      return Promise.resolve();
    }
    this.#fetching ??= this.#readNewest(now)
      .catch(() => undefined)
      .finally(() => {
        this.#fetching = undefined;
      });
    return this.#fetching;
  }

  #monotonic(): number {
    return (this.#deps.clock ?? SYSTEM_CLOCK).monotonic();
  }

  async #readNewest(started: number): Promise<void> {
    const { relay, talk, vault } = this.#deps;
    const { backendToken } = await vault.tokens();
    const answer = await relay.getOwnTalkCard(backendToken, vault.account);
    if (!answer.ok) {
      return;
    }
    this.#fetchedAt = started;
    if (answer.value === null || this.#lost) {
      return;
    }
    const served = answer.value;
    const checked = attempt(() => talk.verifyOwnTalkCard(vault.chain(), served));
    if (!checked.ok) {
      return;
    }
    const number = { rotations: checked.rotations, n: checked.n };
    if (this.#fetched === undefined || newer(number, this.#fetched)) {
      this.#fetched = number;
    }
    await this.#raise(number);
  }

  /** Reads the wraps again (a card of a number the page doesn't hold): one read at a time. */
  #refresh(): Promise<void> {
    this.#refreshing ??= this.#wraps(this.#held.length > 0)
      .catch(() => undefined)
      .finally(() => {
        this.#refreshing = undefined;
      });
    return this.#refreshing;
  }

  /** The numbers held, each with its `rotations`, `n`, `pk` and `spk`. */
  numbers(): ChatsOutcome {
    return this.holds ? { ok: true, chats: { numbers: this.#held.map((held) => wireNumber(held.keys)) } } : { ok: false, code: "no_chats" };
  }

  /** Up to 100 opens under the secret of `number`, each answered on its own. */
  open(number: TalkNumber, items: readonly OpenItem[]): ChatsOutcome {
    if (!this.holds) {
      return { ok: false, code: "no_chats" };
    }
    const held = this.#held.find((each) => sameNumber(each.keys, number));
    if (held === undefined) {
      return { ok: true, chats: { refused: "unknown_key" } };
    }
    return { ok: true, chats: { opened: items.map((item) => openOne(held.talk, item)) } };
  }

  /**
   * One make under the account's newest card, which the page checks on its own chain (`verify_own_talk_card`), never as the app says it: a card of the
   * identity the chain has now, that fits a secret the page holds by its number, `pk` and `spk` (`unknown_key` otherwise), and no older than the highest
   * card it ever checked on this device (`stale_card`, the stored high-water mark, which a checked card raises before anything is made), nor than the
   * newest card it fetches for its own account just before (backend API rules 148 and 237), so a card older than the account's newest is refused even
   * the first time the page sees one; a fetch that fails leaves the mark alone to refuse. A secret of a higher number that no card bore out (a wrap
   * anyone may write) holds nothing up: it is left unused. For a card of a number it doesn't hold, the page reads its wraps once more.
   */
  async make(card: Uint8Array, item: MakeItem): Promise<ChatsOutcome> {
    if (!this.holds) {
      return { ok: false, code: "no_chats" };
    }
    const { talk, vault } = this.#deps;
    await this.#mark();
    await this.#fetchNewest();
    if (this.#lost) {
      return { ok: false, code: "locked" };
    }
    const chain = vault.chain();
    const checked = attempt(() => talk.verifyOwnTalkCard(chain, card));
    if (!checked.ok) {
      return { ok: true, chats: { refused: codeOf(checked.code) } };
    }
    if (this.#isStale(checked)) {
      return { ok: true, chats: { refused: "stale_card" } };
    }
    await this.#raise(checked);
    if (this.#lost) {
      return { ok: false, code: "locked" };
    }
    if (!this.#held.some((each) => sameNumber(each.keys, checked))) {
      await this.#refresh();
      if (this.#lost) {
        return { ok: false, code: "locked" };
      }
      if (!this.holds) {
        return { ok: false, code: "no_chats" };
      }
    }
    const held = this.#held.find((each) => fits(each.keys, checked));
    if (held === undefined) {
      return { ok: true, chats: { refused: "unknown_key" } };
    }
    // Once more, after the awaits: another make may have raised the mark past this card meanwhile, and nothing is made under a card below it.
    if (this.#isStale(checked)) {
      return { ok: true, chats: { refused: "stale_card" } };
    }
    const made = makeOne(held.talk, { chain: vault.chain(), newest: card }, item);
    return { ok: true, chats: made.ok ? { made: made.made } : { refused: made.code } };
  }

  /** The high-water mark: as `#load` read it, or, where it didn't get that far (a store that failed then), read now. No make goes by a mark it hasn't
   * read: a store that fails now is `damaged`. */
  async #mark(): Promise<TalkNumber | undefined> {
    if (!this.#hasMark) {
      this.#newest = decodeMark(await this.#deps.store.get(STORED.talkNewest), this.#deps.vault.device);
      this.#markRead = true;
    }
    return this.#newest;
  }

  /** Whether the mark, or the newest card fetched, as each stands now, is past `checked`. */
  #isStale(checked: TalkNumber): boolean {
    const mark = this.#newest;
    const fetched = this.#fetched;
    return (mark !== undefined && newer(mark, checked)) || (fetched !== undefined && newer(fetched, checked));
  }

  /**
   * Raises the mark to `checked`, a card that passed the check, when it is higher than the mark as it stands, and keeps it before anything is made under
   * it: a later card below it is refused after any lock or reload. The mark in memory moves only once the store took it, so a write that failed leaves
   * it as it was and the next make writes it again. Raises go one at a time, so the store's mark only ever goes up.
   */
  #raise(checked: TalkNumber): Promise<void> {
    const run = this.#raising.then(async () => {
      if (this.#newest !== undefined && !newer(checked, this.#newest)) {
        return;
      }
      const mark = { rotations: checked.rotations, n: checked.n };
      await this.#deps.store.replace({ [STORED.talkNewest]: encodeMark(this.#deps.vault.device, mark) });
      this.#newest = mark;
    });
    this.#raising = run.catch(() => undefined);
    return run;
  }

  /** One device-cache envelope of the store of chats (rule 199), sealed or opened by the core under `vault` for this device and `slot`, on the page's own
   * verified chain: the app gets the sealed bytes or its own plaintext back, never a key. `unsupported` where the core has no such seal for a web device. */
  seal(slot: string, plaintext: Uint8Array): ChatsOutcome {
    const { talk, vault, now } = this.#deps;
    if (!this.holds) {
      return { ok: false, code: "no_chats" };
    }
    if (talk.sealChats === undefined) {
      return { ok: false, code: "unsupported" };
    }
    const sealChats = talk.sealChats.bind(talk);
    const sealed = attempt(() => sealChats(vault.webDevice, { chain: vault.chain(), slot, plaintext, now: now() }));
    return { ok: true, chats: sealed.ok ? { sealed: b64(sealed.sealed) } : { refused: codeOf(sealed.code) } };
  }

  openSlot(slot: string, envelope: Uint8Array): ChatsOutcome {
    const { talk, vault } = this.#deps;
    if (!this.holds) {
      return { ok: false, code: "no_chats" };
    }
    if (talk.openChats === undefined) {
      return { ok: false, code: "unsupported" };
    }
    const openChats = talk.openChats.bind(talk);
    const opened = attempt(() => openChats(vault.webDevice, { chain: vault.chain(), slot, envelope }));
    return { ok: true, chats: opened.ok ? { plaintext: b64(opened.plaintext) } : { refused: codeOf(opened.code) } };
  }

  /** A request proof, by the background key, for exactly one of the four routes of this account's own object (rule 1176): any other is `bad_request`. */
  async proof(method: "GET" | "POST", target: string, body: Uint8Array): Promise<ChatsOutcome> {
    if (!this.holds) {
      return { ok: false, code: "no_chats" };
    }
    if (!ownChatsTarget(b64(this.#deps.vault.account), method, target, body)) {
      return { ok: false, code: "bad_request" };
    }
    const proof = await this.#deps.vault.requestProof(method, target, body);
    return this.#lost ? { ok: false, code: "locked" } : { ok: true, chats: { proof: b64(proof) } };
  }

  #dropTalk(): void {
    for (const held of this.#held) {
      held.talk.drop();
    }
    this.#held = [];
  }

  /** Drops every talk handle, with each chat secret it opened, and the key of the purpose `talk`: at the lock. */
  drop(): void {
    this.#dropped = true;
    this.#dropTalk();
    this.#deps.rest.drop();
  }
}

/** Whether `keys` are those of `card`: its number, `pk` and `spk` (never `apk`, which a web device can't derive; rule 390). */
function fits(keys: WebTalkKeys, card: TalkCard): boolean {
  return sameNumber(keys, card) && sameBytes(keys.pk, card.pk) && sameBytes(keys.spk, card.spk);
}
