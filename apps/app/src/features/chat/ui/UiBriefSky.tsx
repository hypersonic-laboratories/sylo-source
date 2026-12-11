/**
 * The brief's sky: the weather drawn as the card's background, in react-native-svg. It costs the JS thread nothing once drawn: the picture is a handful of
 * still layers (a sky, clouds, a sun, tiles of rain or snow), and the UI thread moves them from one shared clock (`phase`, 0 to 1, one loop, so the end
 * joins the start).
 *
 * Nothing in it has a hard edge, as nothing in a real sky does: a cloud is puffs of radial gradient, shadowed at its base and lit on top, in two depths that drift at
 * their own pace; the sun is a soft core in its glow; an overcast sky is lighter where the sun is behind it; rain falls as streaks that fade at their tail, snow as
 * soft flakes, fog as banks that fade on every side, and lightning is a glowing line in a flash that comes from where it struck. Nothing re-renders on a frame. The clock runs only for the newest brief on screen while the app is calm and in front (Reduce Motion, the
 * app in the background and a screen out of front all hold it still); any other brief is one still frame, the first.
 */
import type { BriefCondition } from "@sylo/protocol/client/ui";
import { memo, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useFrameCallback, useSharedValue } from "react-native-reanimated";
import Svg, { Circle, Defs, Ellipse, G, Line, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { useAmbientMotion } from "@/design";
import type { SkyScene } from "./brief-logic";
import {
  type CloudSpot,
  type CloudTone,
  cloudSpots,
  cloudTone,
  FADE_SPAN,
  FRAME_MS,
  fadeAt,
  isWet,
  LOOP_MS,
  puffsOf,
  rainLayers,
  rainSlant,
  skyColorAt,
  skyFor,
  snowLayers,
  starGroups,
  TAU,
  windLayers,
} from "./brief-sky";

/**
 * The sky's clock on the UI thread: asleep until `run`, and advancing a shared value about 30 times a second. It holds its place when `run` ends, and `still` puts it back to the
 * first frame (the sky of an older brief, or while Reduce Motion is on).
 */
export function useSkyClock(run: boolean, still: boolean): SharedValue<number> {
  const phase = useSharedValue(0);
  const since = useSharedValue(0);
  const frame = useFrameCallback((info) => {
    "worklet";
    const owed = since.get() + (info.timeSincePreviousFrame ?? FRAME_MS);
    if (owed < FRAME_MS) {
      since.set(owed);
      return;
    }
    since.set(0);
    phase.set((phase.get() + owed / LOOP_MS) % 1);
  }, false);
  // why an effect: useFrameCallback reads its autostart once
  useEffect(() => {
    frame.setActive(run);
  }, [run, frame]);
  useEffect(() => {
    if (still) phase.set(0);
  }, [still, phase]);
  return phase;
}

/** The sky's clock for a brief: it moves when the brief is the one to move and the app is calm. */
export function useSkyRun(live: boolean): boolean {
  const calm = useAmbientMotion();
  return live && calm;
}

type Move = { x?: number; y?: number; scale?: number; opacity?: number };
type Motion = (phase: number) => Move;

/** A layer the UI thread moves: a transform (and an opacity) read from the clock. The `motion` is a worklet. */
function Mover({ phase, motion, style, children }: { phase: SharedValue<number>; motion: Motion; style: ViewStyle; children: ReactNode }) {
  const animated = useAnimatedStyle(() => {
    const m = motion(phase.get());
    return {
      transform: [{ translateX: m.x ?? 0 }, { translateY: m.y ?? 0 }, { scale: m.scale ?? 1 }],
      ...(m.opacity === undefined ? {} : { opacity: m.opacity }),
    };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.layer, style, animated]}>
      {children}
    </Animated.View>
  );
}

/** The room round a cloud's layout box, in its own units: its biggest puff's soft edge reaches this far past it. */
const ROOM = 70;

/**
 * A cloud drawn soft (./brief-sky `puffsOf`, `cloudTone`): its shadowed base, its puffs, then their lit tops, each a radial gradient that fades to nothing at its edge.
 * It sways on the UI thread like every layer, a far one less than a near one, so the sky has depth.
 */
