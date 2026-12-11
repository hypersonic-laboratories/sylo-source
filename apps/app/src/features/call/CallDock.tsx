/**
 * CallDock: the call while you use the app. It lives in the nav, or it floats as a card, and it moves
 * between the two as one liquid object.
 *
 *   docked (the call nav, in the tab bar's own place):
 *   ╭──────────────────────────────────────╮ ╭────╮
 *   │ ☎ Pool cleaning · 1:24          (☎) │ │ ▦▦ │   the phone; End; the glass pill opens
 *   │   Dana: It’s $140 a visit, chemi…    │ ╰────╯   the tabs (and the call) in a column above it
 *   ╰──────────────────────────────────────╯
 *
 *   floating (swipe the call nav up, or tap it):
 *   ╭──────────────────────────────╮
 *   │ ☎  Pool cleaning        (☎) │   drag it anywhere; throw it and it glides; throw it off a side
 *   │    Sylo is talking · 1:24    │   and it tucks in with only the phone peeking; tap it for the
 *   │ Sylo: Hi Dana, this is Sylo… │   call full screen
 *   ╰──────────────────────────────╯
 *
 * - One shape, one number (dock.ts `dockP`, 0 docked … 1 floating): the card's place, size and corner
 *   are read from it, and both faces crossfade on it, so lifting off the nav, a drag back down and
 *   every spring between are one continuous object.
 * - Lift: swipe up on the call nav and the card follows your finger off the bar, shrinking to the
 *   card as it rises; let go past a third of the way (or flick it) and it springs up, else it settles
 *   back. A tap lifts it too. The nav underneath comes back as the card leaves it.
 * - Dock: drag the card down toward the nav and they reach for each other: a liquid neck grows between
 *   the card's foot and the bar, the nav melts into the card's own material, and the card starts to
 *   stretch into the bar's shape. Let go while they're joined and it pours into the nav; pull away
 *   and the neck thins and snaps.
 * - The glass pill (the call nav's menu button, while docked) opens a column of glass pills: the call itself,
 *   then every tab, so you can move around the app mid-call. A tap outside closes it.
 * - The web beside its sidebar has no bar to dock into: there it's the floating card only.
 * - Accessibility: the call nav is one button ("Call with BlueWave Pool Service, Sylo is talking, 1
 *   minute 24") whose tap lifts it, with Open the call as an action; the card's actions are Open, Dock
 *   in the nav, Tuck away / Bring back, Move up / Move down; End is its own button; the menu is a list
 *   of buttons. Reduce Motion: no glide, no goo; a lift or a dock is a quick crossfade of the shape.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, usePathname } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  type SharedValue,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { haptic, project, springs, useReducedMotion } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { AppGlyph } from "@/nav/sylonav/AppGlyph";
import { type AppId, tabFromSegments } from "@/nav/tabs";
import { useTabs } from "@/nav/use-tabs";
import { useAgentName } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";
import { Glass } from "@/ui/Glass";
import { HIT_TARGET } from "@/ui/hit-area";
import { PhoneBadge, type VoiceMode } from "./CallVoice";
import { DOCK_REACH, type DockGeometry, dockP, FLOAT_H, FLOAT_W, floatX, floatY, navReveal, useCallDock, useDockGeometry } from "./dock";
import { FLOAT_ROUTES, TAB_ROUTES } from "./dock-routes";
import { callCard, clock, lastLine, speaking, statusOf } from "./model";
import { useCall, useCurrentCall } from "./store";
import { useCallTheme } from "./theme";
import { useCallClock } from "./useCallClock";

/** What shows of a tucked card: the phone and a breath around it. */
const TAB = 60;
/** How far past a side a throw has to point (of the card's width) to tuck it there. */
const TUCK_PAST = 0.4;
/** Seconds of a throw's velocity that count toward where it's heading. */
const PROJECT = 0.18;
/** How far a swipe up on the call nav lifts it all the way into the card. */
const LIFT = 150;
/** The reach of the goo: within this gap between the card's foot and the bar, they join. */
const REACH = DOCK_REACH;
/** How much of the way into the bar's shape the card stretches while you hold it near. */
const MORPH = 0.5;
/** A press this soon after a drag is the drag's own release, not a tap (the web's press doesn't know about the pan). */
const AFTER_DRAG = 350;

