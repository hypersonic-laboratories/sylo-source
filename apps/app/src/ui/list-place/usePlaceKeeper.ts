/**
 * Keeps ONE reading place through everything that lays a list out again at once (the system text size, a rotation, a resized window, a header or a
 * composer that changes size), and is the only thing in the app that holds a place, lets one go or asks a list to measure its rows again.
 *
 * The place (./place-keeper.ts) is recorded while the list is at rest: when a drag or a fling has ended and the list has been still, when a scroll the app
 * made has landed, and when a relayout has settled. It is never read when a change is noticed: by then native may have laid out already and the scroll
 * view clamped, and what is read is half a change. A change of any cause opens a session that HOLDS the rest place: the list (Legend List, patched, or a
 * plain scroll view through `PlaceScrollView`) puts it back as an absolute position on every layout pass until the layout has been quiet for
 * `SETTLE_MS`, a person drags, or the app scrolls the list itself. The count of layout changes (../layout-epoch.ts) is what triggers the first, so
 * 1.0 -> 2.0 -> 1.0 in one breath is two changes and not none.
 *
 * On the web the browser keeps a place across a resize by itself, so this is nothing there.
 */
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";

import { useScreenFocused } from "@/design/useReducedMotion";
import { useLayoutKey } from "../useLayoutKey";
import { type ChangeCause, createPlaceKeeper, type PlaceKeeper, type ReadingPlace, SETTLE_MS } from "./place-keeper";
import { relayoutAt } from "./relayout";

/** What happened to a list that the keeper cares about: the layout causes of ./place-keeper.ts, and what a person or the app did to the scroll. */
export type PlaceEvent = ChangeCause | "dragbegin" | "dragend" | "momentum" | "scroll" | "scrollrequest" | "taken" | "keepshift";

/** The part of a list the keeper drives: Legend List's ref (patched, see patches/@legendapp__list@3.6.0.patch) or `PlaceScrollView`'s stand-in. */
export type PlaceHandle = {
  /** The place the list is at now: its end, or the row at the top and how far into it the top sits. Null when it cannot say. */
  getPlace(): ReadingPlace | null;
  /**
   * Puts this place back on every layout pass until `releasePlace`, a drag or a scroll request. `relayout`: the layout itself changed (the text size, the width),
   * so the rows are about to be another height and the place keeps the line the reader was on in its row (`intoAfter`), not the same px into it.
   */
  holdPlace(place: ReadingPlace, options?: { relayout?: boolean }): void;
  releasePlace(): void;
  /**
   * Calls `listener` for every event above (`shift` carries `detail`: the points the list moves its offset by to keep the reader's place, before the scroll event that
   * shows it); returns the way to stop. `taken`: the list was scrolled by something that is not a drag and not the hold's own write
   * (a wheel notch, a key, the scroll bar, TalkBack) while it held a place: the hold is already let go, and must not be put back.
   */
  listenPlace(listener: (event: PlaceEvent, detail?: number) => void): () => void;
  /**
   * Ends a scroll the app asked for that is still in flight: the layout changed, so its target means nothing now, and a list left to it draws every row far from
   * where it is (Legend List parks the list's adjustments until the scroll lands, and a target that moved is never reached). A list that has none leaves it out.
   */
  supersedeScroll?(): void;
  /** Measure every row again (kept as estimates meanwhile); a list that has no measured rows leaves it out. */
  clearCaches?(options?: { mode?: "sizes" | "full" }): void;
};

/** What the owner of a list tells its keeper, in a ref the owner fills once everything it reads is declared (a list's owner has the follower below the hook). */
export type PlaceKeeperOptions = {
  /**
   * The owner's follower and pin are the one mover of the list's END (a chat): the keeper never records or holds the end, only a row place, and only while the owner
   * lets it hold (`canHold`). A list that leaves it out keeps its end like any place.
   */
  ownsEnd?: boolean;
  /**
   * False while the owner moves the list itself (a send's spring, the keyboard's ride, a pin that follows the end): a change then measures the rows again but
   * holds nothing, so there is one writer. The end of a chat is the follower's and the pin's, never a hold's.
   */
  canHold?: () => boolean;
  /**
   * The layout itself changed (the text size, the width: every row has another height) while `canHold` says no: the owner ends the mover it has on the list
   * (a send's spring) so that the keeper can hold. A mover that chases an end the rows are measuring again is the one writer nothing keeps in step with the
   * layout, and a list left to it and to the list's own correction went blank. Asked again after: a mover that cannot end (the keyboard's ride) still holds
   * nothing.
   */
  takeOver?: () => void;
  /**
   * The list moves its offset by `delta` to keep the reader's place (a row above the view was measured again, a hold is put back): the owner's pin must not take the scroll
   * event that shows it for the person's. It changes nothing of the keeper's own.
   */
  onShift?: (delta: number) => void;
};

