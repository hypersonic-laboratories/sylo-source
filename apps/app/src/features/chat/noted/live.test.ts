// Chat's receipts in a signed-in build, driven the way the app drives them: src/core's real chat store over a socket that never touches
// the network, a pretend Sylo on its far end that writes a conversation and changes notes in its turns (./pretend-chat, on the notes'
// own stand-in), the notes' live source with its shelf of put-backs, the receipts' holder (./live), and the chat's own mapping from the
// store's snapshot to the rows it draws (../thread-map). What a person would read is taken from those rows through the receipts' own
// words (./words); nothing draws.
import {
  type ClientFrame,
  KEEPING_MINOR,
  NOTE_SUBJECTS_MINOR,
  type NoteSubject,
  type ServerFrame,
  SOURCES_MINOR,
  TURN_NAMES_MINOR,
} from "@sylo/protocol/client/frames";
import { RECEIPTS_MINOR } from "@sylo/protocol/client/receipts";
import { NOTE_OP_GIVE_UP_MS } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { LiveKeeping } from "../../mepedia/keeping/live";
import { LiveNoted, PUT_BACK_MARGIN_MS, PUT_BACK_MS, SLOW_MS } from "../../mepedia/noted/live";
import { type PretendNote, type PretendOptions, PretendSylo } from "../../mepedia/noted/pretend";
import { newMemo, threadItems } from "../thread-map";
import { LiveReceipts } from "./live";
import { PretendChat } from "./pretend-chat";
import type { ReceiptView } from "./receipt";
import { landedSaid, receiptView } from "./words";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);
const MINUTE = 60_000;
/** How long this device holds the words for a way back: ten minutes, less the few seconds that keep an offer one your Sylo still takes. */
const WINDOW = PUT_BACK_MS - PUT_BACK_MARGIN_MS;

const AISLE = "Prefers the aisle seat on long flights";
const PORTO = "Lives in Porto";
const LISBON = "Lives in Lisbon";
const KEPT: readonly PretendNote[] = [
  { text: PORTO, ago: 20 * MINUTE, topic: "Home" },
  { text: "Allergic to penicillin", by: "you", ago: 3 * 60 * MINUTE, topic: "Health" },
];

/** What a person reads on one receipt: only the members that say something. */
type Read = { title: string; text?: string; act?: string; pending?: string; line?: string };

function readOf(view: ReceiptView): Read {
  return {
    title: view.title,
    ...(view.text === undefined ? {} : { text: view.text }),
    ...(view.acts.length === 0 ? {} : { act: view.acts.map((act) => act.label).join(" · ") }),
    ...(view.pending === undefined ? {} : { pending: view.pending }),
    ...(view.line === undefined ? {} : { line: view.line }),
  };
}

/**
 * A signed-in session with the chat on screen: connected, the notes' source and the receipts linked as the session links them.
 * `withSetting`: the holder of the person's setting for what their Sylo keeps is linked too, and the receipts read it.
 */
async function signedIn(options: Partial<PretendOptions> = {}, withSetting = false, person?: () => string | undefined) {
  const sylo = new PretendSylo({ now: () => Date.now(), notes: KEPT, ...options });
  const talk = new PretendChat(sylo, () => Date.now());
  let ids = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
  let puts = 0;
  const noted = new LiveNoted({ newId: () => `put-${++puts}`, handOver: async () => "shared" });
  noted.link(chat);
  let ops = 0;
  let sets = 0;
  const keeping = new LiveKeeping({ newId: () => `set-${++sets}` });
  if (withSetting) keeping.link(chat);
  const receipts = new LiveReceipts({
    newId: () => `op-${++ops}`,
    putBacks: noted.putBacks,
    ...(withSetting ? { keeping } : {}),
    ...(person === undefined ? {} : { person }),
  });
  receipts.link(chat);
  const draws = { count: 0 };
  receipts.subscribe(() => {
    draws.count += 1;
  });
  const memo = newMemo();
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  // waiting moved the clock on: every test starts from the same moment
  vi.setSystemTime(AT);
  sylo.latest?.open();
  /** The rows the chat draws for a thread, with every receipt placed. */
  const rows = (thread: string | null = null) => {
    const snapshot = chat.getSnapshot();
    return threadItems(snapshot, memo, Date.now(), thread, receipts.place(snapshot)).items;
  };
  /** Each row of your Sylo's that has receipts: its words, and what each receipt reads. */
  const read = (thread: string | null = null) =>
    rows(thread).flatMap((row) =>
      row.kind === "assistant" && row.noted !== undefined ? [{ under: row.text, receipts: row.noted.map((each) => readOf(receiptView(each, "Sylo"))) }] : [],
    );
  /** The one receipt on screen, as read; and its id, to press it. */
  const only = (thread: string | null = null) => {
    const all = rows(thread).flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []));
    if (all.length !== 1 || all[0] === undefined) throw new Error(`${all.length} receipts on screen`);
    return { id: all[0].id, read: readOf(receiptView(all[0], "Sylo")), data: all[0] };
  };
  const sent = (type: ClientFrame["type"]) => sylo.asked.filter((frame) => frame.type === type);
  /** The connection is lost and opens again, as after a moment in the background. */
  const reconnect = async () => {
    const before = sylo.latest;
    before?.drop();
    await vi.advanceTimersByTimeAsync(600);
    await vi.waitFor(() => expect(sylo.latest).not.toBe(before));
    sylo.latest?.open();
  };
  /** The person writes, and your Sylo answers in one turn: it thinks, does `during`, writes `reply`, and rests. */
  const turn = (ask: string, reply: string, during: () => void, where: { thread?: string } = {}) => {
    chat.send(ask, where);
    talk.thinks();
    during();
    const id = talk.writes(reply);
    talk.lands(id, reply);
    talk.rests();
  };
  /** Every word of a note in anything this device holds that a test can reach: the holder, the notes' source, the chat and its rows. */
  const held = () =>
    JSON.stringify([
      receipts.wordsHeld,
      noted.getState(),
      [...chat.notes.notes],
      [...chat.notes.ops],
      chat.getSnapshot(),
      rows(),
      [1, 2, 3, 4, 5].map((note) => noted.putBacks.of(note, chat.notes.store ?? "")),
    ]);
  return { sylo, talk, chat, noted, keeping, receipts, draws, rows, read, only, sent, reconnect, turn, held };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("where a receipt goes", () => {
  test("a fact made before the reply's first words waits, goes under the reply as it is written, and stays there when it lands", async () => {
    const t = await signedIn();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    // nothing is being written yet: no row has it
    expect(t.read()).toEqual([]);
    const id = t.talk.writes("Noted. ");
    expect(t.read()).toEqual([{ under: "Noted. ", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    const row = t.rows().find((each) => each.kind === "assistant" && each.noted !== undefined)?.id;
    t.talk.lands(id, "Noted. I’ll ask for the aisle.");
    t.talk.rests();
    expect(t.read()).toEqual([{ under: "Noted. I’ll ask for the aisle.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    // the same row, from the words being written to the whole message: nothing jumped
    expect(t.rows().find((each) => each.kind === "assistant" && each.noted !== undefined)?.id).toBe(row);
  });

  test("a fact made while the reply is being written goes under that reply", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    const id = t.talk.writes("Good to know");
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    expect(t.read()).toEqual([{ under: "Good to know", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    t.talk.lands(id, "Good to know.");
    t.talk.rests();
    expect(t.read()[0]?.under).toBe("Good to know.");
  });

  test("a fact made after the turn's last words goes under that reply once the turn is over, and not before", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    t.talk.says("Good to know.");
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    // the turn is still on: its next words would take it
    expect(t.read()).toEqual([]);
    t.talk.rests();
    expect(t.read()).toEqual([{ under: "Good to know.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("a turn that noted something and wrote nothing has its receipts on a row of their own, where its reply would be, and the row stays put", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    t.sylo.syloNotes("Books flights in the morning", undefined, t.talk.where());
    t.talk.rests();
    expect(t.rows().map((row) => (row.kind === "user" ? `you: ${row.text}` : `sylo: ${row.text}|${row.noted?.length ?? 0}`))).toEqual([
      "you: I like the aisle seat",
      "sylo: |2",
    ]);
    const loose = t.rows()[1]?.id;
    // the conversation goes on under it: the row is where it was, with the same name
    t.turn("And the window on short ones", "Noted that too.", () => undefined);
    expect(t.rows().map((row) => (row.kind === "user" ? "you" : `sylo:${row.noted?.length ?? 0}`))).toEqual(["you", "sylo:2", "you", "sylo:0"]);
    expect(t.rows()[1]?.id).toBe(loose);
  });

  test("a turn's later fact never lands under a reply the person has written past: it waits for the turn's next words", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    t.talk.says("Good to know.");
    t.chat.send("And I fly out of Porto");
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    expect(t.read()).toEqual([]);
    const id = t.talk.writes("Both noted.");
    t.talk.lands(id, "Both noted.");
    t.talk.rests();
    expect(t.read()).toEqual([{ under: "Both noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("a turn over with the person's words last gets a row at the end, never one above them", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    t.talk.says("Good to know.");
    t.chat.send("Thanks");
    t.sylo.syloNotes(AISLE);
    t.talk.rests();
    expect(t.rows().map((row) => (row.kind === "user" ? "you" : `sylo:${row.noted?.length ?? 0}`))).toEqual(["you", "sylo:0", "you", "sylo:1"]);
  });

  test("up to five changes in one reply stack in the order your Sylo made them", async () => {
    const t = await signedIn();
    t.turn("Update what you know about me", "Done: three new facts, one changed, one forgotten.", () => {
      t.sylo.syloNotes("One", undefined, t.talk.where());
      t.sylo.syloNotes("Two", undefined, t.talk.where());
      t.sylo.syloCorrects(2, LISBON, t.talk.where());
      t.sylo.syloForgets(1, t.talk.where());
      t.sylo.syloNotes("Three", undefined, t.talk.where());
    });
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Remembered", text: "One", act: "Remove" },
      { title: "Remembered", text: "Two", act: "Remove" },
      { title: "Changed", text: LISBON, act: "Undo" },
      { title: "Forgot", text: "Allergic to penicillin", act: "Put back" },
      { title: "Remembered", text: "Three", act: "Remove" },
    ]);
  });

  test("a side chat's receipt shows in that side chat and nowhere else", async () => {
    const t = await signedIn();
    t.turn("In here: I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()), { thread: "side-1" });
    expect(t.read("side-1")).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    expect(t.read()).toEqual([]);
    expect(t.read("side-2")).toEqual([]);
  });

  test("a fact made in a side chat's turn waits for that chat's reply: words being written in the main chat never take it", async () => {
    const t = await signedIn();
    t.chat.send("In here: I like the aisle seat", { thread: "side-1" });
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    // something is written in the main chat meanwhile
    t.sylo.say({ type: "delta", messageId: "main-1", text: "Meanwhile" });
    expect(t.read()).toEqual([]);
    expect(t.read("side-1")).toEqual([]);
    t.sylo.say({ type: "message", seq: 2, at: AT, from: "sylo", text: "Meanwhile, the weather is fine.", messageId: "main-1" });
    expect(t.read()).toEqual([]);
    const id = t.talk.writes("Noted.");
    t.talk.lands(id, "Noted.");
    t.talk.rests();
    expect(t.read("side-1")).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    expect(t.read()).toEqual([]);
  });

  test("a change heard before your Sylo has named its store is shown, with no way back that could name the wrong fact", async () => {
    // a sealed Sylo's sync names no store until keys come
    const t = await signedIn({ sealed: true });
    expect(t.chat.notes.store).toBeUndefined();
    t.sylo.say({ type: "presence", state: "thinking", since: AT });
    t.sylo.say({ type: "note", note: 3, version: 1, at: AT, by: "sylo", text: AISLE, cause: "turn" });
    t.sylo.say({ type: "presence", state: "idle", since: AT });
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE });
    t.receipts.act(t.only().id, "remove");
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE });
    expect(t.sent("notes_remove")).toEqual([]);
  });

  test("a later version that says the same words, a source or a mark added in the background, is no change", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE, act: "Remove" });
    const kept = t.sylo.notes.find((note) => note.text === AISLE);
    if (kept === undefined) throw new Error("not kept");
    t.sylo.say({ type: "note", ...kept, version: kept.version + 1, topic: "Travel", cause: "sweep" } as never);
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE, act: "Remove" });
    // the same note then truly changed is told as it was
    t.sylo.say({ type: "note", ...kept, version: kept.version + 2, text: "Likes the window seat", cause: "sweep" } as never);
    expect(t.only().read).toEqual({ title: "Remembered", line: "This fact was changed since." });
  });

  test("a later turn that only gains a topic for the same words leaves the first save as it was, never 'changed since'", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    const kept = t.sylo.notes.find((note) => note.text === AISLE);
    if (kept === undefined) throw new Error("not kept");
    t.sylo.say({ type: "note", ...kept, version: kept.version + 1, topic: "Travel", cause: "turn", turn: "another-turn" } as never);
    expect(t.read()[0]?.receipts).toEqual([{ title: "Remembered", text: AISLE, act: "Remove" }]);
    // a topic that changes after it was set is a change
    t.sylo.say({ type: "note", ...kept, version: kept.version + 2, topic: "Seats", cause: "turn", turn: "third-turn" } as never);
    expect(t.read()[0]?.receipts?.[0]).toEqual({ title: "Remembered", line: "This fact was changed since." });
  });

  test("in either mode (the app holds none): an account with no name held reads its own fact as 'Your ...', the words it holds stay the note's, and words that are not plainly theirs are left", async () => {
    const LOCKER = "The person's locker is A4.";
    const t = await signedIn({}, false, () => undefined);
    t.turn("My locker is A4", "Saved.", () => t.sylo.syloNotes(LOCKER, undefined, t.talk.where()));
    expect(t.only().read).toEqual({ title: "Remembered", text: "Your locker is A4.", act: "Remove" });
    expect(t.receipts.wordsHeld).toEqual([LOCKER]);
    // a frame holds no token, so only code's own owner form at the start of a note is read so: someone else's "the person's", and "the person is", stay as written
    for (const words of [
      "Ana met a man; the person's name is Tom.",
      "The person's coming at 5.",
      "The person lives in Leeds, and the person's office is there too.",
    ]) {
      const other = await signedIn({}, false, () => undefined);
      other.turn("Noting it", "Saved.", () => other.sylo.syloNotes(words, undefined, other.talk.where()));
      expect(other.only().read.text, words).toBe(words);
    }
    const named = await signedIn({}, false, () => "Sam Rivera");
    named.turn("My dentist is Dr Lind", "Saved.", () => named.sylo.syloNotes("Sam Rivera's dentist is Dr Lind.", undefined, named.talk.where()));
    expect(named.only().read.text).toBe("Sam Rivera's dentist is Dr Lind.");
    // on an account that has a name, the same words are someone else's
    named.turn("About the caller", "Saved.", () => named.sylo.syloNotes("The person's car was towed.", undefined, named.talk.where()));
    expect(named.read().at(-1)?.receipts?.[0]?.text).toBe("The person's car was towed.");
  });

  test("a background errand's fact and the facts already kept get no receipt", async () => {
    const t = await signedIn();
    // Mepedia open: the notes kept are listed, and none of them was told as a change
    t.noted.subscribe(() => undefined);
    t.turn("Hello", "Hello.", () => {
      t.sylo.errandNotes("Found on an errand", "run-1");
      t.sylo.elsewhereCorrects(1, "Allergic to amoxicillin");
    });
    expect(t.noted.getState().lines.map((line) => line.text)).toContain("Found on an errand");
    expect(t.read()).toEqual([]);
    expect(t.draws.count).toBe(0);
  });

  test("the reply's own turn is the one after the message it answered: an older reply is never taken for it", async () => {
    const t = await signedIn();
    t.turn("Hello", "Hello.", () => undefined);
    // a turn answering a message this thread doesn't show (seq 7), over with nothing written here
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, undefined, { seq: 7 });
    t.talk.rests();
    expect(t.rows().map((row) => (row.kind === "user" ? "you" : `sylo:${row.text}:${row.noted?.length ?? 0}`))).toEqual(["you", "sylo:Hello.:0", "sylo::1"]);
  });
});

