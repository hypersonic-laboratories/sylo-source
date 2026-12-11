/**
 * The editor's preview: the person's picture as the app will draw it, with a little of the app over it, so what they see is what they get.
 *
 *   ╭──────────────────────╮
 *   │ Max                  │   the page's own words, straight on the picture: its three strengths (design/backdrop/derive.ts `WORDS`),
 *   │ Today                │   which are the ones the picture's floors are worked out for
 *   │ ╭──────────╮         │
 *   │ ╰──────────╯         │   bubbles and the composer: solid, as every surface over a picture is
 *   │         ╭──────────╮ │
 *   │         ╰──────────╯ │
 *   │ ╭──────────────────╮ │
 *   │ │ Message Max      │ │
 *   ╰──────────────────────╯
 *
 * - The picture is placed by the numbers the app places it by (ui/photo-place.ts), for a window of `shape`'s size, drawn smaller. On a computer that
 *   is the whole scene (ui/PhotoScene.tsx): the blurred surround and the feathered edges too.
 * - The veil (the look's dim and the tint, as one) and the grain follow shared values, so a slider moves them on the UI thread and React is not asked.
 * - Drag the picture to say what to keep in view. On a phone the picture follows the finger as a transform; the point it stands for is reported
 *   when the finger lifts (`onFocal`). The arrows do the same on the web, and a screen reader has the four moves as actions.
 * - Pinch to zoom in on it (two fingers; plus and minus on the web; two more actions for a screen reader). The zoom is part of the point
 *   (design/backdrop/fit.ts `Focal.zoom`), so it is reported the same way, and the editor's Zoom slider hands a new one in.
 */
import { useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Image, PixelRatio, Platform, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture, usePinchGesture, useSimultaneousGestures } from "react-native-gesture-handler";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import Svg, { G } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";

import { radius, usePhotoColors } from "@/design";
import { type Look, WORDS } from "@/design/backdrop/derive";
import { type Focal, MOST_ZOOM, type Size, zoomOf } from "@/design/backdrop/fit";
import { GRAIN_FILL, GRAIN_TILE, grainTile } from "@/design/backdrop/grain";
import type { BackdropPhoto } from "@/design/backdrop-store";
import { Text } from "@/ui";
import { useDecodedPhoto } from "@/ui/decoded-photo";
import { PhotoScene } from "@/ui/PhotoScene";
import { focalAfter, photoPlace, slackOf } from "@/ui/photo-place";

const WEB = Platform.OS === "web";
/** A nudge by a key or a screen reader's action: this share of the picture's slack. */
const NUDGE = 0.1;
/** A zoom by a key or a screen reader's action. */
const ZOOM_NUDGE = 0.25;
/** A pinch is drawn again when it has changed the zoom by this much: a step too small to see, so the preview is not drawn for every frame of it. */
const PINCH_STEP = 0.012;

export type PreviewShape = {
  /** The preview's own size on the screen. */
  width: number;
  height: number;
  /** The window it stands for (a phone's screen; a wide or a narrow window on a computer). */
  window: Size;
};

export type VeilValues = {
  /** The veil's strength for the look on show. */
  dim: SharedValue<number>;
  /** The tint: its colour's channels, and its strength (0: none). */
  r: SharedValue<number>;
  g: SharedValue<number>;
  b: SharedValue<number>;
  strength: SharedValue<number>;
  grain: SharedValue<number>;
};

