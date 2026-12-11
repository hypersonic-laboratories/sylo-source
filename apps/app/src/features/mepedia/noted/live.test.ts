// A signed-in build's Mepedia, driven the way the app drives it: src/core's real chat store over a socket that never touches the network,
// a pretend Sylo on its far end that answers the notes frames as the edge does (./pretend), and the live source the screens draw
// (./live). What a person would read is taken from that source's state through the list's own words (./view); nothing draws.
import { type ClientFrame, LABELS_MINOR, NOTE_SUBJECTS_MINOR, NOTES_MINOR, type NoteSubject, SOURCES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { ASSISTANTS, IMPORT_FROM } from "../assistants";
import type { ExportFile } from "./export";
import { exportFile } from "./export";
import { IMPORT_LINES, readImport } from "./import-lines";
import { importRunView, pastImports } from "./import-view";
import { FILE_BUSY_WAIT_MS, HELD_ACT_MS, LiveNoted, PUT_BACK_AT_ONCE, PUT_BACK_MARGIN_MS, PUT_BACK_MS, READ_GRACE_MS, SLOW_MS } from "./live";
import { type PretendNote, type PretendOptions, PretendSylo } from "./pretend";
import { type ImportReading, NOTED_SOURCES, type NotedImport, type NotedLine, type NotedState } from "./source";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);
const MINUTE = 60_000;
/** The day `AT` falls on by this machine's calendar, as an export's name carries it. */
const DAY_STAMP = `${new Date(AT).getFullYear()}-${String(new Date(AT).getMonth() + 1).padStart(2, "0")}-${String(new Date(AT).getDate()).padStart(2, "0")}`;

const KEPT: readonly PretendNote[] = [
  { text: "Prefers the aisle seat on long flights", ago: 20 * MINUTE, topic: "Travel" },
  { text: "Allergic to penicillin", by: "you", ago: 3 * 60 * MINUTE, topic: "Health" },
  { text: "Works from home on Fridays", by: "import", from: "somewhere", batch: "batch-1", ago: 26 * 60 * MINUTE },
  { text: "Ana’s birthday is 12 May", ago: 9 * 24 * 60 * MINUTE },
];

