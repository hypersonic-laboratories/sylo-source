// The keys `press` sends (the browser-box spec's `keys` type), as the DevTools protocol's key events on a US keyboard: what a person's key
// down and key up would be, with the text a printable key types.

export interface KeyEvent {
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
  /** The text it types; none for a key that types nothing, or with Ctrl or Alt held. */
  readonly text?: string;
  /** The DevTools protocol's modifier bits: Alt 1, Ctrl 2, Shift 8. */
  readonly modifiers: number;
}

const NAMED: Readonly<Record<string, readonly [key: string, code: string, keyCode: number, text?: string]>> = {
  enter: ["Enter", "Enter", 13, "\r"],
  tab: ["Tab", "Tab", 9],
  space: [" ", "Space", 32, " "],
  escape: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  up: ["ArrowUp", "ArrowUp", 38],
  down: ["ArrowDown", "ArrowDown", 40],
  left: ["ArrowLeft", "ArrowLeft", 37],
  right: ["ArrowRight", "ArrowRight", 39],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  "page-up": ["PageUp", "PageUp", 33],
  "page-down": ["PageDown", "PageDown", 34],
};

// Each punctuation key: its code, its key code, and what it types with Shift on a US keyboard.
const PUNCTUATION: Readonly<Record<string, readonly [code: string, keyCode: number, shifted: string]>> = {
  "`": ["Backquote", 192, "~"],
  "-": ["Minus", 189, "_"],
  "=": ["Equal", 187, "+"],
  "[": ["BracketLeft", 219, "{"],
  "]": ["BracketRight", 221, "}"],
  "\\": ["Backslash", 220, "|"],
  ";": ["Semicolon", 186, ":"],
  "'": ["Quote", 222, '"'],
  ",": ["Comma", 188, "<"],
  ".": ["Period", 190, ">"],
  "/": ["Slash", 191, "?"],
};
/** The left Shift key, which a person's hand presses and releases around a capital or a shifted symbol, and the modifier bit it sets while down. */
export const SHIFT_KEY = { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, location: 1 } as const;
export const SHIFT_BIT = 8;
const SHIFTED_DIGITS = ")!@#$%^&*(";
const MODIFIER_BITS: Readonly<Record<string, number>> = { alt: 1, ctrl: 2, shift: 8 };

/** The key event for a `keys` value that passed `check_args`: modifiers joined by `+`, then one key. */
export function keyEvent(keys: string): KeyEvent {
  const parts = keys.split("+");
  const name = parts.pop() ?? "";
  const modifiers = parts.reduce((bits, part) => bits | (MODIFIER_BITS[part] ?? 0), 0);
  const shift = (modifiers & 8) !== 0;
  const types = (modifiers & 3) === 0;
  const withText = (text: string | undefined): { text?: string } => (types && text !== undefined ? { text } : {});
  const named = NAMED[name];
  if (named !== undefined) {
    const [key, code, windowsVirtualKeyCode, text] = named;
    return { key, code, windowsVirtualKeyCode, modifiers, ...withText(text) };
  }
  if (/^[a-z]$/.test(name)) {
    const key = shift ? name.toUpperCase() : name;
    return { key, code: `Key${name.toUpperCase()}`, windowsVirtualKeyCode: name.toUpperCase().charCodeAt(0), modifiers, ...withText(key) };
  }
  if (/^[0-9]$/.test(name)) {
    const key = shift ? (SHIFTED_DIGITS[Number(name)] ?? name) : name;
    return { key, code: `Digit${name}`, windowsVirtualKeyCode: name.charCodeAt(0), modifiers, ...withText(key) };
  }
  const [code, windowsVirtualKeyCode, shifted] = PUNCTUATION[name] ?? ["", 0, ""];
  const key = shift ? shifted : name;
  return { key, code, windowsVirtualKeyCode, modifiers, ...withText(key) };
}

// The `keys` value that types one printable character on a US keyboard, the way a person's own finger would: a letter or digit, a space, one of the
// punctuation keys, each with Shift for a capital or a shifted symbol. Undefined for a character no key of that keyboard types (an accent, an emoji,
// a character of another script), which a person would reach another way and `type` then sends as one piece of text.
const UNSHIFTED_OF_SHIFTED: ReadonlyMap<string, string> = new Map([
  ...[...SHIFTED_DIGITS].map((shifted, digit) => [shifted, String(digit)] as const),
  ...Object.entries(PUNCTUATION).map(([unshifted, [, , shifted]]) => [shifted, unshifted] as const),
]);

/** The `keys` value (`keyEvent`'s argument) whose key types `character`, or undefined when no key of a US keyboard does. */
export function keysForChar(character: string): string | undefined {
  if (character === " ") {
    return "space";
  }
  if (/^[a-z0-9]$/.test(character) || Object.hasOwn(PUNCTUATION, character)) {
    return character;
  }
  if (/^[A-Z]$/.test(character)) {
    return `shift+${character.toLowerCase()}`;
  }
  const unshifted = UNSHIFTED_OF_SHIFTED.get(character);
  return unshifted === undefined ? undefined : `shift+${unshifted}`;
}
