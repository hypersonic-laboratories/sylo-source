// A picture the model can read (rule 203, change `whole-page-and-hands`): a `look` kept in the box and taken in parts, so it is not held to what fits in one
// result, and a `look` of one node. What the box answers is read as strictly as rule 183's own answer: the bytes are a JPEG of the size said, or no picture.
import { describe, expect, it } from "vitest";
import { browserCall } from "./checkout.ts";
import {
  BOX_MAX_LOOK_BYTES,
  BOX_MAX_PICTURE_BYTES,
  boxWindowLine,
  checkBoxArgs,
  classifyBoxOp,
  LOOK_PART_BYTES,
  lookFromParts,
  MAX_LOOK_PARTS,
  readBoxLook,
  readBoxLookKept,
  usesWholePage,
  WHOLE_PAGE_MINOR,
} from "./ops.ts";

/** A JPEG of `w` by `h` that is `size` bytes long: its start, a frame header, filler, and its end. */
function jpeg(w: number, h: number, size: number): Uint8Array {
  const bytes = new Uint8Array(size).fill(7);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff]);
  bytes.set([0xff, 0xd9], size - 2);
  return bytes;
}

const kept = (changes: Record<string, unknown> = {}): string =>
  JSON.stringify({
    window: "w2",
    tab: "t3",
    x: 0,
    y: 0,
    width: 800,
    height: 600,
    w: 1200,
    h: 900,
    type: "jpeg",
    look: "k4",
    size: 40_000,
    parts: 3,
    ...changes,
  });

function split(bytes: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += LOOK_PART_BYTES) {
    parts.push(bytes.subarray(at, at + LOOK_PART_BYTES));
  }
  return parts;
}

describe("a look taken in parts", () => {
  it("holds about ten times what a look inside one result holds, in parts a result carries", () => {
    expect(BOX_MAX_PICTURE_BYTES).toBe(150_000);
    expect(BOX_MAX_PICTURE_BYTES).toBeGreaterThanOrEqual(10 * BOX_MAX_LOOK_BYTES);
    expect(MAX_LOOK_PARTS).toBe(10);
    // A part as base64url is within a result's 20000 code points.
    expect(Math.ceil((LOOK_PART_BYTES * 4) / 3)).toBeLessThanOrEqual(20_000);
  });

  it("is asked for with parts, from minor 42 alone, and its parts by an op of the box's own that names the window", () => {
    expect(checkBoxArgs("look", { parts: true }, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("look", { parts: true, x: 0, y: 0, width: 10, height: 10 }, WHOLE_PAGE_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("look", { parts: false })).toEqual({ ok: false, code: "invalid_args" });
    expect(classifyBoxOp("look_part")).toEqual({ class: "see", own: true, budgetMs: 5000 });
    expect(checkBoxArgs("look_part", { look: "k4", part: 1 }, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: false, code: "unsupported" });
    expect(checkBoxArgs("look_part", { look: "k4", part: MAX_LOOK_PARTS, window: "w2" }, WHOLE_PAGE_MINOR)).toEqual({ ok: true });
    for (const bad of [
      { look: "k4" },
      { part: 1 },
      { look: "s4", part: 1 },
      { look: "k4", part: 0 },
      { look: "k4", part: MAX_LOOK_PARTS + 1 },
      { look: "k0", part: 1 },
    ]) {
      expect(checkBoxArgs("look_part", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
    // In the line of the window it was taken in, behind the look itself.
    expect(boxWindowLine("look_part", { look: "k4", part: 1, window: "w2" })).toBe("window:w2");
    expect(usesWholePage("look", { parts: true })).toBe(true);
    expect(usesWholePage("look", { x: 0, y: 0, width: 1, height: 1 })).toBe(false);
  });

  it("answers what the picture shows and how it is taken, and is read strictly", () => {
    expect(readBoxLookKept(kept())).toEqual({
      window: "w2",
      tab: "t3",
      region: { x: 0, y: 0, width: 800, height: 600 },
      w: 1200,
      h: 900,
      look: "k4",
      size: 40_000,
      parts: 3,
    });
    for (const bad of [
      { parts: 2 },
      { size: BOX_MAX_PICTURE_BYTES + 1, parts: 11 },
      { size: 0, parts: 0 },
      { look: "s4" },
      { type: "png" },
      { w: 1281 },
      { window: "x" },
      { data: "abcd" },
    ]) {
      expect(readBoxLookKept(kept(bad)), JSON.stringify(bad)).toBeUndefined();
    }
    // Neither answer passes for the other.
    expect(readBoxLook(kept())).toBeUndefined();
    expect(readBoxLookKept("not json")).toBeUndefined();
  });

  it("is put together only from exactly the bytes the answer said, which are a JPEG of the size it said", () => {
    const meta = readBoxLookKept(kept());
    if (meta === undefined) {
      throw new Error("no answer");
    }
    const bytes = jpeg(1200, 900, 40_000);
    const whole = lookFromParts(meta, split(bytes));
    expect(whole).toMatchObject({ window: "w2", tab: "t3", w: 1200, h: 900, region: { x: 0, y: 0, width: 800, height: 600 } });
    expect(whole?.data).toEqual(bytes);
    expect(lookFromParts(meta, split(bytes).slice(0, 2))).toBeUndefined();
    expect(lookFromParts(meta, split(jpeg(1200, 900, 39_999)))).toBeUndefined();
    expect(lookFromParts(meta, split(jpeg(640, 480, 40_000)))).toBeUndefined();
    expect(lookFromParts(meta, split(new Uint8Array(40_000)))).toBeUndefined();
    // The parts in another cut than the box's own are not its parts.
    expect(lookFromParts(meta, [bytes.subarray(0, 10_000), bytes.subarray(10_000, 30_000), bytes.subarray(30_000)])).toBeUndefined();
  });
});

describe("a look of one node", () => {
  const node = { ref: "e7", role: "image", name: "Chart" };

  it("names the node as rule 37 does, from minor 42, and never with a region", () => {
    expect(checkBoxArgs("look", { ref: "e7", role: "button" }, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    for (const role of ["button", "link", "heading", "dialog", "region", "form"]) {
      expect(checkBoxArgs("look", { ref: "e7", role, parts: true }), role).toEqual({ ok: true });
    }
    for (const bad of [{ ref: "e7" }, { role: "button" }, { ref: "e7", role: "button", x: 0, y: 0, width: 5, height: 5 }, { ref: "e7", role: "text" }, node]) {
      expect(checkBoxArgs("look", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  it("the call sylo browser look makes names it by what the run last read", () => {
    const known = [{ ref: "e7", role: "dialog", name: "Seat map" }];
    expect(browserCall("look", { ref: "e7" }, known, [])).toEqual({ ok: true, op: "look", args: { ref: "e7", role: "dialog", name: "Seat map" } });
    expect(browserCall("look", { ref: "e9" }, known, [])).toEqual({ ok: false, code: "page_changed" });
    expect(browserCall("look", { ref: "e7", x: 1, y: 1, width: 5, height: 5 }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
  });
});
