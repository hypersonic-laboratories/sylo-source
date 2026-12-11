// The import as a source on the clients' shared side and in the codec (client protocol, rules 447 to 477): how a paste is cut, the fixed words the
// server writes about it, what a session keeps of the parts it sends, how it reads a body, and what each frame becomes for an older connection.
import { describe, expect, it } from "vitest";
import { utf8Length } from "../json.ts";
import { decodeClientFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  type ClientFrame,
  forMinor,
  MAX_FRAME_BYTES,
  MAX_IMPORT_PART,
  MUSE_ORIGIN_MINOR,
  PROTOCOL_MINOR,
  type ServerFrame,
  SOURCE_IMPORT_MINOR,
  SOURCES_MINOR,
  type SourceImportFrame,
} from "./frames.ts";
import { IMPORT_MODEL_NOTE, importMessageText, importModelLine, pasteLineCount, pasteProblem, splitPaste } from "./imports.ts";
import { ChatSession, NOTE_OP_GIVE_UP_MS, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 14, 12, 0, 0);
const SRC = "AAECAwQFBgcICQoLDA0OEQ";
const ID = "a".repeat(64);

function session(clock: { now: number } = { now: AT }): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => clock.now,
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

function onMinor(minor: number, chat = session()): ChatSession {
  chat.connected();
  feed(
    chat,
    { type: "welcome", minor, latestSeq: 0, serverMinor: Math.max(minor, 10) },
    { type: "presence", state: "idle", since: AT },
    { type: "notes", store: "store-a", count: 0, changed: 0 },
    { type: "sources", store: "store-a", count: 0, changed: 0 },
    { type: "pong" },
  );
  return chat;
}

describe("a paste, cut into parts", () => {
  it("turns away what can't be a source's words", () => {
    expect(pasteProblem("   \n ")).toBe("empty");
    expect(pasteProblem("ab\ud800")).toBe("malformed");
    expect(pasteProblem("a".repeat(1_048_576))).toBeUndefined();
    expect(pasteProblem("a".repeat(1_048_577))).toBe("too_large");
    // a limit of bytes, not of code points: a code point of two bytes spends two
    expect(pasteProblem("é".repeat(524_289))).toBe("too_large");
    expect(pasteProblem("é".repeat(524_288))).toBeUndefined();
    expect(splitPaste("")).toBeUndefined();
  });

  it("cuts at 16000 code points, at a line end when one is near, and the parts put together are the paste", () => {
    expect(splitPaste("I like tea.")).toEqual(["I like tea."]);
    const long = "word ".repeat(7000);
    const parts = splitPaste(long);
    expect(parts?.map((part) => [...part].length)).toEqual([16000, 16000, 3000]);
    expect(parts?.join("")).toBe(long);
    // a line end in the last 1000 code points ends the part there
    const lines = `${"x".repeat(15_500)}\n${"y".repeat(10_000)}`;
    expect(splitPaste(lines)?.map((part) => [...part].length)).toEqual([15_501, 10_000]);
    // astral code points count once and are never cut in two
    const astral = "😀".repeat(16_001);
    expect(splitPaste(astral)?.map((part) => [...part].length)).toEqual([16_000, 1]);
    expect(splitPaste(astral)?.every((part) => part.isWellFormed())).toBe(true);
  });

  it("goes in at most 66 parts at the limit, within the 80 a frame allows", () => {
    const parts = splitPaste("a".repeat(1_048_576));
    expect(parts).toHaveLength(66);
    expect(parts?.every((part) => [...part].length <= MAX_IMPORT_PART)).toBe(true);
  });
});

describe("the words the server writes about a paste", () => {
  it("makes the message and the model's line from the origin and the line count alone", () => {
    expect(importMessageText("chatgpt", 148)).toBe("Pasted 148 lines from ChatGPT");
    expect(importMessageText("claude", 1)).toBe("Pasted 1 line from Claude");
    expect(importMessageText("gemini", 2)).toBe("Pasted 2 lines from Gemini");
    expect(importMessageText("meta", 12)).toBe("Pasted 12 lines from Meta AI");
    expect(importMessageText("muse", 12)).toBe("Pasted 12 lines from Muse");
    expect(importModelLine("muse", 3)).toBe(`[Pasted 3 lines from Muse; kept as a source, not shown here. ${IMPORT_MODEL_NOTE}]`);
    expect(importMessageText("file", 3)).toBe("Pasted 3 lines from a file");
    expect(importMessageText("unknown", 12)).toBe("Pasted 12 lines");
    expect(importModelLine("chatgpt", 148)).toBe(`[Pasted 148 lines from ChatGPT; kept as a source, not shown here. ${IMPORT_MODEL_NOTE}]`);
  });

  it("counts the lines that hold something", () => {
    expect(pasteLineCount("a\n\nb\r\nc\rd e f")).toBe(6);
    expect(pasteLineCount("  \n \n")).toBe(1);
    expect(pasteLineCount("one")).toBe(1);
  });
});

