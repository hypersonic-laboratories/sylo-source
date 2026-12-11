// A table that can still scroll back keeps a sideways swipe that starts on it: the message's reply and the sidebar's swipe stand aside.
// Apart from the screens so the rule is tested without a device (features/chat/ui/UiTable.tsx writes these, and the two swipes read them
// in their `onTouchesMove`, which runs before either has moved far enough to take hold).
//
// Why a signal and not a gesture relation: the reply pans live in every message row and the sidebar's in the drawer, so a relation
// would need the table's gesture object in each of them; and the table must give the touch back when it sits at its left edge, where a
// rightward swipe is the reply's (or the sidebar's) as ever. The table knows both (a touch that landed on it, and how far it has scrolled).
import { GestureStateManager, State } from "react-native-gesture-handler";
import { makeMutable } from "react-native-reanimated";

import { tableOwnsSwipe } from "./swipe-arbitration";

/** 1 from the moment a finger lands on a sideways-scrolling table until it lifts. */
export const tableTouch = makeMutable(0);
/** 1 while that table is scrolled off its start, so a rightward swipe on it scrolls it back. */
export const tableAway = makeMutable(0);

/** 1 while that table has room to scroll on toward its end, so a leftward swipe on it scrolls it. */
export const tableAhead = makeMutable(0);

/** A table's pan has the finger: it says which way the table can still go (`offset` of `farthest`), for the swipes that stand aside for it. */
export function tableHolds(offset: number, farthest: number): void {
  "worklet";
  tableAway.set(offset > 2 ? 1 : 0);
  tableAhead.set(offset < farthest - 2 ? 1 : 0);
}

/** The table's pan is done with the finger, however it ended. */
export function tableLetGo(): void {
  "worklet";
  tableTouch.set(0);
  tableAway.set(0);
  tableAhead.set(0);
}

/**
 * For the `onTouchesMove` of a swipe that goes to the right (the reply's, the sidebar's): fail it while the finger is on a table that can
 * still scroll back (`toEnd`; the other way, while it can still scroll on: the time reveal's), so the table's own scroll takes the touch. A swipe that has already taken hold is left alone. True when it failed the swipe.
 */
export function yieldToTable(e: { handlerTag: number; state: number }, toEnd = true): boolean {
  "worklet";
  if (e.state === State.ACTIVE || !tableOwnsSwipe(tableTouch.get(), toEnd ? tableAway.get() : tableAhead.get())) return false;
  GestureStateManager.fail(e.handlerTag);
  return true;
}
