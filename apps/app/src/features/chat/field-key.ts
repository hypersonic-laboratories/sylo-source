// What a desktop key in the composer's field does, apart from the composer's other rules (./composer-rules.ts re-exports it): the web's paint stage
// (src/boot/paint/stage.ts) reads it too, and must reach no module that says a line through `t`, which would bring every language catalog with it.

/** A key's DOM fields, as react-native-web hands them to onKeyPress. */
export type FieldKey = { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number };

/** Desktop: Enter sends and Shift+Enter is a new line (a touch keyboard keeps Enter as a new line); Esc lets go of the message you reply to. */
export function fieldKey(k: FieldKey, at: { replying: boolean; finePointer: () => boolean }): "enter" | "cancel-reply" | null {
  // the input method's own keys (Esc drops a candidate, Enter picks one). WebKit: the Enter that commits one comes after compositionend,
  // isComposing false and keyCode 229
  if (k.isComposing || k.keyCode === 229) return null;
  if (k.key === "Escape") return at.replying ? "cancel-reply" : null;
  if (k.key !== "Enter" || k.shiftKey || !at.finePointer()) return null;
  return "enter";
}
