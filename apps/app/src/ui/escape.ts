/**
 * Escape on the web, one layer at a time. Each overlay that Escape closes (search, a dialog, a celebration, Chat's Select, Mepedia's
 * pick) pushes a layer while it shows; an Escape goes to the newest layer alone, and stops there, so nothing underneath closes with it.
 *
 *   useEscape(open, () => setOpen(false));                    // a modal layer: takes Escape from anywhere, a field included
 *   useEscape(selecting, end, { fromField: false });         // a mode under the page's fields: a field's own Escape stays the field's
 *
 * - One listener, on the document in the capture phase: react-native-web's TextInput stops its keys from bubbling, so a listener that
 *   waits for the bubble never hears an Escape typed in a field (search's own field included).
 * - A layer can pass: its `take` returning false hands the Escape to the layer under it (the reader, when focus is elsewhere).
 * - Left alone: a key already taken (defaultPrevented: Your Sylo's panel takes its own on the way down), a key that's part of composing
 *   text (an IME), and an Escape while a react-native-web Modal is open (Settings, a dialog, a message's or a chat's menu): it lies over
 *   every layer, outside the app's root, and closes itself as the key comes up.
 * - iOS and Android have no document: the hook does nothing there, and each overlay keeps its own Back.
 */
import { useEffect, useRef } from "react";

/** What a layer does with an Escape: anything but false means it took it. */
export type EscapeTake = () => unknown;

export interface EscapeOptions {
  /** Whether an Escape typed in a text field reaches this layer. True for an overlay; false for a mode that sits under the page's fields. */
  readonly fromField?: boolean;
}

/** The parts of a keydown the stack reads: a DOM KeyboardEvent, or a test's stand-in. */
export interface EscapeKey {
  readonly key: string;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented: boolean;
  readonly target?: unknown;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

/** Where the stack listens: the document, or a test's stand-in. */
export interface EscapeTarget {
  addEventListener(type: "keydown", listener: (e: EscapeKey) => void, capture: boolean): void;
  removeEventListener(type: "keydown", listener: (e: EscapeKey) => void, capture: boolean): void;
}

type Layer = { readonly take: EscapeTake; readonly fromField: boolean };

/** Whether a key came from somewhere text is typed: an input, a text area, or anything editable (read-only words, as Select's, aren't). */
function isField(target: unknown): boolean {
  if (typeof target !== "object" || target === null) return false;
  const tag = Reflect.get(target, "tagName");
  if (tag === "INPUT" || tag === "TEXTAREA") return Reflect.get(target, "readOnly") !== true;
  return Reflect.get(target, "isContentEditable") === true;
}

/**
 * A stack of Escape layers listening on `target` while it holds any. `heldElsewhere` says when something over the stack holds Escape
 * (an open Modal), and the stack leaves the key alone.
 */
export function escapeStack(target: EscapeTarget | undefined, heldElsewhere: () => boolean = () => false) {
  const layers: Layer[] = [];
  const onKey = (e: EscapeKey) => {
    if (e.key !== "Escape" || e.isComposing === true || e.keyCode === 229 || e.defaultPrevented || heldElsewhere()) return;
    const inField = isField(e.target);
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      if (layer === undefined || (inField && !layer.fromField)) continue;
      if (layer.take() !== false) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }
  };
  return {
    /** Puts a layer on top; returns its removal. */
    push(take: EscapeTake, options: EscapeOptions = {}): () => void {
      const layer: Layer = { take, fromField: options.fromField ?? true };
      if (layers.length === 0) target?.addEventListener("keydown", onKey, true);
      layers.push(layer);
      return () => {
        const at = layers.indexOf(layer);
        if (at < 0) return;
        layers.splice(at, 1);
        if (layers.length === 0) target?.removeEventListener("keydown", onKey, true);
      };
    },
    /** How many layers it holds. */
    size: () => layers.length,
  };
}

type EscapeStack = ReturnType<typeof escapeStack>;
let shared: EscapeStack | undefined;

/**
 * Whether a react-native-web Modal is open: its dialog sits in a portal on the page's body, outside the app's root. A layer that is portalled out
 * for drawing but takes Escape through this stack (`data-escape-layer`, the Background tasks flyout) is not one, or it would block its own Escape.
 */
function modalOpen(): boolean {
  return Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some(
    (el) => el.closest("#root") === null && !el.hasAttribute("data-escape-layer"),
  );
}

/** The web app's one stack, made on first use; none where there is no document (iOS, Android). */
function sharedStack(): EscapeStack | undefined {
  if (shared === undefined && typeof document !== "undefined") shared = escapeStack(document as unknown as EscapeTarget, modalOpen);
  return shared;
}

/**
 * While `active`, Escape on the web calls `take` (the newest one at the time of the key) unless a layer pushed later takes it first.
 * The layer keeps its place while `take` changes; it goes on top again only when it turns active again.
 */
export function useEscape(active: boolean, take: EscapeTake, options: EscapeOptions = {}): void {
  const latest = useRef(take);
  useEffect(() => {
    latest.current = take;
  });
  const fromField = options.fromField ?? true;
  useEffect(() => {
    if (!active) return;
    return sharedStack()?.push(() => latest.current(), { fromField });
  }, [active, fromField]);
}
