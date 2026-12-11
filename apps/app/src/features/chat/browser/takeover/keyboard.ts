// The phone's keyboard into the page: a hidden text field holds the keyboard, and what changes in it is
// sent to the page as keys. The field always starts with a sentinel character, so a Backspace on an empty field still changes it and is seen.
// Each change is compared with the last: the part both share stays, one Backspace goes for every character that left, and what was added
// is typed. Nothing the person types is shown in the app's own screen; it appears in the page's own field.
import { MAX_TYPED, nekoInput, pressed, typed } from "../../../../core/browser/input";

/** The first character of the hidden field, which is never sent. */
export const SENTINEL = "\u200B";
/** The field is emptied (back to its sentinel) when it holds this many characters, so it never grows without end. */
const RESET_AT = 400;

export interface Edit {
  /** What the field should hold now, when it must change. */
  readonly value?: string;
  readonly messages: ArrayBuffer[];
}

/** What a change of the hidden field, from `before` to `after`, sends the page. */
export function edit(before: string, after: string): Edit {
  // The sentinel is gone: Backspace was pressed on an empty field.
  if (!after.startsWith(SENTINEL)) {
    return { value: SENTINEL, messages: pressed("backspace") };
  }
  const was = Array.from(before.slice(SENTINEL.length));
  const now = Array.from(after.slice(SENTINEL.length));
  let same = 0;
  while (same < was.length && same < now.length && was[same] === now[same]) {
    same++;
  }
  const messages: ArrayBuffer[] = [];
  for (let i = same; i < was.length; i++) {
    messages.push(...pressed("backspace"));
  }
  messages.push(...typed(now.slice(same).join("")));
  return now.length >= RESET_AT ? { value: SENTINEL, messages } : { messages };
}

/** Keys that go straight to the page when a hardware keyboard presses them (the web and the desktop app, and a phone's attached one). */
// Backspace is not here: it comes through the hidden field, whose sentinel makes every one a change, so a key and a change never send it twice.
const NAMED: Readonly<Record<string, number>> = {
  Enter: 0xff0d,
  Tab: 0xff09,
  Escape: 0xff1b,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  Home: 0xff50,
  End: 0xff57,
  PageUp: 0xff55,
  PageDown: 0xff56,
  Delete: 0xffff,
};
const MODIFIERS: Readonly<Record<string, number>> = { Control: 0xffe3, Shift: 0xffe1, Alt: 0xffe9, Meta: 0xffe7 };

export interface KeyLike {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
}

/**
 * The page's keys for a hardware key press, or none: letters and digits come through the hidden field (so an input method's text is one
 * edit), but the named keys, and a letter held with Ctrl or Command (a shortcut: select all, copy), go as keys, each a press and release,
 * which a held key repeats. Command is sent as Ctrl, since the box is a Linux Chrome.
 */
export function chord(event: KeyLike): ArrayBuffer[] | undefined {
  if (event.isComposing) {
    return undefined;
  }
  const named = NAMED[event.key];
  const shortcut = (event.ctrlKey === true || event.metaKey === true) && event.key.length === 1;
  const control = MODIFIERS.Control as number;
  const shift = MODIFIERS.Shift as number;
  if (shortcut) {
    const letter = event.key.toLowerCase().codePointAt(0) as number;
    return [nekoInput.key(control, true), nekoInput.key(letter, true), nekoInput.key(letter, false), nekoInput.key(control, false)];
  }
  if (named === undefined) {
    return undefined;
  }
  // Shift changes what Tab, Enter and the arrows do (back a field, a line break, a selection); the other named keys ignore it.
  const withShift = event.shiftKey === true;
  return [
    ...(withShift ? [nekoInput.key(shift, true)] : []),
    nekoInput.key(named, true),
    nekoInput.key(named, false),
    ...(withShift ? [nekoInput.key(shift, false)] : []),
  ];
}

export { MAX_TYPED };
