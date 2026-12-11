/**
 * ArrivalHero: the pod for "the pod opens", at the centre of the stage. Three renderers, each
 * handing over at a moment the eye can't catch:
 *
 *   1. LogoMark (0-1000 ms): the logo opens; Sylo Light spills from its seams.
 *   2. PodCondense (Skia, ~1000-1700): the pod window and a still of the hedgehog condense out of
 *      the light (blur 24 -> 0). The still is the exact frame the wave clip starts on.
 *   3. The greeting hedgehog (from ~1700, and for as long as the screen is up): the hedgehog's own greeting clip (the in-app set's, so it looks
 *      as it does in every other state), expo-video, starts on that frame at the hand-off: a blink, then the paw lifts and waves, and it sits
 *      back at rest on the frame it began on, which is the frame it starts from again: it loops with no seam, for as long as the screen is up.
 *      Always on its pale plate (the light media), in either theme; the calm twin shows that rest frame.
 *
 * Truth: a first-run greeting (wave on first run is a documented gesture). No
 * consent on this surface. Hidden from VoiceOver: the headline is the presence's line.
 */

import { t } from "@lingui/core/macro";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import { type ReactNode, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useDerivedValue } from "react-native-reanimated";
import { cssEase, duration, syloLight, syloLightKeys, useTheme, withAlpha } from "@/design";
import { LogoMark, PodCondense } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { VIDEO_FILL } from "@/presence/clips";
import { creatureMedia } from "@/presence/media/art";
import { ClearClip } from "@/presence/media/ClearClip";
import { CLEAR_ROOM, creatureRoom } from "@/presence/media/FilmedCreature";
import { WebClip } from "@/presence/media/WebClip";
import { PodRing } from "@/presence/PodRing";
import { outFn, type Script, seg, syloFn, toEnd } from "./timeline";

/**
 * The greeting hedgehog and the idle still, the frame it starts and ends on: the light media (its own pale plate), or, with clear media
 * (presence/media/art.ts), the creature cut out, its clip stacked (colour over transparency) and drawn by ClearClip / WebClip `stacked`.
 */
const CLEAR = creatureMedia() === "clear";
export const HELLO = CLEAR
  ? { video: require("@/assets/creatures/hedgehog/greeting.clear.mp4"), rest: require("@/assets/creatures/hedgehog/idle.clear.webp"), stacked: true }
  : { video: require("@/assets/creatures/hedgehog/greeting.light.mp4"), rest: require("@/assets/creatures/hedgehog/idle.light.webp"), stacked: false };
/** The clip is the creature media's, framed as every round window frames it (FilmedCreature's ROUND): its square is this much larger than the window. */
const HELLO_FIT = 1.25;
/** ROUND zooms about 52% down the window, which lifts the creature by this share of it. */
const HELLO_LIFT = 0.005;
/** The pod's window: the clip fills it, in its own backdrop (no square inside the ring); nothing behind a clear one. */
const INTERIOR = CLEAR ? CLEAR_ROOM : creatureRoom("light");

/** The window's geometry for a given size (the ring, then the character square inside it). */
export function podGeometry(size: number) {
  const stroke = size >= 60 ? 3 : 2;
  const gap = size >= 96 ? 3 : 2;
  const win = size - (stroke + gap) * 2;
  return { size, stroke, win, character: win * HELLO_FIT, lift: -win * HELLO_LIFT };
}

/** Matches the splash icon width so launch -> Arrival keeps the mark in place. */
export const LOGO_W = 76;
/** Aura diameter relative to the pod: wide enough to read as room light, not a halo. */
const AURA_SCALE = 2.6;
const LILAC = syloLight.washColors[1];
const VIOLET = syloLightKeys.deepCta.display[1];
// why: big enough to hold the core at full bloom (r ≈ 214 pt) without clipping
const CANVAS = 440;

export type ArrivalHeroProps = {
  size: number;
  script: Script;
  clock: SharedValue<number>;
  skip: SharedValue<number>;
  /** 0/1: the live renderers have taken over from the Skia poster. */
  handoff: SharedValue<number>;
  /** Mount the Skia stage (false once the hand-off is done: frees the surface). */
  stage: boolean;
  /** Mount the wave overlay (the clip is made when it is: it plays from its first frame at once). */
  overlay: boolean;
  /** Overlay visible (false crossfades it out to the presence's idle). */
  overlayOn: boolean;
  /** The parked rest frame is on screen (safe to hand over). */
  onVideoReady: () => void;
  /** Calm twin / end state: presence only, no light, no logo. */
  calm: boolean;
};

