// `look`, `click_at` and `drag` (the browser-box spec, rules 183 to 185): their arguments, their minor, their classes, and the picture a `look` answers with.
import { describe, expect, it } from "vitest";
import { BOX_MINOR } from "./frames.ts";
import { BOX_MAX_LOOK_BYTES, boxCallBudgetMs, checkBoxArgs, classifyBoxOp, HOLD_MINOR, POINTER_MINOR, readBoxLook } from "./ops.ts";

/** A JPEG's start, a frame header of `w` by `h` and its end. */
function jpeg(w: number, h: number): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
}

const result = (changes: Record<string, unknown> = {}, bytes = jpeg(40, 30)): string =>
  JSON.stringify({
    window: "w1",
    tab: "t1",
    x: 0,
    y: 0,
    width: 800,
    height: 600,
    w: 40,
    h: 30,
    type: "jpeg",
    data: Buffer.from(bytes).toString("base64url"),
    ...changes,
  });

describe("looking at a page and pointing at it", () => {
  it("comes with a minor the box module lists, on three ops: a picture, a click at a point and a drag", () => {
    expect(POINTER_MINOR).toBe(26);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(POINTER_MINOR);
    expect(classifyBoxOp("look")).toEqual({ class: "see", own: false, budgetMs: 10_000 });
    expect(classifyBoxOp("click_at")).toEqual({ class: "change", own: false, budgetMs: 15_000 });
    expect(classifyBoxOp("drag")).toEqual({ class: "change", own: false, budgetMs: 20_000 });
  });

  it("takes whole integers inside the page's range, and a drag all four", () => {
    expect(checkBoxArgs("click_at", { x: 10, y: 20 })).toEqual({ ok: true });
    expect(checkBoxArgs("click_at", { x: 10 })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click_at", { x: 1.5, y: 2 })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click_at", { x: -1, y: 2 })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click_at", { x: 20_001, y: 2 })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click_at", { x: 1, y: 2, ref: "e1" })).toEqual({ ok: false, code: "invalid_args" });
    // A probe asks which control is under the point; a click may name that control by its role and name.
    expect(checkBoxArgs("click_at", { x: 1, y: 2, probe: true })).toEqual({ ok: true });
    expect(checkBoxArgs("click_at", { x: 1, y: 2, role: "button", name: "Pay" })).toEqual({ ok: true });
    expect(checkBoxArgs("click_at", { x: 1, y: 2, name: "Pay" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click_at", { x: 1, y: 2, probe: true, role: "button" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("drag", { x: 1, y: 2, "to-x": 30, "to-y": 2 })).toEqual({ ok: true });
    expect(checkBoxArgs("drag", { x: 1, y: 2, "to-x": 30 })).toEqual({ ok: false, code: "invalid_args" });
  });

  it("holds a press down from minor 49 for 1 to 10 whole seconds, never on a probe, and adds the hold to the call's budget", () => {
    expect(HOLD_MINOR).toBe(49);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(HOLD_MINOR);
    expect(checkBoxArgs("click_at", { x: 1, y: 2, hold: 1 })).toEqual({ ok: true });
    expect(checkBoxArgs("click_at", { x: 1, y: 2, hold: 10, role: "button", name: "Press & Hold" })).toEqual({ ok: true });
    for (const hold of [0, 11, 2.5, "5", true]) {
      expect(checkBoxArgs("click_at", { x: 1, y: 2, hold })).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkBoxArgs("click_at", { x: 1, y: 2, hold: 5, probe: true })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click_at", { x: 1, y: 2, hold: 5 }, HOLD_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click_at", { x: 1, y: 2, hold: 5 }, HOLD_MINOR)).toEqual({ ok: true });
    expect(boxCallBudgetMs("click_at", { x: 1, y: 2 })).toBe(15_000);
    expect(boxCallBudgetMs("click_at", { x: 1, y: 2, hold: 10 })).toBe(25_000);
  });

  it("looks at the whole visible area, or at a region named by all four of its members", () => {
    expect(checkBoxArgs("look", {})).toEqual({ ok: true });
    expect(checkBoxArgs("look", { window: "w2" })).toEqual({ ok: true });
    expect(checkBoxArgs("look", { x: 1, y: 2, width: 30, height: 40 })).toEqual({ ok: true });
    expect(checkBoxArgs("look", { x: 1, y: 2, width: 30 })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("look", { x: 1, y: 2, width: 0, height: 40 })).toEqual({ ok: false, code: "invalid_args" });
  });

  it("is unsupported on a connection before the minor, which has not heard of the ops", () => {
    for (const [op, args] of [
      ["look", {}],
      ["click_at", { x: 1, y: 2 }],
      ["drag", { x: 1, y: 2, "to-x": 3, "to-y": 4 }],
    ] as const) {
      expect(checkBoxArgs(op, args, POINTER_MINOR - 1), op).toEqual({ ok: false, code: "unsupported" });
      expect(checkBoxArgs(op, args, POINTER_MINOR), op).toEqual({ ok: true });
    }
  });
});

describe("readBoxLook", () => {
  it("reads the region, the size and the bytes of a picture", () => {
    const read = readBoxLook(result());
    expect(read).toMatchObject({ window: "w1", tab: "t1", region: { x: 0, y: 0, width: 800, height: 600 }, w: 40, h: 30 });
    expect(read?.data).toEqual(jpeg(40, 30));
  });

  it("reads none from bytes that are not a JPEG of the size the box says, a type that is not jpeg, or a member more or less", () => {
    expect(readBoxLook(result({ w: 41 }))).toBeUndefined();
    expect(readBoxLook(result({}, Uint8Array.from([0x89, 0x50, 0x4e, 0x47])))).toBeUndefined();
    expect(readBoxLook(result({ type: "png" }))).toBeUndefined();
    expect(readBoxLook(result({ extra: 1 }))).toBeUndefined();
    expect(readBoxLook(result({ window: "x" }))).toBeUndefined();
    expect(readBoxLook(result({ width: 0 }))).toBeUndefined();
    expect(readBoxLook("not json")).toBeUndefined();
  });

  it("reads none from a picture of more bytes than a result holds", () => {
    const big = new Uint8Array(BOX_MAX_LOOK_BYTES + 10);
    big.set(jpeg(40, 30));
    big[big.length - 2] = 0xff;
    big[big.length - 1] = 0xd9;
    expect(readBoxLook(result({}, big))).toBeUndefined();
  });
});
