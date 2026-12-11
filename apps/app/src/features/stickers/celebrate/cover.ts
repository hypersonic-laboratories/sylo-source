/**
 * The app under a celebration: while a card shows, everything beneath it is hidden from screen readers and (the web) the keyboard, and once
 * the card has gone the focus goes back where it was. ./CelebrationCover wraps the app's screens in one view and drives this; the order is
 * the logic, kept here so it's tested without a screen (./cover.test.ts):
 *
 *   const c = coverer({ active: () => document.activeElement, hide: (on) => (root.inert = on) });
 *   c.cover();     // the focus remembered first, then the app hidden (hiding drops the focus it held)
 *   c.uncover();   // the app shown first, then the focus given back (a hidden element can't take it)
 *
 * - iOS: the card's own `accessibilityViewIsModal` hides its siblings from VoiceOver; Android has no such flag, so TalkBack needs the app
 *   marked `no-hide-descendants` (./CelebrationCover); the web needs `inert`, or Tab walks out of an `aria-modal` dialog into the page.
 * - The focus is given back on the web only: iOS and Android don't say where a screen reader's focus was.
 */

/** What had focus: an element that can take it again, if it's still on the page. */
export type Focusable = { readonly isConnected?: boolean; focus?: (o?: { preventScroll?: boolean }) => void };

export type CoverPage = {
  /** What has focus now (null: nothing, or the page's body). */
  readonly active: () => Focusable | null;
  /** Hide the app from screen readers and the keyboard, or show it again. */
  readonly hide: (on: boolean) => void;
};

export function coverer(page: CoverPage): { cover: () => void; uncover: () => void } {
  let covered = false;
  let opener: Focusable | null = null;
  return {
    cover() {
      if (covered) return;
      covered = true;
      opener = page.active();
      page.hide(true);
    },
    uncover() {
      if (!covered) return;
      covered = false;
      page.hide(false);
      const back = opener;
      opener = null;
      if (back?.isConnected !== false) back?.focus?.({ preventScroll: true });
    },
  };
}