const AnimatedPath = Animated.createAnimatedComponent(Path);
/** A path that draws nothing: the neck's shape while it has snapped (always mounted, so the goo never goes through React). */
const NO_NECK = "M0 0";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const END = sym("phone.down.fill", "call_end");
const CLOSE = sym("xmark", "close");
const MENU = sym("square.grid.2x2.fill", "apps");

type Side = "left" | "right";

let dragging = false;
let draggedAt = 0;
const markDrag = (on: boolean) => {
  dragging = on;
  draggedAt = Date.now();
};
const wasDrag = () => dragging || Date.now() - draggedAt < AFTER_DRAG;
let tuckedSide: Side | null = null;
/** A new call starts docked where it can (set by the store's dialing, applied once geometry is known). */
let freshCall = true;
useCall.subscribe((s, prev) => {
  if (s.status === "dialing" && prev.status !== "dialing") {
    freshCall = true;
    tuckedSide = null;
  }
  if (s.status === "idle" && prev.status !== "idle") navReveal.set(1);
});

export function CallDock() {
  const status = useCall((s) => s.status);
  const pathname = usePathname();
  const docked = useCallDock((s) => s.docked);
  if (status === "idle" || pathname === "/call") return null;
  // docked, it's the nav: only where the nav is. Floating, it goes everywhere the app does
  if (!(docked ? TAB_ROUTES : FLOAT_ROUTES).test(pathname)) return null;
  return <Dock />;
}

/** The card's place and size at a moment: between the bar (p 0) and the floating card at fx, fy (p 1). */
const callEnded = (length: string) => t`Call ended · ${length}`;

function rectAt(p: number, fx: number, fy: number, d: { x: number; y: number; w: number; h: number }) {
  "worklet";
  return {
    x: d.x + (fx - d.x) * p,
    y: d.y + (fy - d.y) * p,
    w: d.w + (FLOAT_W - d.w) * p,
    h: d.h + (FLOAT_H - d.h) * p,
    r: d.h / 2 + (24 - d.h / 2) * p,
  };
}

/** How joined a floating card at fx, fy is with the bar: 0 apart … 1 touching (and over it). */
function nearness(fx: number, fy: number, g: DockGeometry) {
  "worklet";
  if (!g.canDock) return 0;
  const over = fx + FLOAT_W > g.dock.x - 24 && fx < g.pill.x + g.pill.w + 24;
  if (!over) return 0;
  const gap = g.dock.y - (fy + FLOAT_H);
  return Math.min(1, Math.max(0, 1 - gap / REACH));
}

/** How joined the card's shape at r is with the bar: 0 apart … 1 touching. */
function joined(r: { x: number; y: number; w: number; h: number }, g: DockGeometry) {
  "worklet";
  if (!g.canDock) return 0;
  const over = r.x + r.w > g.dock.x - 24 && r.x < g.pill.x + g.pill.w + 24;
  return over ? Math.min(1, Math.max(0, 1 - (g.dock.y - (r.y + r.h)) / REACH)) : 0;
}

/**
 * The liquid neck from the card's foot to the bar: wide where it leaves each, pinched in the middle,
 * thinner the further apart they are (null once it has snapped, or while the card is the bar).
 */
