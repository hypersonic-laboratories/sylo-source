// A browser's part in its person's chats (the chats spec, rule 55; client protocol rule 1176): what a phone's device gives the engine (../device/phone-chats.ts),
// for a web device whose keys live in its key page, a frame of another origin. Every step that needs a key goes to the key page as one of its chat ops, and
// comes back as what it opened or made: the talk handle's opens, seals and signatures (`talk_open`, `talk_make`), the request proofs for the account's own
// object (`chat_proof`) and the seal of the store of chats (`chats_seal`, `chats_open`). The talk secret `t`, a chat's secret and every key stay in the key
// page: nothing here holds one, asks for one or could be given one, as the key page's answers name only what was opened or made.
//
// What needs no key is the app's own, as on a phone: the checks of what a chat gives, in the browser's crypto core, and the account's chain as this browser
// verified it (its own pin of its login, crypto objects rule 285), which says how far the account's own line and its newest card are borne out. The key page
// checks the card it signs under on its own chain too, and fetches the newest one itself; a make it refuses `stale_card` has the card read again here.
//
// What a browser can't do, the key page can't be asked: no `own` card entry, no chat's first entries, no group and no member entry (rule 55.4). Those calls
// are refused here, before anything crosses, and the engine offers none of them (./chats.ts `startsChats`).
import type { BundleChain, ChatMessage, GroupName, GroupNames, KnownLine, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { keptBorneOut } from "../device/borne-out.ts";
import type { ChatChecks, ChatsSource, PhoneChats, TalkGroupSeals, TalkSecretsOpen } from "../device/phone-chats.ts";
import type { TalkNumber, TalkPublic } from "../people/talk-keys.ts";
import type { StoredItem } from "../vault/records.ts";
import { wipeChats } from "./chat-shelf.ts";

/** The chat ops of client protocol rule 1176, a closed list. */
export type WebChatsOp = "talk_numbers" | "talk_open" | "talk_make" | "chats_seal" | "chats_open" | "chat_proof";

/** What the key page is: no device, joining one, locked, or unlocked. */
export type KeyPageState = "empty" | "joining" | "locked" | "unlocked";

/** A chat op's answer, as the frame's client reads it: its `chats` as plain values, or the code of the refusal. */
export type WebChatsReply = { readonly ok: true; readonly chats: unknown } | { readonly ok: false; readonly code: string };

/** The key page as the browser's chats reach it (features/web-device/key-frame.ts `KeyFrameClient`). */
export interface WebKeyPage {
  /** Its state as it last told it; undefined before it has. */
  readonly state: KeyPageState | undefined;
  onState(listener: (state: KeyPageState) => void): () => void;
  /** The web device it holds (its id, base64url), or undefined for none: a tab whose key page was never set up, or was signed out. */
  device(): Promise<string | undefined>;
  chats(op: WebChatsOp, members: Readonly<Record<string, unknown>>): Promise<WebChatsReply>;
}

/** The frame's client as far as `keyPageOf` uses it (features/web-device/key-frame.ts `KeyFrameClient`). */
export interface KeyFrameChats {
  readonly state: KeyPageState | undefined;
  onState(listener: (state: KeyPageState) => void): () => void;
  status(): Promise<{ readonly ok: true; readonly device?: string } | { readonly ok: false }>;
  chats(op: WebChatsOp, members: Readonly<Record<string, unknown>>): Promise<WebChatsReply>;
}

/** The key page as the browser's chats reach it, over the frame's client: its device is the one its status names. */
export function keyPageOf(client: KeyFrameChats): WebKeyPage {
  return {
    get state() {
      return client.state;
    },
    onState: (listener) => client.onState(listener),
    device: async () => {
      const status = await client.status();
      return status.ok ? status.device : undefined;
    },
    chats: (op, members) => client.chats(op, members),
  };
}

/** What the account's chain, as this browser verified it, says for its chats: none of it takes a key. */
export interface WebChain {
  /** The id of its last head (base64url): a chain that moved on is another, and the engine begins anew over it. */
  readonly head: string;
  rotations(): number;
  /** The public keys of a talk card of the account's own, where the chain bears it out (`verify_own_talk_card`). */
  checkOwnCard(card: Uint8Array): TalkPublic | undefined;
  livesAtHome(): boolean;
  bornOut(statements: readonly Uint8Array[]): KnownLine | undefined;
}

/** The account's chain as this browser verified it from its login's pin (core/companion/home-device.ts `ownChain`), for its chats, with the core that checks. */
export function webChainOf(
  core: Pick<SyloCrypto, "openChain" | "decodeObject">,
  own: { readonly chain: BundleChain; readonly heads: readonly Uint8Array[] },
): WebChain {
  const borne = keptBorneOut(core);
  const { chain } = own;
  return {
    head: encodeBase64url(chain.last().head),
    rotations: () => chain.state().rotations,
    checkOwnCard: (card) => {
      try {
        const checked = chain.verifyOwnTalkCard(card);
        return checked.ok ? { rotations: checked.rotations, n: checked.n, pk: checked.pk, spk: checked.spk, apk: checked.apk } : undefined;
      } catch {
        return undefined;
      }
    },
    livesAtHome: () => chain.home() !== null,
    bornOut: (statements) => {
      try {
        return borne(own, statements);
      } catch {
        return undefined;
      }
    },
  };
}

export interface WebChatsInput {
  readonly keyPage: WebKeyPage;
  /** The account of the web login; undefined while it can't be read. */
  readonly account: () => Promise<Uint8Array | undefined>;
  /** The browser's crypto core, for the checks of what a chat gives. */
  readonly core: () => Promise<ChatChecks | undefined>;
  /** The account's chain as this browser verified it from its login's pin; undefined while it has none. */
  readonly chain: () => Promise<WebChain | undefined>;
  /** An account's line as the backend serves it, whole and unchecked; undefined with no answer. */
  readonly line: ChatsSource["line"];
  /** An account's newest talk card as the backend serves it, unchecked: `none` where it has none; undefined with no answer. */
  readonly talkCard: ChatsSource["talkCard"];
  readonly edgeOrigin: string;
}

/** The most opens one `talk_open` carries (client protocol rule 1176). */
export const OPENS_TOGETHER = 100;
/**
 * What an older key page, or one rolled back, says to a chat op it doesn't know: no chats in this browser just now, and nothing wiped, as what waits to be
 * sent is in the store (rule 1176, item 4). Only `no_chats` says this device's chats were never given or were taken back, and wipes it (rule 55.5).
 */
const NOT_NOW: ReadonlySet<string> = new Set(["bad_request", "unsupported"]);
/** The prefix of a talk number's name as the engine holds it (./talk-secrets.ts): a browser has no vault record of it, only the key page's number. */
const NUMBER_ID = "talk-number:";
const EMPTY = new Uint8Array();

type Refused = { readonly ok: false; readonly code: string };
const refused = (code: string): Refused => ({ ok: false, code });
/** What the key page can't be asked, and so a browser never makes (rule 55.4). */
const UNSUPPORTED: Refused = Object.freeze(refused("unsupported"));

const b64 = (value: Uint8Array): string => encodeBase64url(value);
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);
const member = (value: unknown, name: string): unknown => (isObject(value) && Object.hasOwn(value, name) ? value[name] : undefined);
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
const bytes = (value: unknown): Uint8Array | undefined => (typeof value === "string" ? decodeBase64url(value) : undefined);
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
/** The code of a refusal the key page gave inside its answer (`refused`), when it gave one. */
const refusalIn = (chats: unknown): string | undefined => text(member(chats, "refused"));

