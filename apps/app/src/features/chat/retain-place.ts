/**
 * Where each chat was left (the main chat, and each side chat): the first row in view and how far under the top of the list it sat, so that
 * coming back to a chat lands where it was left, with the jump-to-latest circle and its dot when newer messages arrived meanwhile. A chat left at
 * its end comes back at its end. In memory alone: a place is one session's, and the rows it names may not be held after a restart.
 */
import type { LegendListRef } from "@legendapp/list/react-native";

import { PIN_SLOP } from "./follow";

/**
 * Where a chat was left: `id` the first row in view, `offset` its top from the top of the list on screen (negative when it began above), `last` the
 * chat's last row then. The offset is what `scrollToIndex` takes as `viewOffset`: the list's own room over its first row is counted in.
 */
export type Place = {
  readonly id: string;
  readonly offset: number;
  readonly last: string | undefined;
  /** The first row that begins in view and where (see `placeOf`): what the placing stands against. Absent in a place kept before it was read so (it is `id` and `offset` then). */
  readonly begins?: Beginning;
  /** Ids of the rows around `id`, nearest first, kept across a restart: where the chat opens when `id` is no longer held. */
  readonly near?: readonly string[];
};
/** A row and how far under the top of the list it began. */
export type Beginning = { readonly id: string; readonly offset: number };

/**
 * Where a list starts when its chat is put back on screen: the row (its id, and its index as the list opens), its top's distance from the list's top, whether
 * newer rows came since. The list opens there (`initialScrollIndex`) and the Transcript holds it there, hidden, until the rows around it are measured and the
 * row stands at `offset` (Transcript.tsx `placedAtPlace`): there is no second aim from the screens.
 */
export type StartAt = {
  readonly id: string;
  readonly index: number;
  readonly offset: number;
  readonly fresh: boolean;
  readonly begins?: Beginning;
};

/** A row whose top is within this many pt above the list's top still begins in view (a position is a float, a scroll event lags the draw). */
const BEGINS_SLOP = 1;

/** A scroll within this long of a chat coming on screen is the list finding its place, not the person's: it is not kept. */
export const SETTLE_MS = 800;

const places = new Map<string, Place | null>();
const keyOf = (thread: string | null): string => thread ?? "main";

/** Where places are kept across a restart (nav/kept-places.ts binds it): ids and numbers only. Without one, places live in memory alone. */
export interface PlaceStore {
  load(key: string): Place | undefined;
  save(key: string, place: Place | null): void;
}
let store: PlaceStore | null = null;
export function bindPlaceStore(next: PlaceStore | null): void {
  store = next;
}
/** How many rows each side of the anchor are kept as its neighbours. */
const NEAR_EACH = 3;
const nearOf = (rows: readonly Row[], id: string): string[] => {
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0) return [];
  const out: string[] = [];
  for (let d = 1; d <= NEAR_EACH; d += 1) {
    const a = rows[at - d]?.id;
    const b = rows[at + d]?.id;
    if (a !== undefined) out.push(a);
    if (b !== undefined) out.push(b);
  }
  return out;
};

type Row = { readonly id: string };
type ListView = Pick<ReturnType<LegendListRef["getState"]>, "scroll" | "scrollLength" | "contentLength" | "start" | "positionAtIndex"> & {
  data: readonly unknown[];
};

/**
 * What a list looked like at `view`: where it is left. Null when it shows its end (nothing to keep). `top` is the room the list keeps over its first
 * row (its top padding, under the header): a row's position is counted from under it, and its place on screen is not.
 *
 * `id` and `offset` are the first row in view (the one the top may cut): where the list opens. `begins` is the first row that BEGINS in view: what the placing
 * stands against. Both are read from the rows' positions, never from a callback that lags the scroll and never from a size (a row the list has not drawn has none).
 * A row cut by the top is a poor thing to stand against: when it is a tall one its height is unknown on the way back (the list guesses it, and it is not drawn to be
 * measured while the place stands far down inside it), so the list put its top where it was left and showed the rows of another place, 1,400 pt further down
 * the thread (emulator). The row under it is in view and is drawn, the cut row is drawn beside it and measured, and the list holds the place while it is
 * (`placeAnchor`). Pure, so each case is tested apart.
 */