describe("a paste on a session", () => {
  it("sends one op for each part and keeps each until its answer, whatever order the answers come in", () => {
    const chat = onMinor(PROTOCOL_MINOR);
    const text = "line\n".repeat(7000);
    const frames = sent(chat.importPaste("paste-1", { from: "chatgpt", recognised: "sure", text }));
    expect(frames).toHaveLength(3);
    expect(frames).toMatchObject([
      { type: "source_import", import: "paste-1", from: "chatgpt", recognised: "sure", total: 35_000, part: 1, parts: 3 },
      { part: 2, parts: 3 },
      { part: 3, parts: 3 },
    ]);
    expect(new Set(frames.map((frame) => (frame as SourceImportFrame).opId)).size).toBe(3);
    expect(frames.map((frame) => (frame as SourceImportFrame).text).join("")).toBe(text);
    const [first, second, third] = frames as SourceImportFrame[];
    expect(chat.notes.ops.size).toBe(3);
    const events = feed(
      chat,
      { type: "source_import_result", opId: third?.opId ?? "", outcome: "done", received: 1 },
      { type: "source_import_result", opId: first?.opId ?? "", outcome: "done", received: 2 },
      { type: "source_import_result", opId: second?.opId ?? "", outcome: "done", received: 3, source: SRC, store: "store-a" },
    ).events;
    expect(events.filter((event) => event.kind === "source_import_result")).toEqual([
      { kind: "source_import_result", opId: third?.opId, outcome: "done", received: 1, import: "paste-1", part: 3 },
      { kind: "source_import_result", opId: first?.opId, outcome: "done", received: 2, import: "paste-1", part: 1 },
      { kind: "source_import_result", opId: second?.opId, outcome: "done", received: 3, source: SRC, store: "store-a", import: "paste-1", part: 2 },
    ]);
    expect(chat.notes.ops.size).toBe(0);
  });

  it("sends the parts again after a new welcome, in order, and gives them up after 12 hours", () => {
    const clock = { now: AT };
    const chat = onMinor(PROTOCOL_MINOR, session(clock));
    const frames = sent(chat.importPaste("paste-1", { from: "claude", recognised: "asked", text: "x".repeat(20_000) })) as SourceImportFrame[];
    chat.disconnected();
    clock.now = AT + NOTE_OP_GIVE_UP_MS - 1;
    chat.connected();
    const again = feed(chat, { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
    expect(sent(again).map((frame) => (frame as SourceImportFrame).opId)).toEqual(frames.map((frame) => frame.opId));
    chat.disconnected();
    clock.now = AT + NOTE_OP_GIVE_UP_MS;
    chat.connected();
    const late = feed(chat, { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
    expect(sent(late)).toEqual([]);
    expect(late.events.filter((event) => event.kind === "source_import_result")).toEqual(
      frames.map((frame) => ({ kind: "source_import_result", opId: frame.opId, outcome: "unknown", import: "paste-1", part: frame.part })),
    );
    expect(chat.notes.ops.size).toBe(0);
  });

  it("keeps a part answered no_keys for when keys come, and drops one answered by a refusal", () => {
    const chat = onMinor(PROTOCOL_MINOR);
    const [part] = sent(chat.importPaste("paste-1", { from: "gemini", recognised: "sure", text: "I like tea." })) as SourceImportFrame[];
    feed(chat, { type: "source_import_result", opId: part?.opId ?? "", outcome: "refused", code: "no_keys" });
    expect(chat.notes.ops.get(part?.opId ?? "")).toMatchObject({ waiting: "keys" });
    const refused = feed(chat, { type: "source_import_result", opId: part?.opId ?? "", outcome: "refused", code: "too_many" });
    expect(refused.events).toContainEqual({ kind: "source_import_result", opId: part?.opId, outcome: "refused", code: "too_many", import: "paste-1", part: 1 });
    expect(chat.notes.ops.size).toBe(0);
    // an answer to a part this client does not keep is dropped
    expect(feed(chat, { type: "source_import_result", opId: "other", outcome: "done", received: 1 }).events).toEqual([]);
  });

  it("sends nothing on a connection that takes none, and says every part is offline", () => {
    const older = onMinor(SOURCE_IMPORT_MINOR - 1);
    expect(older.takesImports).toBe(false);
    const step = older.importPaste("paste-1", { from: "chatgpt", recognised: "sure", text: "x".repeat(20_000) });
    expect(sent(step)).toEqual([]);
    expect(step.events.filter((event) => event.kind === "source_import_result")).toEqual([
      { kind: "source_import_result", opId: "id-1", outcome: "offline", import: "paste-1", part: 1 },
      { kind: "source_import_result", opId: "id-2", outcome: "offline", import: "paste-1", part: 2 },
    ]);
    const closed = session();
    expect(closed.importPaste("paste-2", { from: "chatgpt", recognised: "sure", text: "a" }).events).toContainEqual({
      kind: "source_import_result",
      opId: "id-1",
      outcome: "offline",
      import: "paste-2",
      part: 1,
    });
  });

  it("sends none of a paste it can't bring in", () => {
    const chat = onMinor(PROTOCOL_MINOR);
    expect(chat.importPaste("paste-1", { from: "chatgpt", recognised: "sure", text: "  " }).events).toContainEqual({ kind: "not_sent", problem: "empty" });
    expect(chat.importPaste("paste-1", { from: "chatgpt", recognised: "sure", text: "a".repeat(1_048_577) }).events).toContainEqual({
      kind: "not_sent",
      problem: "too_long",
    });
    expect(chat.notes.ops.size).toBe(0);
  });

  it("names the marker an earlier answer gave, and deletes the words as a note op", () => {
    const chat = onMinor(PROTOCOL_MINOR);
    expect(sent(chat.importPaste("paste-1", { from: "file", recognised: "asked", text: "a", store: "store-a" }))).toMatchObject([
      { type: "source_import", store: "store-a" },
    ]);
    expect(sent(chat.deleteImportBody("op-9", "store-a", SRC))).toEqual([{ type: "source_delete", opId: "op-9", store: "store-a", source: SRC }]);
    expect(chat.deleteImportBody("op-10", "store-other", SRC).events).toContainEqual({ kind: "note_result", opId: "op-10", outcome: "refused", code: "stale" });
    const done = feed(chat, { type: "note_result", opId: "op-9", outcome: "done" });
    expect(done.events).toContainEqual({ kind: "note_result", opId: "op-9", outcome: "done" });
    const older = onMinor(SOURCE_IMPORT_MINOR - 1);
    expect(older.deleteImportBody("op-11", "store-a", SRC).frames).toEqual([]);
  });
});

describe("the pasted words of a source on a session", () => {
  const imported = { source: SRC, kind: "import", at: AT, version: 1, state: "kept", facts: 0, from: "chatgpt", recognised: "sure", hasBody: true } as const;

  it("asks for a part and tells the body that came, and nothing is held", () => {
    const chat = onMinor(PROTOCOL_MINOR);
    expect(sent(chat.getSource("read-1", SRC, "store-a", 2))).toEqual([{ type: "source_get", requestId: "read-1", source: SRC, store: "store-a", part: 2 }]);
    const body = { part: 2, parts: 3, text: "I like tea." };
    const step = feed(chat, { type: "source_view", requestId: "read-1", store: "store-a", source: imported, body });
    expect(step.events).toEqual([{ kind: "source_view", requestId: "read-1", outcome: "answered", read: { store: "store-a", source: imported, body } }]);
    expect(sent(chat.getSource("read-2", SRC, "store-a"))).toEqual([{ type: "source_get", requestId: "read-2", source: SRC, store: "store-a" }]);
    const refused = feed(chat, { type: "source_view", requestId: "read-2", code: "device_required" });
    expect(refused.events).toEqual([{ kind: "source_view", requestId: "read-2", outcome: "refused", code: "device_required" }]);
  });

  it("is told unavailable for a part on a connection below the minor that added bodies", () => {
    const older = onMinor(SOURCES_MINOR);
    const step = older.getSource("read-1", SRC, "store-a", 1);
    expect(sent(step)).toEqual([]);
    expect(step.events).toEqual([{ kind: "source_view", requestId: "read-1", outcome: "unavailable" }]);
    expect(sent(older.getSource("read-2", SRC, "store-a"))).toEqual([{ type: "source_get", requestId: "read-2", source: SRC, store: "store-a" }]);
  });

  it("lets go of the quotes of a source that is deleted, and of that source alone", () => {
    const chat = onMinor(PROTOCOL_MINOR);
    chat.listNotes();
    feed(chat, {
      type: "notes_page",
      requestId: "id-1",
      notes: [
        {
          note: 1,
          version: 1,
          at: AT,
          by: "import",
          text: "Likes tea",
          sources: [
            { source: SRC, quote: "I like tea." },
            { source: "AAECAwQFBgcICQoLDA0OEA", quote: "tea, always" },
          ],
        },
      ],
      more: false,
      store: "store-a",
    });
    const { hasBody: _, ...kept } = imported;
    const step = feed(chat, { type: "source", ...kept, version: 2, state: "deleted", deletedAt: AT + 1 });
    expect(step.events).toContainEqual({ kind: "notes" });
    expect(chat.notes.notes[0]?.sources).toEqual([{ source: SRC }, { source: "AAECAwQFBgcICQoLDA0OEA", quote: "tea, always" }]);
  });
});

describe("the frames of a paste within their limits", () => {
  const widest = "\u0001".repeat(MAX_IMPORT_PART);
  const wideSource = {
    source: SRC,
    kind: "import",
    at: Number.MAX_SAFE_INTEGER,
    version: Number.MAX_SAFE_INTEGER,
    state: "kept",
    facts: 4000,
    anchor: { thread: ID, seq: Number.MAX_SAFE_INTEGER },
    from: "unknown",
    recognised: "sure",
    mime: `a/${"b".repeat(98)}`,
    title: "x".repeat(120),
    hasBody: true,
    extraction: {
      state: "stopped",
      chunks: 200,
      done: 199,
      facts: 2000,
      same: 2000,
      leftOut: 1_000_000,
      dropped: 1_000_000,
      skipped: { not_about_you: 1_000_000, instruction: 1_000_000, question: 1_000_000, chatter: 1_000_000 },
      cut: "failed",
    },
  } as const;

  it("fits the widest source_import: 16000 code points at six bytes, and every id at its limit (rule 6)", () => {
    const wire = encodeClientFrame({
      type: "source_import",
      opId: ID,
      import: ID,
      from: "unknown",
      recognised: "sure",
      total: 1_048_576,
      part: 80,
      parts: 80,
      text: widest,
      store: ID,
    });
    expect(utf8Length(wire)).toBe(96_339);
    expect(utf8Length(wire)).toBeLessThan(MAX_FRAME_BYTES);
    // one code point more is refused, by the schema before the frame
    expect(() =>
      encodeClientFrame({
        type: "source_import",
        opId: ID,
        import: ID,
        from: "unknown",
        recognised: "sure",
        total: 1_048_576,
        part: 80,
        parts: 80,
        text: `${widest}\u0001`,
      }),
    ).toThrow();
  });

  it("fits the widest part of a body with its source", () => {
    const wire = encodeServerFrame({ type: "source_view", requestId: ID, store: ID, source: wideSource, body: { part: 80, parts: 80, text: widest } });
    expect(utf8Length(wire)).toBe(96_991);
    expect(utf8Length(wire)).toBeLessThan(MAX_FRAME_BYTES);
  });

  it("fits a page of 50 sources that are all imports read to the widest", () => {
    const sources = Array.from({ length: 50 }, (_, at) => ({ ...wideSource, source: `${99 - at}`.padStart(22, "A") }));
    const wire = encodeServerFrame({ type: "sources_page", requestId: ID, store: ID, sources, more: true });
    expect(utf8Length(wire)).toBe(38_207);
  });
});

describe("what the server takes of a paste, by connection", () => {
  const part: SourceImportFrame = {
    type: "source_import",
    opId: "op-1",
    import: "paste-1",
    from: "chatgpt",
    recognised: "sure",
    total: 11,
    part: 1,
    parts: 1,
    text: "I like tea.",
  };
  const wire = JSON.stringify({ v: 1, ...part });

  it("refuses a source_import below its minor, from a companion, and takes it from a device", () => {
    expect(receiveClientFrame("open", wire, { role: "client", minor: SOURCE_IMPORT_MINOR - 1 })).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, { role: "client", minor: SOURCE_IMPORT_MINOR })).toMatchObject({ ok: true, frame: { type: "source_import" } });
    expect(receiveClientFrame("open", wire, { role: "companion", minor: SOURCE_IMPORT_MINOR })).toMatchObject({
      ok: false,
      code: "device_required",
      close: false,
    });
    expect(receiveClientFrame("open", wire, { role: "host", minor: SOURCE_IMPORT_MINOR })).toMatchObject({ ok: false, code: "unknown_frame" });
  });

  it("refuses a send that carries a kind or a source, whatever the minor", () => {
    for (const member of [{ kind: "import" }, { source: SRC }, { kind: "import", source: SRC }]) {
      const send = JSON.stringify({ v: 1, type: "send", clientMessageId: "msg-1", text: "Pasted 3 lines from ChatGPT", ...member });
      expect(receiveClientFrame("open", send, { role: "client", minor: PROTOCOL_MINOR })).toMatchObject({ ok: false, code: "invalid_frame" });
    }
  });

  it("writes the import message, the sources and the causes as an older connection reads them", () => {
    const message: ServerFrame = {
      type: "message",
      seq: 5,
      at: AT,
      from: "person",
      text: "Pasted 3 lines from ChatGPT",
      clientMessageId: "paste-1",
      kind: "import",
      source: SRC,
    };
    expect(JSON.parse(encodeServerFrame(message, 33))).toEqual({
      v: 1,
      type: "message",
      seq: 5,
      at: AT,
      from: "person",
      text: "Pasted 3 lines from ChatGPT",
      clientMessageId: "paste-1",
    });
    expect(JSON.parse(encodeServerFrame(message, 34))).toMatchObject({ kind: "import", source: SRC });
    const note = { type: "note", note: 1, version: 1, at: AT, by: "import", text: "Likes tea", cause: "import", runId: `import-${SRC}` } as const;
    const { runId: _, ...unattached } = note;
    expect(JSON.parse(encodeServerFrame(note, 33))).toMatchObject({ cause: "run", runId: `import-${SRC}` });
    expect(JSON.parse(encodeServerFrame({ ...unattached, by: "sylo", cause: "sweep" }, 33))).toMatchObject({ cause: "run" });
    expect(JSON.parse(encodeServerFrame({ ...unattached, by: "sylo", cause: "sweep" }, 34))).toMatchObject({ cause: "sweep" });
  });
});

describe("Muse as the origin of a paste (rule 691)", () => {
  it("is sent as Muse on a connection of the minor that names it, and as an app that could not be told below it", () => {
    const named = sent(onMinor(MUSE_ORIGIN_MINOR).importPaste("paste-1", { from: "muse", recognised: "sure", text: "=== ~/MEMORY.md ===\nName: Priya" }));
    expect(named).toMatchObject([{ type: "source_import", from: "muse", recognised: "sure" }]);
    const below = sent(onMinor(MUSE_ORIGIN_MINOR - 1).importPaste("paste-1", { from: "muse", recognised: "sure", text: "=== ~/MEMORY.md ===\nName: Priya" }));
    expect(below).toMatchObject([{ type: "source_import", from: "unknown" }]);
    const other = sent(onMinor(MUSE_ORIGIN_MINOR - 1).importPaste("paste-2", { from: "meta", recognised: "sure", text: "I like tea." }));
    expect(other).toMatchObject([{ type: "source_import", from: "meta" }]);
  });

  const source = {
    type: "source",
    source: SRC,
    kind: "import",
    at: AT,
    version: 1,
    state: "kept",
    facts: 0,
    from: "muse",
    recognised: "sure",
  } as const;

  it("is told to a connection below the minor as `unknown`, in a source, a page of them and a view, and left as it is from the minor on", () => {
    expect(forMinor(source, MUSE_ORIGIN_MINOR)).toEqual(source);
    expect(forMinor(source, MUSE_ORIGIN_MINOR - 1)).toEqual({ ...source, from: "unknown" });
    const { type: _, ...listed } = source;
    const page: ServerFrame = {
      type: "sources_page",
      requestId: "list-1",
      sources: [listed, { ...listed, source: "AAECAwQFBgcICQoLDA0OEg", from: "claude" }],
      more: false,
      store: "store-a",
    };
    expect(forMinor(page, MUSE_ORIGIN_MINOR)).toEqual(page);
    expect(forMinor(page, MUSE_ORIGIN_MINOR - 1)).toMatchObject({ sources: [{ from: "unknown" }, { from: "claude" }] });
    const view: ServerFrame = { type: "source_view", requestId: "view-1", store: "store-a", source: listed };
    expect(forMinor(view, MUSE_ORIGIN_MINOR - 1)).toMatchObject({ source: { from: "unknown" } });
    expect(forMinor(view, MUSE_ORIGIN_MINOR)).toEqual(view);
  });

  it("is a word the codec reads and writes, and one a paste's frame may name", () => {
    const wire = encodeClientFrame({
      type: "source_import",
      opId: "op-1",
      import: "paste-1",
      from: "muse",
      recognised: "asked",
      total: 11,
      part: 1,
      parts: 1,
      text: "I like tea.",
    });
    expect(decodeClientFrame(wire)).toMatchObject({ ok: true, frame: { type: "source_import", from: "muse" } });
  });
});
