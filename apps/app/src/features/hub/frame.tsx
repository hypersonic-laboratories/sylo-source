/** The page every screen of the Hub stands on: the canvas, the safe areas, and a scroll that never runs under the home bar. */
import { router } from "expo-router";
import { type ReactNode, useState } from "react";
import { Platform, ScrollView, StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isPinned } from "@/core/server/pinned";
import { useTheme } from "@/design";
import { openInChat } from "@/features/things/handoff";
import { useTabHeadRoom } from "@/nav/tab-head";
import { useScrollEdge } from "@/nav/useScrollEdge";
import { EdgeFade } from "@/ui/EdgeFade";
import { heldStrip } from "@/ui/edgeFadeCurve";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { gutterFor } from "./gutter";
import { headerRest, hubFadeHeight } from "./header-edge";
import { webOrigin } from "./share";
import { hubLink } from "./share-link";

/** From this width the Hub draws as the mockups' desktop frames: its shelves in columns, a page in two. */
export const WIDE = 900;

export function useWide(): boolean {
  return useWindowDimensions().width >= WIDE;
}

export { gutterFor };

export function useGutter(): number {
  return gutterFor(useWide());
}

/** A block of a page that stands alone in the column (not inside a section that has its own inset): it sits in the page's gutter, as the sections above it do. */
export function Gutter({ children, style, testID }: { children: ReactNode; style?: ViewStyle; testID?: string }) {
  return (
    <View style={[{ paddingHorizontal: useGutter() }, style]} testID={testID}>
      {children}
    </View>
  );
}

/** Back from a page of the Hub (a shelf in full, an entry's page) to the one under it: the Hub's home is always beneath (the layout anchors it). */
export function leaveHub(): void {
  router.back();
}

/** Add on a pod app's page: the words that install it from its Hub link go into the composer, for the person to read and send. */
export function installFromHub(entry: { readonly id: string; readonly title: string }): void {
  // an install pinned to a person's server has no web app to link to, and never ours
  const link = isPinned() ? undefined : hubLink(entry.id, webOrigin() ?? "https://sylo.im");
  openInChat(link === undefined ? `Install ${entry.title} from the Hub` : `Install ${entry.title} from the Hub: ${link}`);
}

/** Try a skill, or ask one of its questions: the chat comes forward with the words, and the Hub stays in the bar's slot. */
export function toChat(text: string): void {
  openInChat(text);
}

/**
 * `header` is the screen's top row (Back, Search): pinned over the page while it scrolls, and the content dissolves into the page's colour under it
 * through the app's one header fade (ui/EdgeFade, ./header-edge.ts), as on the chat and the tabs. `chatHead` is the home's top on a phone instead: Chat's
 * own header, as every tab's (nav/TabHeader.tsx `TabHeaderRow`, which places itself), with the page under the room it takes (nav/tab-head.ts).
 * `grouped`: the page stands on the grouped ground, as Settings does, so its cards (an item's page) are the lighter surface on it.
 */
export function HubFrame({
  children,
  testID,
  header,
  chatHead,
  grouped = false,
}: {
  children: ReactNode;
  testID?: string;
  header?: ReactNode;
  chatHead?: ReactNode;
  grouped?: boolean;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const edge = useScrollEdge();
  // the pinned row's height: the number it is drawn at until it has been measured, then what it measured (a larger text size makes it taller)
  const [measured, setMeasured] = useState<number | undefined>(undefined);
  const headRoom = useTabHeadRoom();
  const row = chatHead !== undefined ? headRoom : header === undefined ? 0 : (measured ?? headerRest(wide));
  const fade = hubFadeHeight(insets.top, row, Platform.OS === "web");
  // the shell's container is what lies around this page: its sidebar and its bar are not the Hub's, and the insets here already clear them
  return (
    <View style={[styles.fill, { backgroundColor: grouped ? colors.bg.grouped : colors.bg.canvas }]} testID={testID}>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={{ paddingTop: insets.top + row, paddingBottom: insets.bottom + 48, paddingLeft: insets.left, paddingRight: insets.right }}
        contentInsetAdjustmentBehavior={NEVER_INSET}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onScroll={edge.onScroll}
        onContentSizeChange={edge.onContentSizeChange}
        onLayout={edge.onLayout}
        scrollEventThrottle={16}
      >
        <View style={wide ? styles.column : undefined}>{children}</View>
      </ScrollView>
      {chatHead === undefined ? null : (
        <>
          <EdgeFade edge="top" progress={edge.progress} strip={heldStrip(insets.top)} height={fade} haze style={[styles.pinned, { height: fade }]} />
          {chatHead}
        </>
      )}
      {header === undefined || chatHead !== undefined ? null : (
        <>
          <EdgeFade edge="top" progress={edge.progress} strip={heldStrip(insets.top)} height={fade} haze style={[styles.pinned, { height: fade }]} />
          {/* the row stays put: only its own controls take a touch, so the page's scroll reaches the page beside them */}
          <View
            pointerEvents="box-none"
            style={[styles.pinned, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}
            onLayout={(event) => setMeasured(Math.ceil(event.nativeEvent.layout.height - insets.top))}
          >
            <View pointerEvents="box-none" style={wide ? styles.column : undefined}>
              {header}
            </View>
          </View>
        </>
      )}
      {/* the Hub's sheets and its notice are not here: the Hub's layout draws them once for the stack (./sheets.tsx) */}
    </View>
  );
}

/** The width of the mockups' desktop frames beside the sidebar: the page keeps it, centred, in a wider window. */
const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", maxWidth: 1002, alignSelf: "center" },
  pinned: { position: "absolute", top: 0, start: 0, end: 0 },
});
