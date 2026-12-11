/**
 * Avatar: a Sylo drawn in code, alive. One plush rig, six characters (species.ts), eleven states
 * (pose.ts): it breathes, sways, blinks, looks round and turns a little in depth when idle; thinks
 * with a paw at its chin and bubbles rising; types on a little laptop with the screen's glow on its
 * face; waves; hops with sparkles; leans in when something needs you; sleeps with z's drifting up;
 * on a call, holds a phone to its ear and listens, or talks into it.
 *
 *   <Avatar species="fox" state="thinking" size={56} />
 *   <Avatar species="hedgehog" state="idle" size={120} live={false} />   // the state's still pose
 *
 * - Built from layers, each an SVG of one part turning on its own joint (shoulders, neck, ears, the
 *   tail, the hips), moved by Reanimated on the UI thread: the same on iOS, Android and the web.
 * - One frame clock per avatar, gated like every ambient loop (in front, foreground, Reduce Motion
 *   off). Gated or `live={false}`, it holds the state's pose, eyes open.
 * - A change of state blends the old pose into the new over a beat: it moves into it, never cuts.
 * - Hidden from screen readers: the presence around it says what it's doing (SyloPresence).
 * - Shading is the plush's own: each part lit from the top left (a radial gradient), a soft
 *   highlight, and a contact shadow under it, so it reads as a soft 3D toy, not a flat sticker.
 */
import { createContext, type ReactElement, type ReactNode, useContext, useEffect, useId } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useFrameCallback, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { Circle, ClipPath, Defs, Ellipse, FeGaussianBlur, Filter, G, Path, RadialGradient, Rect, Stop, Text as SvgText } from "react-native-svg";

import { useLivingMotion, useReducedMotion } from "../../design/useReducedMotion";
import type { Species } from "../store";
import {
  alertStyle,
  armLStyle,
  armRStyle,
  bodyStyle,
  bubbleStyle,
  type CharacterStyles,
  dotStyle,
  earsStyle,
  eyesStyle,
  type FxStyles,
  faceStyle,
  glowStyle,
  grinStyle,
  happyEyesStyle,
  headStyle,
  headsetStyle,
  hmmStyle,
  type LayerStyle,
  laptopStyle,
  PIVOTS,
  rootStyle,
  type StillPose,
  shadowStyle,
  shutEyesStyle,
  smileStyle,
  sparkleStyle,
  stillPose,
  svgOpacity,
  svgTransform,
  tailStyle,
  talkStyle,
  thinkStyle,
  zzzStyle,
} from "./layers";
import { layerOrigin } from "./origin";
import { fx, jitter, spineField } from "./parts";
import { type AvatarState, mixPose, poseOf, STATE } from "./pose";
import { isLight, type SpeciesArt, shade, speciesArt } from "./species";

export type AvatarProps = {
  species: Species;
  state: AvatarState;
  /** The box (pt); the character sits in its lower part, with room above its head for bubbles. */
  size: number;
  /** False: the state's still pose (dense grids, Reduce Motion is handled for you). */
  live?: boolean;
  /**
   * 'full': the whole body, room above for its bubbles. 'bust': head and shoulders filling the box (a
   * small round window: a chat header, a chip), its bubbles drawn by a separate `part="fx"` outside it. 'round': the whole body in a round
   * window (the pod, the Look tiles): the rig draws it as 'full'; a filmed creature zooms in so it fills the circle as the rig does.
   */
  framing?: "full" | "bust" | "round";
  /** What to draw: everything; the character alone (sparkles included); or only its bubbles, z's and alert. */
  part?: "all" | "character" | "fx";
  /**
   * Its own contact shadow under its feet (default true). False where the screen moves the whole box (a hop out of
   * an egg) and draws the shadow on the ground itself, so it doesn't rise with the character.
   */
  shadow?: boolean;
  /** A filmed creature's media, whatever the app's theme: "light" keeps its pale plate in dark mode too (onboarding). */
  scheme?: "light" | "dark";
  /**
   * A filmed creature greets as it appears: its greeting is the first thing it plays, then it goes on
   * into its state. Read once, as it mounts: Your Sylo's page, opened from the avatar.
   */
  greet?: boolean;
  /**
   * A filmed creature changes pose with a cut or a short crossfade, never the two-second walk through its idle hub: for the chat header,
   * where the pose and the words beside it must change in one moment.
   */
  direct?: boolean;
  /**
   * Called when the creature's picture is on screen (a filmed creature's still has loaded), and again for each still it changes to: the caller
   * that swaps one creature for another keeps the old one up until this is called, so no empty disc shows between them. A drawn rig has nothing
   * to wait for and calls it as it mounts.
   */
  onDrawn?: () => void;
};

/** The bust: head, paws and lap filling the box (what it holds, a laptop, its paw at its chin, still shows). */
export const BUST = { transformOrigin: "50% 52%", transform: [{ scale: 1.36 }, { translateY: "2%" }] } as unknown as object;

/**
 * The smallest box (pt) drawn with the fine detail (fur strokes, spine sheen, paw creases): below it, as at a chat header's bust, it would
 * be noise, and cost draw time for nothing.
 */
export const FINE_FROM = 64;

/** ms a change of state takes to move into the new pose. */
export const BLEND = 380;
const INK = "#2E2420";

