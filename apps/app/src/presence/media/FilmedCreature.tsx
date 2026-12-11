/**
 * FilmedCreature: a creature as filmed clips and stills (assets/creatures), with the drawn rig's props, so `Avatar` can draw either.
 *
 *   <FilmedCreature species="fox" state="working" size={120} />
 *
 * - The pill: a rounded square at `size` in the theme's pill colour, the backdrop every clip and still is composited on. `bust` zooms to
 *   head and shoulders. With clear media (`RELEASE.creatureMedia`, ./art.ts) there is no pill: the creature is cut out, with a soft shadow
 *   under it, and whatever is behind the square shows through (./ClearClip.native.tsx, WebClip.web.tsx `stacked`). `round` (a round window: the pod, the picker) is a circle instead, zoomed so the creature fills it; the window
 *   paints itself the same colour (`creatureRoom`), so neither a square nor a seam shows.
 * - The state's still always shows first; the loop fades in over it (200 ms) once its first frame is drawn. On Android a video never fades (it
 *   cuts in over the still: ./plan.ts `fadeMs`).
 * - A change of state plays through the idle hub (X to idle, then idle to Y) and then Y's loop, each cut landing on the frame the next
 *   starts on. Into needs you or guard, or where a transition is missing, it crossfades (200 ms) instead. `direct` (the chat header, whose
 *   pill speaks in the same moment) always crossfades: the 2 s walk put the laptop a second behind "Working on it…" and a second behind "Done".
 *   It also retires the old clip in the frame of the change, so the new pose's still shows with the words and its clip fades in over it.
 * - Guard is a still, never moving; offline is the idle still, greyed. Reduce Motion, `live={false}` and an Android emulator (its video draws black): stills only.
 * - A header face (./surface.ts `RestingIdleProvider`) rests: its idle plays one loop, then holds its still for REST_MS. On an iPhone and the web its clip
 *   is unmounted while it rests (./plan.ts `breathes`) and fades back in over the still; Android pauses its own player.
 * - Covering (you're typing something private, ../cover.ts) is a loop like the others: idle to covering and back through the hub, the
 *   paws up over its eyes with a shy peek; no reaction plays over it.
 * - One-shots (a wave, your Sylo's reactions) play once from idle and land back on it (./oneshot.ts).
 * - `part="fx"` draws nothing: the bubbles and z's are in the clips.
 * Players are shared by species, clip and theme, except on Android, where each layer has its own (./players.ts).
 */
import * as Device from "expo-device";
import { Image } from "expo-image";
import { type VideoPlayer, VideoView } from "expo-video";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration } from "../../design/motion";
import { useTheme } from "../../design/theme";
import { colors } from "../../design/tokens";
import { useLivingMotion } from "../../design/useReducedMotion";
import { VIDEO_FILL } from "../clips";
import type { AvatarProps } from "../rig/AvatarSvg";
import type { Species } from "../store";
import { creatureMedia, useCreatureMedia } from "./art";
import { ClearClip } from "./ClearClip";
import { hasVideo, stillOf, videoOf } from "./media";
import { GREETING, isOneShotClip, type MediaTheme, type OneShot, type PillTheme, shotFor } from "./names";
import { onCreatureOneShot } from "./oneshot";
import {
  afterOneShot,
  breathes,
  covers,
  drawn,
  endLayer,
  fadeMs,
  keptOnChange,
  type Layer,
  landed,
  mediaOn,
  plan,
  readyLayer,
  restLayer,
  type Seg,
  URGENT,
  videoDraws,
  wakeLayer,
} from "./plan";
import { acquireCreaturePlayer, releaseCreaturePlayer } from "./players";
import { BREATH_MS, REST_MS, useRestingIdle, useRoundSurfaceVideo, useSurfaceVideo } from "./surface";
import { WebClip } from "./WebClip";