const sameId = (one: Uint8Array, two: Uint8Array): boolean => one.length === two.length && one.every((byte, at) => byte === two[at]);

/** A name as an open gave it: `{ name, salt, n }`. */
function nameOf(value: unknown): GroupName | undefined {
  const [name, salt, n] = [text(member(value, "name")), bytes(member(value, "salt")), count(member(value, "n"))];
  return name === undefined || salt === undefined || n === undefined ? undefined : { name, salt, n };
}

/** A message as the key page opened it, member by member, its bytes as bytes again. */
function messageOf(value: unknown): ChatMessage | undefined {
  const [chat, epoch, from, id, at, words, prev] = [
    text(member(value, "chat")),
    count(member(value, "epoch")),
    bytes(member(value, "from")),
    bytes(member(value, "id")),
    count(member(value, "at")),
    text(member(value, "words")),
    bytes(member(value, "prev")),
  ];
  const card = member(value, "card");
  const [rotations, n, messages] = [count(member(card, "rotations")), count(member(card, "n")), count(member(value, "count"))];
  const seen = member(value, "seen");
  const log = member(value, "log");
  const [seq, run, logN, logId] = [count(member(seen, "seq")), bytes(member(seen, "run")), count(member(log, "n")), bytes(member(log, "id"))];
  const reply = member(value, "reply");
  const mentions = member(value, "mentions");
  if (
    [chat, epoch, from, id, at, words, prev, rotations, n, messages, seq, run, logN, logId].some((each) => each === undefined) ||
    (reply !== undefined && bytes(reply) === undefined)
  ) {
    return undefined;
  }
  const mentioned = mentions === undefined ? undefined : list(mentions).map(bytes);
  if (mentioned?.some((each) => each === undefined)) {
    return undefined;
  }
  return {
    chat: chat as string,
    epoch: epoch as number,
    from: from as Uint8Array,
    card: { rotations: rotations as number, n: n as number },
    id: id as Uint8Array,
    count: messages as number,
    prev: prev as Uint8Array,
    words: words as string,
    ...(reply === undefined ? {} : { reply: bytes(reply) as Uint8Array }),
    seen: { seq: seq as number, run: run as Uint8Array },
    log: { n: logN as number, id: logId as Uint8Array },
    at: at as number,
    ...(mentioned === undefined ? {} : { mentions: mentioned as Uint8Array[] }),
  };
}