export function AvatarSvg({ species, state, size, live = true, framing = "full", part = "all", shadow = true }: AvatarProps) {
  const art = speciesArt(species);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const reduced = useReducedMotion();
  const running = useLivingMotion(live);

  const target = STATE[state];
  const from = useSharedValue(target);
  const to = useSharedValue(target);
  const k = useSharedValue(1);
  const clock = useSharedValue(0);
  const still = useSharedValue(!running);
  const blink = useSharedValue(0);
  const nextBlink = useSharedValue(2);
  const P = useSharedValue<number[]>(poseOf(target, 0, true));

  // a new state: blend from whatever it was showing (after the render: shared values aren't touched in it)
  useEffect(() => {
    if (to.get() === target) return;
    from.set(to.get());
    to.set(target);
    k.set(0);
    k.set(withTiming(1, { duration: reduced ? 0 : BLEND }));
  }, [target, reduced, from, to, k]);

  const frame = useFrameCallback((info) => {
    "worklet";
    const t = info.timestamp / 1000;
    clock.set(t);
    P.set(mixPose(poseOf(from.get(), t, false), poseOf(to.get(), t, false), k.get()));
    // a blink every 2.4–5.4 s (now and then a double), 150 ms shut and open
    const nb = nextBlink.get();
    if (t > nb + 0.15) nextBlink.set(t + 2.4 + hash01(t) * 3 - (hash01(t + 7.3) < 0.18 ? 2.2 : 0));
    const d = t - nb;
    blink.set(d >= 0 && d <= 0.15 ? Math.sin((d / 0.15) * Math.PI) : 0);
  }, false);
  // why an effect: useFrameCallback reads its autostart once (README gotcha 1)
  useEffect(() => {
    frame.setActive(running);
    still.set(!running);
    if (!running) {
      P.set(poseOf(target, 0, true));
      blink.set(0);
    }
  }, [running, frame, still, P, blink, target]);

  const s = size / 200;
  const bust = framing === "bust";
  return (
    <View style={{ width: size, height: size }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {part !== "fx" ? (
        // the bust: the head and shoulders brought up to fill the box (scaled about the face)
        <View style={[StyleSheet.absoluteFill, bust ? BUST : null]}>
          {shadow ? <Shadow P={P} size={size} id={`${uid}s`} /> : null}
          <Character P={P} clock={clock} still={still} blink={blink} art={art} size={size} s={s} uid={uid} />
          <Sparkles P={P} clock={clock} still={still} size={size} />
        </View>
      ) : null}
      {part !== "character" ? <Fx P={P} clock={clock} still={still} size={size} uid={uid} /> : null}
    </View>
  );
}

export type StillAvatarProps = {
  species: Species;
  state: AvatarState;
  /** The box (pt); the character sits in its lower part, as AvatarSvg's does. */
  size: number;
  /** Its contact shadow under its feet (default true). */
  shadow?: boolean;
  /**
   * What floats round it (default true): the thought cloud, the z's, the alert and the sparkles. False where the creature must keep inside
   * an outline (a sticker's die-cut): the body and what it holds stay, the pose still reads.
   */
  effects?: boolean;
};

/** Each state's still pose, worked out once (pure: the same for every species and size). */
const STILLS = new Map<AvatarState, StillPose>();
function stillOf(state: AvatarState): StillPose {
  let still = STILLS.get(state);
  if (!still) {
    still = stillPose(state);
    STILLS.set(state, still);
  }
  return still;
}

/**
 * The creature held in a state's still pose, drawn as one picture: the same parts as AvatarSvg, each layer a group in a single SVG, with no
 * Reanimated, no frame clock, no shared values. For many creatures at once that never move (a sticker book of 35). It looks as AvatarSvg
 * does with `live={false}`; it never blends between states (a new state is simply drawn) and has no bust.
 *
 *   <StillAvatarSvg species="fox" state="wave" size={72} shadow={false} />
 *
 * - The poses that turn the body in depth (thinking, working, wave) put the body's SVG in a view that turns in perspective, as the moving
 *   rig's root does: a flat SVG transform can't draw a perspective. Its shadow and effects stay out of that turn, as they do in the rig.
 * - Hidden from screen readers, as AvatarSvg is.
 * - The web draws each picture once as an image and reuses it (StillCreature.web.tsx); this is what both build on.
 */
export function StillAvatarSvg(props: StillAvatarProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const pictures = stillPictures(props, uid);
  const { size } = props;
  return <StillFrame size={size} pictures={pictures} draw={(picture) => picture.svg} />;
}

/**
 * A still creature as SVG pictures, back to front. `turn`: the style of the view the body's picture turns in (the rig's root: its hop and
 * its turn in depth, in perspective, about its pivot); none for a picture drawn flat.
 */
export type StillPicture = { readonly key: "under" | "character" | "over" | "whole"; readonly svg: ReactElement; readonly turn?: object };

/**
 * The SVG pictures a still creature is drawn in, back to front: one for a creature facing you; for one turned in depth, its shadow, its
 * body (turned) and its sparkles and effects, as the rig layers them. Ids in them begin with `uid`.
 */
export function stillPictures({ species, state, size, shadow = true, effects: floating = true }: StillAvatarProps, uid: string): StillPicture[] {
  const art = speciesArt(species);
  const still = stillOf(state);
  const sparkles = floating && svgOpacity(still.sparkles) !== 0;
  const effects = floating && [still.fx.think, still.fx.zzz, still.fx.alert].some((look) => svgOpacity(look) !== 0);
  const under = shadow ? <ShadowParts style={still.shadow} size={size} id={`${uid}s`} /> : null;
  const character = <CharacterParts looks={still.character} art={art} size={size} uid={uid} />;
  const over =
    sparkles || effects ? (
      <>
        {sparkles ? <SparklesParts style={still.sparkles} size={size} /> : null}
        {effects ? <FxParts looks={still.fx} size={size} uid={uid} /> : null}
      </>
    ) : null;
  if (still.turn === 0) {
    const whole = (
      <>
        {under}
        <G transform={still.hop ? `translate(0 ${still.hop})` : undefined}>{character}</G>
        {over}
      </>
    );
    return [{ key: "whole", svg: <Picture size={size}>{whole}</Picture> }];
  }
  const pictures: StillPicture[] = [];
  if (under) pictures.push({ key: "under", svg: <Picture size={size}>{under}</Picture> });
  const turn = [StyleSheet.absoluteFill, { transformOrigin: layerOrigin(PIVOTS.root, size, Platform.OS) }, rootStyle(still.pose, size, size / 200)];
  pictures.push({ key: "character", svg: <Picture size={size}>{character}</Picture>, turn });
  if (over) pictures.push({ key: "over", svg: <Picture size={size}>{over}</Picture> });
  return pictures;
}

/**
 * A still creature's box: each picture over the whole of it, the turned one in a view that turns in perspective as the rig's root does
 * (the root's own transform, about its pivot). `draw` makes each picture's content (the SVG itself, or the web's image of it).
 */
export function StillFrame({ size, pictures, draw }: { size: number; pictures: readonly StillPicture[]; draw: (picture: StillPicture) => ReactNode }) {
  return (
    <View style={{ width: size, height: size }} {...HIDDEN}>
      {pictures.map((picture) => (
        <View key={picture.key} style={picture.turn ?? StyleSheet.absoluteFill}>
          {draw(picture)}
        </View>
      ))}
    </View>
  );
}

/** One SVG over the whole box, in the rig's 200 units, drawn flat (every layer an SVG group). */
function Picture({ size, children }: { size: number; children: ReactNode }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 200 200" style={StyleSheet.absoluteFill}>
      <FlatPicture.Provider value={true}>{children}</FlatPicture.Provider>
    </Svg>
  );
}

const HIDDEN = { pointerEvents: "none", accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;

// ───────────────────────────────────────────── layers

type Pose = SharedValue<number[]>;
/** A layer's look: an animated style (the moving rig), or a still pose's plain one in rig units (StillAvatarSvg). */
type Look = LayerStyle | ReturnType<typeof useAnimatedStyle>;
type Pivot = readonly [number, number];

/**
 * True inside a still picture (StillAvatarSvg): every layer is a group in the one SVG, every part's own SVG is just its shapes. The same
 * parts draw both ways, so a still creature is the moving one stopped.
 */
const FlatPicture = createContext(false);

/** A full-box layer turning about a pivot (in the rig's 200-unit box); in a still picture, an SVG group doing the same. */
function Layer({ pivot, style, children, size }: { pivot: Pivot; style: Look; children: ReactNode; size: number }) {
  const still = useContext(FlatPicture);
  if (still) {
    const look = style as LayerStyle;
    const opacity = svgOpacity(look);
    if (opacity === 0) return null;
    return (
      <G transform={svgTransform(look, pivot)} opacity={opacity}>
        {children}
      </G>
    );
  }
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { width: size, height: size, transformOrigin: layerOrigin(pivot, size, Platform.OS) } as object, style]}>
      {children}
    </Animated.View>
  );
}

/** One part's drawing, in the rig's 200-unit box: its own SVG over the box; in a still picture, its shapes alone. */
function Art({ size, children }: { size: number; children: ReactNode }) {
  const still = useContext(FlatPicture);
  if (still) return <>{children}</>;
  return (
    <Svg width={size} height={size} viewBox="0 0 200 200" style={StyleSheet.absoluteFill}>
      {children}
    </Svg>
  );
}

/** The plush's light: a radial gradient lit from the top left. */
function Lit({ id, color, k = 1 }: { id: string; color: string; k?: number }) {
  return (
    <RadialGradient id={id} cx="38%" cy="30%" rx="72%" ry="72%" fx="34%" fy="26%">
      <Stop offset="0" stopColor={shade(color, 0.14 * k)} />
      <Stop offset="0.6" stopColor={color} />
      <Stop offset="1" stopColor={shade(color, -0.17 * k)} />
    </RadialGradient>
  );
}

export function Shadow({ P, size, id }: { P: Pose; size: number; id: string }) {
  const style = useAnimatedStyle(() => shadowStyle(P.get()));
  return <ShadowParts style={style} size={size} id={id} />;
}

function ShadowParts({ style, size, id }: { style: Look; size: number; id: string }) {
  return (
    <Layer pivot={PIVOTS.shadow} style={style} size={size}>
      <Art size={size}>
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" rx="50%" ry="50%">
            <Stop offset="0" stopColor="#000" stopOpacity="0.22" />
            <Stop offset="1" stopColor="#000" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Ellipse cx={100} cy={187} rx={58} ry={8} fill={`url(#${id})`} />
      </Art>
    </Layer>
  );
}

