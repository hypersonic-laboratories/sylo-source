// The person's chats as this device lists them (the chats spec, rules 29, 30 and 37): the rows of their own object, whichever copy of one is newer, and how
// far the person read. While the list is on the screen its socket is open, and the pages are read after it opened, so no change falls between the two.
import type { ChatListRow, ChatSetAsk } from "@sylo/protocol/chat";
import { type ChatListFrameRead, readChatListFrame } from "@sylo/protocol/chat-read";
import { PING_WIRE, PONG_WIRE } from "@sylo/protocol/client/frames";
import type { AppPresence } from "../app-presence.ts";
import type { ChatAnswer, OwnChatCalls } from "./chat-calls.ts";
import { Gaps, Later } from "./gaps.ts";
import type { KeptChats, ReadPlace } from "./kept-chats.ts";
import { LiveSocket, type OpenSocket } from "./live-socket.ts";

export interface ListView {
  /** The chats to show, the one with the newest message first, each with what is unread by what this device knows itself. */
  readonly rows: readonly ChatListRow[];
  /** The ones that aren't shown, in the same way. */
  readonly hidden: readonly ChatListRow[];
  /** The rows were read since the app started; until then they are as this device kept them. */
  readonly isRead: boolean;
}

export interface ChatListInput {
  readonly calls: Pick<OwnChatCalls, "list" | "set" | "live">;
  readonly open: OpenSocket;
  readonly presence: Pick<AppPresence, "isAway" | "isHidden" | "subscribe">;
  readonly kept: Pick<KeptChats, "list" | "keepList" | "reads" | "keepReads">;
  /**
   * The name of the person's chat with an account, undefined for their own and for what is no account. A row is taken only where its chat is the one with
   * the account it names: a row that names another account would show one person's last line and read mark beside another's name.
   */
  readonly chatOf: (account: string) => string | undefined;
  /** Chats are closed where this device asks (rule 4). */
  readonly onClosed: () => void;
}

/** What the object will refuse of a read mark each time it is said. */
const REFUSED_FOR_GOOD: readonly string[] = ["not_found", "invalid_request"];
/** The most pages one read takes: an object keeps at most 10000 rows, 200 a page (the chats spec, rules 29 and 37). One that gives more says nonsense. */
const MOST_PAGES = 60;

const newestRev = (rows: Iterable<ChatListRow>): number => Math.max(0, ...Array.from(rows, ({ rev }) => rev));

export class ChatList {
  readonly #input: ChatListInput;
  readonly #rows = new Map<string, ChatListRow>();
  /** The read marks the object hasn't got yet. */
  #reads: Readonly<Record<string, ReadPlace>> = {};
  readonly #live: LiveSocket<ChatListFrameRead>;
  readonly #listeners = new Set<() => void>();
  #view: ListView = { rows: [], hidden: [], isRead: false };
  #watchers = 0;
  #isStopped: boolean = false;
  readonly #unsubscribe: () => void;

  #isReading: boolean = false;
  #isAgain: boolean = false;
  /** The rows the socket gave while the pages are being read. */
  #meanwhile: ChatListRow[] = [];
  /** The last whole read had nothing as new as what is held. */
  #isLower: boolean = false;
  readonly #gaps = new Gaps();
  readonly #next = new Later();

  #isSaying: boolean = false;
  readonly #sayGaps = new Gaps();
  readonly #sayNext = new Later();

