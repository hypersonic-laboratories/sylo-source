/**
 * The egg: right after you agree, your Sylo arrives as an egg, and you hatch it.
 *
 * Design intent
 *  1. A toy, not a form: the egg is there from the first frame, plainly alive (it breathes, rocks on its base like a
 *     weighted toy, hops now and then), and asks to be held: "Hold me" shows at once, never a delay and never "Tap me".
 *     Nothing else on screen.
 *  2. Every touch answers on the frame: a tap squashes it under the finger, it recoils away from the finger, a
 *     crack runs out from exactly where you tapped (drawn as lines, never an image), a flake of shell pops off,
 *     and the haptic gets stronger each time. A hold makes it tremble, faster as a ring of light fills; letting go
 *     relaxes the tremble and keeps the cracks. Taps and holding mix; neither undoes the other.
 *  3. The hatch is one gesture of the whole egg: it gathers itself (squash, a hard tremble, the light in its
 *     cracks flaring), the cap flies off and tumbles away, the shell falls apart and settles, a bloom of the
 *     creature's own colour, and the default creature, the hedgehog, dips and pops up on a spring, waving. Then it says hello
 *     in its own words, and Continue. Continue fades what it said and leaves the creature standing (../handoff.ts): the next page's
 *     pod opens on it and carries it up into place while the page comes in, so it is one creature the whole way, never a cut.
 *  4. One light source and one clock: the sim (sim.ts) steps on the UI thread every frame; the canvas, the
 *     creature and the hint are readings of it. React hears only the moments: landed, a stage, out, hello.
 *  5. Respect: Reduce Motion plays the calm twin (the egg is simply there; each tap or the hold cross-fades to the
 *     next of three cracked stages, then the creature fades in). A screen reader gets one button with a Hatch
 *     action and hears each stage once. After 10 s (at once with a screen reader) a plain Hatch button appears:
 *     nothing ever blocks the way on.
 *  6. Haptics: a light one on landing; one per stage, stronger each time; success as the creature comes out.
 *
 * On the walk right after Consent (features/onboarding/path.ts), only where your Sylo has no profile yet: what hatches is the default
 * look (the hedgehog), before anyone has been asked a name, so it greets with none: "Hi! I'm your Sylo." The look and the names come
 * next, on Make it yours. The device keeps whether it hatched (state/onboarding.ts `egg`): a quit before the hatch returns to the egg;
 * a quit after it returns to the hatched Sylo and its greeting, never to the egg again. Continue goes on by the walk (Make it yours)
 * and the egg is never shown on this device again.
 *
 * Dev (__DEV__): ?state=falling|idle|hint|crack1..4|holding|hatch|hatched|reduced · &creature=<species or bot> ·
 *   &rm=1|0 · &at=<s> (the moment `hatch` and `falling` hold) · &slow=2|5|10 · ?autoplay=1
 *   (five taps, hatches, Continue). With no state, the egg that is on the walk: standing, with its hint.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AccessibilityActionEvent, AccessibilityInfo, AppState, findNodeHandle, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, useManualGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  type FrameInfo,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useWindowTint } from "@/core/desktop/tint";
import {
  announce,
  duration,
  haptic,
  isReducedMotion,
  layout,
  ms,
  reducedMotionSettled,
  tween,
  useReducedMotion,
  useScreenFocused,
  useScreenReader,
  useTheme,
} from "@/design";
import { eggEndScale, HANDOFF_MS, HANDOFF_POD, inOutCubic, leaveHandoff } from "@/features/onboarding/handoff";
import { STEP_TOP_HEIGHT } from "@/features/onboarding/StepTop";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { characterOf, type LookChoice, lookOf } from "@/presence/looks";
import { useCreatureArt, useCreatureMedia } from "@/presence/media/art";
import { useRoomFor } from "@/presence/media/FilmedCreature";
import type { Grow } from "@/presence/media/grow";
import { hasFilmed, hasOwnVideo } from "@/presence/media/media";
import { HATCH as HATCH_CLIP } from "@/presence/media/names";
import { OnceClip } from "@/presence/media/OnceClip";
import { PlushBot } from "@/presence/plush/PlushBot";
import { Avatar } from "@/presence/rig/Avatar";
import { speciesArt } from "@/presence/rig/species";
import { eggHatched, leftEgg, STEP_ROUTE, useOnboarding } from "@/state/onboarding";
import { Button, Text } from "@/ui";
import { creatureAt } from "./choreo";
import { devStart, isDevState, TAP_SPOTS } from "./devStates";
import { EggCanvas } from "./EggCanvas";
import { EGG_H, EGG_W, eggGeo, hashString } from "./geometry";
import { hatchlingFrame } from "./head";
import { hapticFor, stagesOf, type Twin, twinFor } from "./machine";
import { eggColors, eggLook } from "./palette";
import { eggScene } from "./scene";
import { click, createSim, EV, frameTick, HATCH, hatchNow, hintReading, type Sim, stepSim, tap, touchCancel, touchDown, touchMove, touchUp } from "./sim";
import { eggHint, eggLabel, hatchedLine, hatchLabel, hello, hintWords, stageLine } from "./words";

/** The creature's box (pt): the drawn character's feet sit at 187/200 of it, on the ground. */
const CREATURE = 176;
/** The filmed hatch's creature shows this long after the shell begins to break (s): once the cap is off, so it is seen inside the open shell. */
const HATCH_REVEAL = 0.1;
/** The filmed hatch's way out of the shell: it starts this size, this far down in the shell (pt), and grows to its own size and place over
 * HATCH_RISE s, most of it while it bursts and spins, all of it well before it lands (the shortest hatch is 3.4 s). */