function Character({
  P,
  clock,
  still,
  blink,
  art,
  size,
  s,
  uid,
}: {
  P: Pose;
  clock: SharedValue<number>;
  still: SharedValue<boolean>;
  blink: SharedValue<number>;
  art: SpeciesArt;
  size: number;
  s: number;
  uid: string;
}) {
  const root = useAnimatedStyle(() => rootStyle(P.get(), size, s));
  const body = useAnimatedStyle(() => bodyStyle(P.get()));
  const tail = useAnimatedStyle(() => tailStyle(P.get()));
  const armL = useAnimatedStyle(() => armLStyle(P.get()));
  const armR = useAnimatedStyle(() => armRStyle(P.get()));
  const laptop = useAnimatedStyle(() => laptopStyle(P.get(), s));
  const head = useAnimatedStyle(() => headStyle(P.get()));
  const ears = useAnimatedStyle(() => earsStyle(P.get()));
  const face = useAnimatedStyle(() => faceStyle(P.get(), s));
  const eyes = useAnimatedStyle(() => eyesStyle(P.get(), s, blink.get()));
  const happyEyes = useAnimatedStyle(() => happyEyesStyle(P.get(), s));
  const shutEyes = useAnimatedStyle(() => shutEyesStyle(P.get(), s));
  const smile = useAnimatedStyle(() => smileStyle(P.get(), s));
  const talk = useAnimatedStyle(() => talkStyle(P.get(), s, clock.get(), still.get()));
  const headset = useAnimatedStyle(() => headsetStyle(P.get(), s));
  const grin = useAnimatedStyle(() => grinStyle(P.get(), s));
  const hmm = useAnimatedStyle(() => hmmStyle(P.get(), s));
  const glow = useAnimatedStyle(() => glowStyle(P.get()));
  const looks = { body, tail, armL, armR, laptop, head, ears, face, eyes, happyEyes, shutEyes, smile, talk, headset, grin, hmm, glow };
  return (
    <Layer pivot={PIVOTS.root} style={root} size={size}>
      <CharacterParts looks={looks} art={art} size={size} uid={uid} />
    </Layer>
  );
}