function neckPath(c: { x: number; y: number; w: number; h: number }, g: DockGeometry, t: number) {
  "worklet";
  const yT = c.y + c.h - 8;
  const yB = g.dock.y + 8;
  if (t < 0.04 || yB - yT < 6) return null;
  const cxT = c.x + c.w / 2;
  const cxB = Math.min(g.dock.x + g.dock.w - 44, Math.max(g.dock.x + 44, cxT));
  const wT = Math.min(c.w * 0.62, 150) * (0.35 + 0.65 * t);
  const wB = wT * 1.2;
  const waist = wT * (0.05 + 0.65 * t * t);
  const xm = (cxT + cxB) / 2;
  const yM = (yT + yB) / 2;
  const d = (yB - yT) / 2;
  const k = 0.55;
  const f = (n: number) => n.toFixed(1);
  return (
    `M${f(cxT - wT / 2)} ${f(yT)}` +
    `C${f(cxT - wT / 2)} ${f(yT + k * d)} ${f(xm - waist / 2)} ${f(yM - k * d * 0.6)} ${f(xm - waist / 2)} ${f(yM)}` +
    `C${f(xm - waist / 2)} ${f(yM + k * d * 0.6)} ${f(cxB - wB / 2)} ${f(yB - k * d)} ${f(cxB - wB / 2)} ${f(yB)}` +
    `L${f(cxB + wB / 2)} ${f(yB)}` +
    `C${f(cxB + wB / 2)} ${f(yB - k * d)} ${f(xm + waist / 2)} ${f(yM + k * d * 0.6)} ${f(xm + waist / 2)} ${f(yM)}` +
    `C${f(xm + waist / 2)} ${f(yM - k * d * 0.6)} ${f(cxT + wT / 2)} ${f(yT + k * d)} ${f(cxT + wT / 2)} ${f(yT)}Z`
  );
}

