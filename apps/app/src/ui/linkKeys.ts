/**
 * Keyboard activation for words that act as a link or a button: the one place it is decided, applied by `Text` so every link in the app opens from
 * the keyboard the way a mouse click opens it (a reply's paragraph, a table cell, a block, a Mepedia page name), not each call site on its own.
 *
 * A native `<a>` or `<button>` does this itself; react-native-web draws a Text with `onPress` as a focusable span with a role, and gives it the
 * click and nothing else. Enter activates a link; Enter and Space activate a button (Space scrolls the page otherwise, so it is held back). Only a
 * key pressed on the element itself counts: one that bubbles up from a link inside it was that link's, and a modified key is a shortcut.
 */

import { controlOf, isActivationKey } from "./keyOwner";

export type KeyEvent = {
  readonly key: string;
  readonly target?: unknown;
  readonly currentTarget?: unknown;
  readonly repeat?: boolean;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly nativeEvent?: object;
  preventDefault?: () => void;
};

type Pressable = {
  onPress?: ((event: never) => void) | null;
  onKeyDown?: ((event: never) => void) | null;
  accessibilityRole?: string;
  role?: string;
};

/** The keys that activate a role: Enter for a link, Enter and Space for a button. Other roles take none (a plain Text with a press stays as it is). */
export function activatingKeys(role: string | undefined): readonly string[] {
  if (role === "link") return ["Enter"];
  if (role === "button") return ["Enter", " "];
  return [];
}

/** Whether this key press, on this element, is an activation. */
export function activates(event: KeyEvent, role: string | undefined): boolean {
  if (!activatingKeys(role).includes(event.key) || event.repeat) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return event.target === undefined || event.currentTarget === undefined || event.target === event.currentTarget;
}

/**
 * A control drawn inside another control's element keeps its Enter and Space to itself. react-native-web draws a Pressable with role "button" as a native
 * `<button>`, and a browser's button clicks itself for an Enter or a Space that bubbles up to it from the link or the button inside (owner-ui-polish-3: Space on a
 * Mepedia chip, which has no key of its own, opened its fact row's sheet; Enter opened the page and the sheet). Cancelling the key's default on the way down
 * stops that click, and it is the control's own press, not the row's, that the key then makes. Only a key pressed on the control itself, and only where a control
 * encloses it: a lone link keeps the page's own Space (it scrolls).
 */
export function keepKeyFromEnclosing(event: KeyEvent): void {
  if (!isActivationKey(event.key) || event.target === undefined || event.target !== event.currentTarget) return;
  const parent = (event.currentTarget as { parentElement?: unknown } | null | undefined)?.parentElement;
  if (controlOf(parent) !== null) event.preventDefault?.();
}

/**
 * The props of a Text or a Pressable with its keyboard activation (web only; `web` says so): its own `onKeyDown` still runs first, then an
 * activating key calls `onPress` with the key event, the way a click calls it. Without a press, or with a role that takes no key (or one not in
 * `roles`), the props come back as they were. A Pressable has its own Enter and Space for a button, but not for a link: react-native-web reads
 * `role="link"` as a native `<a>` that the browser opens by itself, and draws a `div`, so it passes `["link"]` and the Text passes both.
 */
export function withLinkKeys<P extends Pressable>(props: P, web: boolean, roles: readonly string[] = ["link", "button"]): P {
  const role = props.role ?? props.accessibilityRole;
  if (!web || !props.onPress || role === undefined || !roles.includes(role) || activatingKeys(role).length === 0) return props;
  const { onPress, onKeyDown } = props;
  const onKey = (event: KeyEvent) => {
    (onKeyDown as ((e: KeyEvent) => void) | null | undefined)?.(event);
    keepKeyFromEnclosing(event);
    if (!activates(event, role)) return;
    event.preventDefault?.();
    (onPress as (e: KeyEvent) => void)(event);
  };
  return { ...props, onKeyDown: onKey } as P;
}
