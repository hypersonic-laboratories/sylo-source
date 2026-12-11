import { describe, expect, it } from "vitest";

import { STORED_LONG } from "@/design/backdrop/import";

import { isHeic, MOST_BYTES, pictureIn, SHARP } from "./add-rules";

const file = (name: string, type: string, size = 2_000_000) => ({ name, type, size });

describe("what a computer takes as a new background", () => {
  it("takes the first picture among what was dropped, whatever else came with it", () => {
    const notes = file("notes.txt", "text/plain");
    const one = file("one.jpg", "image/jpeg");
    const two = file("two.png", "image/png");
    expect(pictureIn([one])).toEqual({ file: one });
    expect(pictureIn([notes, one, two])).toEqual({ file: one });
    expect(pictureIn([file("x.webp", "image/webp")])).toHaveProperty("file");
    expect(pictureIn([file("x.avif", "image/avif")])).toHaveProperty("file");
  });

  it("says when nothing dropped is a picture: a text file, a PDF, an SVG (a drawing in text, not a photo)", () => {
    expect(pictureIn([file("a.txt", "text/plain")])).toEqual({ why: "not-picture" });
    expect(pictureIn([file("a.pdf", "application/pdf"), file("b.svg", "image/svg+xml")])).toEqual({ why: "not-picture" });
  });

  it("refuses a picture over 50 MB before it is read, and takes one at exactly the limit", () => {
    expect(MOST_BYTES).toBe(50 * 1024 * 1024);
    expect(pictureIn([file("big.png", "image/png", MOST_BYTES + 1)])).toEqual({ why: "too-large" });
    expect(pictureIn([file("edge.png", "image/png", MOST_BYTES)])).toHaveProperty("file");
  });

  it("is nothing for an empty drop", () => {
    expect(pictureIn([])).toBeNull();
  });

  it("calls sharp the size a picture is kept at, landscape", () => {
    expect(SHARP.width).toBe(STORED_LONG);
    expect(SHARP.width).toBeGreaterThan(SHARP.height);
  });

  it("knows an iPhone's HEIC picture by its name or its type, and nothing else as one", () => {
    expect(isHeic("IMG_1234.HEIC", "")).toBe(true);
    expect(isHeic("photo.heif", undefined)).toBe(true);
    expect(isHeic("", "image/heic")).toBe(true);
    expect(isHeic("x.jpg", "image/heic-sequence")).toBe(true);
    expect(isHeic("heic.jpg", "image/jpeg")).toBe(false);
    expect(isHeic(undefined, undefined)).toBe(false);
  });

  it("takes an iPhone's HEIC dropped with no type (Windows gives it none), so it is told why it can't open, not that it is no picture", () => {
    const heic = file("IMG_0042.HEIC", "");
    expect(pictureIn([heic])).toEqual({ file: heic });
  });
});