/** A signed-in session with Mepedia open: the chat connected, the live source linked and watched. */
async function signedIn(options: Partial<PretendOptions> = {}, open = true) {
  const sylo = new PretendSylo({ now: () => Date.now(), notes: KEPT, ...options });
  let ids = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
  const files: ExportFile[] = [];
  const handing = { how: "shared" as "shared" | "downloaded" | "dismissed", fails: false, wait: undefined as Promise<void> | undefined };
  let ops = 0;
  const live = new LiveNoted({
    newId: () => `op-${++ops}`,
    handOver: async (file) => {
      await handing.wait;
      if (handing.fails) throw new Error("no share sheet");
      files.push(file);
      return handing.how;
    },
  });
  live.link(chat);
  const states: NotedState[] = [];
  live.subscribe(() => states.push(live.getState()));
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  // waiting moved the clock on: every test starts from the same moment
  vi.setSystemTime(AT);
  if (open) sylo.latest?.open();
  const state = () => live.getState();
  const line = (text: string): NotedLine => {
    const found = state().lines.find((each) => each.text === text);
    if (found === undefined) throw new Error(`no line reads “${text}”`);
    return found;
  };
  const texts = () => state().lines.map((each) => each.text);
  const sent = (type: ClientFrame["type"]) => sylo.asked.filter((frame) => frame.type === type);
  /** The connection is lost and opens again, as after a moment in the background. */
  const reconnect = async () => {
    const before = sylo.latest;
    before?.drop();
    await vi.advanceTimersByTimeAsync(600);
    await vi.waitFor(() => expect(sylo.latest).not.toBe(before));
    sylo.latest?.open();
  };
  return { sylo, chat, live, does: live.does, state, states, line, texts, sent, files, handing, reconnect };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Lets what was put off to the end of the step run: the next older page is asked for from there. */
const settled = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

describe("reading the facts", () => {
  test("lists what your Sylo keeps, newest first, each with who wrote it and its topic", async () => {
    const t = await signedIn();
    expect(t.sent("notes_list")).toHaveLength(1);
    expect(t.state()).toMatchObject({ status: "ready", more: false, total: 4 });
    expect(t.state().lines).toEqual([
      { id: "4", text: "Prefers the aisle seat on long flights", at: AT - 20 * MINUTE, by: "sylo", topic: "Travel" },
      { id: "3", text: "Allergic to penicillin", at: AT - 3 * 60 * MINUTE, by: "you", topic: "Health" },
      // an import's source is a word of the wire's: one this app has no name for is shown as nothing, never as the word itself
      { id: "2", text: "Works from home on Fridays", at: AT - 26 * 60 * MINUTE, by: "import", batch: "batch-1" },
      { id: "1", text: "Ana’s birthday is 12 May", at: AT - 9 * 24 * 60 * MINUTE, by: "sylo" },
    ]);
  });

  test("names an import's source where this app knows it", async () => {
    const t = await signedIn({ notes: [{ text: "Takes coffee black", by: "import", from: "file", batch: "batch-2" }] });
    expect(t.state().lines[0]).toMatchObject({ by: "import", from: "a file" });
    // every word this app sends has a name, and each is the name the import screen's own picker shows
    const named = await signedIn({
      notes: Object.keys(NOTED_SOURCES).map((from, i) => ({ text: `Line ${i}`, by: "import" as const, from, batch: `batch-${i}`, ago: i * MINUTE })),
    });
    expect(named.state().lines.map((line) => line.from)).toEqual(["ChatGPT", "Claude", "Gemini", "Meta AI", "Muse", "another app", "a file"]);
    for (const each of IMPORT_FROM) {
      // Hermes is kept under another app's word: the protocol has no origin of its own for it yet
      if (each !== "Another app" && each !== "Hermes") expect(NOTED_SOURCES[ASSISTANTS[each].word]).toBe(each);
    }
    expect(ASSISTANTS["Another app"].word).toBe("paste");
  });

  test("shows its bones while the first read is on its way, then says it couldn't be read, and reads when asked again", async () => {
    const t = await signedIn({}, false);
    expect(t.state()).toMatchObject({ status: "loading", lines: [] });
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS + 50);
    expect(t.state().status).toBe("unreachable");
    t.sylo.latest?.open();
    expect(t.state()).toMatchObject({ status: "ready" });
    expect(t.texts()).toHaveLength(4);
  });

  test("a list first looked at long after the session began is a read on its way, not one that went unanswered", async () => {
    // linked as a session links it, connected, and nothing looking at Mepedia for a while (a subject opened from Chat, later on)
    const sylo = new PretendSylo({ now: () => Date.now(), notes: KEPT, after: 1000 });
    const chat = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: () => sylo.socket(),
      newId: () => "msg-1",
      random: () => 0.5,
      now: () => Date.now(),
    });
    const live = new LiveNoted({ newId: () => "op-1", handOver: async () => "shared" });
    live.link(chat);
    chat.start();
    await vi.waitFor(() => expect(sylo.latest).toBeDefined());
    sylo.latest?.open();
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS * 3);
    expect(sylo.asked.filter((frame) => frame.type === "notes_list")).toEqual([]);
    // looked at now: the first page is asked for, and it is on its way, with its bones, for as long as a read is given
    live.subscribe(() => undefined);
    expect(live.getState()).toMatchObject({ status: "loading", lines: [] });
    await vi.advanceTimersByTimeAsync(1100);
    expect(live.getState()).toMatchObject({ status: "ready" });
    expect(live.getState().lines).toHaveLength(4);
  });

  test("a read your Sylo never answers ends in words, and Try again asks it again", async () => {
    const t = await signedIn({}, false);
    t.sylo.mute = (frame) => frame.type === "notes_list";
    t.sylo.latest?.open();
    expect(t.state().status).toBe("loading");
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS + 50);
    expect(t.state().status).toBe("unreachable");
    // asked again: bones for a while again, never bones for good
    void t.live.refresh();
    expect(t.state().status).toBe("loading");
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS + 50);
    expect(t.state().status).toBe("unreachable");
  });

  test("says not connected once the connection is lost for good, keeps what it read, and reads again when it is back", async () => {
    const t = await signedIn();
    t.sylo.latest?.drop();
    // a restart's quick reconnect is a read on its way over the lines shown, not yet "not connected"
    expect(t.state()).toMatchObject({ status: "loading" });
    expect(t.texts()).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.drop();
    expect(t.state().status).toBe("offline");
    expect(t.texts()).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1100);
    t.sylo.latest?.open();
    expect(t.state().status).toBe("ready");
  });

  test("an older Sylo: facts aren't available, and none are shown as if none were kept", async () => {
    const t = await signedIn({ minor: NOTES_MINOR - 1 });
    expect(t.state()).toMatchObject({ status: "unavailable", lines: [] });
    expect(t.state().total).toBeUndefined();
    expect(t.sent("notes_list")).toHaveLength(0);
  });

  test("a sealed Sylo without keys: locked, and listed once it can read them", async () => {
    const t = await signedIn({ sealed: true });
    expect(t.state()).toMatchObject({ status: "locked", lines: [] });
    t.sylo.unseal();
    expect(t.state().status).toBe("ready");
    expect(t.texts()).toHaveLength(4);
  });

  test("a read your Sylo turns down for now says busy, and is asked again only when the person says", async () => {
    const t = await signedIn({}, false);
    t.sylo.refuse = (frame) => (frame.type === "notes_list" ? "busy" : undefined);
    t.sylo.latest?.open();
    expect(t.state()).toMatchObject({ status: "busy", lines: [] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.sent("notes_list")).toHaveLength(1);
    t.sylo.refuse = undefined;
    void t.live.refresh();
    expect(t.state().status).toBe("ready");
  });

  test("loads older facts a page at a time, and every one when asked", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ text: `Fact ${12 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes, page: 5 });
    expect(t.state()).toMatchObject({ status: "ready", more: true, total: 12 });
    expect(t.texts()).toHaveLength(5);
    t.live.loadMore();
    expect(t.texts()).toHaveLength(10);
    t.does.readAll();
    expect(t.state().readingAll).toBe(true);
    await settled();
    expect(t.state()).toMatchObject({ status: "ready", more: false });
    expect(t.state().readingAll).toBeUndefined();
    expect(t.texts()).toHaveLength(12);
  });

  test("a page of older facts your Sylo turns down is asked again a minute later, not at once and again (review)", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ text: `Fact ${12 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes, page: 5 });
    t.sylo.refuse = (frame) => (frame.type === "notes_list" ? "busy" : undefined);
    t.does.readAll();
    await settled();
    expect(t.sent("notes_list")).toHaveLength(2);
    expect(t.state()).toMatchObject({ status: "ready", more: true, readingAll: true, moreHeld: true });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(t.sent("notes_list")).toHaveLength(2);
    // its minute up: asked once more, turned down again, and held again
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.sent("notes_list")).toHaveLength(3);
    expect(t.state().moreHeld).toBe(true);
    t.sylo.refuse = undefined;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(t.texts()).toHaveLength(12);
    expect(t.state()).toMatchObject({ status: "ready", more: false });
    expect(t.state().moreHeld).toBeUndefined();
    expect(t.state().readingAll).toBeUndefined();
  });

  test("an older page asked while another list is on its way waits for nothing, and is asked once that list is in (review)", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ text: `Fact ${12 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes, page: 5 });
    t.does.readAll();
    await settled();
    expect(t.texts()).toHaveLength(12);
    expect(t.state().moreHeld).toBeUndefined();
  });

  test("a change this device missed: the list is read again over the facts shown, and a change can still be asked meanwhile", async () => {
    const t = await signedIn();
    t.sylo.syloNotesUntold("Noted, and never told");
    t.sylo.hold = true;
    // the next change follows one this device never heard of: it lists again
    t.sylo.syloNotes("Noted after it");
    expect(t.sent("notes_list")).toHaveLength(2);
    expect(t.state().status).toBe("checking");
    expect(t.texts()).toContain("Allergic to penicillin");
    t.does.forget(t.line("Allergic to penicillin"));
    expect(t.sent("notes_remove")).toHaveLength(1);
    t.sylo.hold = false;
    t.sylo.release();
    expect(t.state().status).toBe("ready");
    expect(t.texts().slice(0, 2)).toEqual(["Noted after it", "Noted, and never told"]);
    expect(t.texts()).not.toContain("Allergic to penicillin");
  });

  test("does not read the list again from the top when asked to refresh a list it holds", async () => {
    const t = await signedIn();
    void t.live.refresh();
    void t.live.refresh();
    expect(t.sent("notes_list")).toHaveLength(1);
  });

  test("tells no one, and keeps its state the same object, when nothing it shows changed", async () => {
    const t = await signedIn();
    await settled();
    const before = t.state();
    const told = t.states.length;
    // a refresh of a list it holds, a put-back offer let go with none offered, a streamed word in Chat: none of them changes a fact
    void t.live.refresh();
    t.does?.dropPutBack();
    t.sylo.say({ type: "delta", messageId: "m-live", text: "Hel" } as never);
    await settled();
    await vi.advanceTimersByTimeAsync(SLOW_MS + MINUTE);
    expect(t.state()).toBe(before);
    expect(t.states).toHaveLength(told);
    // and a fact that does change is told
    t.sylo.syloNotes("The spare key is at number 14");
    expect(t.states.length).toBeGreaterThan(told);
    expect(t.state()).not.toBe(before);
  });

  test("keeps a line the same object while its fact reads the same, so its row keeps its place", async () => {
    const t = await signedIn();
    const before = t.state().lines;
    t.sylo.syloNotes("The spare key is at number 14");
    expect(t.texts()[0]).toBe("The spare key is at number 14");
    expect(t.state().lines.slice(1)).toEqual(before);
    for (const [i, line] of before.entries()) expect(t.state().lines[i + 1]).toBe(line);
  });
});

describe("your Sylo's own changes, while the list is open", () => {
  test("a fact it adds, corrects or forgets in Chat shows in place", async () => {
    const t = await signedIn();
    const id = t.sylo.syloNotes("Maya’s cello lessons are on Wednesdays", "Family");
    expect(t.state().lines[0]).toMatchObject({ text: "Maya’s cello lessons are on Wednesdays", by: "sylo", topic: "Family" });
    expect(t.state().total).toBe(5);
    t.sylo.syloCorrects(id, "Maya’s cello lessons are on Thursdays");
    expect(t.state().lines[0]).toMatchObject({ text: "Maya’s cello lessons are on Thursdays", changed: AT });
    t.sylo.syloForgets(id);
    expect(t.texts()).not.toContain("Maya’s cello lessons are on Thursdays");
    expect(t.state().total).toBe(4);
  });

  test("the words before its change are kept nowhere here, and it offers no put-back for a fact this device didn't forget", async () => {
    const t = await signedIn();
    const before = t.states.length;
    t.sylo.syloCorrects(3, "Allergic to amoxicillin");
    t.sylo.syloForgets(4);
    // every state since the change: neither the corrected note's old words nor the forgotten note's are in any of them
    const since = JSON.stringify(t.states.slice(before).map((state) => [state, [...(state.doing ?? [])]]));
    expect(since).toContain("Allergic to amoxicillin");
    expect(since).not.toContain("Allergic to penicillin");
    expect(JSON.stringify(t.state())).not.toContain("Prefers the aisle seat");
    expect(t.state().putBack).toBeUndefined();
    expect(t.state().said).toBeUndefined();
  });
});

describe("forgetting a fact", () => {
  test("says forgetting until your Sylo says it is gone, then offers a put-back", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    const line = t.line("Allergic to penicillin");
    t.does.forget(line);
    expect(t.sent("notes_remove")).toEqual([{ type: "notes_remove", opId: "op-1", store: "pretend-store-1", notes: [{ note: 3, version: 1 }] }]);
    expect(t.state().doing?.get("3")).toEqual({ kind: "forgetting" });
    expect(t.texts()).toContain("Allergic to penicillin");
    expect(t.state().putBack).toBeUndefined();
    // a double tap asks once
    t.does.forget(line);
    expect(t.sent("notes_remove")).toHaveLength(1);
    t.sylo.release();
    expect(t.texts()).not.toContain("Allergic to penicillin");
    expect(t.state().doing?.size).toBe(0);
    expect(t.state().total).toBe(3);
    expect(t.state().said).toEqual({ seq: 1, kind: "forgotten", count: 1 });
    expect(t.state().putBack).toEqual({ count: 1, until: AT + PUT_BACK_MS - PUT_BACK_MARGIN_MS, putting: false });
    // the forgotten words are in nothing the screen reads
    expect(JSON.stringify([t.state(), [...(t.state().doing ?? [])]])).not.toContain("penicillin");
  });

  test("puts it back as it was, with the words this device held, and lets go of them", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.hold = true;
    t.does.putBack();
    expect(t.sent("note_restore")).toEqual([
      { type: "note_restore", opId: "op-2", store: "pretend-store-1", note: 3, text: "Allergic to penicillin", topic: "Health" },
    ]);
    expect(t.state().putBack).toMatchObject({ putting: true });
    // a second press while it is on its way asks nothing more
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(1);
    t.sylo.release();
    expect(t.state().putBack).toBeUndefined();
    expect(t.state().said).toEqual({ seq: 2, kind: "put_back", count: 1 });
    expect(t.state().lines[1]).toMatchObject({ id: "3", text: "Allergic to penicillin", by: "you", topic: "Health", at: AT - 3 * 60 * MINUTE });
    // nothing is left to put back a second time
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(1);
  });

  test("puts back every fact forgotten in the last ten minutes, each once", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    await vi.advanceTimersByTimeAsync(MINUTE);
    t.does.forget(t.line("Ana’s birthday is 12 May"));
    expect(t.state().putBack).toMatchObject({ count: 2, until: AT + MINUTE + PUT_BACK_MS - PUT_BACK_MARGIN_MS });
    t.does.putBack();
    expect(t.sent("note_restore").map((frame) => (frame.type === "note_restore" ? frame.note : 0))).toEqual([3, 1]);
    expect(t.state().putBack).toBeUndefined();
    expect(t.state().said).toMatchObject({ kind: "put_back", count: 2 });
    expect(t.texts()).toEqual(["Prefers the aisle seat on long flights", "Allergic to penicillin", "Works from home on Fridays", "Ana’s birthday is 12 May"]);
  });

  test("lets go of the words when their ten minutes are up, with nobody pressing anything", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    await vi.advanceTimersByTimeAsync(PUT_BACK_MS - PUT_BACK_MARGIN_MS - 1000);
    expect(t.state().putBack).toMatchObject({ count: 1 });
    await vi.advanceTimersByTimeAsync(1100);
    expect(t.state().putBack).toBeUndefined();
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(0);
  });

  test("a put-back your Sylo never answers is given up when the words are let go: the session holds them no longer, and the bar says it couldn't confirm", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.mute = (frame) => frame.type === "note_restore";
    t.does.putBack();
    expect(JSON.stringify([...t.chat.notes.ops])).toContain("penicillin");
    await vi.advanceTimersByTimeAsync(PUT_BACK_MS - PUT_BACK_MARGIN_MS - 1000);
    expect(t.chat.notes.ops.size).toBe(1);
    expect(t.state().putBack).toMatchObject({ count: 1, putting: true });
    await vi.advanceTimersByTimeAsync(1100);
    // no welcome came and none was needed: the op went by the clock, with its words
    expect(t.chat.notes.ops.size).toBe(0);
    expect(JSON.stringify([[...t.chat.notes.ops], t.state(), t.live.putBacks.of(3, "pretend-store-1")])).not.toContain("penicillin");
    // said until it is dismissed, with nothing left to try again with: the words went at the same moment
    expect(t.state().putBack).toEqual({ count: 0, until: 0, putting: false, failed: { why: "unknown", count: 1 } });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(t.state().putBack).toEqual({ count: 0, until: 0, putting: false, failed: { why: "unknown", count: 1 } });
    t.does.dropPutBack();
    expect(t.state().putBack).toBeUndefined();
    // and it goes on no later connection
    t.sylo.mute = undefined;
    await t.reconnect();
    expect(t.sent("note_restore")).toHaveLength(1);
  });

  test("the same while this device has no connection: a put-back sent and cut off is not kept for whenever one comes", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.mute = (frame) => frame.type === "note_restore";
    t.does.putBack();
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(PUT_BACK_MS - PUT_BACK_MARGIN_MS + 100);
    expect(t.chat.notes.ops.size).toBe(0);
    expect(t.state().putBack).toMatchObject({ count: 0, failed: { why: "unknown", count: 1 } });
  });

  test("a put-back pressed as its words' time comes is not asked of your Sylo, and nothing is said of your Sylo for it", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    const restore = t.chat.restoreNote.bind(t.chat);
    // the time comes between the press and the asking: the session takes no op whose time has come
    t.chat.restoreNote = (...args) => {
      vi.setSystemTime(AT + PUT_BACK_MS - PUT_BACK_MARGIN_MS);
      return restore(...args);
    };
    t.does.putBack();
    expect(t.sent("note_restore")).toEqual([]);
    expect(t.chat.notes.ops.size).toBe(0);
    // the offer went as it does on time, with no sentence about a put-back that was never asked for
    expect(t.state().putBack).toBeUndefined();
  });

  test("names in each put-back the time its words are let go, and in no other op any time at all", async () => {
    const t = await signedIn();
    const asked: unknown[] = [];
    const restore = t.chat.restoreNote.bind(t.chat);
    t.chat.restoreNote = (...args) => {
      asked.push(args.at(-1));
      return restore(...args);
    };
    t.does.forget(t.line("Allergic to penicillin"));
    await vi.advanceTimersByTimeAsync(MINUTE);
    t.does.putBack();
    expect(asked).toEqual([{ giveUpAt: AT + PUT_BACK_MS - PUT_BACK_MARGIN_MS }]);
    expect(t.chat.notes.ops.size).toBe(0);
  });

  test("never offers a put-back your Sylo would no longer take: the offer ends before its ten minutes do", async () => {
    const t = await signedIn();
    // the removal reaches your Sylo late: its ten minutes start then, and this device's started when it sent
    t.sylo.hold = true;
    t.does.forget(t.line("Allergic to penicillin"));
    await vi.advanceTimersByTimeAsync(30_000);
    t.sylo.hold = false;
    t.sylo.release();
    expect(t.state().putBack?.until).toBe(AT + PUT_BACK_MS - PUT_BACK_MARGIN_MS);
    await vi.advanceTimersByTimeAsync(PUT_BACK_MS - PUT_BACK_MARGIN_MS - 30_000 - 100);
    t.does.putBack();
    expect(t.state().putBack).toBeUndefined();
    expect(t.texts()).toContain("Allergic to penicillin");
  });

  test("lets go of the words when the person dismisses the offer", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.does.dropPutBack();
    expect(t.state().putBack).toBeUndefined();
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(0);
  });

  test("a put-back your Sylo says is too late lets go of the words and says so", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.refuse = (frame) => (frame.type === "note_restore" ? "gone" : undefined);
    t.does.putBack();
    expect(t.state().putBack).toEqual({ count: 0, until: 0, putting: false, failed: { why: "gone", count: 1 } });
    expect(t.texts()).not.toContain("Allergic to penicillin");
    t.does.dropPutBack();
    expect(t.state().putBack).toBeUndefined();
  });

  test("a put-back that couldn't be sent keeps the words for another try, inside the ten minutes", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.refuse = (frame) => (frame.type === "note_restore" ? "busy" : undefined);
    t.does.putBack();
    expect(t.state().putBack).toMatchObject({ count: 1, putting: false, failed: { why: "busy", count: 1 } });
    t.sylo.refuse = undefined;
    t.does.putBack();
    expect(t.state().putBack).toBeUndefined();
    expect(t.texts()).toContain("Allergic to penicillin");
  });

  test("keeps the offer across a moment without a connection when nothing changed meanwhile", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    await t.reconnect();
    expect(t.state().status).toBe("ready");
    expect(t.sent("notes_list")).toHaveLength(1);
    expect(t.state().putBack).toMatchObject({ count: 1 });
    t.does.putBack();
    expect(t.texts()).toContain("Allergic to penicillin");
  });

  test("keeps the offer when the list is read again under the same store, and puts the fact back under the marker kept with its words", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.latest?.drop();
    // a change this device missed: on coming back it lists again from the top, and every note it holds is read anew
    t.sylo.syloNotes("Noted while this device was away");
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.sent("notes_list")).toHaveLength(2);
    expect(t.texts()).toContain("Noted while this device was away");
    // the store is the one the note was forgotten under: its id still names it, and the offer stands
    expect(t.state().putBack).toMatchObject({ count: 1, putting: false });
    expect(t.state().putBack?.failed).toBeUndefined();
    t.does.putBack();
    expect(t.sent("note_restore")).toEqual([
      { type: "note_restore", opId: "op-2", store: "pretend-store-1", note: 3, text: "Allergic to penicillin", topic: "Health" },
    ]);
    expect(t.state().putBack).toBeUndefined();
    expect(t.texts()).toContain("Allergic to penicillin");
  });

  test("lets go of the words when your Sylo's store starts again, so a put-back can't name another store's fact", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.startAgain([{ text: "Another store’s third fact" }, { text: "Another store’s second fact" }, { text: "Another store’s first fact" }]);
    expect(t.texts()).toEqual(["Another store’s third fact", "Another store’s second fact", "Another store’s first fact"]);
    // the offer ends early, and says why in place of vanishing: no words are held, and nothing is left to press but Dismiss
    expect(t.state().putBack).toEqual({ count: 0, until: 0, putting: false, failed: { why: "reread", count: 1 } });
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(0);
    t.does.dropPutBack();
    expect(t.state().putBack).toBeUndefined();
  });

  test("lets go of the words when the store starts again with facts that read the same: the marker decides, not what is listed", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    // a history read back into a lost storage: the same notes under the same ids, and another marker
    t.sylo.startAgain(KEPT);
    expect(t.texts()).toEqual(KEPT.map((note) => note.text));
    expect(t.state().putBack).toEqual({ count: 0, until: 0, putting: false, failed: { why: "reread", count: 1 } });
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(0);
  });

  test("a line drawn under one store sends nothing to the fact another store keeps under its id, and the row says the facts were read again", async () => {
    const t = await signedIn();
    const drawn = t.line("Allergic to penicillin");
    t.sylo.startAgain([{ text: "Another store’s third fact" }, { text: "Another store’s second fact" }, { text: "Another store’s first fact" }]);
    t.does.forget(drawn);
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why: "reread" });
    t.does.forgetAll({ count: 4, newest: drawn });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    expect(t.sent("notes_remove")).toHaveLength(0);
    expect(t.sylo.notes.map((note) => note.text)).toEqual(["Another store’s third fact", "Another store’s second fact", "Another store’s first fact"]);
  });

  test("a line drawn under one store is not taken for the same-looking fact of another: its own marker goes with it, and is refused", async () => {
    const t = await signedIn();
    const drawn = t.line("Allergic to penicillin");
    const newest = t.line("Prefers the aisle seat on long flights");
    // a history read back: every note reads as it did, under the ids it had, in a store with another marker
    t.sylo.startAgain(KEPT);
    expect(t.line("Allergic to penicillin")).toEqual(drawn);
    expect(t.line("Allergic to penicillin")).not.toBe(drawn);
    t.does.forget(drawn);
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why: "reread" });
    t.does.forgetAll({ count: 4, newest });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    expect(t.sylo.asked.filter((frame) => frame.type !== "notes_list")).toEqual([]);
    expect(t.sylo.notes.map((note) => note.text)).toEqual(KEPT.map((note) => note.text));
    // the line as it is drawn now carries the marker it was read under, and goes
    t.does.settle("3");
    t.does.forget(t.line("Allergic to penicillin"));
    expect(t.sent("notes_remove")).toEqual([{ type: "notes_remove", opId: "op-2", store: "pretend-store-2", notes: [{ note: 3, version: 1 }] }]);
    expect(t.texts()).not.toContain("Allergic to penicillin");
  });

  test("a fact forgotten here can still be put back after another device forgot the rest: the device has its words and the store is the same", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.elsewhereForgetsAll();
    expect(t.texts()).toEqual([]);
    expect(t.state().putBack).toMatchObject({ count: 1 });
    t.does.putBack();
    expect(t.texts()).toEqual(["Allergic to penicillin"]);
    expect(t.state().putBack).toBeUndefined();
  });

  test("lets go of the words of the only fact when the store starts again empty", async () => {
    const t = await signedIn({ notes: [{ text: "The only fact" }] });
    t.does.forget(t.line("The only fact"));
    expect(t.state().putBack).toMatchObject({ count: 1 });
    // nothing is listed before or after: only the marker says the ids are another store's now. The new store's page comes a
    // moment after its marker, as over a real connection.
    t.sylo.hold = true;
    t.sylo.startAgain([]);
    expect(t.state()).toMatchObject({ status: "loading", lines: [] });
    t.sylo.hold = false;
    t.sylo.release();
    expect(t.state()).toMatchObject({ status: "ready", lines: [] });
    expect(t.state().putBack).toEqual({ count: 0, until: 0, putting: false, failed: { why: "reread", count: 1 } });
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(0);
  });

  test("a fact that changed meanwhile is not forgotten, and says so with the newer words listed", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.hold = false;
    t.sylo.elsewhereCorrects(3, "Allergic to penicillin and latex");
    t.sylo.release();
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why: "changed" });
    expect(t.texts()).toContain("Allergic to penicillin and latex");
    expect(t.state().putBack).toBeUndefined();
    expect(t.state().said).toBeUndefined();
  });

  test("a fact already forgotten elsewhere goes without a put-back from here", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.hold = false;
    t.sylo.syloForgets(3);
    t.sylo.release();
    expect(t.texts()).not.toContain("Allergic to penicillin");
    expect(t.state().doing?.size).toBe(0);
    expect(t.state().putBack).toBeUndefined();
  });

  test.each([
    ["busy", "busy"],
    ["stale", "reread"],
  ])("your Sylo turning it down (%s) leaves the fact, and the row says why", async (code, why) => {
    const t = await signedIn();
    t.sylo.refuse = (frame) => (frame.type === "notes_remove" ? code : undefined);
    t.does.forget(t.line("Allergic to penicillin"));
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why });
    expect(t.state().putBack).toBeUndefined();
    expect(t.sylo.notes).toHaveLength(4);
  });

  test("with no connection a forget is kept, shown as on its way, and sent once the connection and the list are back", async () => {
    const t = await signedIn();
    const line = t.line("Allergic to penicillin");
    t.sylo.latest?.drop();
    t.does.forget(line);
    expect(t.state().doing?.get("3")).toEqual({ kind: "forgetting", held: "offline" });
    expect(t.sent("notes_remove")).toHaveLength(0);
    expect(t.texts()).toContain("Allergic to penicillin");
    await t.reconnect();
    await settled();
    expect(t.sent("notes_remove")).toHaveLength(1);
    expect(t.texts()).not.toContain("Allergic to penicillin");
    expect(t.state().doing?.size).toBe(0);
    expect(t.state().putBack).toMatchObject({ count: 1 });
  });

  test("an act asked with no connection starts one, rather than waiting out the retry", async () => {
    const t = await signedIn();
    const line = t.line("Allergic to penicillin");
    const start = vi.spyOn(t.chat, "start");
    t.sylo.latest?.drop();
    t.does.forget(line);
    expect(start).toHaveBeenCalled();
  });

  test("what waits for a connection says so, and tells it did not go once the wait runs out", async () => {
    const t = await signedIn();
    t.sylo.latest?.drop();
    t.does.forget(t.line("Allergic to penicillin"));
    // the connection never comes back (each new socket is left unopened)
    await vi.advanceTimersByTimeAsync(HELD_ACT_MS - 1000);
    expect(t.state().doing?.get("3")).toEqual({ kind: "forgetting", held: "offline" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why: "offline" });
    t.sylo.latest?.open();
    await settled();
    expect(t.sent("notes_remove")).toHaveLength(0);
  });
});

describe("what the person says of a fact besides its words", () => {
  const weights: PretendOptions["notes"] = [
    { text: "Allergic to penicillin", by: "you", ago: 3 * 60 * MINUTE },
    { text: "Prefers the aisle seat", ago: 20 * MINUTE, importance: 40 },
    { text: "Plays the cello", ago: 30 * MINUTE, faded: true },
  ];

  test("offers it only where your Sylo takes it", async () => {
    expect((await signedIn({ notes: weights, minor: SOURCES_MINOR })).state().weighs).toBe(true);
    expect((await signedIn({ notes: weights, minor: NOTES_MINOR })).state().weighs).toBeUndefined();
  });

  test("marks a fact sensitive from the version it was drawn at, and shows it only once your Sylo says so", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    t.sylo.hold = true;
    const line = t.line("Allergic to penicillin");
    t.does.weigh(line, { sensitive: true });
    expect(t.sent("note_edit")).toEqual([{ type: "note_edit", opId: "op-1", store: "pretend-store-1", note: 3, version: 1, sensitive: true }]);
    expect(t.state().doing?.get(line.id)).toEqual({ kind: "weighing", pending: { sensitive: true } });
    expect(t.line("Allergic to penicillin").sensitive).toBeUndefined();
    // a double tap asks once
    t.does.weigh(line, { sensitive: true });
    expect(t.sent("note_edit")).toHaveLength(1);
    t.sylo.release();
    expect(t.state().doing?.size).toBe(0);
    expect(t.line("Allergic to penicillin")).toMatchObject({ sensitive: true, by: "you" });
    expect(t.line("Allergic to penicillin").changed).toBeUndefined();
  });

  test("takes the mark away, and sets an importance that is the person's from then on", async () => {
    const t = await signedIn({ notes: [{ text: "Allergic to penicillin", by: "you", sensitive: true }], minor: SOURCES_MINOR });
    t.does.weigh(t.line("Allergic to penicillin"), { sensitive: false });
    expect(t.line("Allergic to penicillin").sensitive).toBeUndefined();
    t.does.weigh(t.line("Allergic to penicillin"), { importance: 90 });
    expect(t.sent("note_edit").at(-1)).toMatchObject({ importance: 90 });
    expect(t.line("Allergic to penicillin")).toMatchObject({ importance: 90, importanceBy: "you" });
  });

  test("edits a fact's words from the version it was drawn at, who wrote it and when staying as they were", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    t.sylo.hold = true;
    const line = t.line("Allergic to penicillin");
    t.does.weigh(line, { text: "Allergic to penicillin and aspirin" });
    expect(t.sent("note_edit")).toEqual([
      { type: "note_edit", opId: "op-1", store: "pretend-store-1", note: 3, version: 1, text: "Allergic to penicillin and aspirin" },
    ]);
    expect(t.state().doing?.get(line.id)).toEqual({ kind: "weighing", pending: { text: "Allergic to penicillin and aspirin" } });
    expect(t.line("Allergic to penicillin")).toBeDefined();
    t.sylo.release();
    expect(t.state().doing?.size).toBe(0);
    expect(t.line("Allergic to penicillin and aspirin")).toMatchObject({ by: "you", at: line.at });
  });

  test("a step set with no connection is shown as set, kept, and sent once the connection is back; the mark is still offered meanwhile", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    const line = t.line("Prefers the aisle seat");
    t.sylo.latest?.drop();
    expect(t.state().weighs).toBe(true);
    t.does.weigh(line, { importance: 90 });
    expect(t.state().doing?.get(line.id)).toEqual({ kind: "weighing", held: "offline", pending: { importance: 90 } });
    expect(t.sent("note_edit")).toHaveLength(0);
    // a second word before it is back joins the first: one change goes, with both
    t.does.weigh(t.line("Prefers the aisle seat"), { importance: 60, sensitive: true });
    expect(t.state().doing?.get(line.id)).toEqual({ kind: "weighing", held: "offline", pending: { importance: 60, sensitive: true } });
    await t.reconnect();
    await settled();
    expect(t.sent("note_edit")).toEqual([{ type: "note_edit", opId: "op-1", store: "pretend-store-1", note: 2, version: 1, importance: 60, sensitive: true }]);
    expect(t.state().doing?.size).toBe(0);
    expect(t.line("Prefers the aisle seat")).toMatchObject({ importance: 60, importanceBy: "you", sensitive: true });
  });

  test("a fact forgotten after a step was set offline goes as forgotten alone: the step is never sent", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    const line = t.line("Prefers the aisle seat");
    t.sylo.latest?.drop();
    t.does.weigh(line, { importance: 90 });
    t.does.forget(line);
    expect(t.state().doing?.get(line.id)).toEqual({ kind: "forgetting", held: "offline" });
    await t.reconnect();
    await settled();
    expect(t.sent("note_edit")).toHaveLength(0);
    expect(t.sent("notes_remove")).toHaveLength(1);
    expect(t.texts()).not.toContain("Prefers the aisle seat");
  });

  test("an act kept offline is refused as changed, and the fact stays, when it was changed meanwhile", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    const line = t.line("Prefers the aisle seat");
    t.sylo.latest?.drop();
    t.does.forget(line);
    // the same fact is reworded by your Sylo while this device is away
    t.sylo.syloCorrects(2, "Prefers the window seat");
    await t.reconnect();
    await settled();
    // it goes at the version the person saw, so your Sylo is the one to refuse it
    expect(t.sent("notes_remove")).toHaveLength(1);
    expect(t.state().doing?.get(line.id)).toEqual({ kind: "failed", what: "forget", why: "changed" });
    expect(t.texts()).toContain("Prefers the window seat");
  });

  test("sends nothing for an edit that changes nothing or leaves no words", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    t.does.weigh(t.line("Allergic to penicillin"), { text: "Allergic to penicillin" });
    t.does.weigh(t.line("Allergic to penicillin"), { text: "   " });
    expect(t.sent("note_edit")).toHaveLength(0);
  });

  test("brings a faded fact back", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    expect(t.line("Plays the cello").faded).toBe(true);
    t.does.weigh(t.line("Plays the cello"), { faded: false });
    expect(t.sent("note_edit").at(-1)).toMatchObject({ faded: false });
    expect(t.line("Plays the cello").faded).toBeUndefined();
  });

  test("says once that a fact faded, for the Undo that brings it back; bringing it back says nothing", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    const line = t.line("Prefers the aisle seat");
    t.does.weigh(line, { faded: true });
    expect(t.state().said).toMatchObject({ kind: "faded", count: 1, line: line.id });
    const seq = t.state().said?.seq;
    t.does.weigh(t.line("Plays the cello"), { faded: false });
    expect(t.state().said?.seq).toBe(seq);
  });

  test("says why when it is turned down, and leaves the fact as it was", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    t.sylo.refuse = (frame) => (frame.type === "note_edit" ? "busy" : undefined);
    const line = t.line("Prefers the aisle seat");
    t.does.weigh(line, { importance: 70 });
    expect(t.state().doing?.get(line.id)).toEqual({ kind: "failed", what: "weigh", why: "busy" });
    expect(t.line("Prefers the aisle seat").importance).toBe(40);
    t.does.settle(line.id);
    expect(t.state().doing?.size).toBe(0);
  });

  test("asks nothing for a fact that changed since it was drawn", async () => {
    const t = await signedIn({ notes: weights, minor: SOURCES_MINOR });
    const line = t.line("Prefers the aisle seat");
    t.does.weigh(t.line("Prefers the aisle seat"), { importance: 10 });
    t.does.settle(line.id);
    t.does.weigh(line, { importance: 90 });
    expect(t.sent("note_edit")).toHaveLength(1);
    expect(t.state().doing?.get(line.id)).toEqual({ kind: "failed", what: "weigh", why: "changed" });
  });
});

describe("forgetting many facts at once (a page of Mepedia's globe)", () => {
  /** The removals of many sent: each one's notes, as ids. */
  const removals = (t: Awaited<ReturnType<typeof signedIn>>) =>
    t.sent("notes_remove").map((frame) => (frame.type === "notes_remove" ? (frame.notes ?? []).map((each) => each.note) : []));

  test("removes the facts as drawn, by id and version, ids rising, and each keeps its own put-back", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    const lines = [t.line("Ana’s birthday is 12 May"), t.line("Prefers the aisle seat on long flights"), t.line("Allergic to penicillin")];
    t.does.forgetMany(lines);
    expect(t.sent("notes_remove")).toEqual([
      {
        type: "notes_remove",
        opId: "op-1",
        store: "pretend-store-1",
        notes: [
          { note: 1, version: 1 },
          { note: 3, version: 1 },
          { note: 4, version: 1 },
        ],
      },
    ]);
    for (const id of ["1", "3", "4"]) expect(t.state().doing?.get(id)).toEqual({ kind: "forgetting" });
    // nothing is said to have gone before your Sylo says so, and a second press asks nothing more
    expect(t.texts()).toHaveLength(4);
    t.does.forgetMany(lines);
    expect(t.sent("notes_remove")).toHaveLength(1);
    t.sylo.release();
    expect(t.texts()).toEqual(["Works from home on Fridays"]);
    expect(t.state().doing?.size).toBe(0);
    expect(t.state().said).toEqual({ seq: 1, kind: "forgotten", count: 3 });
    expect(t.state().putBack).toEqual({ count: 3, until: AT + PUT_BACK_MS - PUT_BACK_MARGIN_MS, putting: false });
    // and each comes back, with its own words, as its own put-back
    t.sylo.hold = false;
    t.does.putBack();
    expect(t.sent("note_restore").map((frame) => (frame.type === "note_restore" ? [frame.note, frame.text] : []))).toEqual([
      [1, "Ana’s birthday is 12 May"],
      [3, "Allergic to penicillin"],
      [4, "Prefers the aisle seat on long flights"],
    ]);
    expect(t.texts()).toHaveLength(4);
    expect(t.state().said).toMatchObject({ kind: "put_back", count: 3 });
  });

  test("sends at most a frame's worth of facts in one removal, in as many removals as it takes", async () => {
    const notes = Array.from({ length: 230 }, (_, i) => ({ text: `Fact ${230 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes });
    t.does.readAll();
    await settled();
    expect(t.texts()).toHaveLength(230);
    t.does.forgetMany(t.state().lines);
    expect(removals(t).map((ids) => ids.length)).toEqual([100, 100, 30]);
    expect(removals(t).flat()).toEqual(Array.from({ length: 230 }, (_, i) => i + 1));
    expect(t.texts()).toHaveLength(0);
    expect(t.state().putBack?.count).toBe(230);
    expect(t.state().said).toMatchObject({ kind: "forgotten", count: 230 });
  });

  test("puts back forty at once, the soonest to run out first, and the rest a minute later from the same press", async () => {
    const notes = Array.from({ length: 50 }, (_, i) => ({ text: `Fact ${50 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes });
    t.does.readAll();
    await settled();
    t.does.forgetMany(t.state().lines.slice(0, 10));
    await vi.advanceTimersByTimeAsync(MINUTE);
    t.does.forgetMany(t.state().lines);
    expect(t.state().putBack?.count).toBe(50);
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(PUT_BACK_AT_ONCE);
    // the ten forgotten first run out first, so they go back first
    expect(
      t
        .sent("note_restore")
        .slice(0, 10)
        .map((frame) => (frame.type === "note_restore" ? frame.note : 0))
        .sort((a, b) => b - a),
    ).toEqual(Array.from({ length: 10 }, (_, i) => 50 - i));
    // one press puts every note back: the rest go a minute after the first forty, with no press of their own (review)
    expect(t.state().said?.kind).toBe("forgotten");
    expect(t.state().putBack).toMatchObject({ count: 10, putting: true, back: PUT_BACK_AT_ONCE });
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(PUT_BACK_AT_ONCE);
    await vi.advanceTimersByTimeAsync(MINUTE - 1_000);
    expect(t.sent("note_restore")).toHaveLength(PUT_BACK_AT_ONCE);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.sent("note_restore")).toHaveLength(50);
    expect(t.state().putBack).toBeUndefined();
    expect(t.texts()).toHaveLength(50);
    // said once, for the whole put-back
    expect(t.state().said).toMatchObject({ kind: "put_back", count: 50 });
  });

  test("a page's worth of facts put back by one press, forty a minute, inside the ten minutes", async () => {
    const notes = Array.from({ length: 130 }, (_, i) => ({ text: `Fact ${130 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes });
    t.does.readAll();
    await settled();
    t.does.forgetMany(t.state().lines);
    expect(t.state().putBack?.count).toBe(130);
    t.does.putBack();
    const counts: number[] = [t.sent("note_restore").length];
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(MINUTE);
      counts.push(t.sent("note_restore").length);
    }
    expect(counts).toEqual([40, 80, 120, 130]);
    expect(t.texts()).toHaveLength(130);
    expect(t.state().putBack).toBeUndefined();
    expect(t.state().said).toMatchObject({ kind: "put_back", count: 130 });
  });

  test("a put-back that stops part-way says how many came back, never that none did", async () => {
    const notes = Array.from({ length: 60 }, (_, i) => ({ text: `Fact ${60 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes });
    t.does.readAll();
    await settled();
    t.does.forgetMany(t.state().lines);
    t.does.putBack();
    expect(t.texts()).toHaveLength(40);
    // your Sylo is busy when the next forty go: the twenty left stay offered, and the bar says forty came back
    t.sylo.refuse = (frame) => (frame.type === "note_restore" ? "busy" : undefined);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(t.state().putBack).toMatchObject({ count: 20, putting: false, failed: { why: "busy", count: 20, back: 40 } });
    expect(t.state().said).toMatchObject({ kind: "put_back", count: 40 });
    // nothing more goes without a press
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(t.sent("note_restore")).toHaveLength(60);
    t.sylo.refuse = undefined;
    t.does.putBack();
    expect(t.texts()).toHaveLength(60);
    expect(t.state().putBack).toBeUndefined();
  });

  test("a fact too late to put back doesn't stop the rest; a receipt's put-back waits while the bar's does", async () => {
    const notes = Array.from({ length: 50 }, (_, i) => ({ text: `Fact ${50 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes });
    t.does.readAll();
    await settled();
    t.does.forgetMany(t.state().lines);
    const store = t.chat.notes.store ?? "";
    // the first one sent is too late at your Sylo
    let late: number | undefined;
    t.sylo.refuse = (frame) => {
      if (frame.type !== "note_restore") return undefined;
      late ??= frame.note;
      return frame.note === late ? "gone" : undefined;
    };
    t.does.putBack();
    expect(t.texts()).toHaveLength(39);
    expect(t.state().putBack).toMatchObject({ count: 10, putting: true, back: 39 });
    // one put-back at a time: a receipt's press while the bar's waits for its minute asks nothing
    const sentBack = new Set(t.sent("note_restore").map((frame) => (frame.type === "note_restore" ? frame.note : 0)));
    const waiting = Array.from({ length: 50 }, (_, i) => i + 1).find((note) => !sentBack.has(note)) ?? 0;
    expect(t.live.putBacks.of(waiting, store)).toBeDefined();
    t.live.putBacks.putBack(waiting, store);
    expect(t.sent("note_restore")).toHaveLength(PUT_BACK_AT_ONCE);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(t.texts()).toHaveLength(49);
    expect(t.state().putBack).toMatchObject({ count: 0, putting: false, failed: { why: "gone", count: 1, back: 49 } });
  });

  test("Dismiss while a put-back waits for its next minute stops it there", async () => {
    const notes = Array.from({ length: 50 }, (_, i) => ({ text: `Fact ${50 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes });
    t.does.readAll();
    await settled();
    t.does.forgetMany(t.state().lines);
    t.does.putBack();
    t.does.dropPutBack();
    expect(t.state().putBack).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(t.sent("note_restore")).toHaveLength(PUT_BACK_AT_ONCE);
    expect(t.texts()).toHaveLength(PUT_BACK_AT_ONCE);
  });

  test("a fact that reads otherwise by now is not sent and says so; one no longer listed goes quietly; the rest go", async () => {
    const t = await signedIn();
    const lines = [t.line("Ana’s birthday is 12 May"), t.line("Allergic to penicillin"), t.line("Works from home on Fridays")];
    t.sylo.elsewhereCorrects(3, "Allergic to penicillin and latex");
    t.sylo.syloForgets(2);
    t.does.forgetMany(lines);
    expect(removals(t)).toEqual([[1]]);
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why: "changed" });
    expect(t.state().doing?.has("2")).toBe(false);
    expect(t.texts()).toEqual(["Prefers the aisle seat on long flights", "Allergic to penicillin and latex"]);
    expect(t.state().putBack?.count).toBe(1);
  });

  test("one fact changing at your Sylo as the removal arrives: the rest are sent once more, alone, and that one says it changed", async () => {
    const t = await signedIn();
    let first = true;
    t.sylo.refuse = (frame) => {
      if (frame.type === "notes_remove" && first) {
        first = false;
        t.sylo.elsewhereCorrects(3, "Allergic to penicillin and latex");
      }
      return undefined;
    };
    t.does.forgetMany([t.line("Ana’s birthday is 12 May"), t.line("Allergic to penicillin"), t.line("Prefers the aisle seat on long flights")]);
    expect(removals(t)).toEqual([
      [1, 3, 4],
      [1, 4],
    ]);
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why: "changed" });
    expect(t.texts()).toEqual(["Allergic to penicillin and latex", "Works from home on Fridays"]);
    expect(t.state().putBack?.count).toBe(2);
    expect(t.state().said).toMatchObject({ kind: "forgotten", count: 2 });
  });

  test("sends them once more only once: a second change leaves every row saying so, and nothing goes", async () => {
    const t = await signedIn();
    t.sylo.refuse = (frame) => {
      if (frame.type === "notes_remove") {
        const named = frame.notes?.[0]?.note;
        const now = t.sylo.notes.find((note) => note.note === named);
        if (now !== undefined) t.sylo.elsewhereCorrects(now.note, `${now.text}!`);
      }
      return undefined;
    };
    t.does.forgetMany([t.line("Ana’s birthday is 12 May"), t.line("Allergic to penicillin")]);
    expect(removals(t)).toEqual([[1, 3], [3]]);
    expect(t.state().doing?.get("1")).toEqual({ kind: "failed", what: "forget", why: "changed" });
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why: "changed" });
    expect(t.texts()).toHaveLength(4);
    expect(t.state().putBack).toBeUndefined();
  });

  test("turned down for now (busy), every row of it says why, and nothing is shelved", async () => {
    const t = await signedIn();
    t.sylo.refuse = (frame) => (frame.type === "notes_remove" ? "busy" : undefined);
    t.does.forgetMany([t.line("Ana’s birthday is 12 May"), t.line("Allergic to penicillin")]);
    expect(t.state().doing?.get("1")).toEqual({ kind: "failed", what: "forget", why: "busy" });
    expect(t.state().doing?.get("3")).toEqual({ kind: "failed", what: "forget", why: "busy" });
    expect(t.state().putBack).toBeUndefined();
    expect(t.sylo.notes).toHaveLength(4);
    // and forgetting them again asks again
    t.sylo.refuse = undefined;
    t.does.forgetMany([t.line("Ana’s birthday is 12 May"), t.line("Allergic to penicillin")]);
    expect(t.texts()).toHaveLength(2);
  });

  test("a removal of many still on its way says so on each row once it is slow, and holds an export back (review)", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.forgetMany([t.line("Ana’s birthday is 12 May"), t.line("Allergic to penicillin")]);
    t.does.exportAll("markdown");
    expect(t.state().exporting).toEqual({ kind: "failed", format: "markdown", why: "changing" });
    await vi.advanceTimersByTimeAsync(SLOW_MS + 100);
    expect(t.state().doing?.get("1")).toEqual({ kind: "forgetting", held: "slow" });
    expect(t.state().doing?.get("3")).toEqual({ kind: "forgetting", held: "slow" });
    t.sylo.release();
    expect(t.texts()).toHaveLength(2);
  });

  test("with no connection nothing is sent, and each row says so", async () => {
    const t = await signedIn();
    const lines = [t.line("Ana’s birthday is 12 May")];
    t.live.unlink();
    t.does.forgetMany(lines);
    expect(t.sent("notes_remove")).toHaveLength(0);
  });
});

describe("a put-back offered from Chat's receipts too", () => {
  const MARKER = "pretend-store-1";

  test("holds the words handed to it on the same shelf as the list's own: one bar, counting both, until each one's time", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    await vi.advanceTimersByTimeAsync(MINUTE);
    // a note your Sylo forgot in a reply, heard a minute later
    expect(t.live.putBacks.hold({ note: 1, text: "Ana’s birthday is 12 May" }, MARKER, AT + MINUTE)).toBe(true);
    expect(t.state().putBack).toEqual({ count: 2, until: AT + MINUTE + PUT_BACK_MS - PUT_BACK_MARGIN_MS, putting: false });
    expect(t.live.putBacks.of(1, MARKER)).toEqual({ text: "Ana’s birthday is 12 May", until: AT + MINUTE + PUT_BACK_MS - PUT_BACK_MARGIN_MS, putting: false });
    expect(t.live.putBacks.of(3, MARKER)).toMatchObject({ text: "Allergic to penicillin", topic: "Health", until: AT + PUT_BACK_MS - PUT_BACK_MARGIN_MS });
    // each goes at its own time
    await vi.advanceTimersByTimeAsync(PUT_BACK_MS - PUT_BACK_MARGIN_MS - MINUTE + 50);
    expect(t.live.putBacks.of(3, MARKER)).toBeUndefined();
    expect(t.state().putBack).toMatchObject({ count: 1 });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(t.live.putBacks.of(1, MARKER)).toBeUndefined();
    expect(t.state().putBack).toBeUndefined();
  });

  test("gives no words past their time, even before the timer that sweeps them has run", async () => {
    const t = await signedIn();
    t.live.putBacks.hold({ note: 1, text: "Ana’s birthday is 12 May" }, MARKER, AT);
    // the clock moved on with no timer run, as in an app just back from the background
    vi.setSystemTime(AT + PUT_BACK_MS - PUT_BACK_MARGIN_MS);
    expect(t.live.putBacks.of(1, MARKER)).toBeUndefined();
    t.live.putBacks.putBack(1, MARKER);
    expect(t.sent("note_restore")).toEqual([]);
    expect(t.state().putBack).toBeUndefined();
  });

  test("holds nothing under a marker the session doesn't hold, past its time, or with no chat linked", async () => {
    const t = await signedIn();
    expect(t.live.putBacks.hold({ note: 1, text: "Words" }, "another-store", AT)).toBe(false);
    expect(t.live.putBacks.hold({ note: 1, text: "Words" }, MARKER, AT - PUT_BACK_MS)).toBe(false);
    expect(t.live.putBacks.hold({ note: 1, text: "Words" }, MARKER, AT - PUT_BACK_MS + PUT_BACK_MARGIN_MS)).toBe(false);
    t.live.unlink(t.chat);
    expect(t.live.putBacks.hold({ note: 1, text: "Words" }, MARKER, AT)).toBe(false);
    expect(t.state().putBack).toBeUndefined();
  });

  test("lets go of one fact's words when told it is kept again: the bar counts one fewer, and goes with the last", async () => {
    const t = await signedIn();
    t.live.putBacks.hold({ note: 1, text: "Ana’s birthday is 12 May" }, MARKER, AT);
    t.live.putBacks.hold({ note: 2, text: "Works from home on Fridays" }, MARKER, AT);
    let told = 0;
    t.live.putBacks.listen(() => {
      told += 1;
    });
    t.live.putBacks.letGo(2, MARKER);
    expect(told).toBe(1);
    expect(t.live.putBacks.of(2, MARKER)).toBeUndefined();
    expect(t.live.putBacks.of(1, MARKER)).toMatchObject({ text: "Ana’s birthday is 12 May" });
    expect(t.state().putBack).toMatchObject({ count: 1 });
    // a note that isn't held, or one of another store: nothing changes, and nothing is told
    t.live.putBacks.letGo(2, MARKER);
    t.live.putBacks.letGo(1, "another-store");
    expect(told).toBe(1);
    expect(t.state().putBack).toMatchObject({ count: 1 });
    t.live.putBacks.letGo(1, MARKER);
    expect(told).toBe(2);
    expect(t.live.putBacks.of(1, MARKER)).toBeUndefined();
    expect(t.state().putBack).toBeUndefined();
  });

  test("puts one fact back by itself, as one op under the marker kept with its words, and tells who is listening what became of it", async () => {
    const t = await signedIn();
    t.sylo.syloForgets(1);
    t.sylo.syloForgets(2);
    const heard: unknown[] = [];
    t.live.putBacks.listen((answered) => {
      if (answered !== undefined) heard.push(answered);
    });
    t.live.putBacks.hold({ note: 1, text: "Ana’s birthday is 12 May" }, MARKER, AT);
    t.live.putBacks.hold({ note: 2, text: "Works from home on Fridays" }, MARKER, AT);
    t.sylo.hold = true;
    t.live.putBacks.putBack(2, MARKER);
    expect(t.live.putBacks.of(2, MARKER)).toMatchObject({ putting: true });
    expect(t.live.putBacks.of(1, MARKER)).toMatchObject({ putting: false });
    // a second press, of this note, of the other, or of the bar, asks for nothing more while one is on its way
    t.live.putBacks.putBack(2, MARKER);
    t.live.putBacks.putBack(1, MARKER);
    t.does.putBack();
    expect(t.sent("note_restore")).toEqual([{ type: "note_restore", opId: "op-1", store: MARKER, note: 2, text: "Works from home on Fridays" }]);
    t.sylo.release();
    t.sylo.hold = false;
    expect(heard).toEqual([{ note: 2, store: MARKER, why: undefined }]);
    expect(t.live.putBacks.of(2, MARKER)).toBeUndefined();
    // the other is still held, and the bar still offers it
    expect(t.state().putBack).toMatchObject({ count: 1, putting: false });
    expect(t.texts()).toContain("Works from home on Fridays");
    // too late, said to whoever listens as it is to the bar
    t.sylo.refuse = () => "gone";
    t.live.putBacks.putBack(1, MARKER);
    expect(heard.at(-1)).toEqual({ note: 1, store: MARKER, why: "gone" });
    expect(t.state().putBack).toMatchObject({ count: 0, failed: { why: "gone", count: 1 } });
  });

  test("a fact that isn't held is put back by no one", async () => {
    const t = await signedIn();
    t.live.putBacks.putBack(1, MARKER);
    t.live.putBacks.hold({ note: 1, text: "Words" }, MARKER, AT);
    t.live.putBacks.putBack(1, "another-store");
    t.live.putBacks.putBack(2, MARKER);
    expect(t.sent("note_restore")).toEqual([]);
  });

  test("listening is not looking: it asks for no list, and hears each change in what is held", async () => {
    const sylo = new PretendSylo({ now: () => Date.now(), notes: KEPT });
    const chat = new ChatStore({ url: "wss://edge.example.com/connect", token: () => Promise.resolve("t".repeat(40)), socket: () => sylo.socket() });
    const live = new LiveNoted({ newId: () => "op-1", handOver: async () => "shared" });
    live.link(chat);
    let changes = 0;
    const unlisten = live.putBacks.listen(() => {
      changes += 1;
    });
    chat.start();
    await vi.waitFor(() => expect(sylo.latest).toBeDefined());
    vi.setSystemTime(AT);
    sylo.latest?.open();
    expect(sylo.asked).toEqual([]);
    const before = changes;
    live.putBacks.hold({ note: 1, text: "Words" }, "pretend-store-1", AT);
    expect(changes).toBeGreaterThan(before);
    unlisten();
    const after = changes;
    live.does.dropPutBack();
    expect(changes).toBe(after);
    expect(live.putBacks.of(1, "pretend-store-1")).toBeUndefined();
  });

  test("the bar dismissed, everything forgotten, another store's facts and the session ending let go of these words as of the list's own", async () => {
    const t = await signedIn();
    const hold = () => t.live.putBacks.hold({ note: 1, text: "Ana’s birthday is 12 May" }, t.chat.notes.store ?? "", Date.now());
    hold();
    t.does.dropPutBack();
    expect(t.live.putBacks.of(1, MARKER)).toBeUndefined();
    hold();
    t.does.forgetAll({ count: 4, newest: t.line("Prefers the aisle seat on long flights") });
    expect(t.state().forgetAll).toMatchObject({ kind: "done" });
    expect(t.live.putBacks.of(1, MARKER)).toBeUndefined();
    hold();
    t.sylo.startAgain([{ text: "Another store’s fact" }]);
    expect(t.live.putBacks.of(1, MARKER)).toBeUndefined();
    expect(t.live.putBacks.of(1, "pretend-store-2")).toBeUndefined();
    expect(hold()).toBe(true);
    t.live.unlink(t.chat);
    expect(t.live.putBacks.of(1, "pretend-store-2")).toBeUndefined();
  });
});

describe("forgetting everything", () => {
  test("removes the facts listed, through the newest one, and says how many went", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.forgetAll({ count: 4, newest: t.line("Prefers the aisle seat on long flights") });
    expect(t.sent("notes_remove")).toEqual([{ type: "notes_remove", opId: "op-1", store: "pretend-store-1", through: 4 }]);
    expect(t.state().forgetAll).toEqual({ kind: "forgetting", count: 4 });
    // a second hold while it is on its way asks nothing more
    t.does.forgetAll({ count: 4, newest: t.line("Prefers the aisle seat on long flights") });
    expect(t.sent("notes_remove")).toHaveLength(1);
    t.sylo.release();
    expect(t.state()).toMatchObject({ status: "ready", lines: [], total: 0, forgetAll: { kind: "done", count: 4 } });
    t.does.settleForgetAll();
    expect(t.state().forgetAll).toBeUndefined();
  });

  test("a fact added after the list was shown stays: nothing is forgotten until the screen shows it too", async () => {
    const t = await signedIn();
    const seen = { count: 4, newest: t.line("Prefers the aisle seat on long flights") };
    t.sylo.syloNotes("Noted while the hold was on its way");
    t.does.forgetAll(seen);
    expect(t.sent("notes_remove")).toHaveLength(0);
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    expect(t.sylo.notes).toHaveLength(5);
  });

  test("a fact your Sylo adds while the removal is on its way is kept", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.forgetAll({ count: 4, newest: t.line("Prefers the aisle seat on long flights") });
    t.sylo.hold = false;
    t.sylo.syloNotes("Noted just after");
    t.sylo.release();
    expect(t.state().forgetAll).toEqual({ kind: "done", count: 4 });
    expect(t.texts()).toEqual(["Noted just after"]);
  });

  test("forgets nothing while older facts aren't loaded, the list isn't current, or the count isn't the one shown", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ text: `Fact ${12 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes, page: 5 });
    t.does.forgetAll({ count: 5, newest: t.line("Fact 12") });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    t.does.readAll();
    await settled();
    t.does.forgetAll({ count: 11, newest: t.line("Fact 12") });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    t.does.forgetAll({ count: 12, newest: t.line("Fact 11") });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    expect(t.sent("notes_remove")).toHaveLength(0);
    t.sylo.latest?.drop();
    t.does.forgetAll({ count: 12, newest: t.line("Fact 12") });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "offline" });
    expect(t.sent("notes_remove")).toHaveLength(0);
    expect(t.sylo.notes).toHaveLength(12);
  });

  test("takes the words kept for a put-back with it, also when a fact added since is left listed", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    expect(t.state().putBack).toMatchObject({ count: 1 });
    t.sylo.hold = true;
    t.does.forgetAll({ count: 3, newest: t.line("Prefers the aisle seat on long flights") });
    t.sylo.hold = false;
    t.sylo.syloNotes("Noted just after");
    t.sylo.release();
    expect(t.state().forgetAll).toEqual({ kind: "done", count: 3 });
    expect(t.texts()).toEqual(["Noted just after"]);
    expect(t.state().putBack).toBeUndefined();
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(0);
  });

  test("forgets nothing while older facts are unread, even when the count your Sylo gives matches what is listed", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ text: `Fact ${12 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes, page: 5, miscount: 5 });
    expect(t.state()).toMatchObject({ more: true, total: 5 });
    t.does.forgetAll({ count: 5, newest: t.line("Fact 12") });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    expect(t.sent("notes_remove")).toHaveLength(0);
  });

  test("forgets nothing when fewer facts are listed than the screen showed, or than your Sylo says it keeps", async () => {
    const t = await signedIn({ miscount: 9 });
    t.does.forgetAll({ count: 4, newest: t.line("Prefers the aisle seat on long flights") });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    const plain = await signedIn();
    plain.does.forgetAll({ count: 5, newest: plain.line("Prefers the aisle seat on long flights") });
    expect(plain.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    expect([...t.sent("notes_remove"), ...plain.sent("notes_remove")]).toHaveLength(0);
  });

  test("your Sylo turning it down says so, and everything is still listed", async () => {
    const t = await signedIn();
    t.sylo.refuse = (frame) => (frame.type === "notes_remove" ? "busy" : undefined);
    t.does.forgetAll({ count: 4, newest: t.line("Prefers the aisle seat on long flights") });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "busy" });
    expect(t.texts()).toHaveLength(4);
  });
});

describe("exporting", () => {
  test("reads every page first, then hands over a file of exactly the facts listed", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ text: `Fact ${12 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes, page: 5 });
    t.does.exportAll("markdown");
    expect(t.state().exporting).toEqual({ kind: "reading", format: "markdown" });
    expect(t.files).toHaveLength(0);
    await settled();
    expect(t.state().exporting).toEqual({ kind: "done", format: "markdown", count: 12, how: "shared" });
    expect(t.files).toHaveLength(1);
    expect(t.files[0]?.name).toBe(`Mepedia notes ${DAY_STAMP}.md`);
    for (let n = 1; n <= 12; n++) expect(t.files[0]?.text).toContain(`- Fact ${n}\n`);
    t.does.settleExport();
    expect(t.state().exporting).toBeUndefined();
  });

  test("leaves a sensitive fact out of both files and says how many it left out", async () => {
    const t = await signedIn({
      minor: SOURCES_MINOR,
      notes: [
        { text: "Takes lithium every morning", sensitive: true },
        { text: "Likes tea", ago: MINUTE },
      ],
    });
    for (const format of ["markdown", "json"] as const) {
      t.does.exportAll(format);
      await settled();
      expect(t.state().exporting).toEqual({ kind: "done", format, count: 1, how: "shared", leftOut: 1 });
      t.does.settleExport();
    }
    for (const file of t.files) {
      expect(file.text).toContain("Likes tea");
      expect(file.text).not.toContain("lithium");
    }
  });

  test("a fact forgotten before the export is in neither file, and the words kept for its put-back aren't either", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.does.exportAll("markdown");
    await settled();
    t.does.settleExport();
    t.does.exportAll("json");
    await settled();
    expect(t.files.map((file) => file.name)).toEqual([`Mepedia notes ${DAY_STAMP}.md`, `Mepedia notes ${DAY_STAMP}.json`]);
    for (const file of t.files) {
      expect(file.text).not.toContain("penicillin");
      expect(file.text).toContain("Prefers the aisle seat on long flights");
    }
    expect(JSON.parse(t.files[1]?.text ?? "").notes).toHaveLength(3);
  });

  test("makes no file from a list it can't bring up to date, and says why", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ text: `Fact ${12 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes, page: 5 });
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.drop();
    t.does.exportAll("json");
    expect(t.state().exporting).toEqual({ kind: "failed", format: "json", why: "offline" });
    expect(t.files).toHaveLength(0);
  });

  test("says when the file couldn't be handed over, and when the person closed the sheet", async () => {
    const t = await signedIn();
    t.handing.fails = true;
    t.does.exportAll("markdown");
    await settled();
    expect(t.state().exporting).toEqual({ kind: "failed", format: "markdown", why: "file" });
    t.does.settleExport();
    t.handing.fails = false;
    t.handing.how = "dismissed";
    t.does.exportAll("markdown");
    await settled();
    expect(t.state().exporting).toEqual({ kind: "done", format: "markdown", count: 4, how: "dismissed" });
  });

  test("one export at a time", async () => {
    const t = await signedIn();
    let done: () => void = () => undefined;
    t.handing.wait = new Promise<void>((resolve) => {
      done = resolve;
    });
    t.does.exportAll("markdown");
    t.does.exportAll("json");
    expect(t.state().exporting).toEqual({ kind: "sharing", format: "markdown", count: 4 });
    done();
    await settled();
    expect(t.files).toHaveLength(1);
  });
});

/** What the import screen hands over: the text read into lines on this device. */
function reading(text: string): ImportReading {
  const read = readImport(text);
  if (read.kind !== "lines") throw new Error(`nothing to bring in: ${read.kind}`);
  return read;
}

const lines = (count: number, start = 1): string => Array.from({ length: count }, (_, i) => `- Fact number ${start + i}`).join("\n");

describe("bringing lines in", () => {
  test("brings every line in at once, as facts from the source the person picked, and counts what your Sylo says came in", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.bringIn(reading("- Takes coffee black\n- Has a dog named Pepper\n- Is learning the cello"), "chatgpt");
    // one press sent it: nothing stood between the text and the frame, and nothing is said to be in yet
    expect(t.sent("notes_import")).toEqual([
      {
        type: "notes_import",
        opId: "op-2",
        batch: "op-1",
        from: "chatgpt",
        lines: ["Takes coffee black", "Has a dog named Pepper", "Is learning the cello"],
      },
    ]);
    expect(t.state().importing).toEqual({
      kind: "sending",
      batch: "op-1",
      from: "chatgpt",
      lines: 3,
      answered: 0,
      came: 0,
      same: 0,
      leftOut: 0,
      read: { skipped: 0, split: 0, over: 0 },
    });
    t.sylo.release();
    expect(t.state().importing).toEqual({
      kind: "done",
      batch: "op-1",
      from: "chatgpt",
      lines: 3,
      answered: 3,
      came: 3,
      same: 0,
      leftOut: 0,
      read: { skipped: 0, split: 0, over: 0 },
      rest: 0,
    });
    // they are in the list, each with the source's name and the import's id
    expect(t.state().lines.slice(0, 3)).toMatchObject([
      { text: "Is learning the cello", by: "import", from: "ChatGPT", batch: "op-1" },
      { text: "Has a dog named Pepper", by: "import", from: "ChatGPT", batch: "op-1" },
      { text: "Takes coffee black", by: "import", from: "ChatGPT", batch: "op-1" },
    ]);
    expect(t.state().total).toBe(7);
    // no state of the import ever waited on the person: it was on its way, then done
    expect([...new Set(t.states.flatMap((state) => (state.importing === undefined ? [] : [state.importing.kind])))]).toEqual(["sending", "done"]);
    t.does.settleImport();
    expect(t.state().importing).toBeUndefined();
  });

  test("sends a long import as the wire's chunks, in order, under one batch, each after the one before it is answered", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.bringIn(reading(lines(120)), "claude");
    const sent = () => t.sent("notes_import") as Extract<ClientFrame, { type: "notes_import" }>[];
    expect(sent().map((frame) => frame.lines.length)).toEqual([50]);
    t.sylo.release();
    // the answer is counted at once; the next chunk goes once the chat's own step has ended, never from inside it
    expect(t.state().importing).toMatchObject({ kind: "sending", lines: 120, answered: 50, came: 50 });
    expect(sent()).toHaveLength(1);
    await settled();
    expect(t.state().importing).toMatchObject({ kind: "sending", lines: 120, answered: 50, came: 50 });
    expect(sent().map((frame) => frame.lines.length)).toEqual([50, 50]);
    t.sylo.release();
    await settled();
    expect(t.state().importing).toMatchObject({ kind: "sending", answered: 100, came: 100 });
    t.sylo.release();
    await settled();
    expect(t.state().importing).toMatchObject({ kind: "done", answered: 120, came: 120, rest: 0 });
    expect(sent().map((frame) => frame.lines.length)).toEqual([50, 50, 20]);
    expect(new Set(sent().map((frame) => frame.batch)).size).toBe(1);
    expect(new Set(sent().map((frame) => ("opId" in frame ? frame.opId : undefined))).size).toBe(3);
    // every line went once, in the text's order
    expect(sent().flatMap((frame) => frame.lines)).toEqual(Array.from({ length: 120 }, (_, i) => `Fact number ${i + 1}`));
    expect(t.sylo.notes.filter((note) => note.batch === sent()[0]?.batch)).toHaveLength(120);
  });

  test("brings a long paste in whole, as one import: one batch, one count, one removal of every chunk", async () => {
    const t = await signedIn();
    t.does.bringIn(reading(lines(495)), "chatgpt");
    for (let i = 0; i < 20 && t.state().importing?.kind !== "done"; i++) await settled();
    const sent = t.sent("notes_import") as Extract<ClientFrame, { type: "notes_import" }>[];
    expect(sent.map((frame) => frame.lines.length)).toEqual([50, 50, 50, 50, 50, 50, 50, 50, 50, 45]);
    expect(new Set(sent.map((frame) => frame.batch)).size).toBe(1);
    expect(t.state().importing).toMatchObject({ kind: "done", lines: 495, answered: 495, came: 495, rest: 0, read: { over: 0 } });
    const batch = t.state().importing?.batch as string;
    expect(importRunView(t.state().importing as NotedImport, t.state(), "Sylo", { removes: true }).title).toBe("495\u00A0facts brought in");
    // "Remove these 495" names the one batch, and every chunk's notes go with it
    const of = t.state().lines.filter((line) => line.batch === batch);
    t.does.removeImport({ batch, count: of.length, newest: of[0] as NotedLine });
    expect(t.sent("notes_remove")).toEqual([{ type: "notes_remove", opId: expect.any(String), store: "pretend-store-1", batch }]);
    await settled();
    expect(t.sylo.notes.filter((note) => note.batch === batch)).toHaveLength(0);
  });

  test("cuts chunks by what a frame can carry, not by lines alone", async () => {
    const t = await signedIn();
    const long = Array.from({ length: 20 }, (_, i) => `${i} ${"x".repeat(1990)}`).join("\n");
    t.does.bringIn(reading(long), "file");
    await settled();
    await settled();
    await settled();
    const sent = t.sent("notes_import") as Extract<ClientFrame, { type: "notes_import" }>[];
    expect(sent.map((frame) => frame.lines.length)).toEqual([8, 8, 4]);
    expect(t.state().importing).toMatchObject({ kind: "done", came: 20 });
  });

  test("a line already kept is skipped by your Sylo and counted by it; one said twice in the text is left out on this device", async () => {
    const t = await signedIn();
    t.does.bringIn(reading("- Allergic to PENICILLIN\n- Takes coffee black\n- takes  coffee black\n- Shoe size 42"), "gemini");
    expect(t.state().importing).toMatchObject({ kind: "done", lines: 3, answered: 3, came: 2, same: 1, leftOut: 0, read: { skipped: 1 } });
    // the repeat in the text never left this device; the line already kept is your Sylo's to skip
    expect((t.sent("notes_import")[0] as Extract<ClientFrame, { type: "notes_import" }>).lines).toHaveLength(3);
    expect(t.texts().filter((text) => /coffee/i.test(text))).toEqual(["Takes coffee black"]);
    expect(t.texts().filter((text) => /penicillin/i.test(text))).toEqual(["Allergic to penicillin"]);
  });

  test("a line your Sylo holds back is counted as held back, from its answer alone", async () => {
    const t = await signedIn({ leavesOut: (line) => /health/i.test(line) });
    t.does.bringIn(reading("- Has a health check every May\n- Lives in Toronto"), "meta-ai");
    expect(t.state().importing).toMatchObject({ kind: "done", came: 1, same: 0, leftOut: 1 });
    expect(t.texts()).not.toContain("Has a health check every May");
  });

  test("lines that hold a topic the person's setting leaves out are held back and counted, and the rest come in", async () => {
    const t = await signedIn({ keeping: { leaveOut: ["health", "my ex"] } });
    t.does.bringIn(reading("- Has a HEALTH check every May\n- Lives in Toronto\n- Still talks to my ex\n- Eats healthy food"), "paste");
    // the words as written, as whole words: "healthy" is another word
    expect(t.state().importing).toMatchObject({ kind: "done", lines: 4, came: 2, same: 0, leftOut: 2 });
    expect(t.texts()).toEqual(expect.arrayContaining(["Lives in Toronto", "Eats healthy food"]));
    expect(t.texts().join(" ")).not.toMatch(/HEALTH check|my ex/);
  });

  test("an import your Sylo turns down because it can't read the person's setting says so, and goes through once the setting is set again", async () => {
    const t = await signedIn({ keeping: { unavailable: true, version: 2 } });
    t.does.bringIn(reading("- Takes coffee black\n- Lives in Toronto"), "paste");
    expect(t.state().importing).toMatchObject({ kind: "paused", why: "unreadable", answered: 0, came: 0 });
    expect(t.texts()).not.toContain("Takes coffee black");
    // set again from a device, as the setting's own page does it
    t.sylo.elsewhereSets({ remember: false });
    t.does.resumeImport();
    expect(t.state().importing).toMatchObject({ kind: "done", came: 2, leftOut: 0 });
  });

  test("a chunk your Sylo turns down stops the import there, and sending the rest sends that chunk again as the same op", async () => {
    const t = await signedIn();
    let asked = 0;
    // the second chunk is turned down once
    t.sylo.refuse = (frame) => (frame.type === "notes_import" && ++asked === 2 ? "busy" : undefined);
    t.does.bringIn(reading(lines(120)), "chatgpt");
    await settled();
    await settled();
    expect(t.state().importing).toMatchObject({ kind: "paused", why: "busy", lines: 120, answered: 50, came: 50 });
    const before = t.sent("notes_import") as Extract<ClientFrame, { type: "notes_import" }>[];
    expect(before).toHaveLength(2);
    // nothing more goes by itself
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.sent("notes_import")).toHaveLength(2);
    t.sylo.hold = true;
    t.does.resumeImport();
    // a second press while it is on its way asks nothing more, and leaves the part on its way alone
    t.does.resumeImport();
    expect(t.sent("notes_import")).toHaveLength(3);
    expect(t.state().importing).toMatchObject({ kind: "sending", answered: 50 });
    t.sylo.hold = false;
    t.sylo.release();
    await settled();
    await settled();
    const after = t.sent("notes_import") as Extract<ClientFrame, { type: "notes_import" }>[];
    expect(after).toHaveLength(4);
    expect(after[2]).toEqual(before[1]);
    expect(t.state().importing).toMatchObject({ kind: "done", answered: 120, came: 120, same: 0, rest: 0 });
    expect(t.sylo.notes.filter((note) => note.by === "import" && note.batch === before[0]?.batch)).toHaveLength(120);
  });

  test("a chunk your Sylo kept but whose answer was lost is sent again as the same op: done once, and counted as it was", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.bringIn(reading(lines(60)), "chatgpt");
    // your Sylo keeps the lines, and the connection is lost before its answer arrives
    const socket = t.sylo.latest;
    // closing: what your Sylo says no longer reaches this device
    if (socket !== undefined) socket.readyState = 2;
    t.sylo.release();
    expect(t.sylo.notes.filter((note) => note.by === "import" && note.batch === "op-1")).toHaveLength(50);
    socket?.drop();
    expect(t.state().importing).toMatchObject({ kind: "sending", answered: 0, came: 0, held: "offline" });
    t.sylo.hold = false;
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    await settled();
    await settled();
    const sent = t.sent("notes_import") as Extract<ClientFrame, { type: "notes_import" }>[];
    // the first chunk went twice, as one op; the second once
    expect(sent.map((frame) => ("opId" in frame ? frame.opId : undefined))).toEqual(["op-2", "op-2", "op-3"]);
    expect(t.state().importing).toMatchObject({ kind: "done", answered: 60, came: 60, same: 0, rest: 0 });
    expect(t.sylo.notes.filter((note) => note.by === "import" && note.batch === "op-1")).toHaveLength(60);
  });

  test("with no connection nothing is sent and nothing is said to be in; the rest goes when the person sends it", async () => {
    const t = await signedIn();
    t.sylo.latest?.drop();
    t.does.bringIn(reading(lines(3)), "paste");
    expect(t.sent("notes_import")).toHaveLength(0);
    expect(t.state().importing).toMatchObject({ kind: "paused", why: "offline", answered: 0, came: 0 });
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    // being back sends nothing by itself
    await settled();
    expect(t.sent("notes_import")).toHaveLength(0);
    t.does.resumeImport();
    expect(t.state().importing).toMatchObject({ kind: "done", came: 3 });
    expect(t.state().lines[0]).toMatchObject({ from: "another app" });
  });

  test("lines brought in with no session are held for nobody: none waits to be sent, and a session linked later is sent nothing", async () => {
    let ids = 0;
    const live = new LiveNoted({ newId: () => `op-${++ids}`, handOver: () => Promise.resolve("shared" as const) });
    // the last session ended while the clipboard was being asked, and its answer lands here
    live.does.bringIn(reading("- Written under the last session\n- And this"), "chatgpt");
    // nothing is said to have come in, and no line is kept to send again
    expect(live.getState().importing).toMatchObject({ kind: "done", why: "offline", lines: 2, answered: 0, came: 0, rest: 2 });
    live.does.resumeImport();
    expect(live.getState().importing).toMatchObject({ kind: "done", why: "offline" });
    // whoever signs in next sees nothing of it, and their Sylo is sent nothing
    const next = await signedIn();
    live.link(next.chat);
    expect(live.getState().importing).toBeUndefined();
    live.does.resumeImport();
    await settled();
    expect(next.sent("notes_import")).toHaveLength(0);
    expect(next.sylo.notes.map((note) => note.text)).not.toContain("Written under the last session");
  });

  test("a full Sylo stops the import with what came in counted, and the rest can be sent again once there is room, or let go", async () => {
    const t = await signedIn({ cap: 4 + 60 });
    t.does.bringIn(reading(lines(120)), "chatgpt");
    await settled();
    await settled();
    // the first fifty fit; the second fifty would pass the cap, so none of them is kept
    expect(t.state().importing).toMatchObject({ kind: "paused", why: "full", answered: 50, came: 50 });
    expect(t.sylo.notes).toHaveLength(54);
    t.does.stopImport();
    expect(t.state().importing).toMatchObject({ kind: "done", why: "full", lines: 120, answered: 50, came: 50, rest: 70 });
    // nothing of the rest is kept here to send later, and asking changes nothing of what the import came to
    t.does.resumeImport();
    await settled();
    expect(t.sent("notes_import")).toHaveLength(2);
    expect(t.state().importing).toMatchObject({ kind: "done", why: "full", came: 50, rest: 70 });
  });

  test("an answer that never comes ends in words, and stopping there never counts that part as in or as not sent", async () => {
    const t = await signedIn();
    t.sylo.mute = (frame) => frame.type === "notes_import";
    t.does.bringIn(reading(lines(60)), "chatgpt");
    await vi.advanceTimersByTimeAsync(SLOW_MS + 50);
    expect(t.state().importing).toMatchObject({ kind: "sending", held: "slow" });
    t.sylo.latest?.drop();
    vi.setSystemTime(AT + 12 * 60 * MINUTE + 1);
    await vi.advanceTimersByTimeAsync(20_000);
    t.sylo.latest?.open();
    expect(t.state().importing).toMatchObject({ kind: "paused", why: "unknown", answered: 0, came: 0 });
    t.does.stopImport();
    expect(t.state().importing).toMatchObject({ kind: "done", why: "unknown", came: 0, rest: 60 });
  });

  test("a sealed Sylo keeps the part on its way waiting for keys, and says so", async () => {
    const t = await signedIn();
    t.sylo.sealed = true;
    t.does.bringIn(reading(lines(2)), "chatgpt");
    expect(t.state().importing).toMatchObject({ kind: "sending", held: "locked", came: 0 });
  });

  test("one import at a time: a second while one is on its way, or stopped part-way, asks nothing", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.bringIn(reading(lines(2)), "chatgpt");
    t.does.bringIn(reading("- Another line"), "claude");
    expect(t.sent("notes_import")).toHaveLength(1);
    expect(t.state().importing).toMatchObject({ from: "chatgpt", lines: 2 });
    t.sylo.hold = false;
    t.sylo.release();
    expect(t.state().importing).toMatchObject({ kind: "done", came: 2 });
    // once it has ended, another may start, and takes the place of what the last one said
    t.does.bringIn(reading("- Another line"), "claude");
    expect(t.state().importing).toMatchObject({ kind: "done", from: "claude", lines: 1, came: 1 });
  });

  test("sends nothing of a list it was never meant to be handed: more lines than an import takes, or a line a fact can't hold", async () => {
    const t = await signedIn();
    const none = { skipped: 0, split: 0, over: 0 };
    t.does.bringIn({ lines: Array.from({ length: IMPORT_LINES + 1 }, (_, i) => `Line ${i}`), ...none }, "chatgpt");
    expect(t.state().importing).toMatchObject({ kind: "done", why: "refused", came: 0, answered: 0, rest: IMPORT_LINES + 1 });
    t.does.settleImport();
    t.does.bringIn({ lines: ["Fine", "x".repeat(2001)], ...none }, "chatgpt");
    expect(t.state().importing).toMatchObject({ kind: "done", why: "refused", came: 0, rest: 2 });
    t.does.settleImport();
    t.does.bringIn({ lines: [], ...none }, "chatgpt");
    expect(t.state().importing).toBeUndefined();
    expect(t.sent("notes_import")).toHaveLength(0);
    // and a line is sent as the words it holds, without the space round them
    t.does.bringIn({ lines: ["  Takes coffee black  "], ...none }, "chatgpt");
    expect((t.sent("notes_import")[0] as Extract<ClientFrame, { type: "notes_import" }>).lines).toEqual(["Takes coffee black"]);
  });

  test("an import with a part on its way is neither stopped nor let go: the part is your Sylo's to answer, and is counted", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.bringIn(reading(lines(60)), "chatgpt");
    // neither is offered while it goes, and neither does anything if asked: the lines on their way can't be called back
    t.does.stopImport();
    t.does.settleImport();
    expect(t.state().importing).toMatchObject({ kind: "sending", lines: 60, answered: 0, came: 0 });
    t.sylo.hold = false;
    t.sylo.release();
    await settled();
    expect(t.state().importing).toMatchObject({ kind: "done", answered: 60, came: 60, rest: 0 });
    expect(t.sylo.notes.filter((note) => note.batch === "op-1")).toHaveLength(60);
  });

  test("a part answered just as the session ends sends nothing more, also when another session is linked at once", async () => {
    const mine = await signedIn();
    const theirs = await signedIn();
    mine.sylo.hold = true;
    mine.does.bringIn(reading(lines(120)), "chatgpt");
    // the first part is answered: the next is put off to the end of the step, and the session ends before it
    mine.sylo.release();
    expect(mine.state().importing).toMatchObject({ kind: "sending", answered: 50 });
    mine.live.unlink(mine.chat);
    mine.live.link(theirs.chat);
    await settled();
    // not a line of it reaches the other session's Sylo, and no more of it reaches its own
    expect(theirs.sent("notes_import")).toHaveLength(0);
    expect(mine.sent("notes_import")).toHaveLength(1);
    expect(mine.state().importing).toBeUndefined();
    expect(theirs.sylo.notes.filter((note) => note.by === "import" && note.batch !== "batch-1")).toHaveLength(0);
  });

  test("an import going on while your Sylo's store starts again goes on, and says its numbers may not be of what is kept now", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.bringIn(reading(lines(120)), "chatgpt");
    t.sylo.release();
    await settled();
    expect(t.state().importing).toMatchObject({ kind: "sending", answered: 50, came: 50 });
    expect(t.state().importing?.moved).toBeUndefined();
    // the storage starts again, empty, under another marker: the fifty notes answered for are no longer kept
    t.sylo.hold = false;
    t.sylo.startAgain([]);
    expect(t.state().importing).toMatchObject({ kind: "sending", answered: 50, came: 50, moved: true });
    t.sylo.release();
    for (let i = 0; i < 4; i++) await settled();
    // the rest came in, as lines the person asked to keep; the numbers are your Sylo's answers, and are marked as answers of two stores
    expect(t.state().importing).toMatchObject({ kind: "done", answered: 120, came: 120, moved: true });
    expect(t.sylo.notes).toHaveLength(70);
    expect(t.state().lines.filter((line) => line.batch === "op-1")).toHaveLength(70);
  });

  test("the store starting again after an import ended marks what the import screen still says of it, and one under a single store is never marked", async () => {
    const t = await signedIn();
    t.does.bringIn(reading(lines(3)), "chatgpt");
    expect(t.state().importing).toMatchObject({ kind: "done", came: 3 });
    expect(t.state().importing?.moved).toBeUndefined();
    // a reconnection under the same store marks nothing
    await t.reconnect();
    expect(t.state().importing?.moved).toBeUndefined();
    t.sylo.startAgain([]);
    expect(t.state().importing).toMatchObject({ kind: "done", came: 3, moved: true });
  });

  test("carries what this device left out, cut and didn't take with the import, so the screen can say it whenever it is opened", {
    timeout: 30_000,
  }, async () => {
    // a store with room for every line: Mepedia keeps 2000 notes at most, and an import takes as many
    const t = await signedIn({ notes: [] });
    const text = `Here is what I remember:\n${lines(IMPORT_LINES + 5)}\n---\n- ${"word ".repeat(450)}`;
    const read = reading(text);
    expect(read).toMatchObject({ skipped: 2, split: 1, over: 7 });
    t.does.bringIn(read, "chatgpt");
    for (let i = 0; i < 60 && t.state().importing?.kind !== "done"; i++) await settled();
    expect(t.state().importing).toMatchObject({ kind: "done", lines: IMPORT_LINES, came: IMPORT_LINES, read: { skipped: 2, split: 1, over: 7 } });
  });

  test("an import seen from another device is listed by the facts themselves", async () => {
    const t = await signedIn({
      notes: [
        { text: "Takes coffee black", by: "import", from: "chatgpt", batch: "elsewhere-2", ago: MINUTE },
        { text: "Has a dog named Pepper", by: "import", from: "chatgpt", batch: "elsewhere-2", ago: MINUTE },
        { text: "Is learning the cello", by: "import", from: "file", batch: "elsewhere-1", ago: 26 * 60 * MINUTE },
        { text: "Prefers the aisle seat", ago: 30 * 60 * MINUTE },
      ],
    });
    expect(pastImports(t.state().lines, AT).map(({ batch, title, count }) => ({ batch, title, count }))).toEqual([
      { batch: "elsewhere-2", title: "From ChatGPT", count: 2 },
      { batch: "elsewhere-1", title: "From a file", count: 1 },
    ]);
  });
});

describe("removing an import", () => {
  /** Two imports and other notes: four kept to begin with, three brought in from one app, two from a file. */
  async function imported() {
    const t = await signedIn();
    t.does.bringIn(reading("- Takes coffee black\n- Has a dog named Pepper\n- Is learning the cello"), "chatgpt");
    const first = t.state().importing?.batch as string;
    t.does.settleImport();
    t.does.bringIn(reading("- Lives in Toronto\n- Shoe size 42"), "file");
    const second = t.state().importing?.batch as string;
    const of = (batch: string) => t.state().lines.filter((line) => line.batch === batch);
    return { ...t, first, second, of };
  }

  test("forgets that import's facts and no others, by the id they carry, and says how many your Sylo says went", async () => {
    const t = await imported();
    t.sylo.hold = true;
    t.does.removeImport({ batch: t.first, count: 3, newest: t.of(t.first)[0] as NotedLine });
    expect(t.sent("notes_remove")).toEqual([{ type: "notes_remove", opId: expect.any(String), store: "pretend-store-1", batch: t.first }]);
    expect(t.state().removingImport).toEqual({ batch: t.first, kind: "removing", count: 3 });
    // a second hold while it is on its way asks nothing more
    t.does.removeImport({ batch: t.first, count: 3, newest: t.of(t.first)[0] as NotedLine });
    expect(t.sent("notes_remove")).toHaveLength(1);
    t.sylo.release();
    expect(t.state().removingImport).toEqual({ batch: t.first, kind: "done", count: 3 });
    expect(t.texts()).toEqual([
      "Shoe size 42",
      "Lives in Toronto",
      "Prefers the aisle seat on long flights",
      "Allergic to penicillin",
      "Works from home on Fridays",
      "Ana’s birthday is 12 May",
    ]);
    // there is no put-back for it
    expect(t.state().putBack).toBeUndefined();
    t.does.settleRemoveImport();
    expect(t.state().removingImport).toBeUndefined();
  });

  test("says the number your Sylo says went, not the number asked for, and says when the answer is slow", async () => {
    const t = await imported();
    // one of the import's notes goes at your Sylo just before the removal arrives: two are left for it to remove
    const gone = t.sylo.notes.find((note) => note.batch === t.first)?.note as number;
    t.sylo.refuse = (frame) => {
      if (frame.type === "notes_remove" && frame.batch !== undefined) t.sylo.syloForgets(gone);
      return undefined;
    };
    t.does.removeImport({ batch: t.first, count: 3, newest: t.of(t.first)[0] as NotedLine });
    expect(t.state().removingImport).toEqual({ batch: t.first, kind: "done", count: 2 });
    expect(t.of(t.first)).toHaveLength(0);
    t.does.settleRemoveImport();
    // the other import's removal is never answered: it says it is still waiting, and nothing is said to have gone
    t.sylo.refuse = undefined;
    t.sylo.mute = (frame) => frame.type === "notes_remove";
    t.does.removeImport({ batch: t.second, count: 2, newest: t.of(t.second)[0] as NotedLine });
    expect(t.state().removingImport).toEqual({ batch: t.second, kind: "removing", count: 2 });
    await vi.advanceTimersByTimeAsync(SLOW_MS + 50);
    expect(t.state().removingImport).toEqual({ batch: t.second, kind: "removing", count: 2, held: "slow" });
    expect(t.of(t.second)).toHaveLength(2);
  });

  test("forgets nothing when the import's facts aren't the ones the screen showed", async () => {
    const t = await imported();
    const newest = t.of(t.first)[0] as NotedLine;
    // another count than is listed
    t.does.removeImport({ batch: t.first, count: 2, newest });
    expect(t.state().removingImport).toEqual({ batch: t.first, kind: "failed", why: "changed" });
    t.does.settleRemoveImport();
    // a line that isn't of that import
    t.does.removeImport({ batch: t.first, count: 3, newest: t.line("Allergic to penicillin") });
    expect(t.state().removingImport).toMatchObject({ kind: "failed", why: "changed" });
    t.does.settleRemoveImport();
    // another import's line under this import's id
    t.does.removeImport({ batch: t.first, count: 3, newest: t.of(t.second)[0] as NotedLine });
    expect(t.state().removingImport).toMatchObject({ kind: "failed", why: "changed" });
    t.does.settleRemoveImport();
    // a note of it forgotten since the screen drew its number
    t.does.forget(t.line("Has a dog named Pepper"));
    t.does.removeImport({ batch: t.first, count: 3, newest });
    expect(t.state().removingImport).toMatchObject({ kind: "failed", why: "changed" });
    expect(t.sent("notes_remove").filter((frame) => "batch" in frame && frame.batch !== undefined)).toHaveLength(0);
  });

  test("forgets nothing when the newest of its facts reads otherwise than the page showed, though as many are listed", async () => {
    const t = await imported();
    const newest = t.of(t.first)[0] as NotedLine;
    const id = t.sylo.notes.find((note) => note.batch === t.first && note.text === newest.text)?.note as number;
    // another device corrects it after the page drew its line: as many notes, the same import, other words
    t.sylo.elsewhereCorrects(id, "Is learning the viola");
    expect(t.of(t.first)).toHaveLength(3);
    t.does.removeImport({ batch: t.first, count: 3, newest });
    expect(t.state().removingImport).toEqual({ batch: t.first, kind: "failed", why: "changed" });
    expect(t.sent("notes_remove")).toHaveLength(0);
  });

  test("forgets nothing while the list is being read again after a change this device missed", async () => {
    const t = await imported();
    t.sylo.syloNotesUntold("Noted, and never told");
    t.sylo.hold = true;
    t.sylo.syloNotes("Noted after it");
    expect(t.state().status).toBe("checking");
    t.does.removeImport({ batch: t.first, count: 3, newest: t.of(t.first)[0] as NotedLine });
    expect(t.state().removingImport).toEqual({ batch: t.first, kind: "failed", why: "changed" });
    expect(t.sent("notes_remove")).toHaveLength(0);
  });

  test("forgets nothing while older facts are unread or the list is being read again, also when your Sylo's count matches what is listed", async () => {
    // sixty of one import, fifty listed, and a count that says fifty: the count alone would let it through
    const many = Array.from({ length: 60 }, (_, i) => ({ text: `Line ${i}`, by: "import" as const, from: "file", batch: "big", ago: i * MINUTE }));
    const unread = await signedIn({ notes: many, miscount: 50 });
    expect(unread.state()).toMatchObject({ status: "ready", more: true, total: 50 });
    expect(unread.state().lines).toHaveLength(50);
    unread.does.removeImport({ batch: "big", count: 50, newest: unread.state().lines[0] as NotedLine });
    expect(unread.state().removingImport).toEqual({ batch: "big", kind: "failed", why: "changed" });
    expect(unread.sent("notes_remove")).toHaveLength(0);
    // a change this device missed, so the list is being read again, under a count that matches the six it lists
    const stale = await signedIn({ miscount: 6 });
    stale.does.bringIn(reading("- Takes coffee black"), "chatgpt");
    const batch = stale.state().importing?.batch as string;
    stale.sylo.syloNotesUntold("Noted, and never told");
    stale.sylo.hold = true;
    stale.sylo.syloNotes("Noted after it");
    expect(stale.state()).toMatchObject({ status: "checking", more: false, total: 6 });
    expect(stale.state().lines).toHaveLength(6);
    stale.does.removeImport({ batch, count: 1, newest: stale.line("Takes coffee black") });
    expect(stale.state().removingImport).toEqual({ batch, kind: "failed", why: "changed" });
    expect(stale.sent("notes_remove")).toHaveLength(0);
  });

  test("forgets nothing when fewer facts are listed than your Sylo says it keeps: one of the import's may be a fact this device never showed", async () => {
    const t = await signedIn({ miscount: 9 });
    expect(t.state()).toMatchObject({ status: "ready", more: false, total: 9 });
    t.does.removeImport({ batch: "batch-1", count: 1, newest: t.line("Works from home on Fridays") });
    expect(t.state().removingImport).toEqual({ batch: "batch-1", kind: "failed", why: "changed" });
    expect(t.sent("notes_remove")).toHaveLength(0);
    expect(t.sylo.notes).toHaveLength(4);
  });

  test("forgets nothing while older facts are unread, the list isn't current, or the connection is gone", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ text: `Line ${i}`, by: "import" as const, from: "file", batch: "big", ago: i * MINUTE }));
    const t = await signedIn({ notes: many });
    expect(t.state().more).toBe(true);
    const newest = t.state().lines[0] as NotedLine;
    t.does.removeImport({ batch: "big", count: 50, newest });
    expect(t.state().removingImport).toEqual({ batch: "big", kind: "failed", why: "changed" });
    t.does.settleRemoveImport();
    t.does.readAll();
    await settled();
    expect(t.state()).toMatchObject({ more: false });
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.drop();
    t.does.removeImport({ batch: "big", count: 60, newest: t.state().lines[0] as NotedLine });
    expect(t.state().removingImport).toEqual({ batch: "big", kind: "failed", why: "offline" });
    expect(t.sent("notes_remove")).toHaveLength(0);
  });

  test("a line drawn under one store removes nothing from another's", async () => {
    const t = await imported();
    const newest = t.of(t.first)[0] as NotedLine;
    t.sylo.startAgain([{ text: "Takes coffee black", by: "import", from: "chatgpt", batch: t.first }]);
    expect(t.state().lines).toHaveLength(1);
    t.does.removeImport({ batch: t.first, count: 1, newest });
    expect(t.state().removingImport).toMatchObject({ kind: "failed", why: "changed" });
    expect(t.sent("notes_remove")).toHaveLength(0);
    expect(t.sylo.notes).toHaveLength(1);
  });

  test("an import still coming in can't be removed, and removing one lets go of what the import screen said of it", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.bringIn(reading(lines(60)), "chatgpt");
    t.sylo.release();
    await settled();
    const batch = t.state().importing?.batch as string;
    const newest = t.state().lines[0] as NotedLine;
    expect(newest.batch).toBe(batch);
    t.does.removeImport({ batch, count: 50, newest });
    expect(t.state().removingImport).toMatchObject({ kind: "failed", why: "changed" });
    t.does.settleRemoveImport();
    t.sylo.hold = false;
    t.sylo.release();
    expect(t.state().importing).toMatchObject({ kind: "done", came: 60 });
    t.does.readAll();
    await settled();
    t.does.removeImport({ batch, count: 60, newest: t.state().lines[0] as NotedLine });
    expect(t.state().removingImport).toEqual({ batch, kind: "done", count: 60 });
    expect(t.state().importing).toBeUndefined();
    expect(t.texts()).toHaveLength(4);
  });

  test("no file is made while an import's removal is on its way: its facts are still listed with their words", async () => {
    const t = await imported();
    t.sylo.hold = true;
    t.does.removeImport({ batch: t.first, count: 3, newest: t.of(t.first)[0] as NotedLine });
    expect(t.state().removingImport).toMatchObject({ kind: "removing" });
    expect(t.of(t.first)).toHaveLength(3);
    t.does.exportAll("json");
    await settled();
    expect(t.state().exporting).toEqual({ kind: "failed", format: "json", why: "changing" });
    expect(t.files).toHaveLength(0);
    // once your Sylo has answered, the file holds what is left
    t.sylo.hold = false;
    t.sylo.release();
    t.does.settleExport();
    t.does.exportAll("json");
    await settled();
    expect(t.files).toHaveLength(1);
    expect(t.files[0]?.text).not.toContain("Takes coffee black");
    expect(t.files[0]?.text).toContain("Shoe size 42");
  });

  test("your Sylo turning it down says so, and every fact of the import is still listed", async () => {
    const t = await imported();
    t.sylo.refuse = () => "busy";
    t.does.removeImport({ batch: t.first, count: 3, newest: t.of(t.first)[0] as NotedLine });
    expect(t.state().removingImport).toEqual({ batch: t.first, kind: "failed", why: "busy" });
    expect(t.of(t.first)).toHaveLength(3);
  });
});

describe("the session ending", () => {
  test("lets go of every fact and every word held, and of the session's own list", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.refuse = () => "busy";
    // an import stopped part-way, with lines still held to send again
    t.does.bringIn(reading("- Takes coffee black\n- Shoe size 42"), "chatgpt");
    expect(t.state().importing).toMatchObject({ kind: "paused", why: "busy" });
    expect(t.state().putBack).toBeDefined();
    const line = t.line("Ana’s birthday is 12 May");
    t.live.unlink(t.chat);
    expect(t.state()).toEqual({ status: "loading", lines: [], more: false, doing: new Map() });
    expect(t.chat.notes).toMatchObject({ status: "idle", notes: [] });
    // and nothing it is asked afterwards reaches the chat it let go of
    const asked = t.sylo.asked.length;
    t.does.forget(line);
    t.does.putBack();
    t.does.exportAll("json");
    t.does.resumeImport();
    expect(t.sylo.asked).toHaveLength(asked);
    expect(t.files).toHaveLength(0);
  });
});

describe("between one session and the next", () => {
  test("what is asked with no session is held for nobody: nothing reaches the session linked next", async () => {
    const mine = await signedIn();
    const line = mine.line("Allergic to penicillin");
    mine.live.unlink(mine.chat);
    // the session ended under a page still up: what that page asks now has nowhere to go
    // and what was asked then leaves no mark for whoever is next
    mine.does.forget(line);
    mine.does.forgetAll({ count: 4, newest: line });
    mine.does.readAll();
    mine.does.exportAll("json");
    // another person signs in on this device: their notes happen to be numbered the same
    const theirs = await signedIn();
    const sent = theirs.sylo.asked.length;
    mine.live.link(theirs.chat);
    expect(mine.state()).toMatchObject({ status: "ready", doing: new Map() });
    for (const part of ["forgetAll", "exporting", "putBack", "importing", "removingImport", "readingAll", "said"] as const) {
      expect(mine.state()[part], part).toBeUndefined();
    }
    // a line drawn under the last session names no note of this one, though one here reads the same under the same number
    mine.does.forget(line);
    await settled();
    expect(theirs.sylo.asked.slice(sent).filter((frame) => frame.type !== "notes_list")).toEqual([]);
    expect(theirs.sylo.notes.map((note) => note.text)).toEqual(KEPT.map((note) => note.text));
    expect(mine.files).toHaveLength(0);
  });

  test("words held when a session ends go with it, each kind of them", async () => {
    const t = await signedIn();
    // a put-back's words, a forget that failed, a forget on its way
    t.does.forget(t.line("Prefers the aisle seat on long flights"));
    expect(t.state().putBack).toMatchObject({ count: 1 });
    t.sylo.refuse = () => "busy";
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.refuse = undefined;
    t.sylo.hold = true;
    t.does.forget(t.line("Works from home on Fridays"));
    expect(t.state().doing?.size).toBe(2);
    const line = t.line("Allergic to penicillin");
    t.live.unlink(t.chat);
    expect(t.state()).toEqual({ status: "loading", lines: [], more: false, doing: new Map() });
    // linked again, to the same chat or another: nothing of it comes back, and the put-back is offered to nobody
    t.live.link(t.chat);
    expect(t.state().putBack).toBeUndefined();
    expect(t.state().doing?.size ?? 0).toBe(0);
    t.does.putBack();
    t.does.forget(line);
    expect(t.sent("note_restore")).toHaveLength(0);
    expect(t.sent("notes_remove")).toHaveLength(3);
  });
});

describe("what a review of this screen looked for", () => {
  test("a removal answered after this device's ten minutes says the fact is forgotten, and claims no put-back", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.forget(t.line("Allergic to penicillin"));
    await vi.advanceTimersByTimeAsync(PUT_BACK_MS);
    t.sylo.release();
    expect(t.texts()).not.toContain("Allergic to penicillin");
    // no words were kept, so nothing offers them back
    expect(t.state().putBack).toBeUndefined();
    expect(t.state().said).toEqual({ seq: 1, kind: "forgotten_late", count: 1 });
  });

  test("makes no file while a fact is still being forgotten: the fact would be in it", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.forget(t.line("Allergic to penicillin"));
    t.does.exportAll("markdown");
    await settled();
    expect(t.files).toHaveLength(0);
    expect(t.state().exporting).toEqual({ kind: "failed", format: "markdown", why: "changing" });
    t.sylo.release();
    t.does.settleExport();
    t.does.exportAll("markdown");
    await settled();
    expect(t.files).toHaveLength(1);
    expect(t.files[0]?.text).not.toContain("penicillin");
  });

  test("makes no file while forgetting everything is on its way", async () => {
    const t = await signedIn();
    t.sylo.hold = true;
    t.does.forgetAll({ count: 4, newest: t.line("Prefers the aisle seat on long flights") });
    t.does.exportAll("json");
    await settled();
    expect(t.state().exporting).toEqual({ kind: "failed", format: "json", why: "changing" });
    expect(t.files).toHaveLength(0);
  });

  test("a fact that begins to be forgotten while older pages are read for an export is in no file", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ text: `Fact ${12 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes, page: 5 });
    // the removal is never answered; the pages are held back, then land
    t.sylo.mute = (frame) => frame.type === "notes_remove";
    t.sylo.hold = true;
    t.does.exportAll("markdown");
    await settled();
    t.does.forget(t.line("Fact 12"));
    expect(t.state().exporting).toEqual({ kind: "reading", format: "markdown" });
    t.sylo.hold = false;
    t.sylo.release();
    await settled();
    expect(t.state()).toMatchObject({ status: "ready", more: false });
    expect(t.files).toHaveLength(0);
    expect(t.state().exporting).toEqual({ kind: "failed", format: "markdown", why: "changing" });
  });

  test("a put-back pressed in the moment after the words' time is up sends nothing, and the offer goes at once", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    // the clock is past the time, and the timer that would have swept the words hasn't run (an app back from the background)
    vi.setSystemTime(AT + PUT_BACK_MS - PUT_BACK_MARGIN_MS + 1);
    expect(t.state().putBack).toBeDefined();
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(0);
    expect(t.state().putBack).toBeUndefined();
  });

  test("an export still being handed over when the session ends says nothing in the next session", async () => {
    const t = await signedIn();
    let done: () => void = () => undefined;
    t.handing.wait = new Promise<void>((resolve) => {
      done = resolve;
    });
    t.does.exportAll("markdown");
    expect(t.state().exporting).toMatchObject({ kind: "sharing", count: 4 });
    t.live.unlink(t.chat);
    // someone else signs in, and exports their one note while the first sheet is still up
    const next = await signedIn({ notes: [{ text: "The next person’s only fact" }] });
    t.live.link(next.chat);
    expect(t.texts()).toEqual(["The next person’s only fact"]);
    let second: () => void = () => undefined;
    const first = t.handing.wait;
    t.handing.wait = new Promise<void>((resolve) => {
      second = resolve;
    });
    t.does.exportAll("json");
    expect(t.state().exporting).toEqual({ kind: "sharing", format: "json", count: 1 });
    done();
    await first;
    await settled();
    // the first export's ending is not said of the second
    expect(t.state().exporting).toEqual({ kind: "sharing", format: "json", count: 1 });
    second();
    await settled();
    expect(t.state().exporting).toEqual({ kind: "done", format: "json", count: 1, how: "shared" });
  });

  test("a session linked while the list is on screen is asked for its facts at once", async () => {
    const t = await signedIn();
    t.live.unlink(t.chat);
    // the next session's chat, which no screen has asked anything of yet
    const sylo = new PretendSylo({ now: () => Date.now(), notes: [{ text: "The next person’s only fact" }] });
    const chat = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: () => sylo.socket(),
      newId: () => "msg-next",
      random: () => 0.5,
      now: () => Date.now(),
    });
    chat.start();
    await vi.waitFor(() => expect(sylo.latest).toBeDefined());
    sylo.latest?.open();
    expect(sylo.asked).toHaveLength(0);
    t.live.link(chat);
    expect(sylo.asked.map((frame) => frame.type)).toEqual(["notes_list"]);
    expect(t.texts()).toEqual(["The next person’s only fact"]);
  });

  test("forgetting everything on a sealed or a busy Sylo says which, and sends nothing", async () => {
    const newest: NotedLine = { id: "4", text: "Prefers the aisle seat on long flights", at: AT, by: "sylo" };
    const sealed = await signedIn({ sealed: true });
    expect(sealed.state().status).toBe("locked");
    sealed.does.forgetAll({ count: 4, newest });
    expect(sealed.state().forgetAll).toEqual({ kind: "failed", why: "locked" });
    const busy = await signedIn({}, false);
    busy.sylo.refuse = (frame) => (frame.type === "notes_list" ? "busy" : undefined);
    busy.sylo.latest?.open();
    expect(busy.state().status).toBe("busy");
    busy.does.forgetAll({ count: 4, newest });
    expect(busy.state().forgetAll).toEqual({ kind: "failed", why: "busy" });
    expect([...sealed.sent("notes_remove"), ...busy.sent("notes_remove")]).toHaveLength(0);
  });

  test("forgets nothing while the list is being read again, though it reads the same so far", async () => {
    const t = await signedIn();
    const seen = { count: 4, newest: t.line("Prefers the aisle seat on long flights") };
    t.sylo.hold = true;
    // the list is asked for again, and its answer hasn't come: what is held may lack a change
    t.chat.listNotes();
    expect(t.state()).toMatchObject({ status: "checking", total: 4 });
    expect(t.texts()).toHaveLength(4);
    t.does.forgetAll(seen);
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    expect(t.sent("notes_remove")).toHaveLength(0);
    expect(t.sylo.notes).toHaveLength(4);
  });

  test("a put-back that didn't work goes from the bar with its words, once their time is up", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.refuse = (frame) => (frame.type === "note_restore" ? "busy" : undefined);
    t.does.putBack();
    expect(t.state().putBack).toMatchObject({ count: 1, putting: false, failed: { why: "busy", count: 1 } });
    await vi.advanceTimersByTimeAsync(PUT_BACK_MS);
    // nothing is left to try again with, and nothing is left saying a try failed
    expect(t.state().putBack).toBeUndefined();
  });

  test("a put-back your Sylo refuses as another store's lets go of the words: there is nothing to try again with", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.refuse = (frame) => (frame.type === "note_restore" ? "stale" : undefined);
    t.does.putBack();
    expect(t.state().putBack).toEqual({ count: 0, until: 0, putting: false, failed: { why: "reread", count: 1 } });
    t.sylo.refuse = undefined;
    t.does.putBack();
    expect(t.sent("note_restore")).toHaveLength(1);
  });

  test("several facts put back are said once, when the last of them is back", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.does.forget(t.line("Ana’s birthday is 12 May"));
    expect(t.state().said).toEqual({ seq: 2, kind: "forgotten", count: 1 });
    const before = t.states.length;
    t.does.putBack();
    expect(t.state().said).toEqual({ seq: 3, kind: "put_back", count: 2 });
    // and at no moment on the way was one of the two said to be back by itself
    expect(t.states.slice(before).filter((state) => state.said?.kind === "put_back" && state.said.count !== 2)).toHaveLength(0);
  });

  test("a full store: every one of 2000 facts is read, fifty at a time, before an export or forgetting everything, and both are for all of them", async () => {
    const notes = Array.from({ length: 2000 }, (_, i) => ({ text: `Fact ${2000 - i}`, ago: i * MINUTE }));
    const t = await signedIn({ notes });
    expect(t.state()).toMatchObject({ status: "ready", more: true, total: 2000 });
    expect(t.texts()).toHaveLength(50);
    // forgetting everything now would take 1950 notes this device never listed: nothing is sent
    t.does.forgetAll({ count: 50, newest: t.line("Fact 2000") });
    expect(t.state().forgetAll).toEqual({ kind: "failed", why: "changed" });
    t.does.settleForgetAll();
    t.does.exportAll("json");
    expect(t.state().exporting).toEqual({ kind: "reading", format: "json" });
    expect(t.state().readingAll).toBe(true);
    await settled();
    expect(t.sent("notes_list")).toHaveLength(40);
    expect(t.state()).toMatchObject({ status: "ready", more: false, total: 2000 });
    expect(t.state().exporting).toEqual({ kind: "done", format: "json", count: 2000, how: "shared" });
    const exported = JSON.parse(t.files[0]?.text ?? "").notes as { text: string }[];
    expect(exported).toHaveLength(2000);
    expect(new Set(exported.map((note) => note.text)).size).toBe(2000);
    expect(exported[0]?.text).toBe("Fact 2000");
    expect(exported.at(-1)?.text).toBe("Fact 1");
    t.does.forgetAll({ count: 2000, newest: t.line("Fact 2000") });
    expect(t.sent("notes_remove")).toEqual([{ type: "notes_remove", opId: "op-1", store: "pretend-store-1", through: 2000 }]);
    expect(t.state()).toMatchObject({ lines: [], total: 0, forgetAll: { kind: "done", count: 2000 } });
  });

  test("the next session reads nothing of the one before: no line, no put-back, no answer", async () => {
    const t = await signedIn();
    t.does.forget(t.line("Allergic to penicillin"));
    t.sylo.hold = true;
    t.does.forget(t.line("Ana’s birthday is 12 May"));
    t.live.unlink(t.chat);
    const next = await signedIn({ notes: [{ text: "The next person’s only fact" }] });
    t.live.link(next.chat);
    expect(t.state()).toMatchObject({ status: "ready", total: 1 });
    expect(t.texts()).toEqual(["The next person’s only fact"]);
    expect(t.state().putBack).toBeUndefined();
    expect(t.state().said).toBeUndefined();
    // the first session's Sylo answers late, and says more: none of it reaches the list
    t.sylo.hold = false;
    t.sylo.release();
    t.sylo.syloNotes("Noted for the first person after they left");
    expect(t.texts()).toEqual(["The next person’s only fact"]);
    expect(t.state().putBack).toBeUndefined();
    expect(JSON.stringify([t.state(), [...(t.state().doing ?? [])]])).not.toMatch(/penicillin|first person|birthday/);
    // and a put-back pressed now names nothing of the first session
    t.does.putBack();
    expect(next.sent("note_restore")).toHaveLength(0);
  });
});

