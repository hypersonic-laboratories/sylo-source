// An import's status on the wire (client protocol, capability `import_status`; change `import_status`): the schema and its coherence, what a connection that did not
// say the capability is sent, and a held list's ask that never throws into a screen.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame, rereadOwn } from "./codec.ts";
import {
  type ImportStatus,
  importStatusPhases,
  importStatusSchema,
  type ListedSource,
  PROTOCOL_MINOR,
  type ServerFrame,
  sourceFrameSchema,
  sourceViewFrameSchema,
} from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 9, 12, 0, 0);
const ONE = "AAECAwQFBgcICQoLDA0ODw";
const TWO = "AAECAwQFBgcICQoLDA0OEA";
const SPEAKS = { minor: PROTOCOL_MINOR, caps: new Set(["import_forgotten", "import_status"]) };
const SILENT = { minor: PROTOCOL_MINOR, caps: new Set<string>() };

// An older server's status still carries page members: the schema parses them, a server of today never sends them.
const brought: ImportStatus = {
  phase: "brought",
  title: "Imported your ChatGPT history",
  line: "23 new facts",
  detail: "15 of these 23 messages you brought in on Nov 9 were not read again.",
  counts: { facts: 23, again: 2, pagesNew: 4, pagesUpdated: 1, messages: 31, read: 31, fresh: 16, known: 15, knownGone: 0 },
  reading: { began: AT - 36_000, ended: AT },
};
const forgotten: ImportStatus = {
  phase: "forgotten",
  title: "Imported your ChatGPT history",
  line: "Forgotten. Nothing from it is kept.",
  later: "Forgotten later",
  quiet: true,
  reading: { began: AT - 36_000, ended: AT },
};
const stopped: ImportStatus = {
  phase: "stopped",
  title: "Imported part of your history",
  line: "Stopped after 8 of 31 new messages",
  carryOn: true,
  reading: { began: AT },
};

const importSource = (more: Partial<ListedSource> = {}): ListedSource => ({
  source: ONE,
  kind: "import",
  at: AT,
  version: 3,
  state: "kept",
  facts: 23,
  from: "chatgpt",
  recognised: "sure",
  ...more,
});
const sourceFrame = (status: ImportStatus | undefined, more: Partial<ListedSource> = {}): ServerFrame => ({
  type: "source",
  ...importSource(more),
  ...(status === undefined ? {} : { status }),
});
const endMessage: ServerFrame = { type: "message", seq: 9, at: AT, from: "sylo", text: "All done!", messageId: "import-ended-import-x", source: ONE };
const page: ServerFrame = {
  type: "messages_page",
  requestId: "r-1",
  messages: [
    { seq: 8, at: AT, from: "sylo", text: "Hello", messageId: "m-8" },
    { seq: 9, at: AT, from: "sylo", text: "All done!", messageId: "import-ended-import-x", source: ONE },
  ],
  found: true,
  moreBefore: false,
  moreAfter: false,
};

describe("an import's status frame (P1-W1)", () => {
  it("round-trips every phase, with its words, counts and span", () => {
    for (const phase of importStatusPhases) {
      const status: ImportStatus = { phase, title: "Imported your ChatGPT history" };
      expect(importStatusSchema.safeParse(status).success, phase).toBe(true);
    }
    for (const status of [brought, forgotten, stopped]) {
      const frame = sourceFrame(status, status === forgotten ? { state: "forgotten", deletedAt: AT, facts: 0 } : {});
      expect(decodeServerFrame(encodeServerFrame(frame, SPEAKS))).toEqual({ ok: true, frame });
      expect(rereadOwn(frame)).toEqual({ ok: true, frame });
    }
    const view: ServerFrame = { type: "source_view", requestId: "r-1", store: "store-a", source: importSource({ status: brought }) };
    expect(decodeServerFrame(encodeServerFrame(view, SPEAKS))).toEqual({ ok: true, frame: view });
    const list: ServerFrame = { type: "sources_page", requestId: "r-2", store: "store-a", sources: [importSource({ status: brought })], more: false };
    expect(decodeServerFrame(encodeServerFrame(list, SPEAKS))).toEqual({ ok: true, frame: list });
  });

  it("refuses later without forgotten, carryOn without stopped, counts with quiet and an end before the beginning", () => {
    const base = { title: "Imported your ChatGPT history" };
    const refused: unknown[] = [
      { ...base, phase: "brought", later: "Forgotten later" },
      { ...base, phase: "brought", carryOn: true },
      { ...base, phase: "reading", carryOn: true },
      { ...base, phase: "forgetting", quiet: true, counts: { facts: 0 } },
      { ...base, phase: "forgotten", quiet: true, counts: { facts: 0 } },
      { ...base, phase: "brought", quiet: true },
      { ...base, phase: "brought", reading: { began: AT, ended: AT - 1 } },
      { ...base, phase: "nobody" },
      { ...base, phase: "brought", extra: 1 },
      { ...base, phase: "brought", counts: { facts: -1 } },
      { ...base, phase: "brought", counts: { facts: 4_000_001 } },
      { ...base, phase: "brought", line: "two\nlines" },
      { phase: "brought" },
    ];
    for (const status of refused) {
      expect(importStatusSchema.safeParse(status).success, JSON.stringify(status)).toBe(false);
    }
    for (const status of [
      { ...base, phase: "forgotten", later: "Forgotten later", quiet: true },
      { ...base, phase: "stopped", carryOn: true },
      { ...base, phase: "brought", reading: { began: AT, ended: AT } },
    ]) {
      expect(importStatusSchema.safeParse(status).success, JSON.stringify(status)).toBe(true);
    }
  });

  it("is an import's alone", () => {
    expect(sourceFrameSchema.safeParse(sourceFrame(brought)).success).toBe(true);
    expect(sourceFrameSchema.safeParse({ ...sourceFrame(brought), kind: "message", from: undefined, recognised: undefined }).success).toBe(false);
    const note = { type: "source", source: TWO, kind: "message", at: AT, version: 1, state: "kept", facts: 1, status: brought };
    expect(sourceFrameSchema.safeParse(note).success).toBe(false);
    expect(sourceViewFrameSchema.safeParse({ type: "source_view", requestId: "r", store: "s", source: note }).success).toBe(false);
  });

  it("names the source an import's end message ends, on Sylo's message and in a messages page", () => {
    expect(decodeServerFrame(encodeServerFrame(endMessage, SPEAKS))).toEqual({ ok: true, frame: endMessage });
    expect(decodeServerFrame(encodeServerFrame(page, SPEAKS))).toEqual({ ok: true, frame: page });
    expect(decodeServerFrame(JSON.stringify({ ...endMessage, source: "x".repeat(23) })).ok).toBe(false);
  });
});

