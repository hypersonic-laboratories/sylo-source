import { describe, expect, test } from "vitest";

import { parseEvent, type SseEvent, SseParser } from "./sse";

const enc = new TextEncoder();

function parseWhole(text: string): SseEvent[] {
  const p = new SseParser();
  return [...p.push(enc.encode(text)), ...p.end()];
}

/** Cut `bytes` at random places (including mid-character) and feed the pieces in order. */
function parseCut(bytes: Uint8Array, rand: () => number): SseEvent[] {
  const p = new SseParser();
  const out: SseEvent[] = [];
  let i = 0;
  while (i < bytes.length) {
    const n = 1 + Math.floor(rand() * 9);
    out.push(...p.push(bytes.slice(i, i + n)));
    i += n;
  }
  out.push(...p.end());
  return out;
}

// a small deterministic PRNG so a failure reproduces
function mulberry(seed: number) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const events = [
  { type: "turn.started", turnId: "t1", trigger: "message", seq: 0 },
  { type: "step.started", turnId: "t1", stepId: "s1", label: "Searching the web for Lisbon weather", kind: "search", seq: 1 },
  { type: "text.delta", turnId: "t1", text: "Sunny in Lisboa, 24° — “perfeito” ☀️ 日本語 😀", seq: 2 },
  { type: "turn.completed", turnId: "t1", seq: 3 },
];

describe("SseParser", () => {
  test("one event per blank line", () => {
    expect(parseWhole('data: {"a":1}\n\ndata: {"b":2}\n\n').map((e) => e.data)).toEqual(['{"a":1}', '{"b":2}']);
  });

  test("joins multi-line data with a newline", () => {
    expect(parseWhole("data: one\ndata: two\n\n")).toEqual([{ data: "one\ntwo", event: undefined, id: undefined }]);
  });

  test("ignores comments and unknown fields, keeps event and id", () => {
    const out = parseWhole(": keep-alive\nretry: 100\nevent: tick\nid: 7\ndata: x\n\n");
    expect(out).toEqual([{ data: "x", event: "tick", id: "7" }]);
  });

  test("handles CRLF and lone CR line endings", () => {
    expect(parseWhole("data: a\r\n\r\ndata: b\r\rdata: c\n\n").map((e) => e.data)).toEqual(["a", "b", "c"]);
  });

  test("a CR and LF split across chunks is one line ending", () => {
    const p = new SseParser();
    const out = [...p.push("data: a\r"), ...p.push("\n"), ...p.push("\r"), ...p.push("\ndata: b\n\n")];
    expect(out.map((e) => e.data)).toEqual(["a", "b"]);
  });

  test("a field without a space after the colon", () => {
    expect(parseWhole('data:{"a":1}\n\n').map((e) => e.data)).toEqual(['{"a":1}']);
  });

  test("an event with no data is not dispatched", () => {
    expect(parseWhole("event: ping\n\n")).toEqual([]);
  });

  test("a final event without its blank line still arrives at end()", () => {
    expect(parseWhole("data: last").map((e) => e.data)).toEqual(["last"]);
  });

  test("a UTF-8 character split across chunks survives", () => {
    const bytes = enc.encode("data: 😀\n\n");
    const p = new SseParser();
    const out = [...p.push(bytes.slice(0, 8)), ...p.push(bytes.slice(8)), ...p.end()];
    expect(out.map((e) => e.data)).toEqual(["😀"]);
  });

  test("the same events come out at 500 random chunk boundaries", () => {
    const wire = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const bytes = enc.encode(wire);
    const expected = events.map((e) => JSON.stringify(e));
    for (let seed = 1; seed <= 500; seed++) {
      const got = parseCut(bytes, mulberry(seed)).map((e) => e.data);
      expect(got).toEqual(expected);
    }
  });

  test("random boundaries over CRLF framing with multi-line data and comments", () => {
    const wire = ": hi\r\n" + events.map((e) => `event: m\r\ndata: ${JSON.stringify(e).slice(0, 20)}\r\ndata: ${JSON.stringify(e).slice(20)}\r\n\r\n`).join("");
    const bytes = enc.encode(wire);
    const expected = events.map((e) => `${JSON.stringify(e).slice(0, 20)}\n${JSON.stringify(e).slice(20)}`);
    for (let seed = 1; seed <= 300; seed++) {
      expect(parseCut(bytes, mulberry(seed)).map((e) => e.data)).toEqual(expected);
    }
  });
});

describe("parseEvent", () => {
  test("an event is returned as is", () => {
    expect(parseEvent('{"type":"text.delta","turnId":"t","text":"hi"}')).toEqual({ type: "text.delta", turnId: "t", text: "hi" });
  });
  test("a keep-alive, a cut line or a non-event is skipped", () => {
    expect(parseEvent("")).toBeNull();
    expect(parseEvent('{"type":"text.del')).toBeNull();
    expect(parseEvent("42")).toBeNull();
    expect(parseEvent('{"no":"type"}')).toBeNull();
  });
});
