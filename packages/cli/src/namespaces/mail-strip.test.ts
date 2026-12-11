// The strip's readings past the spec's cases (packages/vectors runs those): how codes are cut out of a text, and what goes with a link.
import { describe, expect, test } from "vitest";
import { codesIn, isCodeMessage, linksIn, stripMail, wordsOf } from "./mail-strip.ts";

describe("wordsOf", () => {
  test("splits case changes and digits from letters, without accents, in lowercase", () => {
    expect(wordsOf("OTPCode resetPassword 2FA Código")).toEqual(["otp", "code", "reset", "password", "2", "fa", "codigo"]);
  });
});

describe("isCodeMessage", () => {
  test("takes a code word from the subject or the text, a phrase only in a row", () => {
    expect(isCodeMessage("Your one-time link", "")).toBe(true);
    expect(isCodeMessage("Hello", "Turn on 2FA today")).toBe(true);
    expect(isCodeMessage("One more time", "Your login and password changed")).toBe(false);
  });
});

describe("codesIn", () => {
  test("gives each code's place and its characters without spaces or hyphens", () => {
    expect(codesIn("a 482 913, b 48-29-13 c A1B2C3")).toEqual([
      { start: 2, end: 9, code: "482913" },
      { start: 13, end: 21, code: "482913" },
      { start: 24, end: 30, code: "A1B2C3" },
    ]);
  });

  test("ends a run at a group that touches a letter, so the code before it is still one", () => {
    expect(codesIn("Code 482913 2fa").map((found) => found.code)).toEqual(["482913"]);
  });

  test("joins groups only by one space or one hyphen", () => {
    expect(codesIn("482  913, 482\t913, 482--913, 482_913")).toEqual([]);
  });

  test("joins groups by a space of any kind and by a Unicode dash, as HTML mail writes them", () => {
    for (const joiner of ["\u00a0", "\u2009", "\u202f", "\u3000", "\u2010", "\u2011", "\u2013", "\u2014", "\u2212"]) {
      expect(codesIn(`Code: 482${joiner}913.`)).toEqual([{ start: 6, end: 13, code: "482913" }]);
      expect(codesIn(`Code: 48${joiner}29${joiner}13.`).map((found) => found.code)).toEqual(["482913"]);
    }
  });

  test("takes a code a short number follows, without the number", () => {
    expect(codesIn("Code 482913 10 minutes")).toEqual([{ start: 5, end: 11, code: "482913" }]);
    expect(codesIn("Code 482\u00a0913 5").map((found) => found.code)).toEqual(["482913"]);
    // biome-ignore lint/security/noSecrets: a made-up code beside a short number, read as high entropy for its escape.
    expect(codesIn("Code 482913\u00a010").map((found) => found.code)).toEqual(["482913"]);
  });

  test("still takes no part of a run whose last group is no short number", () => {
    expect(codesIn("Call +1 555 123 4567, ref 12345678901 10, or 1\u00a0555\u00a0123\u00a04567")).toEqual([]);
  });

  test("takes no letter run in lowercase, nor digits touching letters", () => {
    expect(codesIn("a1b2c3 x482913 482913x")).toEqual([]);
  });
});

describe("stripMail", () => {
  test("takes a code inside a link with the link", () => {
    // biome-ignore lint/security/noSecrets: a made-up code in a made-up link.
    expect(stripMail("Your code", "Open https://example.com/verify?c=482913 or type 482913.")).toEqual({
      subject: "Your code",
      text: "Open [link hidden] or type [code hidden].",
    });
  });

  test("hides a token link in mail whose text holds a link word, not only in a code message", () => {
    // biome-ignore lint/security/noSecrets: a made-up token in a made-up link.
    expect(stripMail("Welcome", "Confirm your address: https://example.com/e/AbC123dEf456GhI789jK")).toEqual({
      subject: "Welcome",
      text: "Confirm your address: [link hidden]",
    });
  });

  test("strips links in a subject too", () => {
    expect(stripMail("https://example.com/login?k=1", "")).toEqual({ subject: "[link hidden]", text: "" });
  });
});

describe("linksIn: the end punctuation of a link", () => {
  test("G-linear: a link with a run of 80,000 dots or of mixed end punctuation before its last character is read in well under 50 ms", () => {
    for (const tail of [`${".".repeat(80_000)}a`, `${",.;:!?')]".repeat(10_000)}a`, `${"a.".repeat(40_000)}a`]) {
      const text = `see https://e.com/${tail}`;
      const started = performance.now();
      const found = linksIn(text);
      expect(performance.now() - started).toBeLessThan(50);
      expect(found).toHaveLength(1);
    }
  });

  test("takes off the same end punctuation the pattern it replaced did, over 20,000 seeded links", () => {
    const old = /[.,;:!?')\]]+$/;
    const alphabet = [".", ",", ";", ":", "!", "?", "'", ")", "]", "(", "a", "b", "/", "-", "%", "["];
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (let each = 0; each < 20_000; each += 1) {
      const tail = Array.from({ length: next(12) }, () => alphabet[next(alphabet.length)]).join("");
      const whole = `https://e.com/${tail}`;
      expect(linksIn(`x ${whole} y`)[0]?.link, whole).toBe(whole.replace(old, ""));
    }
  });
});
