// The person's sources and sensitive facts on the clients' shared side (client protocol, rules 359 to 386): what a session sends for a screen that
// lists, reads and forgets sources, what it holds of every frame your Sylo sends, and what it does on an older connection or an erased thread.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame, FrameError } from "./codec.ts";
import { type ClientFrame, frameMinor, type ListedNote, type ListedSource, type ServerFrame, SOURCES_MINOR } from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 14, 12, 0, 0);
const ONE = "AAECAwQFBgcICQoLDA0ODw";
const TWO = "AAECAwQFBgcICQoLDA0OEA";
const THREE = "AAECAwQFBgcICQoLDA0OEQ";

function session(): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `id-${next}`;
    },
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.flatMap((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame.type === "ping" ? [] : [decoded.frame];
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

const source = (id: string, at: number, more: Partial<ListedSource> = {}): ListedSource => ({
  source: id,
  kind: "message",
  at,
  version: 1,
  state: "kept",
  facts: 1,
  ...more,
});
const sourcesSync = (changed: number, count = 2): Extract<ServerFrame, { type: "sources" }> => ({ type: "sources", store: "store-a", count, changed });
const notesSync = (changed = 100): ServerFrame => ({ type: "notes", store: "store-a", count: 1, changed });

/** A session on a connection of `minor`, its sync read with the notes and sources markers in it. */
function onMinor(minor: number, chat = session(), ...sync: ServerFrame[]): ChatSession {
  chat.connected();
  feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: Math.max(minor, 10) }, { type: "presence", state: "idle", since: AT }, ...sync, {
    type: "pong",
  });
  return chat;
}

describe("the person's sources on a session", () => {
  it("speaks the minor that added sources or a later one, and takes sources only on a connection of it", () => {
    const chat = session();
    expect(chat.takesSources).toBe(false);
    expect(onMinor(SOURCES_MINOR, chat).takesSources).toBe(true);
    chat.disconnected();
    expect(chat.takesSources).toBe(false);
    expect(onMinor(SOURCES_MINOR - 1).takesSources).toBe(false);
    expect(sent(onMinor(SOURCES_MINOR - 1).listSources())).toEqual([]);
  });

  it("lists the newest sources, pages on after the last held, and lists a kind alone when a screen asks for one", () => {
    const chat = onMinor(SOURCES_MINOR, session(), sourcesSync(5));
    expect(sent(chat.listSources())).toEqual([{ type: "sources_list", requestId: "id-1" }]);
    const step = feed(chat, { type: "sources_page", requestId: "id-1", sources: [source(TWO, AT + 2), source(ONE, AT + 1)], more: true, store: "store-a" });
    expect(step.events).toEqual([{ kind: "sources" }]);
    expect(chat.sources).toMatchObject({ status: "ready", store: "store-a", more: true, count: 2 });
    expect(sent(chat.moreSources())).toEqual([{ type: "sources_list", requestId: "id-2", before: { at: AT + 1, source: ONE }, store: "store-a" }]);
    expect(sent(chat.moreSources())).toEqual([]);
    feed(chat, { type: "sources_page", requestId: "id-2", sources: [source(THREE, AT)], more: false, store: "store-a" });
    expect(chat.sources.sources.map((held) => held.source)).toEqual([TWO, ONE, THREE]);
    expect(sent(chat.listSources("entry"))).toEqual([{ type: "sources_list", requestId: "id-3", kind: "entry" }]);
    expect(chat.sources.kind).toBe("entry");
    expect(sent(chat.forgetSources())).toEqual([]);
    expect(chat.sources).toMatchObject({ status: "idle", sources: [] });
  });

  it("applies each source your Sylo tells of, and takes out the one it tells was forgotten for good", () => {
    const chat = onMinor(SOURCES_MINOR, session(), sourcesSync(5));
    chat.listSources();
    feed(chat, { type: "sources_page", requestId: "id-1", sources: [source(TWO, AT + 2), source(ONE, AT + 1)], more: false, store: "store-a" });
    feed(chat, { type: "source", ...source(ONE, AT + 1, { version: 2, facts: 3 }) }, { ...sourcesSync(6), after: 5 });
    expect(chat.sources.sources.find((held) => held.source === ONE)).toMatchObject({ version: 2, facts: 3 });
    // an older version changes nothing
    feed(chat, { type: "source", ...source(ONE, AT + 1, { version: 1, facts: 9 }) });
    expect(chat.sources.sources.find((held) => held.source === ONE)?.facts).toBe(3);
    const gone = feed(chat, { ...sourcesSync(7, 1), after: 6, removed: { source: TWO } });
    expect(gone.events).toContainEqual({ kind: "sources" });
    expect(chat.sources.sources.map((held) => held.source)).toEqual([ONE]);
  });

  it("reads one source whole as it is asked for and tells what came back", () => {
    const chat = onMinor(SOURCES_MINOR, session(), sourcesSync(5));
    expect(sent(chat.getSource("read-1", ONE, "store-a"))).toEqual([{ type: "source_get", requestId: "read-1", source: ONE, store: "store-a" }]);
    const whole = source(ONE, AT, { kind: "import", from: "chatgpt", recognised: "sure" });
    const step = feed(chat, { type: "source_view", requestId: "read-1", store: "store-a", source: whole });
    expect(step.events).toEqual([{ kind: "source_view", requestId: "read-1", outcome: "answered", read: { store: "store-a", source: whole } }]);
  });

  it("sends the forget as a note op, answers a stale store at once, and holds nothing back on an older connection", () => {
    const chat = onMinor(SOURCES_MINOR, session(), notesSync(), sourcesSync(5));
    chat.listNotes();
    feed(chat, { type: "notes_page", requestId: "id-1", notes: [], more: false, store: "store-a" });
    expect(sent(chat.forgetSource("op-1", "store-a", ONE, 2))).toEqual([{ type: "source_forget", opId: "op-1", store: "store-a", source: ONE, facts: 2 }]);
    expect(feed(chat, { type: "note_result", opId: "op-1", outcome: "done", count: 2 }).events).toContainEqual({ kind: "notes" });
    expect(chat.forgetSource("op-2", "store-other", ONE, 2).events).toContainEqual({ kind: "note_result", opId: "op-2", outcome: "refused", code: "stale" });
    const older = onMinor(SOURCES_MINOR - 1, session(), notesSync());
    expect(older.forgetSource("op-3", "store-a", ONE, 2).frames).toEqual([]);
  });

  it("forgets no source on a companion's session: told device_required and never sent (rule 253)", () => {
    const browser = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "id-1", companion: true });
    const step = browser.forgetSource("op-1", "store-a", ONE, 2);
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "note_result", opId: "op-1", outcome: "refused", code: "device_required" });
  });
});