export type FilmedCreatureProps = Omit<AvatarProps, "scheme"> & {
  /** The lab's side-by-side: one theme's clips whatever the app's theme. */
  scheme?: MediaTheme;
};

/** The idle loop: the rest pose. */
const isIdleClip = (clip: string): boolean => clip === "idle";

/** The pill's corner, as a share of its side; round framing is a circle. */
const CORNER = 0.28;

/** The colour a window or scene around a filmed creature paints itself: the media's own backdrop, for the theme's media (none for clear media). */
export function creatureRoom(look: MediaTheme): string {
  return look === "clear" ? CLEAR_ROOM : colors[look].creature.pill;
}

/** A clear creature's room: nothing (an rgba, so the colour helpers and Skia read it as they read a hex). */
export const CLEAR_ROOM = "rgba(0,0,0,0)";

/** The room for a window that would show `pill` media: nothing when the media is clear (./art.ts), else that pill. Outside React. */
export function roomFor(pill: PillTheme): string {
  return creatureMedia() === "clear" ? CLEAR_ROOM : creatureRoom(pill);
}

/** `roomFor`, re-read when the lab flips the media. */
export function useRoomFor(pill: PillTheme): string {
  return useCreatureMedia() === "clear" ? CLEAR_ROOM : creatureRoom(pill);
}

/** The look a filmed creature's media is in: clear (cut out) when the build says so, else the theme's pill. */
export function useMediaLook(scheme?: MediaTheme): MediaTheme {
  const theme = useTheme();
  const media = useCreatureMedia();
  if (scheme) return scheme === "clear" && mediaOn(Platform.OS, scheme) === "pill" ? "light" : scheme;
  return media === "clear" ? "clear" : theme.isDark ? "dark" : "light";
}
/** Offline, cut out: the creature greys itself (iOS draws no filter but opacity: it fades instead). */
const CLEAR_GREY = (Platform.OS === "ios" ? { opacity: 0.5 } : { filter: [{ grayscale: 1 }], opacity: 0.8 }) as object;
/** A still kept mounted (decoded, ready to show again in the frame a clip goes) but not drawn. */
const HIDDEN = { opacity: 0 } as const;
/** Head and shoulders: the creatures sit with their head in the upper half of the frame. */
const BUST = { transformOrigin: "50% 34%", transform: [{ scale: 1.55 }] } as unknown as object;
/** In a round window: the clip's margins would leave the creature small in the circle; zoomed about its middle, it fills it as the rig does. */
export const ROUND_ZOOM = 1.25;
/** The height (a fraction of the frame) the round window's zoom is about. */
export const ROUND_AT = 0.52;
export const ROUND = { transformOrigin: `50% ${ROUND_AT * 100}%`, transform: [{ scale: ROUND_ZOOM }] } as unknown as object;
/** False on an Android emulator, whose video draws black (./plan.ts `videoDraws`): the stills alone show there. */
const VIDEO_DRAWS = videoDraws(Platform.OS === "android", Device.isDevice);
/** A one-shot or transition whose end was never reported moves on after this long (they run 2 to 4 s). */
const ONCE_GIVE_UP = 6000;
/** The web's longest wait for a one-shot clip's first frame (its bytes are fetched first) before the layer moves on without it. */
const ONCE_LOAD_GIVE_UP = 20000;
/** A breath plays its idle once (BREATH_MS at most); one whose end was never reported rests a beat after that. */
const BREATH_GIVE_UP = BREATH_MS + 1000;