export function ArrivalHero({ size, script, clock, skip, handoff, stage, overlay, overlayOn, onVideoReady, calm }: ArrivalHeroProps) {
  useLanguageUpdates();
  const geo = podGeometry(size);

  // ── readings of the clock
  const logoOpen = useDerivedValue(() => toEnd(syloFn(seg(clock.get(), script.logoOpen)), 1, skip.get()));
  const logoStyle = useAnimatedStyle(() => {
    const e = outFn(seg(clock.get(), script.logoOut));
    const gone = toEnd(e, 1, skip.get());
    // why: the mark swells 6% as it dissolves, so it reads as becoming light rather than vanishing
    return { opacity: 1 - gone, transform: [{ scale: 1 + 0.06 * gone }] };
  });
  // linear time: PodCondense gives each reading (blur, opacity, scale) its own curve
  const condense = useDerivedValue(() => toEnd(seg(clock.get(), script.condense), 1, skip.get()));
  const pod = useDerivedValue(() => (1 - handoff.get()) * (1 - skip.get()));
  const core = useDerivedValue(() => {
    const t = clock.get();
    const v = outFn(seg(t, script.coreIn)) * (1 - outFn(seg(t, script.coreOut)));
    return toEnd(v, 0, skip.get());
  });
  const coreRadius = useDerivedValue(() => {
    const t = clock.get();
    // why: from the seam's width to past the pod's glow; it keeps widening as it fades (dissipates)
    return 24 + 150 * outFn(seg(t, script.coreIn)) + 40 * outFn(seg(t, script.coreOut));
  });
  const presenceStyle = useAnimatedStyle(() => ({ opacity: Math.max(handoff.get(), skip.get()) }));
  // The core doesn't vanish: as it fades, its light settles into a still aura around the window.
  const auraStyle = useAnimatedStyle(() => ({ opacity: toEnd(outFn(seg(clock.get(), script.coreOut)), 1, skip.get()) }));
  // the greeting on screen: a clear one would show the rest frame under it wherever it moves (its waving paw over the still's), so it goes
  const [clipUp, setClipUp] = useState(false);
  const restHidden = CLEAR && clipUp && overlay && overlayOn;

  if (calm) {
    return (
      <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Aura size={size} />
        <Ring size={size} stroke={geo.stroke} />
        <Window geo={geo}>
          <RestFrame geo={geo} />
        </Window>
      </View>
    );
  }

  return (
    <View style={{ width: size, height: size }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={[StyleSheet.absoluteFill, auraStyle]}>
        <Aura size={size} />
      </Animated.View>
      {/* under the clip until it is on screen: the window is never an empty circle */}
      <Animated.View style={[StyleSheet.absoluteFill, presenceStyle]}>
        <Ring size={size} stroke={geo.stroke} />
        <Window geo={geo}>
          <RestFrame geo={geo} hidden={restHidden} />
        </Window>
      </Animated.View>
      {overlay ? (
        <WaveOverlay
          geo={geo}
          visible={overlayOn}
          handoff={handoff}
          onReady={() => {
            setClipUp(true);
            onVideoReady();
          }}
        />
      ) : null}
      {stage ? (
        <>
          <View style={[styles.canvas, { left: (size - CANVAS) / 2, top: (size - CANVAS) / 2 }]}>
            <PodCondense {...geo} canvas={CANVAS} poster={HELLO.rest} interior={INTERIOR} condense={condense} pod={pod} core={core} coreRadius={coreRadius} />
          </View>
          <Animated.View style={[styles.logo, { left: (size - LOGO_W) / 2, top: (size - LOGO_W * (205 / 182)) / 2 }, logoStyle]}>
            <LogoMark size={LOGO_W} open={logoOpen} accessibilityLabel={t`Sylo`} />
          </Animated.View>
        </>
      ) : null}
    </View>
  );
}

/**
 * The light left in the room: a wide, static Sylo Light pool around the window (presence light,
 * allowed on the mascot halo; it never moves, so it is not a second moving light).
 */
function Aura({ size }: { size: number }) {
  const theme = useTheme();
  const d = size * AURA_SCALE;
  // why: dark gets its own numbers: a lit window on black needs less to read
  const [a, b] = theme.isDark ? [0.2, 0.08] : [0.22, 0.1];
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        width: d,
        height: d,
        left: (size - d) / 2,
        top: (size - d) / 2,
        backgroundImage: `radial-gradient(circle closest-side, ${withAlpha(LILAC, a)} 30%, ${withAlpha(VIOLET, b)} 58%, ${withAlpha(VIOLET, 0)} 100%)`,
      }}
    />
  );
}