/** The character inside its root (the root, its hop and turn in depth, is the caller's): every part, each layer by its look. */
function CharacterParts({ looks, art, size, uid }: { looks: Readonly<Record<keyof CharacterStyles, Look>>; art: SpeciesArt; size: number; uid: string }) {
  const { body, tail, armL, armR, laptop, head, ears, face, eyes, happyEyes, shutEyes, smile, talk, headset, grin, hmm, glow } = looks;
  const g = (n: string) => `${uid}${n}`;
  const longEars = art.ears === "long";
  const fine = size >= FINE_FROM;
  return (
    <Layer pivot={PIVOTS.body} style={body} size={size}>
      {art.tail ? (
        <Layer pivot={PIVOTS.tail} style={tail} size={size}>
          <Art size={size}>
            <Defs>
              <Lit id={g("tl")} color={art.body} />
            </Defs>
            <Path d="M124 170 C150 172 170 154 170 128 C170 108 156 96 146 100 C154 112 156 128 148 142 C142 152 132 158 120 160 Z" fill={`url(#${g("tl")})`} />
            <Path d="M146 100 C156 96 170 108 170 124 C164 120 156 116 150 112 C148 108 147 104 146 100 Z" fill={art.light} />
          </Art>
        </Layer>
      ) : null}
      <Art size={size}>
        <Defs>
          <Lit id={g("b")} color={art.body} />
          <Lit id={g("bl")} color={art.light} k={0.5} />
          <Lit id={g("f")} color={art.foot ?? art.paw} k={0.7} />
          {art.spines ? (
            <Filter id={g("sbl")} x="-10%" y="-10%" width="120%" height="120%">
              <FeGaussianBlur stdDeviation={0.4} />
            </Filter>
          ) : null}
          {art.spines ? <SpineLight id={g("sb")} cx={100} cy={126} r={62 + 14} inner={0.62} art={art} lift={-0.14} /> : null}
          {art.spines ? <SpineLight id={g("sb2")} cx={100} cy={126} r={55 + 13} inner={0.62} art={art} /> : null}
          {art.spines ? <SpineLight id={g("sb3")} cx={100} cy={126} r={48 + 12} inner={0.62} art={art} lift={0.08} /> : null}
          <Soft id={g("ao")} color="#000" opacity={0.22} />
        </Defs>
        {/* the coat: a bushy egg of short spines behind head and body (the plush's silhouette), its rows
              overlapping like shingles, each spine pale at the tip */}
        {art.spines ? <Ellipse cx={100} cy={124} rx={55} ry={58} fill={shade(art.spineRoot ?? art.body, -0.3)} /> : null}
        {art.spines ? (
          <SpineRow args={[100, 126, 56, 62, 126, 414, 32, 14, 6.6, 7, 1]} fill={`url(#${g("sb")})`} blur={`url(#${g("sbl")})`} art={art} fine={fine} edge />
        ) : null}
        {art.spines ? (
          <SpineRow args={[100, 126, 49, 55, 130, 410, 30, 13, 6.8, 6, 2]} fill={`url(#${g("sb2")})`} blur={`url(#${g("sbl")})`} art={art} fine={fine} edge />
        ) : null}
        {art.spines ? (
          <SpineRow args={[100, 126, 42, 48, 134, 406, 27, 12, 7, 6, 8]} fill={`url(#${g("sb3")})`} blur={`url(#${g("sbl")})`} art={art} fine={fine} edge />
        ) : null}
        <Ellipse cx={100} cy={146} rx={44} ry={39} fill={`url(#${g("b")})`} />
        <Fur fluff={art.fluff} id={g("fb")} cx={100} cy={146} rx={44} ry={39} color={art.body} fine={fine} rim={!art.spines} seed={21} />
        <Ellipse cx={100} cy={152} rx={art.mask ? 33 : 28} ry={art.mask ? 31 : 26} fill={`url(#${g("bl")})`} />
        {/* the belly's edge fluffs out over the fur round it */}
        <Fur
          fluff={art.fluff}
          id={g("fl")}
          cx={100}
          cy={152}
          rx={art.mask ? 33 : 28}
          ry={art.mask ? 31 : 26}
          color={art.light}
          fine={fine}
          a0={175}
          a1={365}
          len={3.2}
          felt={0.7}
          seed={23}
        />
        {/* the belly's seam (a plush toy's stitch), and the head's soft shadow on the chest */}
        {fine ? (
          <Path d="M100 134 Q101.5 156 100 180" stroke={shade(art.light, -0.16)} strokeWidth={1} strokeLinecap="round" fill="none" opacity={0.7} />
        ) : null}
        <Ellipse cx={100} cy={125} rx={34} ry={9} fill={`url(#${g("ao")})`} />
        <Foot x={74} turn={-18} art={art} fill={`url(#${g("f")})`} fine={fine} id={g("ffl")} />
        <Foot x={126} turn={18} art={art} fill={`url(#${g("f")})`} fine={fine} id={g("ffr")} />
      </Art>
      <Layer pivot={PIVOTS.head} style={head} size={size}>
        {art.ears !== "small" && art.ears !== "none" ? (
          <Layer pivot={PIVOTS.ears} style={ears} size={size}>
            <Art size={size}>
              <Defs>
                <Lit id={g("e")} color={art.body} />
                <InnerEar id={g("ei2")} color={art.innerEar} />
              </Defs>
              <EarShapes art={art} fill={`url(#${g("e")})`} inner={`url(#${g("ei2")})`} fine={fine} id={g("fe")} />
            </Art>
          </Layer>
        ) : null}
        <Art size={size}>
          <Defs>
            <Lit id={g("h")} color={art.spines ? shade(art.spineRoot ?? art.body, 0.18) : art.body} />
            <Lit id={g("m")} color={art.light} k={0.4} />
            <Lit id={g("eo")} color={art.light} k={0.5} />
            <InnerEar id={g("ei")} color={art.innerEar} />
            {art.spines ? (
              <Filter id={g("hbl")} x="-10%" y="-10%" width="120%" height="120%">
                <FeGaussianBlur stdDeviation={0.4} />
              </Filter>
            ) : null}
            {art.spines ? <SpineLight id={g("sh")} cx={100} cy={88} r={48 + 14} inner={0.68} art={art} lift={-0.1} /> : null}
            {art.spines ? <SpineLight id={g("sh2")} cx={100} cy={88} r={46 + 13} inner={0.68} art={art} lift={0.04} /> : null}
            {art.spines ? <SpineLight id={g("sf")} cx={100} cy={94} r={41 + 11} inner={0.78} art={art} /> : null}
          </Defs>
          {/* the crown: three rows of spines, longest at the back, fanning from the brow down to the cheeks */}
          {art.spines ? (
            <SpineRow args={[100, 88, 48, 42, 150, 390, 26, 14, 7, 6, 3]} fill={`url(#${g("sh")})`} blur={`url(#${g("hbl")})`} art={art} fine={fine} edge />
          ) : null}
          {art.spines ? (
            <SpineRow args={[100, 88, 46, 40, 158, 382, 24, 13, 7, 5, 4]} fill={`url(#${g("sh2")})`} blur={`url(#${g("hbl")})`} art={art} fine={fine} edge />
          ) : null}
          <Ellipse cx={100} cy={87} rx={longEars ? 46 : 48} ry={42} fill={`url(#${g("h")})`} />
          {art.spines ? null : (
            <Fur fluff={art.fluff} id={g("fh")} cx={100} cy={87} rx={longEars ? 46 : 48} ry={42} color={art.body} fine={fine} len={4} seed={25} />
          )}
          {art.spines ? (
            <SpineRow args={[100, 91, 44, 38, 164, 376, 22, 12, 7, 4, 5]} fill={`url(#${g("sh2")})`} blur={`url(#${g("hbl")})`} art={art} fine={fine} edge />
          ) : null}
          {art.mask ? <Mask art={art} fill={`url(#${g("m")})`} /> : null}
          {/* the cream face's felt, and its chin and cheeks fluffing out over the coat */}
          {art.mask && art.spines ? (
            <Fur fluff={art.fluff} id={g("ff")} cx={100} cy={96} rx={43} ry={36} color={art.light} fine={fine} a0={8} a1={172} len={3.4} felt={0.6} seed={27} />
          ) : null}
          {art.mask && !art.spines ? (
            <Fur fluff={art.fluff} id={g("fm")} cx={100} cy={95} rx={36} ry={28} color={art.light} fine={fine} rim={false} felt={0.6} seed={29} />
          ) : null}
          {/* the brow: the shortest spines lie over the face's top edge, so face and coat meet as fur, not a line */}
          {art.spines ? (
            <SpineRow args={[100, 94, 43, 37, 188, 352, 15, 12, 6.4, 3, 6]} fill={`url(#${g("sf")})`} blur={`url(#${g("hbl")})`} art={art} fine={fine} edge />
          ) : null}
          {art.ears === "small" ? <EarShapes art={art} fill={`url(#${g("eo")})`} inner={`url(#${g("ei")})`} fine={fine} id={g("fes")} /> : null}
        </Art>
        <Layer pivot={PIVOTS.face} style={face} size={size}>
          <Art size={size}>
            <Defs>
              <Lit id={g("mz")} color={art.light} k={0.35} />
              <Lit id={g("n")} color={art.nose} k={1.4} />
              <Soft id={g("bh")} color={art.blush} opacity={0.75} />
              <Soft id={g("sn")} color="#fff" opacity={0.5} />
              <Lit id={g("mu")} color={art.light} k={0.6} />
            </Defs>
            {art.cheeks ? (
              <>
                {/* round, fluffy cheeks swelling past the head's sides (the plush's), the lower face all cream */}
                <Path
                  d="M50 97 C42 112 62 131 100 131 C138 131 158 112 150 97 C140 104 125 103 116 96 C110 92 106 93 100 93 C94 93 90 92 84 96 C75 103 60 104 50 97 Z"
                  fill={`url(#${g("mz")})`}
                />
                <Fur
                  fluff={art.fluff}
                  id={g("fc")}
                  cx={100}
                  cy={109}
                  rx={49}
                  ry={21}
                  color={art.light}
                  fine={fine}
                  a0={-8}
                  a1={188}
                  len={3.6}
                  felt={0}
                  seed={31}
                />
              </>
            ) : !art.mask ? (
              <Ellipse cx={100} cy={102} rx={20} ry={14} fill={`url(#${g("mz")})`} />
            ) : null}
            {/* the eyes' cream patches (bunny), then a raised muzzle round the nose, its sheen, and cheeks that blush at the edges */}
            {art.eyePatch ? (
              <>
                {/* one cream patch round both eyes, running down into the cheeks (the plush bunny's) */}
                <Path d="M100 80 C93 70 73 70 70 86 C68 98 74 104 82 106 L118 106 C126 104 132 98 130 86 C127 70 107 70 100 80 Z" fill={art.light} />
              </>
            ) : null}
            {!art.beak ? <Ellipse cx={100} cy={100} rx={12} ry={8.6} fill={`url(#${g("mu")})`} opacity={0.75} /> : null}
            <Ellipse cx={100} cy={99} rx={15} ry={10} fill={`url(#${g("sn")})`} />
            <Ellipse cx={70} cy={102} rx={11} ry={7} fill={`url(#${g("bh")})`} />
            <Ellipse cx={130} cy={102} rx={11} ry={7} fill={`url(#${g("bh")})`} />
            {art.beak ? (
              <Path d="M93 97 Q100 93 107 97 Q104 105 100 107 Q96 105 93 97 Z" fill={`url(#${g("n")})`} />
            ) : (
              <>
                <Ellipse cx={100} cy={96 - (art.noseScale ?? 1)} rx={7 * (art.noseScale ?? 1)} ry={5.2 * (art.noseScale ?? 1)} fill={`url(#${g("n")})`} />
                <Ellipse
                  cx={100 - 2.2 * (art.noseScale ?? 1)}
                  cy={94.2 - (art.noseScale ?? 1)}
                  rx={2.4 * (art.noseScale ?? 1)}
                  ry={1.2 * (art.noseScale ?? 1)}
                  fill="#fff"
                  opacity={0.55}
                />
                <Ellipse cx={101.8} cy={97.2} rx={1.2} ry={0.5} fill="#fff" opacity={0.18} />
              </>
            )}
          </Art>
        </Layer>
        <Layer pivot={PIVOTS.smile} style={smile} size={size}>
          <Art size={size}>
            <Path
              d={art.beak ? "M95 110 Q100 113 105 110" : "M100 100.2 L100 103.4 M93.6 102.6 Q96.8 106.6 100 103.4 Q103.2 106.6 106.4 102.6"}
              stroke={INK}
              strokeWidth={1.9}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </Art>
        </Layer>
        <Layer pivot={PIVOTS.grin} style={grin} size={size}>
          <Art size={size}>
            <Path
              d={art.beak ? "M94 109 Q100 117 106 109 Z" : "M92 100 Q100 112 108 100 Z"}
              fill="#7A3B3B"
              stroke={INK}
              strokeWidth={1.6}
              strokeLinejoin="round"
            />
          </Art>
        </Layer>
        <Layer pivot={PIVOTS.talk} style={talk} size={size}>
          <Art size={size}>
            <Ellipse cx={100} cy={art.beak ? 110 : 103} rx={5} ry={4.2} fill="#7A3B3B" stroke={INK} strokeWidth={1.6} />
          </Art>
        </Layer>
        <Layer pivot={PIVOTS.hmm} style={hmm} size={size}>
          <Art size={size}>
            <Path d={art.beak ? "M96 111 L104 110" : "M95 103 Q101 101 106 103"} stroke={INK} strokeWidth={2.2} strokeLinecap="round" fill="none" />
          </Art>
        </Layer>
        <Layer pivot={PIVOTS.eyes} style={eyes} size={size}>
          <Art size={size}>
            <Eyes art={art} id={g("iris")} />
          </Art>
        </Layer>
        <Layer pivot={PIVOTS.happyEyes} style={happyEyes} size={size}>
          <Art size={size}>
            <Path d="M77 89 Q83 81 89 89 M111 89 Q117 81 123 89" stroke={INK} strokeWidth={2.6} strokeLinecap="round" fill="none" />
          </Art>
        </Layer>
        <Layer pivot={PIVOTS.shutEyes} style={shutEyes} size={size}>
          <Art size={size}>
            <Path d="M77 87 Q83 92 89 87 M111 87 Q117 92 123 87" stroke={INK} strokeWidth={2.4} strokeLinecap="round" fill="none" />
          </Art>
        </Layer>
        <Layer pivot={PIVOTS.glow} style={glow} size={size}>
          <Art size={size}>
            <Defs>
              <RadialGradient id={g("gl")} cx="50%" cy="80%" rx="60%" ry="60%">
                <Stop offset="0" stopColor="#9FD2FF" stopOpacity="0.55" />
                <Stop offset="1" stopColor="#9FD2FF" stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Ellipse cx={100} cy={104} rx={46} ry={30} fill={`url(#${g("gl")})`} />
          </Art>
        </Layer>
        {/* the headset: a band over the head, the ear cups, a boom mic to the mouth (calls, and work) */}
        <Layer pivot={PIVOTS.headset} style={headset} size={size}>
          <Art size={size}>
            <Path d="M53 76 C51 34 149 34 147 76" stroke="#2B2E3A" strokeWidth={5.2} strokeLinecap="round" fill="none" />
            <Path d="M53 76 C51 34 149 34 147 76" stroke="#4A4F60" strokeWidth={1.6} strokeLinecap="round" fill="none" opacity={0.8} />
            <Path d="M54 92 Q57 116 91 109" stroke="#2B2E3A" strokeWidth={2.4} strokeLinecap="round" fill="none" />
            <Rect x={86.5} y={105.5} width={9} height={7} rx={3.5} fill="#1E2029" />
            <Rect x={141} y={72} width={12} height={22} rx={6} fill="#2B2E3A" />
            <Rect x={142.5} y={74} width={9} height={18} rx={4.5} fill="#3D4252" />
            <Rect x={47} y={70} width={12} height={26} rx={6} fill="#2B2E3A" />
            <Rect x={49} y={72.5} width={8} height={21} rx={4} fill="#3D4252" />
            <Circle cx={55} cy={88} r={1.3} fill="#4A8FE0" />
          </Art>
        </Layer>
      </Layer>
      <Layer pivot={PIVOTS.armL} style={armL} size={size}>
        <Art size={size}>
          <Defs>
            <Lit id={g("al")} color={art.sleeve ?? art.paw} />
            <Lit id={g("pl")} color={art.paw} k={0.7} />
          </Defs>
          <Arm x={67} y={126} art={art} fill={`url(#${g("al")})`} paw={`url(#${g("pl")})`} fine={fine} id={g("fal")} />
        </Art>
      </Layer>
      <Layer pivot={PIVOTS.armR} style={armR} size={size}>
        <Art size={size}>
          <Defs>
            <Lit id={g("ar")} color={art.sleeve ?? art.paw} />
            <Lit id={g("pr")} color={art.paw} k={0.7} />
          </Defs>
          <Arm x={133} y={126} art={art} fill={`url(#${g("ar")})`} paw={`url(#${g("pr")})`} fine={fine} id={g("far")} />
        </Art>
      </Layer>
      <Layer pivot={PIVOTS.laptop} style={laptop} size={size}>
        <Art size={size}>
          <Defs>
            <Lit id={g("lp")} color="#C7BEEA" />
          </Defs>
          <Rect x={54} y={168} width={92} height={8} rx={4} fill="#9C93C4" />
          {/* the lid in 3/4: its far (right) edge a little shorter and its side's thickness showing */}
          <Path d="M132 137 L137 136 L141 168 L137 171 Z" fill="#9C93C4" />
          <Path d="M66 134 Q99 131 132 137 L137 171 Q100 173 61 170 Z" fill={`url(#${g("lp")})`} stroke="#B3A9DE" strokeWidth={1.5} strokeLinejoin="round" />
          <Path d="M72 139 Q99 136 126 141" stroke="#fff" strokeOpacity={0.55} strokeWidth={2} strokeLinecap="round" fill="none" />
          <Rect x={92} y={150} width={12} height={12} rx={3.5} fill="#fff" opacity={0.45} transform="skewY(3)" />
        </Art>
      </Layer>
    </Layer>
  );
}