const HATCH_START = 0.5;
const HATCH_SINK = 18;
const HATCH_RISE = 1.8;
/** After the hatch lands, a breath before it rises to say hello (ms). */
const LANDED_REST = 260;
const FEET = 187 / 200;
/** The hit area reaches past the egg, so a thumb that lands on its edge still counts. */
const PAD = 28;
/** After this long without hatching, a plain Hatch button (ms). */
const OFFER_HATCH = 10_000;
/** How long the creature takes to rise once it has said hello (ms), and when what it says and Continue arrive, from the start of the rise. */
const RISE_MS = 760;
const LINE_AT = [320, 700, 1000] as const;
const CONTINUE_AT = 1500;
/** How long what it said and Continue take to fade once Continue is pressed (ms); the creature itself stays put and the next page carries it (../handoff.ts). */
const LEAVE_MS = 200;
/** What it says is about this tall (pt: a 22 title and two 17 lines of two or three rows on a phone's column), and this far under its feet. */
const HELLO_H = 176;
const HELLO_GAP = 18;

/** What hatches, from a dev route's `creature` (a creature's id or a bot's) over the look chosen. */
function lookFor(chosen: LookChoice, creature: string | undefined): LookChoice {
  const dev = creature ? lookOf(creature) : undefined;
  return dev ? { species: dev.species ?? chosen.species, bot: dev.bot ?? null } : chosen;
}