const SoftCloud = memo(function SoftCloud({
  phase,
  spot,
  tone,
  seed,
  uid,
}: {
  phase: SharedValue<number>;
  spot: CloudSpot;
  tone: CloudTone;
  seed: number;
  uid: string;
}) {
  const puffs = useMemo(() => puffsOf(seed), [seed]);
  const width = spot.width;
  const height = width * 0.55 * spot.flat;
  const amp = spot.depth === 1 ? 14 : 6;
  const id = `${uid}c${seed}`;
  // the puffs' soft edges spill past the 200 by 110 box they are laid out in: the drawing has room round it, so no edge of it is ever cut straight
  const sx = width / 200;
  const sy = height / 110;
  return (
    <Mover
      phase={phase}
      motion={(p) => {
        "worklet";
        return { x: Math.sin((p + spot.k) * TAU) * amp };
      }}
      style={{ left: spot.x - width / 2 - ROOM * sx, top: spot.y - height * 0.6 - ROOM * sy, width: (200 + 2 * ROOM) * sx, height: (110 + 2 * ROOM) * sy }}
    >
      <Svg
        width={(200 + 2 * ROOM) * sx}
        height={(110 + 2 * ROOM) * sy}
        viewBox={`${-ROOM} ${-ROOM} ${200 + 2 * ROOM} ${110 + 2 * ROOM}`}
        preserveAspectRatio="none"
      >
        <Defs>
          <RadialGradient id={`${id}b`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={tone.body} stopOpacity={1} />
            <Stop offset="0.55" stopColor={tone.body} stopOpacity={0.92} />
            <Stop offset="0.8" stopColor={tone.body} stopOpacity={0.55} />
            <Stop offset="1" stopColor={tone.body} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${id}t`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={tone.top} stopOpacity={0.95} />
            <Stop offset="0.6" stopColor={tone.top} stopOpacity={0.5} />
            <Stop offset="1" stopColor={tone.top} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${id}s`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={tone.base} stopOpacity={0.9} />
            <Stop offset="0.7" stopColor={tone.base} stopOpacity={0.5} />
            <Stop offset="1" stopColor={tone.base} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <G opacity={spot.op * (spot.depth === 0 ? 0.8 : 1)}>
          <Ellipse cx={100} cy={86} rx={98} ry={24} fill={`url(#${id}s)`} />
          {puffs.map((puff, i) => (
            <Circle key={`b${i}`} cx={puff.cx} cy={puff.cy} r={puff.r * 1.2} fill={`url(#${id}b)`} />
          ))}
          {puffs.map((puff, i) => (
            <Circle key={`t${i}`} cx={puff.cx - puff.r * 0.15} cy={puff.cy - puff.r * 0.28} r={puff.r * 0.8} fill={`url(#${id}t)`} opacity={0.75} />
          ))}
          <Ellipse cx={100} cy={93} rx={84} ry={13} fill={`url(#${id}s)`} opacity={0.7} />
        </G>
      </Svg>
    </Mover>
  );
});

/** How much brighter an overcast sky is where the sun is behind it: none where the sun shows (its own glow) or at night. */
function diffuseLight(condition: BriefCondition, night: boolean): number {
  if (night || condition === "clear" || condition === "partly" || condition === "wind") return 0;
  return condition === "storm" ? 0.06 : condition === "rain" ? 0.12 : isWet(condition) ? 0.16 : 0.28;
}

function Rain({ phase, condition, w, h, shown }: { phase: SharedValue<number>; condition: BriefCondition; w: number; h: number; shown: number }) {
  const layers = useMemo(() => rainLayers(condition, w, h, shown), [condition, w, h, shown]);
  const slant = rainSlant(condition);
  return (
    <>
      {layers.map((layer, n) => {
        const { period, loops } = layer;
        const shift = slant * period;
        const padL = 30 + slant * (period + 30);
        const width = padL + w + 70 + shift;
        // a drop is a streak: a faint tail and a brighter head, as a falling drop looks to the eye
        const line = (copy: "near" | "far") =>
          layer.particles.map((d, i) => {
            const x1 = d.x - d.y * slant + padL + (copy === "far" ? 0 : shift);
            const y1 = d.y + 30 + (copy === "far" ? period : 0);
            const x2 = x1 - d.len * slant;
            const y2 = y1 + d.len;
            return (
              <G key={`${copy}${i}`}>
                <Line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#DCE8F5" strokeOpacity={d.opacity * 0.4} strokeWidth={d.width * 0.8} strokeLinecap="round" />
                <Line
                  x1={x1 - d.len * 0.55 * slant}
                  y1={y1 + d.len * 0.55}
                  x2={x2}
                  y2={y2}
                  stroke="#EAF2FB"
                  strokeOpacity={d.opacity}
                  strokeWidth={d.width}
                  strokeLinecap="round"
                />
              </G>
            );
          });
        return (
          <Mover
            key={n}
            phase={phase}
            motion={(p) => {
              "worklet";
              const dy = ((p * loops) % 1) * period;
              return { x: -dy * slant, y: dy };
            }}
            style={{ left: -padL, top: -period - 30, width, height: 2 * period + 60 }}
          >
            <Svg width={width} height={2 * period + 60}>
              {line("far")}
              {line("near")}
            </Svg>
          </Mover>
        );
      })}
    </>
  );
}

function Snow({ phase, w, h, shown, uid }: { phase: SharedValue<number>; w: number; h: number; shown: number; uid: string }) {
  const layers = useMemo(() => snowLayers(w, h, shown), [w, h, shown]);
  return (
    <>
      {layers.map((layer, n) => {
        const { period, loops, sway } = layer;
        const off = n === 0 ? 0.3 : 0;
        const id = `${uid}flake${n}`;
        // a flake is soft all round: bright at its heart, gone at its edge
        const tile = (dy: number) =>
          layer.particles.map((f, i) => <Circle key={`${dy}${i}`} cx={f.x + sway} cy={f.y + 30 + dy} r={f.r * 1.6} fill={`url(#${id})`} opacity={f.opacity} />);
        return (
          <Mover
            key={n}
            phase={phase}
            motion={(p) => {
              "worklet";
              return { x: Math.sin((p * loops + off) * TAU) * sway, y: ((p * loops) % 1) * period };
            }}
            style={{ left: -sway, top: -period - 30, width: w + 2 * sway, height: 2 * period + 60 }}
          >
            <Svg width={w + 2 * sway} height={2 * period + 60}>
              <Defs>
                <RadialGradient id={id} cx="50%" cy="50%" r="50%">
                  <Stop offset="0" stopColor="#fff" stopOpacity={1} />
                  <Stop offset="0.45" stopColor="#fff" stopOpacity={0.8} />
                  <Stop offset="1" stopColor="#fff" stopOpacity={0} />
                </RadialGradient>
              </Defs>
              {tile(period)}
              {tile(0)}
            </Svg>
          </Mover>
        );
      })}
    </>
  );
}

/** The wind: two thin clouds hurried along, and long wisps that fade in and out along their length. */
function Wind({ phase, w, h, fadeY, uid }: { phase: SharedValue<number>; w: number; h: number; fadeY: number; uid: string }) {
  const layers = useMemo(() => windLayers(w, h, fadeY), [w, h, fadeY]);
  return (
    <>
      {layers.map((layer, n) => {
        const { travel, loops } = layer;
        const width = 2 * travel + 260;
        const id = `${uid}wisp${n}`;
        const copy = (dx: number) =>
          layer.streaks.map((s, i) => (
            <Path
              key={`${dx}${i}`}
              d={`M${s.x + dx + 130} ${s.y} q${s.len / 2} ${-4 - s.len * 0.05} ${s.len * 1.6} 0`}
              fill="none"
              stroke={`url(#${id})`}
              strokeOpacity={Math.min(1, s.opacity * 2.2)}
              strokeWidth={1.4}
              strokeLinecap="round"
            />
          ));
        return (
          <Mover
            key={n}
            phase={phase}
            motion={(p) => {
              "worklet";
              return { x: ((p * loops) % 1) * travel };
            }}
            style={{ left: -travel - 130, top: 0, width, height: h }}
          >
            <Svg width={width} height={h}>
              <Defs>
                <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0" stopColor="#fff" stopOpacity={0} />
                  <Stop offset="0.5" stopColor="#fff" stopOpacity={1} />
                  <Stop offset="1" stopColor="#fff" stopOpacity={0} />
                </LinearGradient>
              </Defs>
              {copy(travel)}
              {copy(0)}
            </Svg>
          </Mover>
        );
      })}
    </>
  );
}

/** The whole sky for a condition at a size. `fadeY`: falling particles fade out below this y, so nothing falls across the cards. `glare`: how much of the sun's glow the header sits on. */
const Scene = memo(function Scene({
  condition,
  dark,
  night,
  phase,
  fadeY,
  glare,
}: {
  condition: BriefCondition;
  dark: boolean;
  night: boolean;
  phase: SharedValue<number>;
  fadeY: number;
  glare: number;
}) {
  const uid = useId().replace(/:/g, "");
  const [box, setBox] = useState({ w: 0, h: 0 });
  const onLayout = (e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
  const { w, h } = box;
  const sky = skyFor(condition, dark, night);
  const wet = isWet(condition);
  const isNight = condition === "clear" || condition === "partly" ? night : false;
  const tone = cloudTone(condition, dark, isNight);
  const clouds = useMemo(() => cloudSpots(condition, isNight, w), [condition, isNight, w]);
  const light = diffuseLight(condition, isNight);
  const sunX = w * 0.82;
  const falls = wet || condition === "snow";
  const shown = Math.min(h, fadeY + FADE_SPAN);
  const stars = useMemo(() => (isNight ? starGroups(w, h) : []), [isNight, w, h]);
  const sunR = Math.min(w, h) * 0.62;
  const sunBox = Math.max(sunR, 130) * 2;
  const heavy = condition === "rain" || condition === "storm" || condition === "showers";
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]} onLayout={onLayout}>
      {w > 0 ? (
        <>
          <Svg width={w} height={h} style={styles.layer}>
            <Defs>
              <LinearGradient id={`${uid}sky`} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={sky.top} />
                <Stop offset="1" stopColor={sky.bottom} />
              </LinearGradient>
              <RadialGradient id={`${uid}moon`} cx="0.5" cy="0.5" r="0.5">
                <Stop offset="0" stopColor="#DDE6FF" stopOpacity={0.55} />
                <Stop offset="1" stopColor="#8FA6E6" stopOpacity={0} />
              </RadialGradient>
              <RadialGradient id={`${uid}light`} cx="0.5" cy="0.5" r="0.5">
                <Stop offset="0" stopColor="#FFFFFF" stopOpacity={light * (dark ? 0.6 : 1)} />
                <Stop offset="1" stopColor="#FFFFFF" stopOpacity={0} />
              </RadialGradient>
              <LinearGradient id={`${uid}haze`} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#DDE6EF" stopOpacity={0} />
                <Stop offset="1" stopColor="#DDE6EF" stopOpacity={dark ? 0.08 : condition === "fog" ? 0.3 : 0.14} />
              </LinearGradient>
            </Defs>
            <Rect x={0} y={0} width={w} height={h} fill={`url(#${uid}sky)`} />
            {/* an overcast sky is brighter where the sun is behind it */}
            {light > 0 ? <Circle cx={sunX} cy={-h * 0.1} r={w * 0.95} fill={`url(#${uid}light)`} /> : null}
            {/* rain and fog leave a haze low down, where the air is thick with them */}
            {heavy || condition === "fog" ? <Rect x={0} y={h * 0.45} width={w} height={h * 0.55} fill={`url(#${uid}haze)`} /> : null}
            {isNight ? (
              <G>
                <Circle cx={sunX} cy={18} r={Math.min(w, h) * 0.5} fill={`url(#${uid}moon)`} />
                <Path d={`M${sunX + 6} -2 A19 19 0 1 0 ${sunX + 6} 38 A15 15 0 1 1 ${sunX + 6} -2 Z`} fill="#EEF2FF" />
              </G>
            ) : null}
          </Svg>

          {stars.map((group, g) => (
            <Mover
              key={g}
              phase={phase}
              motion={(p) => {
                "worklet";
                return { opacity: 0.25 + 0.6 * Math.abs(Math.sin((p * 2 + (g + 0.5) / 3) * Math.PI)) };
              }}
              style={{ left: 0, top: 0, width: w, height: h }}
            >
              <Svg width={w} height={h}>
                {group.map((s, i) => (
                  <Circle key={i} cx={s.x} cy={s.y} r={s.r} fill="#fff" />
                ))}
              </Svg>
            </Mover>
          ))}

          {(condition === "clear" || condition === "partly" || condition === "wind") && !isNight ? (
            <>
              <Mover
                phase={phase}
                motion={(p) => {
                  "worklet";
                  return { scale: 1 + 0.032 * Math.sin(p * TAU) };
                }}
                style={{ left: sunX - sunBox / 2, top: -sunBox / 2, width: sunBox, height: sunBox }}
              >
                <Svg width={sunBox} height={sunBox}>
                  <Defs>
                    <RadialGradient id={`${uid}sun`} cx="0.5" cy="0.5" r="0.5">
                      <Stop offset="0" stopColor="#FFF6C8" stopOpacity={(dark ? 0.55 : 1) * glare} />
                      <Stop offset="0.25" stopColor="#FFE58A" stopOpacity={(dark ? 0.35 : 0.85) * glare} />
                      <Stop offset="1" stopColor="#FFD25E" stopOpacity={0} />
                    </RadialGradient>
                  </Defs>
                  <Circle cx={sunBox / 2} cy={sunBox / 2} r={sunR} fill={`url(#${uid}sun)`} />
                </Svg>
              </Mover>
              {/* the sun itself: a bright core that melts into its glow, no edge and no rings */}
              <Mover
                phase={phase}
                motion={(p) => {
                  "worklet";
                  return { scale: 1 + 0.03 * Math.sin(p * TAU) };
                }}
                style={{ left: sunX - 60, top: -60, width: 120, height: 120 }}
              >
                <Svg width={120} height={120}>
                  <Defs>
                    <RadialGradient id={`${uid}core`} cx="0.5" cy="0.5" r="0.5">
                      <Stop offset="0" stopColor="#FFFFFF" stopOpacity={dark ? 0.85 : 1} />
                      <Stop offset="0.3" stopColor="#FFF9E0" stopOpacity={dark ? 0.8 : 0.98} />
                      <Stop offset="0.55" stopColor="#FFEBA8" stopOpacity={dark ? 0.3 : 0.45} />
                      <Stop offset="1" stopColor="#FFE08A" stopOpacity={0} />
                    </RadialGradient>
                  </Defs>
                  <Circle cx={60} cy={60} r={58} fill={`url(#${uid}core)`} />
                </Svg>
              </Mover>
            </>
          ) : null}

          {clouds.map((spot, i) => (
            <SoftCloud key={i} phase={phase} spot={spot} tone={tone} seed={i * 7 + 3} uid={uid} />
          ))}

          {falls ? (
            <>
              <View style={{ position: "absolute", left: 0, top: 0, width: w, height: shown, overflow: "hidden" }}>
                {wet ? <Rain phase={phase} condition={condition} w={w} h={h} shown={shown} /> : <Snow phase={phase} w={w} h={h} shown={shown} uid={uid} />}
              </View>
              {/* the particles fade out under the header: the sky's own colour laid over them, a little more with each point */}
              {fadeY < h ? (
                <Svg width={w} height={Math.min(FADE_SPAN, h - fadeY)} style={[styles.layer, { top: fadeY }]}>
                  <Defs>
                    <LinearGradient id={`${uid}fade`} x1="0" y1="0" x2="0" y2="1">
                      <Stop offset="0" stopColor={skyColorAt(sky, fadeY, h)} stopOpacity={0} />
                      <Stop offset="1" stopColor={skyColorAt(sky, fadeY + FADE_SPAN, h)} stopOpacity={1 - fadeAt(fadeY + FADE_SPAN, fadeY) + 0.06} />
                    </LinearGradient>
                  </Defs>
                  <Rect x={0} y={0} width={w} height={FADE_SPAN} fill={`url(#${uid}fade)`} />
                </Svg>
              ) : null}
            </>
          ) : null}

          {condition === "storm" ? (
            <Mover
              phase={phase}
              motion={(p) => {
                "worklet";
                return { opacity: p > 0.56 && p < 0.64 ? 1 : 0 };
              }}
              style={{ left: 0, top: 0, width: w, height: h }}
            >
              {/* the flash comes from where the bolt struck, and the bolt is a glowing line */}
              <Svg width={w} height={h} style={styles.layer}>
                <Defs>
                  <RadialGradient id={`${uid}flash`} cx="0.5" cy="0.5" r="0.5">
                    <Stop offset="0" stopColor="#EEF2FF" stopOpacity={0.5} />
                    <Stop offset="1" stopColor="#EEF2FF" stopOpacity={0} />
                  </RadialGradient>
                </Defs>
                <Circle cx={w * 0.62} cy={70} r={w * 0.95} fill={`url(#${uid}flash)`} />
                <Path
                  d={`M${w * 0.64} 44 l-11 25 l9 3 l-13 28 l8 2 l-10 27`}
                  fill="none"
                  stroke="#C9D6FF"
                  strokeOpacity={0.5}
                  strokeWidth={7}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                <Path
                  d={`M${w * 0.64} 44 l-11 25 l9 3 l-13 28 l8 2 l-10 27`}
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              </Svg>
            </Mover>
          ) : null}

          {condition === "fog"
            ? [0, 1, 2, 3, 4, 5].map((i) => (
                <Mover
                  key={i}
                  phase={phase}
                  motion={(p) => {
                    "worklet";
                    return { x: Math.sin((p + i * 0.17) * TAU) * w * 0.1 };
                  }}
                  style={{ left: -w * 0.3, top: h * (0.02 + i * 0.16), width: w * 1.6, height: h * 0.24 }}
                >
                  {/* a bank of fog fades on every side: no band, no edge */}
                  <Svg width={w * 1.6} height={h * 0.24}>
                    <Defs>
                      <RadialGradient id={`${uid}fog${i}`} cx="0.5" cy="0.5" r="0.5">
                        <Stop offset="0" stopColor="#fff" stopOpacity={dark ? 0.3 : 0.6} />
                        <Stop offset="0.6" stopColor="#fff" stopOpacity={dark ? 0.16 : 0.32} />
                        <Stop offset="1" stopColor="#fff" stopOpacity={0} />
                      </RadialGradient>
                    </Defs>
                    <Ellipse cx={w * 0.8} cy={h * 0.12} rx={w * 0.8} ry={h * 0.12} fill={`url(#${uid}fog${i})`} opacity={0.95 - i * 0.08} />
                  </Svg>
                </Mover>
              ))
            : null}

          {condition === "wind" ? <Wind phase={phase} w={w} h={h} fadeY={fadeY} uid={uid} /> : null}
        </>
      ) : null}
    </View>
  );
});

/** The sky: still where `live` is false (an older brief, one off screen), moving where it is true and the app is calm. */
export const Sky = memo(function Sky({ scene, dark, live, fadeY, glare }: { scene: SkyScene; dark: boolean; live: boolean; fadeY: number; glare: number }) {
  const run = useSkyRun(live);
  // Reduce Motion stops it as an older brief is stopped: on the first frame, not where it was
  const phase = useSkyClock(run, !run);
  return <Scene condition={scene.condition} night={scene.night} dark={dark} phase={phase} fadeY={fadeY} glare={glare} />;
});

const styles = StyleSheet.create({ layer: { position: "absolute" } });