/** One open waiting to go in the next `talk_open` of its number. */
interface WaitingOpen {
  readonly item: Readonly<Record<string, unknown>>;
  readonly answer: (opened: unknown) => void;
}

/** A place, as the key page reads one: `{ n, id }` of a log, `{ seq, run }` of a run. */
const logPlace = (place: { readonly n: number; readonly id: Uint8Array }) => ({ n: place.n, id: b64(place.id) });
const runPlace = (place: { readonly seq: number; readonly run: Uint8Array }) => ({ seq: place.seq, run: b64(place.run) });

/**
 * The calls of one talk number of the account's, in the key page: what the engine's talk handle answers on a phone (../device/phone-chats.ts
 * `TalkSecretsOpen`), each one a chat op. Opens asked in one turn go together, up to 100 in one `talk_open`.
 */
class WebTalk implements TalkSecretsOpen {
  readonly keys: TalkPublic;
  readonly group?: TalkGroupSeals;
  readonly #page: WebKeyPage;
  readonly #number: TalkNumber;
  readonly #onStale: () => void;
  readonly #waiting: WaitingOpen[] = [];
  /** Dropped: from here on it asks the key page nothing. */
  readonly #dropped: { is: boolean } = { is: false };

  constructor(page: WebKeyPage, keys: TalkPublic, groups: boolean, onStale: () => void) {
    this.#page = page;
    this.keys = keys;
    this.#number = { rotations: keys.rotations, n: keys.n };
    this.#onStale = onStale;
    if (groups) {
      this.group = this.#groupSeals();
    }
  }

