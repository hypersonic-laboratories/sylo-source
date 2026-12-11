// A window view's input (the browser-box spec, change `window-views`): the JSON events a view of pictures sends (the client's `controlEvent`, neko's own
// `control/*` events) turned into DevTools input for one tab and sent through that tab's own session alone. Only the four methods of `InputMethod`
// are ever sent; a key outside the keysym list here is dropped, and nothing here reads the page. The caller decides whose input it is (only the view
// that holds the window); this module never sees a message of a view that does not.
import { keyEvent, keysForChar } from "./keys.ts";

/** The only DevTools input methods a window view uses. */
export type InputMethod = "Input.dispatchMouseEvent" | "Input.dispatchKeyEvent" | "Input.insertText" | "Input.dispatchTouchEvent";

/** Sends one input command into the tab the caller named for this event. */
export type InputSend = (method: InputMethod, params: Record<string, unknown>) => Promise<unknown>;

/** The picture's pixels in the page's: CSS pixels for one pixel of the picture, and the page's visible size in CSS pixels. */
export interface PictureSpace {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly width: number;
  readonly height: number;
}

/** The most characters a paste inserts. */
export const MAX_PASTE = 100_000;
/** CSS pixels one click of the wheel scrolls (neko's wheel counts clicks, positive upward and to the left). */
const WHEEL_PX = 100;
const MAX_WHEEL_CLICKS = 50;
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 6;
const MAX_COORDINATE = 100_000;
/** How many commands may wait for Chrome before a pointer's moves are dropped (a button or a key never is): a slow tab never piles a flood of moves up. */
const MAX_WAITING = 200;

/** The DevTools protocol's modifier bits: Alt 1, Control 2, Meta 4, Shift 8. */
const ALT = 1;
const CONTROL = 2;
const META = 4;
const SHIFT = 8;

const BUTTONS: Readonly<Record<number, readonly [name: "left" | "middle" | "right", bit: number]>> = { 1: ["left", 1], 2: ["middle", 4], 3: ["right", 2] };

/** X keysyms of the named keys, as `keys.ts` names them. */
const NAMED: Readonly<Record<number, string>> = {
  65288: "backspace",
  65289: "tab",
  65293: "enter",
  65421: "enter",
  65307: "escape",
  65535: "delete",
  65360: "home",
  65367: "end",
  65365: "page-up",
  65366: "page-down",
  65361: "left",
  65362: "up",
  65363: "right",
  65364: "down",
};

interface Modifier {
  readonly bit: number;
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
}
const SHIFT_KEY: Modifier = { bit: SHIFT, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 };
const CONTROL_KEY: Modifier = { bit: CONTROL, key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 };
const ALT_KEY: Modifier = { bit: ALT, key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18 };
const META_KEY: Modifier = { bit: META, key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91 };
/** X keysyms of the modifier keys (Shift, Control, Alt, Meta and Super, left and right). */
const MODIFIERS: Readonly<Record<number, Modifier>> = {
  65505: SHIFT_KEY,
  65506: SHIFT_KEY,
  65507: CONTROL_KEY,
  65508: CONTROL_KEY,
  65513: ALT_KEY,
  65514: ALT_KEY,
  65511: META_KEY,
  65512: META_KEY,
  65515: META_KEY,
  65516: META_KEY,
};

const TOUCH_PHASE: Readonly<Record<string, string>> = { "control/touchbegin": "touchStart", "control/touchupdate": "touchMove" };

/** What Control or Meta with a letter does in a field, as the editing commands Chrome runs for a key event that carries them. */
const COMMANDS: Readonly<Record<string, string>> = { a: "selectAll", c: "copy", x: "cut", z: "undo", y: "redo" };

