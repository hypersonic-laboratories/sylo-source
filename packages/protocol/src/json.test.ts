import { describe, expect, test } from "vitest";
import { decodeUtf8, parseStrictJson, utf8Length } from "./json.ts";

describe("parseStrictJson", () => {
  test.for([
    { text: '{"a":{"b":1},"c":[{"b":2},{"b":3}],"d":{}}', value: { a: { b: 1 }, c: [{ b: 2 }, { b: 3 }], d: {} } },
    { text: '{"a\\"b":1,"a\\\\":2}', value: { 'a"b': 1, "a\\": 2 } },
    { text: '{"text":"ends in a backslash\\\\","n":-12}', value: { text: "ends in a backslash\\", n: -12 } },
    { text: '[[],{},"",0,true,false,null]', value: [[], {}, "", 0, true, false, null] },
    { text: '{"e":"1e5","f":"1.5"}', value: { e: "1e5", f: "1.5" } },
  ])("takes $text", ({ text, value }) => {
    expect(parseStrictJson(text)).toEqual({ ok: true, value });
  });

  test.for([
    { problem: "a repeated name after an escaped quote", text: '{"a\\"b":1,"a\\"b":2}' },
    { problem: "a repeated name deep in an array", text: '[{"x":[{"y":1,"y":2}]}]' },
    { problem: "a repeated name after a nested object closes", text: '{"a":{"b":1},"a":2}' },
    { problem: "a fraction in an array", text: "[1.5]" },
    { problem: "a negative exponent", text: '{"a":1E-2}' },
    { problem: "minus zero in an array", text: "[0,-0]" },
    { problem: "an unpaired low surrogate", text: '"\\udc00"' },
    { problem: "an unpaired surrogate in a name", text: '{"\\ud800":1}' },
    { problem: "an unpaired surrogate written raw", text: `"${String.fromCharCode(0xd800)}"` },
    { problem: "text that isn't JSON", text: "{" },
  ])("refuses $problem", ({ text }) => {
    expect(parseStrictJson(text)).toEqual({ ok: false });
  });

  test("takes fractions and exponents only when asked, and still no repeated name", () => {
    expect(parseStrictJson('{"t":0.7,"e":1E-2,"n":-0}', { fractions: true })).toEqual({ ok: true, value: { t: 0.7, e: 0.01, n: -0 } });
    expect(parseStrictJson('{"t":0.7}')).toEqual({ ok: false });
    expect(parseStrictJson('{"t":1e400}', { fractions: true })).toEqual({ ok: false });
    expect(parseStrictJson('{"a":[{"b":1.5,"b":2}]}', { fractions: true })).toEqual({ ok: false });
  });
});

describe("utf8Length", () => {
  test.for(["", "plain", "café", "€", "\u{1F994}", "a\ud800b", "\udc00", "\ud800𐀀"])("matches TextEncoder for %j", (text) => {
    expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length);
  });
});

describe("decodeUtf8", () => {
  // biome-ignore lint/style/useNamingConvention: TextDecoder's own option name.
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const reference = (bytes: Uint8Array): string | undefined => {
    try {
      return strict.decode(bytes);
    } catch {
      return undefined;
    }
  };

  test.for([
    ["nothing", []],
    ["ASCII", [0x7b, 0x7d]],
    ["the largest two-byte form", [0xdf, 0xbf]],
    ["an overlong slash", [0xc0, 0xaf]],
    ["an overlong two-byte lead", [0xc1, 0xbf]],
    ["an overlong three-byte form", [0xe0, 0x80, 0xaf]],
    ["the smallest three-byte form", [0xe0, 0xa0, 0x80]],
    ["a high surrogate", [0xed, 0xa0, 0x80]],
    ["a low surrogate", [0xed, 0xbf, 0xbf]],
    ["the last code point before the surrogates", [0xed, 0x9f, 0xbf]],
    ["an overlong four-byte form", [0xf0, 0x80, 0x80, 0xaf]],
    ["U+10FFFF", [0xf4, 0x8f, 0xbf, 0xbf]],
    ["past U+10FFFF", [0xf4, 0x90, 0x80, 0x80]],
    ["a five-byte lead", [0xf8, 0x88, 0x80, 0x80, 0x80]],
    ["a lone continuation byte", [0x80]],
    ["a sequence cut short", [0xe2, 0x82]],
    ["a sequence cut short by ASCII", [0xe2, 0x41, 0x82]],
    ["a byte order mark", [0xef, 0xbb, 0xbf, 0x7b, 0x7d]],
    ["a hedgehog", [0xf0, 0x9f, 0xa6, 0x94]],
    ["0xff", [0xff]],
  ] as const)("reads %s as TextDecoder does", ([, bytes]) => {
    const input = Uint8Array.from(bytes);
    expect(decodeUtf8(input)).toBe(reference(input));
  });

  test("agrees with TextDecoder on random bytes", () => {
    const edges = [0x00, 0x41, 0x7f, 0x80, 0x9f, 0xa0, 0xbf, 0xc0, 0xc2, 0xdf, 0xe0, 0xed, 0xef, 0xf0, 0xf4, 0xf5, 0xff];
    let seed = 1;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let round = 0; round < 50_000; round++) {
      const input = Uint8Array.from({ length: next() % 9 }, () => edges[next() % edges.length] ?? 0);
      expect(decodeUtf8(input)).toBe(reference(input));
    }
  });

  test("decodes a long text in one piece", () => {
    const text = "\u{1F994}é".repeat(50_000);
    expect(decodeUtf8(new TextEncoder().encode(text))).toBe(text);
  });
});
