/**
 * Which way the screen may turn: on the web it is the browser's own, so there is nothing to do here. The phones' version is orientation.native.ts.
 */
export function useScreenOrientation(): void {}

/**
 * While the screen that holds this is up, a phone may turn to landscape (the page of a task's browser is wider than it is tall); the rest of the app stays
 * upright, as `useScreenOrientation` keeps it. The phones' version is orientation.native.ts; the web turns with its window.
 */
export function useLandscapeAllowed(): void {}