export function FilmedCreature({
  species,
  state,
  size,
  live = true,
  framing = "full",
  part = "all",
  scheme,
  greet = false,
  direct = false,
  onDrawn,
}: FilmedCreatureProps) {
  const look = useMediaLook(scheme);
  const running = useLivingMotion(live) && VIDEO_DRAWS;
  const [asked] = useState(greet);
  // a video on its own surface can't be clipped round: the caller masks the corners instead (./surface.ts)
  const surface = useSurfaceVideo();
  // the still that is on screen: a different one is drawn over it and the old one goes only once the new one has loaded, so the pill is never bare
  const [onScreen, setOnScreen] = useState<number | null>(null);
  // a clear clip is drawn by Skia, never on a surface: its square is round like any other
  const squared = surface && look !== "clear";
  // a clip is on screen over the still. A pill clip hides the still under it; a clear one shows it wherever the clip is clear (a moving paw
  // over the still's resting paw), so with clear media the still goes while a clip covers it
  const [covered, setCovered] = useState(false);
  const stillShows = look !== "clear" || !covered;
  if (part === "fx") return null;

  const shot = shotFor(state);
  const stillClip = shot.still;
  const loop = shot.loop;
  const once = shot.once;
  const still = stillOf(species, stillClip, look);
  // a greeting as it appears (asked once, as it mounts)
  const opening = asked && hasVideo(species, GREETING) ? GREETING : undefined;

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: squared ? 0 : framing === "round" ? size / 2 : size * CORNER,
        backgroundColor: creatureRoom(look),
        overflow: "hidden",
      }}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      <View
        style={[StyleSheet.absoluteFill, framing === "bust" ? BUST : framing === "round" ? ROUND : null, shot.grey && look === "clear" ? CLEAR_GREY : null]}
      >
        {/* each still is keyed, and the new one cuts in over the old (expo-image's own crossfade on the web lost every still when states changed fast) */}
        {onScreen !== null && onScreen !== still ? (
          <Image key={onScreen} source={onScreen} style={[StyleSheet.absoluteFill, stillShows ? null : HIDDEN]} contentFit="cover" transition={0} />
        ) : null}
        {still !== null ? (
          <Image
            key={still}
            source={still}
            style={[StyleSheet.absoluteFill, stillShows ? null : HIDDEN]}
            contentFit="cover"
            transition={0}
            onLoad={() => {
              setOnScreen(still);
              onDrawn?.();
            }}
            onError={() => onDrawn?.()}
          />
        ) : null}
        {running ? (
          <Sequence
            species={species}
            look={look}
            size={size}
            loop={loop}
            stillClip={stillClip}
            once={once}
            opening={opening}
            direct={direct}
            onCovered={setCovered}
          />
        ) : null}
      </View>
      {/* offline: the whole pill loses its colour; the blend sits on this view itself, as SyloPresence's does. A clear creature greys itself
          (CLEAR_GREY); a blend over a clear square would grey whatever is behind it too */}
      {shot.grey && look !== "clear" ? <View style={[StyleSheet.absoluteFill, styles.grey]} /> : null}
    </View>
  );
}

