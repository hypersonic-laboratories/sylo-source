// What opens the messages of one chat on this device: its key sets, each checked against the log and opened by the account's own talk secrets (the chats spec,
// rules 11, 20 and 22). A secret never leaves the crypto core: this holds public sets, and the core's own handles of what it opened. The core answers an open
// by promise; a set given while one is being opened is tried at the next settle.
import type { ChatKeySet, ChatMessage } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ChatSetRow } from "@sylo/protocol/chat";
import type { TalkGroupSeals, TalkSeals } from "../device/phone-chats.ts";
import type { TalkPublic } from "../people/talk-keys.ts";
import { nothing, sameBytes } from "./bytes.ts";
import { type ChatPair, type ChatsCore, type LoggedCard, sameNumber } from "./chat-log.ts";
import type { ChatOpener, OpenAnswer, OpenAsk } from "./held-chat.ts";

type Opened<T> = Promise<({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }>;

/** The secrets of one talk record, open in the crypto core: what opens a chat's sets and messages, and what signs and seals in one while its card is the newest. */
export interface OpenTalk extends TalkSeals {
  readonly keys: TalkPublic;
  openKeySet(input: { readonly chat: string; readonly epoch: number; readonly set: Uint8Array; readonly card: Uint8Array }): Opened<object>;
  openMessage(
    input: OpenAsk & {
      readonly chat: string;
    },
  ): Opened<{ readonly message: ChatMessage; readonly signed?: Uint8Array }>;
  /** A group's calls, on a core that knows groups. */
  readonly group?: TalkGroupSeals;
}

/**
 * How a set stands here: `open`; `shut`, it is for this person's card, whose secrets are here, and doesn't open; `waits`, the log's cards or the secrets of
 * the card it is for aren't here yet; or `bad`, it isn't a set its maker signed.
 */
type SetStand =
  | { readonly is: "open"; readonly talk: OpenTalk; readonly set: ChatKeySet }
  | { readonly is: "shut"; readonly mine: boolean; readonly set: ChatKeySet }
  | { readonly is: "waits" }
  | { readonly is: "bad" };

interface HeldSet {
  readonly row: ChatSetRow;
  stand: SetStand;
}

/** The newest set as it was checked, for whether a message is sealed under it (./may-seal.ts); `waits` while it can't be told yet. */
export type NewestSet = { readonly set: ChatKeySet; readonly opens: boolean } | "waits" | undefined;

const WAITS: SetStand = { is: "waits" };

export class KeyRing implements ChatOpener {
  readonly #core: ChatsCore;
  readonly #pair: ChatPair;
  readonly #sets = new Map<number, HeldSet>();

  constructor(core: ChatsCore, pair: ChatPair) {
    this.#core = core;
    this.#pair = pair;
  }

  /** The epoch of the newest set given, 0 for none. */
  get newest(): number {
    return Math.max(0, ...this.#sets.keys());
  }

  /** How many sets were given. */
  get size(): number {
    return this.#sets.size;
  }

  has(epoch: number): boolean {
    return this.#sets.has(epoch);
  }

  /** Whether a set given waits for this account's secrets, or for a card. */
  get isWaiting(): boolean {
    return [...this.#sets.values()].some(({ stand }) => stand.is === "waits");
  }

  /** The newest set, when it is the other person's, didn't open here, and nobody said so yet: this person's to say, once (rule 11). */
  get unopened(): number | undefined {
    const held = this.#sets.get(this.newest);
    return held?.stand.is === "shut" && !held.stand.mine && !held.row.unopened ? held.row.epoch : undefined;
  }

  take(rows: readonly ChatSetRow[]): void {
    for (const row of rows) {
      const held = this.#sets.get(row.epoch);
      if (held?.row.set === row.set) {
        this.#sets.set(row.epoch, { ...held, row: { ...row, unopened: row.unopened || held.row.unopened } });
      } else {
        this.#sets.set(row.epoch, { row, stand: WAITS });
      }
    }
  }

  /** The newest set given, as it was checked; none for none, or for one its maker didn't sign. */
  get newestSet(): NewestSet {
    const stand = this.#sets.get(this.newest)?.stand;
    if (stand?.is === "open" || stand?.is === "shut") {
      return { set: stand.set, opens: stand.is === "open" };
    }
    return stand?.is === "waits" ? "waits" : undefined;
  }

  /** Somebody said that the set of `epoch` didn't open for them. */
  said(epoch: number): void {
    const held = this.#sets.get(epoch);
    if (held !== undefined) {
      this.#sets.set(epoch, { ...held, row: { ...held.row, unopened: true } });
    }
  }

  /**
   * Tries the sets that wait, by the cards of the log and the secrets there are now. Gives the highest epoch of one whose maker signed it. An epoch given
   * another set while one was being opened keeps the one given, which is tried at the next settle.
   */
  async settle(cards: readonly LoggedCard[], talks: readonly OpenTalk[]): Promise<number> {
    for (const [epoch, held] of [...this.#sets]) {
      if (held.stand.is === "waits") {
        const stand = await this.#standOf(held.row, cards, talks);
        const now = this.#sets.get(epoch);
        if (now?.row.set === held.row.set && now.stand.is === "waits") {
          now.stand = stand;
        }
      }
    }
    return Math.max(0, ...[...this.#sets].filter(([, { stand }]) => stand.is === "open" || stand.is === "shut").map(([epoch]) => epoch));
  }

  async open(message: OpenAsk): Promise<OpenAnswer> {
    const stand = this.#sets.get(message.epoch)?.stand ?? WAITS;
    if (stand.is !== "open") {
      return { ok: false, code: stand.is === "waits" ? "no_set" : "shut" };
    }
    return await stand.talk.openMessage({ ...message, chat: this.#pair.chat });
  }

  async #standOf(row: ChatSetRow, cards: readonly LoggedCard[], talks: readonly OpenTalk[]): Promise<SetStand> {
    const set = decodeBase64url(row.set) ?? nothing();
    const read = this.#core.decodeObject("chat-keys", set);
    if (!read.ok) {
      return { is: "bad" };
    }
    const maker = this.#cardOf(read.object.by as unknown as ChatKeySet["by"], cards);
    if (maker === undefined) {
      return WAITS;
    }
    const asked = { chat: this.#pair.chat, epoch: row.epoch, set, card: maker.card };
    const checked = this.#core.checkChatKeySet(asked);
    if (!checked.ok) {
      return { is: "bad" };
    }
    const mine = checked.set.to.map((to) => this.#cardOf(to, cards)).find((card) => card?.mine === true);
    const keys = mine === undefined ? undefined : this.#keysOf(mine);
    const talk = keys === undefined ? undefined : talks.find((each) => sameKeys(each.keys, keys));
    if (talk === undefined) {
      return WAITS;
    }
    return (await talk.openKeySet(asked)).ok ? { is: "open", talk, set: checked.set } : { is: "shut", mine: maker.mine, set: checked.set };
  }

  #cardOf(name: ChatKeySet["by"], cards: readonly LoggedCard[]): LoggedCard | undefined {
    const { me, other } = this.#pair;
    return cards.find((card) => sameBytes(name.account, card.mine ? me : other) && sameNumber(name, card));
  }

  /** The three public keys of a card of this person's in the log: a record is theirs only when it holds the secrets of exactly these (rule 20). */
  #keysOf({ card, rotations, n }: LoggedCard): TalkPublic | undefined {
    const read = this.#core.decodeObject("talk-card", card);
    if (!read.ok) {
      return;
    }
    const { pk, spk, apk } = read.object;
    return pk instanceof Uint8Array && spk instanceof Uint8Array && apk instanceof Uint8Array ? { rotations, n, pk, spk, apk } : undefined;
  }
}

/**
 * Whether the keys of a talk handle open here, `held`, are those of `card`'s number. A browser's handle has no `apk`, as it holds no alert secret (crypto
 * objects rules 382 and 390): its `apk` is empty, and it is matched by the number, `pk` and `spk`, as the key page matches it to a card. A card's `apk` is
 * never let off: only the handle's side may be empty.
 */
export function sameKeys(held: TalkPublic, card: TalkPublic): boolean {
  const [one, two] = [held, card];
  const isWeb = one.apk.length === 0 && two.apk.length > 0;
  return sameNumber(one, two) && sameBytes(one.pk, two.pk) && sameBytes(one.spk, two.spk) && (isWeb || sameBytes(one.apk, two.apk));
}