  drop(): void {
    // the secrets are the key page's, which drops them at its own lock: from here on this asks it nothing
    this.#dropped.is = true;
    const waiting = this.#waiting.splice(0);
    for (const each of waiting) {
      each.answer(undefined);
    }
  }

  /** One open, which goes with the others asked in this turn; what the key page gave for it, or undefined for nothing. */
  #open(item: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (this.#dropped.is) {
      return Promise.resolve(undefined);
    }
    return new Promise((answer) => {
      this.#waiting.push({ item, answer });
      if (this.#waiting.length === 1) {
        queueMicrotask(() => void this.#flush());
      }
    });
  }

  async #flush(): Promise<void> {
    const waiting = this.#waiting.splice(0);
    for (let from = 0; from < waiting.length; from += OPENS_TOGETHER) {
      const batch = waiting.slice(from, from + OPENS_TOGETHER);
      const reply = await this.#page.chats("talk_open", { talk: this.#number, items: batch.map(({ item }) => item) });
      const opened = reply.ok ? member(reply.chats, "opened") : undefined;
      const said = reply.ok ? refusalIn(reply.chats) : reply.code;
      batch.forEach(({ answer }, at) => {
        answer(Array.isArray(opened) ? opened[at] : { ok: false, code: said ?? "refused" });
      });
    }
  }

  /** What one open gave, read by `read`; the key page's code, or `refused` for an answer that doesn't read. */
  async #opened<T extends object>(item: Readonly<Record<string, unknown>>, read: (opened: unknown) => T | undefined) {
    const opened = await this.#open(item);
    if (member(opened, "ok") !== true) {
      return refused(text(member(opened, "code")) ?? "refused");
    }
    const got = read(opened);
    return got === undefined ? refused("refused") : { ok: true as const, ...got };
  }

  /** One make under `newest`, the account's newest card as the app read it; the key page checks it on its own chain, and fetches the newest itself. */
  async #make<T extends object>(newest: Uint8Array, make: Readonly<Record<string, unknown>>, read: (made: unknown) => T | undefined) {
    if (this.#dropped.is) {
      return refused("closed");
    }
    const reply = await this.#page.chats("talk_make", { card: b64(newest), make });
    if (!reply.ok) {
      return refused(reply.code);
    }
    const said = refusalIn(reply.chats);
    if (said !== undefined) {
      if (said === "stale_card") {
        // the key page knows a newer card of the account's than the one named: it is read again before the next make
        this.#onStale();
      }
      return refused(said);
    }
    const got = read(member(reply.chats, "made"));
    return got === undefined ? refused("refused") : { ok: true as const, ...got };
  }

  openKeySet: TalkSecretsOpen["openKeySet"] = ({ chat, epoch, set, card }) =>
    this.#opened({ kind: "key_set", chat, epoch, set: b64(set), card: b64(card) }, () => ({}));

  openMessage: TalkSecretsOpen["openMessage"] = ({ chat, epoch, from, id, envelope, card }) =>
    this.#opened({ kind: "message", chat, epoch, from: b64(from), id: b64(id), envelope: b64(envelope), card: b64(card) }, (opened) => {
      const message = messageOf(member(opened, "message"));
      const signed = bytes(member(opened, "signed"));
      // an answer is this open's only where it is of the message asked: a batch's answer in the wrong place opens nothing
      const isAsked = message !== undefined && message.chat === chat && message.epoch === epoch && sameId(message.id, id);
      return isAsked ? { message, ...(signed === undefined ? {} : { signed }) } : undefined;
    });

  makeKeySet: TalkSecretsOpen["makeKeySet"] = ({ newest, chat, epoch, others, log, at }) =>
    this.#make(newest, { kind: "key_set", chat, epoch, others: others.map(b64), log: logPlace(log), at }, (made) => {
      const set = bytes(member(made, "set"));
      return set === undefined ? undefined : { set };
    });

  sealMessage: TalkSecretsOpen["sealMessage"] = ({ newest, chat, epoch, id, count: n, prev, words, reply, seen, log, at }) =>
    this.#make(
      newest,
      {
        ...{ kind: "message", chat, epoch, id: b64(id), count: n, prev: b64(prev), words },
        ...(reply === undefined ? {} : { reply: b64(reply) }),
        ...{ seen: runPlace(seen), log: logPlace(log), at },
      },
      sealedOf,
    );

  makeRemoval: TalkSecretsOpen["makeRemoval"] = ({ newest, chat, id, at }) =>
    this.#make(newest, { kind: "removal", chat, id: b64(id), at }, (made) => {
      const removal = bytes(member(made, "removal"));
      return removal === undefined ? undefined : { removal };
    });

  makeCardEntries: TalkSecretsOpen["makeCardEntries"] = async ({ newest, chat, log, brings, line, cut, other, at }) => {
    // a card entry that brings the other person's newer card alone: no entry of the account's own card, and no chat's first entries (rule 55.4)
    if (brings === null || other !== undefined) {
      return UNSUPPORTED;
    }
    return await this.#make(
      newest,
      { kind: "card_entries", chat, log: logPlace(log), brings: b64(brings), line: line.map(b64), cut: runPlace(cut), at },
      (made) => {
        const entries = list(member(made, "entries")).map(bytes);
        return entries.some((each) => each === undefined) ? undefined : { entries: entries as Uint8Array[] };
      },
    );
  };

  makeAlert: TalkSecretsOpen["makeAlert"] = ({ newest, chat, id, words, to, at }) =>
    this.#make(newest, { kind: "alert", chat, id: b64(id), words, to: b64(to), at }, (made) => {
      const alert = bytes(member(made, "alert"));
      return alert === undefined ? undefined : { alert };
    });

  // a browser holds no alert secret (crypto objects rule 382): it opens no alert, and seals no alert keys
  sealAlertKeys: TalkSecretsOpen["sealAlertKeys"] = () => Promise.resolve(UNSUPPORTED);

  #groupSeals(): TalkGroupSeals {
    return {
      // a browser makes no group and no member entry: the key page's list has no such make (rule 55.4)
      makeGroup: () => Promise.resolve(UNSUPPORTED),
      makeMemberEntry: () => Promise.resolve(UNSUPPORTED),
      makeGroupKeySet: ({ newest, chat, epoch, others, log, at, group }) =>
        this.#make(
          newest,
          {
            ...{ kind: "key_set", chat, epoch, others: others.map(b64), log: logPlace(log), at },
            group: {
              out: group.out.map((each) => ({ account: b64(each.account), n: each.n, id: b64(each.id) })),
              missed: group.missed.map((each) => ({ account: b64(each.account), epoch: each.epoch })),
              names: {
                ...{ name: group.names.name, salt: b64(group.names.salt), n: group.names.n },
                people: group.names.people.map((each) => ({ name: each.name, salt: b64(each.salt), n: each.n, account: b64(each.account) })),
              },
            },
          },
          (made) => {
            const set = bytes(member(made, "set"));
            return set === undefined ? undefined : { set };
          },
        ),
      openGroupKeySet: ({ chat, epoch, set, card, checks }) =>
        this.#opened(
          { kind: "key_set", chat, epoch, set: b64(set), card: b64(card), checks: checks.map((each) => ({ epoch: each.epoch, check: b64(each.check) })) },
          () => ({}),
        ),
      sealGroupMessage: ({ newest, chat, epoch, id, count: n, prev, words, reply, seen, log, at, mentions }) =>
        this.#make(
          newest,
          {
            ...{ kind: "message", chat, epoch, id: b64(id), count: n, prev: b64(prev), words },
            ...(reply === undefined ? {} : { reply: b64(reply) }),
            ...{ seen: runPlace(seen), log: logPlace(log), at },
            ...(mentions === undefined ? {} : { mentions: mentions.map(b64) }),
          },
          sealedOf,
        ),
      makeGroupAlert: ({ newest, chat, id, words, to, at }) =>
        this.#make(newest, { kind: "group_alert", chat, id: b64(id), words, to: to.map(b64), at }, (made) => {
          const body = bytes(member(made, "body"));
          const parts = list(member(made, "parts")).map((each) => ({ account: bytes(member(each, "account")), part: bytes(member(each, "part")) }));
          return body === undefined || parts.some(({ account, part }) => account === undefined || part === undefined)
            ? undefined
            : { body, parts: parts as { readonly account: Uint8Array; readonly part: Uint8Array }[] };
        }),
      openInvite: ({ chat, invite, box, named }) =>
        this.#opened({ kind: "invite", chat, invite, box: b64(box), named: { n: named.n, hash: b64(named.hash) } }, nameOf),
      openGroupName: ({ chat, epoch, set, card, named, people }) =>
        this.#opened(
          {
            ...{ kind: "group_name", chat, epoch, set: b64(set), card: b64(card), named: { n: named.n, hash: b64(named.hash) } },
            people: people.map((each) => ({ account: b64(each.account), name: { n: each.name.n, hash: b64(each.name.hash) } })),
          },
          namesOf,
        ),
      openMemberName: ({ chat, account, n, sealed, me, epoch, invite }) =>
        this.#opened(
          { kind: "member_name", chat, account: b64(account), n, sealed: b64(sealed), me: b64(me), epoch, ...(invite === undefined ? {} : { invite }) },
          (opened) => {
            const [name, salt] = [text(member(opened, "name")), bytes(member(opened, "salt"))];
            return name === undefined || salt === undefined ? undefined : { name, salt };
          },
        ),
    };
  }
}

