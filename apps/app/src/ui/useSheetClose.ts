/**
 * How a sheet that is a route closes: one fade (`duration.quick`, DetailSheet's `leaving`), then the route goes (back, or to `fallback` when a link
 * brought the sheet up alone with nothing under it). A second close while the first runs is ignored: a double click on the backdrop must not pop the
 * stack under the sheet as well. `then` runs after the route has gone, so a place the sheet leads to opens over the page and never behind it.
 *
 *   const { leaving, close } = useSheetClose("/sylo?section=journal");
 *   <DetailSheet label="Task" leaving={leaving} onDismiss={() => close()}>…</DetailSheet>
 */
import { type Href, router, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";

import { duration, ms } from "@/design";

import { leaveSheet, ownWay } from "./leave-sheet";

export function useSheetClose(fallback?: Href): { leaving: boolean; close: (then?: () => void) => void } {
  const [leaving, setLeaving] = useState(false);
  // the sheet's own screen: its route goes even when another tab is in front by then (./leave-sheet.ts `ownWay`)
  const navigation = useNavigation();
  const closing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const close = (then?: () => void) => {
    if (closing.current) return;
    closing.current = true;
    setLeaving(true);
    timer.current = setTimeout(() => {
      leaveSheet(
        ownWay(navigation, (href) => router.replace(href)),
        fallback,
      );
      // after the back has landed: a navigation in the same tick reads the stack from before it
      if (then) requestAnimationFrame(then);
    }, ms(duration.quick));
  };
  return { leaving, close };
}