function Dock() {
  useLanguageUpdates();
  const g = useDockGeometry();
  const c = useCallTheme();
  const reduced = useReducedMotion();
  const docked = useCallDock((s) => s.docked);
  const menu = useCallDock((s) => s.menu);
  const setDock = useCallDock((s) => s.set);
  const [tucked, setTuckedState] = useState<Side | null>(tuckedSide);
  const setTucked = (side: Side | null) => {
    tuckedSide = side;
    setTuckedState(side);
  };

  const p = dockP;
  const fx = floatX;
  const fy = floatY;
  const homeX = g.maxX;
  const homeY = g.maxY;

  // a new call: docked where there's a nav to dock into, else floating at home. Then, whenever the
  // window changes, back inside the frame
  useEffect(() => {
    if (freshCall || fx.get() < 0) {
      freshCall = false;
      fx.set(homeX);
      fy.set(homeY);
      p.set(g.canDock ? 0 : 1);
      setDock({ docked: g.canDock, menu: false });
      return;
    }
    if (!g.canDock && p.get() < 1) {
      p.set(1);
      setDock({ docked: false });
    }
    fx.set(tuckedSide ? (tuckedSide === "left" ? -FLOAT_W + TAB : g.width - TAB) : Math.min(g.maxX, Math.max(g.minX, fx.get())));
    fy.set(Math.min(g.maxY, Math.max(g.minY, fy.get())));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.canDock, g.width, g.height, g.maxX, g.maxY]);

  // the real nav follows the card's shape, frame by frame: gone while the call is the bar, melting as a floating card reaches for it
  useAnimatedReaction(
    () => [p.get(), fx.get(), fy.get()] as const,
    ([pp, x, y]) => {
      navReveal.set(g.canDock ? Math.min(1, Math.max(0, (pp - 0.3) / 0.7)) * (1 - joined(rectAt(pp, x, y, g.dock), g)) : 1);
    },
  );
  // the goo is drawn on the UI thread alone: sent to React, the dock drew again on every frame a finger held the card near the bar
  const neck = useAnimatedProps(() => {
    const pp = p.get();
    if (reduced || !g.canDock || pp < 0.04) return { d: NO_NECK };
    const r = rectAt(pp, fx.get(), fy.get(), g.dock);
    return { d: neckPath(r, g, joined(r, g)) ?? NO_NECK };
  });
  const blob = useAnimatedStyle(() => {
    const pp = p.get();
    return { opacity: g.canDock && pp > 0.02 ? joined(rectAt(pp, fx.get(), fy.get(), g.dock), g) : 0 };
  });

  const spring = (to: number, velocity = 0) => (reduced ? withTiming(to, { duration: 160 }) : withSpring(to, { ...springs.snap, velocity }));
  const lift = () => {
    haptic("select");
    setDock({ docked: false, menu: false });
    setTucked(null);
    fx.set(homeX);
    fy.set(homeY);
    p.set(spring(1));
  };
  const dock = () => {
    haptic("commit");
    setTucked(null);
    setDock({ docked: true });
    p.set(spring(0));
  };
  const bringBack = () => {
    if (!tuckedSide) return;
    haptic("select");
    fx.set(spring(tuckedSide === "left" ? g.minX : g.maxX));
    setTucked(null);
  };
  const tuckAway = () => {
    const side: Side = fx.get() + FLOAT_W / 2 < g.width / 2 ? "left" : "right";
    haptic("select");
    fx.set(spring(side === "left" ? -FLOAT_W + TAB : g.width - TAB));
    setTucked(side);
  };

  const from = { x: fx, y: fy };
  // where the finger took it from, and whether it began in the bar (UI-thread state across the gesture's callbacks)
  const start = useSharedValue({ x: 0, y: 0, docked: false });
  const pan = usePanGesture({
    activeOffsetX: [-6, 6],
    activeOffsetY: [-6, 6],
    maxPointers: 1,
    onBegin: () => {
      "worklet";
      cancelAnimation(p);
      cancelAnimation(from.x);
      cancelAnimation(from.y);
    },
    onActivate: () => {
      "worklet";
      const fromBar = p.get() < 0.5;
      if (fromBar) {
        // lifting off the bar: the card rises toward its home above the nav
        from.x.set(homeX);
        from.y.set(homeY);
      }
      start.set({ x: from.x.get(), y: from.y.get(), docked: fromBar });
      scheduleOnRN(markDrag, true);
      scheduleOnRN(haptic, "select");
    },
    onUpdate: (e) => {
      "worklet";
      const s0 = start.get();
      if (s0.docked) {
        p.set(Math.min(1, Math.max(0, -e.translationY / LIFT)));
        from.x.set(s0.x + e.translationX * 0.35);
        return;
      }
      const x = s0.x + e.translationX;
      const ty = s0.y + e.translationY;
      // a pull against going under the status bar; downward it's free (the nav is where it docks)
      const y = ty < g.minY ? g.minY - (g.minY - ty) * 0.35 : ty;
      from.x.set(x);
      from.y.set(y);
      // near the bar the card starts becoming it
      p.set(1 - MORPH * nearness(x, y, g));
    },
    onDeactivate: (e) => {
      "worklet";
      scheduleOnRN(markDrag, false);
      const snap = (to: number, v: number) => (reduced ? withTiming(to, { duration: 160 }) : withSpring(to, { ...springs.snap, velocity: v }));
      if (start.get().docked) {
        const up = p.get() > 0.33 || e.velocityY < -500;
        p.set(snap(up ? 1 : 0, -e.velocityY / LIFT));
        if (up) {
          from.x.set(snap(homeX, 0));
          scheduleOnRN(setDock, { docked: false, menu: false });
          scheduleOnRN(haptic, "select");
        } else from.x.set(snap(homeX, 0));
        return;
      }
      // joined with the bar: it pours in
      if (nearness(from.x.get(), from.y.get() + e.velocityY * 0.08, g) > 0.5) {
        p.set(snap(0, 0));
        scheduleOnRN(setTucked, null);
        scheduleOnRN(setDock, { docked: true });
        scheduleOnRN(haptic, "commit");
        return;
      }
      p.set(snap(1, 0));
      // thrown off a side: tucked in
      const px = from.x.get() + e.velocityX * PROJECT;
      const side: Side | null = px < g.minX - FLOAT_W * TUCK_PAST ? "left" : px > g.maxX + FLOAT_W * TUCK_PAST ? "right" : null;
      const clampY = (v: number) => Math.min(g.maxY, Math.max(g.minY, v));
      if (side) {
        from.x.set(snap(side === "left" ? -FLOAT_W + TAB : g.width - TAB, e.velocityX));
        from.y.set(snap(clampY(from.y.get() + e.velocityY * PROJECT), e.velocityY));
        scheduleOnRN(setTucked, side);
        return;
      }
      scheduleOnRN(setTucked, null);
      if (reduced) {
        from.x.set(Math.min(g.maxX, Math.max(g.minX, px)));
        from.y.set(clampY(from.y.get() + e.velocityY * PROJECT));
        return;
      }
      // a throw glides on to where it was going and settles there, softly against the frame; out past it, it springs back in. Where it lands is worked out
      // first (Apple's projection) and a spring carries the finger's speed to it: a free decay coasts about a quarter less at 120 Hz than at 60, so the same
      // throw landed in different places on different phones
      const glide = (v: SharedValue<number>, vel: number, lo: number, hi: number) => {
        const at = v.get();
        if (at < lo || at > hi) v.set(withSpring(Math.min(hi, Math.max(lo, at)), { ...springs.snap, velocity: vel }));
        else v.set(withSpring(Math.min(hi, Math.max(lo, at + project(vel))), { ...springs.release, velocity: vel }));
      };
      glide(from.x, e.velocityX, g.minX, g.maxX);
      glide(from.y, e.velocityY, g.minY, g.maxY);
    },
  });

  // moved by a transform: its size and corner follow only the morph, so a drag lays nothing out
  const card = useAnimatedStyle(() => {
    const r = rectAt(p.get(), fx.get(), fy.get(), g.dock);
    return { width: r.w, height: r.h, borderRadius: r.r, transform: [{ translateX: r.x }, { translateY: r.y }] };
  });
  // the faces swap quickly just past the middle of the morph, so the shape always carries exactly one: held
  // against the bar (p 0.5) the card already wears the nav's face, the moment it starts becoming the nav
  const dockedFace = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, (0.66 - p.get()) / 0.1)) }));
  const floatFace = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, (p.get() - 0.66) / 0.1)) }));
  const pillStyle = useAnimatedStyle(() => {
    const o = Math.max(0, 1 - p.get() * 2.5);
    return { opacity: o, transform: [{ scale: 0.8 + 0.2 * o }] };
  });

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {menu ? (
        <Pressable style={[StyleSheet.absoluteFill, styles.scrim]} onPress={() => setDock({ menu: false })} accessibilityLabel={t`Close the menu`} />
      ) : null}

      {/* the bar melting into the card's material as the card reaches for it */}
      {g.canDock ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.blob,
            {
              left: g.dock.x,
              top: g.dock.y,
              width: g.pill.x + g.pill.w - g.dock.x,
              height: g.dock.h,
              borderRadius: g.dock.h / 2,
              backgroundColor: c.surface,
              boxShadow: c.shadowCard,
            },
            blob,
          ]}
        />
      ) : null}

      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.card, { backgroundColor: c.surface, boxShadow: SHADOW[c.isDark ? 1 : 0] }, card]}>
          <Animated.View style={[styles.face, { width: g.dock.w, height: g.dock.h }, dockedFace]} pointerEvents={docked ? "box-none" : "none"}>
            <DockedFace onLift={lift} />
          </Animated.View>
          <Animated.View style={[styles.face, { width: FLOAT_W, height: FLOAT_H }, floatFace]} pointerEvents={docked ? "none" : "box-none"}>
            <FloatFace
              tucked={tucked}
              onBringBack={bringBack}
              onTuck={tuckAway}
              onDock={g.canDock ? dock : null}
              onMove={(to) => fy.set(spring(to === "up" ? g.minY : g.maxY))}
            />
          </Animated.View>
        </Animated.View>
      </GestureDetector>

      {/* the neck, over the card's foot so the seam between them never shows */}
      {g.canDock ? (
        <Svg pointerEvents="none" style={StyleSheet.absoluteFill} width={g.width} height={g.height}>
          <AnimatedPath animatedProps={neck} d={NO_NECK} fill={c.surface} />
        </Svg>
      ) : null}

      {g.canDock ? (
        <Animated.View
          pointerEvents={docked ? "box-none" : "none"}
          style={[styles.pillAt, { left: g.pill.x, top: g.pill.y, width: g.pill.w, height: g.pill.h }, pillStyle]}
        >
          <PressableScale
            onPress={() => setDock({ menu: !menu })}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={menu ? t`Close the menu` : t`Go to`}
            accessibilityHint={menu ? undefined : t`Shows the call and every tab, to move around the app during the call`}
            accessibilityState={{ expanded: menu }}
          >
            <Glass interactive style={[styles.pill, { width: g.pill.w, height: g.pill.h, borderRadius: g.pill.w / 2 }]}>
              <SymbolView name={menu ? CLOSE : MENU} size={menu ? 18 : 22} weight="semibold" tintColor={c.ink} />
            </Glass>
          </PressableScale>
        </Animated.View>
      ) : null}

      {menu && docked ? <Menu g={g} onClose={() => setDock({ menu: false })} /> : null}
    </View>
  );
}

