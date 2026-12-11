import { describe, expect, test } from "vitest";
import { ARTICLE_MAX_BYTES, ARTICLE_NOTICE_BYTES, articleSize, INFOBOX_ROW_LIMIT, SLUG_MAX_LENGTH, utf8Length } from "./limits.ts";

describe("limits", () => {
  test("are the bounds the write gate holds to", () => {
    expect(ARTICLE_NOTICE_BYTES).toBe(32 * 1024);
    expect(ARTICLE_MAX_BYTES).toBe(128 * 1024);
    expect(INFOBOX_ROW_LIMIT).toBe(24);
    expect(SLUG_MAX_LENGTH).toBe(80);
  });

  test("measure an article in UTF-8 bytes", () => {
    for (const text of ["", "plain", "café", "€", "\u{1F994}", "a\nb"]) {
      expect(utf8Length(text)).toBe(Buffer.byteLength(text, "utf8"));
    }
  });

  test("say when an article is long and when it is too large", () => {
    expect(articleSize("a".repeat(ARTICLE_NOTICE_BYTES - 1))).toEqual({ bytes: ARTICLE_NOTICE_BYTES - 1, long: false, tooLarge: false });
    expect(articleSize("a".repeat(ARTICLE_NOTICE_BYTES))).toMatchObject({ long: true, tooLarge: false });
    expect(articleSize("a".repeat(ARTICLE_MAX_BYTES))).toMatchObject({ long: true, tooLarge: false });
    expect(articleSize("a".repeat(ARTICLE_MAX_BYTES + 1))).toMatchObject({ tooLarge: true });
    // Bytes, not characters: 43,691 three-byte characters are over the ceiling though far fewer than 128 Ki characters.
    expect(articleSize("€".repeat(Math.ceil((ARTICLE_MAX_BYTES + 1) / 3)))).toMatchObject({ tooLarge: true });
  });
});
