// The examples the screens are drawn and tested with (./example-chats.ts) hold every state the face has (./face.ts), and the hooks (./use-chats.ts) give a
// screen what stands there, for as long as the screen is there.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createHost, type Hooks } from "../../session/host.ts";
import { EXAMPLE_NOW, EXAMPLES, type Example, ExampleChats } from "./example-chats.ts";
import type { ChatRow, Chats, ChatsStand, ChatsView, LastLine, OneChat, OneChatView, OwnState, WhyNot, Writing } from "./face.ts";
import { MOST_WORDS } from "./face.ts";
import { type ChatOnScreen, chatList, oneChat, reachOf, unreadChats, unsentMessages } from "./use-chats.ts";

/** The members of a union, which the compiler holds to be all of them. */
const all = <T extends string>(members: Readonly<Record<T, true>>): readonly string[] => Object.keys(members).sort();
const OWN = all<OwnState>({ sending: true, waiting: true, sent: true, failed: true });
const ROWS = all<ChatRow["is"]>({ words: true, later: true, unchecked: true, update: true, removed: true, missing: true, differs: true });
const LAST = all<LastLine["as"]>({ words: true, unread_here: true, removed: true, update: true, unchecked: true });
const WHY = all<WhyNot>({ link_again: true, not_connected: true, closed: true, broken: true, update: true, shut: true, elsewhere: true });
const WAITS = all<NonNullable<Extract<Writing, { may: true }>["waits"]>>({ for_them: true, for_computer: true });
const STANDS = { starting: true, open: true, shut: true, update: true, closed: true } satisfies Record<ChatsStand, true>;

const found = (values: Iterable<string | undefined>): readonly string[] => [...new Set([...values].filter((value) => value !== undefined))].sort();

function opened(chats: Chats, { account }: Example): OneChat {
  const chat = chats.open(account);
  if (chat === undefined) {
    throw new Error("no such example");
  }
  return chat;
}

/** The rows in short: the words, or what stands in their place. */
const short = ({ rows }: OneChatView): readonly string[] =>
  rows.map((row) => (row.is === "words" ? `${row.words}${row.state === undefined ? "" : ` (${row.state})`}` : `(${row.is})`));

