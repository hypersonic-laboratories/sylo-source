/**
 * Putting the keyboard away before handing the screen to the system (the microphone's permission, a photo, camera or file picker).
 * An Android keyboard that goes while another screen is in front hides with no one watching: keyboard-controller's events for it
 * land while the app is paused, and what they drive (the composer's lift, the list's room under it) is left where the keyboard was,
 * so the composer floats mid-screen with no keyboard. Hidden first, with the app in front, they are seen to the end.
 */

/** The part of keyboard-controller's module this needs, so it is tested apart from the native one. */
export type KeyboardLike = { isVisible: () => boolean; dismiss: () => Promise<void> };

/** ms to wait for the keyboard to finish hiding before going on anyway (it answers only when it had a field to hide from). */
export const KEYBOARD_DOWN_MS = 700;

/** Resolves once the keyboard is away (at once when it isn't up); never rejects, never waits longer than `ms`. */
export async function lowerKeyboard(keyboard: KeyboardLike, ms: number = KEYBOARD_DOWN_MS): Promise<void> {
  if (!keyboard.isVisible()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gone = new Promise<void>((done) => {
    timer = setTimeout(done, ms);
  });
  try {
    await Promise.race([Promise.resolve().then(() => keyboard.dismiss()), gone]);
  } catch {
    // no field to hide from, or the controller's view is gone: nothing is showing then
  } finally {
    clearTimeout(timer);
  }
}
