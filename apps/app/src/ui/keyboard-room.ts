/** How far (dp) the keyboard's top reaches up into a box whose bottom edge is at `bottom`, in the same screen coordinates; nothing when the keyboard is below it. */
export function keyboardRoom(bottom: number, keyboardTop: number): number {
  return Math.max(0, Math.round(bottom - keyboardTop));
}