function Sequence({
  species,
  look,
  size,
  loop,
  stillClip,
  once,
  opening,
  direct,
  onCovered,
}: {
  species: Species;
  look: MediaTheme;
  size: number;
  loop: string | null;
  stillClip: string;
  once?: string;
  /** Played first, once, as it mounts (a greeting); never again, whatever the state does after. */
  opening?: string;
  direct: boolean;
  /** Whether a clip that has drawn its first frame is on screen (FilmedCreature hides a clear creature's still under it). */
  onCovered: (covered: boolean) => void;
}) {
  const nextId = useRef(1);
  const [first] = useState(() => plan(species, undefined, loop, stillClip, opening ?? once, direct));
  // at mount the still is already under it: no crossfade, and a still needs no layer of its own
  const [layers, setLayers] = useState<Layer[]>(() => (first[0] && first[0].mode !== "still" ? [{ ...first[0], fade: false, id: 0, ready: false }] : []));
  // what plays after the layer on top (a transition's next step, the loop a one-shot lands on)
  const queue = useRef<Seg[]>(first.slice(1));
  const layersRef = useRef(layers);
  useEffect(() => {
    layersRef.current = layers;
  }, [layers]);
  const android = Platform.OS === "android";
  const rests = useRestingIdle();
  const covered = layers.some(covers);
  useEffect(() => onCovered(covered), [covered, onCovered]);
  // gone (motion off, unmounted): the still is all there is
  useEffect(() => () => onCovered(false), [onCovered]);

  const push = useCallback((seg: Seg) => {
    const id = nextId.current++;
    setLayers((ls) => [...ls, { ...seg, id, ready: false }]);
  }, []);

  const start = useCallback(
    (segs: Seg[]) => {
      const [first, ...after] = segs;
      queue.current = after;
      if (first) push(first);
    },
    [push],
  );

  // a new state: play the way there from what is on top now
  const target = `${loop}|${stillClip}|${once ?? ""}`;
  const shown = useRef(target);
  useEffect(() => {
    if (shown.current === target) return;
    shown.current = target;
    const top = layersRef.current.at(-1);
    // a one-shot or transition already landing on this loop finishes first
    if (top?.mode === "once" && !once && queue.current.at(-1)?.clip === loop) return;
    // a greeting or reaction in the middle of playing is not cut by the state changing under it: it ends on the idle pose, and the way to the
    // new state goes on from there
    if (top?.mode === "once" && !once && isOneShotClip(top.clip) && !URGENT.has(loop ?? "") && !URGENT.has(stillClip)) {
      queue.current = afterOneShot(species, loop, stillClip, direct);
      return;
    }
    // direct: the old clip leaves in this frame (see keptOnChange), so the new pose's still shows with the words
    setLayers((ls) => keptOnChange(ls, direct));
    start(plan(species, top?.mode === "once" ? undefined : top, loop, stillClip, once, direct));
  }, [target, species, loop, stillClip, once, direct, start]);

  // your Sylo's reactions, from idle and back to it; never over guard or needs you, and never while it covers its eyes (a reaction
  // would lower its paws while you type something private)
  useEffect(
    () =>
      onCreatureOneShot((shot: OneShot) => {
        if (!loop || URGENT.has(loop) || URGENT.has(stillClip) || loop === "covering" || !hasVideo(species, shot)) return;
        const top = layersRef.current.at(-1);
        if (top?.mode === "once") return;
        start(plan(species, top, loop, stillClip, shot, direct));
      }),
    [species, loop, stillClip, direct, start],
  );

  const onReady = useCallback((id: number, fade: boolean) => {
    setLayers((ls) => readyLayer(ls, id));
    // once the new layer covers them (its crossfade done), the ones under it go and free their decoders
    setTimeout(() => setLayers((ls) => landed(ls, id)), fade ? duration.crossfade + 60 : 0);
  }, []);

  // a breath's end: its clip is unmounted and the still holds; REST_MS later it comes back
  const onRest = useCallback((id: number) => setLayers((ls) => restLayer(ls, id)), []);
  const resting = layers.find((l) => l.resting)?.id;
  useEffect(() => {
    if (resting === undefined) return;
    const t = setTimeout(() => setLayers((ls) => wakeLayer(ls, resting)), REST_MS);
    return () => clearTimeout(t);
  }, [resting]);

  const onEnd = useCallback(
    (id: number) => {
      if (layersRef.current.at(-1)?.id !== id) return;
      // Android clears a finished clip's texture to black: it stops drawing now, and the still under it (the pose it ended on) shows until the next is ready.
      // Elsewhere the clip keeps its last frame on screen, which is better than the still (softer, a shade off), until the next is ready.
      if (Platform.OS === "android") setLayers((ls) => endLayer(ls, id));
      const next = queue.current.shift();
      if (next) push(next);
    },
    [push],
  );

  return (
    <>
      {layers.map((l) => (
        <Animated.View
          key={l.id}
          style={[
            StyleSheet.absoluteFill,
            {
              opacity: drawn(l) ? 1 : 0,
              transitionProperty: "opacity",
              transitionDuration: fadeMs(l, android, direct && !l.woke ? duration.micro : duration.crossfade),
              transitionTimingFunction: cssEase.swap,
            },
          ]}
        >
          {l.resting ? null : l.mode === "still" ? (
            <StillLayer species={species} look={look} layer={l} onReady={onReady} />
          ) : (
            <ClipLayer
              species={species}
              look={look}
              size={size}
              layer={l}
              breath={breathes(l, rests, android)}
              onReady={onReady}
              onEnd={onEnd}
              onRest={onRest}
            />
          )}
        </Animated.View>
      ))}
    </>
  );
}
function StillLayer({ species, look, layer, onReady }: { species: Species; look: MediaTheme; layer: Layer; onReady: (id: number, fade: boolean) => void }) {
  const source = stillOf(species, layer.clip, look);
  return (
    <Image
      source={source}
      style={StyleSheet.absoluteFill}
      contentFit="cover"
      transition={0}
      onLoad={() => onReady(layer.id, layer.fade)}
      onError={() => onReady(layer.id, layer.fade)}
    />
  );
}

