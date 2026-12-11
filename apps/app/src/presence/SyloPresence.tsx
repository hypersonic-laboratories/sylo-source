/**
 * SyloPresence: your Sylo in its pod window, behind the final presence API.
 *
 *   <SyloPresence size={120} />                         // mood + ring from the presence store
 *   <SyloPresence size={160} mood="sealed" />           // explicit mood (lab, onboarding scenes)
 *   <SyloPresence size={56} mood="guard" glow={false} /> // static guard bust on approvals
 *   <SyloPresence size={200} gesture="wave" />          // waves once, then back to its mood
 *
 * Truth: the pose IS the status. On a consent surface it only keeps company (onboarding's fine print): it never reacts to a yes. While a screen holds `useCoverEyes` (a password, a code,
 * the recovery words), it covers its eyes whatever its mood, unless it is sealed or offline (./cover.ts).
 *
 * Rendering: the drawn rig (presence/rig: the character you chose, alive in every state: thinking
 * with bubbles when a turn starts, at its laptop while it works or writes, waving, sleeping when
 * sealed). At small sizes it's a bust, and its bubbles sit outside the ring, up and to the right.
 * `art="clip"` keeps the site's filmed hedgehog (the v0 rig below) for the cinematic Arrival.
 * A plush shape bot chosen instead of a creature (presence/looks.ts) stands in the window in the rig's place, in the state's
 * nearest pose (`plushStateFor`); a `species` passed in always draws that creature.
 *
 * The filmed clips (v0 interim rig, 8.10):
 * - Circular window, warm interior per theme, 3 pt Sylo Light ring (Skia sweep / CSS conic),
 *   soft violet glow (glow.picked).
 * - Inside: the mood's still ALWAYS renders first; the shared looping clip fades in over 200 ms once
 *   its first frame renders. Mood and gesture changes crossfade 200 ms (kept under Reduce Motion).
 * - The character never exceeds 128 pt (384 px sources): bigger hosts grow the window, not it.
 * - Ring: working = slow rotation · needsYou = slow pulse · sealed = closed ring + lock badge ·
 *   offline = grey ring, desaturated still. Reduce Motion: stills only, no ring motion.
 *
 * Composition: View(a11y label) > Halo(glow + ring [+ pulse/rotate]) · Window(interior > layers
 *   (still + video) > vignette > veil) · LockBadge?
 */
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { type VideoPlayer, VideoView } from "expo-video";
import { type ComponentProps, useCallback, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";

import { withAlpha } from "../design/color";
import { cssEase, duration, ease } from "../design/motion";
import type { Style, ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { useLivingCalm, useLivingMotion } from "../design/useReducedMotion";
import { useLanguageUpdates } from "../i18n/updates";
import { useOnboarding } from "../state/onboarding";
import { acquirePlayer, type ClipName, clipAssets, clipForMood, clipsFilmed, releasePlayer, VIDEO_FILL } from "./clips";
import { coverState, useEyesCovered } from "./cover";
import { botFrame, plushStateFor } from "./looks";
import { useCreatureArt, useCreatureMedia } from "./media/art";
import { ClearClip } from "./media/ClearClip";
import { CLEAR_ROOM, useRoomFor } from "./media/FilmedCreature";
import { hasFilmed } from "./media/media";
import { useSurfaceVideo } from "./media/surface";
import { WebClip } from "./media/WebClip";
import { PodRing } from "./PodRing";
import { PlushBot } from "./plush";
import type { ShapeId } from "./plush/shapes";
import { Avatar } from "./rig/Avatar";
import type { AvatarState } from "./rig/pose";
import { type Mood, moodFor, type PresenceSnapshot, presenceLabel, type Species, usePresence, usePresenceMood } from "./store";

export type RingKind = "none" | "idle" | "working" | "needsYou" | "sealed" | "offline";

export type SyloPresenceProps = {
  /** Outer diameter in pt, ring included. The glow spills outside it. */
  size?: number;
  /** Override the store's mood (lab, scripted scenes). */
  mood?: Mood;
  /** Override the ring behaviour (defaults from the mood). */
  ring?: RingKind;
  /** Violet outer glow. Defaults on, except sealed/offline. */
  glow?: boolean;
  /** Play a one-shot gesture. Changing it back to 'wave' (or remounting) replays it. */
  gesture?: "wave" | null;
  /** Allow the looping clip (false = stills only, e.g. dense grids). Reduce Motion forces false. */
  live?: boolean;
  /**
   * Let the ring move (working spins, needs you pulses). False when another element owns the
   * screen's one moving light (callers pass it until the light arbiter exists). Default true.
   */
  moving?: boolean;
  /** Called when a one-shot gesture finishes. */
  onGestureEnd?: () => void;
  /** The rig's state, over the mood's (a call: 'phone' while it listens, 'phoneTalk' while it talks). */
  pose?: AvatarState;
  /** Which character (default: the one you chose, Settings → Appearance). */
  species?: Species;
  /** 'rig' (default): the drawn, live character. 'clip': the site's filmed hedgehog (Arrival). */
  art?: "rig" | "clip";
  /** The light media on its pale plate in dark mode too, so the creature is never on black (onboarding). */
  plate?: boolean;
  /** Greets as it appears: its greeting plays first, then it goes on into its state (Your Sylo, opened from its avatar). Read once, at mount. */
  greet?: boolean;
  /** A filmed creature changes pose at once, with no walk through its idle hub (see `direct` on the avatar): the chat header, whose pill speaks in the same moment. */
  direct?: boolean;
  /** See `onDrawn` on the avatar: called once the creature's picture is on screen (at once for anything that is not a filmed creature). */
  onDrawn?: () => void;
  /** The plush bot to draw, over the store's: null for the creature. Set with `species` by a caller that holds a look other than the stored one. */
  bot?: ShapeId | null;
  accessibilityLabel?: string;
  style?: ViewStyleProp;
  /** Over the ring and its glow alone, not the window (onboarding fades them in as the creature lands in its pod). */
  haloStyle?: ComponentProps<typeof Animated.View>["style"];
  testID?: string;
};

export const CHARACTER_MAX = 128; // why: 384 px sources are sharp only up to 128 pt at @3x

/**
 * True when the presence's window has nothing in it but the creature: a filmed creature, cut out (./media/art.ts `creatureMedia`), not a bot.
 * A caller can then set the window on a surface of its own (the chat header's glass circle); the drawn rig and the bots keep their warm interior.
 */
export function useClearWindow(): boolean {
  const species = useOnboarding((s) => s.species);
  const bot = useOnboarding((s) => s.bot);
  const art = useCreatureArt();
  const media = useCreatureMedia();
  return !bot && art === "filmed" && media === "clear" && hasFilmed(species, "idle");
}
const WAVE_MS = 4200; // the wave clip is 4.17 s; fallback end if playToEnd is missed
const CROSSFADE = FadeIn.duration(duration.crossfade).easing(ease.swap).reduceMotion(ReduceMotion.Never);

function ringForMood(mood: Mood): RingKind {
  switch (mood) {
    case "working":
      return "working";
    case "needsYou":
    case "guard":
      return "needsYou";
    case "sealed":
      return "sealed";
    case "offline":
      return "offline";
    default:
      return "idle";
  }
}

// Ring motion keyframes (Reanimated CSS animations, UI thread).
const SPIN = { from: { transform: [{ rotate: "0deg" }] }, to: { transform: [{ rotate: "360deg" }] } };
const PULSE = { from: { opacity: 0.55 }, to: { opacity: 1 } };

type Layer = { id: number; clip: ClipName; live: boolean; desaturate: boolean; first: boolean };

export function SyloPresence({
  size = 120,
  mood: moodProp,
  ring: ringProp,
  glow: glowProp,
  gesture = null,
  live = true,
  moving = true,
  onGestureEnd,
  pose,
  species: speciesProp,
  art = "rig",
  plate = false,
  greet = false,
  direct = false,
  onDrawn,
  bot: botProp,
  accessibilityLabel,
  style,
  haloStyle,
  testID,
}: SyloPresenceProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const storeMood = usePresenceMood();
  // strings and a flag, never the snapshot itself: a patch that changes something else (a reply's words arriving) draws nothing here
  const thinking = usePresence((s) => s.snapshot.activity?.thinking === true);
  const spoken = usePresence((s) => accessibilityLabel ?? presenceLabel(s.snapshot, moodProp ?? moodFor(s.snapshot, s.ui)));
  const storeGesture = usePresence((s) => s.gesture);
  const chosen = useOnboarding((s) => s.species);
  const species = speciesProp ?? chosen;
  // the bot you chose, unless a caller asked for a creature
  const chosenBot = useOnboarding((s) => s.bot);
  const bot = botProp !== undefined ? botProp : speciesProp ? null : chosenBot;
  const mood = moodProp ?? storeMood;
  // living motion: the person's Reduced holds it still, and the ring rests while the app or screen is out of sight; the device's Reduce Motion does not
  // (design/useReducedMotion.ts). Which clip is chosen follows the choice alone, so a tab switch never swaps the video for a still and back
  const living = useLivingMotion(true);
  const calm = useLivingCalm();
  // a video on its own surface is never clipped round (./media/surface.ts); the caller draws the circle over it
  const squared = useSurfaceVideo();
  const ring = ringProp ?? ringForMood(mood);
  const glow = glowProp ?? (mood !== "sealed" && mood !== "offline");

  // ── geometry
  const stroke = size >= 60 ? 3 : 2;
  const gap = size >= 96 ? 3 : 2;
  const ringInset = ring === "none" ? 0 : stroke + gap;
  const win = size - ringInset * 2;
  const artNow = useCreatureArt();
  // filmed clips (Arrival) fill the whole window in their own backdrop: no square inside the ring
  const filmedClip = art !== "rig" && artNow === "filmed" && clipsFilmed();
  const character = filmedClip ? win : Math.min(CHARACTER_MAX, win <= 72 ? win : win * 0.94);
  const vignette = win > 72 && !filmedClip;
  const framed = botFrame(win);

  // ── one-shot gesture (wave): from the prop or from the store. The state follows them as they render
  // (a wave asked at mount waves from the first frame), and the store's wave counts once per `at`
  const [waving, setWaving] = useState(gesture === "wave");
  const [seenGesture, setSeenGesture] = useState(gesture);
  if (gesture !== seenGesture) {
    setSeenGesture(gesture);
    if (gesture === "wave") setWaving(true);
  }
  const [seenStoreWave, setSeenStoreWave] = useState(storeGesture?.at ?? 0);
  if (storeGesture && storeGesture.name === "wave" && storeGesture.at !== seenStoreWave) {
    setSeenStoreWave(storeGesture.at);
    setWaving(true);
  }
  const endWave = () => {
    setWaving((w) => {
      if (w) onGestureEnd?.();
      return false;
    });
  };
  useEffect(() => {
    if (!waving) return;
    // why: under Reduce Motion the wave is a still held long enough to read, then the mood returns
    const t = setTimeout(() => endWave(), calm ? 1600 : WAVE_MS + 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waving, calm]);

  // ── target clip -> crossfaded layers
  const target = waving ? { clip: "wave" as ClipName, live: true, desaturate: false } : { desaturate: false, ...clipForMood(mood) };
  const showLive = target.live && live && !calm;
  const key = `${target.clip}|${showLive}|${!!target.desaturate}`;
  const nextId = useRef(1);
  const [layers, setLayers] = useState<Layer[]>(() => [{ id: 0, clip: target.clip, live: showLive, desaturate: !!target.desaturate, first: true }]);
  const lastKey = useRef(key);
  useEffect(() => {
    if (key === lastKey.current) return;
    lastKey.current = key;
    const id = nextId.current++;
    setLayers((ls) => [...ls, { id, clip: target.clip, live: showLive, desaturate: !!target.desaturate, first: false }]);
    // why: once the new layer is opaque (crossfade done), drop the old ones so decoders are freed
    const t = setTimeout(() => setLayers((ls) => ls.filter((l) => l.id >= id)), duration.crossfade + 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const rig = art === "rig";
  // while you type something private anywhere, it covers its eyes (./cover.ts), whatever else it was doing
  const covered = useEyesCovered();
  const avatarState: AvatarState = coverState(
    waving ? "wave" : (pose ?? stateForMood(mood, thinking ? { label: "", reading: false, thinking: true } : null)),
    mood,
    covered,
  );
  // the window paints itself the filmed media's backdrop when a filmed creature fills it (the theme's media; the clips are light),
  // so there is no seam at the ring; the drawn rig and the bots keep the warm interior
  const filmedRig = rig && !bot && artNow === "filmed" && hasFilmed(species, avatarState);
  // anything but a filmed creature draws with its first render: nothing to wait for
  const drawnRef = useRef(onDrawn);
  useEffect(() => {
    drawnRef.current = onDrawn;
  });
  useEffect(() => {
    if (!filmedRig) drawnRef.current?.();
  }, [filmedRig]);
  const clear = useCreatureMedia() === "clear";
  const filmedRoom = useRoomFor(theme.isDark && !plate ? "dark" : "light");
  const clipRoom = useRoomFor("light");
  const interior = filmedRig ? filmedRoom : filmedClip ? clipRoom : c.pod.interior;
  // a clear creature has no pill to sink into the window: no recessed-glass shadow over whatever shows behind it
  const recessed = interior !== CLEAR_ROOM;
  // a small window shows head and shoulders, its bubbles outside the ring
  const bust = win <= 72;
  const sealed = mood === "sealed";
  const label = spoken;

  const ringColors = theme.light.ring;
  // why the radius is spelled out (size / 2), here and on every circle below, never 9999: Android doesn't clamp a huge radius to the
  // circle, so the glow's shadow drew as a hard-edged square, and the window's clip let a part of the picture (a fox's tail) past the ring
  const halo: Style = glow
    ? { borderRadius: size / 2, boxShadow: `0 0 ${Math.round(size * 0.22)}px ${Math.round(size * 0.015)}px ${theme.light.glow.picked}` }
    : {};

  const pulse = ring === "needsYou" && living && moving;
  const spin = ring === "working" && living && moving;

  return (
    <View testID={testID} style={[{ width: size, height: size }, style]} accessible accessibilityRole="image" accessibilityLabel={label}>
      {/* Halo: glow + ring. Pulses (needs you) as one unit; the ring alone rotates (working). */}
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          pulse
            ? {
                animationName: PULSE,
                // why: 1.4 s each way (2.8 s cycle) reads as "waiting", away from the 0.2 Hz vestibular band
                animationDuration: 1400,
                animationDirection: "alternate",
                animationIterationCount: "infinite",
                animationTimingFunction: cssEase.inOut,
              }
            : null,
          haloStyle,
        ]}
      >
        {glow ? <View style={[StyleSheet.absoluteFill, halo]} /> : null}
        {ring !== "none" ? (
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              spin
                ? {
                    animationName: SPIN,
                    // why: one turn per 4.8 s: alive but calm, slower than a beam lap (3.6 s)
                    animationDuration: 4800,
                    animationIterationCount: "infinite",
                    animationTimingFunction: "linear",
                  }
                : null,
            ]}
          >
            <PodRing
              size={size}
              stroke={stroke}
              colors={ringColors.colors}
              positions={ringColors.locations}
              solid={ring === "offline" ? c.presence.offline : undefined}
            />
          </Animated.View>
        ) : null}
      </Animated.View>

      {/* Window */}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.window, { top: ringInset, left: ringInset, width: win, height: win, borderRadius: squared ? 0 : win / 2, backgroundColor: interior }]}
      >
        {rig && bot ? (
          <View style={[styles.botFrame, { width: framed.size, height: framed.size, left: framed.left, top: framed.top }]}>
            <PlushBot shape={bot} state={plushStateFor(avatarState)} size={framed.size} pokeable={false} paused={!live || mood === "guard"} />
          </View>
        ) : rig ? (
          <Avatar
            species={species}
            state={avatarState}
            size={win}
            live={live && mood !== "guard"}
            framing={bust ? "bust" : "round"}
            part={bust ? "character" : "all"}
            // the plate is the light pill; a clear creature has none to force
            scheme={plate && !clear ? "light" : undefined}
            greet={greet}
            direct={direct}
            onDrawn={onDrawn}
          />
        ) : (
          layers.map((l) => (
            <Animated.View
              key={l.id}
              entering={l.first ? undefined : CROSSFADE}
              style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: interior }]}
            >
              <ClipLayer clip={l.clip} live={l.live} size={character} onEnded={l.clip === "wave" ? endWave : undefined} />
            </Animated.View>
          ))
        )}
        {/* dark: the normalised clip is dimmed to the dark interior, so no lighter square shows */}
        {rig ? null : (
          <View
            style={{
              position: "absolute",
              width: character,
              height: character,
              top: (win - character) / 2,
              left: (win - character) / 2,
              backgroundColor: c.pod.clipVeil,
            }}
          />
        )}
        {vignette && !rig ? (
          <View
            style={[
              styles.vignette,
              {
                width: character,
                height: character,
                top: (win - character) / 2,
                left: (win - character) / 2,
                // why: fades the clip's square backdrop into the interior so the window reads as one room
                backgroundImage: `radial-gradient(circle closest-side, ${withAlpha(interior, 0)} 72%, ${interior} 100%)`,
              },
            ]}
          />
        ) : null}
        {target.desaturate && !waving ? (
          // offline: the whole room loses its colour (above the vignette so no warm square shows)
          // why: the blend must be on this view itself; a wrapper would isolate it and paint flat grey
          <Animated.View entering={CROSSFADE} style={[StyleSheet.absoluteFill, styles.desaturate]} />
        ) : null}
        {/* depth: a soft inner shadow so the window reads as recessed glass */}
        {recessed ? (
          <View
            style={[
              StyleSheet.absoluteFill,
              {
                borderRadius: win / 2,
                boxShadow: `inset 0 ${Math.max(2, win * 0.03)}px ${Math.max(6, win * 0.1)}px rgba(40,24,10,${theme.isDark ? 0.28 : 0.16})`,
              },
            ]}
          />
        ) : null}
        {sealed ? (
          // why: sealed = the room's light at ~25%; a canvas veil dims interior + hedgehog together
          <Animated.View entering={CROSSFADE} style={StyleSheet.absoluteFill}>
            <View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg.canvas, opacity: theme.isDark ? 0.62 : 0.5 }]} />
          </Animated.View>
        ) : null}
      </View>

      {rig && bust && !bot ? (
        // the bust's bubbles (thinking, z's, needs you) up and to the right, outside the ring
        <View pointerEvents="none" style={[styles.fx, { width: size * 1.5, height: size * 1.5, left: size * 0.12, top: -size * 0.22 }]}>
          <Avatar species={species} state={avatarState} size={size * 1.5} live={live && mood !== "guard"} part="fx" />
        </View>
      ) : null}
      {ring === "sealed" ? <LockBadge size={size} /> : null}
    </View>
  );
}