describe("a connection that did not say import_status (P1-W2)", () => {
  it("is sent the status and the message source lowered away, and every lowered frame parses", () => {
    const frames: ServerFrame[] = [
      sourceFrame(brought),
      { type: "source_view", requestId: "r-1", store: "store-a", source: importSource({ status: brought }) },
      {
        type: "sources_page",
        requestId: "r-2",
        store: "store-a",
        sources: [importSource({ status: brought }), importSource({ source: TWO, at: AT - 1 })],
        more: false,
      },
      endMessage,
      page,
    ];
    for (const frame of frames) {
      const wire = encodeServerFrame(frame, SILENT);
      expect(wire, "no status on the wire").not.toContain('"status"');
      expect(wire, "no source on a message").not.toMatch(/"from":"sylo".*"source"/u);
      const decoded = decodeServerFrame(wire);
      expect(decoded.ok, JSON.stringify(decoded)).toBe(true);
      if (decoded.ok) {
        expect(decoded.frame).not.toEqual(frame);
        expect(JSON.stringify(decoded.frame)).not.toContain("Imported your ChatGPT history");
      }
      expect(encodeServerFrame(frame, SPEAKS)).toContain(frame.type === "message" || frame.type === "messages_page" ? '"source"' : '"status"');
    }
    expect(decodeServerFrame(encodeServerFrame(endMessage, SILENT))).toEqual({ ok: true, frame: { ...endMessage, source: undefined } });
  });

  it("changes nothing else: a person's message keeps its import source, a source without a status is left alone", () => {
    const person: ServerFrame = { type: "message", seq: 3, at: AT, from: "person", text: "pasted", clientMessageId: "c-1", kind: "import", source: ONE };
    expect(encodeServerFrame(person, SILENT)).toBe(encodeServerFrame(person, SPEAKS));
    const plain = sourceFrame(undefined);
    expect(encodeServerFrame(plain, SILENT)).toBe(encodeServerFrame(plain, SPEAKS));
  });
});

describe("a held list's ask never throws into a screen (P1-W3)", () => {
  function opened(): ChatSession {
    let next = 0;
    const chat = new ChatSession({
      afterSeq: 0,
      now: () => AT,
      newId: () => {
        next += 1;
        return `id-${next}`;
      },
    });
    chat.connected();
    chat.received(encodeServerFrame({ type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 0, serverMinor: PROTOCOL_MINOR }));
    chat.received(encodeServerFrame({ type: "presence", state: "idle", since: AT }));
    chat.received(encodeServerFrame({ type: "sources", store: "store-a", count: 0, changed: 1 }));
    chat.received(encodeServerFrame({ type: "pong" }));
    return chat;
  }
  const told = (step: Step) => step.events.filter((event) => event.kind === "source_view");

  it("tells a source id of the wrong shape as refused, and sends nothing", () => {
    const chat = opened();
    const step = chat.getSource("read-1", "i".repeat(23), "store-a");
    expect(step.frames.filter((wire) => wire.includes("source_get"))).toEqual([]);
    expect(told(step)).toEqual([{ kind: "source_view", requestId: "read-1", outcome: "refused", code: "malformed" }]);
    // a source id of 23 characters, the shape a resumed run's id has
    expect(() => chat.getSource("read-2", "x".repeat(23), "store-a")).not.toThrow();
  });

  it("still sends a source id of the right shape", () => {
    const chat = opened();
    const step = chat.getSource("read-1", ONE, "store-a");
    expect(step.frames.some((wire) => wire.includes("source_get"))).toBe(true);
    expect(told(step)).toEqual([]);
  });
});
