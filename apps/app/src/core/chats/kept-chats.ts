// What this device keeps of the person's chats: the list's rows, what waits to be sent and to be said as read, and of each chat its log, its messages and
// what was checked of them. All of it lies in slots of one sealed shelf (./chat-shelf.ts), and stays there until it is wiped: nothing is let go for room.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ChatListRow } from "@sylo/protocol/chat";
import type { SealedCache } from "../cache/sealed-cache.ts";
import type { ChatHead, ChatPlace } from "./held-chat.ts";
import type { HeldMessage } from "./messages.ts";

/** A message of this device's own that no answer took yet: signed again with the same id at each try, so it is in the chat once. */
export interface WaitingMessage {
  readonly id: Uint8Array;
  readonly words: string;
  readonly reply?: Uint8Array;
  readonly at: number;
}

/** How far the person read in a chat, until the list's row has it. */
export interface ReadPlace {
  readonly seq: number;
  readonly count: number;
}

/** What this build writes in every slot beside the value: a slot of another form is one this build can't read. */
const FORM = 1;
/** How many log entries lie together: 32 of the longest are 256 KB. */
const ENTRIES_TOGETHER = 32;

const LIST = "list";
const READS = "reads";
/** The ids of the chats that have slots, each at the number its slots go by: an envelope names its slot in the clear, and a chat's id says who talks with whom. */
const CHATS = "chats";
const headOf = (chat: number): string => `head:${chat}`;
const waitingOf = (chat: number): string => `waiting:${chat}`;
const entriesOf = (chat: number, chunk: number): string => `entries:${chat}:${chunk}`;
const messagesOf = (chat: number, page: number): string => `messages:${chat}:${page}`;

/** Bytes as JSON has them here: an object of this one member, which nothing else that is kept has. */
const BYTES = "b64u";

const written = (_: string, value: unknown): unknown => (value instanceof Uint8Array ? { [BYTES]: encodeBase64url(value) } : value);

/** A kept value with its bytes as bytes again. */
function revived(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(revived);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const text: unknown = Reflect.get(value, BYTES);
  return typeof text === "string" ? decodeBase64url(text) : Object.fromEntries(Object.entries(value).map(([name, each]) => [name, revived(each)]));
}

interface Kept {
  readonly form: number;
  /** The chat it is of; none for what is of all of them. A chat's number could be another's once the list of them was lost, and its words must never be. */
  readonly chat: string | null;
  readonly value: unknown;
}

/** Only this device can have sealed what opens here, so whose it is and in what form is all that is looked at. */
const keptOf =
  (chat: string | null) =>
  (value: unknown): value is Kept =>
    typeof value === "object" && value !== null && Reflect.get(value, "form") === FORM && Reflect.get(value, "chat") === chat;

export class KeptChats {
  #cache: SealedCache | undefined;
  /** Each chat's head as it was last written. */
  readonly #heads = new Map<string, string>();
  #chats: readonly string[];

  constructor(cache: SealedCache) {
    this.#cache = cache;
    this.#chats = this.#read<readonly string[]>(null, CHATS) ?? [];
  }

  /** From here on it reads as empty and takes nothing: the shelf was wiped, or is another account's. */
  close(): void {
    this.#cache = undefined;
    this.#chats = [];
    this.#heads.clear();
  }

  get isOpen(): boolean {
    return this.#cache !== undefined;
  }

  /** The list's rows, as the person's own object gave them. */
  list(): readonly ChatListRow[] {
    return this.#read<readonly ChatListRow[]>(null, LIST) ?? [];
  }

  keepList(rows: readonly ChatListRow[]): boolean {
    return this.#write(null, LIST, rows);
  }

  /** The read places still to be said, by chat. */
  reads(): Readonly<Record<string, ReadPlace>> {
    return this.#read<Readonly<Record<string, ReadPlace>>>(null, READS) ?? {};
  }

  keepReads(reads: Readonly<Record<string, ReadPlace>>): boolean {
    return this.#write(null, READS, reads);
  }

  /** What waits to be sent in a chat, in the order it was written. */
  waiting(chat: string): readonly WaitingMessage[] {
    return this.#of<readonly WaitingMessage[]>(chat, waitingOf) ?? [];
  }

