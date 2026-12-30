// A chat on the screen (./face.ts, `OneChat`), one of each however many screens show it, over whichever device's chat it is now (./chats.ts).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { ChatRows } from "./chat-rows.ts";
import type { OneChat, OneChatView, ReportedChat, WhyNot, Writing } from "./face.ts";
import type { ChatStand, ChatView, OpenChat } from "./open-chat.ts";

/** How many messages stand on the screen at first, and how many `older` brings more of those this phone has. */
export const SHOWN_AT_ONCE = 60;

const no = (why: WhyNot): Writing => ({ may: false, why });
const YES: Writing = { may: true };
/** A chat that is still read, or that nobody answers for, takes what is written: it waits here and goes later. */
const WRITING: Readonly<Record<ChatStand, Writing>> = {
  shut: no("shut"),
  broken: no("broken"),
  update: no("update"),
  gone: no("not_connected"),
  closed: no("closed"),
  link_again: no("link_again"),
  read_only: no("not_connected"),
  elsewhere: no("elsewhere"),
  paused: { may: true, waits: "for_computer" },
  card_needed: YES,
  waiting: { may: true, waits: "for_them" },
  checking: YES,
  offline: YES,
  whole: YES,
};

/** What a chat looks like while there is nothing of it. */
const blank = (stand: ChatStand): ChatView => ({
  ...{ stand, low: 1, newest: 0, hasOlder: false, isReadingOlder: false, isRead: false, isOffline: false },
  ...{ waiting: [], removing: new Set<string>() },
  line: () => undefined,
});
/** The bytes of a message's id. */
const ID_BYTES = 16;

export class ShownChat {
  readonly account: string;
  readonly other: Uint8Array;
  readonly #onUnused: () => void;
  readonly #listeners = new Set<() => void>();
  #users = 0;
  #chat: OpenChat | undefined;
  #stand: ChatStand;
  #rows = new ChatRows();
  /** The first message on the screen; 0 until there is one. It only ever moves back. */
  #from = 0;
  #view: OneChatView | undefined;
  #places: ReadonlyMap<string, number> = new Map();
  /** Only a quiet read holds it, which opens no socket (./open-chat.ts `quiet`), until a screen does. */
  #quiet: boolean;

  constructor(account: string, other: Uint8Array, stand: ChatStand, onUnused: () => void, quiet = false) {
    this.account = account;
    this.other = other;
    this.#stand = stand;
    this.#onUnused = onUnused;
    this.#quiet = quiet;
  }

  /** Whether only a quiet read holds it: the chat it is over is opened quiet. */
  get isQuiet(): boolean {
    return this.#quiet;
  }

  get chat(): OpenChat | undefined {
    return this.#chat;
  }

  /** The chat it shows from here on, or how it stands while there is none. */
  over(chat: OpenChat | undefined, stand: ChatStand, onTold: () => void = () => undefined): void {
    this.#chat?.stop();
    this.#chat = chat;
    this.#stand = stand;
    this.#rows = new ChatRows();
    chat?.subscribe(() => {
      this.#tell();
      onTold();
    });
    chat?.start();
    this.#tell();
  }

  /** What one screen holds of it. A screen wakes a chat only a quiet read held; `quietly`, for another such read, doesn't. */
  forScreen(quietly = false): OneChat {
    const view = (): OneChatView => this.#now();
    this.#users += 1;
    if (!quietly && this.#quiet) {
      this.#quiet = false;
      this.#chat?.wake();
    }
    let isOpen = true;
    return {
      get view() {
        return view();
      },
      subscribe: (listener) => {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
      },
      send: (words, answers, onLost) => this.#send(words, answers, onLost),
      retry: (key) => {
        const id = this.#idOf(key);
        if (id !== undefined) {
          this.#chat?.retry(id);
        }
      },
      remove: (key) => {
        const id = this.#idOf(key);
        if (id !== undefined) {
          this.#chat?.remove(id);
        }
      },
      older: () => void this.#older(),
      reported: (key) => this.#reported(key),
      read: (key) => this.#read(key),
      close: () => {
        this.#users -= isOpen ? 1 : 0;
        if (isOpen && this.#users === 0) {
          this.#onUnused();
        }
        isOpen = false;
      },
    };
  }

  /** Whether something of the person's is still to go by itself in it. */
  get owes(): boolean {
    return this.#chat?.owes === true;
  }

  #send(words: string, answers: string | undefined, onLost: (() => void) | undefined): boolean {
    const chat = this.#chat;
    if (chat === undefined || !WRITING[chat.view.stand].may) {
      return false;
    }
    if (answers === undefined) {
      return chat.send(words, undefined, onLost);
    }
    // a message it answers is named by its id, and never by a place a server gave
    const reply = this.#idOf(answers);
    return reply !== undefined && chat.send(words, reply, onLost);
  }

  /** The id of the message a row stands for: its own key, or the message in its place. */
  #idOf(key: string): Uint8Array | undefined {
    const seq = this.#places.get(key);
    const line = seq === undefined ? undefined : this.#chat?.view.line(seq);
    if (line !== undefined && line.shown.as !== "missing" && line.shown.as !== "gone" && line.shown.as !== "hidden") {
      return line.id;
    }
    const id = key.startsWith("seq:") ? undefined : decodeBase64url(key);
    return id?.length === ID_BYTES && this.#chat?.view.waiting.some((each) => encodeBase64url(each.id) === key) === true ? id : undefined;
  }

  /** No screen shows it any more. */
  end(): void {
    this.#chat?.stop();
    this.#chat = undefined;
    this.#listeners.clear();
  }

  #now(): OneChatView {
    this.#view ??= this.#look();
    return this.#view;
  }

  #look(): OneChatView {
    const chat = this.#chat?.view ?? blank(this.#stand);
    if (this.#from === 0 && chat.newest > 0) {
      this.#from = Math.max(1, chat.newest - SHOWN_AT_ONCE + 1);
    }
    const from = Math.max(this.#from, chat.low);
    const { rows, places } = this.#rows.of(chat, from);
    this.#places = places;
    const isWhole = from === 1;
    return {
      rows,
      isEmpty: rows.length === 0 && chat.isRead && isWhole,
      before: beforeOf(chat, isWhole),
      isOffline: chat.isOffline,
      writing: WRITING[chat.stand],
    };
  }

  /** Those this phone has are there at once; past them they are read. */
  async #older(): Promise<void> {
    const chat = this.#chat;
    // where the first row stands is known once the rows were looked at
    if (chat === undefined || this.#now().before !== "more") {
      return;
    }
    const { low } = chat.view;
    if (this.#from <= low) {
      await chat.older();
      if (this.#chat !== chat || chat.view.low === low) {
        return;
      }
    }
    this.#from = Math.max(1, Math.max(this.#from, low) - SHOWN_AT_ONCE);
    this.#tell();
  }

  /** A report's messages from the row `key`, of the other person's; with none, of the person (./reported.ts). */
  #reported(key: string | undefined): ReportedChat | undefined {
    if (key === undefined) {
      return this.#chat?.reported();
    }
    const seq = this.#places.get(key);
    return seq === undefined ? undefined : this.#chat?.reported(seq);
  }

  #read(key: string): void {
    const seq = this.#places.get(key);
    if (seq !== undefined) {
      this.#chat?.read(seq);
    }
  }

  #tell(): void {
    this.#view = undefined;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

function beforeOf({ isReadingOlder }: ChatView, isWhole: boolean): OneChatView["before"] {
  if (isReadingOlder) {
    return "reading";
  }
  return isWhole ? "none" : "more";
}
