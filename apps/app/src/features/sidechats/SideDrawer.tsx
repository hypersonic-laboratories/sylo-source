/**
 * SideDrawer (iOS, Android): the sidebar lives UNDER the app; opening it slides the whole app (tabs,
 * bar and all) to the side as a card, its corners rounding and a shadow lifting it, so the sidebar
 * is revealed beneath (the way iOS apps open a sidebar now). `.web.tsx` is the web's chats panel.
 *
 *   <SideDrawer>{the app's tabs}</SideDrawer>           // (app)/_layout
 *   useSideChats.getState().setDrawer(true)            // ≡ in Chat's header
 *
 * - Gestures: on Chat, a rightward swipe from anywhere opens it, following your finger (the header, the empty
 *   space, the composer, between bubbles); a swipe that starts ON a message bubble is that bubble's reply
 *   instead (./swipe-arbitration.ts). Open, a swipe back (on the app's edge or across the sidebar, or a tap
 *   on the app's edge) closes it. A throw finishes it either way; dragged past open, it resists. The swipe
 *   waits for a clearly sideways move, so the transcript's scroll and a long press keep theirs.
 * - One number (0 closed … 1 open) drives the app's place, corners and shadow and the sidebar's
 *   parallax, so a drag, the button and every spring between are one motion.
 * - The card's place on screen lives in Reanimated's native registry and is never written as a React style: React's props for an animated
 *   handle are the values of its first render, so a static style for the place would be overridden by them (and a store-derived one is stale
 *   while the store lags a busy start). What keeps the place across React commits is the flag in package.json ("reanimated":
 *   FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS false); with it on, a JS stall of a second after the spring settles drops the place and the next
 *   commit puts the card home (react-native-reanimated#10805, guarded by ./settled-props.guard.test.ts).
 * - Open, the app is hidden from VoiceOver/TalkBack and the sidebar is the modal; Android's back closes it. The search over them hides both
 *   (./reader-scope.ts).
 * - Reduce Motion: a short fade of the same move, no parallax.
 */

import { t } from "@lingui/core/macro";
import { memo, type ReactNode, useEffect, useRef } from "react";
import { BackHandler, Keyboard, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, GestureStateManager, type PanGestureConfig, State, usePanGesture } from "react-native-gesture-handler";
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { calmRelease, duration, haptic, snapPx, surfaceSpring, tween, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useShell } from "@/nav/accessory/store";
import { swipesSidebar } from "@/nav/app-sidebar";
import { RELEASE } from "@/release";
import { SkyBackdrop } from "@/ui/SkyBackdrop";
import { useSearchOpen } from "../chat/search/open-search";
import { SearchHost } from "../search/SearchHost";
import { dragFrom, dragShown, type Heading, headingStep, settleOpen } from "./drawer-drag";
import { bindDrawerMotion, bindDrawerToggle } from "./drawer-motion";
import { readerHides } from "./reader-scope";
import { Sidebar } from "./Sidebar";
import { useSidebarLate } from "./sidebar-late";
import { useSideChats } from "./store";
import { SIDEBAR_PAN, sidebarMove } from "./swipe-arbitration";
import { yieldToTable } from "./table-hold";
import { fingerDown, onBubble, touchReport, touchSeen } from "./touch-report";

/** The app's corner while it's aside (close to the device's own). */
const CORNER = 44;
/** The strip at the left edge a swipe can start from (narrow: the header's ≡ starts 16 in). */
const EDGE = 14;

/** The sidebar knows only its width: the drawer re-rendering for its own reasons (a swipe's enabled flag) leaves it be. */
const SidebarHere = memo(Sidebar);

