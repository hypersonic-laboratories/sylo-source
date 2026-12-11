/**
 * A post's pictures large: a full-screen page for each, swiped between, with the site each came from under it and a button that opens
 * that page in the in-app browser, as a source chip does. Its pages are the pictures the post draws (./pictures.ts `viewerPages`). It loads nothing new: the bytes are the ones the post already holds (./media-store.ts).
 * Escape, the close button and the system's back close it. A picture zooms by pinch (a trackpad pinch on the web), double tap and drag, as a
 * Library photo does (../library/Zoomable.tsx); while one is zoomed the swipe between pictures holds still so a drag moves the picture.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Modal, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useShallow } from "zustand/react/shallow";
import { announce } from "@/design";
import { Zoomable } from "@/features/library/Zoomable";
import { openSite } from "@/features/settings/links";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale } from "@/ui/PressableScale";
import { Text } from "@/ui/Text";
import { usePictureStore } from "./media-store";
import { pageAt, viewerPages } from "./pictures";
import type { FeedRow } from "./shape";

const WEB = Platform.OS === "web";
const INK = "#fff";
const CLOSE_SLOP = { top: 6, bottom: 6, left: 6, right: 6 };

export function PictureViewer({ row, index, onClose }: { row: FeedRow | undefined; index: number; onClose: () => void }) {
  useLanguageUpdates();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollView>(null);
  const [page, setPage] = useState(index);
  const [zoomed, setZoomed] = useState(false);
  const media = row?.media ?? [];
  const states = usePictureStore(useShallow((s) => media.map((m) => s.pictures[m.id])));
  // the pictures the post draws, as pages: one gone or not had is no black page and isn't counted
  const { pages, start } = viewerPages(media, states, index);
  useEffect(() => {
    if (row === undefined) return;
    setPage(start);
    setZoomed(false);
    const place = start + 1;
    const total = pages.length;
    announce(t`Picture ${place} of ${total}`);
    // the first frame has no size to scroll in; the next has
    const timer = setTimeout(() => scroll.current?.scrollTo({ x: start * width, animated: false }), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.id, index]);
  if (row === undefined || pages.length === 0) return null;
  const current = pages[Math.min(page, pages.length - 1)].picture;
  const at = Math.min(page, pages.length - 1) + 1;
  const total = pages.length;
  const site = current.site;
  const pictureLabel = t`Picture`;
  const countWords = t`${at} of ${total}`;
  const openLabel = t`Open ${site}`;
  return (
    <Modal visible animationType="fade" statusBarTranslucent onRequestClose={onClose} {...(WEB ? ({ "aria-label": pictureLabel } as object) : null)}>
      {/* a Modal is a root of its own on Android: its gestures need a root view inside it */}
      <GestureHandlerRootView style={styles.fill}>
        <ScrollView
          ref={scroll}
          horizontal
          pagingEnabled
          scrollEnabled={!zoomed}
          showsHorizontalScrollIndicator={false}
          // the page is read as it scrolls: the web sends no momentum end, so the count and the site stood still there
          onScroll={(e) => setPage(pageAt(e.nativeEvent.contentOffset.x, width, pages.length))}
          scrollEventThrottle={50}
          onMomentumScrollEnd={() => setZoomed(false)}
          style={styles.fill}
        >
          {pages.map(({ picture, state }, i) => (
            <View key={picture.id} style={{ width, height }}>
              {state?.status === "ready" ? (
                <Zoomable width={width} height={height} corner={0} label={picture.alt} onZoomed={i === page ? setZoomed : undefined}>
                  <View style={[styles.fill, { paddingTop: insets.top + 56, paddingBottom: insets.bottom + 120 }]}>
                    <Image source={state.source} style={styles.fill} contentFit="contain" alt={picture.alt} />
                  </View>
                </Zoomable>
              ) : null}
            </View>
          ))}
        </ScrollView>
        <View style={[styles.top, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
          <PressableScale onPress={onClose} accessibilityLabel={t`Close`} hitSlop={CLOSE_SLOP} style={styles.close}>
            <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={18} weight="semibold" tintColor={INK} />
          </PressableScale>
        </View>
        <View style={[styles.foot, { paddingBottom: insets.bottom + 20 }]} pointerEvents="box-none">
          {pages.length > 1 ? (
            <Text variant="footnote" style={styles.count}>
              {countWords}
            </Text>
          ) : null}
          <Text variant="footnote" style={styles.from}>
            <Trans>From {current.site}</Trans>
          </Text>
          <PressableScale onPress={() => openSite(current.url)} accessibilityRole="link" accessibilityLabel={openLabel} style={styles.open}>
            <Text variant="subheadline" style={styles.openWords}>
              <Trans>Open {current.site}</Trans>
            </Text>
          </PressableScale>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#000" },
  top: { position: "absolute", top: 0, start: 0, end: 0, flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 16 },
  close: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,.16)" },
  foot: { position: "absolute", bottom: 0, start: 0, end: 0, alignItems: "center", gap: 10, paddingHorizontal: 24 },
  count: { color: "rgba(255,255,255,.64)" },
  from: { color: "rgba(255,255,255,.8)" },
  open: {
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 22,
    borderCurve: "continuous",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,.16)",
  },
  openWords: { color: INK, fontWeight: "600" },
});
