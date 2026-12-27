// How a person's own object tells their chats what changed (docs/specs/chats/v1.md, rules 8, 15, 17 and 26): each chat until it answered, at growing gaps and over a
// restart, since what is owed is read from what is kept. Nothing here holds a lock while it calls a chat: the chat may be asking this object at that moment.
import { errorName, type Log } from "../log.ts";
import { CHAT_MS } from "../object-limits.ts";
import { isGroupName } from "./chat-wire.ts";
import type { AccountLine, ChatApi, ChatHeard } from "./own-object.ts";
import { againAt } from "./own-rules.ts";
import type { OwnChatStore, OwnOwed } from "./own-store.ts";

/** How many chats are told at once, and how many in one event at most: a request to an object counts toward the platform's limit of the event's. */
const AT_ONCE = 20;
const AN_EVENT = 500;

/** What there is to tell now, with the version a chat was told of once it heard it. */
export interface OwnNews {
  readonly line: AccountLine;
  readonly lineVersion: number;
  readonly paused: boolean;
  readonly head: number;
  readonly pauseVersion: number;
}

export interface OwnTellsHost {
  readonly store: OwnChatStore;
  readonly account: string;
  readonly chat: (name: string) => ChatApi;
  readonly news: () => OwnNews;
  readonly now: () => number;
  readonly log: Log;
}

const keyOf = (owed: OwnOwed): string => (owed.what === "row" ? owed.chat : `${owed.chat} ${owed.device}`);

/**
 * An account that is gone in a chat has nothing left to be told there, and neither has an account a group's object holds no row of: it serves that account
 * nothing. Any other refusal is a fault, and is told again.
 */
function heard(answer: ChatHeard, chat: string): void {
  if (!answer.ok && answer.code !== "gone" && !(answer.code === "not_found" && isGroupName(chat))) {
    throw new Error(answer.code);
  }
}

export class OwnTells {
  readonly #host: OwnTellsHost;
  readonly #telling = new Map<string, Promise<void>>();

  constructor(host: OwnTellsHost) {
    this.#host = host;
  }

  /** Tells what is due, a few at a time. What is left after `AN_EVENT` of them is due still (`due`). */
  async run(): Promise<void> {
    const { store, now, news } = this.#host;
    for (let told = 0; told < AN_EVENT; ) {
      const { lineVersion, pauseVersion } = news();
      const owed = store.owed(now(), lineVersion, pauseVersion, AT_ONCE).filter((each) => !this.#telling.has(keyOf(each)));
      if (owed.length === 0) {
        return;
      }
      await Promise.all(owed.map((each) => this.#tell(each)));
      told += owed.length;
    }
  }

  /** When something is next due. What is being told now is due again only should this object end meanwhile. */
  due(): number | undefined {
    const { lineVersion, pauseVersion } = this.#host.news();
    const next = this.#host.store.nextOwed(lineVersion, pauseVersion);
    return next === undefined || this.#telling.size === 0 ? next : Math.max(next, this.#host.now() + 2 * CHAT_MS);
  }

  /** Whether the chat was told that the device's earlier passes ended: before it is given a new one, or the late word would end that one too. */
  async settled(chat: string, device: string): Promise<boolean> {
    const owed = this.#host.store.owesEnd(chat, device);
    if (owed !== undefined) {
      await this.#tell(owed);
    }
    return this.#host.store.owesEnd(chat, device) === undefined;
  }

  #tell(owed: OwnOwed): Promise<void> {
    const key = keyOf(owed);
    const out = this.#telling.get(key);
    if (out !== undefined) {
      return out;
    }
    const telling = this.#tellOne(owed).finally(() => {
      this.#telling.delete(key);
    });
    this.#telling.set(key, telling);
    return telling;
  }

  async #tellOne(owed: OwnOwed): Promise<void> {
    const { store, account, now, log } = this.#host;
    try {
      const chat = this.#host.chat(owed.chat);
      if (owed.what === "end") {
        heard(await chat.endPasses({ account, device: owed.device }), owed.chat);
        store.toldEnd(owed);
        return;
      }
      const { line, lineVersion, paused, head, pauseVersion } = this.#host.news();
      if (owed.line) {
        heard(await chat.tellLine({ account, ...line }), owed.chat);
        store.told(owed.chat, { line: lineVersion });
      }
      if (owed.pause) {
        heard(await chat.tellPaused({ account, paused, head }), owed.chat);
        store.told(owed.chat, { pause: pauseVersion });
      }
    } catch (error) {
      log("chats.untold", { what: owed.what, tries: owed.tries + 1, error: errorName(error) });
      store.tried(owed, againAt(now(), owed.tries));
    }
  }

  /**
   * Rule 26: tells every chat that the account is gone, and ends only once each answered. One that doesn't fails the purge, which the backend asks again; those
   * that answered are kept, so it goes on from there, and a list too long for one event is told over several.
   */
  async gone(): Promise<void> {
    const { store, account } = this.#host;
    for (let told = 0; told < AN_EVENT; ) {
      const chats = store.made ? store.untoldGone(AT_ONCE) : [];
      if (chats.length === 0) {
        return;
      }
      const answers = await Promise.allSettled(
        chats.map(async (chat) => {
          heard(await this.#host.chat(chat).tellGone({ account }), chat);
          store.toldGone(chat);
        }),
      );
      const failed = answers.filter((answer) => answer.status === "rejected").length;
      if (failed > 0) {
        throw new Error(`${failed} chats weren't told that the account is gone`);
      }
      told += chats.length;
    }
    throw new Error("more chats are still to be told that the account is gone");
  }
}