/** The character an X keysym types: Latin-1 as itself, a Unicode keysym (0x01000000 + code point) as that character; undefined for any other. */
export function characterOf(keysym: number): string | undefined {
  if ((keysym >= 0x20 && keysym <= 0x7e) || (keysym >= 0xa0 && keysym <= 0xff)) {
    return String.fromCharCode(keysym);
  }
  if (keysym >= 0x01000100 && keysym <= 0x0110ffff) {
    const code = keysym - 0x01000000;
    return code >= 0xd800 && code <= 0xdfff ? undefined : String.fromCodePoint(code);
  }
  return undefined;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

interface KeyInfo {
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
}

export class WindowInput {
  #mods = 0;
  #buttons = 0;
  /** Where the pointer is, in the page's CSS pixels: a wheel turns there. */
  #pointer: { x: number; y: number } | undefined;
  #click: { button: string; at: number; x: number; y: number; count: number } | undefined;
  readonly #keys = new Map<number, KeyInfo>();
  readonly #touches = new Map<number, { x: number; y: number }>();
  /** What `clipboard/set` last said: text a Control or Meta with V inserts. Never sent anywhere else. */
  #clipboard: string | undefined;
  /** Commands go one at a time, in order. */
  #queue: Promise<unknown> = Promise.resolve();
  #waiting = 0;

  /** The text the view's device put on the box's clipboard. */
  setClipboard(text: string): void {
    this.#clipboard = text.slice(0, MAX_PASTE);
  }

  /** Whether any button, key or finger is still down. */
  get pressed(): boolean {
    return this.#buttons !== 0 || this.#keys.size > 0 || this.#touches.size > 0;
  }

  /**
   * One of the events of a view of pictures, sent into the tab `send` is bound to. An event that is not one of the input events, or is not whole,
   * does nothing. Resolves once what it sent has been sent.
   */
  handle(event: string, payload: Readonly<Record<string, unknown>>, space: PictureSpace, send: InputSend): Promise<void> {
    if (this.#waiting >= MAX_WAITING && (event === "control/move" || event === "control/touchupdate")) {
      return Promise.resolve();
    }
    this.#waiting += 1;
    const run = this.#queue
      .then(() => this.#event(event, payload, space, send))
      .catch(() => undefined)
      .finally(() => {
        this.#waiting -= 1;
      });
    this.#queue = run;
    return run as Promise<void>;
  }

  /** Control goes back: whatever is still down comes up, so no page is left with a button or a key held. */
  release(send: InputSend): Promise<void> {
    const run = this.#queue
      .then(async () => {
        const at = this.#pointer ?? { x: 0, y: 0 };
        if (this.#buttons !== 0) {
          for (const [name, bit] of Object.values(BUTTONS)) {
            if ((this.#buttons & bit) !== 0) {
              this.#buttons &= ~bit;
              await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: name, buttons: this.#buttons, clickCount: 1 });
            }
          }
        }
        for (const [keysym, info] of this.#keys) {
          this.#keys.delete(keysym);
          await send("Input.dispatchKeyEvent", { type: "keyUp", ...info, modifiers: 0 });
        }
        if (this.#touches.size > 0) {
          this.#touches.clear();
          await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.#mods = 0;
        this.#buttons = 0;
        this.#pointer = undefined;
        this.#click = undefined;
        this.#clipboard = undefined;
        this.#keys.clear();
        this.#touches.clear();
      });
    this.#queue = run;
    return run as Promise<void>;
  }

  async #event(event: string, payload: Readonly<Record<string, unknown>>, space: PictureSpace, send: InputSend): Promise<void> {
    switch (event) {
      case "control/move": {
        const at = this.#at(payload, space);
        if (at !== undefined) {
          this.#pointer = at;
          await this.#mouse(send, "mouseMoved", at, { button: this.#buttons === 0 ? "none" : "left" });
        }
        return;
      }
      case "control/buttondown":
      case "control/buttonup":
        return this.#button(event === "control/buttondown", payload.code, space, send);
      case "control/scroll":
        return this.#wheel(payload, space, send);
      case "control/keydown":
      case "control/keyup":
        return this.#key(event === "control/keydown", payload.keysym, send);
      case "control/touchbegin":
      case "control/touchupdate":
      case "control/touchend":
        return this.#touch(event, payload, space, send);
      default:
        return;
    }
  }

  // Picture pixels to the page's CSS pixels.
  #at(payload: Readonly<Record<string, unknown>>, space: PictureSpace): { x: number; y: number } | undefined {
    const { x, y } = payload;
    if (!finite(x) || !finite(y) || Math.abs(x) > MAX_COORDINATE || Math.abs(y) > MAX_COORDINATE) {
      return undefined;
    }
    return { x: Math.min(space.width, Math.max(0, x * space.scaleX)), y: Math.min(space.height, Math.max(0, y * space.scaleY)) };
  }

  async #mouse(send: InputSend, type: string, at: { x: number; y: number }, more: Record<string, unknown> = {}): Promise<void> {
    await send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, buttons: this.#buttons, modifiers: this.#mods, ...more });
  }

  async #button(down: boolean, code: unknown, space: PictureSpace, send: InputSend): Promise<void> {
    const found = finite(code) ? BUTTONS[code] : undefined;
    if (found === undefined) {
      return;
    }
    const [button, bit] = found;
    const at = this.#pointer ?? { x: space.width / 2, y: space.height / 2 };
    if (down) {
      const now = Date.now();
      const last = this.#click;
      const again =
        last !== undefined && last.button === button && now - last.at <= DOUBLE_CLICK_MS && Math.hypot(last.x - at.x, last.y - at.y) <= DOUBLE_CLICK_PX;
      this.#click = { button, at: now, x: at.x, y: at.y, count: again ? last.count + 1 : 1 };
      this.#buttons |= bit;
      await this.#mouse(send, "mousePressed", at, { button, clickCount: this.#click.count });
    } else if ((this.#buttons & bit) !== 0) {
      this.#buttons &= ~bit;
      await this.#mouse(send, "mouseReleased", at, { button, clickCount: this.#click?.count ?? 1 });
    }
  }

  async #wheel(payload: Readonly<Record<string, unknown>>, space: PictureSpace, send: InputSend): Promise<void> {
    const { delta_x: dx, delta_y: dy } = payload;
    if (!finite(dx) || !finite(dy)) {
      return;
    }
    const clicks = (value: number): number => Math.min(MAX_WHEEL_CLICKS, Math.max(-MAX_WHEEL_CLICKS, value));
    const at = this.#pointer ?? { x: space.width / 2, y: space.height / 2 };
    // neko's wheel is positive upward and to the left, the page's is positive downward and to the right.
    await this.#mouse(send, "mouseWheel", at, { deltaX: -clicks(dx) * WHEEL_PX, deltaY: -clicks(dy) * WHEEL_PX, button: "none" });
  }

  async #key(down: boolean, keysym: unknown, send: InputSend): Promise<void> {
    if (!finite(keysym) || !Number.isInteger(keysym)) {
      return;
    }
    const modifier = MODIFIERS[keysym];
    if (modifier !== undefined) {
      this.#mods = down ? this.#mods | modifier.bit : this.#mods & ~modifier.bit;
      await this.#sendKey(send, down, keysym, modifier);
      return;
    }
    if (!down) {
      const info = this.#keys.get(keysym);
      if (info !== undefined) {
        this.#keys.delete(keysym);
        await send("Input.dispatchKeyEvent", { type: "keyUp", ...info, modifiers: this.#mods });
      }
      return;
    }
    const name = NAMED[keysym];
    if (name !== undefined) {
      const { text, key, code, windowsVirtualKeyCode } = keyEvent(name);
      await this.#sendKey(send, true, keysym, { key, code, windowsVirtualKeyCode }, (this.#mods & (CONTROL | ALT | META)) === 0 ? text : undefined);
      return;
    }
    const character = characterOf(keysym);
    if (character === undefined) {
      return;
    }
    if ((this.#mods & (CONTROL | META)) !== 0) {
      await this.#shortcut(send, keysym, character);
      return;
    }
    const keys = keysForChar(character);
    if (keys === undefined || (this.#mods & ALT) !== 0) {
      // A character no key of a US keyboard types is text, as a pasted one is.
      await send("Input.insertText", { text: character });
      return;
    }
    // (a capital or a shifted symbol is the shifted key, whether or not the device pressed Shift before it)
    const { code, windowsVirtualKeyCode, modifiers } = keyEvent(keys);
    await this.#sendKey(send, true, keysym, { key: character, code, windowsVirtualKeyCode }, character, modifiers);
  }

  // Control or Meta with a letter: V inserts what the view's device put on the clipboard, the rest of the editing keys run their commands.
  async #shortcut(send: InputSend, keysym: number, character: string): Promise<void> {
    const letter = character.toLowerCase();
    if (letter === "v") {
      if (this.#clipboard !== undefined && this.#clipboard !== "") {
        await send("Input.insertText", { text: this.#clipboard });
      }
      return;
    }
    const command = letter === "z" && (this.#mods & SHIFT) !== 0 ? "redo" : COMMANDS[letter];
    const keys = keysForChar(letter);
    const { key, code, windowsVirtualKeyCode } = keys === undefined ? { key: character, code: "", windowsVirtualKeyCode: 0 } : keyEvent(keys);
    this.#keys.set(keysym, { key, code, windowsVirtualKeyCode });
    await send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      code,
      windowsVirtualKeyCode,
      modifiers: this.#mods,
      ...(command === undefined ? {} : { commands: [command] }),
    });
  }

  async #sendKey(send: InputSend, down: boolean, keysym: number, info: KeyInfo, text?: string, extra = 0): Promise<void> {
    if (!down) {
      this.#keys.delete(keysym);
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...info, modifiers: this.#mods });
      return;
    }
    const repeat = this.#keys.has(keysym);
    this.#keys.set(keysym, info);
    await send("Input.dispatchKeyEvent", {
      type: text === undefined ? "rawKeyDown" : "keyDown",
      ...info,
      modifiers: this.#mods | extra,
      ...(text === undefined ? {} : { text }),
      ...(repeat ? { autoRepeat: true } : {}),
    });
  }

  async #touch(event: string, payload: Readonly<Record<string, unknown>>, space: PictureSpace, send: InputSend): Promise<void> {
    const { touch_id: id, pressure } = payload;
    const at = this.#at(payload, space);
    if (!finite(id) || at === undefined) {
      return;
    }
    const force = finite(pressure) ? Math.min(1, Math.max(0, pressure / 255)) : 1;
    const phase = TOUCH_PHASE[event] ?? "touchEnd";
    if (phase === "touchEnd") {
      this.#touches.delete(id);
    } else if (phase === "touchMove" && !this.#touches.has(id)) {
      return;
    } else {
      this.#touches.set(id, at);
    }
    const touchPoints = [...this.#touches].map(([each, point]) => ({ id: each, x: point.x, y: point.y, force }));
    await send("Input.dispatchTouchEvent", { type: phase, touchPoints, modifiers: this.#mods });
  }
}
