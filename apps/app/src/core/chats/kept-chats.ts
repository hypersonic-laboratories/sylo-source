// What this device keeps of the person's chats: the list's rows, what waits to be sent and to be said as read, and of each chat its log, its messages and
// what was checked of them. All of it lies in slots of one sealed shelf (./chat-shelf.ts), and stays there until it is wiped: nothing is let go for room.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ChatListRow } from "@sylo/protocol/chat";
import type { SealedCache } from "../cache/sealed-cache.ts";
import type { GroupPlace } from "./group-kept.ts";
import type { ChatHead, ChatPlace, EarlyRemoval } from "./held-chat.ts";
import type { HeldMessage } from "./messages.ts";

/** A message as it was signed and sealed, with what its request carries beside it: sent as it is until the chat answers (the chats spec, rule 9). */
export interface SealedMessage {
  readonly card: { readonly rotations: number; readonly n: number };
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly envelope: Uint8Array;
  /** The SHA-256 of the envelope: what the person's next message names as `prev`. */
  readonly hash: Uint8Array;
  readonly alert: Uint8Array;
  readonly set?: Uint8Array;
  /** The newest message this device had when it sealed it: the chat puts it after that. */
  readonly after: number;
  /** In a group, `alert` is the alert's body, and each receiver has a part of it (the chats spec, rule 50). */
  readonly parts?: readonly { readonly account: Uint8Array; readonly part: Uint8Array }[];
  readonly mentions?: readonly Uint8Array[];
}

/**
 * A message of this device's own that this phone's checked chain doesn't hold yet. It goes once: the same request again until the chat answers, and signed
 * again under the same id only where the chat says it stored nothing (rule 9), so it is in the chat once.
 */
export interface WaitingMessage {
  readonly id: Uint8Array;
  readonly words: string;
  readonly reply?: Uint8Array;
  readonly at: number;
  /** The other person's account: what opens the chat to send it where no screen shows it. In a group, the group's name. */
  readonly with: string;
  /** In a group, the accounts it mentions (rule 50). */
  readonly mentions?: readonly Uint8Array[];
  readonly sealed?: SealedMessage;
  /** The chat took it, at this place by its answer. It stays here until the chain this device checked holds it there. */
  readonly taken?: number;
  /** Why it won't go by itself: the chat's word for good, or what this device found that ends the chat. */
  readonly failed?: string;
  /** In a group, how many times it was signed anew after the object stored nothing: past 3 it waits at growing gaps. */
  readonly signs?: number;
}

/** A message of the person's own to take back for everyone, until the chat has the removal (rule 24). */
export interface WaitingRemoval {
  readonly id: Uint8Array;
  readonly with: string;
  /** Signed once, and sent as it is from then on. */
  readonly removal?: Uint8Array;
}

/** How far the person read in a chat, until the list's row has it. */
export interface ReadPlace {
  readonly seq: number;
  readonly count: number;
}

/**
 * How far this device got putting the account's card `number` into every chat of the list (the chats spec, rule 18; ./card-walk.ts): the chats that have
 * it or never can take it, and those that wait for something about them to change, by account, with how they stood and since when.
 */
export interface KeptCardWalk {
  readonly number: { readonly rotations: number; readonly n: number };
  readonly done: readonly string[];
  readonly parked: readonly { readonly with: string; readonly stand: string; readonly at: number }[];
}

/** What this build writes in every slot beside the value: a slot of another form is one this build can't read. */
const FORM = 1;
/** How many log entries lie together: 32 of the longest are 256 KB. */
const ENTRIES_TOGETHER = 32;