/** A sealed message as the key page made it: its id, envelope and hash. */
function sealedOf(made: unknown): { readonly id: Uint8Array; readonly envelope: Uint8Array; readonly hash: Uint8Array } | undefined {
  const [id, envelope, hash] = [bytes(member(made, "id")), bytes(member(made, "envelope")), bytes(member(made, "hash"))];
  return id === undefined || envelope === undefined || hash === undefined ? undefined : { id, envelope, hash };
}

/** A group's names as the key page opened them. */
function namesOf(opened: unknown): GroupNames | undefined {
  const group = nameOf(opened);
  const people = list(member(opened, "people")).map((each) => {
    const named = nameOf(each);
    const account = bytes(member(each, "account"));
    return named === undefined || account === undefined ? undefined : { ...named, account };
  });
  return group === undefined || people.some((each) => each === undefined) ? undefined : { ...group, people: people as GroupNames["people"] };
}

/** The talk numbers the key page holds, with their public keys: never a secret (rule 1176). `apk` can't be had in a browser (crypto objects rule 390). */
function numbersOf(chats: unknown): readonly TalkPublic[] | undefined {
  // (the member is `numbers`; written so, as the web font check takes any quoted icon name for one src draws)
  const numbers = member(chats, `numbers`);
  if (!Array.isArray(numbers)) {
    return undefined;
  }
  const read = numbers.map((each) => {
    const [rotations, n, pk, spk] = [count(member(each, "rotations")), count(member(each, "n")), bytes(member(each, "pk")), bytes(member(each, "spk"))];
    return rotations === undefined || n === undefined || pk === undefined || spk === undefined ? undefined : { rotations, n, pk, spk, apk: EMPTY };
  });
  return read.some((each) => each === undefined) ? undefined : (read as TalkPublic[]);
}

