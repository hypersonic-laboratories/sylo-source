// What a live view sends neko over the data channel: its own client's binary layout, the keysyms text types as, and Shift for upper case.
import { describe, expect, it } from "vitest";
import { activates, BUTTON, clicked, controlEvent, KEYSYM, keysymOf, MAX_TYPED, nekoInput, pressed, typed } from "./input.ts";

const bytes = (buffer: ArrayBuffer): number[] => [...new Uint8Array(buffer)];
const keys = (messages: readonly ArrayBuffer[]): string[] =>
  messages.map((message) => {
    const view = new DataView(message);
    return `${view.getUint8(0) === 3 ? "down" : "up"} ${view.getUint32(3).toString(16)}`;
  });

describe("neko's input messages", () => {
  it("writes an opcode, the payload's length and big-endian fields, as neko's own client does", () => {
    expect(bytes(nekoInput.move(768, 1535))).toEqual([1, 0, 4, 0x03, 0x00, 0x05, 0xff]);
    expect(bytes(nekoInput.scroll(-3, 120))).toEqual([2, 0, 5, 0xff, 0xfd, 0x00, 0x78, 0]);
    expect(bytes(nekoInput.button(1, true))).toEqual([5, 0, 4, 0, 0, 0, 1]);
    expect(bytes(nekoInput.button(1, false))).toEqual([6, 0, 4, 0, 0, 0, 1]);
    expect(bytes(nekoInput.key(KEYSYM.enter, true))).toEqual([3, 0, 4, 0, 0, 0xff, 0x0d]);
    expect(bytes(nekoInput.touch("begin", 2, 100, 1500, 255))).toEqual([8, 0, 13, 0, 0, 0, 2, 0, 0, 0, 100, 0, 0, 0x05, 0xdc, 255]);
    expect(bytes(nekoInput.touch("end", 2, -1, 0, 0)).slice(0, 3)).toEqual([10, 0, 13]);
  });

  it("keeps a position inside what its field holds", () => {
    expect(bytes(nekoInput.move(-5, 70_000))).toEqual([1, 0, 4, 0, 0, 0xff, 0xff]);
    expect(bytes(nekoInput.touch("update", 1, 10.6, 3.2, 300)).slice(-1)).toEqual([255]);
  });
});

describe("typing", () => {
  it("types Latin-1 as itself, anything else as its Unicode keysym, and a line break and a tab as their keys", () => {
    expect(keysymOf("a")).toBe(0x61);
    expect(keysymOf("é")).toBe(0xe9);
    expect(keysymOf("€")).toBe(0x010020ac);
    expect(keysymOf("😀")).toBe(0x0101f600);
    expect(keysymOf("\n")).toBe(KEYSYM.enter);
    expect(keysymOf("\t")).toBe(KEYSYM.tab);
    expect(keysymOf("\u0007")).toBeUndefined();
  });

  it("holds Shift for an upper-case letter alone, and types a CRLF as one Enter", () => {
    expect(keys(typed("aB!"))).toEqual(["down 61", "up 61", "down ffe1", "down 42", "up 42", "up ffe1", "down 21", "up 21"]);
    expect(keys(typed("É"))).toEqual(["down ffe1", "down c9", "up c9", "up ffe1"]);
    expect(keys(typed("x\r\ny"))).toEqual(["down 78", "up 78", "down ff0d", "up ff0d", "down 79", "up 79"]);
  });

  it("types at most so many characters, and skips control characters", () => {
    expect(typed("a".repeat(MAX_TYPED + 5))).toHaveLength(MAX_TYPED * 2);
    expect(typed("\u0000\u001b")).toEqual([]);
  });

  it("presses a named key, and clicks the left button", () => {
    expect(keys(pressed("backspace"))).toEqual(["down ff08", "up ff08"]);
    expect(clicked().map((message) => bytes(message)[0])).toEqual([5, 6]);
  });
});

describe("neko's JSON events for the same input, for a view with no data channel", () => {
  it("decodes every message nekoInput writes into the event neko's signalling takes, with the same numbers", () => {
    expect(controlEvent(nekoInput.move(640, 400))).toEqual({ event: "control/move", payload: { x: 640, y: 400 } });
    expect(controlEvent(nekoInput.scroll(-3, 180))).toEqual({
      event: "control/scroll",
      payload: { x: 0, y: 0, delta_x: -3, delta_y: 180, control_key: false },
    });
    expect(controlEvent(nekoInput.key(KEYSYM.enter, true))).toEqual({ event: "control/keydown", payload: { keysym: 0xff0d } });
    expect(controlEvent(nekoInput.key(0x01000000 + 0x4e2d, false))).toEqual({ event: "control/keyup", payload: { keysym: 0x0100_4e2d } });
    expect(controlEvent(nekoInput.button(BUTTON.left, true))).toEqual({ event: "control/buttondown", payload: { code: 1 } });
    expect(controlEvent(nekoInput.button(BUTTON.right, false))).toEqual({ event: "control/buttonup", payload: { code: 3 } });
    expect(controlEvent(nekoInput.touch("begin", 7, 100, 250, 255))).toEqual({
      event: "control/touchbegin",
      payload: { touch_id: 7, x: 100, y: 250, pressure: 255 },
    });
    expect(controlEvent(nekoInput.touch("update", 7, -5, 80_000, 0))).toEqual({
      event: "control/touchupdate",
      payload: { touch_id: 7, x: -5, y: 80_000, pressure: 0 },
    });
    expect(controlEvent(nekoInput.touch("end", 7, 1, 2, 3))).toEqual({ event: "control/touchend", payload: { touch_id: 7, x: 1, y: 2, pressure: 3 } });
  });

  it("decodes what typed and pressed write, one event for each of their messages, in order", () => {
    const events = [...typed("Hi"), ...pressed("enter"), ...clicked()].map((message) => controlEvent(message)?.event);
    expect(events).toEqual([
      "control/keydown",
      "control/keydown",
      "control/keyup",
      "control/keyup",
      "control/keydown",
      "control/keyup",
      "control/keydown",
      "control/keyup",
      "control/buttondown",
      "control/buttonup",
    ]);
  });

  it("decodes nothing from a message that is not whole, has an unknown opcode or says another length than it holds", () => {
    const move = nekoInput.move(1, 2);
    expect(controlEvent(new ArrayBuffer(0))).toBeUndefined();
    expect(controlEvent(move.slice(0, move.byteLength - 1))).toBeUndefined();
    const padded = new Uint8Array(move.byteLength + 1);
    padded.set(new Uint8Array(move));
    expect(controlEvent(padded.buffer)).toBeUndefined();
    const unknown = new Uint8Array(move.slice(0));
    unknown[0] = 99;
    expect(controlEvent(unknown.buffer)).toBeUndefined();
    const wrong = new Uint8Array(move.slice(0));
    wrong[2] = 3;
    expect(controlEvent(wrong.buffer.slice(0, 6))).toBeUndefined();
  });
});

describe("what is the person acting on the page", () => {
  it("is a button or a key going down or up, and not a move or a wheel", () => {
    expect(activates([nekoInput.button(BUTTON.left, true)])).toBe(true);
    expect(activates([nekoInput.button(BUTTON.left, false)])).toBe(true);
    expect(activates([nekoInput.key(0x63, true)])).toBe(true);
    expect(activates([nekoInput.key(0x63, false)])).toBe(true);
    expect(activates([nekoInput.move(1, 2), nekoInput.scroll(0, 3)])).toBe(false);
    expect(activates([nekoInput.move(1, 2), nekoInput.button(BUTTON.left, true)])).toBe(true);
    expect(activates([])).toBe(false);
  });
});
