/**
 * Pictures large, as Sylo RS opens them (its MediaLightbox): over the whole window at any width, never beside the page, on a dimmed and blurred
 * backdrop that shows the conversation through it. A page for each picture, swiped between (and, on a keyboard, the arrow keys). A message's
 * pictures show their thumbnail at once and the full picture over it as it arrives; one your Sylo no longer holds says so. The composer's staged
 * pictures (`LocalLightbox`) show the picture the person chose, from this device. One click or tap on a picture zooms about the point (a second
 * one at once is the same gesture), the wheel zooms, a pinch or a drag looks around (../../library/Zoomable.tsx). A click or tap beside the
 * picture, the close button, Escape, the system's back and a pull down close it: the picture follows the finger and the backdrop fades as it goes.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Modal, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, GestureHandlerRootView, usePanGesture } from "react-native-gesture-handler";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { announce, duration, tween, useAmbientMotion } from "@/design";
import { Zoomable } from "@/features/library/Zoomable";
import { pullIgnored } from "@/features/library/zoomMath";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { keyIsAControls } from "@/ui/keyOwner";
import type { BodyState } from "./body-store";
import { useDesk } from "./desk";
import { dragCloses, fitted, missingWords, nearby, pageAt, retryWords, startIndex, stepIndex } from "./model";
import { isTranscriptPicture } from "./picture-source";
import { LoadBar, useAfter } from "./preview/LoadBar";
import { SETTLE_MS } from "./preview/loading";
import type { Pending } from "./preview/Pending";
import { usePicture, usePictureRetry, usePictureView } from "./use-body";
import type { LocalPicture } from "./viewer";

const WEB = Platform.OS === "web";
const INK = "#fff";
/** How much of the conversation the backdrop hides: Sylo RS's `--lightbox-scrim`. */
const SCRIM = 0.78;
/** The caption under a picture is at most this many lines, and the picture leaves this much room for it. */
const CAPTION_LINES = 3;
const CAPTION_ROOM = 56;
/** A caption reads in a measure of its own, of the window's width and never the whole of a wide one: not a page column, so not the frame's. */
const captionWidth = (window: number): number => (window <= 600 ? window - 48 : window * 0.6);
const CLOSE_SLOP = { top: 6, bottom: 6, left: 6, right: 6 };

/** What one page of the viewer draws: a message's picture, asked of your Sylo, or one the composer holds on this device. */
type Item = { id: string; name: string; ref: AttachmentRef } | { id: string; name: string; uri: string } | { id: string; name: string; wait: Pending };

/** `caption`: the words that went with these pictures (a SendUserFile call's), shown under the picture on every page. */
const photoOf = (n: number, count: number) => t`Photo ${n} of ${count}`;

export function Lightbox({
  pictures,
  startId,
  caption,
  onClose,
}: {
  pictures: readonly AttachmentRef[];
  startId: string;
  caption?: string;
  onClose: () => void;
}) {
  return <Pages items={pictures.map((ref) => ({ id: ref.id, name: ref.name, ref }))} startId={startId} caption={caption} onClose={onClose} />;
}

/** The composer's pictures, as chosen, large. */
export function LocalLightbox({ pictures, startId, onClose }: { pictures: readonly LocalPicture[]; startId: string; onClose: () => void }) {
  return (
    <Pages
      items={pictures.map(
        (each): Item => (each.uri === undefined ? { id: each.id, name: each.name, wait: each.wait } : { id: each.id, name: each.name, uri: each.uri }),
      )}
      startId={startId}
      onClose={onClose}
    />
  );
}