// Client protocol, rules 179 to 185: each line keeps who or what it is about, as your Sylo keeps it.
describe("a line's subjects", () => {
  const ana: NoteSubject = { name: "Ana", kind: "person" };
  const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };
  const ABOUT: readonly PretendNote[] = [
    { text: "Ana moved to Lisbon", ago: MINUTE, about: [ana, lisbon] },
    { text: "Allergic to penicillin", by: "you", ago: 3 * 60 * MINUTE, topic: "Health" },
  ];

  test("keeps the subjects your Sylo says each line is about, and none on a line about nothing", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: ABOUT });
    expect(t.state().lines).toEqual([
      { id: "2", text: "Ana moved to Lisbon", at: AT - MINUTE, by: "sylo", about: [ana, lisbon] },
      { id: "1", text: "Allergic to penicillin", at: AT - 3 * 60 * MINUTE, by: "you", topic: "Health" },
    ]);
    // from a Sylo of the minor before, the same lines about nothing
    const older = await signedIn({ minor: NOTE_SUBJECTS_MINOR - 1, notes: ABOUT });
    expect(older.state().lines.map((line) => line.about)).toEqual([undefined, undefined]);
  });

  test("draws a line again when only its subjects change", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: ABOUT });
    const drawn = t.line("Ana moved to Lisbon");
    // another device of the person's files it under Lisbon alone
    t.chat.editNote("other-1", "pretend-store-1", 2, 1, { about: [lisbon] });
    const now = t.line("Ana moved to Lisbon");
    expect(now).not.toBe(drawn);
    expect(now.about).toEqual([lisbon]);
  });

  test("puts a forgotten line back with the subjects it was about", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: ABOUT });
    t.does.forget(t.line("Ana moved to Lisbon"));
    expect(t.live.putBacks.of(2, "pretend-store-1")).toMatchObject({ text: "Ana moved to Lisbon", about: [ana, lisbon] });
    t.does.putBack();
    expect(t.sent("note_restore")).toEqual([
      { type: "note_restore", opId: "op-2", store: "pretend-store-1", note: 2, text: "Ana moved to Lisbon", about: [ana, lisbon] },
    ]);
    expect(t.line("Ana moved to Lisbon").about).toEqual([ana, lisbon]);
    // a put-back held for Chat's receipts takes the subjects it is given, and hands them back
    t.does.forget(t.line("Ana moved to Lisbon"));
    t.does.dropPutBack();
    expect(t.live.putBacks.hold({ note: 2, text: "Ana moved to Lisbon", about: [lisbon] }, "pretend-store-1", AT)).toBe(true);
    t.live.putBacks.putBack(2, "pretend-store-1");
    expect(t.sent("note_restore").at(-1)).toMatchObject({ note: 2, about: [lisbon] });
  });

  test("puts a line back to a Sylo of the minor before without its subjects, words and all", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR - 1, notes: ABOUT });
    expect(t.live.putBacks.hold({ note: 2, text: "Ana moved to Lisbon", about: [ana] }, "pretend-store-1", AT)).toBe(true);
    t.does.forget(t.line("Ana moved to Lisbon"));
    t.does.putBack();
    expect(t.sent("note_restore").at(-1)).toEqual({ type: "note_restore", opId: "op-2", store: "pretend-store-1", note: 2, text: "Ana moved to Lisbon" });
  });
});

