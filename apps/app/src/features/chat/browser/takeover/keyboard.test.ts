import { describe, expect, it } from "vitest";

import { chord, edit, SENTINEL } from "./keyboard";

const ops = (messages: ArrayBuffer[]) => messages.map((m) => new DataView(m).getUint8(0));
const keysyms = (messages: ArrayBuffer[]) => messages.map((m) => new DataView(m).getUint32(3));

describe("the phone's keyboard into the page", () => {
  it("types what was added", () => {
    const { messages } = edit(SENTINEL, `${SENTINEL}hi`);
    expect(ops(messages)).toEqual([3, 4, 3, 4]);
    expect(keysyms(messages).filter((_, i) => i % 2 === 0)).toEqual(["h".charCodeAt(0), "i".charCodeAt(0)]);
  });

  it("sends a Backspace for each character that left and types the rest", () => {
    const { messages } = edit(`${SENTINEL}hello`, `${SENTINEL}help!`);
    // hel stays: lo gone (2 backspaces), p and ! typed
    expect(keysyms(messages).filter((_, i) => i % 2 === 0)).toEqual([0xff08, 0xff08, "p".charCodeAt(0), "!".charCodeAt(0)]);
  });

  it("sees a Backspace on an empty field by its sentinel", () => {
    const result = edit(SENTINEL, "");
    expect(result.value).toBe(SENTINEL);
    expect(keysyms(result.messages)[0]).toBe(0xff08);
  });

  it("counts a character beyond the basic plane once", () => {
    const { messages } = edit(`${SENTINEL}a😀`, `${SENTINEL}a`);
    expect(messages).toHaveLength(2);
  });

  it("goes back to its sentinel before it grows long", () => {
    const long = "x".repeat(400);
    expect(edit(SENTINEL, SENTINEL + long).value).toBe(SENTINEL);
  });

  it("sends named keys and shortcuts of a hardware keyboard as keys, text not", () => {
    expect(chord({ key: "a" })).toBeUndefined();
    expect(chord({ key: "Enter" })).toBeDefined();
    expect(keysyms(chord({ key: "c", metaKey: true }) ?? [])).toEqual([0xffe3, "c".charCodeAt(0), "c".charCodeAt(0), 0xffe3]);
    expect(chord({ key: "Enter", isComposing: true })).toBeUndefined();
    expect(keysyms(chord({ key: "Tab", shiftKey: true }) ?? [])).toEqual([0xffe1, 0xff09, 0xff09, 0xffe1]);
    expect(keysyms(chord({ key: "Enter", shiftKey: true }) ?? [])).toEqual([0xffe1, 0xff0d, 0xff0d, 0xffe1]);
  });
});