  constructor(input: ChatListInput) {
    this.#input = input;
    for (const row of attempt(() => input.kept.list()) ?? []) {
      this.#put(row);
    }
    this.#reads = attempt(() => input.kept.reads()) ?? {};
    this.#live = new LiveSocket({
      ask: () => input.calls.live(),
      open: input.open,
      presence: input.presence,
      ping: PING_WIRE,
      pong: PONG_WIRE,
      read: readChatListFrame,
      onOpen: () => this.read(),
      onFrame: ({ type: _, ...row }) => this.#heard(row),
      onDown: (why, code) => this.#down(why, code),
    });
    this.#show();
    this.#unsubscribe = input.presence.subscribe(() => this.#look());
    this.#look();
  }

  get view(): ListView {
    return this.#view;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The list is on the screen, until what this gives is called. */
  watch(): () => void {
    this.#watchers += 1;
    this.#live.start();
    let isWatching = true;
    return () => {
      if (isWatching) {
        isWatching = false;
        this.#watchers -= 1;
        if (this.#watchers === 0) {
          this.#live.stop();
        }
      }
    };
  }

  stop(): void {
    this.#isStopped = true;
    this.#unsubscribe();
    this.#live.stop();
    this.#next.cancel();
    this.#sayNext.cancel();
    this.#listeners.clear();
  }

  row(chat: string): ChatListRow | undefined {
    return this.#rows.get(chat);
  }

  /** Every row held, shown or hidden, with a message or none yet: each chat the person's own object lists, removed contacts' among them (rule 29). */
  get all(): readonly ChatListRow[] {
    return [...this.#rows.values()];
  }

  /** Changes a chat's row for all of the person's devices: shown or not, and muted or not. */
  async change(change: Extract<ChatSetAsk, { muted: boolean } | { hidden: boolean }>): Promise<ChatAnswer<undefined>> {
    const answer = await this.#input.calls.set(change);
    if (!answer.ok) {
      this.#mayBeClosed(answer.code);
      return answer;
    }
    this.#heard(answer.value);
    return { ok: true, value: undefined };
  }

  /** The person read a chat up to `seq`, where the other person's newest message has `count`. The mark only moves up, and is said until the object has it. */
  markRead(chat: string, place: ReadPlace): void {
    if (this.#isStopped || place.seq <= Math.max(this.#rows.get(chat)?.read ?? 0, this.#reads[chat]?.seq ?? 0)) {
      return;
    }
    this.#keepReads({ ...this.#reads, [chat]: place });
    this.#show();
    void this.#say();
  }

  /** Reads the rows anew, once more when that is asked for while they are being read. */
  read(): void {
    if (this.#isReading) {
      this.#isAgain = true;
    } else if (!this.#isStopped) {
      void this.#readRows();
    }
  }

  /** The app came to the front: what changed meanwhile is read, by the socket's opening where there is one. */
  #look(): void {
    if (this.#isAway()) {
      this.#next.cancel();
      this.#sayNext.cancel();
      return;
    }
    if (this.#watchers === 0) {
      this.read();
    }
    void this.#say();
  }

  async #readRows(): Promise<void> {
    this.#isReading = true;
    this.#next.cancel();
    do {
      this.#isAgain = false;
      this.#meanwhile = [];
      const newest = newestRev(this.#rows.values());
      const read = await this.#pages();
      if (this.#isStopped) {
        return;
      }
      if (read.ok) {
        this.#gaps.reset();
        this.#take(read.value, newest);
      } else {
        this.#isReading = false;
        this.#mayBeClosed(read.code);
        this.#again(read.waitMs);
        return;
      }
    } while (this.#isAgain);
    this.#isReading = false;
  }

  async #pages(): Promise<ChatAnswer<readonly ChatListRow[]>> {
    const rows: ChatListRow[] = [];
    let after: string | undefined;
    for (let pages = 1; pages <= MOST_PAGES; pages += 1) {
      const page = await this.#input.calls.list(after);
      if (!page.ok) {
        return page;
      }
      rows.push(...page.value.chats);
      after = page.value.next;
      if (after === undefined) {
        return { ok: true, value: rows };
      }
      if (page.value.chats.length === 0 || this.#isStopped) {
        return { ok: false, code: "network" };
      }
    }
    return { ok: false, code: "network" };
  }

  /**
   * Takes a whole read. An object put back to an earlier day counts its changes from there again, and gives nothing as new as what is held here: after two
   * such reads in a row its rows stand as they are. Once may be a row that changed, and moved up, between two pages.
   */
  #take(read: readonly ChatListRow[], newest: number): void {
    const isLower = newestRev([...read, ...this.#meanwhile]) < newest;
    if (isLower && this.#isLower) {
      this.#rows.clear();
    }
    this.#isAgain ||= isLower && !this.#isLower;
    this.#isLower = isLower && !this.#isLower;
    for (const row of [...read, ...this.#meanwhile]) {
      this.#put(row);
    }
    this.#view = { ...this.#view, isRead: true };
    this.#keep();
  }

  #heard(row: ChatListRow): void {
    if (this.#isStopped) {
      return;
    }
    if (this.#isReading) {
      this.#meanwhile.push(row);
    }
    if (this.#put(row)) {
      this.#keep();
    }
  }

  /** Takes a row that is newer than the one held of its chat. One per chat, so one per account, and none that names another account than its chat's. */
  #put(row: ChatListRow): boolean {
    if (this.#input.chatOf(row.with) !== row.chat) {
      return false;
    }
    const isNewer = row.rev > (this.#rows.get(row.chat)?.rev ?? -1);
    if (isNewer) {
      this.#rows.set(row.chat, row);
    }
    return isNewer;
  }

  #isAway(): boolean {
    return this.#input.presence.isAway() || this.#input.presence.isHidden();
  }

  #again(waitMs?: number): void {
    if (!this.#isAway()) {
      this.#next.in(this.#gaps.next(waitMs), () => this.read());
    }
  }

  /**
   * The socket is down. One that doesn't open at all, as behind a network that takes no socket, leaves the pages to be read while the list is on the screen:
   * once at each of the socket's own growing gaps, unless a read is under way or set for later.
   */
  #down(why: "refused" | "ended" | "closed", code: string | undefined): void {
    this.#mayBeClosed(code);
    if (why === "refused" && this.#watchers > 0 && !this.#isReading && !this.#next.isSet && !this.#isAway()) {
      this.read();
    }
  }

  /** Says each read mark the object hasn't got, one at a time. */
  async #say(): Promise<void> {
    if (this.#isSaying || this.#isStopped) {
      return;
    }
    this.#isSaying = true;
    this.#sayNext.cancel();
    for (;;) {
      const [mark] = Object.entries(this.#reads);
      if (mark === undefined) {
        break;
      }
      const [chat, { seq, count }] = mark;
      const answer = await this.#input.calls.set({ chat, read: seq, count });
      if (this.#isStopped) {
        return;
      }
      if (!(answer.ok || REFUSED_FOR_GOOD.includes(answer.code))) {
        this.#mayBeClosed(answer.code);
        this.#sayLater(answer.waitMs);
        break;
      }
      this.#sayGaps.reset();
      if (this.#reads[chat]?.seq === seq) {
        const { [chat]: _, ...left } = this.#reads;
        this.#keepReads(left);
      }
      if (answer.ok) {
        this.#heard(answer.value);
      }
      this.#show();
    }
    this.#isSaying = false;
  }

  /** Says the marks again later, while the app is in front: one that comes back says them then. */
  #sayLater(waitMs?: number): void {
    if (!this.#isAway()) {
      this.#sayNext.in(this.#sayGaps.next(waitMs), () => void this.#say());
    }
  }

  #mayBeClosed(code: string | undefined): void {
    if (code === "not_available" && !this.#isStopped) {
      this.#input.onClosed();
    }
  }

  #keepReads(reads: Readonly<Record<string, ReadPlace>>): void {
    this.#reads = reads;
    void attempt(() => this.#input.kept.keepReads(reads));
  }

  #keep(): void {
    void attempt(() => this.#input.kept.keepList([...this.#rows.values()]));
    this.#show();
  }

  #show(): void {
    const at = ({ newest }: ChatListRow): number => newest?.at ?? 0;
    const all = [...this.#rows.values()]
      .filter(({ newest }) => newest !== null)
      .map((row) => ((this.#reads[row.chat]?.seq ?? 0) >= (row.newest?.seq ?? 0) ? { ...row, unread: 0 } : row))
      .sort((one, two) => at(two) - at(one));
    this.#view = { ...this.#view, rows: all.filter(({ hidden }) => !hidden), hidden: all.filter(({ hidden }) => hidden) };
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

/** What isn't kept, or can't be read now, is held in memory for this run: the object has the rows, and a mark is said again when the chat is read again. */
function attempt<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return;
  }
}
