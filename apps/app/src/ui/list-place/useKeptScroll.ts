/**
 * A list's reading place across a restart (nav/kept-place.ts): recorded as the list comes to rest, put back once, when it first has rows. Only a list
 * that is given an id keeps one. The place is an anchor row's id and the px into it, so rows that arrived since move nothing.
 *
 * A phone's list says its place itself (the patched Legend List: `getPlace`, `holdPlace`). The web's has neither, so the place is read from the list's state
 * (the row at the top and how far the view sits into it) and put back by scrolling to that row's position, again as rows are measured, until the person scrolls.
 */
import { type RefObject, useEffect, useRef } from "react";
import { Platform } from "react-native";

import { keptPlaces } from "@/nav/kept-places";
import { type Handle, webOffset, webPlace } from "./kept-web";

/** How long the list is still before its place is written down. */
export const KEPT_REST_MS = 300;
/** How long the put-back place is held against rows being measured, then let go. */
export const KEPT_HOLD_MS = 600;

export function useKeptScroll(
  list: RefObject<Handle | null>,
  id: string | undefined,
  data: readonly unknown[] | undefined,
  keyExtractor: ((item: never, index: number) => string) | undefined,
): void {
  const hasRows = (data?.length ?? 0) > 0;
  const restored = useRef(false);
  const settled = useRef(false);
  const keyOf = useRef(keyExtractor);
  keyOf.current = keyExtractor;
  const web = Platform.OS === "web";
  useEffect(() => {
    if (id === undefined || !hasRows || restored.current) return;
    const handle = list.current;
    if (!handle) return;
    restored.current = true;
    const kept = keptPlaces.kept().scrolls[id]?.place;
    if (kept === undefined || kept.kind === "end") {
      settled.current = true;
      return;
    }
    if (!web) {
      handle.holdPlace?.(kept);
      const done = setTimeout(() => {
        handle.releasePlace?.();
        settled.current = true;
      }, KEPT_HOLD_MS);
      return () => clearTimeout(done);
    }
    // rows above the place are estimates until they are measured: the offset is worked out again a few times, and the list is the person's the moment they scroll
    const timers: ReturnType<typeof setTimeout>[] = [];
    const put = () => {
      const offset = webOffset(handle, kept);
      if (offset !== null) handle.scrollToOffset?.({ offset, animated: false });
    };
    for (const ms of [0, 100, 250, 450]) timers.push(setTimeout(put, ms));
    timers.push(setTimeout(() => (settled.current = true), KEPT_HOLD_MS));
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [list, id, hasRows, web]);
  useEffect(() => {
    const handle = list.current;
    if (id === undefined || !handle) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = () => {
      const key = keyOf.current;
      const place = web ? (key ? webPlace(handle, (item, i) => key(item as never, i)) : null) : (handle.getPlace?.() ?? null);
      keptPlaces.keepScroll(id, place);
    };
    const moved = () => {
      // the put-back's own scrolls are not the person's: nothing is written until it is let go
      if (!settled.current) return;
      clearTimeout(timer);
      timer = setTimeout(write, KEPT_REST_MS);
    };
    // a phone's list tells the keeper what moved it; a web list's own scroll view is listened to
    const node = web ? (handle as { getScrollableNode?(): HTMLElement | null }).getScrollableNode?.() : null;
    if (node && typeof node.addEventListener === "function") {
      node.addEventListener("scroll", moved);
      return () => {
        clearTimeout(timer);
        node.removeEventListener("scroll", moved);
      };
    }
    const stop = handle.listenPlace?.((event) => {
      if (event === "scroll" || event === "dragend" || event === "momentum" || event === "taken") moved();
    });
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [list, id, hasRows, web]);
}
