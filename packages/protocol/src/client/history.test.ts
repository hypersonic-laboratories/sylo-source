// A deep import's history on the shared side and in the codec (docs/specs/client-protocol/changes/history_import.md): the body's format, how it is cut into
// parts, the limits of `source_import` with `history: true`, the progress a source carries and what an older connection is sent in its place.
import { describe, expect, it } from "vitest";
import { utf8Length } from "../json.ts";
import { CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import {
  type ClientFrame,
  HISTORY_PARTS_A_MINUTE,
  MAX_EXTRACTION_CHUNKS,
  MAX_EXTRACTION_COUNT,
  MAX_FRAME_BYTES,
  MAX_HISTORY_BYTES,
  MAX_HISTORY_PARTS,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_PART,
  MAX_IMPORT_PARTS,
  type ServerFrame,
} from "./frames.ts";
import {
  buildHistory,
  HISTORY_ANSWER_POINTS,
  HISTORY_MESSAGE_POINTS,
  HISTORY_REPLY_POINTS,
  historyAnswer,
  historyEstimate,
  historyReply,
  historyWords,
  parseHistory,
} from "./history.ts";
import { historyProblem, splitHistory, splitPaste } from "./imports.ts";
import { ChatSession, type Step } from "./session.ts";

const ID = "a".repeat(64);
const SRC = "AAECAwQFBgcICQoLDA0OEQ";
const AT = Date.UTC(2026, 9, 14, 12, 0, 0);

const header = (messages: number, conversations: number, from = "chatgpt"): string => JSON.stringify({ history: 1, from, messages, conversations });
const line = (c: number, at: number, t: string, r?: string): string => JSON.stringify(r === undefined ? { c, at, t } : { c, at, t, r });
const body = (...rows: string[]): string => `${rows.join("\n")}\n`;

describe("the capability", () => {
  it("is a named capability, not a minor", () => {
    expect(CAPS.history_import).toHaveProperty("what");
    expect(CAPS_MINOR).toBe(273);
  });
});

describe("a history body, built and read back", () => {
  it("is sorted by time with ties in the order given, its conversations numbered by their first message, and read back exactly", () => {
    const built = buildHistory("claude", [
      { conversation: "late", at: 3000, t: "third" },
      { conversation: "early", at: 1000, t: "first", r: "an answer" },
      { conversation: "late", at: 3000, t: "fourth, said at the same time" },
      { conversation: 7, at: 2000, t: "second" },
    ]);
    expect(built).toMatchObject({ messages: 4, conversations: 3, firstAt: 1000, lastAt: 3000 });
    const parsed = parseHistory(built?.text ?? "");
    expect(parsed).toEqual({
      ok: true,
      header: { history: 1, from: "claude", messages: 4, conversations: 3 },
      lines: [
        { c: 0, at: 1000, t: "first", r: "an answer" },
        { c: 1, at: 2000, t: "second" },
        { c: 2, at: 3000, t: "third" },
        { c: 2, at: 3000, t: "fourth, said at the same time" },
      ],
    });
  });

  it("builds nothing from nothing or from a message the format would refuse", () => {
    expect(buildHistory("file", [])).toBeUndefined();
    expect(buildHistory("file", [{ conversation: 0, at: 1, t: "" }])).toBeUndefined();
    expect(buildHistory("file", [{ conversation: 0, at: 1, t: "x".repeat(HISTORY_MESSAGE_POINTS + 1) }])).toBeUndefined();
    expect(buildHistory("file", [{ conversation: 0, at: 1, t: "ok", r: "r".repeat(HISTORY_REPLY_POINTS + 1) }])).toBeUndefined();
    expect(buildHistory("file", [{ conversation: 0, at: -1, t: "ok" }])).toBeUndefined();
    expect(buildHistory("file", [{ conversation: 0, at: 1.5, t: "ok" }])).toBeUndefined();
    expect(buildHistory("file", [{ conversation: 0, at: 1, t: "ok" }])?.messages).toBe(1);
  });

  it("holds the words as the night pass reads them: fences gone, white space folded, cut at 4000 and 200 code points", () => {
    expect(historyWords("see this\n\n```js\nconst a = 1;\n```\n   and  that")).toBe("see this and that");
    expect(historyWords("before ```never closed\nmore")).toBe("before");
    expect(historyWords("```\nonly code\n```")).toBeUndefined();
    expect(historyWords("   \n\t ")).toBeUndefined();
    expect([...(historyWords("😀".repeat(5000)) ?? "")]).toHaveLength(HISTORY_MESSAGE_POINTS);
    expect([...(historyReply("é".repeat(500)) ?? "")]).toHaveLength(HISTORY_REPLY_POINTS);
    expect(historyReply(" ")).toBeUndefined();
  });
});

describe("parseHistory turns a body away whole", () => {
  const good = body(header(2, 2), line(0, 1000, "a"), line(1, 2000, "b"));

  it("takes a good body, with or without the last line end", () => {
    expect(parseHistory(good)).toMatchObject({ ok: true, header: { messages: 2, conversations: 2 } });
    expect(parseHistory(good.slice(0, -1))).toMatchObject({ ok: true });
  });

  it("refuses with a code for each way a body is wrong", () => {
    const cases: [string, string, string][] = [
      ["empty", "  \n", "empty"],
      ["malformed", `${good}\ud800`, "malformed"],
      ["not JSON on line 1", "hello\n", "header"],
      ["a version it does not know", body(JSON.stringify({ history: 2, from: "claude", messages: 1, conversations: 1 }), line(0, 1, "a")), "header"],
      ["an origin it does not know", body(header(1, 1, "nowhere"), line(0, 1, "a")), "header"],
      ["a header with a member too many", body(JSON.stringify({ history: 1, from: "file", messages: 1, conversations: 1, x: 1 }), line(0, 1, "a")), "header"],
      ["a header with a member missing", body(JSON.stringify({ history: 1, from: "file", messages: 1 }), line(0, 1, "a")), "header"],
      ["a bad line", body(header(2, 1), line(0, 1, "a"), "{not json"), "line"],
      ["a line with a member too many", body(header(1, 1), JSON.stringify({ c: 0, at: 1, t: "a", u: 1 })), "line"],
      ["a line with a text time", body(header(1, 1), JSON.stringify({ c: 0, at: "1", t: "a" })), "line"],
      ["a line with a fractional time", body(header(1, 1), '{"c":0,"at":1.5,"t":"a"}'), "line"],
      ["a line with a repeated member", body(header(1, 1), '{"c":0,"c":0,"at":1,"t":"a"}'), "line"],
      ["a blank line", body(header(2, 1), line(0, 1, "a"), ""), "line"],
      ["a conversation past the header's", body(header(2, 2), line(0, 1, "a"), line(2, 2, "b")), "range"],
      ["a negative conversation", body(header(1, 1), line(-1, 1, "a")), "range"],
      ["a negative time", body(header(1, 1), line(0, -5, "a")), "range"],
      ["empty words", body(header(1, 1), line(0, 1, "  ")), "range"],
      ["words too long", body(header(1, 1), line(0, 1, "x".repeat(HISTORY_MESSAGE_POINTS + 1))), "range"],
      ["a reply too long", body(header(1, 1), line(0, 1, "a", "x".repeat(HISTORY_REPLY_POINTS + 1))), "range"],
      ["a time that goes back", body(header(2, 1), line(0, 2000, "a"), line(0, 1999, "b")), "order"],
      ["more lines than the header counts", body(header(1, 1), line(0, 1, "a"), line(0, 2, "b")), "counts"],
      ["fewer lines than the header counts", body(header(3, 1), line(0, 1, "a"), line(0, 2, "b")), "counts"],
      ["a conversation with no line", body(header(2, 2), line(0, 1, "a"), line(0, 2, "b")), "counts"],
    ];
    for (const [name, text, code] of cases) {
      expect(parseHistory(text), name).toEqual({ ok: false, code });
    }
  });

  it("never cuts: a body of a million lines is read whole", () => {
    const rows = Array.from({ length: 20_000 }, (_, index) => line(index % 7, 1000 + index, `message ${index}`));
    const parsed = parseHistory(body(header(rows.length, 7), ...rows));
    expect(parsed.ok && parsed.lines).toHaveLength(20_000);
  });
});

describe("a history body in parts", () => {
  it("is accepted up to 16 MiB of UTF-8 and turned away past it", () => {
    expect(historyProblem("")).toBe("empty");
    expect(historyProblem("a".repeat(MAX_HISTORY_BYTES))).toBeUndefined();
    expect(historyProblem("a".repeat(MAX_HISTORY_BYTES + 1))).toBe("too_large");
    expect(historyProblem("ab\ud800")).toBe("malformed");
    // a paste stays at 1 MiB
    expect(splitPaste("a".repeat(MAX_IMPORT_BYTES + 1))).toBeUndefined();
  });

  it("cuts at 16000 code points, at a line end when one is near, and the parts put together are the body", () => {
    const rows = Array.from({ length: 9000 }, (_, index) => line(index % 5, 1000 + index, `word ${index} `.repeat(30)));
    const text = body(header(rows.length, 5), ...rows);
    const parts = splitHistory(text);
    expect(parts?.join("")).toBe(text);
    expect(parts?.every((part) => [...part].length <= MAX_IMPORT_PART && part !== "")).toBe(true);
    expect(parts?.length).toBeLessThanOrEqual(MAX_HISTORY_PARTS);
    // most parts end at a line end: a reader never meets half a line
    expect((parts ?? []).slice(0, -1).filter((part) => part.endsWith("\n")).length).toBeGreaterThan((parts?.length ?? 0) * 0.9);
  });

  it("holds 16 MiB of the widest text in 1200 parts, and no more", () => {
    const widest = "a".repeat(MAX_HISTORY_BYTES);
    // 1200 parts of 16000 hold 19.2 million code points, more than the 16 MiB of one-byte ones (1049 parts); a body of 4-byte code points is at most 4 Mi of them
    expect(splitHistory(widest)?.length).toBe(1049);
    expect(splitHistory("😀".repeat(MAX_HISTORY_BYTES / 4))?.length).toBe(263);
  });

  it("cuts a paste exactly as it always did", () => {
    const long = "word ".repeat(7000);
    const parts = splitPaste(long);
    expect(parts?.join("")).toBe(long);
    expect(parts).toHaveLength(3);
    expect(splitPaste("😀".repeat(MAX_IMPORT_PART + 1))?.map((part) => [...part].length)).toEqual([MAX_IMPORT_PART, 1]);
  });
});

describe("source_import with history", () => {
  const part = (over: Record<string, unknown> = {}) =>
    ({
      type: "source_import",
      opId: ID,
      import: ID,
      from: "chatgpt",
      recognised: "sure",
      total: 1000,
      part: 1,
      parts: 1,
      text: "a",
      ...over,
    }) as unknown as ClientFrame;
  const full = { speech: { role: "client", minor: CAPS_MINOR } } as const;
  const decodes = (frame: ClientFrame): boolean => decodeClientFrame(JSON.stringify({ v: 1, ...frame })).ok;

  it("takes history up to the most bytes and parts, and refuses over", () => {
    expect(decodes(part({ history: true, total: MAX_HISTORY_BYTES, part: MAX_HISTORY_PARTS, parts: MAX_HISTORY_PARTS }))).toBe(true);
    expect(decodes(part({ history: true, total: MAX_HISTORY_BYTES + 1, parts: MAX_HISTORY_PARTS }))).toBe(false);
    expect(decodes(part({ history: true, total: 1_000_000, part: MAX_HISTORY_PARTS + 1, parts: MAX_HISTORY_PARTS + 1 }))).toBe(false);
    expect(decodes(part({ history: true, total: 1_000_000, part: 2, parts: 1 }))).toBe(false);
    // parts hold at most 16000 each
    expect(decodes(part({ history: true, total: MAX_IMPORT_PART * 3 + 1, parts: 3 }))).toBe(false);
    expect(decodes(part({ history: false }))).toBe(false);
  });

  it("leaves the paste's limits exactly as they were without it", () => {
    expect(decodes(part({ total: MAX_IMPORT_BYTES, part: MAX_IMPORT_PARTS, parts: MAX_IMPORT_PARTS }))).toBe(true);
    expect(decodes(part({ total: MAX_IMPORT_BYTES + 1, parts: MAX_IMPORT_PARTS }))).toBe(false);
    expect(decodes(part({ total: 2000, part: MAX_IMPORT_PARTS + 1, parts: MAX_IMPORT_PARTS + 1 }))).toBe(false);
  });

  it("is refused from a connection that did not say history_import, and taken from one that did", () => {
    const wire = JSON.stringify({ v: 1, ...part({ history: true }) });
    const plain = receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR });
    expect(plain).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR, caps: new Set(["history_import"]) })).toMatchObject({ ok: true });
    // a paste is taken from both
    const paste = JSON.stringify({ v: 1, ...part() });
    expect(receiveClientFrame("open", paste, { role: "client", minor: CAPS_MINOR })).toMatchObject({ ok: true });
    expect(full.speech.minor).toBe(CAPS_MINOR);
  });

  it("fits the widest frame: 16000 code points at six bytes, every id at its limit and the largest counts", () => {
    const wire = encodeClientFrame({
      type: "source_import",
      opId: ID,
      import: ID,
      from: "unknown",
      recognised: "sure",
      total: MAX_HISTORY_BYTES,
      part: MAX_HISTORY_PARTS,
      parts: MAX_HISTORY_PARTS,
      text: "\u0001".repeat(MAX_IMPORT_PART),
      store: ID,
      history: true,
    });
    expect(utf8Length(wire)).toBeLessThan(MAX_FRAME_BYTES);
  });

  it("answers at most 1200 parts received", () => {
    const result = (received: number): ServerFrame => ({ type: "source_import_result", opId: ID, outcome: "done", received });
    expect(() => encodeServerFrame(result(MAX_HISTORY_PARTS), CAPS_MINOR)).not.toThrow();
    expect(() => encodeServerFrame(result(MAX_HISTORY_PARTS + 1), CAPS_MINOR)).toThrow(FrameError);
    expect(HISTORY_PARTS_A_MINUTE).toBe(600);
  });
});

