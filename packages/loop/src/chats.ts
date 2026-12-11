// The person's chats: one `ChatTurns` per chat, each running its own turn, and the router that hands every call to the chat it is about. No chat waits on
// another: a turn that hangs in one holds nothing of any other. What the chats share is built once here (`TurnsShared`) and handed to each.
import type { CheckpointStore } from "./store.ts";
import { ChatTurns, type DriveSlice, type TurnsHost, type TurnsOptions, TurnsShared } from "./turns.ts";

/** The keys one chat keeps for itself: a side chat's are `<key>:<thread>`, the main chat's the bare key (so its saved state needs no move). Others pass through. */
export const CHAT_KEYS: readonly string[] = ["front-turn", "held-messages", "intake", "wait-told", "still-told"];

/** `FRONT_TURN_KEY`, spelled here because `turns.ts` and this module import each other and may read none of each other's values as they load. */
const FRONT_TURN_KEY = "front-turn";

/** The side chats that have a saved turn, as a JSON list of thread ids (`CheckpointStore` has no list of its own). */
export const CHAT_TURNS_KEY = "chat-turns";

/** Where the code before the chats set aside turns that gave way to another chat's message: each is refiled under its chat, once. */
const PARKED_BEFORE_CHATS_KEY = "front-turns-parked";

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

/** A stored JSON list; none, or one that does not parse, is empty. */
function listOf(stored: Uint8Array | undefined): readonly unknown[] {
  if (stored === undefined) {
    return [];
  }
  try {
    const list: unknown = JSON.parse(new TextDecoder().decode(stored));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** What a chat's own host can ask of its chat: the accessors a host made for one chat reads. */
export interface ChatView {
  thread(): string | undefined;
  current(): string | undefined;
  answering(): number | undefined;
  placing(): number | undefined;
  reading(): readonly number[];
  windowed(): { readonly from: number; readonly to: number } | undefined;
}

/** A chat's turn a restart left saved. */
export interface SavedTurn {
  readonly thread: string | undefined;
  readonly turnId?: string;
  readonly quiet: boolean;
}

/** The side chats that have a saved turn, edited one after the other. */
export class ChatIndex {
  readonly #store: CheckpointStore;
  #read: Promise<Set<string>> | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(store: CheckpointStore) {
    this.#store = store;
  }

  async list(): Promise<readonly string[]> {
    return [...(await this.#load())];
  }

  async add(thread: string): Promise<void> {
    await this.#edit((threads) => threads.add(thread));
  }

  async remove(thread: string): Promise<void> {
    await this.#edit((threads) => threads.delete(thread));
  }

  #load(): Promise<Set<string>> {
    this.#read ??= (async () => {
      const stored = await this.#store.get(CHAT_TURNS_KEY);
      return new Set(listOf(stored).filter((each): each is string => typeof each === "string"));
    })().catch((error: unknown) => {
      this.#read = undefined;
      throw error;
    });
    return this.#read;
  }

  #edit(change: (threads: Set<string>) => unknown): Promise<void> {
    const done = this.#queue.then(async () => {
      const threads = await this.#load();
      const before = [...threads];
      change(threads);
      if (threads.size === before.length) {
        return;
      }
      try {
        if (threads.size === 0) {
          await this.#store.delete(CHAT_TURNS_KEY);
        } else {
          await this.#store.put(CHAT_TURNS_KEY, encode([...threads]));
        }
      } catch (error) {
        // The set answers for what the store holds: a write that failed leaves it as it was, so the next add writes again.
        threads.clear();
        for (const thread of before) {
          threads.add(thread);
        }
        throw error;
      }
    });
    this.#queue = done.catch(() => undefined);
    return done;
  }
}

/** The checkpoints of one side chat: `CHAT_KEYS` are renamed to its own, the rest pass through, and the index follows the chat's saved turn. */
function chatCheckpoints(store: CheckpointStore, thread: string, index: ChatIndex): CheckpointStore {
  const own = (key: string): string => (CHAT_KEYS.includes(key) ? `${key}:${thread}` : key);
  return {
    put: async (key, checkpoint) => {
      if (key === FRONT_TURN_KEY) {
        await index.add(thread);
      }
      await store.put(own(key), checkpoint);
    },
    get: (key) => store.get(own(key)),
    delete: async (key) => {
      await store.delete(own(key));
      if (key === FRONT_TURN_KEY) {
        await index.remove(thread);
      }
    },
  };
}

/** `host` with its checkpoints replaced: every other member is the host's own. */
function withCheckpoints<C>(host: TurnsHost<C>, checkpoints: CheckpointStore): TurnsHost<C> {
  return new Proxy(Object.create(host) as TurnsHost<C>, {
    get: (_, key) => (key === "checkpoints" ? checkpoints : Reflect.get(host, key, host)),
  });
}

