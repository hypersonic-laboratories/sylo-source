/**
 * Server-sent events, parsed from a byte stream. Chunks arrive wherever the network cuts them: in
 * the middle of a line, between the `\r` and `\n` of a line ending, in the middle of a UTF-8
 * character. The parser holds what it cannot finish and yields only whole events.
 *
 *   const p = new SseParser();
 *   for await (const chunk of body) for (const ev of p.push(chunk)) handle(ev);
 *   for (const ev of p.end()) handle(ev);
 *
 * The API sends one JSON event per `data:` field; a field split over several `data:` lines joins
 * with `\n`, as the SSE spec says. Comments (`:` lines) and unknown fields are ignored.
 */
import type { LiveEvent } from "./types";

export type SseEvent = { event?: string; data: string; id?: string };

export class SseParser {
  private buffer = "";
  private data: string[] = [];
  private event: string | undefined;
  private id: string | undefined;
  private readonly decoder = new TextDecoder();
  /** A `\r` that ended the last chunk: a following `\n` is the same line ending. */
  private heldCR = false;

  /** Feed a chunk (bytes or text); returns the events it completed. */
  push(chunk: Uint8Array | string): SseEvent[] {
    let text = typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    if (this.heldCR && text.length) {
      this.heldCR = false;
      if (text.startsWith("\n")) text = text.slice(1);
    }
    this.buffer += text;
    return this.drain(false);
  }

  /** The stream ended: a last line without its newline still counts, and so does an event without its blank line. */
  end(): SseEvent[] {
    const rest = this.decoder.decode();
    if (rest) this.buffer += rest;
    const out = this.drain(true);
    // a stream that ends without its blank line still delivered that event (a cut one fails to parse, and is skipped)
    if (this.data.length) out.push({ data: this.data.join("\n"), event: this.event, id: this.id });
    this.data = [];
    this.event = undefined;
    return out;
  }

  private drain(final: boolean): SseEvent[] {
    const out: SseEvent[] = [];
    let start = 0;
    const b = this.buffer;
    for (let i = 0; i < b.length; i++) {
      const c = b.charCodeAt(i);
      if (c !== 10 && c !== 13) continue;
      if (c === 13) {
        if (i + 1 < b.length) {
          if (b.charCodeAt(i + 1) === 10) {
            this.line(b.slice(start, i), out);
            i++;
            start = i + 1;
            continue;
          }
        } else if (!final) {
          // a \r at the very end: the \n may be the next chunk's first byte
          this.line(b.slice(start, i), out);
          this.heldCR = true;
          start = i + 1;
          continue;
        }
      }
      this.line(b.slice(start, i), out);
      start = i + 1;
    }
    this.buffer = b.slice(start);
    if (final && this.buffer) {
      this.line(this.buffer, out);
      this.buffer = "";
    }
    return out;
  }

  private line(line: string, out: SseEvent[]) {
    if (line === "") {
      if (this.data.length) out.push({ data: this.data.join("\n"), event: this.event, id: this.id });
      this.data = [];
      this.event = undefined;
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.data.push(value);
    else if (field === "event") this.event = value;
    else if (field === "id") this.id = value;
  }
}

/** One `data:` payload as an event; anything that is not an event (a keep-alive, a cut line) is skipped. */
export function parseEvent(data: string): LiveEvent | null {
  try {
    const v = JSON.parse(data) as unknown;
    return v && typeof v === "object" && typeof (v as { type?: unknown }).type === "string" ? (v as LiveEvent) : null;
  } catch {
    return null;
  }
}