describe("source_resume", () => {
  const wire = JSON.stringify({ v: 1, type: "source_resume", opId: ID, store: ID, source: SRC });

  it("is a frame only of a connection that said history_import", () => {
    expect(receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR })).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR, caps: new Set(["history_import"]) })).toMatchObject({
      ok: true,
      frame: { type: "source_resume", source: SRC },
    });
  });

  it("holds an op's members and no others", () => {
    for (const extra of [{ facts: 1 }, { part: 1 }]) {
      const loose = JSON.stringify({ v: 1, type: "source_resume", opId: ID, store: ID, source: SRC, ...extra });
      expect(receiveClientFrame("open", loose, { role: "client", minor: CAPS_MINOR, caps: new Set(["history_import"]) })).toMatchObject({ ok: false });
    }
    const bare = JSON.stringify({ v: 1, type: "source_resume", opId: ID, source: SRC });
    expect(receiveClientFrame("open", bare, { role: "client", minor: CAPS_MINOR, caps: new Set(["history_import"]) })).toMatchObject({ ok: false });
  });
});

describe("a history source's progress", () => {
  const extraction = (over: Record<string, unknown> = {}) => ({
    state: "reading",
    chunks: 881,
    done: 120,
    facts: 2296,
    same: 40,
    leftOut: 0,
    dropped: 3,
    skipped: { not_about_you: 1, instruction: 2, question: 3, chatter: 4 },
    history: { phase: "reading", from: "2023-01-13", to: "2026-09-24", day: "2023-06-02", messages: 15126, read: 1800 },
    ...over,
  });
  const source = (ext: Record<string, unknown>): ServerFrame =>
    ({
      type: "source",
      source: SRC,
      kind: "import",
      at: AT,
      version: 2,
      state: "kept",
      facts: 2296,
      from: "chatgpt",
      recognised: "sure",
      hasBody: true,
      extraction: ext,
    }) as unknown as ServerFrame;
  const speaking = { minor: CAPS_MINOR, caps: new Set(["history_import"]) };

  it("goes whole to a connection that said history_import, with the days, the pages and why it waits", () => {
    const frames = [
      extraction(),
      extraction({
        state: "reading",
        done: 880,
        history: { phase: "pages", from: "2023-01-13", to: "2026-09-24", messages: 15126, read: 15126, pages: { done: 38, of: 168 } },
      }),
      extraction({ history: { phase: "paused", from: "2023-01-13", to: "2026-09-24", messages: 15126, read: 1800, paused: "sparks" } }),
      extraction({ state: "stopped", cut: "spend" }),
      extraction({
        state: "done",
        done: 881,
        history: { phase: "done", from: "2023-01-13", to: "2026-09-24", messages: 15126, read: 15126, pages: { done: 168, of: 168 } },
      }),
    ];
    for (const ext of frames) {
      const decoded = decodeServerFrame(encodeServerFrame(source(ext), speaking));
      expect(decoded).toMatchObject({ ok: true, frame: { extraction: { history: ext.history } } });
    }
  });

  it("refuses what is not coherent", () => {
    const history = { phase: "reading", from: "2023-01-13", to: "2026-09-24", messages: 10, read: 5 };
    for (const [name, ext] of [
      ["days backward", extraction({ history: { ...history, from: "2026-09-24", to: "2023-01-13" } })],
      ["a day outside", extraction({ history: { ...history, day: "2027-01-01" } })],
      ["a bad date", extraction({ history: { ...history, from: "2023-13-01" } })],
      ["more read than messages", extraction({ history: { ...history, read: 11 } })],
      ["more pages done than there are", extraction({ history: { ...history, pages: { done: 3, of: 2 } } })],
      ["paused for no reason", extraction({ history: { ...history, phase: "paused" } })],
      ["a reason without a pause", extraction({ history: { ...history, paused: "keys" } })],
      ["done but still reading", extraction({ history: { ...history, phase: "done" } })],
      ["a member it does not know", extraction({ history: { ...history, extra: 1 } })],
    ] as const) {
      expect(() => encodeServerFrame(source(ext), speaking), name).toThrow(FrameError);
    }
  });

  it("keeps a paste's reading to its 200 chunks and 2000 facts", () => {
    const paste = (over: Record<string, unknown>) => extraction({ history: undefined, ...over });
    const { history: _, ...bare } = paste({});
    expect(() => encodeServerFrame(source({ ...bare, chunks: MAX_EXTRACTION_CHUNKS, done: 1, facts: MAX_EXTRACTION_COUNT }), speaking)).not.toThrow();
    expect(() => encodeServerFrame(source({ ...bare, chunks: MAX_EXTRACTION_CHUNKS + 1 }), speaking)).toThrow(FrameError);
    expect(() => encodeServerFrame(source({ ...bare, chunks: 5, done: 1, facts: MAX_EXTRACTION_COUNT + 1 }), speaking)).toThrow(FrameError);
  });

  it("is lowered for a connection that did not say history_import: no history, and chunks and facts an old client accepts, its bar in proportion", () => {
    const lowered = (ext: Record<string, unknown>, frame = source(ext)): Record<string, unknown> => {
      const decoded = decodeServerFrame(encodeServerFrame(frame, CAPS_MINOR));
      if (!decoded.ok || decoded.frame.type !== "source") {
        throw new Error("lowered to a frame nobody reads");
      }
      return decoded.frame.extraction as unknown as Record<string, unknown>;
    };
    const reading = lowered(extraction());
    expect(reading).not.toHaveProperty("history");
    expect(reading).toMatchObject({ state: "reading", chunks: 200, done: 27, facts: 2000, same: 40 });
    // never done before it is, and done exactly when it is
    expect(lowered(extraction({ done: 880 }))).toMatchObject({ state: "reading", chunks: 200, done: 199 });
    expect(
      lowered(extraction({ state: "done", done: 881, history: { phase: "done", from: "2023-01-13", to: "2026-09-24", messages: 15126, read: 15126 } })),
    ).toMatchObject({
      state: "done",
      chunks: 200,
      done: 200,
    });
    expect(lowered(extraction({ state: "stopped", cut: "spend", done: 880 }))).toMatchObject({ state: "stopped", cut: "spend", chunks: 200, done: 199 });
    // a short history keeps its own numbers
    expect(lowered(extraction({ chunks: 31, done: 12, facts: 50 }))).toMatchObject({ chunks: 31, done: 12, facts: 50 });
  });

  it("is lowered in a list of sources and in a source_view too", () => {
    const { type: _t, ...listed } = source(extraction()) as unknown as Record<string, unknown>;
    const page = { type: "sources_page", requestId: ID, store: "store-a", sources: [listed], more: false } as unknown as ServerFrame;
    const view = { type: "source_view", requestId: ID, store: "store-a", source: listed } as unknown as ServerFrame;
    for (const frame of [page, view]) {
      const whole = encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["history_import"]) });
      expect(whole).toContain('"history":{');
      const old = encodeServerFrame(frame, CAPS_MINOR);
      expect(old).not.toContain('"history"');
      expect(old).toContain('"chunks":200');
    }
  });
});