const LIST = "list";
const READS = "reads";
/** The account's own line of statements, by which what was read of a chat still counts where nobody can be asked. */
const OWN_LINE = "line";
/** How far the walk for the card owed to the chats got. */
const CARD_WALK = "card";
/** The ids of the chats that have slots, each at the number its slots go by: an envelope names its slot in the clear, and a chat's id says who talks with whom. */
const CHATS = "chats";
const headOf = (chat: number): string => `head:${chat}`;
const waitingOf = (chat: number): string => `waiting:${chat}`;
const removingOf = (chat: number): string => `removing:${chat}`;
const entriesOf = (chat: number, chunk: number): string => `entries:${chat}:${chunk}`;
const messagesOf = (chat: number, page: number): string => `messages:${chat}:${page}`;
const earlyOf = (chat: number, page: number): string => `early:${chat}:${page}`;
/** A group's own: what this device checked of it beside its log, its messages with their senders, and the steps of the person's own still to go (./group-kept.ts). */
const groupHeadOf = (chat: number): string => `group:${chat}`;
const groupMessagesOf = (chat: number, page: number): string => `gmessages:${chat}:${page}`;
const groupStepsOf = (chat: number): string => `gsteps:${chat}`;
/** What of a chat is read again from its object once it is let go of. */
const READ_AGAIN = ["entries", "messages", "early", "gmessages"] as const;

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

  /** The account's own line, whole, as it was last borne out by this device's chain; empty with none. */
  ownLine(): readonly Uint8Array[] {
    return this.#read<readonly Uint8Array[]>(null, OWN_LINE) ?? [];
  }

  keepOwnLine(statements: readonly Uint8Array[]): boolean {
    return this.#write(null, OWN_LINE, statements);
  }

  /** How far the walk for the card owed got; undefined with none, or one that doesn't read. */
  cardWalk(): KeptCardWalk | undefined {
    const kept = this.#read<unknown>(null, CARD_WALK);
    return isCardWalk(kept) ? kept : undefined;
  }

  keepCardWalk(walk: KeptCardWalk): boolean {
    return this.#write(null, CARD_WALK, walk);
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

  /** The removals that wait to go in a chat, in the order they were made. */
  removing(chat: string): readonly WaitingRemoval[] {
    return this.#of<readonly WaitingRemoval[]>(chat, removingOf) ?? [];
  }

  keepRemoving(chat: string, removing: readonly WaitingRemoval[]): boolean {
    if (removing.length > 0) {
      return this.#keep(chat, removingOf, removing);
    }
    this.#cache?.drop(removingOf(this.#chats.indexOf(chat)));
    return this.isOpen;
  }

  /** The chats where a message waits. */
  waitingChats(): readonly string[] {
    return this.#chats.filter((_, at) => this.#cache?.has(waitingOf(at)) === true);
  }

  /** The chats where anything of the person's own waits to go, a removal too, each with the other person's account. */
  owedChats(): readonly { readonly chat: string; readonly with: string }[] {
    return this.#chats.flatMap((chat) => {
      const owed = [...this.waiting(chat), ...this.removing(chat)][0];
      return owed === undefined ? [] : [{ chat, with: owed.with }];
    });
  }

  /** Where one chat lies (./held-chat.ts). */
  place(chat: string): ChatPlace {
    return {
      head: () => this.#of<ChatHead>(chat, headOf),
      keepHead: (head) => this.#keepHead(chat, head),
      messages: (page) => this.#of<readonly HeldMessage[]>(chat, (at) => messagesOf(at, page)),
      keepMessages: (page, messages) => this.#keep(chat, (at) => messagesOf(at, page), messages),
      early: (page) => this.#of<readonly EarlyRemoval[]>(chat, (at) => earlyOf(at, page)) ?? [],
      keepEarly: (page, removals) => this.#keep(chat, (at) => earlyOf(at, page), removals),
      entries: () => this.#entries(chat),
      addEntries: (held, added) => this.#addEntries(chat, held, added),
    };
  }

  /** Where one group lies: its head, its messages and the person's own steps still to go (./group-kept.ts). Its log's entries lie as a chat's do. */
  groupPlace(chat: string): GroupPlace {
    return {
      head: () => this.#of(chat, groupHeadOf),
      keepHead: (head) => this.#keep(chat, groupHeadOf, head),
      messages: (page) => this.#of(chat, (at) => groupMessagesOf(at, page)),
      keepMessages: (page, messages) => this.#keep(chat, (at) => groupMessagesOf(at, page), messages),
      steps: () => this.#of(chat, groupStepsOf) ?? [],
      keepSteps: (steps) => {
        if (steps.length > 0) {
          return this.#keep(chat, groupStepsOf, steps);
        }
        this.#cache?.drop(groupStepsOf(this.#chats.indexOf(chat)));
        return this.isOpen;
      },
      entries: () => this.#entries(chat),
      addEntries: (held, added) => this.#addEntries(chat, held, added),
    };
  }

  /** The groups that have anything kept here, a head or a step still to go. */
  groups(): readonly string[] {
    return this.#chats.filter(
      (chat, at) => chat.startsWith("g.") && (this.#cache?.has(groupHeadOf(at)) === true || this.#cache?.has(groupStepsOf(at)) === true),
    );
  }

  /** Lets go of what was read of a chat, so it is read again from its object as a new device reads it. What waits to be sent there stays. */
  forget(chat: string): void {
    this.#heads.delete(chat);
    const at = this.#chats.indexOf(chat);
    // the head first: without it nothing else of the chat counts
    for (const slot of [headOf(at), groupHeadOf(at), ...READ_AGAIN.flatMap((kind) => this.#cache?.slotsOf(`${kind}:${at}`) ?? [])]) {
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

function isCardWalk(value: unknown): value is KeptCardWalk {
  const member = (of: unknown, name: string): unknown => (typeof of === "object" && of !== null ? Reflect.get(of, name) : undefined);
  const number = member(value, "number");
  const [done, parked] = [member(value, "done"), member(value, "parked")];
  return (
    Number.isSafeInteger(member(number, "rotations")) &&
    Number.isSafeInteger(member(number, "n")) &&
    Array.isArray(done) &&
    done.every((each) => typeof each === "string") &&
    Array.isArray(parked) &&
    parked.every((each) => typeof member(each, "with") === "string" && typeof member(each, "stand") === "string" && Number.isFinite(member(each, "at")))
  );
}
