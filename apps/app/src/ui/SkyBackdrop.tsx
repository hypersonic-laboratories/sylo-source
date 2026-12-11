/**
 * The app's background, behind the whole app (app/_layout.tsx), drawn only while there is one: the "Sylo" sky (./SkyScene), or a person's picture
 * (./PhotoScene), over the window.
 *
 * Still, on purpose: no twinkle, no drifting. The sky moves as the day does (design/sky-store.ts looks again every three minutes and redraws only when
 * it would look different), and each part of the scene is its own memo, so a sun that has moved redraws the sun and nothing else.
 */
import { memo, useEffect, useMemo, useState } from "react";
import { Image, PixelRatio, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg from "react-native-svg";

import { GRAIN_FILL, GRAIN_TILE, grainTile } from "../design/backdrop/grain";
import { veilFor } from "../design/backdrop-store";
import { useDrawnPhoto } from "../design/drawn-photo";
import { useSky } from "../design/sky-store";
import { useTheme } from "../design/theme";
import { useMoreContrast } from "../design/useReducedMotion";
import { useBackdropSize } from "./backdrop-size";
import { PhotoScene } from "./PhotoScene";
import { photoPlace } from "./photo-place";
import { SkyScene, skyFrame } from "./SkyScene";
import { SkyVeil } from "./SkyVeil";
import { provideSkyVeil } from "./skyVeilSlot";

// the fades on the sky draw the sky itself (EdgeFade finds the veil here, so it never imports SVG)
provideSkyVeil(SkyVeil);

/** `id` names the scene's gradients: a second sky on the page (a page that lies over the app with its own sky) needs its own. */
export const SkyBackdrop = memo(function SkyBackdrop({ id = "sylo-sky" }: { id?: string }) {
  const sky = useSky((s) => s.sky);
  const { background, scheme } = useTheme();
  // the picture as it is drawn (design/drawn-photo.ts): on the web a new one takes the old one's place once it can be drawn, in the same frame as its look
  const photo = useDrawnPhoto((p) => p);
  // a phone: the picture before this one, kept under the new one until the new one is read (a new image view starts empty: the window showed through)
  // (where it was drawn, so it stays put while the new one is read)
  type Drawn = { uri: string; at: { x: number; y: number; width: number; height: number } };
  const [under, setUnder] = useState<Drawn | null>(null);
  const [shown, setShown] = useState<Drawn | null>(null);
  const { width: w, height: h } = useBackdropSize();
  const now: Drawn | null = photo === null || Platform.OS === "web" ? null : { uri: photo.uri, at: photoPlace(photo, w, h) };
  useEffect(() => {
    if (now?.uri === shown?.uri) return;
    setUnder(now === null ? null : shown);
    setShown(now);
  }, [now, shown]);
  // the device asks for more contrast: the picture's veil is then at least what that takes (design/backdrop-store.ts `veilFor`)
  const strict = useMoreContrast();
  // the window it is drawn for (on the web the page's, which a phone's keyboard does not shorten: ./backdrop-size.web.ts)
  const { width, height } = useBackdropSize();
  const { top } = useSafeAreaInsets();
  const f = useMemo(() => skyFrame(width, height, top), [width, height, top]);
  if (background === "photo") {
    if (photo === null) return null;
    // A computer's window can be any shape: the picture is drawn as the scene the fades draw (./PhotoScene.tsx, `shaped`), so it keeps to the limits
    // (a focal point, a blurred surround past them) and the fades line up with it. There is one such canvas on the web, not one a tab.
    if (Platform.OS === "web")
      return (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]}>
          <Svg width={width} height={height}>
            <PhotoScene photo={photo} look={scheme} width={width} height={height} shaped density={PixelRatio.get()} strict={strict} />
          </Svg>
        </View>
      );
    // A phone: a plain image view under a plain veil, placed by the same numbers the fades' copy of the picture is (`photoPlace`). A full-window
    // SVG canvas for each tab's copy cost about 100 MB over five tabs on an iPhone, and an image view costs the one decoded picture
    const at = photoPlace(photo, width, height);
    // the look's dim and a person's tint, as one veil; their grain between the picture and it, one small square laid edge to edge
    const veil = veilFor(photo, scheme, strict);
    const grain = photo.grain ?? 0;
    return (
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]}>
        {under !== null ? (
          <Image
            source={{ uri: under.uri }}
            resizeMode="stretch"
            fadeDuration={0}
            style={{ position: "absolute", left: under.at.x, top: under.at.y, width: under.at.width, height: under.at.height }}
          />
        ) : null}
        <Image
          source={{ uri: photo.uri }}
          resizeMode="stretch"
          // Android fades a new image in from nothing over 300 ms: the picture before it is under it instead, and goes once this one is read
          fadeDuration={0}
          onLoad={() => setUnder(null)}
          onError={() => setUnder(null)}
          style={{ position: "absolute", left: at.x, top: at.y, width: at.width, height: at.height }}
        />
        {grain > 0 ? (
          <Image
            source={{ uri: grainTile(PixelRatio.get()), width: GRAIN_TILE, height: GRAIN_TILE }}
            resizeMode="repeat"
            style={[StyleSheet.absoluteFill, GRAIN_FILL, { opacity: grain }]}
          />
        ) : null}
        {veil.alpha > 0 ? <View style={[StyleSheet.absoluteFill, { backgroundColor: veil.color, opacity: veil.alpha }]} /> : null}
      </View>
    );
  }
  if (sky === null) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width={width} height={height}>
        <SkyScene sky={sky} f={f} id={id} />
      </Svg>
    </View>
  );
});

const styles = StyleSheet.create({ clip: { overflow: "hidden" } });