type ClipLayerProps = {
  species: Species;
  look: MediaTheme;
  /** The side of the square the creature is drawn in (pt). */
  size: number;
  layer: Layer;
  /** A resting face's idle (./plan.ts `breathes`): played once, its end reported to `onRest`, not `onEnd`. */
  breath: boolean;
  onReady: (id: number, fade: boolean) => void;
  onEnd: (id: number) => void;
  onRest: (id: number) => void;
};

/** The phones play a layer through a pooled expo-video player; the web (and the desktop app) through a <video> of its own (./WebClip.web.tsx). */
function ClipLayer(props: ClipLayerProps) {
  return Platform.OS === "web" ? <WebClipLayer {...props} /> : <NativeClipLayer {...props} />;
}

/** One layer on the web: its clip in an element of its own, which starts from the top whatever the other faces on screen are doing. */
function WebClipLayer({ species, look, layer, breath, onReady, onEnd, onRest }: ClipLayerProps) {
  const { id, clip, mode, fade } = layer;
  const source = videoOf(species, clip, look);
  const [loaded, setLoaded] = useState(false);
  const once = mode === "once" || breath;
  const done = breath ? onRest : onEnd;
  useEffect(() => {
    if (source === null) {
      onEnd(id);
      return;
    }
    // a one-shot or transition whose end never came moves on, as on the phones. Its time to play starts at its first frame, not at mount: on the web the clip's
    // bytes come first (a cold fetch on a slow first load), and a greeting must not be cut for the time that took. A clip that never loads is given up on at its own, longer, deadline.
    if (!once) return;
    const deadline = breath && loaded ? BREATH_GIVE_UP : loaded ? ONCE_GIVE_UP : ONCE_LOAD_GIVE_UP;
    const giveUp = setTimeout(() => done(id), deadline);
    return () => clearTimeout(giveUp);
  }, [source, once, breath, id, onEnd, done, loaded]);
  if (source === null) return null;
  return (
    <WebClip
      source={source}
      stacked={look === "clear"}
      loop={!once}
      onReady={() => {
        setLoaded(true);
        onReady(id, fade);
      }}
      onEnd={() => done(id)}
    />
  );
}

function NativeClipLayer(props: ClipLayerProps) {
  return props.look === "clear" ? <NativeClearLayer {...props} /> : <NativePillLayer {...props} />;
}

/** A clear clip on a phone: Skia draws it, its colour and its alpha put together (./ClearClip.native.tsx); no shared player. */
function NativeClearLayer({ species, look, layer, size, breath, onReady, onEnd, onRest }: ClipLayerProps) {
  const { id, clip, mode, fade } = layer;
  const source = videoOf(species, clip, look);
  const once = mode === "once" || breath;
  const ready = useCallback(() => onReady(id, fade), [onReady, id, fade]);
  const end = useCallback(() => (breath ? onRest : onEnd)(id), [breath, onRest, onEnd, id]);
  useEffect(() => {
    if (source === null) {
      onEnd(id);
      return;
    }
    if (!once) return;
    const giveUp = setTimeout(end, breath ? BREATH_GIVE_UP : ONCE_GIVE_UP);
    return () => clearTimeout(giveUp);
  }, [source, once, breath, id, onEnd, end]);
  if (source === null) return null;
  return <ClearClip source={source} size={size} loop={!once} onReady={ready} onEnd={end} />;
}