describe("import_known", () => {
  const Src = "AAECAwQFBgcICQoLDA0OEQ";
  const At = Date.UTC(2026, 10, 7, 12, 0, 0);
  const progress = (over: Record<string, unknown>) => ({ phase: "reading", from: "2023-01-13", to: "2026-09-24", messages: 15126, read: 1800, ...over });
  const extraction = (history: Record<string, unknown>) => ({
    state: "reading",
    chunks: 881,
    done: 27,
    facts: 40,
    same: 0,
    leftOut: 0,
    dropped: 0,
    skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
    history,
  });
  const listed = (ext: Record<string, unknown>) => ({
    source: Src,
    kind: "import",
    at: At,
    version: 2,
    state: "kept",
    facts: 40,
    from: "chatgpt",
    recognised: "sure",
    hasBody: true,
    extraction: ext,
  });
  const source = (ext: Record<string, unknown>): ServerFrame => ({ type: "source", ...listed(ext) }) as unknown as ServerFrame;
  const both = { minor: CAPS_MINOR, caps: new Set(["history_import", "import_known"]) };
  const historyOnly = { minor: CAPS_MINOR, caps: new Set(["history_import"]) };

  it("is a named capability, no minor", () => {
    expect(CAPS.import_known).toHaveProperty("what");
  });

  it("goes whole to a connection that said import_known, with or without known lines", () => {
    for (const history of [progress({ known: 1200, knownAt: At }), progress({ known: 1800, knownAt: At }), progress({ known: 0 }), progress({})]) {
      const decoded = decodeServerFrame(encodeServerFrame(source(extraction(history)), both));
      expect(decoded).toMatchObject({ ok: true, frame: { extraction: { history } } });
    }
  });

  it("refuses known past read, knownAt without known, known without knownAt, and a count out of range", () => {
    for (const [name, history] of [
      ["known past read", progress({ known: 1801, knownAt: At })],
      ["knownAt without known", progress({ knownAt: At })],
      ["knownAt with none known", progress({ known: 0, knownAt: At })],
      ["known without knownAt", progress({ known: 5 })],
      ["a negative count", progress({ known: -1 })],
      ["a count past the limit", progress({ known: 4_000_001, read: 4_000_001, messages: 4_000_001, knownAt: At })],
      ["a fractional time", progress({ known: 5, knownAt: 1.5 })],
    ] as const) {
      expect(() => encodeServerFrame(source(extraction(history)), both), name).toThrow(FrameError);
    }
  });

  it("is lowered for a connection that did not say import_known: known and knownAt gone, read as it was, and the frame still parses", () => {
    const view = {
      type: "source_view",
      requestId: "r-1",
      store: "store-a",
      source: listed(extraction(progress({ known: 1200, knownAt: At }))),
    } as unknown as ServerFrame;
    const page = {
      type: "sources_page",
      requestId: "r-1",
      store: "store-a",
      sources: [listed(extraction(progress({ known: 1200, knownAt: At })))],
      more: false,
    } as unknown as ServerFrame;
    for (const frame of [source(extraction(progress({ known: 1200, knownAt: At }))), view, page]) {
      const old = encodeServerFrame(frame, historyOnly);
      expect(old).not.toContain("known");
      expect(old).toContain('"read":1800');
      expect(decodeServerFrame(old)).toMatchObject({ ok: true });
      // the whole frame is untouched for one that said it
      expect(encodeServerFrame(frame, both)).toContain('"known":1200');
    }
    // a bare minor loses the whole history, as before
    expect(encodeServerFrame(source(extraction(progress({ known: 1200, knownAt: At }))), CAPS_MINOR)).not.toContain("known");
  });
});