/**
 * The person's turns: each chat runs its own, and a call goes to the chat it is about. There is no "the turn" here: a caller asks the chat it means (`in`, `of`).
 */
export class Turns<C> {
  readonly #host: (chat: ChatView) => TurnsHost<C>;
  readonly #options: TurnsOptions;
  readonly #chats = new Map<string, ChatTurns<C>>();
  readonly #shared: TurnsShared;
  readonly #index: ChatIndex;
  readonly #store: CheckpointStore;
  readonly #base: TurnsHost<C>;
  #migrated: Promise<void> | undefined;

  constructor(host: TurnsHost<C> | ((chat: ChatView) => TurnsHost<C>), options: TurnsOptions = {}) {
    this.#host = typeof host === "function" ? host : () => host;
    this.#options = options;
    // The main chat's host is every chat's source of what the person has: its checkpoints, transcript and queue are the one set.
    const main = this.#host(this.#viewOf(undefined));
    this.#base = main;
    this.#store = main.checkpoints;
    this.#shared = new TurnsShared(main, options);
    this.#index = new ChatIndex(this.#store);
    this.#chats.set(keyOf(undefined), this.#make(undefined, main));
  }

  /** What the chat of `thread` can tell the host that is made for it. */
  #viewOf(thread: string | undefined): ChatView {
    return {
      thread: () => thread,
      current: () => this.#chats.get(keyOf(thread))?.current(),
      answering: () => this.#chats.get(keyOf(thread))?.answering(),
      placing: () => this.#chats.get(keyOf(thread))?.placing(),
      reading: () => this.#chats.get(keyOf(thread))?.reading() ?? [],
      windowed: () => this.#chats.get(keyOf(thread))?.windowed(),
    };
  }

  #make(thread: string | undefined, host: TurnsHost<C>): ChatTurns<C> {
    const own = thread === undefined ? host : withCheckpoints(host, chatCheckpoints(this.#store, thread, this.#index));
    return new ChatTurns(own, this.#options, thread, this.#shared);
  }

  /** The chat of `thread`, made if it is the first call about it. */
  #chat(thread: string | undefined): ChatTurns<C> {
    const key = keyOf(thread);
    let chat = this.#chats.get(key);
    if (chat === undefined) {
      chat = this.#make(thread, this.#host(this.#viewOf(thread)));
      this.#chats.set(key, chat);
    }
    return chat;
  }

  /** The chat whose turn is, or lately was, `turnId`. */
  of(turnId: string): ChatTurns<C> | undefined {
    return [...this.#chats.values()].find((chat) => chat.holds(turnId));
  }

  /** The chat of `thread` (the main chat when absent). */
  in(thread: string | undefined): ChatTurns<C> {
    return this.#chat(thread);
  }

  /** The host stored and acknowledged one of the person's messages: its chat takes it. Returns at once. */
  admit(message: Parameters<ChatTurns<C>["admit"]>[0]): void {
    this.#chat(message.thread).admit(message);
  }

  /** The host let a greeting start: the main chat's. */
  greet(): void {
    this.#chat(undefined).greet();
  }

  /** The person is typing: every chat's open batch waits for the rest of what they're writing (the frame names no chat). */
  typing(): void {
    for (const chat of this.#chats.values()) {
      chat.typing();
    }
  }

  /** Something may be waiting in a queue: every chat looks at its own. */
  route(): void {
    for (const chat of this.#chats.values()) {
      chat.route();
    }
  }

  /** A reaction on a message: the chat of that message keeps it waiting for a turn. Returns at once. */
  reacted(reaction: Parameters<ChatTurns<C>["reacted"]>[0]): void {
    this.#base.transcript
      .bySeqs([reaction.seq])
      .then(([message]) => this.#chat(message?.thread).reacted(reaction))
      .catch((error: unknown) => this.#base.failed?.(error));
  }

  /** The chats with a turn running now. */
  running(): readonly ChatTurns<C>[] {
    return [...this.#chats.values()].filter((chat) => chat.current() !== undefined);
  }

  /** Stops the turn of the chat of `thread`, if the person has one: a thread this has not met makes no chat. */
  stopIn(thread: string | undefined): void {
    this.#chats.get(keyOf(thread))?.stop();
  }

  /** Stops every chat's turn: what a stop that names no chat means. */
  stop(): void {
    for (const chat of this.#chats.values()) {
      chat.stop();
    }
  }

  /** Whether a question about the last reply of a turn that has ended is out, in any chat. */
  get checking(): boolean {
    return [...this.#chats.values()].some((chat) => chat.checking);
  }

  /** A task ended and its reply is in its chat: every chat's running turn reads where its own chat's tasks stand now. */
  tasksMoved(): void {
    for (const chat of this.#chats.values()) {
      chat.tasksMoved();
    }
  }

  /** Whether the turn of any chat is reading a task's result or an approval's outcome. */
  tellingResult(): boolean {
    return [...this.#chats.values()].some((chat) => chat.tellingResult());
  }

  /** The host does not start turns now: each chat with a message waiting says so. */
  declined(cause: Parameters<ChatTurns<C>["declined"]>[0]): void {
    // A chat nothing has named yet since the wake (a message queued before it) is made first, so it is told too.
    this.#know()
      .then(() => {
        for (const chat of this.#chats.values()) {
          chat.declined(cause);
        }
      })
      .catch((error: unknown) => this.#base.failed?.(error));
  }

  /** Settles once the records being judged are decided, in every chat. */
  async judged(): Promise<void> {
    await Promise.all([...this.#chats.values()].map((chat) => chat.judged()));
  }

  /** Settles once the summary being made is done: one at a time for the person. */
  compacted(): Promise<void> {
    return this.#chat(undefined).compacted();
  }

  forgetKept(thread: string | undefined): Promise<void> {
    return this.#chat(thread).forgetKept(thread);
  }

  forgetMessage(thread: string | undefined, seq: number): Promise<void> {
    return this.#chat(thread).forgetMessage(thread, seq);
  }

  keepCard(card: Parameters<ChatTurns<C>["keepCard"]>[0]): void {
    this.#chat(card.thread).keepCard(card);
  }

  jobEnded(...args: Parameters<ChatTurns<C>["jobEnded"]>): void {
    this.#chat(args[1]).jobEnded(...args);
  }

  jobLost(...args: Parameters<ChatTurns<C>["jobLost"]>): void {
    this.#chat(args[1]).jobLost(...args);
  }

  /** What a restart left to carry on over every chat: each chat's saved turn (`turns`), `turnId` the first's, `quiet` when every one is, and whether anything waits. */
  async unfinished(): Promise<{
    readonly turn: boolean;
    readonly turnId?: string;
    readonly quiet?: true;
    readonly queued: boolean;
    readonly turns: readonly SavedTurn[];
  }> {
    await this.#migrate();
    await this.#know();
    const each = await Promise.all(
      [...this.#chats.entries()].map(async ([key, chat]) => ({ thread: key === "" ? undefined : key, ...(await chat.unfinished()) })),
    );
    const saved = each.filter((one) => one.turn);
    const turnId = saved.find((one) => one.turnId !== undefined)?.turnId;
    return {
      turn: saved.length > 0,
      ...(turnId === undefined ? {} : { turnId }),
      ...(saved.length > 0 && saved.every((one) => one.quiet === true) ? { quiet: true as const } : {}),
      queued: each.some((one) => one.queued),
      turns: saved.map((one) => ({ thread: one.thread, ...(one.turnId === undefined ? {} : { turnId: one.turnId }), quiet: one.quiet === true })),
    };
  }

  /**
   * Every chat with something to do drives on its own, so one that hangs holds no other; a chat already driving returns its own drive. A chat first known
   * while these run is driven after they settle, so the host drives again at its due time.
   */
  async drive(slice: DriveSlice): Promise<void> {
    await this.#migrate();
    const driven = new Set<ChatTurns<C>>();
    const failures: unknown[] = [];
    for (;;) {
      await this.#know();
      const next = [...this.#chats.values()].filter((chat) => !driven.has(chat));
      if (next.length === 0) {
        break;
      }
      for (const chat of next) {
        driven.add(chat);
      }
      for (const result of await Promise.allSettled(next.map((chat) => chat.drive(slice)))) {
        if (result.status === "rejected") {
          failures.push(result.reason);
        }
      }
    }
    for (const failure of failures.slice(1)) {
      this.#base.failed?.(failure);
    }
    if (failures.length > 0) {
      throw failures[0];
    }
  }

  /** Makes the chats that have something waiting or saved, which no call has named yet: after a restart no chat is made until one is needed. */
  async #know(): Promise<void> {
    for (const thread of await this.#index.list()) {
      this.#chat(thread);
    }
    const host = this.#base;
    for (const message of await host.queue.pending()) {
      this.#chat(message.thread);
    }
    for (const outcome of (await host.outcomes?.pending()) ?? []) {
      this.#chat(outcome.thread);
    }
    for (const outcome of this.#shared.late.pending(host.now())) {
      this.#chat(outcome.thread);
    }
    const reactions = (await host.reactionInbox?.waiting()) ?? [];
    if (reactions.length > 0) {
      for (const message of await host.transcript.bySeqs(reactions.map((reaction) => reaction.seq))) {
        this.#chat(message.thread);
      }
    }
  }

  /** Files a saved turn under its chat's key (the new key first), unless that chat already has one: its messages are still queued and start again. */
  async #refile(thread: string | undefined, stored: Uint8Array): Promise<void> {
    const checkpoints = thread === undefined ? this.#store : chatCheckpoints(this.#store, thread, this.#index);
    if ((await checkpoints.get(FRONT_TURN_KEY)) === undefined) {
      await checkpoints.put(FRONT_TURN_KEY, stored);
    }
    this.#chat(thread);
  }

  /**
   * Once per wake, files turns saved before chats had keys (under the bare key, or in `front-turns-parked`) under their chats, new key first; a chat that already
   * has one keeps it and the other is dropped (its messages are still queued).
   */
  #migrate(): Promise<void> {
    this.#migrated ??= (async () => {
      const main = this.#chat(undefined);
      const front = await this.#store.get(FRONT_TURN_KEY);
      if (front !== undefined) {
        const thread = await main.savedThread(front);
        if (thread !== undefined) {
          await this.#refile(thread, front);
          await this.#store.delete(FRONT_TURN_KEY);
        }
      }
      const stored = await this.#store.get(PARKED_BEFORE_CHATS_KEY);
      if (stored === undefined) {
        return;
      }
      for (const bytes of listOf(stored).filter(Array.isArray)) {
        const turn = Uint8Array.from(bytes as number[]);
        await this.#refile(await main.savedThread(turn), turn);
      }
      await this.#store.delete(PARKED_BEFORE_CHATS_KEY);
    })().catch((error: unknown) => {
      this.#migrated = undefined;
      throw error;
    });
    return this.#migrated;
  }

  // The calls that name a turn go to the chat of that turn.

  chat(turnId: string): ReturnType<ChatTurns<C>["chat"]> {
    return (this.of(turnId) ?? this.#chat(undefined)).chat(turnId);
  }

  ownersTurn(turnId: string): boolean {
    return this.of(turnId)?.ownersTurn(turnId) ?? false;
  }

  overSlack(turnId: string): boolean {
    return this.of(turnId)?.overSlack(turnId) ?? false;
  }

  claimedFollowUp(turnId: string): boolean {
    return this.of(turnId)?.claimedFollowUp(turnId) ?? false;
  }

  followedAt(turnId: string): number | undefined {
    return this.of(turnId)?.followedAt(turnId);
  }

  followed(turnId: string): ReturnType<ChatTurns<C>["followed"]> {
    return this.of(turnId)?.followed(turnId) ?? Promise.resolve(undefined);
  }

  followedOwn(turnId: string): readonly number[] {
    return this.of(turnId)?.followedOwn(turnId) ?? [];
  }

  followsOwnersTurn(turnId: string): boolean {
    return this.of(turnId)?.followsOwnersTurn(turnId) ?? false;
  }

  followedSaid(turnId: string): ReturnType<ChatTurns<C>["followedSaid"]> {
    return this.of(turnId)?.followedSaid(turnId) ?? Promise.resolve(undefined);
  }

  followedTurn(turnId: string): string | undefined {
    return this.of(turnId)?.followedTurn(turnId);
  }

  intake(turnId: string): ReturnType<ChatTurns<C>["intake"]> {
    return this.of(turnId)?.intake(turnId);
  }

  planDone(turnId: string): string | undefined {
    return this.of(turnId)?.planDone(turnId);
  }

  barOf(turnId: string): readonly string[] {
    return this.of(turnId)?.barOf(turnId) ?? [];
  }

  said(turnId: string): ReturnType<ChatTurns<C>["said"]> {
    return this.of(turnId)?.said(turnId) ?? Promise.resolve(undefined);
  }

  heardWithSeqs(turnId: string): ReturnType<ChatTurns<C>["heardWithSeqs"]> {
    return this.of(turnId)?.heardWithSeqs(turnId) ?? Promise.resolve([]);
  }

  linksWanted(turnId: string): boolean {
    return this.of(turnId)?.linksWanted(turnId) ?? false;
  }

  openerOf(turnId: string, thread: string | undefined): string | undefined {
    return this.of(turnId)?.openerOf(turnId, thread);
  }

  /** What each chat that streams a message is streaming, for a connection's sync. */
  streaming(): readonly NonNullable<ReturnType<ChatTurns<C>["streaming"]>>[] {
    return [...this.#chats.values()].flatMap((chat) => chat.streaming() ?? []);
  }
}

/** The key a chat is held under: the main chat has no thread. */
function keyOf(thread: string | undefined): string {
  return thread ?? "";
}