/** A hook run as a screen would run it: what it gives now, and the screen's end. */
function screen<T>(body: (h: Hooks) => T): { readonly now: T; readonly renders: number; close(): void } {
  let [now, renders] = [undefined as T, 0];
  const host = createHost((h) => {
    now = body(h);
    renders += 1;
  });
  host.run();
  return {
    get now() {
      host.flush();
      return now;
    },
    get renders() {
      return renders;
    },
    close: () => host.dispose(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the examples", () => {
  const chats = new ExampleChats();
  const views = Object.values(EXAMPLES).map((example) => opened(chats, example).view);
  const rows = views.flatMap((view) => view.rows);

  test("have every state there is", () => {
    expect(found(rows.map(({ is }) => is))).toEqual(ROWS);
    expect(found(rows.map((row) => (row.is === "words" ? row.state : undefined)))).toEqual(OWN);
    expect(found(views.map(({ writing }) => (writing.may ? undefined : writing.why)))).toEqual(WHY);
    expect(found(views.map(({ writing }) => (writing.may ? writing.waits : undefined)))).toEqual(WAITS);
    expect(found(views.map(({ before }) => before))).toEqual(["more", "none"]);
    expect(found(chats.view.shown.map(({ last }) => last.as))).toEqual(LAST);
    expect([
      views.some(({ isEmpty }) => isEmpty),
      views.some(({ isOffline }) => isOffline),
      views.some((view) => view.rows.length === 0 && !view.isEmpty),
    ]).toEqual([true, true, true]);
    // of either person, and one that stands for many
    for (const is of ["words", "removed", "missing"]) {
      expect(found(rows.filter((row) => row.is === is).map(({ mine }) => String(mine)))).toEqual(["false", "true"]);
    }
    expect(rows.some((row) => row.is === "unchecked" && row.many === true)).toBe(true);
    // an answer to a message with words, and to one with none
    expect(found(rows.map((row) => (row.is === "words" && row.answers !== undefined ? typeof row.answers.words : undefined)))).toEqual(["string", "undefined"]);
    expect(Object.values(EXAMPLES).map(({ account }) => chats.reach(account))).toEqual(expect.arrayContaining(["yes", "not_yet", undefined]));
  });

  test("stand in the list, newest first, with the hidden ones apart and what counts for the badge", () => {
    const { stand, shown, hidden, isRead, unread, unsent } = chats.view;
    expect([stand, isRead]).toEqual(["open", true]);
    expect(shown.map(({ at }) => at)).toEqual(shown.map(({ at }) => at).sort((one, two) => two - one));
    expect(hidden.map(({ account }) => account)).toEqual([EXAMPLES.hidden.account]);
    // twelve more are in a muted one
    expect([unread, shown.find(({ muted }) => muted)?.unread]).toEqual([4, 12]);
    expect(unsent).toBe(5);
    // a chat with nothing in it is no row
    expect(shown.some(({ account }) => account === EXAMPLES.empty.account)).toBe(false);
    expect(shown.every(({ at }) => at <= EXAMPLE_NOW)).toBe(true);
  });

  test("name each contact and each row once", () => {
    const accounts = Object.values(EXAMPLES).map(({ account }) => account);
    expect(new Set(accounts).size).toBe(accounts.length);
    const keys = rows.map(({ key }) => key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test.each(Object.keys(STANDS) as ChatsStand[])("give the whole list as it stands (%s)", (stand) => {
    const { view } = new ExampleChats({ stand });
    expect([view.stand, view.shown.length > 0]).toEqual([stand, stand === "open"]);
    expect(view.unsent).toBe(
      new Map<ChatsStand, number | undefined>([
        ["open", 5],
        ["shut", undefined],
      ]).get(stand) ?? (stand === "shut" ? undefined : 0),
    );
  });
});

describe("what a person does", () => {
  test("a message goes in a while, and Sent moves under it", async () => {
    const chats = new ExampleChats({ of: [EXAMPLES.talking], takesMs: 600 });
    const chat = opened(chats, EXAMPLES.talking);
    expect(short(chat.view).slice(-2)).toEqual(["See you! Ring the blue door (sent)", "Ha, deal. See you at 7"]);
    const { key } = chat.view.rows.at(-1) ?? { key: "" };
    expect(chat.send("On my way", key)).toBe(true);
    expect([short(chat.view).slice(-3), chats.view.unsent]).toEqual([["See you! Ring the blue door", "Ha, deal. See you at 7", "On my way (sending)"], 1]);
    expect(chat.view.rows.at(-1)).toMatchObject({ mine: true, answers: { key, mine: false, words: "Ha, deal. See you at 7" } });
    expect(chats.view.shown[0]?.last).toEqual({ as: "words", mine: true, words: "On my way", state: "sending" });
    await vi.advanceTimersByTimeAsync(600);
    expect([short(chat.view).at(-1), chats.view.unsent, chats.view.shown[0]?.last]).toEqual([
      "On my way (sent)",
      0,
      { as: "words", mine: true, words: "On my way" },
    ]);
  });

  test("one that can't go waits, and none is taken that is blank, too long or not to be written", async () => {
    const chats = new ExampleChats();
    for (const example of [EXAMPLES.offline, EXAMPLES.theyWait, EXAMPLES.paused]) {
      const chat = opened(chats, example);
      expect(chat.send("And this")).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(short(chat.view).at(-1)).toBe("And this (waiting)");
    }
    const open = opened(chats, EXAMPLES.talking);
    const long = "😀".repeat(MOST_WORDS);
    expect([open.send(" \n"), open.send(`${long}.`), open.send(long)]).toEqual([false, false, true]);
    expect(opened(chats, EXAMPLES.closed).send("Hello?")).toBe(false);
  });

  test("one that failed goes again, and one taken back leaves its place only where the chat had it", async () => {
    const chats = new ExampleChats();
    const chat = opened(chats, EXAMPLES.failed);
    const [, sent, , failed] = chat.view.rows;
    chat.retry(failed?.key ?? "");
    expect(short(chat.view).at(-1)).toBe("I'll send them to you now (sending)");
    await vi.advanceTimersByTimeAsync(600);
    expect(short(chat.view).at(-1)).toBe("I'll send them to you now (sent)");
    chat.remove(sent?.key ?? "");
    expect(chat.view.rows[1]).toEqual({ is: "removed", key: sent?.key, mine: true, at: expect.any(Number) });
    const waits = opened(chats, EXAMPLES.theyWait);
    waits.remove(waits.view.rows.at(-1)?.key ?? "");
    // and nobody takes back another's
    waits.remove(waits.view.rows[0]?.key ?? "");
    expect(short(waits.view)).toEqual(["Table's booked for 10", "I'm by the window", "On my way (waiting)"]);
    // nor sends again where nothing may be written
    const over = opened(chats, EXAMPLES.notConnected);
    over.retry(over.view.rows.at(-1)?.key ?? "");
    expect(short(over.view).at(-1)).toBe("Still there? (failed)");
  });

  test("older messages come before the others, once", async () => {
    const chat = opened(new ExampleChats({ takesMs: 300 }), EXAMPLES.older);
    const was = chat.view.rows;
    chat.older();
    chat.older();
    expect([chat.view.before, chat.view.rows]).toEqual(["reading", was]);
    await vi.advanceTimersByTimeAsync(300);
    expect([chat.view.before, chat.view.rows.length, chat.view.rows.slice(-2)]).toEqual(["none", 42, was]);
  });

  test("what the person saw is unread no more, and a chat is muted, hidden and back where somebody answers", async () => {
    const chats = new ExampleChats();
    const { talking } = EXAMPLES;
    const row = () => chats.view.shown.find(({ account }) => account === talking.account);
    const chat = opened(chats, talking);
    chat.read(chat.view.rows[0]?.key ?? "");
    expect(row()?.unread).toBe(1);
    chat.read(chat.view.rows.at(-1)?.key ?? "");
    chat.read(chat.view.rows[0]?.key ?? "");
    expect([row()?.unread, chats.view.unread]).toEqual([0, 3]);
    expect([await chats.setMuted(talking.account, true), row()?.muted]).toEqual([true, true]);
    expect([await chats.setHidden(talking.account, true), row(), chats.view.hidden.length]).toEqual([true, undefined, 2]);
    expect([await chats.setHidden(talking.account, false), row()?.muted]).toEqual([true, true]);
    const alone = new ExampleChats({ isUnanswered: true });
    expect([await alone.setMuted(talking.account, true), alone.view.shown.some(({ account, muted }) => account === talking.account && muted)]).toEqual([
      false,
      false,
    ]);
  });
});

describe("the hooks", () => {
  test("give the list while the screen is there, and keep it up only then", async () => {
    const chats = new ExampleChats();
    const list = screen((h) => chatList(h, chats));
    expect([list.now, chats.watchers]).toEqual([chats.view, 1]);
    const { renders } = list;
    await chats.setMuted(EXAMPLES.talking.account, true);
    expect([list.now, list.renders]).toEqual([chats.view, renders + 1]);
    list.close();
    expect(chats.watchers).toBe(0);
  });

  test("give no chats where the app has none", () => {
    const none: ChatsView = { stand: "closed", shown: [], hidden: [], isRead: false, unread: 0, unsent: 0 };
    expect(screen((h) => chatList(h, undefined)).now).toEqual(none);
    const numbers = screen((h) => [unreadChats(h, undefined), unsentMessages(h, undefined), reachOf(h, undefined, EXAMPLES.talking.account)]);
    expect(numbers.now).toEqual([0, 0, undefined]);
    expect(screen((h) => oneChat(h, undefined, EXAMPLES.talking.account)).now).toBeUndefined();
  });

  test("give the badge, what signing out would lose, and whom the person can write to", () => {
    const chats = new ExampleChats();
    const numbers = screen((h) => [unreadChats(h, chats), unsentMessages(h, chats), reachOf(h, chats, EXAMPLES.notYet.account)]);
    expect(numbers.now).toEqual([4, 5, "not_yet"]);
    opened(chats, EXAMPLES.theyWait).send("One more");
    expect(numbers.now).toEqual([4, 6, "not_yet"]);
    expect(screen((h) => [unsentMessages(h, new ExampleChats({ stand: "shut" }))]).now).toEqual([undefined]);
  });

  test("open the chat of the person on the screen, never draw another's for them, and close it with the screen", () => {
    const chats = new ExampleChats();
    const closed: string[] = [];
    const counted: Chats = Object.assign(Object.create(chats) as ExampleChats, {
      open: (of: string): OneChat | undefined => {
        const chat = chats.open(of);
        const close = chat?.close;
        return chat === undefined ? undefined : Object.assign(chat, { close: () => [closed.push(of), close?.()] });
      },
    });
    let account = EXAMPLES.talking.account;
    const seen: [string, ChatOnScreen | undefined][] = [];
    let again = (): void => undefined;
    const one = screen((h) => {
      const [, set] = h.state(0);
      again = () => set((was) => was + 1);
      const on = oneChat(h, counted, account);
      seen.push([account, on]);
      return on;
    });
    const drawn = (): readonly string[] => (one.now === undefined ? [] : short(one.now.view));
    expect(drawn()[0]).toBe("Morning!");
    one.now?.chat.send("Hi");
    expect(drawn().at(-1)).toBe("Hi (sending)");
    account = EXAMPLES.mineLast.account;
    again();
    expect(drawn()[0]).toBe("Which train?");
    expect(seen.filter(([of, on]) => of === account && on?.view.rows.some((row) => row.is === "words" && row.words === "Morning!"))).toEqual([]);
    expect(closed).toEqual([EXAMPLES.talking.account]);
    one.close();
    expect(closed).toEqual([EXAMPLES.talking.account, EXAMPLES.mineLast.account]);
  });
});
