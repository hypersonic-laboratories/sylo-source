import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { NOTE_SUBJECTS_MINOR, NOTES_MINOR, type NoteFrame, type NoteSubject, type ServerFrame } from "@sylo/protocol/client/frames";
import type { NotesView } from "@sylo/protocol/client/notes";
import type { PagesView } from "@sylo/protocol/client/pages";
import { ChatSession } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { noteStep } from "./chat.ts";
import { RemovedWords } from "./notes.ts";
import {
  articleLines,
  articleRefusedLines,
  eventLines,
  messageLines,
  noteLines,
  noteResultLines,
  notesLines,
  pagesLines,
  plain,
  streamTail,
} from "./render.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);

function view(more: Partial<NotesView>): NotesView {
  return { status: "ready", store: "store-a", notes: [], more: false, loadingMore: false, count: undefined, ops: new Map(), ...more };
}

describe("the notes in the terminal", () => {
  it("lists the notes held, newest first, with who wrote each, its topic and what is left to list", () => {
    const listed = view({
      count: 12,
      more: true,
      notes: [
        { note: 7, version: 2, at: AT, by: "you", text: "Bins:\n- Tuesday", topic: "Home" },
        { note: 3, version: 1, at: AT, by: "sylo", text: "Ana's birthday is 12 May" },
        { note: 2, version: 1, at: AT, by: "import", text: "Allergic to penicillin", from: "paste", batch: "import-1" },
      ],
    });
    expect(notesLines(listed, plain)).toEqual([
      "· 3 of 12 notes, newest first",
      "#7 v2 · you · Home: Bins:\n   - Tuesday",
      "#3 v1 · your Sylo: Ana's birthday is 12 May",
      "#2 v1 · imported: Allergic to penicillin",
      "· /notes more lists older ones",
    ]);
    expect(notesLines(view({ count: 0 }), plain)).toEqual(["· your Sylo keeps no notes"]);
  });

  it("says why there is no list, and never that none are kept, when it has none to show", () => {
    expect(notesLines(view({ status: "unavailable" }), plain)).toEqual(["· this Sylo is an older one that lists no notes here"]);
    expect(notesLines(view({ status: "locked" }), plain)).toEqual(["· your Sylo is asleep: the notes come once a device wakes it"]);
    expect(notesLines(view({ status: "offline" }), plain)).toEqual(["· not connected, so no notes are listed"]);
  });

  it("says each change with who made it, and the words before your Sylo's own once", () => {
    const corrected: NoteFrame = {
      type: "note",
      note: 7,
      version: 2,
      at: AT,
      by: "sylo",
      text: "The spare key is with Ben",
      cause: "turn",
      was: { text: "The spare key is with Ana" },
    };
    expect(noteLines(corrected, plain)).toEqual([
      "· note #7, from your Sylo",
      "#7 v2 · your Sylo: The spare key is with Ben",
      "   it said: The spare key is with Ana",
    ]);
    expect(noteLines({ type: "note", note: 7, version: 3, gone: AT, cause: "device" }, plain)).toEqual([
      "· note #7 was removed by a device; /note restore 7 puts it back for ten minutes",
    ]);
    expect(noteLines({ type: "note", note: 7, version: 2, at: AT, by: "you", text: "As it is" }, plain)[0]).toBe("· note #7 as it is now");
  });

  it("names the turn a change was made in, as the reply of that turn does, and what a removal for good took", () => {
    const kept: NoteFrame = { type: "note", note: 7, version: 1, at: AT, by: "sylo", text: "Likes oat milk", cause: "turn", turn: "turn-1" };
    expect(noteLines(kept, plain)[0]).toBe("· note #7, from your Sylo, in turn turn-1");
    expect(noteLines({ type: "note", note: 7, version: 2, gone: AT, cause: "turn", turn: "turn-1" }, plain)).toEqual([
      "· note #7 was removed by your Sylo, in turn turn-1; /note restore 7 puts it back for ten minutes",
    ]);
    const reply = { type: "message", seq: 9, at: AT, from: "sylo", text: "Noted.", messageId: "m-1", turn: "turn-1" } as const;
    expect(messageLines(reply, plain)).toEqual(["#9 · turn turn-1 your Sylo: Noted."]);
    expect(streamTail(reply, plain)).toBe(" #9 · turn turn-1");
    // the person's message with attachments names each, since this client shows none (rules 546 to 575)
    const attached: Parameters<typeof messageLines>[0] = {
      type: "message",
      seq: 10,
      at: AT,
      from: "person",
      text: "",
      clientMessageId: "c-10",
      attachments: [
        { id: "a-1", kind: "image", name: "Lisbon.jpg", mime: "image/webp", size: 900, w: 10, h: 8 },
        { id: "a-2", kind: "file", name: "Q3 report.pdf", mime: "application/pdf", size: 5000 },
      ],
    };
    expect(messageLines(attached, plain).slice(1)).toEqual(["   [photo: Lisbon.jpg]", "   [file: Q3 report.pdf]"]);
    // a message that names none, and a run's, read as they did
    expect(messageLines({ type: "message", seq: 9, at: AT, from: "sylo", text: "Noted.", messageId: "m-1" }, plain)).toEqual(["#9 your Sylo: Noted."]);
    expect(streamTail({ type: "message", seq: 9, at: AT, from: "sylo", text: "Found.", messageId: "m-1", runId: "run-1" }, plain)).toBe(" #9 · run run-1");
    const options = { paint: plain, shouldShowAcks: false };
    expect(eventLines({ kind: "notes", removed: { through: 41 }, store: "store-a" }, options)).toEqual(["· every note up to #41 was removed for good"]);
    expect(eventLines({ kind: "notes", removed: { batch: "import-1" }, store: "store-a" }, options)).toEqual([
      "· the notes of import import-1 were removed for good",
    ]);
    expect(eventLines({ kind: "notes" }, options)).toEqual([]);
  });

  it("strips what could move the cursor from a note's words and topic", () => {
    const lines = notesLines(view({ notes: [{ note: 1, version: 1, at: AT, by: "sylo", text: "a\u001b[2Jb", topic: "t\u0007" }] }), plain);
    expect(lines[1]).toBe("#1 v1 · your Sylo · t: a[2Jb");
  });

  it("says what became of an op", () => {
    expect(noteResultLines({ opId: "op-1", outcome: "done", notes: [8] }, plain)).toEqual(["· done: #8"]);
    expect(noteResultLines({ opId: "op-1", outcome: "done", notes: [] }, plain)).toEqual(["· done: nothing to do"]);
    expect(noteResultLines({ opId: "op-1", outcome: "done", count: 12 }, plain)).toEqual(["· done: 12 removed"]);
    expect(noteResultLines({ opId: "op-1", outcome: "done", notes: [9], same: 2, leftOut: 0 }, plain)).toEqual(["· done: #9, 2 already there"]);
    expect(noteResultLines({ opId: "op-1", outcome: "refused", code: "changed" }, plain)).toEqual([
      "! not done: the note changed meanwhile: it is shown above as it is now",
    ]);
    expect(noteResultLines({ opId: "op-1", outcome: "refused", code: "later_code" }, plain)).toEqual(["! not done: your Sylo refused it (later_code)"]);
    expect(noteResultLines({ opId: "op-1", outcome: "offline" }, plain)[0]).toContain("not sent");
    expect(noteResultLines({ opId: "op-1", outcome: "unknown" }, plain)[0]).toContain("may or may not");
  });

  it("holds the words of a note it removed, or saw your Sylo remove, for a put-back, with the store they belong to", () => {
    const removed = new RemovedWords();
    removed.holding("store-a", [{ note: 7, version: 1, at: AT, by: "you", text: "Mine", topic: "Home" }], [7, 8]);
    removed.noticed([
      { kind: "note", store: "store-a", note: { type: "note", note: 3, version: 2, gone: AT, cause: "turn", was: { text: "Your Sylo's" } } },
      { kind: "note", store: "store-a", note: { type: "note", note: 4, version: 2, gone: AT, cause: "device" } },
      // A removal read before any marker is known belongs to no store this terminal could name: its words aren't kept.
      { kind: "note", store: undefined, note: { type: "note", note: 5, version: 2, gone: AT, cause: "turn", was: { text: "Of no known store" } } },
    ]);
    expect(removed.of(7)).toEqual({ store: "store-a", text: "Mine", topic: "Home" });
    expect(removed.of(3)).toEqual({ store: "store-a", text: "Your Sylo's" });
    expect(removed.of(4)).toBeUndefined();
    expect(removed.of(5)).toBeUndefined();
    expect(removed.of(8)).toBeUndefined();
  });

  it("lets a removed note's words go once the ten minutes it can be put back have passed", () => {
    let now = AT;
    const removed = new RemovedWords(() => now);
    removed.holding("store-a", [{ note: 7, version: 1, at: AT, by: "you", text: "Mine" }], [7]);
    now = AT + 9 * 60_000;
    removed.noticed([{ kind: "note", store: "store-a", note: { type: "note", note: 3, version: 2, gone: now, cause: "turn", was: { text: "Later" } } }]);
    now = AT + 10 * 60_000 - 1;
    expect(removed.of(7)).toEqual({ store: "store-a", text: "Mine" });
    now = AT + 10 * 60_000;
    expect(removed.of(7)).toBeUndefined();
    expect(removed.of(3)).toEqual({ store: "store-a", text: "Later" });
    now = AT + 19 * 60_000;
    expect(removed.of(3)).toBeUndefined();
  });

  it("says when it lets a removed note's words go: the time a put-back made with them is given up", () => {
    let now = AT;
    const removed = new RemovedWords(() => now);
    expect(removed.until(7)).toBeUndefined();
    removed.holding("store-a", [{ note: 7, version: 1, at: AT, by: "you", text: "Mine" }], [7]);
    now = AT + 60_000;
    expect(removed.until(7)).toBe(AT + 10 * 60_000);
    now = AT + 10 * 60_000;
    expect(removed.until(7)).toBeUndefined();
  });

  it("gives a put-back up when it lets go of the note's words: the session holds them no longer than the terminal does", () => {
    let now = AT;
    const session = new ChatSession({ afterSeq: 0, newId: () => "id", now: () => now });
    session.connected();
    const sync: ServerFrame[] = [
      { type: "welcome", minor: NOTES_MINOR, latestSeq: 0 },
      { type: "notes", store: "store-a", count: 0, changed: 1 },
      { type: "pong" },
    ];
    for (const frame of sync) {
      session.received(encodeServerFrame(frame, NOTES_MINOR));
    }
    const removed = new RemovedWords(() => now);
    removed.holding("store-a", [{ note: 7, version: 1, at: AT, by: "you", text: "Mine" }], [7]);
    now = AT + 60_000;
    const step = noteStep(session, removed, { kind: "note_restore", note: 7 });
    expect(typeof step).toBe("object");
    expect(session.notes.ops.size).toBe(1);
    // ten minutes from when the words were held, not from when the put-back was typed
    expect(session.nextGiveUpAt).toBe(AT + 10 * 60_000);
    now = AT + 10 * 60_000;
    expect(session.timePassed().events).toContainEqual({ kind: "note_result", opId: expect.any(String), outcome: "unknown" });
    expect(session.notes.ops.size).toBe(0);
    // a note it holds no words for is not asked for at all
    expect(noteStep(session, removed, { kind: "note_restore", note: 8 })).toContain("holds no words for note #8");
  });

  // The client protocol, rules 179 to 185: a note's subjects, shown and put back.
  describe("a note's subjects", () => {
    const ana: NoteSubject = { name: "Ana", kind: "person" };
    const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };

    it("shows who or what a note is about, the main one first, each with its kind, and what your Sylo's change took away", () => {
      const listed = { note: 7, version: 2, at: AT, by: "sylo", text: "Moved to Lisbon", topic: "Moves", about: [ana, lisbon] } as const;
      expect(notesLines(view({ status: "ready", notes: [{ ...listed, about: [ana, lisbon] }], count: 1 }), plain)).toEqual([
        "· 1 of 1 notes, newest first",
        "#7 v2 · your Sylo · Moves · about Ana (person), Lisbon (place): Moved to Lisbon",
      ]);
      const changed: NoteFrame = { type: "note", ...listed, about: [lisbon], cause: "turn", was: { text: "Moved to Lisbon", about: [ana, lisbon] } };
      expect(noteLines(changed, plain)).toEqual([
        "· note #7, from your Sylo",
        "#7 v2 · your Sylo · Moves · about Lisbon (place): Moved to Lisbon",
        "   it said: Moved to Lisbon",
        "   it was about: Ana (person), Lisbon (place)",
      ]);
      // a note about nothing reads as it did
      expect(noteLines({ type: "note", note: 8, version: 1, at: AT, by: "you", text: "Plain" }, plain)[1]).toBe("#8 v1 · you: Plain");
    });

    it("holds a removed note's subjects with its words, and puts them back with them where your Sylo takes them", () => {
      const removed = new RemovedWords(() => AT);
      removed.holding("store-a", [{ note: 7, version: 1, at: AT, by: "you", text: "Mine", about: [ana] }], [7]);
      removed.noticed([
        { kind: "note", store: "store-a", note: { type: "note", note: 3, version: 2, gone: AT, cause: "turn", was: { text: "Your Sylo's", about: [lisbon] } } },
      ]);
      expect(removed.of(7)).toEqual({ store: "store-a", text: "Mine", about: [ana] });
      expect(removed.of(3)).toEqual({ store: "store-a", text: "Your Sylo's", about: [lisbon] });
      const session = new ChatSession({ afterSeq: 0, newId: () => "id", now: () => AT });
      session.connected();
      const sync: ServerFrame[] = [
        { type: "welcome", minor: NOTE_SUBJECTS_MINOR, latestSeq: 0, serverMinor: NOTE_SUBJECTS_MINOR },
        { type: "notes", store: "store-a", count: 0, changed: 1 },
        { type: "pong" },
      ];
      for (const frame of sync) {
        session.received(encodeServerFrame(frame));
      }
      const step = noteStep(session, removed, { kind: "note_restore", note: 7 });
      expect(typeof step === "object" ? step.frames.map((wire) => JSON.parse(wire) as unknown) : step).toEqual([
        { v: 1, type: "note_restore", opId: expect.any(String), store: "store-a", note: 7, text: "Mine", about: [ana] },
      ]);
    });
  });
});

