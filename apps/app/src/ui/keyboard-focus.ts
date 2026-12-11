/**
 * Whether a field was reached by the keyboard: `:focus-visible`'s rule, for a control that draws its own ring where the browser's can't be used
 * (a dialog's close button, focused by script as it opens). It shows the ring only where `:focus-visible` would on a button. Text fields draw
 * none: the caret says where you type, as on a phone, and the browser's own outline is switched off for them in the document.
 *
 *   installKeyboardFocus();                          // once, on the web (it listens on the document)
 *   onFocus={() => setRing(focusedByKeyboard())}     // Tab or Shift-Tab: the ring; a tap or a click: none
 *
 * - The last thing the person did decides it, as the browsers' heuristic does: a key pressed with no ⌘, Ctrl or Alt makes the next focus
 *   the keyboard's; a press of a pointer (a mouse, a finger, a pen) makes it the pointer's. Before either (the focus a screen takes as it
 *   opens), no ring. A script's focus goes with what came before it, as the browsers' does: given back after a click, no ring.
 * - A shortcut (⌘K, which opens the app on show's search) is not keyboard navigation, as for the browsers: no ring.
 * - Decided at the focus, as `:focus-visible` is: typing in a field focused by a click doesn't bring the ring.
 */

export type Modality = "none" | "keyboard" | "pointer";

/** What a key press says about the next focus: navigation is a plain key, a shortcut is one held with ⌘, Ctrl or Alt. */
export type KeyInput = { readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean };

/** The modality after a key press (`key`) or a pointer's press (`pointer`). */
export function modalityAfter(previous: Modality, input: { kind: "key"; key: KeyInput } | { kind: "pointer" }): Modality {
  if (input.kind === "pointer") return "pointer";
  const { metaKey, ctrlKey, altKey } = input.key;
  return metaKey || ctrlKey || altKey ? previous : "keyboard";
}

/** Whether a focus now shows its ring. */
export function ringOnFocus(modality: Modality): boolean {
  return modality === "keyboard";
}

let modality: Modality = "none";
let installed = false;

/** Listen on the document (the capture phase, before anything can stop the event) for what the person last did. Web only; once. */
export function installKeyboardFocus(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("keydown", (e) => (modality = modalityAfter(modality, { kind: "key", key: e })), true);
  document.addEventListener("pointerdown", () => (modality = modalityAfter(modality, { kind: "pointer" })), true);
}

/** Whether the focus happening now came from the keyboard (its ring shows). */
export function focusedByKeyboard(): boolean {
  return ringOnFocus(modality);
}
