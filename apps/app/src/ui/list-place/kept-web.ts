/** The web list's reading place, from the list's state (Legend List's `getState`), apart from React Native so it is tested as it is (./useKeptScroll.ts). */
import type { ReadingPlace } from "./place-keeper";
import type { PlaceHandle } from "./usePlaceKeeper";

export type Scrolled = {
  getState?(): {
    scroll: number;
    start: number;
    data: readonly unknown[];
    positionAtIndex(index: number): number | undefined;
    positionByKey(key: string): number | undefined;
  };
  scrollToOffset?(params: { offset: number; animated: boolean }): void;
};
export type Handle = Partial<PlaceHandle> & Scrolled;

/** The web's reading place: the row at the top of the view and how far the view sits into it. */
export function webPlace(list: Handle, keyOf: (item: unknown, index: number) => string): ReadingPlace | null {
  const state = list.getState?.();
  if (!state) return null;
  const at = Math.max(0, state.start);
  const item = state.data[at];
  const position = state.positionAtIndex(at);
  if (item === undefined || position === undefined) return null;
  return { kind: "row", key: keyOf(item, at), into: state.scroll - position };
}

/** The offset that puts a kept place back on the web, or null when its row is not in the list now. */
export function webOffset(list: Handle, place: ReadingPlace): number | null {
  const state = list.getState?.();
  if (!state) return null;
  if (place.kind === "top") return place.offset;
  if (place.kind !== "row") return null;
  const position = state.positionByKey(place.key);
  return position === undefined ? null : Math.max(0, position + place.into);
}