/** Still first, then the shared loop fades in on its first rendered frame. */
function ClipLayer({ clip, live, size, onEnded }: { clip: ClipName; live: boolean; size: number; onEnded?: () => void }) {
  return (
    <View style={{ width: size, height: size }}>
      <Image source={clipAssets[clip].still} style={StyleSheet.absoluteFill} contentFit="cover" transition={0} />
      {live ? <LiveClip clip={clip} size={size} onEnded={onEnded} /> : null}
    </View>
  );
}

/** The phones play the clip through a shared expo-video player; the web (and the desktop app) through a <video> of its own (media/WebClip.web.tsx). */
function LiveClip(props: { clip: ClipName; size: number; onEnded?: () => void }) {
  const Native = clipAssets[props.clip].stacked ? NativeClearLiveClip : NativeLiveClip;
  return Platform.OS === "web" ? <WebLiveClip {...props} /> : <Native {...props} />;
}

/** A clear clip on a phone: Skia draws it (media/ClearClip.native.tsx), faded in on its first frame as the pill's is. */
function NativeClearLiveClip({ clip, size, onEnded }: { clip: ClipName; size: number; onEnded?: () => void }) {
  useCreatureArt();
  const [ready, setReady] = useState(false);
  const asset = clipAssets[clip];
  const endRef = useRef(onEnded);
  useEffect(() => {
    endRef.current = onEnded;
  }, [onEnded]);
  const onReady = useCallback(() => setReady(true), []);
  const onEnd = useCallback(() => endRef.current?.(), []);
  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        { opacity: ready ? 1 : 0, transitionProperty: "opacity", transitionDuration: duration.crossfade, transitionTimingFunction: cssEase.swap },
      ]}
    >
      <ClearClip key={`${clip}:${asset.video}`} source={asset.video} size={size} loop={asset.loop} onReady={onReady} onEnd={onEnd} />
    </Animated.View>
  );
}

