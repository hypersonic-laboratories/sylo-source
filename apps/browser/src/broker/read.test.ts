// A read's result as rule 66 writes it: each line masked and made one line, the empty ones left out, and as much as fits in one result.
import { MAX_RESULT_TEXT, readBoxRead } from "@sylo/protocol/box/ops";
import { describe, expect, test } from "vitest";
import { writeRead } from "./read.ts";

const codePoints = (text: string): number => [...text].length;

function read(text: string, title = "Hedgehogs", url = "https://www.example.com/hedgehogs") {
  const written = writeRead({ title, url, text });
  expect(codePoints(written)).toBeLessThanOrEqual(MAX_RESULT_TEXT);
  const parsed = readBoxRead(written);
  if (parsed === undefined) {
    throw new Error(`not a read's result: ${written}`);
  }
  return parsed;
}

describe("a read's result", () => {
  test("writes each line as a name is written, masked, and leaves the empty ones out", () => {
    // biome-ignore lint/security/noSecrets: a made-up card number, which the result masks.
    const page = read("Hedgehog facts\n\n  They eat  beetles.  \r\nName\tPrice\t\r\nCard 4111 1111 1111 1111 on file\n\u200b\nZero\u200bwidth");
    expect(page).toEqual({
      title: "Hedgehogs",
      url: "https://www.example.com/hedgehogs",
      text: "Hedgehog facts\nThey eat beetles.\nName | Price\nCard [card number] on file\nZerowidth",
      more: 0,
    });
  });

  test("writes the title and the address as rule 35 does", () => {
    const title = "Hedgehog facts ".repeat(20);
    const page = read("Text", `${title}\u0007`, "https://www.example.com/a b");
    expect(page.title).toBe(`${title.slice(0, 199)}…`);
    expect(page.url).toBe("https://www.example.com/a%20b");
    expect(read("Text", "", "").url).toBe("about:blank");
  });

  test("keeps whole lines while they fit, then the start of the next with an ellipsis, and counts the lines not written whole", () => {
    const lines = Array.from({ length: 400 }, (_, n) => `Line ${n} ${"of the page ".repeat(8).trim()}`);
    const page = read(lines.join("\n"));
    const written = page.text.split("\n");
    expect(written.at(-1)?.endsWith("…")).toBe(true);
    expect(written.slice(0, -1)).toEqual(lines.slice(0, written.length - 1));
    expect(page.more).toBe(400 - (written.length - 1));
    expect(codePoints(writeRead({ title: "Hedgehogs", url: "https://www.example.com/hedgehogs", text: lines.join("\n") }))).toBe(MAX_RESULT_TEXT);
  });

  test("counts what JSON escapes twice, and a character outside the BMP once", () => {
    const quoted = read(`${'"\\'.repeat(6000)}\nnext`);
    expect(quoted.text.endsWith("…")).toBe(true);
    expect(quoted.more).toBe(2);
    const astral = read("🦔".repeat(21_000));
    expect(astral.text).toBe(`${"🦔".repeat(codePoints(astral.text) - 1)}…`);
  });

  test("writes a line too long for the result as much of it as fits", () => {
    const page = read(`${"one more word ".repeat(2500)}\nafter`);
    expect(page.text.startsWith("one more word one")).toBe(true);
    expect(page.text.endsWith("…")).toBe(true);
    expect(page.more).toBe(2);
  });

  test("reads an empty page as no text", () => {
    expect(read(" \n\t\n")).toMatchObject({ text: "", more: 0 });
  });
});