// Filing: a correction or a new note names who or what it is about, many lines are given one subject at once, and an import of
// Mepedia's own export files its notes once they are in. Every op names the version the line was drawn at; the line shows what your
// Sylo kept, never what was typed.
describe("bringing in a file of Mepedia's own export", () => {
  const ana: NoteSubject = { name: "Ana", kind: "person" };
  const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };

  test("files each fact that comes in by who or what the file said it was about, and the round trip ends as it began", async () => {
    const exported: NotedLine[] = [
      { id: "a", text: "Ana moved to Lisbon", at: AT - MINUTE, by: "sylo", about: [ana, lisbon] },
      { id: "b", text: "Takes coffee black", at: AT - 2 * MINUTE, by: "you" },
      { id: "c", text: "Lisbon is sunny in May", at: AT - 3 * MINUTE, by: "sylo", about: [{ name: "LISBON", kind: "event" }] },
    ];
    const read = readImport(exportFile(exported, "json", AT).text);
    if (read.kind !== "lines") throw new Error("no lines");
    expect(read.about).toEqual([[ana, lisbon], undefined, [{ name: "LISBON", kind: "event" }]]);
    // your Sylo already keeps one of them, and Lisbon as a place: the line skipped is matched by its words
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [{ text: "Takes coffee black", ago: MINUTE, about: [lisbon] }] });
    t.does.bringIn(read, "file");
    for (let i = 0; i < 4; i += 1) await settled();
    expect(t.sent("notes_import")).toHaveLength(1);
    expect(t.sent("note_edit")).toEqual([
      { type: "note_edit", opId: "op-3", store: "pretend-store-1", note: 2, version: 1, about: [ana, lisbon] },
      { type: "note_edit", opId: "op-4", store: "pretend-store-1", note: 3, version: 1, about: [{ name: "LISBON", kind: "event" }] },
    ]);
    expect(t.line("Ana moved to Lisbon").about).toEqual([ana, lisbon]);
    // as kept: one spelling and one kind for Lisbon
    expect(t.line("Lisbon is sunny in May").about).toEqual([lisbon]);
    expect(t.state().importing).toMatchObject({ kind: "done", came: 2, same: 1, about: { count: 2, filed: 2, failed: 0 } });
  });

  test("files nothing a list the protocol wouldn't take says, whatever hands the lines over", async () => {
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [] });
    const reading: ImportReading = {
      lines: ["Takes tea", "Likes jazz"],
      skipped: 0,
      split: 0,
      over: 0,
      own: "json",
      about: [[{ name: "you", kind: "person" }], [{ name: "Jazz", kind: "hobby" as never }]],
    };
    t.does.bringIn(reading, "file");
    for (let i = 0; i < 4; i += 1) await settled();
    expect(t.sent("note_edit")).toEqual([]);
    expect(t.state().importing).toMatchObject({ kind: "done", came: 2 });
    expect(t.state().importing).not.toHaveProperty("about");
    // left out, and counted for the import to say (review)
    expect(t.state().importing?.read).toMatchObject({ aboutUnread: 2 });
  });

  test("a Sylo of the minor before is sent no filing: the facts come in about nothing, counted (review)", async () => {
    const read = readImport(exportFile([{ id: "a", text: "Ana moved to Lisbon", at: AT, by: "sylo", about: [ana] }], "json", AT).text);
    if (read.kind !== "lines") throw new Error("no lines");
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR - 1, notes: [] });
    t.does.bringIn(read, "file");
    for (let i = 0; i < 4; i += 1) await settled();
    expect(t.sent("notes_import")).toHaveLength(1);
    expect(t.sent("note_edit")).toEqual([]);
    expect(t.state().importing).toMatchObject({ kind: "done", came: 1, about: { count: 1, filed: 0, failed: 1 } });
  });

  test("sends a filing again after a minute when your Sylo is busy, as the same op, and gives up the rest when it stays busy", async () => {
    const exported: NotedLine[] = [
      { id: "a", text: "Ana moved to Lisbon", at: AT - MINUTE, by: "sylo", about: [ana] },
      { id: "b", text: "Lisbon is sunny in May", at: AT - 2 * MINUTE, by: "sylo", about: [lisbon] },
    ];
    const read = readImport(exportFile(exported, "json", AT).text);
    if (read.kind !== "lines") throw new Error("no lines");
    const ops = (t: Awaited<ReturnType<typeof signedIn>>) => t.sent("note_edit").map((frame) => ("opId" in frame ? frame.opId : undefined));
    const once = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [] });
    let busy = 1;
    once.sylo.refuse = (frame) => (frame.type === "note_edit" && busy-- > 0 ? "busy" : undefined);
    once.does.bringIn(read, "file");
    for (let i = 0; i < 4; i += 1) await settled();
    expect(once.sent("note_edit")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(FILE_BUSY_WAIT_MS);
    for (let i = 0; i < 4; i += 1) await settled();
    // the same op, so your Sylo does it once however often it arrives
    expect(ops(once)).toEqual([ops(once)[0], ops(once)[0], ops(once)[2]]);
    expect(once.state().importing).toMatchObject({ kind: "done", came: 2, about: { count: 2, filed: 2, failed: 0 } });
    // busy every time: after two more tries the rest isn't sent, and the import counts them as not filed
    const always = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [] });
    always.sylo.refuse = (frame) => (frame.type === "note_edit" ? "busy" : undefined);
    always.does.bringIn(read, "file");
    for (let i = 0; i < 4; i += 1) await settled();
    await vi.advanceTimersByTimeAsync(FILE_BUSY_WAIT_MS);
    await vi.advanceTimersByTimeAsync(FILE_BUSY_WAIT_MS);
    for (let i = 0; i < 4; i += 1) await settled();
    expect(new Set(ops(always)).size).toBe(1);
    expect(ops(always)).toHaveLength(3);
    expect(always.state().importing).toMatchObject({ kind: "done", came: 2, about: { count: 2, filed: 0, failed: 2 } });
  });

  test("counts the facts it couldn't file, which came in about nothing", async () => {
    const read = readImport(exportFile([{ id: "a", text: "Ana moved to Lisbon", at: AT, by: "sylo", about: [ana] }], "json", AT).text);
    if (read.kind !== "lines") throw new Error("no lines");
    const t = await signedIn({ minor: NOTE_SUBJECTS_MINOR, notes: [] });
    t.sylo.refuse = (frame) => (frame.type === "note_edit" ? "about_you" : undefined);
    t.does.bringIn(read, "file");
    for (let i = 0; i < 4; i += 1) await settled();
    expect(t.line("Ana moved to Lisbon").about).toBeUndefined();
    expect(t.state().importing).toMatchObject({ kind: "done", came: 1, about: { count: 1, filed: 0, failed: 1 } });
    // the Markdown export brings words alone
    const md = readImport(exportFile([{ id: "a", text: "Ana moved to Lisbon", at: AT, by: "sylo", about: [ana] }], "markdown", AT).text);
    expect(md).toEqual({ kind: "lines", lines: ["Ana moved to Lisbon"], skipped: 0, split: 0, over: 0, own: "markdown" });
  });
});