/** An arm: its fur sleeve, then the paw (a darker mitten with two creases between its fingers). */
function Arm({ x, y, art, fill, paw, fine, id }: { x: number; y: number; art: SpeciesArt; fill: string; paw: string; fine: boolean; id: string }) {
  if (art.flippers)
    return (
      <>
        <Ellipse cx={x} cy={y + 20} rx={8} ry={23} fill={fill} />
        <Fur fluff={art.fluff} id={id} cx={x} cy={y + 20} rx={8} ry={23} color={art.paw} fine={fine} len={2.6} half={6} felt={0.8} seed={33} />
      </>
    );
  // dark paws show their fingers' creases; pale ones (fox, bunny) read clean, as the renders do
  const crease = shade(art.paw, -0.35);
  return (
    <>
      <Rect x={x - 9.5} y={y - 5} width={19} height={34} rx={9.5} fill={fill} />
      <Fur fluff={art.fluff} id={id} cx={x} cy={y + 11} rx={9.5} ry={17} color={art.sleeve ?? art.paw} fine={fine} len={2.8} half={7} felt={0.9} seed={35} />
      {fine ? (
        <Path
          d={`M${x - 7} ${y + 22} q3 2 6 0 M${x + 1} ${y + 24} q3 1.6 6 -0.4`}
          stroke={shade(art.sleeve ?? art.paw, -0.18)}
          strokeWidth={1}
          strokeLinecap="round"
          fill="none"
          opacity={0.6}
        />
      ) : null}
      <Ellipse cx={x} cy={y + 38} rx={10} ry={4} fill="#000" opacity={0.08} />
      <Ellipse cx={x} cy={y + 31} rx={10.8} ry={9.4} fill={paw} />
      {fine && !isLight(art.paw) ? (
        <Path
          d={`M${x - 3.4} ${y + 34} q-0.2 3 0.4 5.6 M${x + 3.2} ${y + 34} q0.2 3 -0.4 5.6`}
          stroke={crease}
          strokeWidth={1.2}
          strokeLinecap="round"
          fill="none"
          opacity={0.85}
        />
      ) : null}
    </>
  );
}

/** A foot, its sole to us: the dark foot, a softer pad, three toe beans and a little shine. */
function Foot({ x, turn, art, fill, fine, id }: { x: number; turn: number; art: SpeciesArt; fill: string; fine: boolean; id: string }) {
  const pad = art.pad ?? shade(art.paw, art.beak ? -0.12 : 0.24);
  return (
    <G transform={`rotate(${turn} ${x} 181)`}>
      <Ellipse cx={x} cy={190} rx={15} ry={3.4} fill="#000" opacity={0.1} />
      <Ellipse cx={x} cy={180} rx={16.5} ry={12.5} fill={fill} />
      {art.beak ? null : (
        <Fur fluff={art.fluff} id={id} cx={x} cy={180} rx={16.5} ry={12.5} color={art.foot ?? art.paw} fine={fine} len={1.5} half={7} felt={0} seed={37 + x} />
      )}
      {art.beak ? null : (
        <>
          <Ellipse cx={x} cy={183.4} rx={8.4} ry={6.4} fill={pad} />
          <Circle cx={x - 9} cy={175.6} r={2.4} fill={pad} />
          <Circle cx={x - 3.2} cy={172.8} r={2.6} fill={pad} />
          <Circle cx={x + 3.2} cy={172.8} r={2.6} fill={pad} />
          <Circle cx={x + 9} cy={175.6} r={2.4} fill={pad} />
        </>
      )}
    </G>
  );
}