/** What the owner of a list can ask of its keeper. */
export type PlaceKeeperApi = {
  /** The app scrolls the list itself (a jump to the latest, a send): the hold ends and the place is read again once the list has landed. */
  scrollRequest(): void;
};

/** A list that has been still this long (no scroll event, no change of size) is at rest. */
export const REST_QUIET_MS = 200;
const ON_WEB = Platform.OS === "web";

// the device gate turns the keeper's lines on (a build made with EXPO_PUBLIC_SYLO_PROBE=1, as the send's are); nothing is logged otherwise
const PROBE = process.env.EXPO_PUBLIC_SYLO_PROBE === "1";
if (PROBE) Reflect.set(globalThis, "__SYLO_PLACE_PROBE", true);
const probe = (line: string) => {
  if (PROBE) console.log(`P ${line}`);
};
const show = (place: ReadingPlace | null) =>
  place === null ? "none" : place.kind === "row" ? `${place.key.slice(0, 10)}+${Math.round(place.into)}` : place.kind;

/**
 * Drives `list` with a keeper. `before` runs when the layout epoch changes and the list is in front, just before the rows are measured again (the
 * caller's own caches of heights, which the list does not know of, are forgotten there).
 */
export function usePlaceKeeper(list: RefObject<PlaceHandle | null>, before?: () => void, options?: RefObject<PlaceKeeperOptions | null>): PlaceKeeperApi {
  const epoch = useLayoutKey();
  const focused = useScreenFocused();
  const seen = useRef(epoch);
  const forget = useRef(before);
  const keeper = useRef<PlaceKeeper | null>(null);
  keeper.current ??= createPlaceKeeper({ keepEnd: () => options?.current?.ownsEnd !== true });
  const timers = useRef<{ rest?: ReturnType<typeof setTimeout>; settle?: ReturnType<typeof setTimeout> }>({});
  // a person has the list (from the finger down until the list is still again): a place read from a list that is moving under a finger or a fling is half a move
  const moving = useRef(false);
  const finger = useRef(false);
  const subscribed = useRef<{ handle: PlaceHandle; stop: () => void } | null>(null);
  useLayoutEffect(() => {
    forget.current = before;
  });

  const api = useRef<PlaceKeeperApi | null>(null);
  api.current ??= {
    scrollRequest() {
      const k = keeper.current;
      if (!k) return;
      // the list lets go of its hold in its own scrollTo; the keeper's session ends here, for scrolls that never reach it (the follower's)
      if (k.isOpen()) list.current?.releasePlace();
      probe("scrollRequest app");
      moving.current = false;
      finger.current = false;
      k.scrollRequest();
      armRest(REST_QUIET_MS);
    },
  };

  function armRest(ms: number): void {
    clearTimeout(timers.current.rest);
    timers.current.rest = setTimeout(() => {
      timers.current.rest = undefined;
      // a finger that rests on the list sends no scroll event: the list is not at rest, and the move is not over, until it is lifted
      if (finger.current) {
        armRest(REST_QUIET_MS);
        return;
      }
      moving.current = false;
      const k = keeper.current;
      const handle = list.current;
      if (!k || !handle || k.isOpen()) return;
      const place = handle.getPlace();
      k.sample(place, Date.now());
      probe(`rest ${show(place)}`);
    }, ms);
  }

  function armSettle(): void {
    clearTimeout(timers.current.settle);
    timers.current.settle = setTimeout(() => {
      timers.current.settle = undefined;
      const k = keeper.current;
      if (!k || !k.isOpen()) return;
      if (!k.tick(Date.now())) {
        armSettle();
        return;
      }
      const handle = list.current;
      handle?.releasePlace();
      const place = handle?.getPlace() ?? null;
      k.sample(place, Date.now());
      probe(`settle ${show(place)}`);
    }, SETTLE_MS + 20);
  }

  /** Something changed under the list: open a session that holds the rest place, or extend the one that is open. */
  function changed(cause: ChangeCause, remeasure: boolean): void {
    const k = keeper.current;
    const handle = list.current;
    if (!k || !handle || ON_WEB) return;
    // the layout itself changed: whatever scroll the app has in flight was aimed at rows that are gone, before anything is read from or held on the list
    if (cause === "epoch") handle.supersedeScroll?.();
    if (cause === "epoch" && options?.current?.canHold && !options.current.canHold()) {
      probe("takeover epoch");
      options.current.takeOver?.();
    }
    if (options?.current?.canHold && !options.current.canHold()) {
      probe(`nohold ${cause}`);
      if (remeasure) handle.clearCaches?.({ mode: "sizes" });
      return;
    }
    // A reader who flicked the list away is never taken back: a place read from a list a person is still moving is half a move (the scroll position the list
    // reports is the hold's last, or behind the finger's), and the hold would carry the list to where it was.
    if (moving.current) {
      probe(`nohold ${cause} (moving)`);
      if (remeasure) handle.clearCaches?.({ mode: "sizes" });
      armRest(REST_QUIET_MS);
      return;
    }
    clearTimeout(timers.current.rest);
    timers.current.rest = undefined;
    const unrested = k.rest() === null;
    const { opened, place } = k.change(cause, Date.now(), () => handle.getPlace());
    if (place) handle.holdPlace(place, { relayout: cause === "epoch" });
    if (opened) probe(`open ${cause} ${show(place)}${unrested && place !== null ? " (read now)" : ""}`);
    if (remeasure) handle.clearCaches?.({ mode: "sizes" });
    armSettle();
  }

  // follows the list's own events (its ref can change: a chat's list starts over with its own rows)
  useLayoutEffect(() => {
    const handle = list.current;
    if (subscribed.current?.handle === handle) return;
    // another list (a chat's list starts over with its own rows): nothing of the old one's session is held against the new
    if (subscribed.current) {
      subscribed.current.handle.releasePlace();
      keeper.current?.scrollRequest();
    }
    subscribed.current?.stop();
    subscribed.current = null;
    if (!handle || ON_WEB || typeof handle.listenPlace !== "function") return;
    const k = keeper.current;
    if (!k) return;
    const stop = handle.listenPlace((event, detail) => {
      if (event !== "rows" && event !== "scroll" && event !== "keepshift") probe(`event ${event}`);
      switch (event) {
        case "keepshift":
          // the list's own move of its offset, reported before it shows: the owner's pin hears of it; the place and the rest are not the keeper's to change
          if (typeof detail === "number") {
            probe(`shift ${Math.round(detail * 10) / 10}`);
            options?.current?.onShift?.(detail);
          }
          break;
        case "dragbegin":
          // a person took over: nothing is held, and the place is read again once the list is still
          moving.current = true;
          finger.current = true;
          k.gesture();
          clearTimeout(timers.current.rest);
          timers.current.rest = undefined;
          break;
        case "scrollrequest":
          moving.current = false;
          finger.current = false;
          k.scrollRequest();
          armRest(REST_QUIET_MS);
          break;
        case "taken":
          // the list was scrolled by something that is not a drag and not the hold's own write: the place held (or recorded) is where it WAS, and the list is let go
          k.moved();
          armRest(REST_QUIET_MS);
          break;
        case "dragend":
        case "momentum":
        case "scroll":
          // the finger is up (the list moves on its own, and is still once it has been quiet)
          if (event !== "scroll") finger.current = false;
          // a scroll while a session is open is the hold's own correction (the list says `taken` when it is not); with none open it is a move of the list (a wheel
          // notch, the follower's write): the place recorded before it is where the list was, so it is forgotten and read again once the list is still
          if (!k.isOpen()) {
            k.moved();
            armRest(REST_QUIET_MS);
          }
          break;
        case "rows":
          // sizes of rows arrive all the time as a list is read; they extend a session, and push back a rest that is waiting for the list to be still
          // (and a list at rest whose rows changed, new posts replacing the old, is read again once still: its rest place is the old rows'. A timer already
          // waiting is left alone: a reply that keeps growing must not keep the place from ever being recorded.)
          if (k.isOpen()) changed("rows", false);
          else if (timers.current.rest === undefined) armRest(REST_QUIET_MS);
          break;
        default:
          changed(event, false);
      }
    });
    subscribed.current = { handle, stop };
    // a list that nobody has scrolled yet is at rest where it opened
    armRest(REST_QUIET_MS * 3);
  });
  useEffect(
    () => () => {
      subscribed.current?.stop();
      subscribed.current = null;
      clearTimeout(timers.current.rest);
      clearTimeout(timers.current.settle);
    },
    [],
  );

  // the layout epoch moved (the text size or the width changed) while the list is in front, or it is in front again after it moved: hold the place, then measure again
  useLayoutEffect(() => {
    const next = relayoutAt(seen.current, epoch, focused);
    seen.current = next.seen;
    if (!next.clear || ON_WEB) return;
    forget.current?.();
    changed("epoch", true);
  }, [epoch, focused]);

  return api.current;
}