const numberId = ({ rotations, n }: TalkNumber): string => `${NUMBER_ID}${rotations}.${n}`;

/** What a browser's key page answers now: `none` for no chats here (and its store is wiped: rule 55.5), undefined while it is locked or doesn't answer. */
type Held = { readonly numbers: readonly TalkPublic[] } | "none" | undefined;

/** What the browser's part in its chats keeps between the engine's calls. */
interface WebKept {
  /** The numbers the key page last said it holds, which `openTalk` opens by. */
  numbers: readonly TalkPublic[];
  /** The key page refused a make for a card older than the account's newest: the card is read again. */
  isStale: boolean;
}

/** The browser's part in its chats, over one web device of its key page and the chain as it stood. */
function webPhone(
  page: WebKeyPage,
  kept: WebKept,
  { id, account, core, chain }: { readonly id: Uint8Array; readonly account: Uint8Array; readonly core: ChatChecks; readonly chain: WebChain },
): PhoneChats {
  const groups = typeof core.verifyGroupLog === "function";
  const onStale = (): void => {
    kept.isStale = true;
  };
  return {
    id,
    core,
    account: () => account,
    // the store of chats is sealed by the key page under `vault`, for its own device and the slot named (crypto objects rule 199): the name is its own
    sealChats: async (_name, slot, plaintext) => {
      const reply = await page.chats("chats_seal", { slot, plaintext: b64(plaintext) });
      return reply.ok ? bytes(member(reply.chats, "sealed")) : undefined;
    },
    openChats: async (_name, slot, envelope) => {
      const reply = await page.chats("chats_open", { slot, envelope: b64(envelope) });
      return reply.ok ? bytes(member(reply.chats, "plaintext")) : undefined;
    },
    rotations: () => chain.rotations(),
    checkOwnCard: (card) => chain.checkOwnCard(card),
    cardMoved: () => {
      const was = kept.isStale;
      kept.isStale = false;
      return was;
    },
    groups,
    livesAtHome: () => chain.livesAtHome(),
    bornOut: (statements) => chain.bornOut(statements),
    openTalk: async (record) => {
      const keys = kept.numbers.find((each) => numberId(each) === record.id);
      return keys === undefined ? undefined : new WebTalk(page, keys, groups, onStale);
    },
    requestProof: async ({ method, target, body }) => {
      const reply = await page.chats("chat_proof", { method, target, body: b64(body) });
      const proof = reply.ok ? bytes(member(reply.chats, "proof")) : undefined;
      if (proof === undefined) {
        throw new Error(`the key page made no proof: ${reply.ok ? (refusalIn(reply.chats) ?? "refused") : reply.code}`);
      }
      return proof;
    },
  };
}