// Once an import has landed, your Sylo files what came in: one op for the import's batch, answered when it ends. The pretend Sylo files
// what it is told to; the edge's own checks are tested at the edge.
describe("filing what an import brought in", () => {
  const ana: NoteSubject = { name: "Ana", kind: "person" };
  const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };
  const files = (line: string): NoteSubject[] | undefined => {
    const about = [line.includes("Ana") ? ana : undefined, line.includes("Lisbon") ? lisbon : undefined].filter((each) => each !== undefined);
    return about.length === 0 ? undefined : about;
  };

  test("asks once the import is in, says it is filing, then what it came to, and the lines show what was filed", async () => {
    const t = await signedIn({ minor: LABELS_MINOR, files });
    t.sylo.hold = true;
    t.does.bringIn(reading("- Ana moved to Lisbon\n- Takes coffee black\n- Ana plays the cello"), "chatgpt");
    expect(t.sent("notes_label")).toEqual([]);
    t.sylo.release();
    await settled();
    expect(t.sent("notes_label")).toEqual([{ type: "notes_label", opId: "op-3", store: "pretend-store-1", batch: "op-1" }]);
    expect(t.state().importing).toMatchObject({ kind: "done", came: 3, labels: { kind: "filing" } });
    const filing = importRunView(t.state().importing as NotedImport, t.state(), "Sylo", { removes: true });
    expect(filing.filing).toBe(true);
    expect(filing.body).toContain("Sylo is filing what came in by who or what each fact is about…");
    t.sylo.release();
    expect(t.state().importing?.labels).toEqual({ kind: "done", count: 2, subjects: 2, inUse: 2, missed: 0 });
    expect(t.line("Ana moved to Lisbon").about).toEqual([ana, lisbon]);
    expect(t.line("Ana plays the cello").about).toEqual([ana]);
    expect(t.line("Takes coffee black").about).toBeUndefined();
    const done = importRunView(t.state().importing as NotedImport, t.state(), "Sylo", { removes: true });
    expect(done.body).toContain("Filed 2 facts under 2 names.");
    expect(done.filing).toBeUndefined();
    expect(done.fileAgain).toBeUndefined();
    // nothing left to file: asking again sends nothing
    t.does.fileImport();
    expect(t.sent("notes_label")).toHaveLength(1);
  });

  test("files nothing on an older Sylo, and asks nothing when nothing came in", async () => {
    const older = await signedIn({ minor: NOTE_SUBJECTS_MINOR, files });
    older.does.bringIn(reading("- Ana moved to Lisbon"), "chatgpt");
    await settled();
    expect(older.sent("notes_label")).toEqual([]);
    expect(older.state().importing).toMatchObject({ kind: "done", came: 1 });
    expect(older.state().importing?.labels).toBeUndefined();
    const t = await signedIn({ minor: LABELS_MINOR, files });
    // every line already kept: nothing came in, so there is nothing to file
    t.does.bringIn(reading("- Allergic to penicillin"), "paste");
    await settled();
    expect(t.state().importing).toMatchObject({ kind: "done", came: 0 });
    expect(t.sent("notes_label")).toEqual([]);
  });

  test("says when a filing didn't land, and files again when asked", async () => {
    const t = await signedIn({ minor: LABELS_MINOR, files });
    t.sylo.labelMisses = () => true;
    t.does.bringIn(reading("- Ana moved to Lisbon\n- Takes coffee black"), "chatgpt");
    await settled();
    expect(t.state().importing?.labels).toEqual({ kind: "failed", why: "refused" });
    const failed = importRunView(t.state().importing as NotedImport, t.state(), "Sylo", { removes: true });
    expect(failed.body).toContain("Sylo couldn’t file what came in by who or what it is about. Nothing changed.");
    expect(failed.fileAgain?.label).toBe("File them again");
    // part of it read: what was filed is said with the lines it couldn't read, and it can go again
    t.sylo.labelMisses = (line) => line.startsWith("Takes");
    t.does.fileImport();
    expect(t.sent("notes_label")).toHaveLength(2);
    expect(t.state().importing?.labels).toEqual({ kind: "done", count: 1, subjects: 2, inUse: 2, missed: 1 });
    const part = importRunView(t.state().importing as NotedImport, t.state(), "Sylo", { removes: true });
    expect(part.body).toEqual(expect.arrayContaining(["Filed 1 fact under 2 names.", "1 line couldn’t be read for filing, and is about nothing for now."]));
    expect(part.fileAgain).toBeDefined();
    t.sylo.labelMisses = undefined;
    t.does.fileImport();
    expect(t.state().importing?.labels).toEqual({ kind: "done", count: 0, subjects: 0, inUse: 2, missed: 0 });
    expect(importRunView(t.state().importing as NotedImport, t.state(), "Sylo", { removes: true }).body).toContain(
      "None of it named someone or something to file it under.",
    );
  });

  test("files a file of Mepedia's own export only once its own subjects are filed, so the two never cross", async () => {
    const t = await signedIn({ minor: LABELS_MINOR, files });
    t.sylo.hold = true;
    const own: ImportReading = { lines: ["Ana moved to Lisbon", "Takes coffee black"], skipped: 0, split: 0, over: 0, own: "json", about: [[ana], []] };
    t.does.bringIn(own, "file");
    t.sylo.release();
    await settled();
    // the note the file said was about Ana is being filed: the filing of the rest waits for it
    expect(t.sent("note_edit")).toHaveLength(1);
    expect(t.sent("notes_label")).toEqual([]);
    t.sylo.release();
    await settled();
    expect(t.sent("notes_label")).toHaveLength(1);
    t.sylo.release();
    expect(t.state().importing?.labels).toMatchObject({ kind: "done" });
  });
});
