/**
 * Where a list was being read, kept through a layout that moves under it. Pure (no React Native, no clock of its own), so every case is tested apart
 * (./place-keeper.test.ts) and against a simulated list (./list-sim.ts); the hook that drives a real list is the only other thing that calls it.
 *
 * The model, in short. The place is recorded only while the list is at rest (after a drag or a fling, after a scroll the app made has landed, and
 * after a layout has settled). It is never read when a change is noticed: by then native may have laid out already, the scroll view may have clamped,
 * and what is read is half a change. A change of any cause (the text size or the width, the list's own size, its header or padding, a burst of row
 * sizes) opens a SESSION that holds the rest place; a change while a session is open extends it and keeps the SAME place, so overlapping changes are
 * one session and a second flip does not re-record from the first one's wreckage. While the session is open the caller re-applies the place on every
 * layout pass, as an absolute position and not as a difference from a remembered offset. The session ends when the layout has been quiet for
 * `SETTLE_MS`, when a person takes over (a drag), when the app asks for a scroll of its own (a jump, a send), or when the list is scrolled by anything that is not
 * the hold's own write (`moved`: a wheel notch, a key, the scroll bar, TalkBack). The place is recorded again once the list is still.
 */

/** Where the list was being read: its end, or a row and how far into it the top of the viewport sat. */
export type ReadingPlace =
  | { kind: "end" }
  /** The top of the screen is above the first row (in the header, or the padding): an offset from the top of the content, which a header that changes size never moved. */
  | { kind: "top"; offset: number }
  | {
      kind: "row";
      key: string;
      /** px from the row's top to the viewport's top; the header and the padding are NOT part of it, so a header that changes size does not move it. */
      into: number;
      /**
       * The height of the row when the place was read. The row is as tall as its text is, so a change of the text size or the width (a layout change) makes `into`
       * mean another line: the list holds the SAME SHARE of the row (`intoAfter`), the line the reader was on, and not the same count of px.
       */
      size?: number;
      /** The keys on either side when the place was read: where to fall back to if the row goes. */
      before?: string;
      after?: string;
    };

/**
 * px from the top of a row to the top of the viewport once the row's height has changed from `from` (when the place was read) to `now` (measured again at the
 * new layout): the same share of the row, which is the same line of its text. Both unknown or empty: the px it was.
 */
export function intoAfter(into: number, from: number | undefined, now: number | undefined): number {
  return from !== undefined && now !== undefined && from > 0 && now > 0 ? (into * now) / from : into;
}

/** What changed under the list. */
export type ChangeCause = "epoch" | "viewport" | "header" | "padding" | "rows" | "data";

/** How long the layout must be quiet (no change of any cause) before the place is let go and read again. */
export const SETTLE_MS = 400;

export interface PlaceKeeper {
  /** Records the place of a list at rest. Ignored while a session is open (the layout is moving), and a missing place changes nothing. */
  sample(place: ReadingPlace | null, now: number): void;
  /** The place of the list when it was last at rest, if one is known. */
  rest(): ReadingPlace | null;
  /**
   * Something changed. The first change opens a session that holds the rest place (`opened`); a later one extends it and holds the same place.
   * `place` is null when there is nothing to hold (no rest place yet): the session still opens, so that nothing is recorded while the layout moves.
   *
   * A session that opens never holds nothing where there is a place to hold. When no rest place is known (the app scrolled the list or a person did, and it has
   * not been still since: a reply that keeps scrolling the list never lets it be read) `current` reads the place the list is at now. That read can be half a
   * change, which is why it is only the last resort; a session that held nothing left the list to lay itself out again and, with the keyboard down, a transcript
   * that was empty (the scroll position past the end of rows that had just been measured again).
   */
  change(cause: ChangeCause, now: number, current?: () => ReadingPlace | null): { opened: boolean; place: ReadingPlace | null };
  /** The place to put back on this layout pass: only while a session is open and holds one. */
  pass(now: number): ReadingPlace | null;
  /** A person took over (a drag began): the session ends and the rest place is forgotten until the next sample. */
  gesture(): void;
  /** The app scrolls on its own (scrollTo, a jump to the latest, a send): the session ends and the rest place is forgotten until the next sample. */
  scrollRequest(): void;
  /**
   * The list was scrolled by something that is neither a drag nor the list's own hold (a wheel notch, a key, a scroll bar, TalkBack, the follower): the place that was
   * recorded is where the list WAS, so it is forgotten and a session that holds it ends. Whatever scrolls the list wins against a hold, whatever the input.
   */
  moved(): void;
  /** True, once, when the session has just settled (no change for the settle time). The caller lets go of the place and records the settled list. */
  tick(now: number): boolean;
  isOpen(): boolean;
  /** The place to apply when rows came and went: the end stays the end; a row that is gone falls back to the neighbour it had, and into 0. */
  resolve(place: ReadingPlace, hasKey: (key: string) => boolean): ReadingPlace;
}

/**
 * The end of a list is held like any place, unless its owner follows the end itself (`keepEnd` false: a chat, whose follower and pin are the one mover of its end,
 * apps/app/src/features/chat/useEndFollower.ts). The keeper then never records or holds it: a place recorded as "the end" goes stale the moment a reader scrolls away
 * without the keeper hearing of it (the list swallows a scroll event that comes inside the window of its own correction), after which a layout change would carry the
 * reader back to the end. A list sampled at its end has then no rest place; it is read where it is when a change comes, and only if that is a row.
 */
export function createPlaceKeeper(opts: { settleMs?: number; keepEnd?: () => boolean } = {}): PlaceKeeper {
  const settleMs = opts.settleMs ?? SETTLE_MS;
  const holdable = (place: ReadingPlace | null | undefined): ReadingPlace | null =>
    place && (place.kind !== "end" || (opts.keepEnd?.() ?? true)) ? place : null;
  let rest: ReadingPlace | null = null;
  let held: ReadingPlace | null = null;
  let open = false;
  let lastChange = 0;

  const close = (): void => {
    open = false;
    held = null;
  };

  return {
    sample(place) {
      if (open) return;
      // a list at its end that has no end to keep has no place (the end forgets the one recorded before it); a missing place changes nothing
      if (place) rest = holdable(place);
    },
    rest: () => rest,
    change(_cause, now, current) {
      lastChange = now;
      if (open) return { opened: false, place: held };
      open = true;
      held = rest ?? holdable(current?.());
      return { opened: true, place: held };
    },
    pass: () => (open ? held : null),
    gesture() {
      close();
      rest = null;
    },
    scrollRequest() {
      close();
      rest = null;
    },
    moved() {
      close();
      rest = null;
    },
    tick(now) {
      if (!open || now - lastChange < settleMs) return false;
      close();
      return true;
    },
    isOpen: () => open,
    resolve(place, hasKey) {
      if (place.kind !== "row" || hasKey(place.key)) return place;
      for (const key of [place.before, place.after]) {
        if (key !== undefined && hasKey(key)) return { kind: "row", key, into: 0 };
      }
      return place;
    },
  };
}
