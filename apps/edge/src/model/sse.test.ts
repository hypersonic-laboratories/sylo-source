import { describe, expect, it } from "vitest";
import { readEvents, SseParser, StreamFormatError } from "./sse.ts";

function feedInPieces(text: string, size: number): string[] {
  const parser = new SseParser();
  const events: string[] = [];
  for (let at = 0; at < text.length; at += size) {
    events.push(...parser.feed(text.slice(at, at + size), false));
  }
  events.push(...parser.feed("", true));
  return events;
}

describe("server-sent events", () => {
  const text = ': OPENROUTER PROCESSING\r\n\r\ndata: {"a":1}\r\n\r\nevent: x\nid: 7\ndata: first\ndata:second\n\n:comment\n\ndata: [DONE]\n\ndata: tail';

  it("yields each event's data, whatever the line ends and however the text is split", () => {
    for (const size of [1, 2, 3, 7, 64, text.length]) {
      expect(feedInPieces(text, size)).toEqual(['{"a":1}', "first\nsecond", "[DONE]", "tail"]);
    }
  });

  it("refuses an event over the size cap", () => {
    const parser = new SseParser();
    expect(() => parser.feed(`data: ${"x".repeat(1_000_001)}`, false)).toThrow(StreamFormatError);
  });

  it("ends a stalled body when the signal aborts, and cancels it", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: one\n\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const stop = new AbortController();
    const seen: string[] = [];
    const reading = (async () => {
      for await (const data of readEvents(body, stop.signal)) {
        seen.push(data);
        stop.abort(new Error("stop"));
      }
    })();
    await expect(reading).rejects.toThrow("stop");
    expect(seen).toEqual(["one"]);
    expect(cancelled).toBe(true);
  });
});