function NativePillLayer({ species, look, layer, breath, onReady, onEnd, onRest }: ClipLayerProps) {
  const [player, setPlayer] = useState<VideoPlayer | null>(null);
  const squareSurface = useSurfaceVideo();
  const roundSurface = useRoundSurfaceVideo();
  const onSurface = squareSurface || roundSurface;
  const { id, clip, mode, fade, fromStart } = layer;
  const restingIdle = useRestingIdle();
  // Android's resting face pauses this layer's own player; elsewhere (a pill look on an iPhone: a shared player that loops) the breath rests by unmounting
  const rests = restingIdle && Platform.OS === "android" && mode === "loop" && isIdleClip(clip);
  useEffect(() => {
    if (!breath || !player) return;
    const t = setTimeout(() => onRest(id), BREATH_MS);
    return () => clearTimeout(t);
  }, [breath, player, onRest, id]);
  // this layer's own player on Android, where one player draws on one view (./players.ts)
  const owner = useId();

  useEffect(() => {
    const p = acquireCreaturePlayer(species, clip, look, owner);
    if (!p) {
      onEnd(id);
      return;
    }
    // why in an effect: the shared player is ref-counted, acquired here and released in the cleanup (a discarded render never holds
    // one); render sees it only through state
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlayer(p);
    let sub: { remove: () => void } | null = null;
    let giveUp: ReturnType<typeof setTimeout> | null = null;
    if (mode === "once") {
      p.currentTime = 0;
      p.play();
      sub = p.addListener("playToEnd", () => onEnd(id));
      giveUp = setTimeout(() => onEnd(id), ONCE_GIVE_UP);
    } else if (fromStart) {
      // a loop picked up from a transition starts on the frame the transition ended on
      p.currentTime = 0;
      p.play();
    }
    return () => {
      sub?.remove();
      if (giveUp) clearTimeout(giveUp);
      releaseCreaturePlayer(species, clip, look, owner);
    };
  }, [species, clip, look, mode, fromStart, id, onEnd, owner]);

  // a header face's idle: one loop, then still for as long (a paused player decodes nothing and its surface keeps the frame). The hold is the
  // loop's first frame, which is its last too, so a timer that drifts off the loop's end never leaves it on a blink
  useEffect(() => {
    if (!rests || !player) return;
    let resting = false;
    let t: ReturnType<typeof setTimeout>;
    const flip = () => {
      resting = !resting;
      if (resting) {
        player.pause();
        player.currentTime = 0;
      } else player.play();
      t = setTimeout(flip, resting ? REST_MS : BREATH_MS);
    };
    t = setTimeout(flip, BREATH_MS);
    return () => clearTimeout(t);
  }, [rests, player]);

  if (!player) return null;
  return (
    <VideoView
      player={player}
      nativeControls={false}
      contentFit="cover"
      allowsPictureInPicture={false}
      // Android: the default surface draws black once a parent clips it round or moves it (the avatar's ring, its hop)
      surfaceType={onSurface ? "surfaceView" : "textureView"}
      // Safari on the iPhone plays a video without it full screen, or not at all
      playsInline
      onFirstFrameRender={() => {
        onReady(id, fade);
        // web: a shared player made before its <video> existed doesn't start when the element attaches (presence/clips.ts)
        if (Platform.OS === "web" && !player.playing) player.play();
      }}
      style={VIDEO_FILL}
    />
  );
}

const styles = StyleSheet.create({
  grey: { backgroundColor: "#808080", mixBlendMode: "saturation" },
});
