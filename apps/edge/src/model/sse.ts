/** The response body broke the server-sent events format or a size cap. */
export class StreamFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StreamFormatError";
  }
}

// One event carries one chunk of a reply: a few hundred bytes, or a long tool call's arguments at most.
const MAX_EVENT_CHARS = 1_000_000;

/** Splits server-sent events text into the `data` of each event. Comments (OpenRouter's keep-alives) and other fields are skipped. */
export class SseParser {
  #buffer = "";
  #data: string[] = [];
  #size = 0;

  /** Feeds decoded text and returns the data of every event it completed; `final` flushes what's left at the end of the body. */
  feed(text: string, final: boolean): string[] {
    this.#buffer += text;
    // A trailing CR may be the first half of a CRLF split across chunks.
    const cut = !final && this.#buffer.endsWith("\r") ? this.#buffer.length - 1 : this.#buffer.length;
    const lines = this.#buffer.slice(0, cut).split(/\r\n|\r|\n/);
    const rest = final ? "" : (lines.pop() ?? "");
    this.#buffer = rest + this.#buffer.slice(cut);
    if (this.#buffer.length > MAX_EVENT_CHARS) {
      throw new StreamFormatError("an event line is too long");
    }
    const events: string[] = [];
    for (const line of lines) {
      const event = this.#line(line);
      if (event !== undefined) {
        events.push(event);
      }
    }
    const pending = final ? this.#dispatch() : undefined;
    return pending === undefined ? events : [...events, pending];
  }

  #line(line: string): string | undefined {
    if (line === "") {
      return this.#dispatch();
    }
    if (line.startsWith(":")) {
      return undefined;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    if (field !== "data") {
      return undefined;
    }
    const value = colon === -1 ? "" : line.slice(colon + (line[colon + 1] === " " ? 2 : 1));
    this.#size += value.length;
    if (this.#size > MAX_EVENT_CHARS) {
      throw new StreamFormatError("an event is too large");
    }
    this.#data.push(value);
    return undefined;
  }

  #dispatch(): string | undefined {
    if (this.#data.length === 0) {
      return undefined;
    }
    const event = this.#data.join("\n");
    this.#data = [];
    this.#size = 0;
    return event;
  }
}

/** Reads at most `maxChars` of a body as text and cancels the rest; an error body is read for its message only. */
export async function readText(body: ReadableStream<Uint8Array> | null, signal: AbortSignal, maxChars: number): Promise<string> {
  if (body === null) {
    return "";
  }
  const reader = body.getReader();
  const cancel = (): void => {
    reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let out = "";
  try {
    while (out.length < maxChars) {
      const chunk = await reader.read();
      if (chunk.done) {
        return out + decoder.decode();
      }
      out += decoder.decode(chunk.value, { stream: true });
    }
    await reader.cancel();
    return out.slice(0, maxChars);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

/** Yields each event's data from a response body. An abort cancels the body, so a stalled read ends at once, and then throws the reason. */
export async function* readEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader();
  const cancel = (): void => {
    reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let finished = false;
  try {
    while (!finished) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      finished = chunk.done;
      const text = chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      yield* parser.feed(text, finished);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!finished) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}