describe("a reconnect", () => {
  test("drops no receipt and brings none twice", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    const before = t.read();
    await t.reconnect();
    await t.reconnect();
    expect(t.read()).toEqual(before);
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE, act: "Remove" });
  });

  test("the same change told twice makes one receipt", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    const store = t.chat.notes.store;
    const again = { type: "note", note: 3, version: 1, at: AT, by: "sylo", text: AISLE, cause: "turn" } as const;
    t.sylo.say(again, again);
    expect(t.chat.notes.store).toBe(store);
    expect(t.read()[0]?.receipts).toHaveLength(1);
  });

  test("a receipt under a reply still being written when the connection drops waits, and goes under that reply when the sync brings it whole", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    const id = t.talk.writes("Not");
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    expect(t.read()).toHaveLength(1);
    t.sylo.latest?.drop();
    // between connections the words being written stay as they stood (rule 42), and the receipt with them
    expect(t.read()).toEqual([{ under: "Not", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    // the reply is finished while this device is away
    t.talk.lands(id, "Noted.");
    t.talk.rests();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("the same with more of the reply written after the fact: words being written are never taken for a whole message", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    const id = t.talk.writes("Not");
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    t.talk.writes("ed", id);
    t.talk.writes(".", id);
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    t.sylo.latest?.drop();
    // the words stay while the connection is away, and the receipt with them: it is not let go
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    t.talk.lands(id, "Noted.");
    t.talk.rests();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("a reply still being thought about after a reconnect keeps its receipt waiting until it is written", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    await t.reconnect();
    expect(t.read()).toEqual([]);
    const id = t.talk.writes("Noted.");
    t.talk.lands(id, "Noted.");
    t.talk.rests();
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("a device that has lost its Sylo for good stops waiting for the reply and shows the receipt where the reply would be", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    t.sylo.latest?.drop();
    expect(t.read()).toEqual([]);
    // every reconnect fails
    for (let n = 0; n < 4; n += 1) {
      await vi.advanceTimersByTimeAsync(20_000);
      t.sylo.latest?.drop();
    }
    expect(t.rows().map((row) => (row.kind === "user" ? "you" : `sylo:${row.noted?.length ?? 0}`))).toEqual(["you", "sylo:1"]);
    // and nothing can be done from it until the device is back, said when pressed
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE, act: "Remove", line: "Not connected, so this wasn’t removed." });
    expect(t.sent("notes_remove")).toHaveLength(0);
  });

  test("the app letting its connection go in the background keeps a waiting receipt waiting", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    const before = t.sylo.latest;
    t.chat.stop();
    // the turn ends while the app is away
    t.talk.says("Noted.");
    t.talk.rests();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(t.read()).toEqual([]);
    t.chat.start();
    await vi.waitFor(() => expect(t.sylo.latest).not.toBe(before));
    // and the sync brings its reply
    t.sylo.latest?.open();
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("a transcript that begins again takes the receipts of the messages it no longer has, as it takes their steps", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    expect(t.read()).toHaveLength(1);
    // your Sylo's transcript started over: its welcome is behind what this device held
    t.sylo.latestSeq = 0;
    await t.reconnect();
    expect(t.rows()).toEqual([]);
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("a transcript that begins again takes a row of receipts with the message it followed", async () => {
    const t = await signedIn();
    t.chat.send("I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    t.talk.rests();
    expect(t.rows().map((row) => (row.kind === "user" ? "you" : `sylo:${row.noted?.length ?? 0}`))).toEqual(["you", "sylo:1"]);
    t.sylo.latestSeq = 0;
    await t.reconnect();
    expect(t.rows()).toEqual([]);
    // not kept unseen for a message that may never come back
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("an erased side chat takes its receipts with it", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()), { thread: "side-1" });
    expect(t.read("side-1")).toHaveLength(1);
    t.sylo.say({ type: "thread_erased", seq: 3, at: AT, thread: "side-1" });
    expect(t.read("side-1")).toEqual([]);
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("a side chat erased while a receipt still waits for its reply takes that one too, and none shows there afterwards", async () => {
    const t = await signedIn();
    t.chat.send("In here: I like the aisle seat", { thread: "side-1" });
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    expect(t.receipts.wordsHeld).toEqual([AISLE]);
    t.sylo.say({ type: "thread_erased", seq: 2, at: AT, thread: "side-1" });
    expect(t.receipts.wordsHeld).toEqual([]);
    t.talk.rests();
    expect(t.rows("side-1")).toEqual([]);
    expect(t.rows()).toEqual([]);
  });
});

/** A receipt frame as a sync tells it (client protocol, rule 860): the note and how it stands now. */
const told = (extra: Record<string, unknown> = {}) =>
  Object.fromEntries(
    Object.entries({
      type: "receipt",
      kind: "note",
      target: "41",
      change: "added",
      version: 1,
      at: AT - MINUTE,
      turn: "turn-1",
      standing: "current",
      shown: { note: 41, version: 1, at: AT - MINUTE, by: "sylo", text: AISLE },
      ...extra,
    }).filter(([, value]) => value !== undefined),
  ) as ServerFrame;

describe("a sensitive fact on a receipt", () => {
  const PENICILLIN = "Dan is allergic to penicillin";
  const views = (t: Awaited<ReturnType<typeof signedIn>>) =>
    t.rows().flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []).map((each) => ({ data: each, view: receiptView(each, "Sylo") })));

  test("carries the mark from the note's frame, and its capsule hides the words with no subjects until shown", async () => {
    const t = await signedIn({ minor: SOURCES_MINOR });
    let id = 0;
    t.turn("I'm allergic to penicillin", "Noted.", () => {
      id = t.sylo.syloNotes(PENICILLIN, "Health", t.talk.where(), [{ name: "Dan", kind: "person" }], true);
    });
    const [card] = views(t);
    expect(card?.data.sensitive).toEqual({ note: String(id) });
    expect(card?.view).toMatchObject({ title: "Remembered", hidden: { note: String(id) }, acts: [{ label: "Remove" }] });
    expect(card?.view.text).toBeUndefined();
    expect(card?.view.chips).toBeUndefined();
    expect(card?.view.label).toBe("Remembered: A sensitive fact.");
    if (card === undefined) throw new Error("no receipt");
    const shown = receiptView(card.data, "Sylo", true);
    expect(shown.text).toBe(PENICILLIN);
    expect(shown.hidden).toBeUndefined();
    expect(landedSaid(card.data, "Sylo")).toBe("Sylo remembered a sensitive fact.");
  });

  test("a note that is not sensitive is drawn as it was", async () => {
    const t = await signedIn({ minor: SOURCES_MINOR });
    t.turn("I like the aisle seat", "Noted.", () => {
      t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    });
    const [card] = views(t);
    expect(card?.data.sensitive).toBeUndefined();
    expect(card?.view).toMatchObject({ text: AISLE });
  });

  test("a forgotten sensitive note's receipt keeps the mark its removal frame lacks", async () => {
    const t = await signedIn({ minor: SOURCES_MINOR });
    let id = 0;
    t.turn("I'm allergic to penicillin", "Noted.", () => {
      id = t.sylo.syloNotes(PENICILLIN, "Health", t.talk.where(), undefined, true);
    });
    t.turn("Forget that", "Done.", () => {
      t.sylo.syloForgets(id, t.talk.where());
    });
    const forgot = views(t).find((each) => each.data.what === "forgot");
    expect(forgot?.data.sensitive).toEqual({ note: String(id) });
    expect(forgot?.view.hidden).toBeDefined();
    expect(forgot?.view.text).toBeUndefined();
    expect(JSON.stringify(forgot?.view)).not.toContain("penicillin");
  });

  test("a card told again in a sync hides the words when its shown note carries the mark", async () => {
    const t = await signedIn({ minor: RECEIPTS_MINOR });
    const seq = t.talk.personSaid("I'm allergic to penicillin");
    t.talk.thinks();
    t.talk.lands("reply-away", "Noted.");
    t.talk.rests();
    t.sylo.latest?.say(told({ seq, shown: { note: 41, version: 1, at: AT - MINUTE, by: "sylo", text: PENICILLIN, sensitive: true } }));
    const [card] = views(t);
    expect(card?.data.sensitive).toEqual({ note: "41" });
    expect(card?.view.hidden).toBeDefined();
    expect(card?.view.text).toBeUndefined();
  });
});

describe("a card told again in a sync", () => {
  /** A device that holds a turn it did not hear live: the person's message, your Sylo's reply, nothing of the note. */
  async function away(reply = "Noted.") {
    const t = await signedIn({ minor: RECEIPTS_MINOR });
    const seq = t.talk.personSaid("I like the aisle seat");
    t.talk.thinks();
    t.talk.lands("reply-away", reply);
    t.talk.rests();
    return { t, seq };
  }

  test("a card for a turn this device was away for stands under that turn's reply, as it did", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq }));
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("a card told again for a change this device heard live is one card", async () => {
    const t = await signedIn({ minor: RECEIPTS_MINOR });
    let id = 0;
    t.turn("I like the aisle seat", "Noted.", () => {
      id = t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    });
    const before = t.read();
    t.sylo.latest?.say(told({ target: String(id), turn: t.talk.where().turn ?? "turn-1", shown: { note: id, version: 1, at: AT, by: "sylo", text: AISLE } }));
    await t.reconnect();
    t.sylo.latest?.say(told({ target: String(id), turn: t.talk.where().turn ?? "turn-1", shown: { note: id, version: 1, at: AT, by: "sylo", text: AISLE } }));
    expect(t.read()).toEqual(before);
  });

  test("a first save told again at the version its note reads at now (it only gained a topic or a mark) stands as Remembered, never 'changed since', and is one card with the live one", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq, version: 2, shown: { note: 41, version: 2, at: AT - MINUTE, by: "sylo", text: AISLE, topic: "travel" } }));
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    // one that gained the mark is told with no words, and says nothing of a change
    const marked = await away();
    marked.t.sylo.latest?.say(told({ seq: marked.seq, shown: undefined }));
    expect(marked.t.read()[0]?.receipts?.[0]?.line).toBeUndefined();
    // heard live at the first version, then told again at the later one this device missed: still one card
    const live = await signedIn({ minor: RECEIPTS_MINOR });
    let id = 0;
    live.turn("I like the aisle seat", "Noted.", () => {
      id = live.sylo.syloNotes(AISLE, undefined, live.talk.where());
    });
    const before = live.read();
    const turn = live.talk.where().turn ?? "turn-1";
    live.sylo.latest?.say(told({ target: String(id), turn, version: 2, shown: { note: id, version: 2, at: AT, by: "sylo", text: AISLE, topic: "travel" } }));
    expect(live.read()).toEqual(before);
  });

  test("a card whose fact is out of the facts now stands where it did and says it was forgotten since, with no words and nothing to press", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq, standing: "gone", shown: undefined }));
    const [card] = t.read()[0]?.receipts ?? [];
    expect(card?.text).toBeUndefined();
    expect(card?.act).toBeUndefined();
    expect(card?.line).toBe("This fact was forgotten since.");
    expect(t.held()).not.toContain(AISLE);
  });

  test("a card whose fact changed since says so, and holds no words of it", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq, standing: "changed", shown: undefined }));
    const [card] = t.read()[0]?.receipts ?? [];
    expect(card?.line).toBe("This fact was changed since.");
    expect(card?.text).toBeUndefined();
    expect(card?.act).toBeUndefined();
  });

  test("a card for a fact your Sylo forgot, still forgotten, says Forgot and offers no way back", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq, change: "forgot", version: 2, shown: undefined }));
    const [card] = t.read()[0]?.receipts ?? [];
    expect(card?.title).toBe("Forgot");
    expect(card?.act).toBeUndefined();
  });

  test("a turn that wrote nothing has its card after the person's message it answered", async () => {
    const t = await signedIn({ minor: RECEIPTS_MINOR });
    const seq = t.talk.personSaid("I like the aisle seat");
    t.sylo.latest?.say(told({ seq }));
    const kinds = t.rows().map((row) => (row.kind === "user" ? "you" : `sylo:${row.noted?.length ?? 0}`));
    expect(kinds).toEqual(["you", "sylo:1"]);
  });

  test("a card for a message this device does not hold is dropped, not drawn at the end", async () => {
    const { t } = await away();
    t.sylo.latest?.say(told({ seq: 999, turn: "turn-9" }));
    expect(t.read()).toEqual([]);
    expect(t.rows().map((row) => row.kind)).toEqual(["user", "assistant"]);
  });

  test("a kind this build does not know, and a card for a page, make no card here", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq, kind: "detail", target: "d-1", change: "saved", shown: { type: "email" } }));
    expect(t.read()).toEqual([]);
  });

  test("a card is told again to a device on every sync, and stays one card", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq }));
    await t.reconnect();
    t.sylo.latest?.say(told({ seq }));
    expect(t.read()[0]?.receipts).toHaveLength(1);
  });
});