export function Egg() {
  const params = useLocalSearchParams<{ state?: string; creature?: string; rm?: string; at?: string; slow?: string; autoplay?: string }>();
  const dev = __DEV__ ? params : {};
  const rm = dev.state === "reduced" ? "1" : dev.rm;
  useDevReduceMotion(rm);
  const species = useOnboarding((s) => s.species);
  const bot = useOnboarding((s) => s.bot);
  const look = lookFor({ species, bot }, dev.creature);
  // a quit after the hatch comes back to the hatched Sylo, never the egg (read once: the hatch writes it as it happens)
  const [hatchedBefore] = useState(() => useOnboarding.getState().egg === "hatched");
  const theme = useTheme();
  // the scene is the app's own canvas (black in dark mode), as on every screen; a filmed creature stands in a round window of its own pill
  // colour (framing="round"), so the circle shows. It is hidden until the hatch and drawn under the shell and bloom, so nothing shows through
  // the egg, and the egg's edge is measured against the canvas (palette.ts)
  const filmed = useCreatureArt() === "filmed" && !look.bot && hasFilmed(look.species, "idle");
  const room = useRoomFor(theme.isDark ? "dark" : "light");
  const { canvas, frame } = eggScene(theme.colors.bg.canvas, filmed, room);
  // the desktop window's title bar takes the scene's colour, so no darker strip sits above it; the stack keeps this screen mounted under the
  // next one, so the colour is held only while it is the one showing (else the name screen's bar kept the egg's brown)
  const showing = useScreenFocused();
  useWindowTint(canvas, 1, showing);

  // The twin is decided as the step opens (a hatch never changes character under you): from what the app already knows, so the scene is there
  // from the first frame (waiting for the system's answer faded the step in empty), then once more only if the system's settled answer differs,
  // which it does at most a beat after launch, before anyone has touched the egg.
  const forced = rm === "1" || rm === "0";
  const [twin, setTwin] = useState<Twin>(() => twinFor(forced ? rm === "1" : isReducedMotion()));
  useEffect(() => {
    if (forced) return;
    let alive = true;
    void reducedMotionSettled().then((calm) => {
      if (alive) setTwin((now) => (twinFor(calm) === now ? now : twinFor(calm)));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View style={[styles.fill, { backgroundColor: canvas }]}>
      {twin ? (
        <EggScene
          key={`${twin}|${characterOf(look)}|${dev.state ?? ""}`}
          twin={twin}
          look={look}
          canvas={canvas}
          frame={frame}
          filmed={filmed}
          hatchedBefore={hatchedBefore}
          devState={dev.state}
          at={dev.at ? Number(dev.at) : undefined}
          slow={Number(dev.slow) || 1}
          autoplay={__DEV__ && dev.autoplay === "1"}
        />
      ) : null}
    </View>
  );
}

type SceneProps = {
  twin: Twin;
  look: LookChoice;
  /** The scene's background: the theme's canvas. */
  canvas: string;
  /** The colour right around the creature: a filmed creature's round window, else the canvas. */
  frame: string;
  /** What hatches is a filmed creature: it stands in its frame (head.ts), blended into the scene. */
  filmed: boolean;
  /** This device saw it hatch already (a quit after the hatch): it opens hatched. */
  hatchedBefore: boolean;
  devState?: string;
  at?: number;
  slow: number;
  autoplay: boolean;
};

/** Nothing is named yet when the egg comes (Make it yours is after it), so it greets, labels and seeds itself with no name. */
const SYLO = "";

function EggScene({ twin, look: chosen, canvas, frame: creatureFrame, filmed, hatchedBefore, devState, at, slow, autoplay }: SceneProps) {
  useLanguageUpdates();
  const sylo = SYLO;
  const theme = useTheme();
  // why not the safe-area frame: on the web it is measured once at load, so a window that changed since (a fold opened or closed, a rotation) put the egg off centre
  const frame = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const screenReader = useScreenReader();
  const focused = useScreenFocused();

  const { species, bot } = chosen;
  const art = speciesArt(species);
  // a bot's egg is in its own colour: its body, and a light of it for the shell's warmth
  const colors = useMemo(() => eggColors(bot, art), [bot, art]);
  // by its id, not the object (a new one each render): the same Sylo's egg always cracks the same way, and the sim's pieces stay put
  const character = characterOf(chosen);
  const seed = useMemo(() => hashString(`${character}:${sylo}`), [character, sylo]);
  const geo = useMemo(() => eggGeo(seed), [seed]);
  const meta = useMemo(() => geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r })), [geo]);
  const look = useMemo(() => eggLook(colors, theme.isDark, canvas), [colors, theme.isDark, canvas]);
  const stages = stagesOf(twin);
  const said = hello(sylo);
  const words = [said.title, ...said.lines].join(" ");

  // the stage: the egg sits a little below the middle, room above it for the creature's words
  const width = frame.width;
  const height = frame.height;
  const gy = Math.round(height * 0.57);
  const bx = Math.round(width / 2);
  const stage = useMemo(() => ({ bx, gy, creature: CREATURE }), [bx, gy]);

  // ── the sim: a fresh egg, or a dev state's moment
  const [start] = useState(() => {
    const base = { twin, seed, drop: gy + EGG_H + 40 };
    if (__DEV__ && isDevState(devState)) return devStart(devState, base, meta, at);
    // hatched on this device before: the moment after the hatch, the creature out and greeting, the egg gone
    if (hatchedBefore) return devStart("hatched", base, meta);
    return { sim: createSim({ ...base, arrived: true, bound: width / 2, greetWhenClear: Platform.OS !== "web" }), frozen: false };
  });
  const sim = useSharedValue<Sim>(start.sim);
  // once it has said hello the creature rises to make room for what it says under it (0 standing where it hatched, 1 risen)
  const lift = useSharedValue(start.sim.greeted ? 1 : 0);
  // on Continue what it said and the button fade (0 here, 1 gone); the creature stays where it stands and the next page carries it up (../handoff.ts)
  const leave = useSharedValue(0);
  // and the creature's way to its place in the next page's pod, as linear progress (0 here, 1 there)
  const way = useSharedValue(0);
  const wide = useWideStep();

  // ── what React knows: the stage reached, out, hello, settled
  const [ui, setUi] = useState(() => ({
    stage: start.sim.stage,
    emerged: start.sim.emerged,
    greeted: start.sim.greeted,
    settled: start.sim.settled,
    status: "",
  }));
  const patch = (p: Partial<typeof ui>) => setUi((u) => ({ ...u, ...p }));
  // Continue was pressed: the creature holds still (its still, no video) while the next page takes it over, so no video surface is up to go black as the screens change
  const [handedOver, setHandedOver] = useState(false);
  // the filmed hatch (clear media, the full twin, a creature that has one): curled up in the egg, it bursts out, spins and lands on its idle
  // pose. Decided as the screen opens: an egg that opens already hatched (a dev state, a quit after the hatch) has nothing to hatch
  const clearMedia = useCreatureMedia() === "clear";
  const [hatchClip] = useState(() => twin === "full" && filmed && clearMedia && !bot && !start.sim.emerged && hasOwnVideo(species, HATCH_CLIP, "clear"));
  // the hatch has landed (its last frame is the idle loop's first): the creature takes over from here
  const [hatchDone, setHatchDone] = useState(!hatchClip);
  // the sim's hello came while the hatch was still in the air: it waits for the landing (no rising, no words, over a spin)
  const greetWaiting = useRef(false);
  const [waving, setWaving] = useState(twin === "full" && start.sim.emerged && !start.sim.settled);
  const [offerHatch, setOfferHatch] = useState(false);
  const [canContinue, setCanContinue] = useState(start.sim.greeted);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = (fn: () => void, wait: number) => timers.current.push(setTimeout(fn, wait));
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  function onEvents(ev: number[]) {
    for (let i = 0; i < ev.length; i += 2) {
      const code = ev[i];
      const value = ev[i + 1];
      if (code === EV.land) haptic("commit");
      else if (code === EV.stage) {
        haptic(hapticFor(value, stages));
        const line = stageLine(value, stages);
        announce(line, { shownIn: "live-region" });
        patch({ stage: value, status: line });
      } else if (code === EV.emerge) {
        haptic("success");
        patch({ emerged: true });
        // the device keeps that it hatched (a dev state's hatch is only a look at the moment)
        if (!devState) eggHatched();
        // the greeting pose, then back to its own idle life (it blinks and looks about); the calm twin keeps its
        // idle pose (with Reduce Motion the rig would snap from one pose to the other, the one pop in a calm hatch)
        if (twin === "full" && !hatchClip) {
          setWaving(true);
          later(() => setWaving(false), ms(2800));
        }
      } else if (code === EV.greet) {
        if (hatchClip && !hatchDoneRef.current) greetWaiting.current = true;
        else greet();
      } else if (code === EV.settled) patch({ settled: true });
    }
  }

  // the hello: a screen reader's focus moves to the greeting (it says the hatch and the words), then on to Continue; no separate
  // announcement, which would say it twice; and the stage line leaves the live region, or a swipe from the greeting would land on a stale
  // "It's about to hatch." before Continue
  function greet() {
    patch({ greeted: true, status: "" });
    // it rises, then says who it is and what it does, line by line, and Continue comes last (a Reduce Motion rise is a short one)
    lift.set(withTiming(1, tween(reduced || twin === "calm" ? 240 : RISE_MS, "out")));
    later(() => setCanContinue(true), ms(reduced || twin === "calm" ? 600 : CONTINUE_AT));
    if (autoplay) later(go, ms(1800));
  }
  const hatchDoneRef = useRef(hatchDone);
  // landed: the creature's own idle takes over in this frame, and a hello that waited on the landing comes now
  const landed = () => {
    if (hatchDoneRef.current) return;
    hatchDoneRef.current = true;
    setHatchDone(true);
    if (greetWaiting.current) {
      greetWaiting.current = false;
      later(greet, ms(LANDED_REST));
    }
  };

  // ── the frame loop on the UI thread: the sim steps when a step is due (every frame while anything moves, a
  // breath's few a second while it only breathes: sim.ts cadence), and only then are its readers told; events cross to React
  const speed = slow === 2 || slow === 5 || slow === 10 ? slow : 1;
  const onEventsRef = useRef(onEvents);
  useEffect(() => {
    onEventsRef.current = onEvents;
  });
  const hear = useCallback((ev: number[]) => onEventsRef.current(ev), []);
  // why stable: useFrameCallback registers its callback again whenever it changes, and a fresh registration starts with no
  // time since the last frame, so every React render (each stage) would cost the egg a frame of motion
  const tick = useCallback(
    (info: FrameInfo) => {
      "worklet";
      const s = sim.get();
      if (!frameTick(s, (info.timeSincePreviousFrame ?? 0) / 1000 / speed, meta)) return;
      if (s.ev.length > 0) {
        const ev = s.ev.slice();
        s.ev.length = 0;
        scheduleOnRN(hear, ev);
      }
      // it moved: tell its readers (the picture, the creature, the hint)
      sim.modify((v) => {
        "worklet";
        return v;
      });
    },
    [sim, meta, speed, hear],
  );
  const loop = useFrameCallback(tick, false);
  // stops fully once it has hatched and everything has settled (and while another screen is in front)
  const running = focused && !start.frozen && !ui.settled;
  // why an effect: useFrameCallback reads its autostart once
  useEffect(() => {
    loop.setActive(running);
  }, [loop, running]);

  // dev, the web: a handle for headless checks (a hidden browser tab draws a frame a second): read the sim, or move it on by s seconds
  useEffect(() => {
    if (!__DEV__ || Platform.OS !== "web") return;
    const g = globalThis as { __syloEgg?: object };
    g.__syloEgg = {
      read: () => sim.get(),
      advance: (seconds: number) =>
        sim.modify((s) => {
          "worklet";
          for (let i = 0; i < Math.round(seconds * 120); i++) stepSim(s, 1 / 120, meta);
          if (s.ev.length > 0) {
            const ev = s.ev.slice();
            s.ev.length = 0;
            scheduleOnRN(onEvents, ev);
          }
          return s;
        }),
    };
    return () => {
      g.__syloEgg = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── touches, in the egg's frame (origin where it meets the ground)
  const hitLeft = bx - EGG_W / 2 - PAD;
  const hitTop = gy - EGG_H - PAD;
  const ox = EGG_W / 2 + PAD;
  const oy = EGG_H + PAD;
  const gesture = useManualGesture({
    onTouchesDown: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (!t) return;
      // false: the touch changes the sim; the next frame's step tells the readers (not one redraw per touch event)
      sim.modify((s) => {
        "worklet";
        touchDown(s, t.x - ox, t.y - oy);
        return s;
      }, false);
    },
    onTouchesMove: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (!t) return;
      sim.modify((s) => {
        "worklet";
        touchMove(s, t.x - ox, t.y - oy);
        return s;
      }, false);
    },
    onTouchesUp: (e) => {
      "worklet";
      // the last finger up ends it (a second finger on the egg changes nothing)
      if (e.allTouches.length > 1) return;
      sim.modify((s) => {
        "worklet";
        touchUp(s);
        return s;
      }, false);
    },
    onTouchesCancel: () => {
      "worklet";
      sim.modify((s) => {
        "worklet";
        // a cancelled touch is never a tap: it lets go of a hold and does nothing else
        touchCancel(s);
        return s;
      }, false);
    },
  });

  // the app leaving the foreground (or the window losing focus) mid-hold lets go: a hold never carries on by itself
  useEffect(() => {
    const release = () =>
      sim.modify((s) => {
        "worklet";
        touchCancel(s);
        return s;
      });
    const sub = AppState.addEventListener("change", (next) => {
      if (next !== "active") release();
    });
    const win = Platform.OS === "web" && typeof window !== "undefined" ? window : null;
    win?.addEventListener("blur", release);
    return () => {
      sub.remove();
      win?.removeEventListener("blur", release);
    };
  }, [sim]);

  const tapAt = (x: number, y: number) =>
    sim.modify((s) => {
      "worklet";
      tap(s, x, y);
      return s;
    });
  const hatch = () =>
    sim.modify((s) => {
      "worklet";
      hatchNow(s);
      return s;
    });
  const onA11yAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === "hatch") hatch();
    else tapAt(0, -EGG_H * 0.55);
  };

  // the web: a screen reader presses a button with a click alone (no pointer or key the gesture handler sees), so
  // a click that no press of ours just made is a tap at the egg's middle
  const onWebClick = () =>
    sim.modify((s) => {
      "worklet";
      click(s);
      return s;
    });

  // once it has hatched: a screen reader's focus (the web: the keyboard's) moves to the greeting, Continue next
  const greetRef = useRef<View>(null);
  useEffect(() => {
    if (!ui.greeted) return;
    const t = setTimeout(() => {
      const node = greetRef.current;
      if (!node) return;
      if (Platform.OS === "web") (node as unknown as { focus?: (o?: object) => void }).focus?.({ preventScroll: true });
      else {
        const tag = findNodeHandle(node);
        if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
      }
    }, ms(150));
    return () => clearTimeout(t);
  }, [ui.greeted]);

  // ── the way through for anyone who can't tap or hold
  useEffect(() => {
    if (ui.emerged) return;
    // (the web can't tell whether a screen reader is on and always says yes: there the egg is a focusable button, and the 10 s rule holds)
    if (screenReader && Platform.OS !== "web") {
      setOfferHatch(true);
      return;
    }
    const t = setTimeout(() => setOfferHatch(true), ms(OFFER_HATCH));
    return () => clearTimeout(t);
  }, [screenReader, ui.emerged]);

  // ── dev: autoplay taps through it
  useEffect(() => {
    if (!autoplay) return;
    const t0 = 1500;
    TAP_SPOTS.forEach(([x, y], i) => later(() => tapAt(x, y), ms(t0 + i * 450)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // why one press, one push (a double tap must not stack two steps)
  const leaving = useRef(false);
  function go() {
    if (leaving.current) return;
    leaving.current = true;
    setTimeout(() => (leaving.current = false), 800);
    // gone on from it: never shown on this device again; on by the walk
    const next = STEP_ROUTE[leftEgg()];
    // `handoff=1` tells the route it opens on the creature this scene leaves standing: it appears at once, with no fade of its own (the
    // creature is the same on both sides, so a fade would only double it)
    const query = [autoplay ? "autoplay=1" : "", reduced || twin === "calm" ? "" : "handoff=1"].filter(Boolean).join("&");
    const href = `${next}${query ? `?${query}` : ""}` as Href;
    const goOn = () => (next === STEP_ROUTE.done ? router.replace(href) : router.push(href));
    // the next page opens with its pod where the creature stands now and carries it up into its place: one creature, no cut. It is pushed at
    // once, so the page mounts while what was said fades (the egg stays on screen until the page is there to take over); Reduce Motion: the
    // page just crossfades over this one
    if (reduced || twin === "calm") return goOn();
    setHandedOver(true);
    leaveHandoff({ cx: bx, cy: creatureTop + CREATURE / 2 - liftPx, size: CREATURE, canvas, frame: creatureFrame, round: filmed });
    leave.set(withTiming(1, tween(LEAVE_MS, "inOut")));
    // the creature goes up to where the pod's is (a wide window centres the page, so there it stays and the page crossfades); the page picks it up wherever it has got to
    if (!wide) way.set(withTiming(1, { duration: ms(HANDOFF_MS), easing: Easing.linear, reduceMotion: ReduceMotion.Never }));
    goOn();
  }

  // came back to after it handed off (the prototype's walk back from Make it yours, on sample data; elsewhere there is no way back to it:
  // ../no-way-back.tsx, and the layout's `eggIsBehind`): what it said and Next come back and the creature returns to its ground, so nothing on
  // screen is faded out and still pressable
  const away = useRef(false);
  useEffect(() => {
    if (!handedOver) return;
    if (!focused) {
      away.current = true;
      return;
    }
    if (!away.current) return;
    away.current = false;
    setHandedOver(false);
    leave.set(withTiming(0, tween(duration.fast, "out")));
    way.set(withTiming(0, tween(HANDOFF_MS, "linear")));
  }, [focused, handedOver, leave, way]);

  // ── readings of the sim
  const creatureStyle = useAnimatedStyle(() => {
    const s = sim.get();
    if (s.hatchAt < 0) return { opacity: 0, transform: [{ translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }] };
    const h = s.t - s.hatchAt;
    if (hatchClip) {
      // the filmed hatch shows once the cap is off (a moment sooner the curled ball peeped out under the whole egg's rim); it grows in the
      // clip itself (hatchGrow), never as a transform here
      const c = h - HATCH.full.antic - HATCH_REVEAL;
      return { opacity: Math.max(0, Math.min(1, c / 0.06)), transform: [{ translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }] };
    }
    const p = creatureAt(h, s.twin, s.H);
    return { opacity: p.opacity, transform: [{ translateY: p.y }, { scaleX: p.sx }, { scaleY: p.sy }] };
  });
  // the filmed hatch's way out of the shell: the ball rises out of it as it grows from half its size to its own, one long soft ease with no
  // overshoot, no hop and no squash; the clip itself bursts, spins and lands, and the creature under it takes over at the same size and place
  const hatchGrow = useDerivedValue<Grow>(() => {
    const s = sim.get();
    const c = s.hatchAt < 0 ? 0 : s.t - s.hatchAt - HATCH.full.antic - HATCH_REVEAL;
    const k = Math.max(0, Math.min(1, c / HATCH_RISE));
    const e = 1 - (1 - k) ** 2;
    return { scale: HATCH_START + (1 - HATCH_START) * e, y: HATCH_SINK * (1 - e) };
  });
  const hint = useAnimatedStyle(() => hintReading(sim.get()));

  // the bubble the same small gap above every creature's head (its ears, spines or tufts), short or tall; above a bot's body top
  const { feet, bubbleBottom: speechBottom } = hatchlingFrame(bot, art, height, gy, CREATURE, FEET, filmed);
  const creatureTop = gy - CREATURE * feet;
  const bottom = Math.max(insets.bottom, 16);
  // the risen composition: the creature and what it says form one block, centred (a little high) in what the footer leaves of the screen
  const headTop = height - speechBottom;
  const risenH = Math.max(60, gy - headTop);
  const room = height - insets.top - (72 + bottom);
  const blockTop = insets.top + Math.max(16, (room - (risenH + HELLO_GAP + HELLO_H)) / 2 - 8);
  const liftPx = Math.max(0, Math.round(headTop - blockTop));
  const helloTop = gy - liftPx + HELLO_GAP;
  const liftStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.get() * liftPx }] }));
  // the pod sits under the step's top bar: the way there. A filmed creature's round window goes to the pod's window (both zoom the still
  // alike); a drawn rig or bot to the creature the pod draws, a little larger than this one
  const podCenterY = insets.top + STEP_TOP_HEIGHT + HANDOFF_POD / 2;
  const toPodY = podCenterY - (creatureTop + CREATURE / 2 - liftPx);
  const toPodScale = eggEndScale(CREATURE, HANDOFF_POD, filmed);
  const wayStyle = useAnimatedStyle(() => {
    const m = inOutCubic(way.get());
    return { transform: [{ translateY: toPodY * m }, { scale: 1 + (toPodScale - 1) * m }] };
  });
  // what it said and Continue go quietly as it leaves
  const leaveFade = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, leave.get() * 2) }));
  // the shell on the ground is gone by the time it has risen: what it says needs the room
  const shellStyle = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, lift.get() * 2.2) }));
  const hatchedUi = ui.emerged || ui.greeted;

  const creature = (
    // the creature you chose, waiting inside the egg from the start (drawn once already when it comes out); once it has said hello,
    // the whole thing rises as one
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, liftStyle]}>
      <Animated.View
        pointerEvents="none"
        accessible={hatchedUi}
        accessibilityRole="image"
        accessibilityLabel={sylo || t`Your Sylo`}
        importantForAccessibility={hatchedUi ? "yes" : "no-hide-descendants"}
        accessibilityElementsHidden={!hatchedUi}
        style={[
          styles.abs,
          { left: bx - CREATURE / 2, top: creatureTop, width: CREATURE, height: CREATURE, transformOrigin: `50% ${feet * 100}%` },
          creatureStyle,
        ]}
      >
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, wayStyle]}>
          {bot ? (
            <PlushBot shape={bot} state={waving ? "happy" : "idle"} size={CREATURE} paused={!ui.emerged || handedOver} pokeable={false} shadow={false} />
          ) : (
            // under the hatch, held on its idle still (decoded, the hatch's last frame) until the hatch lands, then live
            <View style={[StyleSheet.absoluteFill, hatchDone ? null : styles.hidden]}>
              <Avatar
                species={species}
                state={waving ? "wave" : "idle"}
                size={CREATURE}
                live={ui.emerged && hatchDone && !handedOver}
                shadow={false}
                framing="round"
              />
            </View>
          )}
          {hatchClip && !hatchDone ? (
            <OnceClip species={species} clip={HATCH_CLIP} size={CREATURE} play={ui.emerged} onEnd={landed} grow={hatchGrow} originY={feet} />
          ) : null}
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );

  return (
    <View style={styles.fill}>
      {/* filmed: under the canvas, so the bloom and the shell lie over its round window and the scene alike (a window drawn over the bloom
        or a piece would cut a circle out of it); the drawn rig and the bots stand in front */}
      {filmed ? creature : null}
      <Animated.View style={[StyleSheet.absoluteFill, shellStyle]} pointerEvents="none">
        <EggCanvas sim={sim} look={look} geo={geo} stage={stage} width={width} height={height} live={running} />
      </Animated.View>

      {filmed ? null : creature}

      {/* the egg, as one button */}
      {hatchedUi ? null : (
        <GestureDetector gesture={gesture}>
          <View
            testID="egg"
            accessible
            accessibilityRole="button"
            accessibilityLabel={eggLabel(sylo)}
            accessibilityHint={eggHint()}
            accessibilityValue={{ text: ui.stage === 0 ? t`Not cracked yet` : stageLine(ui.stage, stages) }}
            accessibilityActions={[{ name: "activate" }, { name: "hatch", label: hatchLabel() }]}
            onAccessibilityAction={onA11yAction}
            // the web: a Tab stop; the gesture handler turns Enter and Space into a press (held, a hold) on its own
            {...(Platform.OS === "web" ? ({ tabIndex: 0, dataSet: { syloEgg: "" }, onClick: onWebClick } as object) : null)}
            style={[styles.abs, styles.hit, { left: hitLeft, top: hitTop, width: EGG_W + PAD * 2, height: EGG_H + PAD + 12 }]}
          />
        </GestureDetector>
      )}

      {/* the hint, under the egg */}
      <View
        pointerEvents="none"
        style={[styles.abs, styles.hint, { top: gy + 26 }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Animated.View style={[styles.hintWord, hint]}>
          <Text variant="headline" color="secondary" align="center">
            {hintWords()}
          </Text>
        </Animated.View>
      </View>

      {/* what it says, once it's out and risen: who it is, then what it does, under it */}
      {ui.greeted ? (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, leaveFade]}>
          <Hello ref={greetRef} title={said.title} lines={said.lines} label={hatchedLine(sylo, words)} top={helloTop} reduced={reduced || twin === "calm"} />
        </Animated.View>
      ) : null}

      {/* each stage, said once to a screen reader (Android and the web hear the live region; iOS hears announce) */}
      <Text style={styles.status} accessibilityLiveRegion="polite" {...({ "aria-live": "polite" } as object)}>
        {ui.status}
      </Text>

      <View
        pointerEvents="box-none"
        style={[
          styles.footer,
          { paddingBottom: bottom, paddingStart: Math.max(layout.gutter.compact, insets.left), paddingEnd: Math.max(layout.gutter.compact, insets.right) },
          // a wide window: the button under what it says, one composition (features/onboarding/wide), never pinned to the window's bottom edge
          wide ? { top: helloTop + HELLO_H + WIDE.under.marginTop, bottom: undefined, paddingTop: 0, paddingBottom: 0 } : null,
        ]}
      >
        <Animated.View style={[styles.footerColumn, leaveFade]}>
          {canContinue ? (
            <Rise reduced={reduced || twin === "calm"} key="continue">
              <Button label={t`Next`} onPress={go} testID="egg-continue" />
            </Rise>
          ) : offerHatch && !hatchedUi ? (
            <Rise reduced={reduced || twin === "calm"} key="hatch">
              <Button variant="secondary" label={hatchLabel()} onPress={hatch} testID="egg-hatch" />
            </Rise>
          ) : null}
        </Animated.View>
      </View>
    </View>
  );
}