/** The card's lift: deeper than a card's rest, the way something you can pick up sits over a page. */
const SHADOW = [
  "0 14px 34px -10px rgba(40,52,110,0.34), 0 2px 6px rgba(24,28,50,0.08)",
  "0 14px 34px -10px rgba(0,0,0,0.75), 0 2px 6px rgba(0,0,0,0.5)",
] as const;

/** Who's talking and for how long, in words (both faces and their spoken labels). */
function useCallWords() {
  const held = useCurrentCall();
  const sylo = useAgentName();
  const elapsed = useCallClock();
  const status = statusOf(held);
  const ended = status === "ended";
  const talking = held === undefined ? null : speaking(held);
  const name = held?.call.name ?? "";
  const mode: VoiceMode = ended ? "still" : status === "dialing" ? "dialing" : talking === "sylo" ? "sylo" : "them";
  const asking = held?.call.state === "asking";
  const who = asking ? t`${sylo} needs you` : talking === "sylo" ? t`${sylo} is talking` : t`On the call`;
  const card = held === undefined ? undefined : callCard(held, { now: Date.now(), sylo });
  const state = status === "dialing" ? t`Calling…` : ended ? callEnded(clock(elapsed)) : `${who} · ${clock(elapsed)}`;
  const caption = ended
    ? (card?.summary ?? card?.title ?? "")
    : asking
      ? t`The question is in the chat.`
      : ((held === undefined ? undefined : lastLine(held, sylo)) ?? t`${sylo} is calling ${name} for you.`);
  return { title: held?.call.topic ?? "", name, ended, mode, state, caption, elapsed };
}

