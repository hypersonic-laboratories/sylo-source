/**
 * What a pinned list does while the keyboard moves (./useKeyboardRide.ts). The composer is a child of the chat column (./KeyboardColumn.tsx), so the
 * keyboard shortens the list from its bottom edge in the same layout pass; the list is scrolled by as much as the room it loses, which keeps its last row
 * on the composer. The library still hosts the list but is handed nothing to pad (`NO_KEYBOARD_OFFSET`) and is frozen, so nothing is counted twice.
 */

/**
 * The part of the keyboard that shortens the list: the keyboard less what the composer already clears under it (`offset`: the tab bar's room). The
 * composer's own bottom padding gives that room back as the keyboard comes up (`useComposerPad`: it moves by `offset` over the keyboard's `progress`, 0 to 1),
 * so mid-motion the list is shorter by `keyboard - offset * progress`, not by `keyboard - offset`, and the last row stays on the composer in every frame.
 */
export function keyboardRoom(keyboard: number, offset: number, progress = 1): number {
  "worklet";
  return Math.max(0, keyboard - offset * Math.min(1, Math.max(0, progress)));
}

/** An offset no keyboard reaches: keyboard-controller pads 0 under the rows for it (its padding is the keyboard less the offset, at least 0). */
export const NO_KEYBOARD_OFFSET = 100_000;

/**
 * Where a pinned list is scrolled in a frame of the keyboard's motion: by as much as the keyboard's room has changed since the motion began, so the last
 * row rides on the composer. `start`: the list's offset and the keyboard's room when the motion began; `room`: the keyboard's room in this frame.
 */
export function followTarget(start: { y: number; room: number }, room: number): number {
  "worklet";
  return Math.max(0, start.y + room - start.room);
}