describe("Remove, on a fact your Sylo added", () => {
  async function added() {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, "Travel", t.talk.where()));
    return t;
  }

  test("asks for that fact at the version and under the marker the receipt heard, says so until answered, then offers it back", async () => {
    const t = await added();
    const store = t.chat.notes.store;
    t.sylo.hold = true;
    t.receipts.remove(t.only().id);
    expect(t.sent("notes_remove")).toEqual([{ type: "notes_remove", opId: "op-1", store, notes: [{ note: 3, version: 1 }] }]);
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE, pending: "Removing…" });
    // a second press, and a third, ask for nothing more
    t.receipts.remove(t.only().id);
    t.receipts.remove(t.only().id);
    expect(t.sent("notes_remove")).toHaveLength(1);
    t.sylo.release();
    expect(t.only().read).toEqual({ title: "Removed", text: AISLE, act: "Put back" });
    expect(t.sylo.notes.map((note) => note.text)).not.toContain(AISLE);
  });

  test("hands the words to the facts' own shelf: Mepedia's bar offers the same fact back until the same moment", async () => {
    const t = await added();
    await vi.advanceTimersByTimeAsync(MINUTE);
    t.receipts.remove(t.only().id);
    // ten minutes from when the removal was sent, a few seconds less
    expect(t.noted.getState().putBack).toEqual({ count: 1, until: AT + MINUTE + WINDOW, putting: false });
    expect(t.noted.putBacks.of(3, t.chat.notes.store ?? "")).toEqual({ text: AISLE, topic: "Travel", until: AT + MINUTE + WINDOW, putting: false });
    // and the holder itself keeps none of them
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("a removal answered late is offered back for what is left of ten minutes from when it was sent, and one answered too late isn't", async () => {
    const t = await added();
    t.sylo.hold = true;
    t.receipts.remove(t.only().id);
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    t.sylo.release();
    expect(t.only().read).toEqual({ title: "Removed", text: AISLE, act: "Put back" });
    expect(t.noted.getState().putBack).toMatchObject({ count: 1, until: AT + WINDOW });
    // and another, answered after its own ten minutes: removed, with nothing held to put back
    t.sylo.hold = false;
    t.turn("And the window on short ones", "Noted.", () => t.sylo.syloNotes("Window on short flights", undefined, t.talk.where()));
    const second = t
      .rows()
      .flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []))
      .at(-1);
    t.sylo.hold = true;
    t.receipts.remove(second?.id ?? "");
    await vi.advanceTimersByTimeAsync(WINDOW + 1000);
    t.sylo.release();
    expect(t.read().at(-1)?.receipts).toEqual([{ title: "Removed", line: "It can’t be put back from this device." }]);
    expect(t.held()).not.toContain("Window on short flights");
  });

  test("Put back sends the fact's words once, under the same marker, and the receipt and the bar both say it is back", async () => {
    const t = await added();
    const store = t.chat.notes.store;
    t.receipts.remove(t.only().id);
    t.sylo.hold = true;
    t.receipts.putBack(t.only().id);
    expect(t.only().read).toEqual({ title: "Removed", text: AISLE, pending: "Putting back…" });
    expect(t.noted.getState().putBack).toMatchObject({ putting: true });
    // the receipt again, and the bar's own Put back, while it is on its way
    t.receipts.putBack(t.only().id);
    t.noted.does.putBack();
    expect(t.sent("note_restore")).toEqual([{ type: "note_restore", opId: "put-1", store, note: 3, text: AISLE, topic: "Travel" }]);
    t.sylo.release();
    expect(t.only().read).toEqual({ title: "Put back", text: AISLE });
    expect(t.noted.getState().putBack).toBeUndefined();
    expect(t.sylo.notes.map((note) => note.text)).toContain(AISLE);
    // and there is nothing more to press from here: a put-back can't be pressed into a removal
    t.receipts.remove(t.only().id);
    t.receipts.putBack(t.only().id);
    expect(t.sent("notes_remove")).toHaveLength(1);
    expect(t.sent("note_restore")).toHaveLength(1);
  });

  test("a put-back from Mepedia's bar turns the receipt too", async () => {
    const t = await added();
    t.receipts.remove(t.only().id);
    t.noted.does.putBack();
    expect(t.only().read).toEqual({ title: "Put back", text: AISLE });
    expect(t.sent("note_restore")).toHaveLength(1);
  });

  test("the bar dismissed lets go of the words, and the receipt offers nothing it can't do", async () => {
    const t = await added();
    t.receipts.remove(t.only().id);
    t.noted.does.dropPutBack();
    expect(t.only().read).toEqual({ title: "Removed", line: "It can’t be put back from this device." });
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toHaveLength(0);
    expect(t.held()).not.toContain(AISLE);
  });

  test("ten minutes after the removal was sent the words are nowhere on this device, and the receipt is a plain record", async () => {
    const t = await added();
    t.receipts.remove(t.only().id);
    await vi.advanceTimersByTimeAsync(WINDOW - 1000);
    expect(t.only().read).toEqual({ title: "Removed", text: AISLE, act: "Put back" });
    const draws = t.draws.count;
    await vi.advanceTimersByTimeAsync(1100);
    // the holder said to draw again as the time ran out, with nothing pressed
    expect(t.draws.count).toBeGreaterThan(draws);
    expect(t.only().read).toEqual({ title: "Removed", line: "It can’t be put back from this device." });
    expect(t.held()).not.toContain(AISLE);
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toHaveLength(0);
  });

  test("a fact your Sylo says changed, when asked, is shown as it is with Remove again, at the version shown", async () => {
    const t = await added();
    // the note moved to version 2 at your Sylo and this device was never told: the removal is refused, with the note as it is
    const stale = t.only().id;
    t.sylo.correctsUntold(3, "Prefers the window seat");
    t.receipts.remove(stale);
    expect(t.only().read).toEqual({
      title: "Remembered",
      text: "Prefers the window seat",
      act: "Remove",
      line: "This fact changed since, so it wasn’t removed. It reads as shown now.",
    });
    expect(t.held()).not.toContain(AISLE);
    t.receipts.remove(stale);
    expect(t.sent("notes_remove").at(-1)).toMatchObject({ notes: [{ note: 3, version: 2 }] });
    expect(t.only().read).toEqual({ title: "Removed", text: "Prefers the window seat", act: "Put back" });
  });

  test("a fact already forgotten elsewhere, unheard, says so and offers no put-back that isn't this device's", async () => {
    const t = await added();
    // gone at your Sylo with this device never told
    t.sylo.forgetsUntold(3);
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({ title: "Remembered", line: "This fact was forgotten since." });
    expect(t.noted.getState().putBack).toBeUndefined();
    expect(t.held()).not.toContain(AISLE);
  });

  test("says why when your Sylo is busy, sealed or turns it down, and keeps the way back", async () => {
    const t = await added();
    t.sylo.refuse = () => "busy";
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({
      title: "Remembered",
      text: AISLE,
      act: "Remove",
      line: "Sylo is busy just now, so this wasn’t removed. Try again in a moment.",
    });
    t.sylo.refuse = () => "refused";
    t.receipts.remove(t.only().id);
    expect(t.only().read.line).toBe("Sylo didn’t remove this.");
    t.sylo.refuse = undefined;
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({ title: "Removed", text: AISLE, act: "Put back" });
  });

  test("a removal on its way across a lost connection says it is kept and sent, then lands", async () => {
    const t = await added();
    t.sylo.mute = () => true;
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE, pending: "Removing…" });
    await vi.advanceTimersByTimeAsync(SLOW_MS + 50);
    expect(t.only().read.line).toBe("Still waiting for Sylo to answer…");
    t.sylo.latest?.drop();
    expect(t.only().read.line).toBe("Not connected. This is kept here and sent when this device is back.");
    t.sylo.mute = undefined;
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.only().read).toEqual({ title: "Removed", text: AISLE, act: "Put back" });
    // sent again on the new connection, as the one op
    expect(t.sent("notes_remove").map((frame) => (frame.type === "notes_remove" ? frame.opId : ""))).toEqual(["op-1", "op-1"]);
  });

  test("a sealed Sylo keeps the removal waiting for keys, and the receipt says so as soon as your Sylo does", async () => {
    const t = await added();
    t.sylo.sealed = true;
    const draws = t.draws.count;
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({
      title: "Remembered",
      text: AISLE,
      pending: "Removing…",
      line: "Sylo is sealed and can’t take this yet. It goes through once it can.",
    });
    // said because the holder drew again when your Sylo answered, not because something else happened to
    expect(t.draws.count).toBeGreaterThan(draws + 1);
    expect(t.sylo.notes.map((note) => note.text)).toContain(AISLE);
  });

  test("a removal never answered ends in words, with no words of the fact and nothing to press", async () => {
    const t = await added();
    t.sylo.mute = () => true;
    t.receipts.remove(t.only().id);
    // The device is away for the twelve hours an op is held for (rule 148), as a phone put in a pocket is: the clock moves and its timers do not run. Running them
    // was thousands of keepalives (one every three seconds of the clock), which a busy machine took longer than the test's five seconds to get through.
    vi.setSystemTime(Date.now() + NOTE_OP_GIVE_UP_MS + MINUTE);
    await t.reconnect();
    expect(t.only().read).toEqual({ title: "Remembered", line: "Couldn’t confirm this was removed. Mepedia shows what is kept." });
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("heard forgotten elsewhere while a removal from here goes unanswered: its words go with the ten minutes, answer or no answer", async () => {
    const t = await added();
    const store = t.chat.notes.store ?? "";
    t.sylo.mute = (frame) => frame.type === "notes_remove" && frame.opId === "op-1";
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE, pending: "Removing…" });
    // another device forgets it meanwhile, and this one hears
    t.sylo.took(t.sylo.latest as never, { type: "notes_remove", opId: "elsewhere-1", store, notes: [{ note: 3, version: 1 }] });
    expect(t.sylo.notes.some((note) => note.note === 3)).toBe(false);
    await vi.advanceTimersByTimeAsync(WINDOW + 50);
    expect(t.only().read).toEqual({ title: "Remembered", pending: "Removing…", line: "Still waiting for Sylo to answer…" });
    expect(t.receipts.wordsHeld).toEqual([]);
    expect(JSON.stringify(t.rows())).not.toContain(AISLE);
  });

  test("the facts read again from another store end the way back: nothing is sent under the old marker, and no word stays", async () => {
    const t = await added();
    const id = t.only().id;
    t.sylo.startAgain([{ text: "Another store’s fact" }, { text: "And another" }, { text: "A third, under the same id" }]);
    expect(t.only().read).toEqual({ title: "Remembered", line: "Your facts were read again from Sylo, so this can’t be taken back from here." });
    t.receipts.remove(id);
    expect(t.sent("notes_remove")).toHaveLength(0);
    expect(t.held()).not.toContain(AISLE);
    expect(t.sylo.notes).toHaveLength(3);
  });

  test("the person forgetting it in Mepedia is heard: the receipt says so, shows no words, and the bar alone offers it back", async () => {
    const t = await added();
    t.noted.subscribe(() => undefined);
    const line = t.noted.getState().lines.find((each) => each.text === AISLE);
    if (line === undefined) throw new Error("not listed");
    t.noted.does.forget(line);
    expect(t.only().read).toEqual({ title: "Remembered", line: "This fact was forgotten since." });
    expect(t.noted.getState().putBack).toMatchObject({ count: 1 });
    expect(t.receipts.wordsHeld).toEqual([]);
    // the receipt isn't the removal, so nothing asked of it puts the note back, though the shelf holds its words
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toHaveLength(0);
    // put back from the bar: the receipt has said its piece, and offers nothing
    t.noted.does.putBack();
    expect(t.only().read).toEqual({ title: "Remembered", line: "This fact was forgotten since." });
  });
});

