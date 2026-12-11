// The 500 ms rule (backend API rule 147; DESIGN-3 section 2.7): a passkey ceremony runs in the key page's frame only on a trusted click on a
// button that IntersectionObserver version 2 has reported visible, unobscured and unclipped for 500 ms before the click. A script on the app's
// origin that overlays, shrinks or fades the frame, to steer the person's tap onto the sheet, fails the check and gets the top-level window.

/** What the gate reads of one observer entry. `isVisible` is IntersectionObserver v2's: true only when nothing covers or alters the target. */
export interface VisibilityEntry {
  /** The entry's time on the performance timeline, the click event's own timebase. */
  readonly time: number;
  readonly intersectionRatio: number;
  readonly isVisible: boolean;
}

/** Watches `element` and calls `listener` for each entry; returns a function that stops. */
export type Observe = (element: unknown, listener: (entry: VisibilityEntry) => void) => () => void;

/** How long the target must have been visible before a click counts. */
export const VISIBLE_FOR_MS = 500;

/** The browser's observer with `trackVisibility`, or undefined where it has no v2 (Safari, Firefox). */
export function browserObserve(win: {
  // biome-ignore lint/style/useNamingConvention: the browser's own global names.
  readonly IntersectionObserver?: unknown;
  // biome-ignore lint/style/useNamingConvention: the browser's own global names.
  readonly IntersectionObserverEntry?: { readonly prototype: object };
}): Observe | undefined {
  const Observer = win.IntersectionObserver as
    | (new (
        callback: (entries: IntersectionObserverEntry[]) => void,
        options: IntersectionObserverInit & { trackVisibility: boolean; delay: number },
      ) => IntersectionObserver)
    | undefined;
  if (Observer === undefined || win.IntersectionObserverEntry === undefined || !("isVisible" in win.IntersectionObserverEntry.prototype)) {
    return undefined;
  }
  return (element, listener) => {
    const observer = new Observer(
      (entries) => {
        for (const entry of entries) {
          listener({ time: entry.time, intersectionRatio: entry.intersectionRatio, isVisible: (entry as unknown as { isVisible: boolean }).isVisible });
        }
      },
      { trackVisibility: true, delay: 100, threshold: [1] },
    );
    observer.observe(element as Element);
    return () => observer.disconnect();
  };
}

export class VisibilityGate {
  readonly #observe: Observe | undefined;
  #stop: (() => void) | undefined;
  #since: number | undefined;

  constructor(observe: Observe | undefined) {
    this.#observe = observe;
  }

  /** Whether the browser can report visibility at all. */
  get supported(): boolean {
    return this.#observe !== undefined;
  }

  /** When the target last became fully visible, or undefined while it is not. */
  get visibleSince(): number | undefined {
    return this.#since;
  }

  /** Watches `element` (the button), forgetting the last one. */
  watch(element: unknown): void {
    this.unwatch();
    this.#since = undefined;
    this.#stop = this.#observe?.(element, (entry) => {
      if (entry.isVisible && entry.intersectionRatio >= 1) {
        this.#since ??= entry.time;
      } else {
        this.#since = undefined;
      }
    });
  }

  unwatch(): void {
    this.#stop?.();
    this.#stop = undefined;
    this.#since = undefined;
  }

  /** Whether a click may start a ceremony in the frame: a trusted event, the browser reports visibility, and the target has been visible for
   * at least 500 ms before the click. */
  clickAllowed(event: { readonly timeStamp: number; readonly isTrusted: boolean }): boolean {
    return this.supported && this.#since !== undefined && event.isTrusted && event.timeStamp - this.#since >= VISIBLE_FOR_MS;
  }
}
