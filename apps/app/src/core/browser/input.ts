// What a live view sends the box's neko over the stream's data channel: neko's own client's binary input (its server's
// internal/webrtc/payload), big-endian, an opcode, the payload's length as a u16, then the fields. neko takes it only from the session that
// holds control; the view sends it only then too.

const OP = { move: 1, scroll: 2, keyDown: 3, keyUp: 4, buttonDown: 5, buttonUp: 6, touchBegin: 8, touchUpdate: 9, touchEnd: 10 } as const;

/** A field: its width in bytes, negative for a signed integer, and its value. */
type Field = readonly [width: 1 | 2 | -2 | 4 | -4, value: number];

function message(op: number, ...fields: readonly Field[]): ArrayBuffer {
  const length = fields.reduce((sum, [width]) => sum + Math.abs(width), 0);
  const view = new DataView(new ArrayBuffer(3 + length));
  view.setUint8(0, op);
  view.setUint16(1, length);
  let at = 3;
  for (const [width, value] of fields) {
    if (width === 1) {
      view.setUint8(at, value);
    } else if (width === 2) {
      view.setUint16(at, value);
    } else if (width === -2) {
      view.setInt16(at, value);
    } else if (width === 4) {
      view.setUint32(at, value);
    } else {
      view.setInt32(at, value);
    }
    at += Math.abs(width);
  }
  return view.buffer;
}

const u16 = (value: number): number => Math.min(0xffff, Math.max(0, Math.round(value)));
const i16 = (value: number): number => Math.min(0x7fff, Math.max(-0x8000, Math.round(value)));
const i32 = (value: number): number => Math.min(0x7fffffff, Math.max(-0x80000000, Math.round(value)));

export type TouchPhase = "begin" | "update" | "end";
const TOUCH_OP: Readonly<Record<TouchPhase, number>> = { begin: OP.touchBegin, update: OP.touchUpdate, end: OP.touchEnd };

/** The mouse's buttons as X numbers them. */
export const BUTTON = { left: 1, middle: 2, right: 3 } as const;

/** neko's input messages, in the box's screen pixels. */
export const nekoInput = {
  move: (x: number, y: number): ArrayBuffer => message(OP.move, [2, u16(x)], [2, u16(y)]),
  scroll: (deltaX: number, deltaY: number): ArrayBuffer => message(OP.scroll, [-2, i16(deltaX)], [-2, i16(deltaY)], [1, 0]),
  button: (code: number, down: boolean): ArrayBuffer => message(down ? OP.buttonDown : OP.buttonUp, [4, code]),
  key: (keysym: number, down: boolean): ArrayBuffer => message(down ? OP.keyDown : OP.keyUp, [4, keysym]),
  touch: (phase: TouchPhase, id: number, x: number, y: number, pressure: number): ArrayBuffer =>
    message(TOUCH_OP[phase], [4, id >>> 0], [-4, i32(x)], [-4, i32(y)], [1, Math.min(255, Math.max(0, Math.round(pressure)))]),
};

/**
 * Whether any of these input messages is the person acting on the page: a button or a key going down or up. A move and a wheel are not; a page that copies
 * right after one has not been asked to by the person (copy-gate.ts).
 */
export function activates(inputs: readonly ArrayBuffer[]): boolean {
  return inputs.some((input) => {
    const op = input.byteLength > 0 ? new DataView(input).getUint8(0) : 0;
    return op === OP.keyDown || op === OP.keyUp || op === OP.buttonDown || op === OP.buttonUp;
  });
}

/**
 * Whether this input message names a place on the screen and starts or goes on with an act there: a move, a wheel, a button or a touch going down or on. A release is not
 * (it names the place it left and must always get through, or a button stays down); neither is a key.
 */
export function positional(input: ArrayBuffer): boolean {
  const op = input.byteLength > 0 ? new DataView(input).getUint8(0) : 0;
  return op === OP.move || op === OP.scroll || op === OP.buttonDown || op === OP.touchBegin || op === OP.touchUpdate;
}

/** One of neko's own JSON events for the same input, as its signalling takes them on the view's connection: `{ event, payload }`. */
export interface ControlEvent {
  readonly event: string;
  readonly payload: Readonly<Record<string, number | boolean>>;
}

/**
 * The JSON event neko's signalling takes for one of the binary input messages above (`nekoInput`), for a view with no data channel to send it on (a
 * window with no WebRTC, which sees the box by pictures). The same fields, in the same pixels: a move is `control/move`, a wheel `control/scroll`, a
 * key `control/keydown` or `keyup`, a button `control/buttondown` or `buttonup`, a touch `control/touchbegin`, `touchupdate` or `touchend`; neko takes
 * them only from the session that holds control, as it takes the binary ones. Undefined for a message that is not one of these, or is not whole.
 */