function EndButton() {
  useLanguageUpdates();
  const c = useCallTheme();
  const ended = useCall((s) => s.status === "ended");
  return (
    <PressableScale
      onPress={() => {
        if (ended) return useCall.getState().clear();
        haptic("commit");
        useCall.getState().hangUp();
      }}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={ended ? t`Dismiss` : t`End call`}
      accessibilityHint={ended ? undefined : t`Your Sylo says goodbye and hangs up`}
      hitSlop={6}
      style={[styles.end, { backgroundColor: ended ? c.control : c.end }]}
    >
      <SymbolView name={ended ? CLOSE : END} size={ended ? 13 : 16} weight="bold" tintColor={ended ? c.ink : c.onEnd} />
    </PressableScale>
  );
}

/** The call nav: the phone, the call in a line and its latest words, End. A swipe up or a tap lifts it. */
function DockedFace({ onLift }: { onLift: () => void }) {
  useLanguageUpdates();
  const c = useCallTheme();
  const w = useCallWords();
  return (
    <View style={styles.dockedRow}>
      <View style={[styles.grabber, { backgroundColor: c.rule }]} />
      <PressableScale
        onPress={() => !wasDrag() && onLift()}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={t`Call with ${{ name: w.name }}. ${{ state: w.state }}.`}
        accessibilityHint={t`Lifts it into a card you can move`}
        accessibilityActions={[{ name: "activate" }, { name: "open", label: t`Open the call` }]}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === "open" ? router.push("/call" as Href) : onLift())}
        containerStyle={styles.fill}
        style={styles.dockedOpen}
      >
        <PhoneBadge size={30} mode={w.mode} />
        <View style={styles.titles}>
          <View style={styles.titleLine}>
            <Text variant="subheadline.strong" numberOfLines={1} style={[styles.titleWords, { color: c.ink }]} maxFontSizeMultiplier={1.2}>
              {w.title}
            </Text>
            <Text variant="subheadline" style={[styles.tabular, styles.clockWords, { color: c.inkSoft }]} maxFontSizeMultiplier={1.2}>
              {w.ended ? t` · ended` : ` · ${clock(w.elapsed)}`}
            </Text>
          </View>
          <Text variant="footnote" numberOfLines={1} style={{ color: c.inkSoft }} maxFontSizeMultiplier={1.2}>
            {w.caption}
          </Text>
        </View>
      </PressableScale>
      <EndButton />
    </View>
  );
}