export function placeOf(view: ListView, rows: readonly Row[], spare: number, top = 0): Place | null | undefined {
  if (rows.length === 0 || view.scrollLength <= 0) return undefined;
  if (view.contentLength - spare - view.scrollLength - view.scroll <= PIN_SLOP) return null;
  const last = rows.at(-1)?.id;
  let cut: Beginning | undefined;
  for (let index = Math.max(0, view.start); index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined) break;
    const at = view.positionAtIndex(index) + top - view.scroll;
    if (at >= -BEGINS_SLOP) {
      const begins = { id: row.id, offset: at };
      return { ...(cut ?? begins), last, begins };
    }
    cut = { id: row.id, offset: at };
  }
  // no row begins in view (one tall row fills it, at the end of the chat): the row under the top is the place
  return cut === undefined ? undefined : { ...cut, last, begins: cut };
}

/**
 * How far (pt) the row a chat came back to stands below where it was left, on screen: positive when the row is too low (the list is to move down the thread by
 * that much, `scrollToOffset(scroll + error)`). Read from the rows as the list holds them now (what is measured, and the header's room as it is now), so it is
 * the same answer whatever the rows above it were guessed at when the list opened. Undefined when the list no longer holds the row or has no size yet.
 * `top` is the room the list keeps over its first row, as in `placeOf`.
 */
export function placeError(
  view: Pick<ListView, "scroll" | "scrollLength" | "positionAtIndex"> & { data: readonly unknown[] },
  at: Pick<StartAt, "id" | "offset">,
  top: number,
): number | undefined {
  if (view.scrollLength <= 0) return undefined;
  const index = view.data.findIndex((row) => (row as Row).id === at.id);
  return index < 0 ? undefined : view.positionAtIndex(index) + top - view.scroll - at.offset;
}

/** Keeps where the chat on screen is, as it is scrolled. `windowed`: a window around an old message is not a place to come back to. `top`: see `placeOf`. */
export function notePlace(thread: string | null, list: LegendListRef | null, rows: readonly Row[], spare: number, windowed: boolean, top = 0): void {
  if (list === null) return;
  const view = list.getState();
  const place = windowed ? null : placeOf(view, rows, spare, top);
  if (place === undefined) return;
  places.set(keyOf(thread), place);
  store?.save(keyOf(thread), place === null ? null : { ...place, near: nearOf(rows, place.id) });
}

/** Where a list starts, given the place kept: the row it was left at, if the chat still has it, and whether newer rows came since. Undefined: at its end. */
export function startFrom(place: Place | null | undefined, rows: readonly Row[]): StartAt | undefined {
  if (!place) return undefined;
  let index = rows.findIndex((row) => row.id === place.id);
  let offset = place.offset;
  if (index < 0) {
    // the row is not held (a restart read fewer rows): the nearest row that was beside it stands in, at the top
    const near = place.near?.find((id) => rows.some((row) => row.id === id));
    index = near === undefined ? -1 : rows.findIndex((row) => row.id === near);
    offset = 0;
    if (index < 0) return undefined;
  }
  const anchor = rows[index]?.id ?? place.id;
  // newer rows came only if the row that was last is still there with rows after it (a chat's rows read another way are not new)
  const last = rows.findIndex((row) => row.id === place.last);
  const begins =
    offset === place.offset && anchor === place.id && place.begins !== undefined && rows.some((row) => row.id === place.begins?.id) ? place.begins : undefined;
  return { id: anchor, index, offset, fresh: last >= 0 && last < rows.length - 1, ...(begins === undefined ? {} : { begins }) };
}

/** Where the list of `thread`'s chat starts: where it was left, or undefined (at its end). */
export function startAt(thread: string | null, rows: readonly Row[]): StartAt | undefined {
  const key = keyOf(thread);
  if (!places.has(key)) {
    const loaded = store?.load(key);
    if (loaded !== undefined) places.set(key, loaded);
  }
  return startFrom(places.get(key), rows);
}

/** The row the placing stands against: the first row that began in view when the chat was left, else the row the list opens at. */
export function aimAt(start: StartAt): Beginning {
  return start.begins ?? { id: start.id, offset: start.offset };
}

/** Forgets every place (the tests start clean; a signed-out device keeps none). */
export function forgetPlaces(): void {
  places.clear();
  store = null;
}
