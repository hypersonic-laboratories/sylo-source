/** A rule of Remote's composer, apart from the screen so it is tested without one. */

/**
 * Whether the field takes focus again after a chip's sheet closes. The sheet's own window takes focus from the field and puts the keyboard away; raising it
 * again is right only if it was up when the sheet opened. A browser has no keyboard to raise, so the field is simply focused again.
 */
export function refocusAfterSheet(input: { readonly web: boolean; readonly keyboardWasUp: boolean }): boolean {
  return input.web || input.keyboardWasUp;
}