function EarShapes({ art, fill, inner, fine = false, id = "" }: { art: SpeciesArt; fill: string; inner?: string; fine?: boolean; id?: string }) {
  switch (art.ears) {
    case "round":
      return (
        <G>
          <Circle cx={64} cy={52} r={15} fill={fill} />
          <Fur fluff={art.fluff} id={`${id}l`} cx={64} cy={52} rx={15} ry={15} color={art.body} fine={fine} len={3} felt={0.8} seed={45} />
          <Circle cx={136} cy={52} r={15} fill={fill} />
          <Fur fluff={art.fluff} id={`${id}r`} cx={136} cy={52} rx={15} ry={15} color={art.body} fine={fine} len={3} felt={0.8} seed={47} />
          <Circle cx={65} cy={53} r={8} fill={inner ?? art.innerEar} />
          <Circle cx={135} cy={53} r={8} fill={inner ?? art.innerEar} />
        </G>
      );
    case "pointed":
      return (
        <G>
          <Path d="M56 70 Q58 36 70 22 Q84 38 92 56 Z" fill={fill} />
          <Path d="M144 70 Q142 36 130 22 Q116 38 108 56 Z" fill={fill} />
          <Path
            d="M56 70 Q58 36 70 22 Q84 38 92 56 M144 70 Q142 36 130 22 Q116 38 108 56"
            stroke={shade(art.body, -0.28)}
            strokeWidth={1.4}
            strokeLinejoin="round"
            fill="none"
            opacity={0.7}
          />
          <Path d="M64 60 Q66 40 71 32 Q79 42 84 54 Z" fill={inner ?? art.innerEar} />
          <Path d="M136 60 Q134 40 129 32 Q121 42 116 54 Z" fill={inner ?? art.innerEar} />
          {/* the fluff inside: a few cream strands rising from the ear's base */}
          <Path
            d="M68 58 Q69 48 71 40 M73 57 Q74 49 75 43 M78 56 Q78 50 78 46 M132 58 Q131 48 129 40 M127 57 Q126 49 125 43 M122 56 Q122 50 122 46"
            stroke={art.light}
            strokeWidth={1.4}
            strokeLinecap="round"
            fill="none"
          />
        </G>
      );
    case "long":
      return (
        <G>
          <G transform={`rotate(${-(10 + (art.earFall ?? 0))} 82 58)`}>
            <Ellipse cx={82} cy={30} rx={12.5} ry={31} fill={fill} />
            <Fur fluff={art.fluff} id={`${id}l`} cx={82} cy={30} rx={12.5} ry={31} color={art.body} fine={fine} len={3} felt={0.8} seed={41} />
            <Ellipse cx={82} cy={33} rx={6.5} ry={23} fill={inner ?? art.innerEar} />
          </G>
          <G transform={`rotate(${10 + (art.earFall ?? 0)} 118 58)`}>
            <Ellipse cx={118} cy={30} rx={12.5} ry={31} fill={fill} />
            <Fur fluff={art.fluff} id={`${id}r`} cx={118} cy={30} rx={12.5} ry={31} color={art.body} fine={fine} len={3} felt={0.8} seed={43} />
            <Ellipse cx={118} cy={33} rx={6.5} ry={23} fill={inner ?? art.innerEar} />
          </G>
        </G>
      );
    case "small":
      return (
        <G>
          <Ellipse cx={68} cy={67} rx={11} ry={10.2} fill={fill} transform="rotate(-20 68 67)" />
          <Fur fluff={art.fluff} id={`${id}l`} cx={68} cy={67} rx={11} ry={10.2} color={art.light} fine={fine} len={2.2} felt={0} seed={49} />
          <Ellipse cx={132} cy={67} rx={11} ry={10.2} fill={fill} transform="rotate(20 132 67)" />
          <Fur fluff={art.fluff} id={`${id}r`} cx={132} cy={67} rx={11} ry={10.2} color={art.light} fine={fine} len={2.2} felt={0} seed={51} />
          <Ellipse cx={68.5} cy={67.6} rx={8.2} ry={7.5} fill={inner ?? art.innerEar} transform="rotate(-20 68.5 67.6)" />
          <Ellipse cx={131.5} cy={67.6} rx={8.2} ry={7.5} fill={inner ?? art.innerEar} transform="rotate(20 131.5 67.6)" />
        </G>
      );
    case "tufts":
      return (
        <G>
          {/* soft rounded tufts (the plush owl's), not a cat's points */}
          <Path d="M58 64 Q52 44 64 36 Q76 34 82 50 Z" fill={fill} />
          <Path d="M142 64 Q148 44 136 36 Q124 34 118 50 Z" fill={fill} />
          <Fur fluff={art.fluff} id={`${id}l`} cx={67} cy={48} rx={11} ry={11} color={art.body} fine={fine} a0={150} a1={330} len={2.6} felt={0} seed={53} />
          <Fur fluff={art.fluff} id={`${id}r`} cx={133} cy={48} rx={11} ry={11} color={art.body} fine={fine} a0={210} a1={390} len={2.6} felt={0} seed={55} />
        </G>
      );
    default:
      return null;
  }
}

/** The face's lighter mask (hedgehog, penguin, owl). */
function Mask({ art, fill }: { art: SpeciesArt; fill: string }) {
  if (art.id === "penguin")
    return (
      <G>
        <Ellipse cx={86} cy={96} rx={22} ry={26} fill={fill} />
        <Ellipse cx={114} cy={96} rx={22} ry={26} fill={fill} />
        <Ellipse cx={100} cy={108} rx={26} ry={16} fill={fill} />
      </G>
    );
  if (art.id === "owl")
    return (
      <G>
        <Path
          d="M100 74 C92 62 62 62 60 86 C58 104 76 116 100 120 C124 116 142 104 140 86 C138 62 108 62 100 74 Z"
          fill={fill}
          stroke={shade(art.body, -0.12)}
          strokeWidth={1.4}
          strokeOpacity={0.5}
        />
      </G>
    );
  // the hedgehog's face: wide, full-cheeked, a little square (the plush's), not an oval
  return <Path d="M56 96 C56 68 76 58 100 58 C124 58 144 68 144 96 C144 120 126 133 100 133 C74 133 56 120 56 96 Z" fill={fill} />;
}

/** The eyes: a glossy brown-black iris (lit from above), a big catchlight, a small one, and a rim of light below. */
function Eyes({ art, id }: { art: SpeciesArt; id: string }) {
  const r = art.bigEyes ? 7.6 : 5.9;
  return (
    <G>
      <Defs>
        <RadialGradient id={id} cx="42%" cy="34%" rx="70%" ry="70%" fx="40%" fy="30%">
          <Stop offset="0" stopColor="#6B4A38" />
          <Stop offset="0.55" stopColor="#2A1B15" />
          <Stop offset="1" stopColor="#0E0907" />
        </RadialGradient>
      </Defs>
      {art.bigEyes ? (
        <>
          <Circle cx={83} cy={87} r={r + 3.4} fill={art.eyeRing ?? "#E9A23E"} />
          <Circle cx={117} cy={87} r={r + 3.4} fill={art.eyeRing ?? "#E9A23E"} />
        </>
      ) : null}
      {[83, 117].map((cx) => (
        <G key={cx}>
          <Circle cx={cx} cy={87} r={r} fill={`url(#${id})`} />
          <Path
            d={`M${cx - r * 0.72} ${87 + r * 0.42} Q${cx} ${87 + r * 1.02} ${cx + r * 0.72} ${87 + r * 0.42}`}
            stroke="#fff"
            strokeWidth={0.9}
            strokeLinecap="round"
            fill="none"
            opacity={0.28}
          />
          <Circle cx={cx - r * 0.3} cy={87 - r * 0.34} r={r * 0.28} fill="#fff" />
          <Circle cx={cx + r * 0.32} cy={87 + r * 0.32} r={r * 0.11} fill="#fff" opacity={0.7} />
        </G>
      ))}
    </G>
  );
}

/**
 * The felt on the spines: a few strands down each tuft, from its root toward its tip, light and dark in
 * turn (placed exactly as spineField places its tufts, so each strand sits on its own spine).
 */