/** The pod's ring, the one every companion in onboarding wears. */
function Ring({ size, stroke }: { size: number; stroke: number }) {
  const theme = useTheme();
  const ring = theme.light.ring;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <PodRing size={size} stroke={stroke} colors={ring.colors} positions={ring.locations} />
    </View>
  );
}

/** The round window, in the clip's own backdrop, with the inner shadow that makes it a lens (none for a clear creature: no pill to sink in). */
function Window({ geo, children }: { geo: ReturnType<typeof podGeometry>; children: ReactNode }) {
  const theme = useTheme();
  const inset = (geo.size - geo.win) / 2;
  return (
    <View style={[styles.window, { left: inset, top: inset, width: geo.win, height: geo.win, backgroundColor: INTERIOR }]} pointerEvents="none">
      {children}
      {CLEAR ? null : (
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.round,
            { boxShadow: `inset 0 ${Math.max(2, geo.win * 0.03)}px ${Math.max(6, geo.win * 0.1)}px rgba(40,24,10,${theme.isDark ? 0.28 : 0.16})` },
          ]}
        />
      )}
    </View>
  );
}

/** The character's square in the window: the hedgehog's rest frame (the frame the clip starts and ends on). */
function RestFrame({ geo, hidden = false }: { geo: ReturnType<typeof podGeometry>; hidden?: boolean }) {
  return (
    <View style={[StyleSheet.absoluteFill, styles.center, { top: geo.lift, bottom: -geo.lift, opacity: hidden ? 0 : 1 }]}>
      <Image source={HELLO.rest} style={{ width: geo.character, height: geo.character }} contentFit="cover" transition={0} />
    </View>
  );
}

/**
 * The greeting hedgehog in the pod window: played from its rest frame, looping (it ends where it began). Its own player (not the shared
 * registry's), made when the overlay is, so it starts from its first frame whenever the screen draws.
 */
function WaveOverlay({
  geo,
  visible,
  handoff,
  onReady,
}: {
  geo: ReturnType<typeof podGeometry>;
  visible: boolean;
  handoff: SharedValue<number>;
  onReady: () => void;
}) {
  // a clear greeting is Skia's (ClearClip), not a player's
  const player = useVideoPlayer(HELLO.stacked ? null : HELLO.video, (p) => {
    p.loop = true;
    p.muted = true;
    p.audioMixingMode = "mixWithOthers";
    p.play();
  });
  const [ready, setReady] = useState(false);

  // why: shown only after the hand-off frame; before it the Skia poster (same frame) is on top
  const shown = useAnimatedStyle(() => ({ opacity: handoff.get() }));
  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        {
          opacity: visible ? 1 : 0,
          transitionProperty: "opacity",
          transitionDuration: duration.crossfade,
          transitionTimingFunction: cssEase.swap,
        },
      ]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, shown]}>
        <Window geo={geo}>
          <View style={[StyleSheet.absoluteFill, styles.center, { top: geo.lift, bottom: -geo.lift }]}>
            <View style={{ width: geo.character, height: geo.character, opacity: ready ? 1 : 0 }}>
              {Platform.OS === "web" ? (
                // the web and the desktop app: a <video> of its own (presence/media/WebClip.web.tsx), which plays where expo-video's player did not
                <WebClip
                  source={HELLO.video}
                  stacked={HELLO.stacked}
                  loop
                  onReady={() => {
                    setReady(true);
                    onReady();
                  }}
                />
              ) : HELLO.stacked ? (
                <ClearClip
                  source={HELLO.video}
                  size={geo.character}
                  loop
                  onReady={() => {
                    setReady(true);
                    onReady();
                  }}
                  onEnd={() => undefined}
                />
              ) : (
                <VideoView
                  player={player}
                  nativeControls={false}
                  contentFit="cover"
                  allowsPictureInPicture={false}
                  // Android: a texture, so it is moved, faded and clipped round with the views around it (a surface drew black under them)
                  surfaceType="textureView"
                  // Safari on the iPhone plays a video without it full screen, or not at all
                  playsInline
                  onFirstFrameRender={() => {
                    setReady(true);
                    onReady();
                  }}
                  style={VIDEO_FILL}
                />
              )}
            </View>
          </View>
        </Window>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  canvas: { position: "absolute", width: CANVAS, height: CANVAS },
  logo: { position: "absolute" },
  window: { position: "absolute", borderRadius: 9999, overflow: "hidden" },
  round: { borderRadius: 9999 },
  center: { alignItems: "center", justifyContent: "center" },
});