function Pages({ items, startId, caption, onClose }: { items: readonly Item[]; startId: string; caption?: string; onClose: () => void }) {
  useLanguageUpdates();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollView>(null);
  const first = startIndex(items, startId);
  const [page, setPage] = useState(first);
  const [zoomed, setZoomed] = useState(false);
  const pull = useSharedValue(0);
  // true while a pinch has fingers down on the picture: the pull below must not take the finger a pinch leaves behind
  const pinchLive = useSharedValue(false);
  const sitsOut = useSharedValue(false);
  const count = items.length;

  const go = (to: number) => {
    setPage(to);
    setZoomed(false);
    scroll.current?.scrollTo({ x: to * width, animated: true });
    announce(photoOf(to + 1, count));
  };

  useEffect(() => {
    announce(photoOf(first + 1, count));
    // the first frame has no size to scroll in; the next has
    const t = setTimeout(() => scroll.current?.scrollTo({ x: first * width, animated: false }), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the window's width changes with a turn or a resize: the page stays on its picture
  useEffect(() => {
    if (!WEB) return;
    scroll.current?.scrollTo({ x: page * width, animated: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width]);

  // the web: arrows move between pictures; Escape is the Modal's own
  useEffect(() => {
    if (!WEB) return;
    const onKey = (e: KeyboardEvent) => {
      // a control that has the focus (the close button) keeps its keys (ui/keyOwner)
      if (keyIsAControls(e)) return;
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      // the pager is a scroll view: left alone, the browser scrolls it by the arrow as well and a picture is skipped
      e.preventDefault();
      go(stepIndex(page, count, e.key === "ArrowRight" ? 1 : -1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, count, width]);

  const pan = usePanGesture({
    enabled: !zoomed,
    activeOffsetY: 12,
    failOffsetX: [-16, 16],
    onActivate: () => {
      "worklet";
      sitsOut.set(pullIgnored(pinchLive.get()));
    },
    onUpdate: (e) => {
      "worklet";
      if (sitsOut.get()) return;
      pull.set(Math.max(0, e.translationY));
    },
    onDeactivate: (e) => {
      "worklet";
      if (sitsOut.get()) {
        sitsOut.set(false);
        return;
      }
      if (dragCloses(e.translationY, e.velocityY)) scheduleOnRN(onClose);
      else pull.set(withTiming(0, tween(duration.quick)));
    },
  });
  // the picture goes with the finger, the black and the buttons fade behind it
  const lift = useAnimatedStyle(() => ({ transform: [{ translateY: pull.get() }] }));
  const black = useAnimatedStyle(() => ({ opacity: 1 - Math.min(0.85, pull.get() / 320) }));
  const current = items[Math.min(page, count - 1)];
  const position = Math.min(page, count - 1) + 1;
  const near = nearby(page, count);
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={onClose} {...(WEB ? ({ "aria-label": t`Photo` } as object) : null)}>
      {/* a Modal is a root of its own on Android: its gestures need a root view inside it */}
      <GestureHandlerRootView style={styles.root}>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.black, black]} />
        <GestureDetector gesture={pan}>
          <Animated.View style={[styles.fill, lift]}>
            <ScrollView
              ref={scroll}
              horizontal
              pagingEnabled
              scrollEnabled={!zoomed}
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={(e) => {
                const to = pageAt(e.nativeEvent.contentOffset.x, width, count);
                setPage(to);
                setZoomed(false);
                announce(photoOf(to + 1, count));
              }}
              // the web gives a touch swipe no momentum end: the page is read as the scroll passes the half-way
              scrollEventThrottle={WEB ? 32 : undefined}
              onScroll={
                WEB
                  ? (e) => {
                      const to = pageAt(e.nativeEvent.contentOffset.x, width, count);
                      if (to === page) return;
                      setPage(to);
                      setZoomed(false);
                      announce(photoOf(to + 1, count));
                    }
                  : undefined
              }
              style={styles.fill}
            >
              {items.map((item, i) => (
                <Page
                  key={item.id}
                  item={item}
                  width={width}
                  height={height}
                  top={insets.top + 56}
                  bottom={insets.bottom + 72 + (caption === undefined ? 0 : CAPTION_ROOM)}
                  load={near.includes(i)}
                  onZoomed={i === page ? setZoomed : undefined}
                  onBackdrop={onClose}
                  pinchLive={pinchLive}
                />
              ))}
            </ScrollView>
          </Animated.View>
        </GestureDetector>
        <Animated.View style={[styles.top, { paddingTop: insets.top + 8 }, black]} pointerEvents="box-none">
          <PressableScale onPress={onClose} accessibilityLabel={t`Close`} hitSlop={CLOSE_SLOP} style={styles.close}>
            <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={18} weight="semibold" tintColor={INK} />
          </PressableScale>
        </Animated.View>
        <Animated.View style={[styles.foot, { paddingBottom: insets.bottom + 20 }, black]} pointerEvents="none">
          {caption === undefined ? null : (
            <Text variant="footnote" style={[styles.caption, { maxWidth: captionWidth(width) }]} numberOfLines={CAPTION_LINES}>
              {caption}
            </Text>
          )}
          {count > 1 ? (
            <Text variant="footnote" style={styles.count}>
              {t`${position} of ${count}`}
            </Text>
          ) : null}
          {current ? (
            <Text variant="footnote" style={styles.name} numberOfLines={1}>
              {current.name}
            </Text>
          ) : null}
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

function Page({
  item,
  width,
  height,
  top,
  bottom,
  load,
  onZoomed,
  onBackdrop,
  pinchLive,
}: {
  item: Item;
  width: number;
  height: number;
  top: number;
  bottom: number;
  load: boolean;
  onZoomed?: (zoomed: boolean) => void;
  onBackdrop: () => void;
  pinchLive?: SharedValue<boolean>;
}) {
  if ("wait" in item) return <Waiting wait={item.wait} width={width} height={height} />;
  return "ref" in item ? (
    <RefPage
      picture={item.ref}
      width={width}
      height={height}
      top={top}
      bottom={bottom}
      load={load}
      onZoomed={onZoomed}
      onBackdrop={onBackdrop}
      pinchLive={pinchLive}
    />
  ) : (
    <Frame
      name={item.name}
      uri={item.uri}
      width={width}
      height={height}
      top={top}
      bottom={bottom}
      onZoomed={onZoomed}
      onBackdrop={onBackdrop}
      pinchLive={pinchLive}
    />
  );
}

/** A picture that is on its way (a soft block that breathes where it will be) or could not come (its words, and a tap on them to ask again). */
function Waiting({ wait, width, height }: { wait: Pending; width: number; height: number }) {
  useLanguageUpdates();
  const breath = useSharedValue(0.5);
  const moving = useAmbientMotion();
  useEffect(() => {
    breath.set(moving ? withRepeat(withTiming(1, tween(duration.slow)), -1, true) : 0.5);
  }, [breath, moving]);
  const soft = useAnimatedStyle(() => ({ opacity: breath.get() * 0.2 }));
  // a picture that comes at once is drawn with nothing before it: the block that breathes where it will be shows only once it has been waited for
  const late = useAfter(SETTLE_MS);
  const across = Math.min(width - 48, 360);
  return (
    <View style={{ width, height }}>
      {wait.phase === "loading" ? (
        <View style={styles.center} testID="lightbox-loading">
          {late ? <Animated.View style={[styles.bone, { width: across, height: Math.min(height * 0.4, 260) }, soft]} /> : null}
          <LoadBar fraction={wait.fraction} width={across} onDark />
        </View>
      ) : (
        <View style={styles.center}>
          <Text variant="body" style={styles.name}>
            {wait.words}
          </Text>
          {wait.onRetry === undefined ? null : (
            <PressableScale
              onPress={wait.onRetry}
              accessibilityLabel={t`Try again`}
              pressScale="press"
              hitSlop={CLOSE_SLOP}
              style={styles.again}
              testID="remote-file-again"
            >
              <Text variant="body" style={styles.name}>
                <Trans>Try again</Trans>
              </Text>
            </PressableScale>
          )}
        </View>
      )}
    </View>
  );
}

const isLost = (state: BodyState | undefined): state is Extract<BodyState, { status: "gone" | "unavailable" | "failed" }> =>
  state?.status === "gone" || state?.status === "unavailable" || state?.status === "failed";

/** One picture page (exported for its test: the tap that tries a failed picture of a session's transcript again). */
export function RefPage({
  picture,
  width,
  height,
  top,
  bottom,
  load,
  onZoomed,
  onBackdrop,
  pinchLive,
}: {
  picture: AttachmentRef;
  width: number;
  height: number;
  top: number;
  bottom: number;
  load: boolean;
  onZoomed?: (zoomed: boolean) => void;
  onBackdrop: () => void;
  pinchLive?: SharedValue<boolean>;
}) {
  // the thumbnail stands in until the full picture is there; this device's own copy of what it sent is both
  const thumb = usePicture(picture, "thumb");
  const local = useDesk((d) => d.held[picture.id]?.preview) !== undefined;
  const full = usePictureView(picture, "full", load && !local);
  const source = full?.status === "ready" ? full.uri : thumb.status === "ready" ? thumb.uri : undefined;
  const lost = source === undefined ? [full, thumb].find(isLost) : undefined;
  const retry = usePictureRetry();
  // a picture that did not load is tried again by a tap on its words; of a session's transcript only one that failed (gone and unavailable ones say why and stay)
  const retries = lost?.status === "failed" || (lost?.status === "unavailable" && !isTranscriptPicture(picture.id));
  const words =
    lost === undefined
      ? undefined
      : lost.status === "failed"
        ? retryWords()
        : missingWords(lost.status, lost.status === "unavailable" ? lost.words : undefined);
  return (
    <View style={{ width, height }}>
      {source ? (
        <Frame
          name={picture.name}
          uri={source}
          width={width}
          height={height}
          top={top}
          bottom={bottom}
          onZoomed={onZoomed}
          onBackdrop={onBackdrop}
          pinchLive={pinchLive}
        />
      ) : null}
      {words !== undefined ? (
        <View style={styles.center}>
          {retries ? (
            // a picture that did not load is asked for again by a tap on its words
            <PressableScale onPress={() => retry(picture)} accessibilityLabel={retryWords()} pressScale="press" hitSlop={CLOSE_SLOP}>
              <Text variant="body" style={styles.name}>
                {words}
              </Text>
            </PressableScale>
          ) : (
            <Text variant="body" style={styles.name}>
              {words}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** One picture whole, to tap, pinch and look into; a tap beside it is a tap on the backdrop. */
function Frame({
  name,
  uri,
  width,
  height,
  top,
  bottom,
  onZoomed,
  onBackdrop,
  pinchLive,
}: {
  name: string;
  uri: string;
  width: number;
  height: number;
  top: number;
  bottom: number;
  onZoomed?: (zoomed: boolean) => void;
  onBackdrop: () => void;
  pinchLive?: SharedValue<boolean>;
}) {
  useLanguageUpdates();
  // the picture's own size, known once it has loaded: where it lies in the frame is what tells a tap on it from a tap beside it
  const [size, setSize] = useState<{ width: number; height: number } | undefined>();
  const picture = size ? fitted(size, { top, bottom, width, height }) : undefined;
  return (
    <View style={{ width, height }}>
      <Zoomable width={width} height={height} corner={0} label={t`Photo, ${name}`} onZoomed={onZoomed} overlay={{ picture, onBackdrop }} pinchLive={pinchLive}>
        <View style={[styles.fill, { paddingTop: top, paddingBottom: bottom }]}>
          <Image
            source={{ uri }}
            style={styles.fill}
            contentFit="contain"
            alt={name}
            onLoad={(e) => setSize({ width: e.source.width, height: e.source.height })}
          />
        </View>
      </Zoomable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // the backdrop of Sylo RS's lightbox: black at 78% over the conversation, blurred on the web (a phone has no blur to give it)
  black: { backgroundColor: `rgba(0,0,0,${SCRIM})`, ...(WEB ? ({ backdropFilter: "blur(10px)" } as object) : null) },
  fill: { flex: 1 },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: 16, paddingHorizontal: 32 },
  bone: { borderRadius: 16, backgroundColor: INK },
  again: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: 20, backgroundColor: "rgba(255,255,255,.16)" },
  top: { position: "absolute", top: 0, start: 0, end: 0, flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 16 },
  close: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,.16)" },
  foot: { position: "absolute", bottom: 0, start: 0, end: 0, alignItems: "center", gap: 4, paddingHorizontal: 24 },
  count: { color: "rgba(255,255,255,.64)" },
  name: { color: "rgba(255,255,255,.85)" },
  caption: { color: "rgba(255,255,255,.92)", textAlign: "center" },
});
