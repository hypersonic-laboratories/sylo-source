/**
 * The composer's height as the chat's list hears it (./Transcript.tsx): only what the list acts on. A layout at the height it already had, or at 0 (a hidden
 * tab lays the composer out at 0: Android and the web's headless tabs use display: none), is nothing; anything else is the new height, and whether it grew.
 */

/** Below this a change of the composer's height is a rounding of its layout, not a line typed. */
export const COMPOSER_GROW_SLOP = 1;

export type ComposerStep = { readonly height: number; readonly grew: boolean };

export function composerStep(was: number, height: number): ComposerStep | null {
  if (!(height > 0) || height === was) return null;
  return { height, grew: height > was + COMPOSER_GROW_SLOP };
}
