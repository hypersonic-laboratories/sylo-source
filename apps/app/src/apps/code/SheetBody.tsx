import type { ReactNode } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout } from "@/design";

/** How much of the window a phone's tasks sheet opens to, and what of that its grabber and title take (pt). */
export const SHEET_SHARE = 0.7;
export const SHEET_CHROME = 76;

/**
 * What the sheet holds. On a phone it opens at about 70% of the window and keeps that height whatever the list holds, as Remote on the Sylo desktop app does: a box
 * of a fixed height with the list scrolling inside it, so rows arriving or leaving never move the sheet's edge. "Expand" takes a task to the window's full height (the
 * shared frame caps the sheet at the room the window has, and the box gives way to that). The grabber and the title above the box are SHEET_CHROME of the 70%. In the
 * side panel the box is not used: the panel is as tall as the window and its frame scrolls.
 */
export function sheetBodyHeight(windowHeight: number, full: boolean): number {
  return full ? windowHeight : Math.round(windowHeight * SHEET_SHARE) - SHEET_CHROME;
}

/**
 * `list`: the body is a list of its own (a task's transcript, features/chat/Transcript) and scrolls itself: it fills the box (a phone) or the panel, and is never
 * inside a scroll view, where it would have no height to window its rows by.
 */
export function SheetBody({ phone, full, list = false, children }: { phone: boolean; full: boolean; list?: boolean; children: ReactNode }) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  if (list) {
    return (
      <View testID="code-tasks-body" style={[styles.list, phone ? { height: sheetBodyHeight(height, full) } : styles.fit]}>
        {children}
      </View>
    );
  }
  if (!phone) return <>{children}</>;
  return (
    <View testID="code-tasks-body" style={[styles.box, { height: sheetBodyHeight(height, full) }]}>
      <ScrollView
        style={styles.fit}
        contentContainerStyle={{ paddingHorizontal: layout.sheetPad, paddingTop: 4, paddingBottom: Math.max(insets.bottom, layout.sheetPad) }}
        alwaysBounceVertical={false}
        showsVerticalScrollIndicator={false}
      >
        {children}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexShrink: 1, minHeight: 0 },
  fit: { flex: 1 },
  list: { minHeight: 0, paddingHorizontal: layout.sheetPad },
});
