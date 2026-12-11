/**
 * How many apps this window docks, and how many it draws. A phone's tab bar holds five and draws five (an iPhone's system bar adds a More tab past
 * that), or six on Android, whose bar is ours to size. Beside the rail a window docks as many as the
 * rail's height holds (nav/sylonav/rail-fit.ts) and draws every docked app, scrolling when it is shorter than that: the record holds what the person
 * docked, and no window shows less of it than it has. The number is a window's, never the record's: the same record is five apps on a phone and more on a
 * desktop (apps spec, rules 4 and 6).
 */
import { TAB_BAR_MAX } from "./apps";
import type { Surface } from "./surface";
import { railRoom } from "./sylonav/rail-fit";

/**
 * What a window docks and draws (nav/dock-room.ts says which is which): `room` is how many apps a Pin or an Add may fill its dock to, `draws` how many of the
 * record's tabs it shows. A phone's tab bar holds five and draws five; a wide window's rail docks what its height holds and draws every one.
 */
export type Dock = { readonly room: number; readonly draws: number };
/** A phone's tab bar: the dock a caller gets that does not say. */
export const BAR_DOCK: Dock = { room: TAB_BAR_MAX, draws: TAB_BAR_MAX };
/** What Android's tab bar holds: one more than an iPhone's. */
export const ANDROID_BAR = 6;

/**
 * The dock of a window of this `surface` and height. `docksMany` is whether the server on this connection keeps more than five docked apps (client protocol
 * 1.232, `DOCK_MINOR`): an older one refuses the whole list that names a sixth, so a rail docks at most what a bar does there and never writes more, and
 * neither does a bar that holds more than five. `bar` is how many a tab bar holds on this device (five unless said: `ANDROID_BAR` on Android).
 */
export function dockOf(surface: Surface, windowH: number, docksMany = true, bar: number = TAB_BAR_MAX): Dock {
  if (surface === "rail") return { room: docksMany ? railRoom(windowH) : Math.min(railRoom(windowH), TAB_BAR_MAX), draws: Number.POSITIVE_INFINITY };
  const holds = docksMany ? bar : Math.min(bar, TAB_BAR_MAX);
  return holds === TAB_BAR_MAX ? BAR_DOCK : { room: holds, draws: holds };
}