describe("Undo, on a fact your Sylo changed", () => {
  async function changed() {
    const t = await signedIn();
    t.turn("I moved to Lisbon", "Updated.", () => t.sylo.syloCorrects(2, LISBON, t.talk.where()));
    return t;
  }

  test("shows the fact as it reads now, and never the words before", async () => {
    const t = await changed();
    expect(t.only().read).toEqual({ title: "Changed", text: LISBON, act: "Undo" });
    // the words before are held for Undo and are on no row, in no list, and in nothing the chat's store gives
    expect(JSON.stringify([t.rows(), t.chat.getSnapshot(), t.chat.notes.notes, [...t.chat.notes.ops], t.noted.getState()])).not.toContain(PORTO);
    expect(t.receipts.wordsHeld).toContain(PORTO);
  });

  test("changes it back from the version and under the marker the receipt heard, with the words it held, and lets go of them", async () => {
    const t = await changed();
    const store = t.chat.notes.store;
    t.sylo.hold = true;
    t.receipts.undo(t.only().id);
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toEqual([{ type: "note_edit", opId: "op-1", store, note: 2, version: 2, text: PORTO }]);
    expect(t.only().read).toEqual({ title: "Changed", text: LISBON, pending: "Undoing…" });
    t.sylo.release();
    // the note as it is now: the words it had before, which are its own again
    expect(t.only().read).toEqual({ title: "Changed back", text: PORTO });
    expect(t.sylo.notes.find((note) => note.note === 2)).toMatchObject({ text: PORTO, version: 3 });
    expect(t.held()).not.toContain(LISBON);
    // one copy of the words is left: the note as it reads. The ones held for Undo were let go as it landed
    expect(t.receipts.wordsHeld).toEqual([PORTO, "Home"]);
    // nothing more to press: an Undo can't be pressed into anything else
    t.receipts.undo(t.only().id);
    t.receipts.remove(t.only().id);
    expect(t.sent("note_edit")).toHaveLength(1);
    expect(t.sent("notes_remove")).toHaveLength(0);
  });

  test("puts back the topic too, and takes away one the fact didn't have", async () => {
    const t = await signedIn({ notes: [{ text: "Lives in Porto" }] });
    t.turn("Hello", "Updated.", () => {
      t.sylo.say(
        {
          type: "note",
          note: 1,
          version: 2,
          at: AT,
          by: "sylo",
          text: "Lives in Porto",
          topic: "Home",
          changed: AT,
          cause: "turn",
          was: { text: "Lives in Porto" },
        },
        { type: "notes", store: t.chat.notes.store ?? "", count: 1, changed: AT + 5, after: AT },
      );
    });
    t.sylo.mute = () => true;
    t.receipts.undo(t.only().id);
    // only what differs is sent: the words are the same, and an empty topic takes the new one away
    expect(t.sent("note_edit")).toEqual([{ type: "note_edit", opId: "op-1", store: t.chat.notes.store, note: 1, version: 2, topic: "" }]);
  });

  test("ten minutes after the change the words before are let go: the receipt stays, with the fact as it reads and nothing to press", async () => {
    const t = await changed();
    await vi.advanceTimersByTimeAsync(WINDOW - 1000);
    expect(t.only().read).toEqual({ title: "Changed", text: LISBON, act: "Undo" });
    const draws = t.draws.count;
    await vi.advanceTimersByTimeAsync(1100);
    expect(t.draws.count).toBeGreaterThan(draws);
    expect(t.only().read).toEqual({ title: "Changed", text: LISBON });
    expect(t.held()).not.toContain(PORTO);
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toHaveLength(0);
  });

  test("the words before are let go whenever the rows are built past their time, timer or no timer", async () => {
    const t = await changed();
    // the clock moved on with no timer run, as in an app just back from the background
    vi.setSystemTime(AT + WINDOW);
    expect(t.only().read).toEqual({ title: "Changed", text: LISBON });
    expect(t.receipts.wordsHeld).toEqual([LISBON, "Home"]);
  });

  test("a press at the very end of the ten minutes sends nothing", async () => {
    const t = await changed();
    const id = t.only().id;
    vi.setSystemTime(AT + WINDOW);
    t.receipts.undo(id);
    expect(t.sent("note_edit")).toHaveLength(0);
    expect(t.receipts.wordsHeld).not.toContain(PORTO);
  });

  test("a fact changed again since, heard live, ends Undo and takes the words this receipt showed", async () => {
    const t = await changed();
    t.sylo.elsewhereCorrects(2, "Lives in Faro");
    expect(t.only().read).toEqual({ title: "Changed", line: "This fact was changed since." });
    expect(t.held()).not.toContain(PORTO);
    expect(t.receipts.wordsHeld).toEqual([]);
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toHaveLength(0);
  });

  test("a fact changed again and unheard isn't undone: your Sylo says so, the fact is shown as it is, and the words before go", async () => {
    const t = await changed();
    t.sylo.correctsUntold(2, "Lives in Faro");
    t.receipts.undo(t.only().id);
    expect(t.only().read).toEqual({
      title: "Changed",
      text: "Lives in Faro",
      line: "This fact changed again since, so it wasn’t undone. It reads as shown now.",
    });
    expect(t.held()).not.toContain(PORTO);
    expect(t.sylo.notes.find((note) => note.note === 2)?.text).toBe("Lives in Faro");
  });

  test("a fact forgotten since isn't undone, and says so", async () => {
    const t = await changed();
    t.sylo.forgetsUntold(2);
    t.receipts.undo(t.only().id);
    expect(t.only().read).toEqual({ title: "Changed", line: "This fact was forgotten since, so it wasn’t undone." });
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("not connected, nothing is sent, the words before stay for another try, and still go on time", async () => {
    const t = await changed();
    t.sylo.latest?.drop();
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toHaveLength(0);
    expect(t.only().read).toEqual({ title: "Changed", text: LISBON, act: "Undo", line: "Not connected, so this wasn’t undone." });
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    t.receipts.undo(t.only().id);
    expect(t.only().read).toEqual({ title: "Changed back", text: PORTO });
  });

  test("your Sylo busy: said, and Undo stays while the words do", async () => {
    const t = await changed();
    t.sylo.refuse = () => "busy";
    t.receipts.undo(t.only().id);
    expect(t.only().read).toEqual({
      title: "Changed",
      text: LISBON,
      act: "Undo",
      line: "Sylo is busy just now, so this wasn’t undone. Try again in a moment.",
    });
    await vi.advanceTimersByTimeAsync(WINDOW + 100);
    expect(t.only().read.act).toBeUndefined();
    expect(t.receipts.wordsHeld).not.toContain(PORTO);
  });

  test("the facts read again from another store end Undo: the words before go with the fact's own, and nothing is sent", async () => {
    const t = await changed();
    const id = t.only().id;
    t.sylo.startAgain([{ text: "Another store’s fact" }, { text: "And another, under the same id" }]);
    expect(t.only().read).toEqual({ title: "Changed", line: "Your facts were read again from Sylo, so this can’t be taken back from here." });
    expect(t.receipts.wordsHeld).toEqual([]);
    t.receipts.undo(id);
    expect(t.sent("note_edit")).toHaveLength(0);
    expect(t.sylo.notes.map((note) => note.text)).toEqual(["Another store’s fact", "And another, under the same id"]);
  });

  test("a frame with a turn and the words before, where the words are what they were, makes no Changed receipt", async () => {
    const t = await signedIn();
    // the words before are the words now: nothing changed, so nothing is told, and no Undo could ask your Sylo for nothing
    t.turn("I still live in Porto", "Noted.", () => t.sylo.syloCorrects(2, PORTO, t.talk.where()));
    expect(t.receipts.wordsHeld).toEqual([]);
    expect(t.read().flatMap((each) => each.receipts.map((receipt) => receipt.title))).not.toContain("Changed");
    expect(t.sent("note_edit")).toEqual([]);
  });

  test("your Sylo correcting a fact it added earlier leaves the earlier receipt with no words and no Remove", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    t.turn("The window, I meant", "Changed.", () => t.sylo.syloCorrects(3, "Prefers the window seat", t.talk.where()));
    expect(t.read()).toEqual([
      { under: "Noted.", receipts: [{ title: "Remembered", line: "This fact was changed since." }] },
      { under: "Changed.", receipts: [{ title: "Changed", text: "Prefers the window seat", act: "Undo" }] },
    ]);
    // the words before are held once, for the one Undo: the earlier receipt's copy of them is gone
    expect(t.receipts.wordsHeld).toEqual(["Prefers the window seat", AISLE]);
  });
});

describe("Put back, on a fact your Sylo forgot", () => {
  async function forgot() {
    const t = await signedIn();
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.syloForgets(2, t.talk.where()));
    return t;
  }

  test("shows the fact's words from the facts' own shelf, where Mepedia's bar offers the same fact until the same moment", async () => {
    const t = await forgot();
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back" });
    expect(t.noted.getState().putBack).toEqual({ count: 1, until: AT + WINDOW, putting: false });
    // held in that one place: the holder has none of them
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("puts it back with the words held, under the marker the receipt heard", async () => {
    const t = await forgot();
    const store = t.chat.notes.store;
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toEqual([{ type: "note_restore", opId: "put-1", store, note: 2, text: PORTO, topic: "Home" }]);
    expect(t.only().read).toEqual({ title: "Put back", text: PORTO });
    expect(t.noted.getState().putBack).toBeUndefined();
  });

  test("ten minutes on, the words are nowhere on this device and the receipt says it can't be put back from here", async () => {
    const t = await forgot();
    await vi.advanceTimersByTimeAsync(WINDOW - 1000);
    expect(t.only().read.act).toBe("Put back");
    await vi.advanceTimersByTimeAsync(1100);
    expect(t.only().read).toEqual({ title: "Forgot", line: "It can’t be put back from this device." });
    expect(t.held()).not.toContain(PORTO);
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toHaveLength(0);
  });

  test("past their time the words are on no row built again, timer or no timer, though nothing else has changed", async () => {
    const t = await forgot();
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back" });
    // the clock moved on with no timer run and nothing said by your Sylo, as in an app just back from the background
    vi.setSystemTime(AT + WINDOW);
    expect(t.only().read).toEqual({ title: "Forgot", line: "It can’t be put back from this device." });
    expect(JSON.stringify(t.rows())).not.toContain(PORTO);
  });

  test("a removal heard late leaves what is left of your Sylo's ten minutes, counted from the removal", async () => {
    const t = await signedIn();
    const store = t.chat.notes.store ?? "";
    t.sylo.forgetsUntold(2);
    // told three minutes after it was made: the frame says when the note went
    const late = { type: "note", note: 2, version: 2, gone: AT - 3 * MINUTE, cause: "turn", was: { text: PORTO, topic: "Home" } } as const;
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.say(late));
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back" });
    expect(t.noted.putBacks.of(2, store)?.until).toBe(AT - 3 * MINUTE + WINDOW);
    await vi.advanceTimersByTimeAsync(WINDOW - 3 * MINUTE + 50);
    expect(t.only().read).toEqual({ title: "Forgot", line: "It can’t be put back from this device." });
    expect(t.held()).not.toContain(PORTO);
  });

  test("a removal heard more than ten minutes late offers nothing, and none of its words are held", async () => {
    const t = await signedIn();
    t.sylo.forgetsUntold(2);
    const late = { type: "note", note: 2, version: 2, gone: AT - 11 * MINUTE, cause: "turn", was: { text: PORTO, topic: "Home" } } as const;
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.say(late));
    expect(t.only().read).toEqual({ title: "Forgot", line: "It can’t be put back from this device." });
    expect(t.held()).not.toContain(PORTO);
  });

  test("a device whose clock is behind your Sylo's counts from when it heard, never longer", async () => {
    const t = await signedIn();
    const store = t.chat.notes.store ?? "";
    t.sylo.forgetsUntold(2);
    const ahead = { type: "note", note: 2, version: 2, gone: AT + 4 * MINUTE, cause: "turn", was: { text: PORTO, topic: "Home" } } as const;
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.say(ahead));
    expect(t.noted.putBacks.of(2, store)?.until).toBe(AT + WINDOW);
  });

  test("too late at your Sylo is said in the list's own words, and the offer ends", async () => {
    const t = await forgot();
    t.sylo.refuse = (frame) => (frame.type === "note_restore" ? "gone" : undefined);
    t.receipts.putBack(t.only().id);
    expect(t.only().read).toEqual({ title: "Forgot", line: "It was too late to put that fact back: ten minutes had passed." });
    expect(t.held()).not.toContain(PORTO);
  });

  test("not connected: said, nothing sent, and it can be tried again", async () => {
    const t = await forgot();
    t.sylo.latest?.drop();
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toHaveLength(0);
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back", line: "Not connected, so nothing was put back." });
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    t.receipts.putBack(t.only().id);
    expect(t.only().read).toEqual({ title: "Put back", text: PORTO });
  });

  test("a put-back on its way across a lost connection says so", async () => {
    const t = await forgot();
    t.sylo.mute = () => true;
    t.receipts.putBack(t.only().id);
    t.sylo.latest?.drop();
    expect(t.only().read).toEqual({
      title: "Forgot",
      text: PORTO,
      pending: "Putting back…",
      line: "Not connected. This is kept here and sent when this device is back.",
    });
  });

  test("the facts read again from another store end the offer, on the receipt and on the bar alike", async () => {
    const t = await forgot();
    t.sylo.startAgain([{ text: "Another store’s fact" }, { text: "And another, under the same id" }]);
    expect(t.only().read).toEqual({ title: "Forgot", line: "Your facts were read again from Sylo, so this can’t be taken back from here." });
    expect(t.noted.putBacks.of(2, "pretend-store-1")).toBeUndefined();
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toHaveLength(0);
    expect(t.held()).not.toContain(PORTO);
  });

  test("a forgotten fact whose event carried no words offers nothing", async () => {
    const t = await signedIn();
    t.turn("Forget where I live", "Forgotten.", () => {
      t.sylo.say({ type: "note", note: 2, version: 2, gone: AT, cause: "turn" });
    });
    expect(t.only().read).toEqual({ title: "Forgot", line: "It can’t be put back from this device." });
  });

  test("put back from another device, which was sent the same words: the receipt says so, and Mepedia's bar stops offering a fact that is kept", async () => {
    const t = await forgot();
    const store = t.chat.notes.store ?? "";
    expect(t.noted.getState().putBack).toMatchObject({ count: 1 });
    t.sylo.took(t.sylo.latest as never, { type: "note_restore", opId: "elsewhere-1", store, note: 2, text: PORTO, topic: "Home" });
    expect(t.only().read).toEqual({ title: "Put back", text: PORTO });
    // the shelf held the words for a put-back that is no longer needed: they are the note's own again, and the bar goes
    expect(t.noted.putBacks.of(2, store)).toBeUndefined();
    expect(t.noted.getState().putBack).toBeUndefined();
    // and nothing on this device asks for it again
    t.noted.does.putBack();
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toEqual([]);
  });

  test("a fact that is kept, told again as it is (a put-back asked twice), leaves its receipt saying what it said", async () => {
    const t = await forgot();
    t.receipts.putBack(t.only().id);
    expect(t.only().read).toEqual({ title: "Put back", text: PORTO });
    const kept = t.sylo.notes.find((note) => note.note === 2);
    if (kept === undefined) throw new Error("not put back");
    // your Sylo answers a put-back of a note already kept by sending the note as it is, at the version it has
    t.sylo.say({ type: "note", ...kept, cause: "device" });
    expect(t.only().read).toEqual({ title: "Put back", text: PORTO });
  });

  test("your Sylo forgetting a fact it added earlier leaves the earlier receipt with no words, and one put-back between them", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    t.turn("Forget that", "Forgotten.", () => t.sylo.syloForgets(3, t.talk.where()));
    expect(t.read()).toEqual([
      { under: "Noted.", receipts: [{ title: "Remembered", line: "This fact was forgotten since." }] },
      { under: "Forgotten.", receipts: [{ title: "Forgot", text: AISLE, act: "Put back" }] },
    ]);
    expect(t.noted.getState().putBack).toMatchObject({ count: 1 });
  });
});