describe("the pages in the terminal", () => {
  const page = { page: "AAECAwQFBgcICQoLDA0ODw", address: "person/ana", title: "Ana", version: 3, by: "sylo" as const, at: AT, size: 2300 };
  const pagesView = (more: Partial<PagesView> = {}): PagesView => ({
    status: "ready",
    store: "store-a",
    pages: [page],
    more: true,
    loadingMore: false,
    count: 7,
    ops: new Map(),
    ...more,
  });

  it("lists the pages held, most recently changed first, each with the id to read it by, and says why when there is no list", () => {
    expect(pagesLines(pagesView(), plain)).toEqual([
      "· 1 of 7 pages, most recently changed first",
      "person/ana v3 · your Sylo · 2.2 KiB · AAECAwQFBgcICQoLDA0ODw: Ana",
      "· /pages more lists the ones after these",
    ]);
    expect(pagesLines(pagesView({ pages: [], more: false, count: 0 }), plain)).toEqual(["· your Sylo keeps no pages"]);
    expect(pagesLines(pagesView({ status: "unavailable" }), plain)).toEqual(["· this Sylo is an older one that lists no pages here"]);
    expect(pagesLines(pagesView({ status: "locked" }), plain)).toEqual(["· your Sylo is asleep: the pages come once a device wakes it"]);
  });

  it("prints a page's article whole, as written, and nothing that could move the cursor", () => {
    const read = { ...page, store: "store-a", article: "Ana designs lamps.[^n1]\n\n## Work\nAt a studio.\u001b[2J", pins: 2, conflicts: 1 };
    expect(articleLines(read, plain)).toEqual([
      "person/ana v3 · your Sylo · 2 pinned · 1 held: Ana",
      "   Ana designs lamps.[^n1]",
      "   ",
      "   ## Work",
      "   At a studio.[2J",
    ]);
    expect(articleLines({ ...read, article: "", pins: 0, conflicts: 0 }, plain)).toEqual(["person/ana v3 · your Sylo: Ana", "   (no article)"]);
    expect(articleRefusedLines("refused", "gone", plain)).toEqual(["! your Sylo keeps no such page"]);
    expect(articleRefusedLines("refused", "busy", plain)).toEqual(["! your Sylo didn't read the page (busy)"]);
    expect(articleRefusedLines("offline", undefined, plain)).toEqual(["! not connected, so the page wasn't read"]);
  });

  it("says nothing of a page's change as it comes: the list prints when asked for", () => {
    expect(eventLines({ kind: "page", page: { type: "page", ...page }, store: "store-a" }, { paint: plain, shouldShowAcks: false })).toEqual([]);
  });
});