function WebLiveClip({ clip, onEnded }: { clip: ClipName; size: number; onEnded?: () => void }) {
  // the filmed hedgehog's clip or the site's (presence/clips.ts), read again when the lab's switch flips
  useCreatureArt();
  const [ready, setReady] = useState(false);
  const asset = clipAssets[clip];
  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        {
          opacity: ready ? 1 : 0,
          transitionProperty: "opacity",
          transitionDuration: duration.crossfade,
          transitionTimingFunction: cssEase.swap,
        },
      ]}
    >
      <WebClip
        key={`${clip}:${asset.video}`}
        source={asset.video}
        stacked={asset.stacked === true}
        loop={asset.loop}
        onReady={() => setReady(true)}
        onEnd={onEnded}
      />
    </Animated.View>
  );
}

function NativeLiveClip({ clip, onEnded }: { clip: ClipName; size: number; onEnded?: () => void }) {
  const [player, setPlayer] = useState<VideoPlayer | null>(null);
  // the filmed hedgehog's clip or the site's (presence/clips.ts): a flip of the switch plays the other
  const art = useCreatureArt();
  const [ready, setReady] = useState(false);
  const endRef = useRef(onEnded);
  useEffect(() => {
    endRef.current = onEnded;
  }, [onEnded]);

  useEffect(() => {
    const p = acquirePlayer(clip);
    // why in an effect: the shared player is refcounted, acquired here and released in the cleanup (so
    // a discarded render never holds one); render can only see it through state
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlayer(p);
    let sub: { remove: () => void } | null = null;
    if (!clipAssets[clip].loop) {
      // one-shot clips restart from the top for every gesture
      p.currentTime = 0;
      p.play();
      sub = p.addListener("playToEnd", () => endRef.current?.());
    }
    return () => {
      sub?.remove();
      releasePlayer(p);
    };
  }, [clip, art]);

  if (!player) return null;
  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        {
          opacity: ready ? 1 : 0,
          transitionProperty: "opacity",
          transitionDuration: duration.crossfade,
          transitionTimingFunction: cssEase.swap,
        },
      ]}
    >
      <VideoView
        player={player}
        nativeControls={false}
        contentFit="cover"
        allowsPictureInPicture={false}
        // Safari on the iPhone plays a video without it full screen, or not at all
        playsInline
        onFirstFrameRender={() => {
          setReady(true);
          // web: a shared player made before its <video> existed doesn't start when the element
          // attaches (it sat paused on its first frame: the avatar was a still); start the loop here
          if (Platform.OS === "web" && clipAssets[clip].loop && !player.playing) player.play();
        }}
        style={VIDEO_FILL}
      />
    </Animated.View>
  );
}

