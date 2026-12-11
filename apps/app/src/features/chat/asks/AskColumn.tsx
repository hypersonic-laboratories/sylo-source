/**
 * AskColumn: the column one kind of ask stands in at the conversation's end (./ChatAsks.tsx). Its cards are whole: no scroller of their own, no
 * height cap, nothing clipped, so a card's shadow and rounded corners show as drawn and the chat scrolls past it as it scrolls past a reply.
 *
 *   <AskColumn onGrow={followEnd} onSize={() => rest.moved(Date.now())} spoken={spoken}>
 *     {cards}
 *   </AskColumn>
 *
 * - Growing (a card arrived, or opened to show all of itself) asks the chat to keep its end in view, if you were there (`onGrow`).
 * - Every change of size (an arrival, a card becoming its receipt) tells the cards' press rest, so a finger already on its way lands on nothing.
 * - The web's screen reader hears changes from a live region here; iOS and Android are told by announcement, by each kind.
 */
import { createContext, type ReactNode, use, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { Text } from "@/ui";

/** Between two asks, and between the last row and the first ask: the chat's own gap between replies' cards. */
export const ASK_GAP = 12;
/** Under an ask over the composer (an empty chat): the gap the docks kept, so a card never sits on the field. In the chat, the list's own room does it. */
const OVER_COMPOSER_GAP = 8;

/** Where the asks stand: in the conversation, or over the composer while the chat has no row (./ChatAsks.tsx). */
export const AskPlace = createContext<"chat" | "composer">("chat");

export function AskColumn({
  onGrow,
  onSize,
  spoken,
  children,
}: {
  onGrow?: (() => void) | undefined;
  onSize?: (() => void) | undefined;
  spoken?: string;
  children: ReactNode;
}) {
  // its height as last laid out: growing is what the chat follows at its end
  const tallest = useRef(0);
  const place = use(AskPlace);
  return (
    <View
      style={[styles.column, place === "composer" ? styles.overComposer : null]}
      onLayout={(e) => {
        const h = e.nativeEvent.layout.height;
        if (h > tallest.current + 1) onGrow?.();
        if (Math.abs(h - tallest.current) > 0.5) onSize?.();
        tallest.current = h;
      }}
    >
      {children}
      {Platform.OS === "web" && spoken !== undefined ? (
        // the web's reader hears changes from this region; nothing to see
        <Text accessibilityLiveRegion="polite" style={styles.spoken}>
          {spoken}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // the column's whole width, wherever it stands (over the composer in an empty chat too), so a long receipt wraps inside it and never runs off
  column: { gap: ASK_GAP, paddingTop: ASK_GAP, width: "100%" },
  overComposer: { marginBottom: OVER_COMPOSER_GAP },
  spoken: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" },
});