describe("a forgotten fact's subjects", () => {
  const ana: NoteSubject = { name: "Ana", kind: "person" };

  test("go back with its put-back from the receipt, as your Sylo said it was about them", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana] }] });
    t.turn("Forget where Ana lives", "Forgotten.", () => t.sylo.syloForgets(1, t.talk.where()));
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back" });
    expect(t.noted.putBacks.of(1, t.chat.notes.store ?? "")).toMatchObject({ text: PORTO, about: [ana] });
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toEqual([{ type: "note_restore", opId: "put-1", store: t.chat.notes.store, note: 1, text: PORTO, about: [ana] }]);
    expect(t.sylo.notes[0]).toMatchObject({ note: 1, text: PORTO, about: [ana] });
  });
});

describe("a fact your Sylo added about someone", () => {
  const ana: NoteSubject = { name: "Ana", kind: "person" };

  test("goes back with its subjects when removed from the receipt and put back, and the receipt lets go of them with its words", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR });
    t.turn("Ana likes the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, "Travel", t.talk.where(), [ana]));
    expect(t.receipts.wordsHeld).toEqual([AISLE, "Travel", "Ana"]);
    t.receipts.remove(t.only().id);
    expect(t.noted.putBacks.of(3, t.chat.notes.store ?? "")).toMatchObject({ text: AISLE, topic: "Travel", about: [ana] });
    expect(t.receipts.wordsHeld).toEqual([]);
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toEqual([
      { type: "note_restore", opId: "put-1", store: t.chat.notes.store, note: 3, text: AISLE, topic: "Travel", about: [ana] },
    ]);
    expect(t.sylo.notes.find((note) => note.note === 3)).toMatchObject({ text: AISLE, about: [ana] });
  });
});

describe("who or what a receipt's fact is about", () => {
  const ana: NoteSubject = { name: "Ana", kind: "person" };
  const maya: NoteSubject = { name: "Maya", kind: "person" };
  const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };
  /** The receipt's subjects as a person reads them: each name, and "›" where it opens a page. */
  const chips = (receipt: { about?: readonly { name: string; page: boolean }[] }) =>
    (receipt.about ?? []).map((subject) => `${subject.name}${subject.page ? " ›" : ""}`).join(" · ");

  test("a fact your Sylo remembered shows who or what it is about, each opening its page, for as long as its words show", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR });
    t.turn("We both like the aisle", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where(), [ana, lisbon]));
    expect(chips(t.only().data)).toBe("Ana › · Lisbon ›");
    expect(receiptView(t.only().data, "Sylo").chips?.map((chip) => chip.label)).toEqual(["Open Ana, person", "Open Lisbon, place"]);
    // the note changed elsewhere: no words, so no subjects either
    t.sylo.elsewhereCorrects(3, "Prefers the window seat");
    expect(t.only().read).toEqual({ title: "Remembered", line: "This fact was changed since." });
    expect(t.only().data.about).toBeUndefined();
  });

  test("a fact the turn remembered and then filed, as your Sylo files one it named no one for once the turn ends, stays one Remembered about them", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR });
    const wife = "Their wife is Ana";
    let where = t.talk.where();
    t.turn("Remember my wife's name, Ana", "Noted.", () => {
      where = t.talk.where();
      t.sylo.syloNotes(wife, undefined, where);
    });
    expect(where.turn).toBeDefined();
    // the turn is over: the filing is told as that turn's change, with the words before
    t.sylo.syloFiles(3, [ana], where);
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: wife, act: "Remove" }] }]);
    expect(chips(t.only().data)).toBe("Ana ›");
    // told again, as after a reconnect: still the one receipt
    const filed = t.sylo.notes.find((note) => note.note === 3);
    t.sylo.say({ type: "note", ...filed, cause: "turn", was: { text: wife }, ...where } as never);
    expect(t.read()[0]?.receipts).toHaveLength(1);
    // Remove names the note as the filing left it
    t.receipts.remove(t.only().id);
    expect(t.sent("notes_remove")).toEqual([{ type: "notes_remove", opId: "op-1", store: t.chat.notes.store, notes: [{ note: 3, version: 2 }] }]);
  });

  test("a later turn filing a fact an earlier one remembered still has a receipt of its own", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR });
    t.turn("Remember my wife's name, Ana", "Noted.", () => t.sylo.syloNotes("Their wife is Ana", undefined, t.talk.where()));
    t.turn("File that under Ana", "Filed.", () => t.sylo.syloFiles(3, [ana], t.talk.where()));
    expect(t.read()).toEqual([
      { under: "Noted.", receipts: [{ title: "Remembered", line: "This fact was changed since." }] },
      { under: "Filed.", receipts: [{ title: "Filed under Ana", text: "Their wife is Ana", act: "Undo" }] },
    ]);
  });

  test("a fact filed under someone says so, offers Undo, and Undo takes the subject off again", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR });
    const changed = t.sylo.notes.find((note) => note.note === 2)?.changed;
    t.turn("File that one", "Filed.", () => t.sylo.syloFiles(2, [ana], t.talk.where()));
    // as the store does it: subjects alone leave `changed` as it was (rule 182)
    expect(t.sylo.notes.find((note) => note.note === 2)?.changed).toBe(changed);
    expect(t.only().read).toEqual({ title: "Filed under Ana", text: PORTO, act: "Undo" });
    expect(chips(t.only().data)).toBe("Ana ›");
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toEqual([{ type: "note_edit", opId: "op-1", store: t.chat.notes.store, note: 2, version: 2, about: [] }]);
    expect(t.only().read).toEqual({ title: "Changed back", text: PORTO });
    expect(t.sylo.notes.find((note) => note.note === 2)?.about).toBeUndefined();
    expect(t.only().data.about).toBeUndefined();
  });

  test("a fact moved from one subject to another names both while the words before are held, then only where it went", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana] }] });
    t.turn("It was the other one", "Moved.", () => t.sylo.syloFiles(1, [maya], t.talk.where()));
    expect(t.only().read).toEqual({ title: "Moved from Ana to Maya", text: PORTO, act: "Undo" });
    expect(chips(t.only().data)).toBe("Maya ›");
    // the subjects before are the words before's: they go when those do, and the receipt no longer names them
    await vi.advanceTimersByTimeAsync(WINDOW + 100);
    expect(t.only().read).toEqual({ title: "Moved to Maya", text: PORTO });
    expect(t.receipts.wordsHeld).not.toContain("Ana");
    expect(JSON.stringify(t.rows())).not.toContain("Ana");
  });

  test("a move whose Undo finds the fact changed again says what the fact is now, and no longer what the move did", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana] }] });
    t.turn("It was the other one", "Moved.", () => t.sylo.syloFiles(1, [maya, lisbon], t.talk.where()));
    expect(t.only().read).toEqual({ title: "Moved from Ana to Maya and Lisbon", text: PORTO, act: "Undo" });
    // another device changes the note just before the Undo reaches your Sylo, and this device hears it
    t.sylo.refuse = () => {
      t.sylo.refuse = undefined;
      t.sylo.elsewhereCorrects(1, LISBON);
      return undefined;
    };
    t.receipts.undo(t.only().id);
    expect(t.only().read).toEqual({
      title: "Changed",
      text: LISBON,
      line: "This fact changed again since, so it wasn’t undone. It reads as shown now.",
    });
    expect(t.only().data.filing).toBeUndefined();
  });

  test("Undo of a move puts the subjects back as they were, in their order", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana, lisbon] }] });
    t.turn("Lisbon first", "Done.", () => t.sylo.syloFiles(1, [lisbon, ana], t.talk.where()));
    expect(t.only().read).toEqual({ title: "Now mainly about Lisbon", text: PORTO, act: "Undo" });
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toEqual([{ type: "note_edit", opId: "op-1", store: t.chat.notes.store, note: 1, version: 2, about: [ana, lisbon] }]);
    expect(t.sylo.notes.find((note) => note.note === 1)?.about).toEqual([ana, lisbon]);
  });

  test("a change that leaves the main subject and only reorders the others is a plain change, never 'Now mainly about' it (review)", async () => {
    const alfama: NoteSubject = { name: "Alfama", kind: "place" };
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana, lisbon, alfama] }] });
    t.turn("Alfama before Lisbon", "Done.", () => t.sylo.syloFiles(1, [ana, alfama, lisbon], t.talk.where()));
    expect(t.only().read).toEqual({ title: "Changed", text: PORTO, act: "Undo" });
    expect(t.only().data.filing).toBeUndefined();
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toEqual([{ type: "note_edit", opId: "op-1", store: t.chat.notes.store, note: 1, version: 2, about: [ana, lisbon, alfama] }]);
  });

  test("a move counted after the window names where the fact went, wherever it sits in the fact's list (review)", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana, lisbon] }] });
    t.turn("Maya, not Ana", "Moved.", () => t.sylo.syloFiles(1, [lisbon, maya], t.talk.where()));
    expect(t.only().read).toEqual({ title: "Moved from Ana to Maya", text: PORTO, act: "Undo" });
    await vi.advanceTimersByTimeAsync(WINDOW + 100);
    expect(t.only().read).toEqual({ title: "Moved to Maya", text: PORTO });
  });

  test("the session ending lets go of a move's names, the ones before with the rest (review)", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana] }] });
    t.turn("It was the other one", "Moved.", () => t.sylo.syloFiles(1, [maya], t.talk.where()));
    expect(t.only().read.title).toBe("Moved from Ana to Maya");
    t.receipts.unlink(t.chat);
    t.noted.unlink(t.chat);
    expect(t.receipts.wordsHeld).toEqual([]);
    expect(JSON.stringify(t.rows())).not.toMatch(/Ana|Maya/);
  });

  test("a change of words and subjects together is a change, and Undo gives both back", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana] }] });
    t.turn("She lives in Lisbon", "Updated.", () => t.sylo.syloCorrects(1, LISBON, t.talk.where(), [maya]));
    expect(t.only().read).toEqual({ title: "Changed", text: LISBON, act: "Undo" });
    expect(chips(t.only().data)).toBe("Maya ›");
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toEqual([{ type: "note_edit", opId: "op-1", store: t.chat.notes.store, note: 1, version: 2, text: PORTO, about: [ana] }]);
    expect(t.sylo.notes.find((note) => note.note === 1)).toMatchObject({ text: PORTO, about: [ana] });
  });

  test("a second change in the same turn leaves the first saying the fact changed since, and the second saying what it did", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: PORTO, about: [ana] }] });
    t.turn("She lives in Lisbon", "Updated.", () => {
      t.sylo.syloCorrects(1, LISBON, t.talk.where());
      t.sylo.syloFiles(1, [maya], t.talk.where());
    });
    const [words, filed] = t.read()[0]?.receipts ?? [];
    expect(words).toEqual({ title: "Changed", line: "This fact was changed since." });
    expect(filed).toEqual({ title: "Moved from Ana to Maya", text: LISBON, act: "Undo" });
  });

  test("a forgotten fact's subjects open a page only where another fact this device holds still names them", async () => {
    const t = await signedIn({
      minor: NOTE_SUBJECTS_MINOR,
      notes: [
        { text: PORTO, ago: 20 * MINUTE, about: [ana, lisbon] },
        { text: AISLE, ago: 3 * 60 * MINUTE, about: [ana] },
      ],
    });
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    expect(t.chat.notes.status).toBe("ready");
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.syloForgets(2, t.talk.where()));
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back" });
    // Ana still has the aisle seat; Lisbon was named by the forgotten note alone, and its page went with it
    expect(chips(t.only().data)).toBe("Ana › · Lisbon");
    // and once the other note goes too, Ana's page has gone with it
    t.sylo.elsewhereForgets(1);
    expect(chips(t.only().data)).toBe("Ana · Lisbon");
    // put back, the note names them again, and its subjects' pages stand
    t.receipts.putBack(t.only().id);
    expect(t.only().read).toEqual({ title: "Put back", text: PORTO });
    expect(chips(t.only().data)).toBe("Ana › · Lisbon ›");
  });

  test("a forgotten fact's subjects open nothing where this device holds no list to say their pages stand", async () => {
    const t = await signedIn({
      minor: NOTE_SUBJECTS_MINOR,
      notes: [
        { text: PORTO, ago: 20 * MINUTE, about: [ana] },
        { text: AISLE, ago: 3 * 60 * MINUTE, about: [ana] },
      ],
    });
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.syloForgets(2, t.talk.where()));
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back" });
    expect(chips(t.only().data)).toBe("Ana");
  });

  test("a fact removed from its receipt keeps its subjects with its words, and they go when the words do", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR });
    t.turn("She likes the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where(), [ana]));
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({ title: "Removed", text: AISLE, act: "Put back" });
    expect(chips(t.only().data)).toBe("Ana");
    await vi.advanceTimersByTimeAsync(WINDOW + 100);
    expect(t.only().read).toEqual({ title: "Removed", line: "It can’t be put back from this device." });
    expect(t.only().data.about).toBeUndefined();
    expect(t.held()).not.toContain("Ana");
  });
});

describe("what is pressed", () => {
  test("each way back is carried out as itself, and one a receipt doesn't offer does nothing", async () => {
    const t = await signedIn();
    t.turn("A few things changed", "Got all of that.", () => {
      t.sylo.syloNotes(AISLE, undefined, t.talk.where());
      t.sylo.syloCorrects(2, LISBON, t.talk.where());
      t.sylo.syloForgets(1, t.talk.where());
    });
    const [added, changed, forgot] = t.rows().flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []));
    if (added === undefined || changed === undefined || forgot === undefined) throw new Error("three receipts");
    expect([added.can, changed.can, forgot.can]).toEqual(["remove", "undo", "put_back"]);
    t.sylo.hold = true;
    // the ways back each receipt doesn't offer: nothing is asked
    t.receipts.act(added.id, "undo");
    t.receipts.act(added.id, "put_back");
    t.receipts.act(changed.id, "remove");
    t.receipts.act(changed.id, "put_back");
    t.receipts.act(forgot.id, "remove");
    t.receipts.act(forgot.id, "undo");
    expect(t.sylo.asked).toEqual([]);
    t.receipts.act(added.id, "remove");
    expect(t.sylo.asked.map((frame) => frame.type)).toEqual(["notes_remove"]);
    t.receipts.act(changed.id, "undo");
    expect(t.sylo.asked.map((frame) => frame.type)).toEqual(["notes_remove", "note_edit"]);
    t.receipts.act(forgot.id, "put_back");
    expect(t.sylo.asked.map((frame) => frame.type)).toEqual(["notes_remove", "note_edit", "note_restore"]);
  });
});