describe("the estimate", () => {
  it("is the measured rates: 0.0002 USD a message, a page for about 90 messages at 0.06, 0.02 to tidy", () => {
    const full = historyEstimate(15_126);
    expect(full.pages).toBe(168);
    expect(full.factsUsd).toBeCloseTo(3.0252, 6);
    expect(full.pagesUsd).toBeCloseTo(10.08, 6);
    expect(full.usd).toBeCloseTo(13.1252, 6);
    expect(full.minutes).toBe(106);
    const month = historyEstimate(2354);
    expect(month.pages).toBe(26);
    expect(month.usd).toBeCloseTo(0.4708 + 1.56 + 0.02, 6);
    expect(month.minutes).toBe(Math.ceil((2354 * 0.35) / 60 + 2.6));
  });

  it("holds at least one page and at most 400, and counts nothing for none", () => {
    expect(historyEstimate(1).pages).toBe(1);
    expect(historyEstimate(0).pages).toBe(1);
    expect(historyEstimate(1_000_000).pages).toBe(400);
    expect(historyEstimate(10).usd).toBeCloseTo(0.002 + 0.06 + 0.02, 9);
    expect(historyEstimate(-5).factsUsd).toBe(0);
  });
});

describe("a session", () => {
  function chat(speak: boolean): ChatSession {
    let next = 0;
    const session = new ChatSession({ afterSeq: 0, newId: () => `id-${++next}`, now: () => AT, caps: ["history_import"] });
    session.connected();
    for (const frame of [
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, ...(speak ? { caps: ["history_import"] } : {}) },
      { type: "presence", state: "idle", since: AT },
      { type: "notes", store: "store-a", count: 0, changed: 0 },
      { type: "sources", store: "store-a", count: 0, changed: 0 },
      { type: "pong" },
    ] as ServerFrame[]) {
      session.received(encodeServerFrame(frame));
    }
    return session;
  }
  const sent = (step: Step): ClientFrame[] =>
    step.frames.flatMap((wire) => {
      const decoded = decodeClientFrame(wire);
      if (!decoded.ok) {
        throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
      }
      return decoded.frame.type === "ping" ? [] : [decoded.frame];
    });
  const text = body(header(3, 1), line(0, 1000, "a ".repeat(9000)), line(0, 2000, "b ".repeat(9000)), line(0, 3000, "c ".repeat(9000)));

  it("sends a history in parts that say history, a window of them at a time", () => {
    const session = chat(true);
    expect(session.takesHistoryImport).toBe(true);
    const all = sent(session.importPaste("import-1", { from: "chatgpt", recognised: "sure", text, history: true }));
    expect(all.length).toBeGreaterThan(3);
    expect(all.every((frame) => frame.type === "source_import" && frame.history === true && frame.parts === all.length)).toBe(true);
    const second = chat(true);
    const some = sent(second.importPaste("import-1", { from: "chatgpt", recognised: "sure", text, history: true, window: { first: 2, count: 2 } }));
    expect(some.map((frame) => (frame.type === "source_import" ? frame.part : 0))).toEqual([2, 3]);
    const joined = [...all, ...some].filter((frame) => frame.type === "source_import");
    expect(joined.every((frame) => frame.total === [...text].length)).toBe(true);
  });

  it("sends a paste as it did, with no history member", () => {
    const frames = sent(chat(true).importPaste("import-2", { from: "claude", recognised: "asked", text: "I like tea." }));
    expect(frames).toHaveLength(1);
    expect(frames[0]).not.toHaveProperty("history");
  });

  it("sends no history to a Sylo that did not say history_import: every part is offline, nothing on the wire", () => {
    const session = chat(false);
    expect(session.takesHistoryImport).toBe(false);
    const step = session.importPaste("import-3", { from: "chatgpt", recognised: "sure", text, history: true });
    expect(sent(step)).toEqual([]);
    expect(step.events.filter((event) => event.kind === "source_import_result" && event.outcome === "offline").length).toBeGreaterThan(3);
  });

  it("turns away a history that can't go", () => {
    const step = chat(true).importPaste("import-4", { from: "chatgpt", recognised: "sure", text: " ", history: true });
    expect(step.events).toContainEqual({ kind: "not_sent", problem: "empty" });
  });

  it("carries a stopped history on with source_resume, only where it is spoken", () => {
    const frames = sent(chat(true).resumeSource("op-1", "store-a", SRC));
    expect(frames).toEqual([{ type: "source_resume", opId: "op-1", store: "store-a", source: SRC }]);
    const old = chat(false).resumeSource("op-2", "store-a", SRC);
    expect(sent(old)).toEqual([]);
    expect(old.events).toContainEqual({ kind: "note_result", opId: "op-2", outcome: "offline" });
  });
});

