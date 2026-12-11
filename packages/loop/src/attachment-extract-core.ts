// Shared parts of the attachment text extractor: the failure type, bounded inflation, strict decoding and the text accumulator.
// Everything here treats its input as hostile: sizes are enforced while data is produced, never trusted from a header.

export type FailureCode = "not_allowed_type" | "unreadable" | "no_text" | "too_complex" | "too_big";

export const ENTRY_INFLATED_MAX = 20 * 1024 * 1024;
export const TOTAL_INFLATED_MAX = 40 * 1024 * 1024;

/** Raised anywhere below and turned into a failure result at the top; never carries content. */
export class ExtractFail extends Error {
  readonly code: FailureCode;
  constructor(code: FailureCode) {
    super(code);
    this.code = code;
  }
}

/** Bytes still allowed to be inflated across everything one file asks for. */
export interface Budget {
  remaining: number;
}

export function newBudget(): Budget {
  return { remaining: TOTAL_INFLATED_MAX };
}

/** Takes `size` bytes of the budget for memory a step is about to hold, or ends the read: not only what inflates is charged, but what is copied or joined. */
export function charge(budget: Budget, size: number): void {
  if (size > budget.remaining) {
    throw new ExtractFail("too_complex");
  }
  budget.remaining -= size;
}

/** A byte buffer that grows as it is written, one typed array and no boxed numbers: a million bytes are a million bytes, not eight million. */
export class Bytes {
  #bytes = new Uint8Array(256);
  #length = 0;

  push(value: number): void {
    if (this.#length === this.#bytes.length) {
      const grown = new Uint8Array(this.#bytes.length * 2);
      grown.set(this.#bytes);
      this.#bytes = grown;
    }
    this.#bytes[this.#length++] = value;
  }

  get length(): number {
    return this.#length;
  }

  done(): Uint8Array {
    return this.#bytes.slice(0, this.#length);
  }
}

/** What a piece of work produced, before the output rules are applied. */
export interface Gathered {
  readonly text: string;
  readonly overflowed: boolean;
  readonly pages?: number;
}

interface StreamPair {
  readonly writable: { getWriter(): { write(chunk: Uint8Array): Promise<void>; close(): Promise<void> } };
  readonly readable: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } };
}

interface StrictDecoder {
  decode(input: Uint8Array): string;
}

// The package's platform declarations cover only what other code uses, so the two web APIs with options are typed here.
const platform = globalThis as unknown as {
  // biome-ignore lint/style/useNamingConvention: the platform's own constructor name.
  DecompressionStream: new (
    format: "deflate" | "deflate-raw",
  ) => StreamPair;
  // biome-ignore lint/style/useNamingConvention: the platform's own constructor name.
  TextDecoder: new (
    label: string,
    options: { fatal: boolean },
  ) => StrictDecoder;
};

/** Decodes strictly: undefined for bytes that are not valid in the label's encoding. */
export function decodeStrict(bytes: Uint8Array, label: "utf-8" | "utf-16le" | "utf-16be"): string | undefined {
  try {
    return new platform.TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function concat(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const FEED_SLICE = 4096;

async function feedSlices(
  data: Uint8Array,
  writer: { write(chunk: Uint8Array): Promise<void>; close(): Promise<void> },
  stopped: () => boolean,
): Promise<void> {
  try {
    for (let i = 0; i < data.length && !stopped(); i += FEED_SLICE) {
      await writer.write(data.subarray(i, i + FEED_SLICE));
    }
    if (!stopped()) {
      await writer.close();
    }
  } catch {
    // The reading side reports the failure.
  }
}

/**
 * Inflates through the platform decompressor, counting output as it arrives and cancelling at the cap. Input is fed in small slices so a
 * bomb cannot expand much beyond the cap before the reader sees it. `partial` keeps what came out before a corrupt or cut-off point.
 */
export async function inflate(data: Uint8Array, format: "deflate" | "deflate-raw", limit: number, budget: Budget, partial: boolean): Promise<Uint8Array> {
  const cap = Math.min(limit, budget.remaining);
  if (cap <= 0) {
    throw new ExtractFail("too_complex");
  }
  const stream = new platform.DecompressionStream(format);
  const reader = stream.readable.getReader();
  let stopped = false;
  const feed = feedSlices(data, stream.writable.getWriter(), () => stopped);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let broken = false;
  try {
    for (let next = await reader.read(); !next.done && next.value !== undefined; next = await reader.read()) {
      size += next.value.length;
      if (size > cap) {
        stopped = true;
        await reader.cancel().catch(() => undefined);
        throw new ExtractFail("too_complex");
      }
      chunks.push(next.value);
    }
  } catch (error) {
    if (error instanceof ExtractFail) {
      throw error;
    }
    broken = true;
  }
  stopped = true;
  await feed;
  if (broken && !partial) {
    throw new ExtractFail("unreadable");
  }
  budget.remaining -= size;
  return concat(chunks, size);
}

/** Windows-1252 for bytes 0x80 to 0x9F; unassigned bytes become a control that clean-up removes. */
// biome-ignore lint/security/noSecrets: a character table, not a secret.
const WINDOWS_1252_HIGH = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

export function latin1Char(byte: number): string {
  return byte >= 0x80 && byte <= 0x9f ? (WINDOWS_1252_HIGH[byte - 0x80] ?? "") : String.fromCharCode(byte);
}

/** The most characters an extractor accumulates before it stops reading (about ten times what is kept). */
const SINK_MAX = 1_000_000;

export interface Sink {
  add(piece: string): void;
  /** True once enough has been collected; loops should stop. */
  full(): boolean;
  /** The last character added, "\n" before anything was. */
  last(): string;
  text(): string;
}

export function newSink(): Sink {
  const parts: string[] = [];
  let size = 0;
  let last = "\n";
  return {
    add(piece) {
      if (piece.length === 0 || size >= SINK_MAX) {
        return;
      }
      parts.push(piece);
      size += piece.length;
      last = piece.charAt(piece.length - 1);
    },
    full: () => size >= SINK_MAX,
    last: () => last,
    text: () => parts.join(""),
  };
}

export function gathered(sink: Sink, pages?: number): Gathered {
  const base = { text: sink.text(), overflowed: sink.full() };
  return pages === undefined ? base : { ...base, pages };
}

/** A space unless the text already ends in whitespace. */
export function softSpace(sink: Sink): void {
  const last = sink.last();
  if (last !== " " && last !== "\n" && last !== "\t") {
    sink.add(" ");
  }
}