describe("facts forgotten for good", () => {
  const GONE = "This fact was forgotten since.";

  /** A reply in which your Sylo corrected one note and kept another. */
  async function both() {
    const t = await signedIn();
    t.turn("I moved to Lisbon", "Updated.", () => {
      t.sylo.syloCorrects(2, LISBON, t.talk.where());
      t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    });
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", text: LISBON, act: "Undo" },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    return t;
  }

  test("everything forgotten on another device: each receipt says its fact was forgotten, shows no word of it, and offers nothing", async () => {
    const t = await both();
    t.draws.count = 0;
    // told with no `note` of its own: only the count your Sylo gives says that nothing is kept
    t.sylo.elsewhereForgetsAll();
    expect(t.draws.count).toBeGreaterThan(0);
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: GONE },
      { title: "Remembered", line: GONE },
    ]);
    // the words before the change went with them, at once and not ten minutes on
    expect(t.receipts.wordsHeld).toEqual([]);
    for (const word of [LISBON, PORTO, AISLE]) expect(t.held()).not.toContain(word);
    const ids = t.rows().flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []).map((each) => each.id) : []));
    for (const id of ids) {
      t.receipts.undo(id);
      t.receipts.remove(id);
      t.receipts.putBack(id);
    }
    expect(t.sylo.asked).toEqual([]);
  });

  test("everything forgotten from Mepedia on this device is heard the same way", async () => {
    const t = await both();
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    const listed = t.noted.getState();
    const newest = listed.lines[0];
    if (newest === undefined) throw new Error("no facts listed");
    t.noted.does.forgetAll({ count: listed.lines.length, newest });
    expect(t.noted.getState().forgetAll).toEqual({ kind: "done", count: 3 });
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: GONE },
      { title: "Remembered", line: GONE },
    ]);
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("some forgotten for good, with others kept: a list that is current says which, and a receipt for a fact still kept is left as it was", async () => {
    const t = await both();
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    expect(t.chat.notes.status).toBe("ready");
    // another device forgets every note up to the second: the one your Sylo kept after it stays
    t.sylo.took(t.sylo.latest as never, { type: "notes_remove", opId: "elsewhere-1", store: t.chat.notes.store ?? "", through: 2 });
    expect(t.sylo.notes.map((note) => note.text)).toEqual([AISLE]);
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: GONE },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    expect(t.receipts.wordsHeld).toEqual([AISLE]);
  });

  test("a list that hasn't paged down to a fact says nothing of it: its receipt is left as it was", async () => {
    const t = await signedIn({ page: 1 });
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    // one note listed, the newest, with older ones left to page in
    expect(t.chat.notes).toMatchObject({ status: "ready", more: true });
    expect(t.chat.notes.notes.map((note) => note.note)).toEqual([2]);
    t.turn("I can take amoxicillin after all", "Updated.", () => t.sylo.syloCorrects(1, "Allergic to penicillin, not to amoxicillin", t.talk.where()));
    expect(t.chat.notes.notes.map((note) => note.note)).toEqual([2]);
    expect(t.only().read).toEqual({ title: "Changed", text: "Allergic to penicillin, not to amoxicillin", act: "Undo" });
  });

  test("one turned down for now a moment before still hears that everything was forgotten", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    t.sylo.refuse = () => "busy";
    t.receipts.remove(t.only().id);
    expect(t.only().read).toMatchObject({ title: "Remembered", text: AISLE, act: "Remove" });
    t.sylo.elsewhereForgetsAll();
    expect(t.only().read).toEqual({ title: "Remembered", line: GONE });
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  const BATCH = "batch-1";
  const TRAIN = "Takes the 8:10 train";
  const LATER = "Takes the 8:40 train";

  /** Two lines an import brought in and one note of your Sylo's; then a reply in which it corrected an imported line and kept a new note. */
  async function imported() {
    const t = await signedIn({
      notes: [
        { text: TRAIN, by: "import", from: "file", batch: BATCH, ago: MINUTE },
        { text: "Has a dog called Biscuit", by: "import", from: "file", batch: BATCH, ago: MINUTE },
        { text: PORTO, ago: 20 * MINUTE },
      ],
    });
    t.turn("The train is at 8:40 now", "Updated.", () => {
      t.sylo.syloCorrects(3, LATER, t.talk.where());
      t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    });
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", text: LATER, act: "Undo" },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    return t;
  }

  test("an import taken out from Mepedia on this device, told with no event for its facts: the receipt for one of them says it was forgotten", async () => {
    const t = await imported();
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    const newest = t.noted.getState().lines.find((line) => line.batch === BATCH);
    if (newest === undefined) throw new Error("the import isn't listed");
    expect(newest.text).toBe(LATER);
    t.noted.does.removeImport({ batch: BATCH, count: 2, newest });
    expect(t.sent("notes_remove")).toMatchObject([{ type: "notes_remove", batch: BATCH }]);
    expect(t.sylo.notes.map((note) => note.text)).toEqual([AISLE, PORTO]);
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: GONE },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    // the corrected line's words and the ones before it went at once, and nothing is left to press on it
    expect(t.receipts.wordsHeld).toEqual([AISLE]);
    for (const word of [TRAIN, LATER])
      expect(JSON.stringify([t.receipts.wordsHeld, t.rows(), [...t.chat.notes.notes], [...t.chat.notes.ops]])).not.toContain(word);
    const changed = t.rows().flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []))[0];
    t.receipts.act(changed?.id ?? "", "undo");
    expect(t.sent("note_edit")).toEqual([]);
  });

  test("an import taken out on another device, with the list held here, is heard the same way", async () => {
    const t = await imported();
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    t.sylo.took(t.sylo.latest as never, { type: "notes_remove", opId: "elsewhere-1", store: t.chat.notes.store ?? "", batch: BATCH });
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: GONE },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    expect(t.receipts.wordsHeld).toEqual([AISLE]);
  });

  // These two were the limit this device had with no list: nothing said which notes went, and the receipt stood until it was pressed.
  // Your Sylo has always said what a removal for good took (rule 145); the session now hands that on, list or no list (rule 175).
  test("an import taken out on another device with no list held here is heard all the same: the receipt for one of its facts says so at once", async () => {
    const t = await imported();
    expect(t.chat.notes.status).toBe("idle");
    t.sylo.elsewhereRemovesImport(BATCH);
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: GONE },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    // the corrected line's words and the ones before it went with that, and nothing is left to press on it
    expect(t.receipts.wordsHeld).toEqual([AISLE]);
    for (const word of [TRAIN, LATER]) expect(t.held()).not.toContain(word);
    const changed = t.rows().flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []))[0];
    t.receipts.act(changed?.id ?? "", "undo");
    expect(t.sent("note_edit")).toEqual([]);
  });

  test("a receipt with an Undo on its way stands as undoing when its import is taken out elsewhere: your Sylo's answer says what became of the fact", async () => {
    const t = await imported();
    const changed = t.rows().flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []))[0];
    t.sylo.hold = true;
    t.receipts.undo(changed?.id ?? "");
    t.sylo.elsewhereRemovesImport(BATCH);
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", text: LATER, pending: "Undoing…" },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    t.sylo.release();
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: "This fact was forgotten since, so it wasn’t undone." },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    expect(t.receipts.wordsHeld).toEqual([AISLE]);
  });

  test("another import taken out says nothing of a fact that was in none, or in another", async () => {
    const t = await imported();
    t.sylo.elsewhereRemovesImport("batch-9");
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", text: LATER, act: "Undo" },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
  });

  test("with no list held and facts still kept, your Sylo says up to which fact everything went: an earlier receipt says so at once, a later fact's stands", async () => {
    const t = await both();
    expect(t.chat.notes.status).toBe("idle");
    // everything up to note 2, as a device that listed before your Sylo kept the third would ask: the third stays
    t.sylo.took(t.sylo.latest as never, { type: "notes_remove", opId: "elsewhere-1", store: t.chat.notes.store ?? "", through: 2 });
    expect(t.sylo.notes.map((note) => note.text)).toEqual([AISLE]);
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: GONE },
      { title: "Remembered", text: AISLE, act: "Remove" },
    ]);
    expect(t.receipts.wordsHeld).toEqual([AISLE]);
    expect(t.held()).not.toContain(LISBON);
    const changed = t.rows().flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []))[0];
    t.receipts.undo(changed?.id ?? "");
    expect(t.sent("note_edit")).toEqual([]);
  });

  test("what a removal for good took is held against the receipts there then, never against a fact your Sylo keeps afterwards", async () => {
    const t = await both();
    // a device may name any id: everything up to one far above any note your Sylo has kept
    t.sylo.took(t.sylo.latest as never, { type: "notes_remove", opId: "elsewhere-1", store: t.chat.notes.store ?? "", through: 500 });
    expect(t.sylo.notes).toEqual([]);
    expect(t.read()[0]?.receipts).toEqual([
      { title: "Changed", line: GONE },
      { title: "Remembered", line: GONE },
    ]);
    // the next note's id is under that number, and its receipt reads as any other
    t.turn("And I like tea", "Noted.", () => t.sylo.syloNotes("Likes tea", undefined, t.talk.where()));
    expect(t.read().at(-1)?.receipts).toEqual([{ title: "Remembered", text: "Likes tea", act: "Remove" }]);
  });

  test("a removal for good under another store's marker says nothing of this store's facts", async () => {
    const t = await both();
    t.sylo.say({ type: "notes", store: "another-store", count: 0, changed: Date.now() + 5, after: Date.now() + 4, removed: { through: 500 } });
    // the session holds another store's notes from here on: each receipt says the notes were read again, never that its note was forgotten
    const read = t.read()[0]?.receipts ?? [];
    expect(read.map((each) => each.line)).toEqual([
      "Your facts were read again from Sylo, so this can’t be taken back from here.",
      "Your facts were read again from Sylo, so this can’t be taken back from here.",
    ]);
  });

  test("a fact your Sylo forgot in a reply keeps its put-back when everything else is then forgotten for good: it was not among the facts that went", async () => {
    const t = await signedIn();
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.syloForgets(2, t.talk.where()));
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back" });
    t.sylo.took(t.sylo.latest as never, { type: "notes_remove", opId: "elsewhere-1", store: t.chat.notes.store ?? "", through: 500 });
    expect(t.only().read).toEqual({ title: "Forgot", text: PORTO, act: "Put back" });
  });

  test("the first fact your Sylo ever keeps isn't taken for gone by the count it gave before keeping it", async () => {
    const t = await signedIn({ notes: [] });
    // the list on screen: each change is then told twice over, once as the list changes and once with the new count
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    expect(t.chat.notes.count).toBe(0);
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    expect(t.only().read).toEqual({ title: "Remembered", text: AISLE, act: "Remove" });
  });

  test("the only fact, removed from its receipt and put back, reads as put back: the count from while it was out says nothing of it", async () => {
    const t = await signedIn({ notes: [] });
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    t.receipts.remove(t.only().id);
    expect(t.only().read).toEqual({ title: "Removed", text: AISLE, act: "Put back" });
    expect(t.chat.notes.count).toBe(0);
    t.receipts.putBack(t.only().id);
    expect(t.only().read).toEqual({ title: "Put back", text: AISLE });
    // and when it is forgotten for good after that, the receipt says so
    t.sylo.elsewhereForgetsAll();
    expect(t.only().read).toEqual({ title: "Remembered", line: GONE });
  });

  test("the only fact, forgotten by your Sylo and put back from its receipt, reads as put back", async () => {
    const t = await signedIn({ notes: [{ text: PORTO }] });
    t.noted.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.syloForgets(1, t.talk.where()));
    expect(t.chat.notes.count).toBe(0);
    t.receipts.putBack(t.only().id);
    expect(t.only().read).toEqual({ title: "Put back", text: PORTO });
    expect(t.chat.notes.count).toBe(1);
  });
});