export function SideDrawer({ children }: { children: ReactNode }) {
  const searching = useSearchOpen((s) => s.open);
  // the search is one layer over the app and its sidebar, wherever it is asked from (Chat's magnifier, the sidebar's field)
  if (!RELEASE.chat.sideChats) {
    return (
      <View style={styles.fill}>
        <View style={styles.fill} importantForAccessibility={searching ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={searching}>
          {children}
        </View>
        <SearchHost />
      </View>
    );
  }
  return <Drawer>{children}</Drawer>;
}

function Drawer({ children }: { children: ReactNode }) {
  useLanguageUpdates();
  const { colors, isDark, sky } = useTheme();
  const reduced = useReducedMotion();
  const { width: winW } = useWindowDimensions();
  const width = Math.round(Math.min(winW * 0.8, 340));
  const open = useSideChats((s) => s.drawer);
  const searching = useSearchOpen((s) => s.open);
  const hides = readerHides(open, searching);
  // the sidebar under a shut drawer is drawn a beat after the app, not in its first commit (./sidebar-late.ts)
  const late = useSidebarLate(open);
  const drawNow = late.drawNow;
  const swipes = useShell((s) => swipesSidebar(s.tab));
  const p = useSharedValue(0);
  const start = useSharedValue(0);
  // a drag's start (where the drawer showed) and where the finger is heading (./drawer-drag.ts), for the settle
  const from = useSharedValue(0);
  const heading = useSharedValue<Heading>({ dir: 0, far: 0 });

  // the button, a row, Back: the drawer follows the store, started by the change itself (./drawer-motion.ts) and caught here for any that wasn't.
  // Closing, the card lands on the screen's edge and never springs past it. `headed` is where the motion is headed: asked again, it is left running
  // (a re-target to the same value would restart the spring from rest, a hitch)
  const headed = useSharedValue(0);
  // Reduce Motion: a move nobody's finger makes (the button, a row, Back) dissolves instead of sliding a full width (the card fades out, stands in its
  // new place and fades back in); a drag still follows the finger, since the person is making that motion
  const dissolve = useSharedValue(0);
  const go = (shown: boolean) => {
    if (headed.get() === (shown ? 1 : 0)) return;
    headed.set(shown ? 1 : 0);
    if (reduced) dissolve.set(1);
    p.set(reduced ? withTiming(shown ? 1 : 0, tween(duration.crossfade, "swap")) : withSpring(shown ? 1 : 0, surfaceSpring("settle")));
  };
  const goNow = useRef(go);
  goNow.current = go;
  useEffect(() => bindDrawerMotion((shown) => goNow.current(shown)), []);
  useEffect(() => {
    if (open) Keyboard.dismiss();
    goNow.current(open);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      useSideChats.getState().setDrawer(false);
      return true;
    });
    return () => sub.remove();
  }, [open]);

  const settle = (to: boolean) => {
    if (to !== useSideChats.getState().drawer) haptic("select");
    useSideChats.getState().setDrawer(to);
  };

  // a page's ☰ (Chat's header, nav/TabHeader.tsx): a tap on the UI thread flips the drawer in the frame the finger lifts, while JS may be busy drawing a reply (./drawer-motion.ts)
  const toggleUI = () => {
    "worklet";
    const to = headed.get() === 0;
    headed.set(to ? 1 : 0);
    if (reduced) dissolve.set(1);
    p.set(reduced ? withTiming(to ? 1 : 0, tween(duration.crossfade, "swap")) : withSpring(to ? 1 : 0, surfaceSpring("settle")));
    scheduleOnRN(settle, to);
  };
  useEffect(() => bindDrawerToggle(toggleUI), [reduced]);

  // a drag: from the edge when closed, anywhere on the app's card when open, or leftward across the sidebar itself.
  // Built by a call, not spread from a shared object: the worklets plugin refuses a spread in a gesture hook's config
  const drag = (own: PanGestureConfig): PanGestureConfig => ({
    ...own,
    maxPointers: 1,
    onActivate: () => {
      "worklet";
      // grabbed as it springs back from past open, it picks up where it shows (not further in, where the band's raw value would put it)
      // a drag in the first moments shows a sidebar that was not drawn yet
      scheduleOnRN(drawNow);
      start.set(dragFrom(p.get(), width));
      from.set(p.get());
      dissolve.set(0);
      heading.set({ dir: 0, far: 0 });
    },
    onUpdate: (e) => {
      "worklet";
      // past open it resists instead of stopping dead; shut stays shut
      p.set(dragShown(start.get() + e.translationX / width, width));
      const was = heading.get();
      const now = headingStep(was, e.translationX);
      if (now !== was) heading.set(now);
    },
    onDeactivate: (e) => {
      "worklet";
      const v = e.velocityX / width;
      const to = settleOpen(v, p.get(), from.get(), heading.get().dir);
      p.set(reduced ? withTiming(to ? 1 : 0, calmRelease) : withSpring(to ? 1 : 0, surfaceSpring("release", { velocity: v })));
      headed.set(to ? 1 : 0);
      scheduleOnRN(settle, to);
    },
  });
  const pan = usePanGesture(drag({ activeOffsetX: [-8, 8], failOffsetY: [-14, 14] }));
  // the chat's own, closed: rightward only, after a clearly sideways move; the transcript keeps its vertical scroll, and a message bubble
  // keeps its reply swipe, which takes hold at 10 pt, before this one's 24 (./swipe-arbitration.ts). Whatever the JS thread is doing: this pan
  // takes hold by the call below, and only once the chat's root has heard the finger land in JS (./touch-report.ts), after which it knows whether a
  // bubble has it; the reply's pan waits for the same report, so a quick swipe on a bubble can't reach 24 pt before the bubble has spoken.
  // A table under the finger that can still scroll back keeps the swipe (./table-hold.ts).
  const downX = useSharedValue(0);
  const downY = useSharedValue(0);
  const swipe = usePanGesture(
    drag({
      enabled: !open && swipes,
      activeOffsetX: SIDEBAR_PAN.activateX,
      failOffsetY: [-SIDEBAR_PAN.failY, SIDEBAR_PAN.failY],
      manualActivation: true,
      onTouchesDown: (e) => {
        "worklet";
        fingerDown(e);
        const t = e.allTouches[0];
        if (t) {
          downX.set(t.absoluteX);
          downY.set(t.absoluteY);
        }
      },
      onTouchesMove: (e) => {
        "worklet";
        if (yieldToTable(e)) return;
        const t = e.allTouches[0];
        if (e.state === State.ACTIVE || !t) return;
        const move = sidebarMove(touchSeen.get(), onBubble.get(), t.absoluteX - downX.get(), t.absoluteY - downY.get());
        if (move === "take") GestureStateManager.activate(e.handlerTag);
        else if (move === "yield") GestureStateManager.fail(e.handlerTag);
      },
    }),
  );
  // the sidebar's own (a gesture has one detector): leftward only; a vertical move stays the list's scroll, and activating cancels a row's press
  const sweep = usePanGesture(drag({ enabled: open, activeOffsetX: -12, failOffsetY: [-12, 12] }));

  // a dissolve stands the card where it is headed once the fade passes halfway, and fades it through nothing on the way
  const app = useAnimatedStyle(() => {
    const v = p.get();
    if (reduced && dissolve.get() === 1) {
      const there = v >= 0.5 ? 1 : 0;
      return { transform: [{ translateX: snapPx(there * width) }], borderRadius: snapPx(there * CORNER), opacity: Math.abs(2 * v - 1) };
    }
    return { transform: [{ translateX: snapPx(v * width) }], borderRadius: snapPx(Math.min(v, 1) * CORNER), opacity: 1 };
  });
  // the card's shadow is drawn once on its own layer and only moved and faded: a changing boxShadow rebuilt its layers every frame,
  // and turning it on moved the whole app into a clipping container (the card is overflow: hidden)
  const shade = useAnimatedStyle(() => {
    const v = p.get();
    if (reduced && dissolve.get() === 1) {
      const there = v >= 0.5 ? 1 : 0;
      return { opacity: there * Math.abs(2 * v - 1), transform: [{ translateX: snapPx(there * width) }] };
    }
    return { opacity: Math.min(Math.max(v, 0), 1), transform: [{ translateX: snapPx(v * width) }] };
  });
  // no-shadow: the parallax layer under the card has none of its own, so there is no mask to reuse
  const side = useAnimatedStyle(() => {
    const v = Math.min(p.get(), 1);
    return { opacity: interpolate(v, [0, 0.6, 1], [0, 0.85, 1]), transform: [{ translateX: reduced ? 0 : (v - 1) * width * 0.18 }] };
  });

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      <GestureDetector gesture={sweep}>
        <Animated.View
          style={[StyleSheet.absoluteFill, side]}
          // touchable whenever it shows: the app's card covers it whole while shut, and a ☰ opens it on the UI thread before JS hears `open`.
          // Following `open` dropped every tap on a row until JS caught up (staging build 11: "the sidebar does nothing")
          pointerEvents="auto"
          importantForAccessibility={hides.sidebar ? "no-hide-descendants" : "auto"}
          accessibilityElementsHidden={hides.sidebar}
        >
          {late.drawn ? <SidebarHere width={width} /> : null}
        </Animated.View>
      </GestureDetector>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.shade, { boxShadow: isDark ? "0 0 40px rgba(0,0,0,0.6)" : "0 0 40px rgba(0,0,0,0.18)" }, shade]}
      />
      <Animated.View
        style={[styles.fill, styles.card, { backgroundColor: colors.bg.canvas }, app]}
        importantForAccessibility={hides.app ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={hides.app}
      >
        {/* on the Sylo sky the card's canvas is clear: it carries its own sky, so the sidebar under it never shows through the page as it slides */}
        {sky ? <SkyBackdrop id="drawer-card-sky" /> : null}
        <GestureDetector gesture={swipe}>
          <View style={styles.fill} collapsable={false} {...touchReport}>
            {children}
          </View>
        </GestureDetector>
        {/* open: the app's card takes the drag and the tap (nothing inside it is live) */}
        {open ? (
          // the drag is a gesture; the tap is a plain press (a tap gesture composed with the pan never fired on Android)
          <GestureDetector gesture={pan}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => settle(false)} accessibilityRole="button" accessibilityLabel={t`Close sidebar`} />
          </GestureDetector>
        ) : swipes ? (
          <GestureDetector gesture={pan}>
            <View style={styles.edge} />
          </GestureDetector>
        ) : null}
      </Animated.View>
      <SearchHost />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  card: { overflow: "hidden", borderCurve: "continuous" },
  // an outset shadow is drawn only outside its box, so the shade needs no fill of its own
  shade: { borderRadius: CORNER, borderCurve: "continuous" },
  edge: { position: "absolute", top: 0, bottom: 0, start: 0, width: EDGE },
});