/** The floating card: the call as it was, the phone in the corner. */
function FloatFace({
  tucked,
  onBringBack,
  onTuck,
  onDock,
  onMove,
}: {
  tucked: Side | null;
  onBringBack: () => void;
  onTuck: () => void;
  onDock: (() => void) | null;
  onMove: (to: "up" | "down") => void;
}) {
  useLanguageUpdates();
  const c = useCallTheme();
  const w = useCallWords();
  return (
    <>
      <PressableScale
        onPress={() => {
          if (wasDrag()) return;
          if (tucked) onBringBack();
          else router.push("/call" as Href);
        }}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={tucked ? t`Call with ${w.name}. ${w.state}. Tucked away.` : t`Call with ${w.name}. ${w.state}.`}
        accessibilityHint={tucked ? t`Brings it back` : t`Opens the call`}
        accessibilityActions={[
          { name: "activate" },
          ...(onDock ? [{ name: "dock", label: t`Put it in the nav` }] : []),
          { name: "tuck", label: tucked ? t`Bring back` : t`Tuck away` },
          { name: "up", label: t`Move up` },
          { name: "down", label: t`Move down` },
        ]}
        onAccessibilityAction={(e) => {
          const a = e.nativeEvent.actionName;
          if (a === "dock" && onDock) return onDock();
          if (a === "tuck") return tucked ? onBringBack() : onTuck();
          if (a === "up" || a === "down") return onMove(a);
          if (tucked) onBringBack();
          else router.push("/call" as Href);
        }}
        containerStyle={styles.fill}
        style={[styles.floatOpen, tucked && styles.hidden]}
      >
        <View style={styles.head}>
          <PhoneBadge size={34} mode={w.mode} />
          <View style={styles.titles}>
            <Text variant="subheadline.strong" numberOfLines={1} style={{ color: c.ink }} maxFontSizeMultiplier={1.2}>
              {w.title}
            </Text>
            <Text variant="caption" numberOfLines={1} style={[styles.tabular, { color: c.inkSoft }]} maxFontSizeMultiplier={1.2}>
              {w.state}
            </Text>
          </View>
          <View style={styles.buttonRoom} />
        </View>
        <Text variant="footnote" numberOfLines={2} style={{ color: c.ink }} maxFontSizeMultiplier={1.2}>
          {w.caption}
        </Text>
      </PressableScale>
      {/* tucked: only the card's strip is on screen, so the phone moves into it */}
      {tucked ? (
        <View pointerEvents="none" style={[styles.tab, tucked === "left" ? styles.tabEnd : styles.tabStart]}>
          <PhoneBadge size={34} mode={w.mode} />
        </View>
      ) : (
        <View style={styles.endAt}>
          <EndButton />
        </View>
      )}
    </>
  );
}