describe("the session ending", () => {
  test("lets go of every receipt and every word", async () => {
    const t = await signedIn();
    t.turn("I moved to Lisbon", "Updated.", () => {
      t.sylo.syloCorrects(2, LISBON, t.talk.where());
      t.sylo.syloNotes(AISLE, undefined, t.talk.where());
    });
    expect(t.receipts.wordsHeld).toEqual([LISBON, "Home", PORTO, "Home", AISLE]);
    t.receipts.unlink(t.chat);
    t.noted.unlink(t.chat);
    expect(t.receipts.wordsHeld).toEqual([]);
    expect(t.read()).toEqual([]);
    expect(t.receipts.isLinkedTo(t.chat)).toBe(false);
    // and nothing it hears afterwards makes one
    t.sylo.syloNotes("After the session", undefined, t.talk.where());
    expect(t.receipts.wordsHeld).toEqual([]);
  });

  test("with no session nothing is held and nothing is asked, so a link has nothing of an earlier one to show: as the facts' own shelf", async () => {
    const t = await signedIn();
    t.turn("I moved to Lisbon", "Updated.", () => t.sylo.syloCorrects(2, LISBON, t.talk.where()));
    const id = t.only().id;
    t.receipts.unlink(t.chat);
    t.noted.unlink(t.chat);
    // a press that arrives after the session went names a receipt that is no longer held
    t.receipts.act(id, "undo");
    t.receipts.act(id, "remove");
    t.receipts.act(id, "put_back");
    expect(t.sylo.asked).toEqual([]);
    expect(t.receipts.wordsHeld).toEqual([]);
    // the same chat linked again, as the next session's might be: no receipt, no word, and no put-back from before
    t.noted.link(t.chat);
    t.receipts.link(t.chat);
    expect(t.read()).toEqual([]);
    expect(t.receipts.wordsHeld).toEqual([]);
    expect(t.noted.getState().putBack).toBeUndefined();
    expect(t.held()).not.toContain(PORTO);
  });

  test("another chat linked in its place starts with none of the first one's", async () => {
    const t = await signedIn();
    t.turn("I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, undefined, t.talk.where()));
    const other = await signedIn();
    t.receipts.link(other.chat);
    expect(t.receipts.wordsHeld).toEqual([]);
    expect(t.receipts.isLinkedTo(t.chat)).toBe(false);
  });
});

describe("the person's setting for being told when their Sylo remembers", () => {
  const SPOKE = "Starts the new job on 2 November";
  /** One reply in which your Sylo remembered something, corrected a note and forgot one. */
  const allThree = (t: Awaited<ReturnType<typeof signedIn>>) =>
    t.turn("A few things changed.", "Got all of that.", () => {
      t.sylo.syloNotes(SPOKE, "Work", t.talk.where());
      t.sylo.syloCorrects(2, LISBON, t.talk.where());
      t.sylo.syloForgets(1, t.talk.where());
    });

  test("with it off, a Remembered is not shown, and what your Sylo changed or forgot is, each with its way back", async () => {
    const t = await signedIn({ keeping: { say: false } }, true);
    expect(t.receipts.saysRemembered).toBe(false);
    allThree(t);
    expect(t.read()).toEqual([
      {
        under: "Got all of that.",
        receipts: [
          { title: "Changed", text: LISBON, act: "Undo" },
          { title: "Forgot", text: "Allergic to penicillin", act: "Put back" },
        ],
      },
    ]);
    // the note itself was kept all the same: the setting hides a line in Chat, and stops nothing
    expect(t.sylo.notes.map((note) => note.text)).toContain(SPOKE);
    // and the ways back work as ever
    const forgot = t.rows().flatMap((row) => (row.kind === "assistant" ? (row.noted ?? []) : []))[1];
    t.receipts.act(forgot?.id ?? "", "put_back");
    expect(t.read()[0]?.receipts[1]).toEqual({ title: "Put back", text: "Allergic to penicillin" });
  });

  test("with it on, or with no setting read yet, every receipt shows", async () => {
    const on = await signedIn({ keeping: { say: true } }, true);
    allThree(on);
    expect(on.read()[0]?.receipts.map((each) => each.title)).toEqual(["Remembered", "Changed", "Forgot"]);
    for (const options of [{ minor: KEEPING_MINOR - 1 }, { withholdsKeeping: true }, { keeping: { unavailable: true as const } }]) {
      const t = await signedIn({ ...options }, true);
      expect(t.receipts.saysRemembered).toBe(true);
      t.turn("Remember that I start on 2 November.", "Noted.", () => t.sylo.syloNotes(SPOKE, "Work", t.talk.where()));
      expect(t.only().read).toEqual({ title: "Remembered", text: SPOKE, act: "Remove" });
    }
  });

  test("turning it off hides the Remembered already on screen, and turning it on shows it again where it belongs", async () => {
    const t = await signedIn({}, true);
    allThree(t);
    expect(t.read()[0]?.receipts.map((each) => each.title)).toEqual(["Remembered", "Changed", "Forgot"]);
    const drawn = t.draws.count;
    // from another device: this one is only told
    t.sylo.elsewhereSets({ say: false });
    expect(t.draws.count).toBeGreaterThan(drawn);
    expect(t.read()[0]?.receipts.map((each) => each.title)).toEqual(["Changed", "Forgot"]);
    // from this device: only once your Sylo has answered
    t.sylo.hold = true;
    const shown = t.keeping.getState().shown;
    if (shown !== undefined) t.keeping.does.change(shown, { kind: "say", on: true });
    expect(t.read()[0]?.receipts.map((each) => each.title)).toEqual(["Changed", "Forgot"]);
    t.sylo.release();
    expect(t.read()).toEqual([
      {
        under: "Got all of that.",
        receipts: [
          { title: "Remembered", text: SPOKE, act: "Remove" },
          { title: "Changed", text: LISBON, act: "Undo" },
          { title: "Forgot", text: "Allergic to penicillin", act: "Put back" },
        ],
      },
    ]);
    // a change of the setting that says nothing new of being told draws nothing again
    const settled = t.draws.count;
    t.sylo.elsewhereSets({ remember: false });
    t.sylo.elsewhereSets({ leaveOut: ["health"] });
    expect(t.draws.count).toBe(settled);
  });

  test("a turn that only remembered something and wrote nothing gets no row while it is off, and its row when it is on", async () => {
    const t = await signedIn({ keeping: { say: false } }, true);
    t.chat.send("I like the aisle seat, by the way.");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    t.talk.rests();
    expect(t.read()).toEqual([]);
    expect(t.rows().filter((row) => row.kind === "assistant")).toEqual([]);
    t.sylo.elsewhereSets({ say: true });
    expect(t.read()).toEqual([{ under: "", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("a Remembered the person has pressed stays on screen when it is turned off: its removal and its way back are never hidden", async () => {
    const t = await signedIn({}, true);
    t.turn("Remember that I start on 2 November.", "Noted.", () => t.sylo.syloNotes(SPOKE, "Work", t.talk.where()));
    t.receipts.act(t.only().id, "remove");
    expect(t.only().read).toEqual({ title: "Removed", text: SPOKE, act: "Put back" });
    t.sylo.elsewhereSets({ say: false });
    expect(t.only().read).toEqual({ title: "Removed", text: SPOKE, act: "Put back" });
    t.receipts.act(t.only().id, "put_back");
    expect(t.only().read).toEqual({ title: "Put back", text: SPOKE });
    // and so does one whose removal is on its way, or wasn't done and says why
    const busy = await signedIn({}, true);
    busy.turn("Remember that I start on 2 November.", "Noted.", () => busy.sylo.syloNotes(SPOKE, "Work", busy.talk.where()));
    busy.sylo.refuse = (frame) => (frame.type === "notes_remove" ? "busy" : undefined);
    busy.receipts.act(busy.only().id, "remove");
    busy.sylo.elsewhereSets({ say: false });
    expect(busy.only().read).toMatchObject({ title: "Remembered", line: "Sylo is busy just now, so this wasn’t removed. Try again in a moment." });
    const going = await signedIn({}, true);
    going.turn("Remember that I start on 2 November.", "Noted.", () => going.sylo.syloNotes(SPOKE, "Work", going.talk.where()));
    going.sylo.mute = (frame) => frame.type === "notes_remove";
    going.receipts.act(going.only().id, "remove");
    going.sylo.elsewhereSets({ say: false });
    expect(going.only().read).toMatchObject({ title: "Remembered", pending: "Removing…" });
  });

  test("what a press on a Remembered came to is never hidden either, whatever it came to: the fact was gone already, or changed", async () => {
    // Remove pressed, and your Sylo answers that the note was forgotten before, unheard here: that answer is what the press came to
    const gone = await signedIn({}, true);
    gone.turn("Remember that I start on 2 November.", "Noted.", () => gone.sylo.syloNotes(SPOKE, "Work", gone.talk.where()));
    gone.sylo.forgetsUntold(3);
    gone.sylo.hold = true;
    gone.receipts.act(gone.only().id, "remove");
    // turned off on another device while the removal is on its way
    gone.sylo.elsewhereSets({ say: false });
    gone.sylo.release();
    expect(gone.only().read).toEqual({ title: "Remembered", line: "This fact was forgotten since." });
    // Remove pressed and refused, the note having changed, and then the note changes again elsewhere: the refusal's words give way
    // to "changed since", and the receipt the person pressed is still there
    const moved = await signedIn({}, true);
    moved.turn("Remember that I start on 2 November.", "Noted.", () => moved.sylo.syloNotes(SPOKE, "Work", moved.talk.where()));
    moved.sylo.refuse = (frame) => (frame.type === "notes_remove" ? "busy" : undefined);
    moved.receipts.act(moved.only().id, "remove");
    moved.sylo.elsewhereCorrects(3, "Starts the new job on 9 November");
    expect(moved.only().read).toEqual({ title: "Remembered", line: "This fact was changed since." });
    moved.sylo.elsewhereSets({ say: false });
    expect(moved.only().read).toEqual({ title: "Remembered", line: "This fact was changed since." });
  });

  test("a Remembered whose fact was changed or forgotten since is hidden with the rest: it says nothing but that it was remembered", async () => {
    const t = await signedIn({}, true);
    t.turn("Remember that I start on 2 November.", "Noted.", () => t.sylo.syloNotes(SPOKE, "Work", t.talk.where()));
    t.sylo.elsewhereCorrects(3, "Starts the new job on 9 November");
    expect(t.only().read).toEqual({ title: "Remembered", line: "This fact was changed since." });
    t.sylo.elsewhereSets({ say: false });
    expect(t.read()).toEqual([]);
  });

  test("the session ending lets go of what it hid as of what it showed, and the next session is told as its own setting says", async () => {
    const t = await signedIn({ keeping: { say: false } }, true);
    t.turn("Remember that I start on 2 November.", "Noted.", () => t.sylo.syloNotes(SPOKE, "Work", t.talk.where()));
    expect(t.read()).toEqual([]);
    expect(t.receipts.wordsHeld).toContain(SPOKE);
    t.keeping.unlink(t.chat);
    // with no setting read, nothing is hidden
    expect(t.receipts.saysRemembered).toBe(true);
    t.receipts.unlink(t.chat);
    expect(t.receipts.wordsHeld).toEqual([]);
  });
});

// Your Sylo names its turns (client protocol, rules 172 and 173): the pretend Sylo here speaks the minor that brought the names, where every test above
// runs against one of the minor before, which names none and is placed as it always was.
describe("where a receipt goes, by the turn's name", () => {
  const named = (options: Partial<PretendOptions> = {}) => signedIn({ minor: TURN_NAMES_MINOR, ...options });
  type Session = Awaited<ReturnType<typeof signedIn>>;

  /**
   * The thread as its rows read, top to bottom: each row's words, with what is under it, or `(receipts)` for a row of receipts alone.
   * A row of your Sylo's with neither words nor receipts, as while it thinks, says nothing and is left out.
   */
  const thread = (t: Session, of: string | null = null): string[] =>
    t.rows(of).flatMap((row) => {
      if (row.kind !== "assistant") return [`you: ${row.text}`];
      const receipts = (row.noted ?? []).map((each) => readOf(receiptView(each, "Sylo")).title).join(", ");
      if (row.text === "") return receipts === "" ? [] : [`(receipts: ${receipts})`];
      return [receipts === "" ? `Sylo: ${row.text}` : `Sylo: ${row.text} [${receipts}]`];
    });

  test("a change made after a turn's last words goes under that turn's reply when the next turn starts at once, never under the next reply", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    const first = t.talk.where();
    expect(first.turn).toBe("turn-1");
    t.talk.lands(t.talk.writes("Noted."), "Noted.");
    // the person writes again before your Sylo rests, and the next turn starts thinking at once: presence never leaves thinking
    t.chat.send("And what's the weather?");
    t.sylo.syloNotes(AISLE, "Travel", first);
    // the turn may still be writing, as far as this device can tell: nothing shows yet
    expect(t.read()).toEqual([]);
    t.talk.thinks();
    const id = t.talk.writes("Sunny, ");
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Noted. [Remembered]", "you: And what's the weather?", "Sylo: Sunny, "]);
    t.talk.lands(id, "Sunny, 21 degrees.");
    t.talk.rests();
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("the same script from a Sylo that names no turns puts it under the next reply, as it always did: the name is what tells them apart", async () => {
    // a Sylo of the minor before this one, which says its highest minor and names no turn
    const t = await signedIn({ minor: TURN_NAMES_MINOR - 1 });
    expect(t.chat.serverMinor).toBe(TURN_NAMES_MINOR - 1);
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    const first = t.talk.where();
    expect(first.turn).toBeUndefined();
    t.talk.lands(t.talk.writes("Noted."), "Noted.");
    t.chat.send("And what's the weather?");
    t.sylo.syloNotes(AISLE, "Travel", first);
    t.talk.thinks();
    t.talk.lands(t.talk.writes("Sunny, "), "Sunny, 21 degrees.");
    t.talk.rests();
    expect(t.read()).toEqual([{ under: "Sunny, 21 degrees.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
  });

  test("a background run's report being written in the same thread never takes a turn's waiting receipt", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    // a run reports while the turn has written nothing yet
    const report = t.talk.runWrites("Found three ", "run-1");
    expect(t.read()).toEqual([]);
    t.talk.runLands(report, "Found three flights.", "run-1");
    expect(t.read()).toEqual([]);
    const id = t.talk.writes("Noted.");
    t.talk.lands(id, "Noted.");
    t.talk.rests();
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Found three flights.", "Sylo: Noted. [Remembered]"]);
  });

  test("from a Sylo that names no turns the run's report takes it, as it always could", async () => {
    const t = await signedIn({ minor: TURN_NAMES_MINOR - 1 });
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    const report = t.talk.runWrites("Found three ", "run-1");
    t.talk.runLands(report, "Found three flights.", "run-1");
    t.talk.lands(t.talk.writes("Noted."), "Noted.");
    t.talk.rests();
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Found three flights. [Remembered]", "Sylo: Noted."]);
  });

  test("a turn that wrote nothing gets a row of its own once it rests, and never the run's report that ends the thread", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    t.talk.runLands(t.talk.runWrites("Found three ", "run-1"), "Found three flights.", "run-1");
    t.talk.rests();
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Found three flights.", "(receipts: Remembered)"]);
  });

  test("a turn that wrote nothing gets its row before the next turn's reply, when the next turn starts at once", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    const first = t.talk.where();
    t.sylo.syloNotes(AISLE, "Travel", first);
    t.sylo.syloCorrects(2, LISBON, first);
    t.chat.send("And what's the weather?");
    expect(t.read()).toEqual([]);
    t.talk.thinks();
    const id = t.talk.writes("Sunny, ");
    // the next turn's first words say the first is over: its receipts stand where its reply would have been, one row for both
    const before = ["you: Remember that I like the aisle seat", "you: And what's the weather?", "(receipts: Remembered, Changed)"];
    expect(thread(t)).toEqual([...before, "Sylo: Sunny, "]);
    t.talk.lands(id, "Sunny, 21 degrees.");
    t.talk.rests();
    expect(thread(t)).toEqual([...before, "Sylo: Sunny, 21 degrees."]);
    // a change of that turn heard later still goes to its row, never under the reply that followed
    t.sylo.syloForgets(1, first);
    expect(thread(t)).toEqual([
      "you: Remember that I like the aisle seat",
      "you: And what's the weather?",
      "(receipts: Remembered, Changed, Forgot)",
      "Sylo: Sunny, 21 degrees.",
    ]);
  });

  test("a removal names its turn too: a fact forgotten after the turn's last words goes under that turn's reply", async () => {
    const t = await named();
    t.chat.send("Forget where I live");
    t.talk.thinks();
    const first = t.talk.where();
    t.talk.lands(t.talk.writes("Forgotten."), "Forgotten.");
    t.chat.send("Thanks");
    t.sylo.syloForgets(2, first);
    t.talk.thinks();
    t.talk.lands(t.talk.writes("Any time."), "Any time.");
    t.talk.rests();
    expect(t.read()).toEqual([{ under: "Forgotten.", receipts: [{ title: "Forgot", text: PORTO, act: "Put back" }] }]);
  });

  test("a change made while the reply is being written goes under it at once, and one made between two messages of a turn under the next", async () => {
    // written after the one-message cutover, a turn's two messages are two rows, each with its own receipt
    const t = await named();
    vi.setSystemTime(Date.UTC(2026, 10, 13, 9, 41, 0));
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    const one = t.talk.writes("Noted. ");
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    expect(t.read()).toEqual([{ under: "Noted. ", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    t.talk.lands(one, "Noted.");
    t.sylo.syloCorrects(2, LISBON, t.talk.where());
    // between two of the turn's messages it waits for the turn's next words, as it did
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    const two = t.talk.writes("And updated.");
    t.talk.lands(two, "And updated.");
    t.talk.rests();
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Noted. [Remembered]", "Sylo: And updated. [Changed]"]);
  });

  test("a change made between two messages of a reply the old loop stored split (before the cutover) goes under the one row they make, with the first change", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    const one = t.talk.writes("Noted. ");
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    expect(t.read()).toEqual([{ under: "Noted. ", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    t.talk.lands(one, "Noted.");
    t.sylo.syloCorrects(2, LISBON, t.talk.where());
    // between two of the turn's messages it waits for the turn's next words, as it did
    expect(t.read()).toEqual([{ under: "Noted.", receipts: [{ title: "Remembered", text: AISLE, act: "Remove" }] }]);
    const two = t.talk.writes("And updated.");
    t.talk.lands(two, "And updated.");
    t.talk.rests();
    // the old loop's two messages are one row (../legacy-split), and the receipts of both stand under it: none is lost with the first message's id
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Noted.\n\nAnd updated. [Remembered, Changed]"]);
  });

  test("a reply that reaches this device only in a replay is named as it was live: the waiting receipt goes under it, not under the next turn's", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    const first = t.talk.where();
    t.sylo.syloNotes(AISLE, "Travel", first);
    // the connection is lost before any word; both turns are written while this device is away
    t.sylo.latest?.drop();
    t.talk.lands("reply-away", "Noted.");
    t.talk.personSaid("And what's the weather?");
    t.talk.thinks();
    t.talk.lands("reply-next", "Sunny, 21 degrees.");
    t.talk.rests();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(thread(t)).toEqual([
      "you: Remember that I like the aisle seat",
      "Sylo: Noted. [Remembered]",
      "you: And what's the weather?",
      "Sylo: Sunny, 21 degrees.",
    ]);
  });

  test("a receipt this device put on a row of its own while it had lost its Sylo goes under the turn's reply when the replay brings it", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    t.sylo.latest?.drop();
    t.talk.lands("reply-away", "Noted.");
    t.talk.rests();
    // gone for more than a quick reconnect: it stops waiting, and shows the receipt by itself
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(1200);
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "(receipts: Remembered)"]);
    await vi.waitFor(() => expect(t.sylo.latest?.readyState).toBe(0));
    t.sylo.latest?.open();
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Noted. [Remembered]"]);
  });

  test("a receipt on a row of its own goes under its turn's reply as soon as that reply is being written here, and stays when it is whole", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(1200);
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "(receipts: Remembered)"]);
    await vi.waitFor(() => expect(t.sylo.latest?.readyState).toBe(0));
    // back while the turn is still thinking: nothing of its reply is here yet, and the row stays
    t.sylo.latest?.open();
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "(receipts: Remembered)"]);
    const id = t.talk.writes("Noted. ");
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Noted.  [Remembered]"]);
    // lost again before the reply is whole: the words being written go with the connection, and the receipt waits for them, kept
    t.sylo.latest?.drop();
    expect(t.receipts.wordsHeld).toEqual([AISLE, "Travel"]);
    t.talk.lands(id, "Noted.");
    t.talk.rests();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: Noted. [Remembered]"]);
  });

  test("a turn's change waits for its own reply when an earlier turn's reply is all the chat holds: the earlier name is heard first, however late this holder looks", async () => {
    const t = await named();
    // a turn that changed nothing: no receipt is held, so nothing here looks at the chat while it is written
    t.turn("Hello", "Hello.", () => undefined);
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    // the second turn has written nothing yet: its change waits, and is not taken for a turn that ended before the first one's reply
    expect(thread(t)).toEqual(["you: Hello", "Sylo: Hello.", "you: Remember that I like the aisle seat"]);
    t.talk.lands(t.talk.writes("Noted."), "Noted.");
    t.talk.rests();
    expect(thread(t)).toEqual(["you: Hello", "Sylo: Hello.", "you: Remember that I like the aisle seat", "Sylo: Noted. [Remembered]"]);
  });

  test("a message of the person's that hasn't reached your Sylo has no place yet: a silent turn's row stands before it, not after", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    t.sylo.latest?.drop();
    // written with no connection: it waits on this device
    t.chat.send("And what's the weather?");
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(1200);
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "(receipts: Remembered)", "you: And what's the weather?"]);
  });

  test("the names heard go with the chat they were heard in: another chat's first turn is not taken for one long over", async () => {
    const t = await named();
    t.turn("I moved to Lisbon", "Updated.", () => t.sylo.syloCorrects(2, LISBON, t.talk.where()));
    t.turn("And I like the aisle seat", "Noted.", () => t.sylo.syloNotes(AISLE, "Travel", t.talk.where()));
    expect(t.read()).toHaveLength(2);
    // signed out, and in again to another Sylo, whose turns are named from the start again
    const next = await named();
    t.receipts.link(next.chat);
    next.chat.send("Remember that I like the aisle seat");
    next.talk.thinks();
    expect(next.talk.where().turn).toBe("turn-1");
    next.sylo.syloNotes(AISLE, "Travel", next.talk.where());
    const waiting = t.receipts.place(next.chat.getSnapshot());
    expect([...waiting.under.keys()]).toEqual([]);
    expect(waiting.loose).toEqual([]);
    next.talk.writes("Noted.");
    const placed = t.receipts.place(next.chat.getSnapshot());
    expect(placed.under.size).toBe(1);
    expect(placed.loose).toEqual([]);
  });

  test("a turn's change in a side thread is placed there, by the same name, and a reply in another thread is not its reply", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat", { thread: "side-1" });
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    t.talk.lands(t.talk.writes("Noted."), "Noted.");
    t.talk.rests();
    expect(thread(t, "side-1")).toEqual(["you: Remember that I like the aisle seat", "Sylo: Noted. [Remembered]"]);
    expect(t.read()).toEqual([]);
  });

  test("a message of your Sylo's that names no turn, as a line about its routines does, takes no receipt", async () => {
    const t = await named();
    t.chat.send("Remember that I like the aisle seat");
    t.talk.thinks();
    t.sylo.syloNotes(AISLE, "Travel", t.talk.where());
    t.talk.notice("I've paused your routines.");
    expect(t.read()).toEqual([]);
    t.talk.rests();
    expect(thread(t)).toEqual(["you: Remember that I like the aisle seat", "Sylo: I've paused your routines.", "(receipts: Remembered)"]);
  });
});