  /** Keeps what waits there now; false when it isn't kept, and then what was there still is. */
  keepWaiting(chat: string, waiting: readonly WaitingMessage[]): boolean {
    if (waiting.length > 0) {
      return this.#keep(chat, waitingOf, waiting);
    }
    this.#cache?.drop(waitingOf(this.#chats.indexOf(chat)));
    return this.isOpen;
  }

  /** The chats where something waits. */
  waitingChats(): readonly string[] {
    return this.#chats.filter((_, at) => this.#cache?.has(waitingOf(at)) === true);
  }

  /** Where one chat lies (./held-chat.ts). */
  place(chat: string): ChatPlace {
    return {
      head: () => this.#of<ChatHead>(chat, headOf),
      keepHead: (head) => this.#keepHead(chat, head),
      messages: (page) => this.#of<readonly HeldMessage[]>(chat, (at) => messagesOf(at, page)),
      keepMessages: (page, messages) => this.#keep(chat, (at) => messagesOf(at, page), messages),
      entries: () => this.#entries(chat),
      addEntries: (held, added) => this.#addEntries(chat, held, added),
    };
  }

  /** Lets go of what was read of a chat, so it is read again from its object as a new device reads it. What waits to be sent there stays. */
  forget(chat: string): void {
    this.#heads.delete(chat);
    const at = this.#chats.indexOf(chat);
    // the head first: without it nothing else of the chat counts
    for (const slot of [headOf(at), ...(this.#cache?.slotsOf(`entries:${at}`) ?? []), ...(this.#cache?.slotsOf(`messages:${at}`) ?? [])]) {
      this.#cache?.drop(slot);
    }
  }

  #keepHead(chat: string, head: ChatHead): boolean {
    const text = JSON.stringify(head, written);
    if (this.#heads.get(chat) === text) {
      return this.isOpen;
    }
    if (!this.#keep(chat, headOf, head)) {
      return false;
    }
    this.#heads.set(chat, text);
    return true;
  }

  #entries(chat: string): readonly Uint8Array[] {
    const entries: Uint8Array[] = [];
    for (let chunk = 0; ; chunk += 1) {
      const kept = this.#chunk(chat, chunk);
      entries.push(...kept);
      if (kept.length < ENTRIES_TOGETHER) {
        return entries;
      }
    }
  }

  #chunk(chat: string, chunk: number): readonly Uint8Array[] {
    return this.#of<readonly Uint8Array[]>(chat, (at) => entriesOf(at, chunk)) ?? [];
  }

  #addEntries(chat: string, held: number, added: readonly Uint8Array[]): boolean {
    const from = Math.floor(held / ENTRIES_TOGETHER);
    const all = [...this.#chunk(chat, from).slice(0, held % ENTRIES_TOGETHER), ...added];
    for (let done = 0; done < all.length; done += ENTRIES_TOGETHER) {
      const chunk = from + done / ENTRIES_TOGETHER;
      if (!this.#keep(chat, (at) => entriesOf(at, chunk), all.slice(done, done + ENTRIES_TOGETHER))) {
        return false;
      }
    }
    return true;
  }

  /** What a chat has in a slot of its own. */
  #of<T>(chat: string, slot: (at: number) => string): T | undefined {
    const at = this.#chats.indexOf(chat);
    return at === -1 ? undefined : this.#read<T>(chat, slot(at));
  }

  #keep(chat: string, slot: (at: number) => string, value: unknown): boolean {
    if (!this.#chats.includes(chat)) {
      const chats = [...this.#chats, chat];
      if (!this.#write(null, CHATS, chats)) {
        return false;
      }
      this.#chats = chats;
    }
    return this.#write(chat, slot(this.#chats.indexOf(chat)), value);
  }

  #read<T>(chat: string | null, slot: string): T | undefined {
    const kept = this.#cache?.read(slot, keptOf(chat));
    return kept === undefined ? undefined : (revived(kept.value) as T);
  }

  #write(chat: string | null, slot: string, value: unknown): boolean {
    const json = JSON.stringify({ form: FORM, chat, value }, written);
    return this.#cache?.writeJson(slot, new TextEncoder().encode(json)) ?? false;
  }
}