/** Word of each lock and unlock of the key page: the client tells the state with every answer, and only a change of it is word. */
function locksOf(keyPage: WebKeyPage): NonNullable<ChatsSource["keys"]> {
  return {
    isLocked: () => keyPage.state !== "unlocked",
    subscribe: (listener) => {
      let wasLocked = keyPage.state !== "unlocked";
      return keyPage.onState((state) => {
        const isLocked = state !== "unlocked";
        if (isLocked !== wasLocked) {
          wasLocked = isLocked;
          listener();
        }
      });
    },
  };
}

/** The browser's part in its chats as the engine asks for it, over what its key page says it holds. */
class WebPart {
  readonly #input: WebChatsInput;
  readonly #kept: WebKept = { numbers: [], isStale: false };
  #made: { readonly device: string; readonly head: string; readonly phone: PhoneChats } | undefined;
  /** What the key page last said it holds, and its device: good while it stays unlocked, as its numbers change only at a read of its wraps. */
  #known: { readonly numbers: readonly TalkPublic[]; readonly device: string } | undefined;
  #isWiped: boolean = false;

  constructor(input: WebChatsInput) {
    this.#input = input;
  }

  /**
   * What the key page holds now: its numbers, or that it has no chats for this device (then the store is wiped once), or nothing while it can't say. Asked
   * afresh with `fresh`, as the engine reads its secrets; otherwise what it last said, while it stays unlocked.
   */
  async held(fresh: boolean): Promise<Held> {
    const { keyPage } = this.#input;
    if (keyPage.state === "empty") {
      // its device is gone: signed out, or wiped (rule 55.5)
      return this.#none();
    }
    if (keyPage.state !== "unlocked") {
      this.#known = undefined;
      return undefined;
    }
    const known = this.#known;
    if (!fresh && known !== undefined) {
      return { numbers: known.numbers };
    }
    const [reply, device] = await Promise.all([keyPage.chats("talk_numbers", {}), known?.device ?? keyPage.device()]);
    if (!reply.ok) {
      if (reply.code === "no_chats") {
        return this.#none();
      }
      return NOT_NOW.has(reply.code) ? this.#notNow() : undefined;
    }
    const numbers = numbersOf(reply.chats);
    if (numbers === undefined || device === undefined) {
      return undefined;
    }
    this.#kept.numbers = numbers;
    this.#known = { numbers, device };
    this.#isWiped = false;
    return { numbers };
  }