describe("a way back given up when its words are let go", () => {
  async function changed() {
    const t = await signedIn();
    t.turn("I moved to Lisbon", "Updated.", () => t.sylo.syloCorrects(2, LISBON, t.talk.where()));
    return t;
  }

  async function forgot() {
    const t = await signedIn();
    t.turn("Forget where I live", "Forgotten.", () => t.sylo.syloForgets(2, t.talk.where()));
    return t;
  }

  test("an Undo never answered is dropped by the session at the end of its ten minutes, words and all, and the receipt says it couldn't confirm", async () => {
    const t = await changed();
    t.sylo.mute = () => true;
    t.receipts.undo(t.only().id);
    expect(JSON.stringify([...t.chat.notes.ops])).toContain(PORTO);
    await vi.advanceTimersByTimeAsync(WINDOW - 1000);
    expect([...t.chat.notes.ops.keys()]).toEqual(["op-1"]);
    await vi.advanceTimersByTimeAsync(1100);
    // no welcome and no frame came: the session gave it up by the clock
    expect(t.chat.notes.ops.size).toBe(0);
    expect(t.held()).not.toContain(PORTO);
    expect(t.only().read).toEqual({ title: "Changed", line: "Couldn’t confirm this was undone. Mepedia shows how the fact reads." });
    // and it is sent on no connection again
    const sent = t.sent("note_edit").length;
    await t.reconnect();
    expect(t.sent("note_edit")).toHaveLength(sent);
  });

  test("the same with no connection: an Undo sent and then cut off is not held for a connection that may come hours later", async () => {
    const t = await changed();
    t.sylo.mute = () => true;
    t.receipts.undo(t.only().id);
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(WINDOW + 100);
    expect(t.chat.notes.ops.size).toBe(0);
    expect(t.held()).not.toContain(PORTO);
    expect(t.only().read).toEqual({ title: "Changed", line: "Couldn’t confirm this was undone. Mepedia shows how the fact reads." });
  });

  test("an Undo answered before its time is as it ever was", async () => {
    const t = await changed();
    t.receipts.undo(t.only().id);
    expect(t.only().read).toEqual({ title: "Changed back", text: PORTO });
    await vi.advanceTimersByTimeAsync(WINDOW + 100);
    expect(t.only().read).toEqual({ title: "Changed back", text: PORTO });
  });

  test("a put-back never answered is dropped at the end of the fact's ten minutes, on the receipt and on Mepedia's bar alike", async () => {
    const t = await forgot();
    t.sylo.mute = () => true;
    t.receipts.putBack(t.only().id);
    expect(JSON.stringify([...t.chat.notes.ops])).toContain(PORTO);
    await vi.advanceTimersByTimeAsync(WINDOW - 1000);
    expect(t.chat.notes.ops.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1100);
    expect(t.chat.notes.ops.size).toBe(0);
    expect(t.held()).not.toContain(PORTO);
    expect(t.only().read).toEqual({ title: "Forgot", line: "Couldn’t confirm it was put back. Mepedia shows what is kept." });
    // the bar says the same, with nothing left to try again with, until it is dismissed
    expect(t.noted.getState().putBack).toEqual({ count: 0, until: 0, putting: false, failed: { why: "unknown", count: 1 } });
    const sent = t.sent("note_restore").length;
    await t.reconnect();
    expect(t.sent("note_restore")).toHaveLength(sent);
  });

  test("a put-back cut off from your Sylo is dropped on time too, where it was once held for a connection half a day away", async () => {
    const t = await forgot();
    t.sylo.mute = () => true;
    t.receipts.putBack(t.only().id);
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(WINDOW + 100);
    expect(t.chat.notes.ops.size).toBe(0);
    expect(t.held()).not.toContain(PORTO);
    expect(t.noted.getState().putBack?.failed).toEqual({ why: "unknown", count: 1 });
  });

  test("an Undo pressed as its words' time comes is not asked of your Sylo, and nothing is said of your Sylo for it", async () => {
    const t = await changed();
    const edit = t.chat.editNote.bind(t.chat);
    // the time comes between the press and the asking: the session takes no op whose time has come
    t.chat.editNote = (...args) => {
      vi.setSystemTime(AT + WINDOW);
      return edit(...args);
    };
    t.receipts.undo(t.only().id);
    expect(t.sent("note_edit")).toEqual([]);
    expect(t.chat.notes.ops.size).toBe(0);
    // as when the words run out with nobody pressing: the note as it reads, and nothing to press or to explain
    expect(t.only().read).toEqual({ title: "Changed", text: LISBON });
    expect(t.held()).not.toContain(PORTO);
  });

  test("a put-back pressed as its words' time comes is not asked of your Sylo, and nothing is said of your Sylo for it", async () => {
    const t = await forgot();
    const restore = t.chat.restoreNote.bind(t.chat);
    t.chat.restoreNote = (...args) => {
      vi.setSystemTime(AT + WINDOW);
      return restore(...args);
    };
    t.receipts.putBack(t.only().id);
    expect(t.sent("note_restore")).toEqual([]);
    expect(t.chat.notes.ops.size).toBe(0);
    // as when the words run out with nobody pressing: no way back from here, and no word that your Sylo turned anything down
    expect(t.only().read).toEqual({ title: "Forgot", line: "It can’t be put back from this device." });
    expect(t.noted.getState().putBack).toBeUndefined();
    expect(t.held()).not.toContain(PORTO);
  });

  test("each op names the time its words are let go, and a removal names none", async () => {
    const t = await changed();
    const asked: unknown[] = [];
    const edit = t.chat.editNote.bind(t.chat);
    t.chat.editNote = (...args) => {
      asked.push(args.at(-1));
      return edit(...args);
    };
    t.receipts.undo(t.only().id);
    expect(asked).toEqual([{ giveUpAt: AT + WINDOW }]);
    const added = await signedIn();
    added.turn("I like the aisle seat", "Noted.", () => added.sylo.syloNotes(AISLE, "Travel", added.talk.where()));
    added.sylo.mute = () => true;
    added.receipts.remove(added.only().id);
    expect(added.chat.notes.ops.size).toBe(1);
    await vi.advanceTimersByTimeAsync(WINDOW + MINUTE);
    // a removal carries no word of the note and no time: it is kept as any op is
    expect(added.chat.notes.ops.size).toBe(1);
  });
});