function LockBadge({ size }: { size: number }) {
  const theme = useTheme();
  // why the chip branch: a 20 pt badge would swallow a 22–28 pt accessory chip; there it is ~43% of the chip
  const d = size < 40 ? Math.round(size * 0.43) : Math.max(20, Math.round(size * 0.2));
  // why: sits on the ring at 4:30, where a lock on a porthole would be
  const r = size / 2;
  const off = r + r * Math.cos(Math.PI / 4) - d / 2;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.center,
        {
          borderRadius: d / 2,
          position: "absolute",
          width: d,
          height: d,
          left: off,
          top: off,
          backgroundColor: theme.colors.bg.surfaceRaised,
          boxShadow: theme.elevation.pill,
        },
      ]}
    >
      <SymbolView
        name={{ ios: "lock.fill", android: "lock", web: "lock" }}
        size={Math.round(d * 0.5)}
        tintColor={theme.colors.text.primary}
        weight="semibold"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  botFrame: { position: "absolute" },
  window: { position: "absolute", overflow: "hidden", alignItems: "center", justifyContent: "center" },
  center: { alignItems: "center", justifyContent: "center" },
  vignette: { position: "absolute" },
  desaturate: { backgroundColor: "#808080", mixBlendMode: "saturation" },
  fx: { position: "absolute" },
});

/** The rig's state for a mood: a turn that has started but runs nothing yet is thinking; work is the laptop. */
export function stateForMood(mood: Mood, activity: PresenceSnapshot["activity"]): AvatarState {
  switch (mood) {
    case "working":
      return activity?.thinking ? "thinking" : "working";
    case "needsYou":
      return "needsYou";
    case "guard":
      return "guard";
    case "pleased":
      return "happy";
    case "sealed":
      return "sleeping";
    case "offline":
      return "offline";
    default:
      return "idle";
  }
}