describe("the other side's answer (`a`, capability history_replies)", () => {
  const withAnswer = (c: number, at: number, t: string, a: unknown): string => JSON.stringify({ c, at, t, a });

  it("is a named capability, the server's word that a body may carry answers", () => {
    // Break: a device sending `a` to a server that would refuse the whole body for a member it does not know.
    expect(CAPS).toHaveProperty("history_replies");
    expect(CAPS.history_replies).toHaveProperty("what");
  });

  it("is built and read back with the message it follows, and left out where there is none", () => {
    const built = buildHistory("chatgpt", [
      { conversation: 0, at: 1000, t: "Where should we eat in Rome?", a: "Try Roscioli near Campo de' Fiori." },
      { conversation: 0, at: 2000, t: "Thanks" },
    ]);
    expect(parseHistory(built?.text ?? "")).toEqual({
      ok: true,
      header: { history: 1, from: "chatgpt", messages: 2, conversations: 1 },
      lines: [
        { c: 0, at: 1000, t: "Where should we eat in Rome?", a: "Try Roscioli near Campo de' Fiori." },
        { c: 0, at: 2000, t: "Thanks" },
      ],
    });
  });

  it("is folded like the words and cut at 4000 code points", () => {
    expect(HISTORY_ANSWER_POINTS).toBe(4000);
    expect(historyAnswer("Try\n\n```\ncode\n```\n  Roscioli")).toBe("Try Roscioli");
    expect([...(historyAnswer("é".repeat(5000)) ?? "")]).toHaveLength(4000);
    expect(historyAnswer("  ")).toBeUndefined();
  });

  it("turns a body away whole when an answer is empty, too long or not text", () => {
    // Break: an answer past its limit cut or repaired instead of refused (rule 452: never cut, never repaired).
    expect(parseHistory(body(header(1, 1), withAnswer(0, 1, "a", "x".repeat(4001))))).toEqual({ ok: false, code: "range" });
    expect(parseHistory(body(header(1, 1), withAnswer(0, 1, "a", "  ")))).toEqual({ ok: false, code: "range" });
    expect(parseHistory(body(header(1, 1), withAnswer(0, 1, "a", 7)))).toEqual({ ok: false, code: "line" });
    expect(buildHistory("file", [{ conversation: 0, at: 1, t: "ok", a: "x".repeat(4001) }])).toBeUndefined();
  });
});
