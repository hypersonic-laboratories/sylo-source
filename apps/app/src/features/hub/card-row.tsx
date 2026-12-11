/**
 * One row of cards you scroll sideways: Try asking's questions and a soul's example exchanges are the same row. On a phone the cards are a fixed width, so
 * the next one peeks and each swipe comes to rest on a card's edge. On the wide page the cards are as wide as the row allows for `perView` of them (3 fits
 * a row exactly; 2.5 leaves the third half in view, which says "there is more"), and where there is more, a pointer has two round buttons at the row's ends
 * (the same capsule family as every other button; a keyboard reaches them as buttons, and a trackpad or a touch scrolls the row itself).
 */
import { type ReactNode, useRef, useState } from "react";
import { type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, ScrollView, StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { IconButton } from "@/ui";
import { atFrom, contentFrom, NOT_READ, roomFrom } from "./card-row-read";
import { ChevronLeft, ChevronRight } from "./icons";
import { HUB_LINES } from "./words";

const GAP = 12;

export function CardRow({
  count,
  render,
  wide,
  pad,
  perView,
  phoneWidth,
  testID,
}: {
  count: number;
  /** The card at `at`, drawn at `width`. */
  render: (at: number, width: number) => ReactNode;
  wide: boolean;
  /** The side margin of a phone's row (the cards run to the screen's edge); the wide page's row has none. */
  pad: number;
  /** Cards in view on the wide page, a half-card meaning "scroll for more". */
  perView: number;
  phoneWidth: number;
  testID?: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const scroll = useRef<ScrollView>(null);
  const [read, setRead] = useState(NOT_READ);
  const width = wide ? (read.room === 0 ? 0 : Math.floor((read.room - GAP * Math.floor(perView)) / perView)) : phoneWidth;
  const step = width + GAP;
  const onLayout = (event: LayoutChangeEvent) => setRead(roomFrom(event));
  // where the row is scrolled to, kept beside the state: only the wide page's arrows use it, and only whether each shows is drawn. Setting it as state on every
  // scroll event (about 30 a second) drew the whole row and every card again while it moved
  const x = useRef(0);
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    x.current = event.nativeEvent.contentOffset.x;
    if (!wide) return;
    const was = read.at > 2;
    const now = x.current > 2;
    const wasEnd = read.at < read.content - read.room - 2;
    const nowEnd = x.current < read.content - read.room - 2;
    if (was !== now || wasEnd !== nowEnd) setRead(atFrom(event));
  };
  const more = wide && read.content > read.room + 2;
  const go = (toward: 1 | -1) => scroll.current?.scrollTo({ x: Math.max(0, Math.min(read.content - read.room, x.current + toward * step)), animated: true });
  return (
    <View onLayout={onLayout} style={styles.frame}>
      {wide && width === 0 ? null : (
        <ScrollView
          ref={scroll}
          horizontal
          showsHorizontalScrollIndicator={false}
          snapToInterval={step}
          snapToAlignment="start"
          decelerationRate="fast"
          scrollEventThrottle={32}
          onScroll={onScroll}
          onContentSizeChange={(w) => setRead(contentFrom(w))}
          contentContainerStyle={[styles.content, { paddingHorizontal: pad }]}
          testID={testID}
        >
          {Array.from({ length: count }, (_, at) => (
            // the cards of a row keep their order
            <View key={at} style={{ width }}>
              {render(at, width)}
            </View>
          ))}
        </ScrollView>
      )}
      {more && read.at > 2 ? (
        <View style={[styles.arrow, styles.start]} pointerEvents="box-none">
          <IconButton icon={<ChevronLeft color={colors.accent.text} />} label={HUB_LINES.previous} onPress={() => go(-1)} testID="hub-row-previous" />
        </View>
      ) : null}
      {more && read.at < read.content - read.room - 2 ? (
        <View style={[styles.arrow, styles.end]} pointerEvents="box-none">
          <IconButton icon={<ChevronRight color={colors.accent.text} />} label={HUB_LINES.next} onPress={() => go(1)} testID="hub-row-next" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { alignSelf: "stretch" },
  content: { gap: GAP, alignItems: "stretch" },
  arrow: { position: "absolute", top: 0, bottom: 0, justifyContent: "center" },
  start: { start: -12 },
  end: { end: -12 },
});