describe("the sensitive mark and the citations on a session", () => {
  const cited = (quote?: string): ListedNote => ({
    note: 1,
    version: 1,
    at: AT,
    by: "sylo",
    text: "Ana has a dentist on Friday",
    sources: [{ source: ONE, ...(quote === undefined ? {} : { quote }) }],
  });

  it("sends the mark where the connection takes it, and sends nothing where it doesn't: a mark is never dropped from an op", () => {
    const now = onMinor(SOURCES_MINOR, session(), notesSync());
    expect(sent(now.addNote("op-1", "Ana is allergic to nuts", undefined, {}, undefined, true))).toMatchObject([{ type: "note_add", sensitive: true }]);
    const before = onMinor(SOURCES_MINOR - 1, session(), notesSync());
    const step = before.addNote("op-2", "Ana is allergic to nuts", undefined, {}, undefined, true);
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "not_sent", problem: "malformed" });
    // the same note without the mark goes
    expect(sent(before.addNote("op-3", "Ana likes tea"))).toMatchObject([{ type: "note_add" }]);
    expect(before.restoreNote("op-4", "store-a", 7, { text: "Ana is allergic to nuts", sensitive: true }).frames).toEqual([]);
  });

  it("drops every quote it holds once a thread is erased, and keeps the citations", () => {
    const chat = onMinor(SOURCES_MINOR, session(), notesSync());
    chat.listNotes();
    feed(chat, { type: "notes_page", requestId: "id-1", notes: [cited("on Friday I see the dentist")], more: false, store: "store-a" });
    expect(chat.notes.notes[0]?.sources).toEqual([{ source: ONE, quote: "on Friday I see the dentist" }]);
    const step = feed(chat, { type: "thread_erased", seq: 5, at: AT, thread: "side-1" });
    expect(step.events).toContainEqual({ kind: "notes" });
    expect(chat.notes.notes[0]?.sources).toEqual([{ source: ONE }]);
  });
});