/** The column of glass pills over the menu pill: the call, then every tab. */
function Menu({ g, onClose }: { g: DockGeometry; onClose: () => void }) {
  useLanguageUpdates();
  const tabs = useTabs();
  const c = useCallTheme();
  const reduced = useReducedMotion();
  const pathname = usePathname();
  const current = tabFromSegments(pathname.split("/").filter(Boolean)) as AppId | null;
  const go = (href: Href) => {
    haptic("select");
    onClose();
    router.navigate(href);
  };
  const items: { key: string; label: string; href: Href; glyph: AppId | null }[] = [
    { key: "call", label: t`Open the call`, href: "/call" as Href, glyph: null },
    ...tabs.map((t) => ({ key: t.id, label: t.label, href: t.href, glyph: t.id })),
  ];
  const bottom = g.height - g.pill.y + 12;
  return (
    <View pointerEvents="box-none" style={[styles.menu, { right: g.width - (g.pill.x + g.pill.w), bottom }]} accessibilityRole="menu">
      {items.map((it, i) => (
        <MenuItem key={it.key} index={items.length - 1 - i} reduced={reduced}>
          <PressableScale
            onPress={() => go(it.href)}
            accessibilityRole="menuitem"
            accessibilityLabel={it.label}
            accessibilityState={{ selected: it.glyph === current }}
          >
            <Glass
              interactive
              style={[styles.menuItem, it.glyph === current && { backgroundColor: c.isDark ? "rgba(95,168,232,0.18)" : "rgba(47,126,192,0.12)" }]}
            >
              {it.glyph ? <AppGlyph id={it.glyph} selected={it.glyph === current} size={22} /> : <PhoneBadge size={24} mode="sylo" />}
              <Text variant="subheadline.strong" style={{ color: c.ink }}>
                {it.label}
              </Text>
            </Glass>
          </PressableScale>
        </MenuItem>
      ))}
    </View>
  );
}

/** A menu pill rising out of the menu button: the nearest first, each a beat after the one below it. */
function MenuItem({ index, reduced, children }: { index: number; reduced: boolean; children: ReactNode }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.set(reduced ? withTiming(1, { duration: 120 }) : withDelay(index * 34, withSpring(1, springs.snap)));
  }, [reduced, index, t]);
  const style = useAnimatedStyle(() => ({
    opacity: Math.min(1, t.get() * 1.4),
    transform: [{ translateY: (1 - t.get()) * (14 + index * 10) }, { scale: 0.72 + 0.28 * t.get() }],
  }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { opacity: 0 },
  scrim: { backgroundColor: "rgba(10,12,24,0.16)" },
  card: { position: "absolute", left: 0, top: 0, overflow: "hidden", borderCurve: "continuous" },
  blob: { position: "absolute", borderCurve: "continuous" },
  face: { position: "absolute", top: 0, left: 0 },
  dockedRow: { flex: 1, flexDirection: "row", alignItems: "center", paddingStart: 14, paddingEnd: 12, gap: 10 },
  grabber: { position: "absolute", top: 5, alignSelf: "center", left: "50%", marginLeft: -16, width: 32, height: 4, borderRadius: 2 },
  dockedOpen: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  floatOpen: { flex: 1, padding: 12, gap: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  titles: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "baseline" },
  titleWords: { flexShrink: 1 },
  clockWords: { flexShrink: 0 },
  buttonRoom: { width: HIT_TARGET },
  tabular: { fontVariant: ["tabular-nums"] },
  // the End button is HIT_TARGET each way (the laid-out box is the target); at the card's head it is centred on the 34 pt badge beside it
  endAt: { position: "absolute", top: 12 + (34 - HIT_TARGET) / 2, right: 12 },
  end: { width: HIT_TARGET, height: HIT_TARGET, borderRadius: HIT_TARGET / 2, alignItems: "center", justifyContent: "center" },
  tab: { position: "absolute", top: 0, bottom: 0, width: TAB, alignItems: "center", justifyContent: "center" },
  tabStart: { left: 0 },
  tabEnd: { right: 0 },
  pillAt: { position: "absolute" },
  pill: { alignItems: "center", justifyContent: "center" },
  menu: { position: "absolute", alignItems: "flex-end", gap: 8 },
  menuItem: { flexDirection: "row", alignItems: "center", gap: 10, height: 48, paddingStart: 14, paddingEnd: 18, borderRadius: 24 },
});