function spineStrands(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  a0: number,
  a1: number,
  n: number,
  len: number,
  half: number,
  lean: number,
  seed: number,
): { light: string; dark: string } {
  const at = (deg: number, out: number) => {
    const a = (deg * Math.PI) / 180;
    return [cx + (rx + out) * Math.cos(a), cy + (ry + out) * Math.sin(a)];
  };
  let light = "";
  let dark = "";
  for (let i = 0; i < n; i++) {
    const deg = a0 + ((a1 - a0) * (i + 0.5 + jitter(i, seed) * 0.3)) / n;
    const tilt = lean * (Math.cos((deg * Math.PI) / 180) >= 0 ? 1 : -1);
    const L = len * (0.82 + 0.24 * jitter(i, seed + 7));
    const w = half * (0.85 + 0.25 * jitter(i, seed + 3));
    for (const [k, off] of [-0.45, 0, 0.45].entries()) {
      const [x0, y0] = at(deg + w * off, -2);
      const [x1, y1] = at(deg + tilt * 0.8 + w * off * 0.3, L * (0.62 + 0.18 * Math.abs(jitter(i, seed + 11 + k))));
      const seg = `M${fx(x0)} ${fx(y0)} L${fx(x1)} ${fx(y1)} `;
      if ((i + k) % 2) light += seg;
      else dark += seg;
    }
  }
  return { light, dark };
}

/** One row of spines: soft-edged tufts (a breath of blur) with felt strands down each one. */
function SpineRow({
  args,
  fill,
  blur,
  art,
  fine,
  edge,
}: {
  args: [number, number, number, number, number, number, number, number, number, number, number];
  fill: string;
  blur: string;
  art: SpeciesArt;
  fine: boolean;
  edge: boolean;
}) {
  const strands = fine ? spineStrands(...args) : null;
  const mid = art.spineMid ?? art.body;
  return (
    <G>
      <Path
        d={spineField(...args)}
        fill={fill}
        filter={fine ? blur : undefined}
        stroke={edge ? shade(art.spineRoot ?? art.body, -0.4) : undefined}
        strokeWidth={0.5}
        strokeOpacity={0.22}
      />
      {strands ? (
        <>
          <Path d={strands.dark} stroke={shade(mid, -0.3)} strokeWidth={0.5} strokeLinecap="round" fill="none" opacity={0.35} />
          <Path d={strands.light} stroke={art.spineTip ?? shade(mid, 0.3)} strokeWidth={0.5} strokeLinecap="round" fill="none" opacity={0.4} />
        </>
      ) : null}
    </G>
  );
}

/** The spines' light: dark at the root (the ellipse's edge, `inner` of the radius), pale at the tips. */
function SpineLight({ id, cx, cy, r, inner, art, lift = 0 }: { id: string; cx: number; cy: number; r: number; inner: number; art: SpeciesArt; lift?: number }) {
  const root = shade(art.spineRoot ?? shade(art.body, -0.3), lift);
  const tip = shade(art.spineTip ?? shade(art.body, 0.4), lift * 0.5);
  return (
    <RadialGradient id={id} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r={r} fx={cx} fy={cy}>
      <Stop offset="0" stopColor={shade(root, -0.25)} />
      <Stop offset={String(inner)} stopColor={root} />
      <Stop offset={String(inner + (1 - inner) * 0.42)} stopColor={shade(art.spineMid ?? shade(root, 0.24), lift)} />
      <Stop offset="1" stopColor={tip} />
    </RadialGradient>
  );
}

// ───────────────────────────────────────────── fur: a plush's fluffy outline and its felt

/**
 * Small soft tufts along an ellipse's edge from a0 to a1 (deg, clockwise from +x): their roots just
 * inside the line, their tips `len` out (or in, `dir` -1, a light patch fluffing into the fur round
 * it). Drawn in the fur's own colour and lightly blurred, they make the outline fluffy, not drawn.
 */
function tufts(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n: number, len: number, half: number, seed: number, dir = 1): string {
  const at = (deg: number, out: number) => {
    const a = (deg * Math.PI) / 180;
    return [cx + (rx + out) * Math.cos(a), cy + (ry + out) * Math.sin(a)];
  };
  let d = "";
  for (let i = 0; i < n; i++) {
    const deg = a0 + ((a1 - a0) * (i + 0.5 + jitter(i, seed) * 0.4)) / n;
    const w = half * (0.8 + 0.4 * Math.abs(jitter(i, seed + 3)));
    const L = len * (0.6 + 0.6 * Math.abs(jitter(i, seed + 5)));
    const [b1x, b1y] = at(deg - w, -dir * 1.4);
    const [b2x, b2y] = at(deg + w, -dir * 1.4);
    const [tx, ty] = at(deg + w * 0.5 * jitter(i, seed + 7), dir * L);
    const [c1x, c1y] = at(deg - w * 0.7, dir * L * 0.45);
    const [c2x, c2y] = at(deg + w * 0.7, dir * L * 0.45);
    d += `M${fx(b1x)} ${fx(b1y)} Q${fx(c1x)} ${fx(c1y)} ${fx(tx)} ${fx(ty)} Q${fx(c2x)} ${fx(c2y)} ${fx(b2x)} ${fx(b2y)} Z `;
  }
  return d;
}

/**
 * The felt: `n` short hairs spread evenly over an ellipse, each lying the way a plush's fur lies
 * (out from the middle, and a little down), split into two strokes paths so half catch the light
 * and half sit in shadow.
 */
function furStrokes(cx: number, cy: number, rx: number, ry: number, n: number, len: number, seed: number): { light: string; dark: string } {
  let light = "";
  let dark = "";
  for (let i = 0; i < n; i++) {
    const r = Math.sqrt((i + 0.5) / n) * 0.96;
    const th = i * 2.39996 + jitter(i, seed) * 0.4; // golden angle: even, never in rows
    const x = cx + rx * r * Math.cos(th);
    const y = cy + ry * r * Math.sin(th);
    const out = Math.atan2(Math.sin(th) * ry, Math.cos(th) * rx);
    // out from the middle, pulled toward down (fur falls), never straight
    const down = Math.PI / 2;
    const phi = out + (((down - out + Math.PI * 3) % (Math.PI * 2)) - Math.PI) * 0.35 + jitter(i, seed + 2) * 0.35;
    const L = len * (0.7 + 0.6 * Math.abs(jitter(i, seed + 4)));
    const mx = x + Math.cos(phi + 0.25) * L * 0.5;
    const my = y + Math.sin(phi + 0.25) * L * 0.5;
    const seg = `M${fx(x)} ${fx(y)} Q${fx(mx)} ${fx(my)} ${fx(x + Math.cos(phi) * L)} ${fx(y + Math.sin(phi) * L)} `;
    if (i % 2) light += seg;
    else dark += seg;
  }
  return { light, dark };
}

/**
 * A furry ellipse's fur, drawn over the ellipse itself: a fluffy rim (tufts, blurred a touch) and,
 * at sizes where it can be seen, felt across its face (hairs clipped inside it). `fine` off: nothing.
 */
function Fur({
  id,
  cx,
  cy,
  rx,
  ry,
  color,
  fine,
  a0 = 0,
  a1 = 360,
  n,
  len = 3,
  half = 5,
  dir = 1,
  felt = 1,
  rim = true,
  seed = 1,
  fluff = 1,
}: {
  id: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  color: string;
  fine: boolean;
  a0?: number;
  a1?: number;
  /** Tufts round the rim (default: by the ellipse's size). */
  n?: number;
  len?: number;
  half?: number;
  dir?: 1 | -1;
  /** The felt's density (0: none). */
  felt?: number;
  rim?: boolean;
  seed?: number;
  /** The character's fluff (species.ts `fluff`): scales the rim's tufts. */
  fluff?: number;
}) {
  if (!fine) return null;
  const tuftCount = n ?? Math.round(((rx + ry) * (a1 - a0)) / 170);
  const hairs = felt > 0 ? furStrokes(cx, cy, rx, ry, Math.round(felt * rx * ry * 0.11), 2, seed) : null;
  return (
    <G>
      <Defs>
        <Filter id={`${id}b`} x="-20%" y="-20%" width="140%" height="140%">
          <FeGaussianBlur stdDeviation={0.8} />
        </Filter>
        {hairs ? (
          <ClipPath id={`${id}c`}>
            <Ellipse cx={cx} cy={cy} rx={rx} ry={ry} />
          </ClipPath>
        ) : null}
      </Defs>
      {rim ? <Path d={tufts(cx, cy, rx, ry, a0, a1, tuftCount, len * fluff * 0.62, half, seed, dir)} fill={color} filter={`url(#${id}b)`} /> : null}
      {hairs ? (
        <G clipPath={`url(#${id}c)`}>
          <Path d={hairs.dark} stroke={shade(color, -0.1)} strokeWidth={0.55} strokeLinecap="round" fill="none" opacity={0.28} />
          <Path d={hairs.light} stroke={shade(color, 0.11)} strokeWidth={0.55} strokeLinecap="round" fill="none" opacity={0.34} />
        </G>
      ) : null}
    </G>
  );
}

