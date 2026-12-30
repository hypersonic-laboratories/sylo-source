// The person's list of chats on one device, against their own object as the chats spec has it (rules 29, 30 and 37) and as a busy one is: pages that come late,
// rows that change between two of them, frames given twice or out of order, a socket that ends, and an object put back to an earlier day.
import type { ChatListRow, ChatSetAsk } from "@sylo/protocol/chat";
import { PING_WIRE, PONG_WIRE } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatAnswer, OwnChatCalls, SocketAsk } from "./chat-calls.ts";
import { ChatList } from "./chat-list.ts";
import { Presence } from "./test-phone.ts";
import { FakeSocket } from "./test-server.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";

const MINUTE = 60_000;
const DOWN = { ok: false, code: "network" } as const;
/** The person's chat with an account, as the object names it: the chat `a` is with `with-a`, and there is none with anybody else. */
const chatOf = (account: string): string | undefined => (account.startsWith("with-") ? account.slice("with-".length) : undefined);

/** A person's own object: its rows, newest first and a few to a page, and the list's sockets. */
class OwnObject implements Pick<OwnChatCalls, "list" | "set" | "live"> {
  rows: ChatListRow[] = [];
  rev = 0;
  page = 2;
  readonly asked: string[] = [];
  readonly sockets: FakeSocket[] = [];
  /** Stands in for the answer to what a test names. */
  answer: ((what: string) => { readonly ok: false; readonly code: string; readonly waitMs?: number } | undefined) | undefined;
  /** Held back until it is called: the next answer that begins with this name. */
  #held: { readonly what: string; readonly until: Promise<void> } | undefined;

  hold(what: string): () => void {
    let give = (): void => undefined;
    this.#held = {
      what,
      until: new Promise<void>((resolve) => {
        give = resolve;
      }),
    };
    return give;
  }

  /** A row as it is after `change`, told to the sockets unless `isTold` is false. */
  put(chat: string, change: Partial<ChatListRow> = {}, isTold = true): ChatListRow {
    this.rev += 1;
    const was = this.rows.find((each) => each.chat === chat) ?? {
      ...{ chat, with: `with-${chat}`, newest: null, read: 0, unread: 0, muted: false, hidden: false, gone: false, spans: [], rev: 0 },
    };
    const row: ChatListRow = { ...was, ...change, rev: this.rev };
    this.rows = [...this.rows.filter((each) => each.chat !== chat), row].sort((one, two) => (two.newest?.at ?? 0) - (one.newest?.at ?? 0));
    if (isTold) {
      this.tell(row);
    }
    return row;
  }

  /** The other person's message `seq` in `chat`, at the minute of the same number. */
  says(chat: string, seq: number, at = seq, isTold = true): ChatListRow {
    const was = this.rows.find((each) => each.chat === chat);
    return this.put(chat, { newest: { seq, at, mine: false }, unread: seq - (was?.read ?? 0) }, isTold);
  }

  tell(row: ChatListRow): void {
    for (const socket of this.sockets) {
      socket.gives(JSON.stringify({ type: "row", ...row }));
    }
  }

  async #given<T>(what: string, value: () => T): Promise<ChatAnswer<T>> {
    this.asked.push(what);
    const answer: ChatAnswer<T> = this.answer?.(what) ?? { ok: true, value: value() };
    if (this.#held !== undefined && what.startsWith(this.#held.what)) {
      const { until } = this.#held;
      this.#held = undefined;
      await until;
    }
    return answer;
  }

  list(after?: string): ReturnType<OwnChatCalls["list"]> {
    return this.#given(after === undefined ? "list" : `list ${after}`, () => {
      const from = after === undefined ? 0 : Number(after);
      const isMore = this.rows.length > from + this.page;
      return { chats: this.rows.slice(from, from + this.page).map((row) => ({ ...row, spans: [] })), ...(isMore ? { next: String(from + this.page) } : {}) };
    });
  }

  set({ chat, ...change }: ChatSetAsk): Promise<ChatAnswer<ChatListRow>> {
    return this.#given(`set ${chat} ${JSON.stringify(change)}`, () => {
      const { read, muted, hidden } = change as { readonly read?: number; readonly muted?: boolean; readonly hidden?: boolean };
      const was = this.rows.find((each) => each.chat === chat);
      const marked = Math.max(read ?? 0, was?.read ?? 0);
      return this.put(chat, {
        ...(read === undefined ? {} : { read: marked, unread: Math.max(0, (was?.newest?.seq ?? 0) - marked) }),
        ...(muted === undefined ? {} : { muted }),
        ...(hidden === undefined ? {} : { hidden }),
      });
    });
  }

  live(): Promise<ChatAnswer<SocketAsk>> {
    return this.#given("live", () => ({ url: "wss://edge.example.com/chats/me/live", headers: {} }));
  }

  readonly open = (): FakeSocket => {
    const socket = new FakeSocket("list", undefined, (from, data) => (data === PING_WIRE ? from.gives(PONG_WIRE) : undefined));
    this.sockets.push(socket);
    void Promise.resolve().then(() => socket.readyState === 0 && socket.opens());
    return socket;
  };
}

