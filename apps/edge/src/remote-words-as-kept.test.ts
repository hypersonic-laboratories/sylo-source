// A text file goes to the computer as the words it was read as, with its own last line break back: reading drops it, which ran the file's last word into the person's words and made
// the file's size one byte short.
import { describe, expect, it } from "vitest";
import { wordsAsKept } from "./remote.ts";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("wordsAsKept", () => {
  it("gives the file's own end back when that is all the reading took off", () => {
    const raw = "The secret fruit word in this file is: banana-4412\n";
    const out = wordsAsKept(raw.trimEnd(), bytes(raw));
    expect(out).toBe(raw);
    expect(bytes(out).length).toBe(51);
  });

  it("leaves a file the reading changed in any other way as it was read", () => {
    expect(wordsAsKept("a\nb", bytes("a   \n\n\n\nb\n"))).toBe("a\nb");
    expect(wordsAsKept("ab", bytes("a\u0007b\n"))).toBe("ab");
  });

  it("leaves words alone when the file has no end to give back, or is not text", () => {
    expect(wordsAsKept("abc", bytes("abc"))).toBe("abc");
    expect(wordsAsKept("abc", Uint8Array.from([0xff, 0xfe, 0x61]))).toBe("abc");
  });
});
