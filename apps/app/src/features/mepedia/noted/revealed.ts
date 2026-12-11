/**
 * The sensitive facts the person has shown on this visit (rule 371): one set for every place a fact is drawn, so showing it in a row shows it
 * in the sheet that opens from the row, and the other way round. Nothing is kept: the set empties when the app leaves the foreground (the
 * app switcher's snapshot never holds a shown fact, as features/vault/useSecret does for a password) and when the last screen reading it is gone.
 * No Face ID: Personal Info, which holds a passport number, shows its values with no check, and a sensitive fact is no more secret than that.
 */

export type AppStateLike = { addEventListener(type: "change", handler: (state: string) => void): { remove(): void } };

export type Reveals = {
  /** The facts shown now: a new set whenever it changes, so a screen that reads it redraws. */
  read(): ReadonlySet<string>;
  reveal(id: string): void;
  hideAll(): void;
  subscribe(listener: () => void): () => void;
  /** A screen starts reading the set; what it returns is called when the screen goes. */
  use(): () => void;
};

/** Hides everything shown when the app is no longer in the foreground; returns the way to stop listening. */
export function hideWhenAway(reveals: Pick<Reveals, "hideAll">, appState: AppStateLike): () => void {
  const sub = appState.addEventListener("change", (state) => {
    if (state !== "active") reveals.hideAll();
  });
  return () => sub.remove();
}

export function createReveals(appState?: AppStateLike): Reveals {
  let shown: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  let readers = 0;
  let stopAway: (() => void) | undefined;
  const set = (next: ReadonlySet<string>) => {
    shown = next;
    for (const listener of [...listeners]) listener();
  };
  const reveals: Reveals = {
    read: () => shown,
    reveal: (id) => {
      if (!shown.has(id)) set(new Set(shown).add(id));
    },
    hideAll: () => {
      if (shown.size > 0) set(new Set());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    use: () => {
      readers += 1;
      if (readers === 1 && appState !== undefined) stopAway = hideWhenAway(reveals, appState);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        readers -= 1;
        if (readers > 0) return;
        stopAway?.();
        stopAway = undefined;
        reveals.hideAll();
      };
    },
  };
  return reveals;
}
