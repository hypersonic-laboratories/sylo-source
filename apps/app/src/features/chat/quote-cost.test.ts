/**
 * What a quoted row costs the chat on each of its writes. Every row that shows a quote asks whose words it answers inside its store selector, and a
 * selector runs on every write of the chat (a streamed word included): the rows above it keep their objects from one write to the next, so their
 * words are read once, not once a write.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const parses = vi.hoisted(() => ({ n: 0 }));
vi.mock("../../fx/markdown", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../fx/markdown")>();
  return {
    ...real,
    plainWords: (...args: Parameters<typeof real.plainWords>) => {
      parses.n += 1;
      return real.plainWords(...args);
    },
  };
});

import { setLocale } from "@/i18n";
import { whoseQuoteBefore, wordlessQuote } from "./reply";

const answer = (n: number) =>
  `Here is **what I found** about item ${n}: the [booking](https://example.com/${n}) is at 9:41.\n\n- one ${n}\n- two\n\nAnd a closing line for reply ${n}.`;

/** A chat of `n` rows, yours and your Sylo's in turn, then a reply of your Sylo's that quotes an email no row holds, then the reply being written. */
function chat(n: number) {
  const rows: { kind: string; id: string; text: string }[] = [];
  for (let i = 0; i < n; i++) rows.push(i % 2 ? { kind: "assistant", id: `a${i}`, text: answer(i) } : { kind: "user", id: `u${i}`, text: `question ${i}` });
  rows.push({ kind: "assistant", id: "q", text: "> From: Jo\n> The invoice is attached\n\nThat email asks you to pay." });
  return rows;
}
const QUOTE = "From: Jo\nThe invoice is attached";

beforeEach(() => {
  parses.n = 0;
});

describe("a quoted row on each write of the chat", () => {
  // breaks when the walk parses every row above it again on each write instead of reading each row's words once
  it("reads no row's words again when only the reply being written changed, in a chat of 1,000 rows and a quote that matches none", () => {
    const rows = chat(1000);
    expect(whoseQuoteBefore(QUOTE, [...rows, { kind: "assistant", id: "w", text: "I am wri" }], "q")).toBeNull();
    parses.n = 0;
    // the next write: the same row objects, the reply being written grown
    expect(whoseQuoteBefore(QUOTE, [...rows, { kind: "assistant", id: "w", text: "I am writing" }], "q")).toBeNull();
    expect(parses.n).toBe(0);
  });
});

describe("a quoted row after the language changes", () => {
  // breaks when a row's words are kept from the last language: a voice message kept "Voice message" after a switch to Spanish, so a reply quoting
  // "Mensaje de voz" found nobody's words
  it("matches a message with no words of its own by its label in the language now on screen", () => {
    const rows = [
      { kind: "user", id: "a", text: "", voice: { ms: 4000 } },
      { kind: "assistant", id: "b", text: "Got it." },
      { kind: "user", id: "c", text: "> quoted\n\nthat one" },
    ];
    expect(whoseQuoteBefore("Voice message", rows, "c")).toBe("you");
    setLocale("es");
    try {
      expect(wordlessQuote({ voice: { ms: 4000 } })).toBe("Mensaje de voz");
      expect(whoseQuoteBefore("Mensaje de voz", rows, "c")).toBe("you");
    } finally {
      setLocale("en");
    }
  });
});
