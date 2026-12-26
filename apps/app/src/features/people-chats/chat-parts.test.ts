/** The pieces the chats' screens decide with: addresses, when older messages are asked for, where a jump goes, what counts as read, and what each act calls. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ExampleChats } from "@/core/chats/example-chats";
import type { ChatRow, Chats, WordsRow } from "@/core/chats/face";
import type { ChatItem } from "@/features/chat/store";
import { setLocale } from "@/i18n";
import { chatActs } from "./chat-acts";
import { accountOf, chatHref, chatRef } from "./chat-address";
import { chatPeople } from "./chat-people";
import { removeWords } from "./chat-words";
import { messageActs } from "./message-acts";
import { draftFor, isSendable, tooMany } from "./person-draft";
import { newestSeen } from "./seen";
import { jumpTarget } from "./use-jump";
import { createOlder, isNearTop, type OlderFacts } from "./use-older";
import { lastSaid } from "./use-sylo-row";

vi.mock("@/design", () => ({ useReducedMotion: () => false }));
vi.mock("@/features/chat/open-message-mark", () => ({ startMark: () => undefined, clearMark: () => undefined }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/features/chat/store", () => ({ useChat: () => [] }));
vi.mock("@/features/sidechats/store", () => ({ useSideChats: () => null }));
vi.mock("@/presence", () => ({ useAgentName: () => "Sylo" }));

const SAM = { id: "contact-1", account: "the-account-of-sam", name: "Sam" };
const people = chatPeople([SAM], true);
const said = (key: string, mine: boolean, more: Partial<WordsRow> = {}): WordsRow => ({ is: "words", key, mine, at: 1, words: "Hi", ...more });

describe("a chat's address", () => {
  const chats = new ExampleChats({ of: [] });

  it("is the contact's own id, and leads back to the account", () => {
    expect(chatHref(chats, SAM.account, people)).toBe("/chats/contact-1");
    expect(accountOf(chats, "contact-1", people)).toBe(SAM.account);
  });

  it("never holds an account, for a chat whose contact is gone too", () => {
    const ref = chatRef(chats, "an-account-of-nobody", people);
    expect(ref).toMatch(/^chat-\d+$/u);
    expect(chatRef(chats, "an-account-of-nobody", people)).toBe(ref);
    expect(accountOf(chats, ref, people)).toBe("an-account-of-nobody");
    expect(accountOf(chats, "the-account-of-sam", people)).toBeUndefined();
  });

  it("of a chat with no contact leads nowhere in the next session's chats", () => {
    const ref = chatRef(chats, "an-account-of-nobody", people);
    const next = new ExampleChats({ of: [] });
    expect(accountOf(next, ref, people)).toBeUndefined();
    // and the next session numbers its own from the start
    expect(chatRef(next, "another-account", people)).toBe("chat-1");
  });
});

describe("older messages", () => {
  const rows = Array.from({ length: 100 }, (_, at) => ({ id: `m${at}` }));
  const ids = (from: number, count: number) => rows.slice(from, from + count).map((row) => row.id);
  const facts: OlderFacts = { rows, before: "more", isHeld: false };
  let now = 0;
  const ask = vi.fn();
  const open = () => {
    now = 0;
    ask.mockClear();
    const older = createOlder(ask, () => now);
    // it opens on its newest messages, and has stood there a while
    older.see(ids(90, 10));
    older.consider(facts);
    now = 5000;
    return older;
  };

  it("are asked for near the top, once, and not while the chat rests at its end", () => {
    const older = open();
    expect(older.consider(facts)).toBe(false);
    older.see(ids(2, 10));
    expect(older.consider(facts)).toBe(true);
    expect(older.consider(facts)).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("are asked for again when the page didn't come, after a while, and at once when it did", () => {
    const older = open();
    older.see(ids(0, 10));
    older.consider(facts);
    now += 60_000;
    expect(older.consider(facts)).toBe(true);
    const more = [{ id: "o1" }, { id: "o2" }, ...rows];
    older.see(["o1", "o2", ...ids(0, 8)]);
    expect(older.consider({ ...facts, rows: more })).toBe(true);
  });

  it("are not asked for while one is read or measured, where there are none, or as the chat opens", () => {
    for (const not of [{ before: "reading" as const }, { before: "none" as const }, { isHeld: true }]) {
      const older = open();
      older.see(ids(0, 10));
      expect(older.consider({ ...facts, ...not }), JSON.stringify(not)).toBe(false);
    }
    ask.mockClear();
    now = 0;
    const early = createOlder(ask, () => now);
    early.see(ids(0, 100));
    now = 200;
    expect(early.consider(facts)).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it("are near the top by the rows in view, and never with none in view", () => {
    expect(isNearTop(rows, [])).toBe(false);
    expect(isNearTop(rows, ids(0, 5))).toBe(true);
    expect(isNearTop(rows, ids(80, 5))).toBe(false);
  });
});

describe("going to the message another answers", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("is its row, the first one held when it is further back, and nowhere when there is no such message", () => {
    expect(jumpTarget(rows, "b", true)).toEqual({ index: 1, isIt: true });
    expect(jumpTarget(rows, "z", true)).toEqual({ index: 0, isIt: false });
    expect(jumpTarget(rows, "z", false)).toBeUndefined();
    expect(jumpTarget([], "z", true)).toBeUndefined();
  });
});

describe("how far the person has read", () => {
  const rows: ChatRow[] = [said("1", false), said("2", true), said("3", false), { is: "missing", key: "gap", mine: false }, said("4", true)];
  it("is the newest message of theirs on the screen, never one's own or a quiet line", () => {
    expect(newestSeen(rows, ["1", "2", "3", "gap", "4"], undefined)).toBe("3");
    expect(newestSeen(rows, ["1", "2"], undefined)).toBe("1");
    expect(newestSeen(rows, ["2", "gap", "4"], undefined)).toBeUndefined();
  });

  it("is said once, and never goes back", () => {
    expect(newestSeen(rows, ["1", "3"], "3")).toBeUndefined();
    expect(newestSeen(rows, ["1"], "3")).toBeUndefined();
    expect(newestSeen([...rows, said("5", false)], ["5"], "3")).toBe("5");
  });
});

describe("holding a message", () => {
  const chat = { mayWrite: true, answer: vi.fn(), copy: vi.fn(), remove: vi.fn() };
  const names = (row: WordsRow, mayWrite = true) => messageActs(row, { ...chat, mayWrite }).map((act) => act.label);
  beforeEach(() => vi.clearAllMocks());

  it("offers Reply, Copy, and Remove on one's own alone", () => {
    expect(names(said("1", false))).toEqual(["Reply", "Copy"]);
    expect(names(said("1", true, { state: "sent" }))).toEqual(["Reply", "Copy", "Remove"]);
  });

  it("offers no Reply where nothing may be written, or to a message that hasn't gone", () => {
    expect(names(said("1", false), false)).toEqual(["Copy"]);
    for (const state of ["sending", "waiting", "failed"] as const) expect(names(said("1", true, { state })), state).toEqual(["Copy", "Remove"]);
  });

  it("says Remove with the verb its confirm asks with, in each language", () => {
    try {
      for (const [locale, verb] of [
        ["es", "Eliminar"],
        ["ko", "삭제"],
      ] as const) {
        setLocale(locale);
        expect(names(said("1", true, { state: "sent" })).at(-1)).toBe(verb);
        expect(removeWords("sent", "Sam").title).toContain(verb);
        expect(removeWords("failed", "Sam").title).toContain(verb);
      }
    } finally {
      setLocale("en");
    }
  });

  it("offers Report under Copy on one of theirs alone, where a report can be made, whatever may be written", () => {
    const report = vi.fn();
    const acts = (row: WordsRow, mayWrite = true) => messageActs(row, { ...chat, mayWrite, report });
    expect(acts(said("1", false)).map((act) => act.label)).toEqual(["Reply", "Copy", "Report"]);
    expect(acts(said("1", false), false).map((act) => act.label)).toEqual(["Copy", "Report"]);
    expect(acts(said("1", true, { state: "sent" })).map((act) => act.label)).toEqual(["Reply", "Copy", "Remove"]);
    acts(said("9", false))
      .find((act) => act.key === "report")
      ?.run();
    expect(report).toHaveBeenCalledExactlyOnceWith("9");
    try {
      for (const [locale, word] of [
        ["es", "Reportar"],
        ["ko", "신고"],
      ] as const) {
        setLocale(locale);
        expect(acts(said("1", false)).at(-1)?.label).toBe(word);
      }
    } finally {
      setLocale("en");
    }
  });

  it("calls the chat with that message", () => {
    const row = said("7", true, { words: "Deal", state: "sent" });
    for (const act of messageActs(row, chat)) act.run();
    expect(chat.answer).toHaveBeenCalledExactlyOnceWith(row);
    expect(chat.copy).toHaveBeenCalledExactlyOnceWith("Deal");
    expect(chat.remove).toHaveBeenCalledExactlyOnceWith("7");
  });
});

describe("Mute and Hide", () => {
  const say = vi.fn();
  const settle = () => new Promise<void>((done) => setTimeout(done, 0));
  beforeEach(() => vi.clearAllMocks());

  it("ask for that chat, and say nothing when it is done", async () => {
    const chats = { setMuted: vi.fn(() => Promise.resolve(true)), setHidden: vi.fn(() => Promise.resolve(true)) };
    const acts = chatActs(chats, "a", say);
    acts.mute(true);
    acts.hide(false);
    await settle();
    expect(chats.setMuted).toHaveBeenCalledExactlyOnceWith("a", true);
    expect(chats.setHidden).toHaveBeenCalledExactlyOnceWith("a", false);
    expect(say).not.toHaveBeenCalled();
  });

  it("say so when nobody answered", async () => {
    const chats = { setMuted: () => Promise.resolve(false), setHidden: () => Promise.reject(new Error("offline")) };
    const acts = chatActs(chats, "a", say);
    acts.mute(true);
    await settle();
    acts.hide(true);
    await settle();
    expect(say.mock.calls).toEqual([["That didn’t go through. Try again in a moment."], ["That didn’t go through. Try again in a moment."]]);
  });
});

describe("what is being written", () => {
  it("is kept for each person, for as long as the chats are there", () => {
    const [chats, others] = [{} as Chats, {} as Chats];
    draftFor(chats, "a").answers = said("1", false);
    expect(draftFor(chats, "a").answers?.key).toBe("1");
    expect(draftFor(chats, "b").answers).toBeUndefined();
    expect(draftFor(others, "a").answers).toBeUndefined();
  });

  it("counts characters as people do, and sends no empty message and none over the longest", () => {
    expect(tooMany("x".repeat(4000))).toBe(0);
    expect(tooMany("😀".repeat(4000))).toBe(0);
    expect(tooMany("😀".repeat(4005))).toBe(5);
    expect([isSendable(" \n "), isSendable("Hi"), isSendable("x".repeat(4000)), isSendable("x".repeat(4001))]).toEqual([false, true, true, false]);
  });
});

describe("your Sylo's last line", () => {
  const user = (text: string) => ({ id: "u", kind: "user", text, at: 5 }) as unknown as ChatItem;
  const reply = (text: string, textDone = true) => ({ id: "s", kind: "assistant", text, textDone, startedAt: 9 }) as unknown as ChatItem;

  it("is the newest message with words, as one line", () => {
    expect(lastSaid([user("Move it"), reply("**Moved.**\n\nYour sister knows.")])).toEqual({ words: "Moved. Your sister knows.", at: 9 });
    expect(lastSaid([reply("Moved."), user("Thanks")])).toEqual({ words: "You: Thanks", at: 5 });
    expect(lastSaid([])).toBeUndefined();
  });

  it("is not one still being written, nor a card's own text", () => {
    expect(lastSaid([user("Move it"), reply("Movi", false)])).toEqual({ words: "You: Move it", at: 5 });
    expect(lastSaid([user("Weather?"), reply('```sylo-ui\n{"card":1}\n```')])).toEqual({ words: "You: Weather?", at: 5 });
  });
});
