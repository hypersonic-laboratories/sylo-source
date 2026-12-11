import { describe, expect, test } from "vitest";
import { KEEP_CHARS, keptHeader, keptId, keptOutput, limitOutput, restLine, SPILL_CHARS, SPILL_PREVIEW_CHARS } from "./output.ts";

const ID = "wabcdefghi";

describe("keptOutput", () => {
  test("starts with the header that names the file and its characters, always", () => {
    expect(keptOutput("short", { maxChars: 100 }, ID).split("\n")[0]).toBe(keptHeader(ID, 5));
    expect(keptOutput("x".repeat(30_000), { maxChars: 20_000 }, ID).split("\n")[0]).toBe(keptHeader(ID, 30_000));
    expect(keptHeader(ID, 5)).toBe("[whole result kept as work/wabcdefghi, 5 characters]");
  });

  test("shows the whole text after the header while it fits the cap and the spill size", () => {
    const text = "y".repeat(SPILL_CHARS);
    expect(keptOutput(text, { maxChars: 20_000 }, ID)).toBe(`${keptHeader(ID, SPILL_CHARS)}\n${text}`);
    const small = "y".repeat(KEEP_CHARS + 1);
    expect(keptOutput(small, { maxChars: KEEP_CHARS + 1 }, ID)).toBe(`${keptHeader(ID, KEEP_CHARS + 1)}\n${small}`);
  });

  test("past the spill size shows a preview and the way to read on, with the offset where the preview ends", () => {
    const text = "y".repeat(SPILL_CHARS + 1);
    const shown = keptOutput(text, { maxChars: 1_000 }, ID);
    expect(shown).toBe(
      `${keptHeader(ID, SPILL_CHARS + 1)}\n${"y".repeat(SPILL_PREVIEW_CHARS)}\n[showed ${SPILL_PREVIEW_CHARS} of ${SPILL_CHARS + 1} characters; read on with sylo task read --id work/${ID} --offset ${SPILL_PREVIEW_CHARS}]`,
    );
  });

  test("shows a result whole up to the spill size whatever the action's own cap, and past the spill a preview at least as long as the cap", () => {
    const whole = "y".repeat(3_000);
    expect(keptOutput(whole, { maxChars: 1_000 }, ID)).toBe(`${keptHeader(ID, 3_000)}\n${whole}`);
    const long = "y".repeat(SPILL_CHARS + 1);
    const shown = keptOutput(long, { maxChars: SPILL_PREVIEW_CHARS * 2 }, ID);
    expect(shown).toContain(`[showed ${SPILL_PREVIEW_CHARS * 2} of ${SPILL_CHARS + 1} characters;`);
    expect(shown).not.toContain("[cut:");
  });

  test("counts and cuts by characters, never in the middle of one", () => {
    const text = "😀".repeat(SPILL_CHARS + 1);
    const shown = keptOutput(text, { maxChars: 1_000 }, ID);
    expect(shown).toContain(keptHeader(ID, SPILL_CHARS + 1));
    expect(shown).toContain(`\n${"😀".repeat(SPILL_PREVIEW_CHARS)}\n[showed ${SPILL_PREVIEW_CHARS} of ${SPILL_CHARS + 1} characters;`);
    expect(shown).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });
});

describe("keptId and restLine", () => {
  test("a header names its file, and nothing else does", () => {
    expect(keptId(`${keptHeader(ID, 9)}\nbody`)).toBe(ID);
    expect(keptId("body")).toBeUndefined();
    expect(keptId(`body\n${keptHeader(ID, 9)}\nbody`)).toBeUndefined();
    expect(keptId("[whole result kept as work/NOT-AN-ID, 9 characters]\nbody")).toBeUndefined();
  });

  test("ends a cut of a kept result with the way to its rest, from where the file goes on", () => {
    const text = `${keptHeader(ID, 9)}\nbody`;
    const header = keptHeader(ID, 9).length + 1;
    expect(restLine(text, "(fallback)", header + 600)).toBe(`(The rest is kept: sylo task read --id work/${ID} --offset 600.)`);
    expect(restLine(text, "(fallback)")).toBe(`(The rest is kept: sylo task read --id work/${ID}.)`);
    expect(restLine(text, "(fallback)", 3)).toBe(`(The rest is kept: sylo task read --id work/${ID} --offset 0.)`);
  });

  test("gives no offset for a result that was told as its shape, whose note holds none of the file's characters", () => {
    const list = `The app answered: ${JSON.stringify(Array.from({ length: 300 }, (_, at) => ({ title: `Item ${at}`, note: "word ".repeat(30) })))}`;
    expect(restLine(keptOutput(list, { maxChars: 8000 }, ID), "(fallback)", 600)).toBe(`(The rest is kept: sylo task read --id work/${ID}.)`);
  });

  test("is the fallback for any other result", () => {
    expect(restLine("plain text", "(fallback)", 600)).toBe("(fallback)");
  });
});

describe("limitOutput", () => {
  test("is unchanged: a result within its cap is whole, and a longer one is cut with the count", () => {
    expect(limitOutput("abc", { maxChars: 3 }, 0)).toBe("abc");
    expect(limitOutput("abcd", { maxChars: 3 }, 0)).toBe("abc\n[cut: showed 3 of 4 characters]");
    expect(limitOutput("😀😀😀", { maxChars: 2 }, 0)).toBe("😀😀\n[cut: showed 2 of 3 characters]");
  });

  test("pages by characters with the offset", () => {
    expect(limitOutput("abcdef", { maxChars: 4, paged: true }, 0)).toBe("abcd\n[characters 0 to 4 of 6; continue with --offset 4]");
    expect(limitOutput("abcdef", { maxChars: 4, paged: true }, 4)).toBe("ef\n[characters 4 to 6 of 6; end of output]");
  });
});