/** A soft round patch of one colour, fading to nothing at its edge (blush, sheen, shadow). */
function Soft({ id, color, opacity }: { id: string; color: string; opacity: number }) {
  return (
    <RadialGradient id={id} cx="50%" cy="50%" rx="50%" ry="50%">
      <Stop offset="0" stopColor={color} stopOpacity={opacity} />
      <Stop offset="0.6" stopColor={color} stopOpacity={opacity * 0.55} />
      <Stop offset="1" stopColor={color} stopOpacity={0} />
    </RadialGradient>
  );
}

/** Inside an ear: deeper at its heart, lighter toward the rim. */
function InnerEar({ id, color }: { id: string; color: string }) {
  return (
    <RadialGradient id={id} cx="55%" cy="58%" rx="55%" ry="55%">
      <Stop offset="0" stopColor={shade(color, -0.14)} />
      <Stop offset="1" stopColor={shade(color, 0.16)} />
    </RadialGradient>
  );
}

// ───────────────────────────────────────────── effects: thought bubbles, z's, sparkles, the alert

export function Fx({ P, clock, still, size, uid }: { P: Pose; clock: SharedValue<number>; still: SharedValue<boolean>; size: number; uid: string }) {
  const s = size / 200;
  const think = useAnimatedStyle(() => thinkStyle(P.get()));
  const zzz = useAnimatedStyle(() => zzzStyle(P.get(), s, clock.get(), still.get()));
  const alert = useAnimatedStyle(() => alertStyle(P.get(), s, clock.get(), still.get()));
  // the cloud's bubbles, the lower one first (PIVOTS bubble0, bubble1), and its three dots
  const bubble0 = useAnimatedStyle(() => bubbleStyle(clock.get(), still.get(), 2));
  const bubble1 = useAnimatedStyle(() => bubbleStyle(clock.get(), still.get(), 1));
  const dot0 = useAnimatedStyle(() => dotStyle(s, clock.get(), still.get(), 0));
  const dot1 = useAnimatedStyle(() => dotStyle(s, clock.get(), still.get(), 1));
  const dot2 = useAnimatedStyle(() => dotStyle(s, clock.get(), still.get(), 2));
  return <FxParts looks={{ think, zzz, alert, bubbles: [bubble0, bubble1], dots: [dot0, dot1, dot2] }} size={size} uid={uid} />;
}

/** The thought cloud with its bubbles and dots, the z's, the alert: each layer by its look. */
function FxParts({
  looks,
  size,
  uid,
}: {
  looks: { readonly [K in keyof FxStyles]: K extends "bubbles" | "dots" ? readonly Look[] : Look };
  size: number;
  uid: string;
}) {
  const g = (n: string) => `${uid}${n}`;
  return (
    <>
      <Layer pivot={PIVOTS.think} style={looks.think} size={size}>
        <Bubble style={looks.bubbles[0]} size={size} pivot={PIVOTS.bubble0} r={3.6} />
        <Bubble style={looks.bubbles[1]} size={size} pivot={PIVOTS.bubble1} r={5.2} />
        <Art size={size}>
          <Defs>
            <RadialGradient id={g("cl")} cx="40%" cy="30%" rx="70%" ry="70%">
              <Stop offset="0" stopColor="#FFFFFF" />
              <Stop offset="1" stopColor="#ECE8F5" />
            </RadialGradient>
          </Defs>
          <G stroke="#D6D0E6" strokeWidth={1.1}>
            <Circle cx={136} cy={31} r={10} fill={`url(#${g("cl")})`} />
            <Circle cx={150} cy={25} r={12} fill={`url(#${g("cl")})`} />
            <Circle cx={162} cy={33} r={9} fill={`url(#${g("cl")})`} />
            <Ellipse cx={149} cy={37} rx={17} ry={8.5} fill={`url(#${g("cl")})`} />
          </G>
          <Ellipse cx={149} cy={32} rx={22} ry={9.5} fill={`url(#${g("cl")})`} />
        </Art>
        {[PIVOTS.dot0, PIVOTS.dot1, PIVOTS.dot2].map((pivot, i) => (
          <Layer key={i} pivot={pivot} style={looks.dots[i]} size={size}>
            <Art size={size}>
              <Circle cx={pivot[0]} cy={pivot[1]} r={2.6} fill="#8C84AE" />
            </Art>
          </Layer>
        ))}
      </Layer>
      <Layer pivot={PIVOTS.zzz} style={looks.zzz} size={size}>
        <Art size={size}>
          <SvgText x={134} y={52} fontSize={13} fontWeight="700" fill="#8C84AE">
            z
          </SvgText>
          <SvgText x={145} y={40} fontSize={10} fontWeight="700" fill="#A9A2C6">
            z
          </SvgText>
        </Art>
      </Layer>
      <Layer pivot={PIVOTS.alert} style={looks.alert} size={size}>
        <Art size={size}>
          <Circle cx={150} cy={44} r={11} fill="#fff" stroke="#E9DCCF" strokeWidth={1} />
          <Path d="M144 52 L141 58 L148 54 Z" fill="#fff" />
          <Rect x={148.6} y={36.5} width={3} height={9} rx={1.5} fill="#E2814F" />
          <Circle cx={150.1} cy={49} r={1.7} fill="#E2814F" />
        </Art>
      </Layer>
    </>
  );
}

/** A thought bubble rising toward the cloud (its centre is its pivot). */
function Bubble({ style, size, pivot, r }: { style: Look; size: number; pivot: Pivot; r: number }) {
  return (
    <Layer pivot={pivot} style={style} size={size}>
      <Art size={size}>
        <Circle cx={pivot[0]} cy={pivot[1]} r={r} fill="#fff" stroke="#D9D4E8" strokeWidth={1} />
      </Art>
    </Layer>
  );
}

/** Sparkles round it (happy): drawn with the character, so a bust keeps them on its face. */
export function Sparkles({ P, clock, still, size }: { P: Pose; clock: SharedValue<number>; still: SharedValue<boolean>; size: number }) {
  const sparkle = useAnimatedStyle(() => sparkleStyle(P.get(), clock.get(), still.get()));
  return <SparklesParts style={sparkle} size={size} />;
}

function SparklesParts({ style, size }: { style: Look; size: number }) {
  return (
    <Layer pivot={PIVOTS.sparkles} style={style} size={size}>
      <Art size={size}>
        {[
          [50, 62, 7],
          [152, 58, 6],
          [44, 124, 5],
          [158, 120, 6.5],
        ].map(([x, y, r], i) => (
          <Path
            key={i}
            d={`M${x} ${y - r} Q${x} ${y} ${x + r} ${y} Q${x} ${y} ${x} ${y + r} Q${x} ${y} ${x - r} ${y} Q${x} ${y} ${x} ${y - r} Z`}
            fill={i % 2 ? "#F6B48F" : "#9FC4F2"}
          />
        ))}
      </Art>
    </Layer>
  );
}

/** A number in [0, 1) from a time, scattered enough that blinks never fall into a rhythm (the UI thread has no random source to call). */
function hash01(t: number): number {
  "worklet";
  const x = Math.sin(t * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}