describe("the list of chats", () => {
  const live: ChatList[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
  });
  afterEach(() => {
    for (const list of live.splice(0)) {
      list.stop();
    }
    vi.useRealTimers();
  });

  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };
  /** An object with a chat for each name, the last one with the newest message. */
  const objectWith = (...chats: readonly string[]): OwnObject => {
    const own = new OwnObject();
    for (const [at, chat] of chats.entries()) {
      own.says(chat, 1, at + 1);
    }
    return own;
  };
  const listOn = (own: OwnObject, { shelf = new MemoryShelf(), presence = new Presence() } = {}) => {
    const onClosed = vi.fn();
    const kept = storeOn(shelf);
    const list = new ChatList({ calls: own, open: own.open, presence, kept, onClosed, chatOf });
    live.push(list);
    const shown = (): readonly string[] => list.view.rows.map(({ chat, unread }) => `${chat} ${unread}`);
    return { list, shelf, presence, kept, shown, onClosed };
  };

  test("is every page of it, the newest message first, with the chats that are hidden or have no message left out", async () => {
    const own = objectWith("a", "b", "c", "d", "e");
    own.put("b", { hidden: true });
    own.put("new");
    const { list, shown } = listOn(own);
    expect(list.view).toEqual({ rows: [], hidden: [], isRead: false });
    await pass();
    expect(shown()).toEqual(["e 1", "d 1", "c 1", "a 1"]);
    expect(list.view.isRead).toBe(true);
    expect(list.view.hidden).toEqual([expect.objectContaining({ chat: "b", hidden: true })]);
    expect(list.row("b")).toMatchObject({ hidden: true });
    expect(own.asked).toEqual(["list", "list 2", "list 4"]);
    // nothing is asked again by itself, and no socket opens while nobody looks
    await pass(10 * MINUTE);
    expect(own.asked).toHaveLength(3);
  });

  test("is there as this phone kept it before anything answered, and with nobody to ask", async () => {
    const own = objectWith("a", "b");
    const first = listOn(own);
    await pass();
    first.list.stop();
    own.answer = () => DOWN;
    const { list, shown } = listOn(own, { shelf: first.shelf });
    expect(shown()).toEqual(["b 1", "a 1"]);
    await pass(MINUTE);
    expect([shown(), list.view.isRead]).toEqual([["b 1", "a 1"], false]);
    own.answer = undefined;
    await pass(MINUTE);
    expect(list.view.isRead).toBe(true);
  });

  test("opens its socket first while somebody looks, reads the pages once it is open, and closes it after the last one", async () => {
    const own = objectWith("a");
    const { list, shown } = listOn(own);
    await pass();
    own.asked.splice(0);
    const [one, two] = [list.watch(), list.watch()];
    await pass();
    expect(own.asked).toEqual(["live", "list"]);
    own.says("b", 1, 9);
    expect(shown()).toEqual(["b 1", "a 1"]);
    one();
    one();
    expect(own.sockets.at(-1)?.isOpen).toBe(true);
    two();
    expect(own.sockets.at(-1)?.isOpen).toBe(false);
    expect(own.sockets).toHaveLength(1);
  });

  test("takes no row that names another account than its chat's, nor one of the person's own, and keeps one row for each account", async () => {
    const own = objectWith("a", "b");
    // Bob's name beside the chat with somebody else, and a chat that names the person themselves
    own.put("c", { with: "with-a", newest: { seq: 4, at: 40, mine: false }, unread: 4 });
    own.put("d", { with: "me", newest: { seq: 5, at: 50, mine: false }, unread: 5 });
    const { list, shown, kept, shelf } = listOn(own);
    list.watch();
    await pass();
    expect(shown()).toEqual(["b 1", "a 1"]);
    expect(list.view.rows.map((row) => row.with)).toEqual(["with-b", "with-a"]);
    expect([list.row("c"), list.row("d")]).toEqual([undefined, undefined]);
    // nor from the socket, where a copy that names another account takes nothing from the row held
    own.put("a", { with: "with-b", newest: { seq: 9, at: 90, mine: false }, unread: 9 });
    own.put("e", { with: "with-b" });
    expect(shown()).toEqual(["b 1", "a 1"]);
    expect(list.view.hidden).toEqual([]);
    // and none is kept, nor taken from the store
    expect(kept.list().map(({ chat }) => chat)).toEqual(expect.arrayContaining(["a", "b"]));
    expect(kept.list()).toHaveLength(2);
    list.stop();
    await kept.keepList([...kept.list(), { ...(own.rows.find(({ chat }) => chat === "c") as ChatListRow) }]);
    own.answer = () => DOWN;
    expect(listOn(own, { shelf }).shown()).toEqual(["b 1", "a 1"]);
  });

  test("keeps the newer of two copies of a row, whichever comes last", async () => {
    const own = objectWith("a", "b", "c");
    const { list, shown } = listOn(own);
    list.watch();
    const give = own.hold("list");
    await pass();
    // worked out before the message, and given after it
    const old = own.rows.find(({ chat }) => chat === "a") as ChatListRow;
    own.says("a", 2, 20);
    expect(shown()).toEqual(["a 2"]);
    give();
    await pass();
    expect(shown()).toEqual(["a 2", "c 1", "b 1"]);
    // an older frame, and the same one twice
    own.tell(old);
    own.tell(own.says("b", 2, 30));
    expect(shown()).toEqual(["b 2", "a 2", "c 1"]);
  });

  test("misses no chat that moved up between two pages, nor one that changed while they were read", async () => {
    const own = objectWith("a", "b", "c", "d");
    const { list, shown } = listOn(own);
    list.watch();
    await pass();
    const give = own.hold("list 2");
    list.read();
    await pass();
    own.says("a", 2, 50);
    own.says("new", 1, 60);
    give();
    await pass();
    expect(shown()).toEqual(["new 1", "a 2", "d 1", "c 1", "b 1"]);
  });

  test("reads the pages again after a socket that ended, for what changed while there was none", async () => {
    const own = objectWith("a");
    const { list, shown } = listOn(own);
    list.watch();
    await pass();
    own.sockets.at(-1)?.ends();
    own.says("a", 2);
    expect(shown()).toEqual(["a 1"]);
    await pass(MINUTE);
    expect(shown()).toEqual(["a 2"]);
    expect(own.sockets.filter(({ isOpen }) => isOpen)).toHaveLength(1);
  });

  test("reads the pages at growing gaps while it is on the screen and no socket opens at all", async () => {
    const own = objectWith("a");
    own.answer = (what) => (what === "live" ? { ok: false, code: "busy" } : undefined);
    const { list, shown } = listOn(own);
    await pass();
    const stop = list.watch();
    own.says("a", 2, 2, false);
    await pass(MINUTE);
    expect(shown()).toEqual(["a 2"]);
    own.asked.splice(0);
    await pass(30 * MINUTE);
    const reads = own.asked.filter((each) => each === "list").length;
    expect(reads).toBeGreaterThan(20);
    expect(reads).toBeLessThanOrEqual(own.asked.filter((each) => each === "live").length);
    // a socket that opens and ends is the socket's to read after, and nobody looking is nothing to read for
    own.answer = undefined;
    await pass(MINUTE);
    stop();
    own.asked.splice(0);
    await pass(10 * MINUTE);
    expect(own.asked).toEqual([]);
  });

  test("takes no more pages than an object can have, from one that says there are always more", async () => {
    const own = objectWith("a", "b", "c");
    own.page = 1;
    const list = own.list.bind(own);
    own.list = (after) =>
      list(after === undefined ? undefined : String(Number(after) % 3)).then((page) => (page.ok ? { ok: true, value: { ...page.value, next: "1" } } : page));
    const { shown } = listOn(own);
    await pass();
    expect(own.asked.filter((each) => each.startsWith("list"))).toHaveLength(60);
    expect(shown()).toEqual([]);
  });

  test("is asked for again at growing gaps, and no sooner than a busy object says", async () => {
    const own = objectWith("a");
    own.answer = () => ({ ok: false, code: "busy", waitMs: 5 * MINUTE });
    const { shown } = listOn(own);
    await pass(4 * MINUTE);
    expect(own.asked).toEqual(["list"]);
    own.answer = () => DOWN;
    await pass(30 * MINUTE);
    const tries = own.asked.length;
    expect(tries).toBeGreaterThan(20);
    expect(tries).toBeLessThan(80);
    own.answer = undefined;
    await pass(MINUTE);
    expect(shown()).toEqual(["a 1"]);
  });

  test("goes by an object put back to an earlier day, though not by one read that came between two changes", async () => {
    const own = objectWith("a", "b");
    own.says("a", 5, 50);
    const { list, shown } = listOn(own);
    await pass();
    expect(shown()).toEqual(["a 5", "b 1"]);
    // one page as old as that, and the next as it is
    const rows = own.rows;
    own.rows = rows.map((row) => ({ ...row, newest: { seq: 1, at: 1, mine: false }, unread: 1, rev: 1 }));
    const give = own.hold("list");
    list.read();
    await pass();
    own.rows = rows;
    give();
    await pass();
    expect(shown()).toEqual(["a 5", "b 1"]);
    // the object itself is back there, a chat fewer
    own.rows = [];
    own.rev = 0;
    own.says("a", 2, 20);
    own.asked.splice(0);
    list.read();
    await pass();
    expect(shown()).toEqual(["a 2"]);
    expect(own.asked).toEqual(["list", "list"]);
    // and counts on from there
    own.says("a", 3, 30, false);
    list.read();
    await pass();
    expect(shown()).toEqual(["a 3"]);
  });

  test("says how far the person read, once, and shows it at once", async () => {
    const own = objectWith("a", "b");
    const { list, shown } = listOn(own);
    await pass();
    own.asked.splice(0);
    const seen = vi.fn();
    list.subscribe(seen);
    list.markRead("a", { seq: 1, count: 1 });
    expect(shown()).toEqual(["b 1", "a 0"]);
    expect(seen).toHaveBeenCalled();
    await pass();
    list.markRead("a", { seq: 1, count: 1 });
    list.markRead("a", { seq: 0, count: 0 });
    await pass(MINUTE);
    expect(own.asked).toEqual(['set a {"read":1,"count":1}']);
    expect(own.rows.find(({ chat }) => chat === "a")).toMatchObject({ read: 1, unread: 0 });
    // a message after it is unread again
    own.says("a", 2, 9, false);
    list.read();
    await pass();
    expect(shown()).toEqual(["a 1", "b 1"]);
  });

  test("says a read mark until the object has it, after the app was started again too, and the newest one alone", async () => {
    const own = objectWith("a", "b");
    own.says("a", 3, 9);
    const first = listOn(own);
    await pass();
    own.answer = (what) => (what.startsWith("set") ? DOWN : undefined);
    first.list.markRead("a", { seq: 1, count: 1 });
    await pass();
    first.list.stop();
    const { list, shown } = listOn(own, { shelf: first.shelf });
    await pass();
    own.answer = undefined;
    const give = own.hold("set");
    await pass(MINUTE);
    // read further while the first is on its way
    list.markRead("a", { seq: 3, count: 3 });
    give();
    await pass(MINUTE);
    expect(own.asked.filter((each) => each.startsWith("set")).slice(-2)).toEqual(['set a {"read":1,"count":1}', 'set a {"read":3,"count":3}']);
    expect(shown()).toEqual(["a 0", "b 1"]);
    // what the shelf keeps, as the next start reads it
    expect(storeOn(first.shelf).reads()).toEqual({});
  });

  test("says no mark again in the background that failed on its way there", async () => {
    const own = objectWith("a");
    const presence = new Presence();
    const { list, shown } = listOn(own, { presence });
    await pass();
    own.answer = (what) => (what.startsWith("set") ? DOWN : undefined);
    const give = own.hold("set");
    list.markRead("a", { seq: 1, count: 1 });
    await pass();
    presence.goes("away");
    give();
    await pass(10 * MINUTE);
    expect(own.asked.filter((each) => each.startsWith("set"))).toHaveLength(1);
    own.answer = undefined;
    presence.goes("back");
    await pass();
    expect(own.asked.filter((each) => each.startsWith("set"))).toHaveLength(2);
    expect(shown()).toEqual(["a 0"]);
  });

  test("lets go of a mark the object will never take, and says the others", async () => {
    const own = objectWith("a", "b");
    const { list, kept } = listOn(own);
    await pass();
    own.answer = (what) => (what.startsWith("set a") ? { ok: false, code: "not_found" } : undefined);
    list.markRead("a", { seq: 1, count: 1 });
    list.markRead("b", { seq: 1, count: 1 });
    await pass();
    expect(kept.reads()).toEqual({});
    expect(own.rows.find(({ chat }) => chat === "b")).toMatchObject({ read: 1 });
    own.asked.splice(0);
    await pass(10 * MINUTE);
    expect(own.asked).toEqual([]);
  });

  test("changes a row for all of the person's devices, and says when that didn't work", async () => {
    const own = objectWith("a", "b");
    const { list, shown } = listOn(own);
    await pass();
    expect(await list.change({ chat: "a", muted: true })).toEqual({ ok: true, value: undefined });
    expect(list.row("a")).toMatchObject({ muted: true });
    expect(await list.change({ chat: "a", hidden: true })).toEqual({ ok: true, value: undefined });
    expect(shown()).toEqual(["b 1"]);
    own.answer = () => DOWN;
    expect(await list.change({ chat: "b", hidden: true })).toEqual(DOWN);
    expect(shown()).toEqual(["b 1"]);
  });

  test("asks nothing in the background, and all it owes when the app comes to the front", async () => {
    const own = objectWith("a");
    const presence = new Presence();
    presence.goes("away");
    const { list, shown } = listOn(own, { presence });
    list.watch();
    list.markRead("a", { seq: 1, count: 1 });
    await pass(10 * MINUTE);
    expect(own.asked.filter((each) => !each.startsWith("set"))).toEqual([]);
    presence.goes("back");
    await pass();
    expect(shown()).toEqual(["a 0"]);
    expect(own.sockets.at(-1)?.isOpen).toBe(true);
    presence.goes("away");
    expect(own.sockets.at(-1)?.isOpen).toBe(false);
    own.asked.splice(0);
    await pass(10 * MINUTE);
    expect(own.asked).toEqual([]);
  });

  test("tells whoever made it that chats are closed here, and nothing more once it is stopped", async () => {
    const own = objectWith("a");
    own.answer = () => ({ ok: false, code: "not_available" });
    const { list, onClosed } = listOn(own);
    await pass();
    expect(onClosed).toHaveBeenCalledTimes(1);
    list.stop();
    own.asked.splice(0);
    list.read();
    list.markRead("a", { seq: 1, count: 1 });
    await pass(10 * MINUTE);
    expect([own.asked, onClosed.mock.calls.length]).toEqual([[], 1]);
  });

  test("goes on in memory where the store takes and gives nothing", async () => {
    const own = objectWith("a");
    const shut = (): never => {
      throw new Error("the store is shut");
    };
    const kept = { list: shut, keepList: shut, reads: shut, keepReads: shut };
    const list = new ChatList({ calls: own, open: own.open, presence: new Presence(), kept, onClosed: () => undefined, chatOf });
    live.push(list);
    await pass();
    list.markRead("a", { seq: 1, count: 1 });
    await pass();
    expect(list.view.rows).toMatchObject([{ chat: "a", unread: 0, read: 1 }]);
  });
});