  /** No chats here just now, from a key page that doesn't know the ops: nothing is wiped. */
  #notNow(): "none" {
    this.#made = undefined;
    this.#known = undefined;
    return "none";
  }

  #none(): "none" {
    if (!this.#isWiped) {
      this.#isWiped = true;
      wipeChats();
    }
    this.#made = undefined;
    this.#known = undefined;
    return "none";
  }

  /** The device's part over the chain as it stands: the same one while neither the device nor the chain's last head changed. */
  async phone(): Promise<PhoneChats | "none" | undefined> {
    const now = await this.held(false);
    const device = this.#known?.device;
    if (now === "none" || now === undefined || device === undefined) {
      return now === "none" ? now : undefined;
    }
    const input = this.#input;
    const [account, core, chain] = await Promise.all([input.account(), input.core(), input.chain()]);
    const id = decodeBase64url(device);
    if (id === undefined || account === undefined || core === undefined || chain === undefined) {
      return undefined;
    }
    const made = this.#made;
    if (made?.device === device && made.head === chain.head) {
      return made.phone;
    }
    const phone = webPhone(input.keyPage, this.#kept, { id, account, core, chain });
    this.#made = { device, head: chain.head, phone };
    return phone;
  }
}

/**
 * The browser's chats source: what a web device gives the engine (./chats.ts), its keys in the key page. Undefined for a plain tab, whose key page holds
 * no web device (never set up, or signed out): it has no chats, and nothing is asked of it for them.
 */
export function webChatsSource(input: WebChatsInput): ChatsSource | undefined {
  const { keyPage } = input;
  if (keyPage.state !== "locked" && keyPage.state !== "unlocked") {
    return undefined;
  }
  const part = new WebPart(input);
  return {
    phone: () => part.phone(),
    signer: async () => {
      const now = await part.phone();
      return now === "none" ? undefined : now;
    },
    // the numbers the key page holds, as the engine names a vault's talk records: their secrets are the key page's, and open there alone
    talkRecords: async () => {
      const now = await part.held(true);
      if (now === undefined || now === "none") {
        throw new Error("the key page holds no talk secrets that answer now");
      }
      return now.numbers.map((each): StoredItem => ({ id: numberId(each), version: 1, envelope: EMPTY }));
    },
    line: input.line,
    talkCard: input.talkCard,
    // a browser holds no contact's card and no pin (`core` holds those, and a web device's key page reads none of them for the app): for the other person it
    // goes by the first id its person's own entry gives, as a device with no pin does (the chats spec, rules 21 and 55.4)
    contactCard: async () => "none",
    pins: async () => [],
    livesAtHome: async () => (await input.chain())?.livesAtHome(),
    // a browser makes no talk card, so none is ever owed by it (rule 55.4)
    cardOwed: async () => undefined,
    cardInChats: async () => undefined,
    cardLooked: () => () => undefined,
    // no alert keys: a browser holds no alert secret, and no push reaches it (rule 55.6)
    keys: locksOf(keyPage),
    startsChats: false,
    edgeOrigin: input.edgeOrigin,
  };
}