export function EditorPreview({
  photo,
  uri,
  look,
  shape,
  focal,
  onFocal,
  veil,
  name,
}: {
  /** The picture's record: its size and its blurred surround. */
  photo: BackdropPhoto;
  /** The copy that is shown now (the editor makes it again as the softening changes). */
  uri: string;
  look: Look;
  shape: PreviewShape;
  /**
   * The point kept in view (and its zoom) as the preview opens, or a new one handed in later (a recipe's, the Zoom slider's). Between those the point
   * is the preview's own, reported through `onFocal`.
   */
  focal: Focal;
  onFocal: (focal: Focal) => void;
  veil: VeilValues;
  /** Your Sylo's name, for the preview's words. */
  name: string;
}) {
  const { t } = useLingui();
  const k = shape.width / shape.window.width;
  const density = PixelRatio.get();
  // the picture's own, with nothing over it: the veil and the grain are this preview's own layers
  const bare = useMemo(() => ({ ...photo, uri, dark: { look: "dark" as const, dim: 0, blur: 0 }, light: null, tint: null, grain: 0 }), [photo, uri]);
  // each settled change of Soften or Dither (and Reset, a recipe) makes a new copy: the one before stays drawn until the new one can be, never a blank
  // frame between them. The web waits for the browser to decode it (ui/decoded-photo.web.ts); a phone keeps the last copy under the new one until
  // that one is read, and shows it with no fade in (Android fades a new image in from nothing)
  const drawn = useDecodedPhoto(bare) ?? bare;
  const [under, setUnder] = useState<string | null>(null);
  const [top, setTop] = useState(uri);
  if (top !== uri) {
    setUnder(top);
    setTop(uri);
  }

  // the point kept in view now: this preview's own, from `focal` on (the editor reads it back through `onFocal`)
  const current = useRef(focal);
  // a new point handed in (a recipe's, not this preview's own report coming back): the picture is placed afresh for it
  const given = useRef(focal);
  // (told by its being a new object, not by its numbers: a recipe may hand in the very point the preview opened with, after the person dragged away)
  const handed = given.current !== focal;
  if (handed) {
    given.current = focal;
    current.current = focal;
  }

  // ── a phone: the picture placed once for `anchor`, then moved by a transform under the finger. It is placed again only when the preview changes
  // shape, so nothing is drawn afresh while or after a drag
  const [anchor, setAnchor] = useState(focal);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const fromX = useSharedValue(0);
  const fromY = useSharedValue(0);
  const shapeKey = `${shape.width}x${shape.height}:${shape.window.width}x${shape.window.height}`;
  const placedFor = useRef(shapeKey);
  if (placedFor.current !== shapeKey || handed) {
    placedFor.current = shapeKey;
    setAnchor(current.current);
  }
  useLayoutEffect(() => {
    tx.set(0);
    ty.set(0);
  }, [anchor, shapeKey, tx, ty]);
  const anchored = useMemo(
    () => photoPlace({ ...photo, focal: anchor }, shape.window.width, shape.window.height, WEB, density),
    [photo, anchor, shape.window.width, shape.window.height, density],
  );
  const slack = slackOf(anchored, shape.window.width, shape.window.height);

  // ── the web: the whole scene (a computer's has a surround to redraw), placed again as the picture is dragged
  const [here, setHere] = useState(focal);
  if (handed && (here.x !== focal.x || here.y !== focal.y || zoomOf(here) !== zoomOf(focal))) setHere(focal);
  const dragFrom = useRef({ focal, at: anchored });
  const begin = () => {
    dragFrom.current = {
      focal: current.current,
      at: photoPlace({ ...photo, focal: current.current }, shape.window.width, shape.window.height, true, density),
    };
  };
  const dragged = (dx: number, dy: number) => focalAfter(dragFrom.current.at, dragFrom.current.focal, shape.window.width, shape.window.height, dx / k, dy / k);
  const follow = (dx: number, dy: number) => setHere(dragged(dx, dy));
  const land = (dx: number, dy: number) => {
    const next = dragged(dx, dy);
    current.current = next;
    setHere(next);
    onFocal(next);
  };
  // a phone's: the transform as it rests, read as the point it stands for
  const rest = (x: number, y: number) => {
    const next = focalAfter(anchored, anchor, shape.window.width, shape.window.height, x / k, y / k);
    current.current = next;
    onFocal(next);
  };

  // ── zoom: the point as it is now, zoomed to `zoom`; drawn (the picture placed again), and reported when the fingers lift or a key is let go
  const zoomNow = useSharedValue(zoomOf(focal));
  const zoomFrom = useSharedValue(1);
  const zoomDrawn = useSharedValue(1);
  const handedZoom = zoomOf(focal);
  useLayoutEffect(() => {
    zoomNow.set(handedZoom);
  }, [handedZoom, zoomNow]);
  const zoomTo = (zoom: number) => {
    const held = Math.min(MOST_ZOOM, Math.max(1, zoom));
    const { zoom: _was, ...point } = current.current;
    const next: Focal = held > 1.0005 ? { ...point, zoom: held } : point;
    current.current = next;
    zoomNow.set(held);
    if (WEB) setHere(next);
    else setAnchor(next);
  };
  const zoomLand = () => onFocal(current.current);
  const pinch = usePinchGesture({
    onActivate: () => {
      "worklet";
      zoomFrom.set(zoomNow.get());
      zoomDrawn.set(zoomNow.get());
    },
    onUpdate: (e) => {
      "worklet";
      const zoom = Math.min(MOST_ZOOM, Math.max(1, zoomFrom.get() * e.scale));
      if (Math.abs(zoom - zoomDrawn.get()) < PINCH_STEP) return;
      zoomDrawn.set(zoom);
      scheduleOnRN(zoomTo, zoom);
    },
    onDeactivate: () => {
      "worklet";
      scheduleOnRN(zoomLand);
    },
  });

  const pan = usePanGesture({
    maxPointers: 1,
    minDistance: 2,
    onActivate: () => {
      "worklet";
      if (WEB) {
        scheduleOnRN(begin);
        return;
      }
      fromX.set(tx.get());
      fromY.set(ty.get());
    },
    onUpdate: (e) => {
      "worklet";
      if (WEB) {
        scheduleOnRN(follow, e.translationX, e.translationY);
        return;
      }
      tx.set(Math.min(slack.x[1] * k, Math.max(slack.x[0] * k, fromX.get() + e.translationX)));
      ty.set(Math.min(slack.y[1] * k, Math.max(slack.y[0] * k, fromY.get() + e.translationY)));
    },
    onDeactivate: (e) => {
      "worklet";
      if (WEB) scheduleOnRN(land, e.translationX, e.translationY);
      else scheduleOnRN(rest, tx.get(), ty.get());
    },
  });

  const nudge = (ax: number, ay: number) => {
    if (WEB) {
      begin();
      const room = slackOf(dragFrom.current.at, shape.window.width, shape.window.height);
      land(ax * NUDGE * (room.x[1] - room.x[0]) * k, ay * NUDGE * (room.y[1] - room.y[0]) * k);
      return;
    }
    const nx = Math.min(slack.x[1] * k, Math.max(slack.x[0] * k, tx.get() + ax * NUDGE * (slack.x[1] - slack.x[0]) * k));
    const ny = Math.min(slack.y[1] * k, Math.max(slack.y[0] * k, ty.get() + ay * NUDGE * (slack.y[1] - slack.y[0]) * k));
    tx.set(nx);
    ty.set(ny);
    rest(nx, ny);
  };
  const zoomBy = (by: number) => {
    zoomTo(zoomOf(current.current) + by);
    zoomLand();
  };
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault();
      zoomBy(e.key === "-" ? -ZOOM_NUDGE : ZOOM_NUDGE);
      return;
    }
    const by = e.key === "ArrowLeft" ? [1, 0] : e.key === "ArrowRight" ? [-1, 0] : e.key === "ArrowUp" ? [0, 1] : e.key === "ArrowDown" ? [0, -1] : null;
    if (by === null) return;
    e.preventDefault();
    nudge(by[0] ?? 0, by[1] ?? 0);
  };

  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: tx.get() }, { translateY: ty.get() }] }));
  const isLight = look === "light";
  const veiled = useAnimatedStyle(() => {
    const d = Math.min(1, Math.max(0, veil.dim.get()));
    const s = Math.min(1, Math.max(0, veil.strength.get()));
    const a = 1 - (1 - s) * (1 - d);
    if (!(a > 0)) return { opacity: 0, backgroundColor: "#000000" };
    const end = isLight ? 255 : 0;
    const mix = (c: number) => Math.round(Math.min(255, Math.max(0, (c * s * (1 - d) + end * d) / a)));
    return { opacity: a, backgroundColor: `rgb(${mix(veil.r.get())},${mix(veil.g.get())},${mix(veil.b.get())})` };
  });
  const grained = useAnimatedStyle(() => ({ opacity: veil.grain.get() }));

  const words = WORDS[look];
  // the app's own colours over this picture: the person's highlight on their bubble, a computer's tint on the surfaces
  const scheme = usePhotoColors(photo, look);
  const actions = [
    { name: "left", label: t`Move left` },
    { name: "right", label: t`Move right` },
    { name: "up", label: t`Move up` },
    { name: "down", label: t`Move down` },
    { name: "nearer", label: t`Zoom in` },
    { name: "farther", label: t`Zoom out` },
  ];
  const gesture = useSimultaneousGestures(pan, pinch);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={[styles.frame, { width: shape.width, height: shape.height, backgroundColor: photo.ground }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={t`Preview. Drag to move the picture.`}
        accessibilityActions={actions}
        onAccessibilityAction={(e) => {
          const n = e.nativeEvent.actionName;
          if (n === "nearer" || n === "farther") {
            zoomBy(n === "nearer" ? ZOOM_NUDGE : -ZOOM_NUDGE);
            return;
          }
          nudge(n === "left" ? 1 : n === "right" ? -1 : 0, n === "up" ? 1 : n === "down" ? -1 : 0);
        }}
        testID="background-preview"
        {...(WEB ? ({ tabIndex: 0, onKeyDown } as object) : null)}
      >
        {WEB ? (
          <Svg width={shape.width} height={shape.height} style={StyleSheet.absoluteFill}>
            <G transform={`scale(${k})`}>
              <PhotoScene photo={{ ...drawn, focal: here }} look="dark" width={shape.window.width} height={shape.window.height} shaped density={density} />
            </G>
          </Svg>
        ) : (
          <Animated.View style={[StyleSheet.absoluteFill, moved]}>
            {under !== null ? (
              <Image
                source={{ uri: under }}
                resizeMode="stretch"
                fadeDuration={0}
                style={{ position: "absolute", left: anchored.x * k, top: anchored.y * k, width: anchored.width * k, height: anchored.height * k }}
              />
            ) : null}
            <Image
              // one view per copy: a late load of the copy before it can't take the one under it away
              key={uri}
              source={{ uri }}
              resizeMode="stretch"
              fadeDuration={0}
              onLoad={() => setUnder(null)}
              onError={() => setUnder(null)}
              style={{ position: "absolute", left: anchored.x * k, top: anchored.y * k, width: anchored.width * k, height: anchored.height * k }}
            />
          </Animated.View>
        )}
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, grained]}>
          {WEB ? (
            <View style={[StyleSheet.absoluteFill, { backgroundImage: `url(${grainTile()})`, backgroundSize: `${GRAIN_TILE * k}px` } as object]} />
          ) : (
            <Image
              source={{ uri: grainTile(density * k), width: GRAIN_TILE * k, height: GRAIN_TILE * k }}
              resizeMode="repeat"
              style={[StyleSheet.absoluteFill, GRAIN_FILL]}
            />
          )}
        </Animated.View>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, veiled]} />
        <View pointerEvents="none" style={styles.app} importantForAccessibility="no-hide-descendants" aria-hidden>
          <View>
            <Text variant="headline" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: words[0] }}>
              {name}
            </Text>
            <Text variant="caption" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: words[2] }}>
              {t`Today`}
            </Text>
          </View>
          <View style={styles.talk}>
            <View style={[styles.bubble, styles.theirs, { backgroundColor: scheme.bubble.themBg }]} />
            <View style={[styles.bubble, styles.mine, { backgroundColor: scheme.bubble.meBg }]} />
            <Text variant="footnote" numberOfLines={2} maxFontSizeMultiplier={1.2} style={{ color: words[1] }}>
              {t`Words stay readable over your picture.`}
            </Text>
          </View>
          <View style={[styles.composer, { backgroundColor: scheme.bg.surface, borderColor: scheme.border.subtle }]}>
            <Text variant="footnote" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: scheme.text.tertiary }}>
              {t`Message ${name}`}
            </Text>
          </View>
        </View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  frame: {
    borderRadius: radius.card,
    borderCurve: "continuous",
    overflow: "hidden",
    alignSelf: "center",
    ...(WEB ? ({ cursor: "grab", touchAction: "none" } as object) : null),
  },
  app: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, padding: 14, justifyContent: "space-between" },
  talk: { gap: 8 },
  bubble: { height: 26, borderRadius: 13, borderCurve: "continuous" },
  theirs: { width: "58%", alignSelf: "flex-start" },
  mine: { width: "46%", alignSelf: "flex-end" },
  composer: { height: 36, borderRadius: 18, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, justifyContent: "center", paddingHorizontal: 14 },
});