describe("what a fact and a page weigh on a session", () => {
  const pagesSync = { type: "pages", store: "store-a", count: 1, changed: 100 } as const;

  it("sends a change of importance or fading where the connection takes it, and sends nothing where it doesn't", () => {
    const now = onMinor(SOURCES_MINOR, session(), notesSync());
    expect(sent(now.editNote("op-1", "store-a", 7, 2, { importance: 90, faded: false }))).toMatchObject([{ type: "note_edit", importance: 90, faded: false }]);
    const before = onMinor(SOURCES_MINOR - 1, session(), notesSync());
    // the person's word is never sent without what it says: an edit of weight, or with it, is not sent
    for (const [opId, change] of [
      ["op-1", { importance: 90 }],
      ["op-2", { text: "Likes tea", importance: 90, faded: true, sensitive: true }],
      ["op-4", { text: "Likes tea", sensitive: false }],
    ] as const) {
      const step = before.editNote(opId, "store-a", 7, 2, change);
      expect(step.frames).toEqual([]);
      expect(step.events).toContainEqual({ kind: "not_sent", problem: "malformed" });
    }
    expect(sent(before.editNote("op-5", "store-a", 7, 2, { text: "Likes tea" }))).toMatchObject([{ type: "note_edit", text: "Likes tea" }]);
    expect(now.editNote("op-3", "store-a", 7, 2, {}).events).toContainEqual({ kind: "not_sent", problem: "malformed" });
  });

  it("sets a page's importance as a page op, answers an older connection at once, and holds the importance a page line carries", () => {
    const chat = onMinor(SOURCES_MINOR, session(), pagesSync);
    chat.listPages();
    const line = { page: ONE, address: "person/ana", title: "Ana", version: 2, by: "you", at: AT, size: 10 } as const;
    feed(chat, { type: "pages_page", requestId: "id-1", pages: [{ ...line, importance: 40 }], more: false, store: "store-a" });
    expect(chat.pages.pages[0]?.importance).toBe(40);
    expect(sent(chat.setPageImportance("op-1", "store-a", ONE, 2, 95))).toEqual([
      { type: "page_importance", opId: "op-1", store: "store-a", page: ONE, version: 2, importance: 95 },
    ]);
    feed(
      chat,
      { type: "page", ...line, version: 3, importance: 95, importanceBy: "you" },
      { type: "page_result", opId: "op-1", outcome: "done", page: ONE, version: 3 },
    );
    expect(chat.pages.pages[0]).toMatchObject({ version: 3, importance: 95, importanceBy: "you" });
    expect(chat.pages.ops.size).toBe(0);
    const older = onMinor(SOURCES_MINOR - 1, session(), pagesSync);
    const step = older.setPageImportance("op-2", "store-a", ONE, 2, 95);
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "page_result", opId: "op-2", outcome: "offline" });
  });
});

describe("a sensitive fact for a connection below the minor that can hide it (rule 377)", () => {
  const fact: ListedNote = { note: 12, version: 1, at: AT, by: "you", text: "Allergic to penicillin", sensitive: true, sources: [{ source: ONE }] };
  const plain: ListedNote = { note: 13, version: 1, at: AT, by: "you", text: "Likes tea", sources: [{ source: TWO }] };
  const page = (...notes: ListedNote[]): ServerFrame => ({ type: "notes_page", requestId: "list-1", notes, more: false, store: "store-a" });

  it("is told in no frame at the minor before, and with its mark at the minor itself", () => {
    const frame: ServerFrame = { type: "note", ...fact };
    expect(frameMinor(frame)).toBe(SOURCES_MINOR);
    expect(() => encodeServerFrame(frame, SOURCES_MINOR - 1)).toThrow(FrameError);
    expect(JSON.parse(encodeServerFrame(frame, SOURCES_MINOR))).toMatchObject({ type: "note", note: 12, text: "Allergic to penicillin", sensitive: true });
    // a fact that is not sensitive goes to both, and its removal, which holds no word, goes to both
    expect(JSON.parse(encodeServerFrame({ type: "note", ...plain }, SOURCES_MINOR - 1))).toMatchObject({ note: 13, text: "Likes tea" });
    const removal: ServerFrame = { type: "note", note: 12, version: 2, gone: AT, cause: "device" };
    expect(frameMinor(removal)).toBeLessThan(SOURCES_MINOR);
    expect(JSON.parse(encodeServerFrame(removal, SOURCES_MINOR - 1))).toEqual({ v: 1, type: "note", note: 12, version: 2, gone: AT, cause: "device" });
  });

  it("is left out of a page, whole, at the minor before and kept at the minor itself", () => {
    const wire = (minor: number, ...notes: ListedNote[]): { notes: { note: number }[] } => JSON.parse(encodeServerFrame(page(...notes), minor));
    expect(wire(SOURCES_MINOR - 1, plain, fact).notes.map((note) => note.note)).toEqual([13]);
    expect(wire(SOURCES_MINOR - 1, fact).notes).toEqual([]);
    expect(wire(SOURCES_MINOR, plain, fact).notes.map((note) => note.note)).toEqual([13, 12]);
    expect(JSON.stringify(wire(SOURCES_MINOR - 1, plain, fact))).not.toContain("penicillin");
  });
});