export function controlEvent(input: ArrayBuffer): ControlEvent | undefined {
  if (input.byteLength < 3) {
    return undefined;
  }
  const view = new DataView(input);
  const kind = CONTROL[view.getUint8(0)];
  if (kind === undefined || view.getUint16(1) !== kind.length || input.byteLength !== 3 + kind.length) {
    return undefined;
  }
  return { event: kind.event, payload: kind.read(view) };
}

/** How each opcode of `nekoInput` reads back: neko's event for it, the length of its fields, and the fields (after the 3 bytes of opcode and length). */
interface Control {
  readonly event: string;
  readonly length: number;
  read(view: DataView): ControlEvent["payload"];
}
const readKeysym = (view: DataView): ControlEvent["payload"] => ({ keysym: view.getUint32(3) });
const readCode = (view: DataView): ControlEvent["payload"] => ({ code: view.getUint32(3) });
const readTouch = (view: DataView): ControlEvent["payload"] => ({
  touch_id: view.getUint32(3),
  x: view.getInt32(7),
  y: view.getInt32(11),
  pressure: view.getUint8(15),
});
const CONTROL: Readonly<Record<number, Control>> = {
  [OP.move]: { event: "control/move", length: 4, read: (view) => ({ x: view.getUint16(3), y: view.getUint16(5) }) },
  [OP.scroll]: {
    event: "control/scroll",
    length: 5,
    read: (view) => ({ x: 0, y: 0, delta_x: view.getInt16(3), delta_y: view.getInt16(5), control_key: view.getUint8(7) !== 0 }),
  },
  [OP.keyDown]: { event: "control/keydown", length: 4, read: readKeysym },
  [OP.keyUp]: { event: "control/keyup", length: 4, read: readKeysym },
  [OP.buttonDown]: { event: "control/buttondown", length: 4, read: readCode },
  [OP.buttonUp]: { event: "control/buttonup", length: 4, read: readCode },
  [OP.touchBegin]: { event: "control/touchbegin", length: 13, read: readTouch },
  [OP.touchUpdate]: { event: "control/touchupdate", length: 13, read: readTouch },
  [OP.touchEnd]: { event: "control/touchend", length: 13, read: readTouch },
};

/** The keys the view's own buttons press, as X keysyms. */
export const KEYSYM = {
  backspace: 0xff08,
  tab: 0xff09,
  enter: 0xff0d,
  escape: 0xff1b,
  shift: 0xffe1,
  control: 0xffe3,
  home: 0xff50,
  end: 0xff57,
  pageUp: 0xff55,
  pageDown: 0xff56,
  delete: 0xffff,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
} as const;
export type NamedKey = keyof typeof KEYSYM;

/** The most characters one paste or one burst of typing sends, so a long clipboard can't flood the box's keyboard. */
export const MAX_TYPED = 2000;

/**
 * A character's X keysym: Latin-1 as itself, a line break as Enter and a tab as Tab, anything else as its Unicode keysym, which neko maps to
 * a spare key of its own. Undefined for a control character.
 */
export function keysymOf(char: string): number | undefined {
  const code = char.codePointAt(0);
  if (code === undefined) {
    return undefined;
  }
  if (char === "\n" || char === "\r") {
    return KEYSYM.enter;
  }
  if (char === "\t") {
    return KEYSYM.tab;
  }
  if (code < 0x20 || (code >= 0x7f && code < 0xa0)) {
    return undefined;
  }
  return code <= 0xff ? code : 0x01000000 + code;
}

/**
 * The key presses that type `text`: an upper-case letter with Shift held, since neko presses the key a keysym is on and an upper-case keysym
 * shares its key with the lower; anything else as it is. At most `MAX_TYPED` characters; a CRLF types one Enter.
 */
export function typed(text: string): ArrayBuffer[] {
  const messages: ArrayBuffer[] = [];
  const chars = Array.from(text.replace(/\r\n/g, "\n")).slice(0, MAX_TYPED);
  for (const char of chars) {
    const keysym = keysymOf(char);
    if (keysym === undefined) {
      continue;
    }
    const shifted = char !== char.toLowerCase() && char === char.toUpperCase();
    if (shifted) {
      messages.push(nekoInput.key(KEYSYM.shift, true));
    }
    messages.push(nekoInput.key(keysym, true), nekoInput.key(keysym, false));
    if (shifted) {
      messages.push(nekoInput.key(KEYSYM.shift, false));
    }
  }
  return messages;
}

/** One press of a named key. */
export function pressed(key: NamedKey): ArrayBuffer[] {
  return [nekoInput.key(KEYSYM[key], true), nekoInput.key(KEYSYM[key], false)];
}

/** A click of the left button where the pointer is. */
export function clicked(): ArrayBuffer[] {
  return [nekoInput.button(BUTTON.left, true), nekoInput.button(BUTTON.left, false)];
}