/** A footer button arriving: rises 6 pt and fades in (a fade alone with Reduce Motion). */
function Rise({ reduced, children }: { reduced: boolean; children: React.ReactNode }) {
  const k = useSharedValue(0);
  useEffect(() => {
    k.set(withTiming(1, tween(260, "out")));
  }, [k]);
  const style = useAnimatedStyle(() => ({ opacity: k.get(), transform: [{ translateY: reduced ? 0 : (1 - k.get()) * 6 }] }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/** One line of what it says arriving: rises 8 pt and fades in after its delay (a fade alone with Reduce Motion). */
function Line({ delay, reduced, children }: { delay: number; reduced: boolean; children: React.ReactNode }) {
  const k = useSharedValue(0);
  useEffect(() => {
    k.set(withDelay(ms(reduced ? 0 : delay), withTiming(1, tween(reduced ? 200 : 420, "out"))));
  }, [k, delay, reduced]);
  const style = useAnimatedStyle(() => ({ opacity: k.get(), transform: [{ translateY: reduced ? 0 : (1 - k.get()) * 8 }] }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/** What it says once it has risen: who it is, then what it does, in the room under its feet, line by line. A screen reader hears it as one header. */
function Hello({
  ref,
  title,
  lines,
  label,
  top,
  reduced,
}: {
  ref: React.Ref<View>;
  title: string;
  lines: readonly string[];
  label: string;
  top: number;
  reduced: boolean;
}) {
  return (
    <View pointerEvents="none" style={[styles.abs, styles.helloRow, { top }]}>
      <View
        ref={ref}
        accessible
        accessibilityRole="header"
        accessibilityLabel={label}
        // the web: focusable by the screen, not a Tab stop; it isn't a control, so no ring
        {...(Platform.OS === "web" ? ({ tabIndex: -1, dataSet: { syloEggWords: "" } } as object) : null)}
        style={styles.hello}
      >
        <Line delay={LINE_AT[0]} reduced={reduced}>
          <Text variant="title.2" align="center">
            {title}
          </Text>
        </Line>
        {lines.map((line, i) => (
          <Line key={line} delay={LINE_AT[i + 1] ?? LINE_AT[2]} reduced={reduced}>
            <Text variant="body" color="secondary" align="center">
              {line}
            </Text>
          </Line>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  abs: { position: "absolute" },
  hidden: { opacity: 0 },
  // the one thing to press on the page: the web shows the hand over it
  hit: { borderRadius: 999, cursor: "pointer" },
  hint: { left: 0, right: 0, height: 26, alignItems: "center" },
  hintWord: { position: "absolute", top: 0 },
  helloRow: { left: 0, right: 0, alignItems: "center", paddingHorizontal: 28 },
  hello: { maxWidth: 340, gap: 12 },
  status: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" },
  footer: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 12, alignItems: "center", minHeight: 72 },
  footerColumn: { width: "100%", maxWidth: layout.onboardingColumn },
});
