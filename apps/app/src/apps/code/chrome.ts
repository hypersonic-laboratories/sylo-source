/**
 * What every Remote screen over the chat's thread needs from the window: the header's measured height (the transcript's top inset follows what the header
 * is, never a constant: at a larger text size the header grows), the bottom gap above the bar, and the chat's own wash beneath the composer and the bar.
 * RemoteThread and the new-session thread draw the same frame with it.
 */
import { createElement, useCallback, useMemo, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { COMPOSER_CLEAR } from "@/features/chat/composerClear";
import { NavAura } from "@/nav/sylonav/NavAura";

/** pt between the composer and the foot of the window, as the chat keeps it above its bar. */
export const ABOVE_FOOT = 8;
/** pt from the foot of the window to the top of a composer with its row of chips, and a gap: what a note that must not cover the chips sits above. */
export const COMPOSER_ROOM = ABOVE_FOOT + COMPOSER_CLEAR;

/**
 * The header's last measured height. A thread mounts with the header not yet laid out, and its list opens at an offset that includes the room it keeps under the
 * header (the top inset): opened with a guess (86 + the safe area, 20 pt more than the web's header), the list was laid out for one inset and moved by the difference
 * a frame later, on a session come back to at its place. Every thread after the first starts from what the header measured at.
 */
let lastHeaderH: number | undefined;

export function useThreadChrome() {
  const insets = useSafeAreaInsets();
  const [headerH, setHeaderH] = useState(() => lastHeaderH ?? insets.top + 86);
  const onHeaderLayout = useCallback((e: LayoutChangeEvent) => {
    lastHeaderH = e.nativeEvent.layout.height;
    setHeaderH(lastHeaderH);
  }, []);
  const backdrop = useMemo(
    () => createElement(View, { style: StyleSheet.absoluteFill, pointerEvents: "none" as const }, createElement(NavAura, { height: insets.bottom + 140 })),
    [insets.bottom],
  );
  return { insets, headerH, onHeaderLayout, backdrop, bottomInset: insets.bottom + ABOVE_FOOT };
}
