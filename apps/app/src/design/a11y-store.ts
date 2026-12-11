/**
 * What the system says of motion, transparency, contrast and whether the app is in front, held for ./useReducedMotion.ts, which is the one place that asks
 * the system. Apart from it so that who is told, and of what, can be tested with no device.
 *
 * Two rules keep a return to the app cheap. An answer that says what was already held tells nobody. And a hook reads one value (`reads`), never the
 * whole state: a hook that read the whole state drew its component again for any member moving, so the app coming to the front drew every component that
 * only asks about Reduce Motion, the whole transcript among them, in one commit that held the thread for seconds on a phone.
 */
/** `moreContrast`: the system asks for more contrast in any form (Android's High contrast text, iOS Increase Contrast, the browser's
 * `prefers-contrast: more` for macOS Increase Contrast and Windows contrast themes). Apart from `highTextContrast`, which only Android fills and the glass
 * tiers read (UIKit and CSS handle glass elsewhere): the picture's veil is drawn in code, so it needs the ask from every platform. */
export type A11yState = { reduceMotion: boolean; reduceTransparency: boolean; highTextContrast: boolean; moreContrast?: boolean; appState: string };
export type A11yOverrides = { reduceMotion?: boolean | null; reduceTransparency?: boolean | null };

export function createA11yStore(initial: A11yState, changed: () => void = () => {}) {
  let state = initial;
  let overrides: A11yOverrides = {};
  const listeners = new Set<() => void>();
  const tell = () => {
    changed();
    for (const listener of [...listeners]) listener();
  };
  return {
    /** Takes what the system said; tells only when it differs from what was held. */
    emit(next: Partial<A11yState>): void {
      const keys = Object.keys(next) as (keyof A11yState)[];
      if (keys.every((key) => state[key] === next[key])) return;
      state = { ...state, ...next };
      tell();
    },
    override(next: A11yOverrides): void {
      overrides = { ...overrides, ...next };
      tell();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** One value each, a boolean or null: what a hook hands `useSyncExternalStore`, so it draws again only when its own value moved. */
    reads: {
      reduceMotion: (): boolean => overrides.reduceMotion ?? state.reduceMotion,
      /** The system's own Reduce Motion, whatever a dev build forces. */
      systemMotion: (): boolean => state.reduceMotion,
      systemTransparency: (): boolean => state.reduceTransparency,
      forcedTransparency: (): boolean | null => overrides.reduceTransparency ?? null,
      highTextContrast: (): boolean => state.highTextContrast,
      /** Any platform's ask for more contrast (Android's High contrast text counts). */
      moreContrast: (): boolean => state.highTextContrast || state.moreContrast === true,
      /** In the background. `inactive` is not away: Split View leaves a visible app inactive. */
      away: (): boolean => state.appState === "background",
    },
  };
}
