// The tape's JavaScript side, in whichever runtime imports this: the copies it makes of text are wiped once used, and a tape past its limit
// stops while it is written.

import { describe, expect, test } from "vitest";
import { decodeUtf8, readTape, TapeTooLong, type TapeValue, withTape } from "../../ts/tape.ts";

/** Runs `run` with `TextEncoder.prototype.encode` and `TextDecoder.prototype.decode` watched: what each encoding gave, and each decoding took. */
function watchingText(run: () => void): { encoded: Uint8Array[]; decoded: Uint8Array[] } {
  const encode = TextEncoder.prototype.encode;
  const decode = TextDecoder.prototype.decode;
  const encoded: Uint8Array[] = [];
  const decoded: Uint8Array[] = [];
  TextEncoder.prototype.encode = function (this: TextEncoder, ...args: Parameters<TextEncoder["encode"]>) {
    const output = encode.apply(this, args);
    encoded.push(output);
    return output;
  };
  TextDecoder.prototype.decode = function (this: TextDecoder, ...args: Parameters<TextDecoder["decode"]>) {
    if (args[0] instanceof Uint8Array) {
      decoded.push(args[0]);
    }
    return decode.apply(this, args);
  };
  try {
    run();
  } finally {
    TextEncoder.prototype.encode = encode;
    TextDecoder.prototype.decode = decode;
  }
  return { encoded, decoded };
}

function tapeOf(value: TapeValue): Uint8Array {
  return withTape(value, 1 << 20, (tape) => tape.slice());
}

export function defineTapeTests(runtime: string): void {
  describe(`the tape's JavaScript side, in ${runtime}`, () => {
    test("the UTF-8 copies of the text a tape carries, recovery words among them, are wiped once written and once read", () => {
      const words = "abandon ability able about above absent absorb abstract absurd abuse access accident";
      const call: TapeValue = ["dev.recover", { words, wrap: new Uint8Array(4) }];
      const written = watchingText(() => {
        tapeOf(call);
      });
      expect(written.encoded.some((bytes) => bytes.length === words.length)).toBe(true);
      expect(written.encoded.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);

      const tape = tapeOf(call);
      let back: TapeValue = null;
      const read = watchingText(() => {
        back = readTape(tape);
      });
      expect(back).toEqual(call);
      expect(read.decoded.some((bytes) => bytes.length === words.length)).toBe(true);
      expect(read.decoded.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
    });

    test("a tape is zero-filled once its call is done, or has thrown: it held what the caller passed in", () => {
      const secret = new Uint8Array(64).fill(0xa5);
      const tapes: Uint8Array[] = [];
      const held = withTape(["service_key.import", { secret }], 1 << 20, (tape) => {
        tapes.push(tape);
        return tape.some((byte) => byte === 0xa5);
      });
      expect(() =>
        withTape(["service_key.import", { secret }], 1 << 20, (tape) => {
          tapes.push(tape);
          throw new Error("the call failed");
        }),
      ).toThrow("the call failed");
      expect(held).toBe(true);
      expect(tapes).toHaveLength(2);
      expect(tapes.every((tape) => tape.length > 0 && tape.every((byte) => byte === 0))).toBe(true);
    });

    test("a tape's buffer, once a longer tape outgrows it, is zero-filled: what it held isn't left behind in the old one", () => {
      const secret = new Uint8Array(128).fill(0xa5);
      const filler = new Uint8Array(4096);
      const outgrown: Uint8Array[] = [];
      const set = Uint8Array.prototype.set;
      // Growing copies the old buffer into the new one: each source that is neither argument is a buffer the tape outgrew.
      Uint8Array.prototype.set = function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
        if (source instanceof Uint8Array && source.buffer !== secret.buffer && source.buffer !== filler.buffer) {
          outgrown.push(new Uint8Array(source.buffer));
        }
        set.call(this, source, offset);
      };
      try {
        withTape(["service_key.import", { secret, filler }], 1 << 20, () => undefined);
      } finally {
        Uint8Array.prototype.set = set;
      }
      expect(outgrown.length).toBeGreaterThan(0);
      expect(outgrown.every((buffer) => buffer.every((byte) => byte === 0))).toBe(true);
    });

    test("an array's items are counted as written: an iterator giving fewer than its length can't make the count disagree", () => {
      const items = Object.defineProperty([1, 2, 3], Symbol.iterator, {
        *value() {
          yield 1;
        },
      });
      expect(readTape(tapeOf(["x", { items }]))).toEqual(["x", { items: [1] }]);
    });

    test("a tape past its limit stops while it is written, before any of it reaches the call", () => {
      let used = false;
      const write = () =>
        withTape(["dev.seal", { plaintext: new Uint8Array(200) }], 100, () => {
          used = true;
        });
      expect(write).toThrow(TapeTooLong);
      expect(used).toBe(false);
      expect(withTape(["dev.seal", { plaintext: new Uint8Array(50) }], 100, (tape) => tape.length)).toBeLessThanOrEqual(100);
    });

    test("the decoder for runtimes without TextDecoder (Hermes) reads and refuses what a fatal TextDecoder does", () => {
      // biome-ignore lint/style/useNamingConvention: TextDecoder's own option name.
      const fatal = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      const either = (decode: (bytes: Uint8Array) => string) => (bytes: Uint8Array) => {
        try {
          return decode(bytes);
        } catch (error) {
          return error instanceof TypeError ? "refused" : "threw something else";
        }
      };
      const [theirs, ours] = [either((bytes) => fatal.decode(bytes)), either(decodeUtf8)];
      const samples = ["", "a", "é", "€", "🦔", "﻿bom", "x﻿", "￿", "\u{10ffff}", "abandon ability", "\u0000"];
      const long = Array.from({ length: 9000 }, (_, index) => String.fromCodePoint((index * 7919) % 0xd800, 0x1_0000 + index)).join("");
      for (const sample of [...samples, long]) {
        const bytes = new TextEncoder().encode(sample);
        expect(ours(bytes)).toBe(theirs(bytes));
      }
      const broken = [[0x80], [0xc0, 0x80], [0xc1, 0xbf], [0xc2], [0xe0, 0x80, 0x80], [0xe0, 0xa0], [0xed, 0xa0, 0x80], [0xef, 0xbb]];
      broken.push([0xf0, 0x80, 0x80, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xff], [0x61, 0xc3, 0x28]);
      for (const bytes of broken) {
        expect([ours(new Uint8Array(bytes)), theirs(new Uint8Array(bytes))], bytes.join(" ")).toEqual(["refused", "refused"]);
      }
      for (let lead = 0; lead < 256; lead += 1) {
        for (const tail of [[], [0x80], [0xbf, 0x80], [0x90, 0x80, 0x80], [0x41]]) {
          const bytes = new Uint8Array([lead, ...tail]);
          expect(ours(bytes), bytes.join(" ")).toBe(theirs(bytes));
        }
      }
    });
  });
}
