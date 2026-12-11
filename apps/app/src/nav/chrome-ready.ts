/**
 * The shell's own chrome, held ready before the app's first screen draws: the web's icon font and the face's still picture. Both load from the network
 * or the browser's cache after the bundle runs, and a screen that drew before them showed empty circles where the sidebar's gear, search and compose
 * belong, no pin marks, and a grey disc for the avatar, filled in a beat later. The phones have these in the binary: nothing waits there (this file);
 * the web's (./chrome-ready.web.ts) waits for them, for at most `CHROME_CAP_MS`, and never hangs the app on a file that will not come.
 *
 *   const ready = useChromeReady();   // false until the chrome is in; the root layout holds its routes until it is
 */

export { CHROME_CAP_MS, settled } from "./chrome-cap";

/** Phones: the chrome is in the binary. */
export function useChromeReady(): boolean {
  return true;
}
