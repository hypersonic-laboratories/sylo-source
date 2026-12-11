/**
 * Live accessibility motion/transparency settings, read through AccessibilityInfo
 * (not Reanimated's start-time hook), plus the ambient gate every looping effect consults.
 *
 * One module-level subscription feeds every hook, so a screen full of primitives doesn't add a
 * listener per instance. Dev builds can force values (lab `?rm=1`, `?rt=1`) through `setA11yOverride`.
 *
 * This is the ONE place the system's Reduce Motion is read (a test holds it: scripts/reduce-motion-sites.test.ts), and the one place it meets the
 * person's own choice, Look `motion` (design/motion-choice.ts: Follow the device, Reduced, or Full, which wins either way). Everything that
 * moves, on every platform, asks a hook here. The web's stylesheets ask too, through `data-reduce-motion` on the page's root, set from the same
 * level: write `:root[data-reduce-motion] .x { ... }`, never `@media (prefers-reduced-motion)`.
 *
 * Two gates, by what the motion is (design/motion-choice.ts says why): `useAmbientMotion` is for scenery and follows the system's Reduce Motion;
 * `useLivingMotion` is for the signs that Sylo is here and working (its face, the typing dots, a ring or spinner that says something is under way) and
 * follows only the person's own choice, so a Mac with Reduce Motion on still shows a Sylo that is alive.
 */

import { useNavigation } from "expo-router";
import { createContext, startTransition, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState, type AppStateStatus, Platform } from "react-native";
import { mountLiveRegions } from "../core/platform/live-announcer";
import { useLook } from "../state/look";
import { type A11yOverrides, createA11yStore } from "./a11y-store";
import { livingLevel, motionLevel, type TypingMotion, typingMotion } from "./motion-choice";
import { screenReaderEnabled, watchScreenReader } from "./screenReader";
import { useSeen } from "./seen";

type Overrides = A11yOverrides;

/** The browser's word for the system's Reduce Motion, read at once so the first frame is already right (AccessibilityInfo answers a beat later). */
function webReduceMotion(): boolean {
  return Platform.OS === "web" && typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

const store = createA11yStore(
  { reduceMotion: webReduceMotion(), reduceTransparency: false, highTextContrast: false, appState: (AppState.currentState ?? "active") as AppStateStatus },
  syncRoot,
);
const { emit, reads } = store;
let started = false;

/** The level the app moves at now: the person's choice over the system's flag. */
function currentLevel() {
  return motionLevel(reads.reduceMotion(), useLook.getState().motion);
}

/** Web: the page's root says whether the app is calm, for the stylesheets (`:root[data-reduce-motion]`). */
function syncRoot() {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  if (currentLevel() === "calm") document.documentElement.dataset.reduceMotion = "1";
  else delete document.documentElement.dataset.reduceMotion;
}

function start() {
  if (started) return;
  started = true;
  AccessibilityInfo.isReduceMotionEnabled()
    .then((v) => emit({ reduceMotion: v }))
    .catch(() => {});
  AccessibilityInfo.addEventListener("reduceMotionChanged", (v) => emit({ reduceMotion: v }));
  if (Platform.OS === "ios") {
    // Increase Contrast: UIKit darkens its own chrome, but the veil over a person's picture is drawn here (useMoreContrast)
    AccessibilityInfo.isDarkerSystemColorsEnabled()
      .then((v) => emit({ moreContrast: v }))
      .catch(() => {});
    AccessibilityInfo.addEventListener("darkerSystemColorsChanged", (v) => emit({ moreContrast: v }));
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((v) => emit({ reduceTransparency: v }))
      .catch(() => {});
    AccessibilityInfo.addEventListener("reduceTransparencyChanged", (v) => emit({ reduceTransparency: v }));
  }
  if (Platform.OS === "web" && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    // the browser's word for the system setting (Chrome and Edge read it; Safari and Firefox don't yet)
    const query = window.matchMedia("(prefers-reduced-transparency: reduce)");
    emit({ reduceTransparency: query.matches });
    query.addEventListener?.("change", (e) => emit({ reduceTransparency: e.matches }));
    // macOS Increase Contrast and Windows contrast themes (every engine the app runs in reads this one)
    const contrast = window.matchMedia("(prefers-contrast: more)");
    emit({ moreContrast: contrast.matches });
    contrast.addEventListener?.("change", (e) => emit({ moreContrast: e.matches }));
  }
  if (Platform.OS === "android") {
    // Android has no Reduce Transparency; "High contrast text" is the closest ask, and glass is the
    // first thing that costs contrast, so it turns the glass TONAL (useIncreaseContrast)
    AccessibilityInfo.isHighTextContrastEnabled()
      .then((v) => emit({ highTextContrast: v }))
      .catch(() => {});
    AccessibilityInfo.addEventListener("highTextContrastChanged", (v) => emit({ highTextContrast: v }));
  }
  AppState.addEventListener("change", (s) => emit({ appState: s }));
  useLook.subscribe(syncRoot);
}
syncRoot();

function subscribe(l: () => void) {
  start();
  return store.subscribe(l);
}

/** One value of the store (./a11y-store.ts `reads`): the component draws again when that value moves, and for nothing else the system says. */
function useA11y<T extends boolean | null>(read: () => T): T {
  return useSyncExternalStore(subscribe, read, read);
}

/** Dev only (and the sample-data builds a phone is filmed with, EXPO_PUBLIC_SYLO_MOCK): force Reduce Motion / Reduce Transparency on or off (null = follow the system). */
export function setA11yOverride(next: Overrides) {
  if (!__DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK !== "1") return;
  store.override(next);
}

/** True when the app is calm: the person chose Reduced, or the system asks for reduced motion and they did not choose Full. Live; re-renders on change. */
export function useReducedMotion(): boolean {
  const reduce = useA11y(reads.reduceMotion);
  const choice = useLook((l) => l.motion);
  return motionLevel(reduce, choice) === "calm";
}

/**
 * True when transparency should go: the system's Reduce Transparency (iOS, and on the web through
 * `prefers-reduced-transparency` where the browser reports it) OR the in-app Look setting (every
 * platform; the only path on Android, Safari and Firefox). Glass and blur become solid.
 */
export function useReduceTransparency(): boolean {
  const forced = useA11y(reads.forcedTransparency);
  const system = useA11y(reads.systemTransparency);
  const inApp = useLook((l) => l.reduceTransparency);
  return forced ?? (system || inApp);
}

/** Android "High contrast text" (false elsewhere: iOS Increase Contrast is handled by UIKit, web by CSS). For glass and its tiers. */
export function useIncreaseContrast(): boolean {
  return useA11y(reads.highTextContrast);
}

/**
 * The device asks for more contrast, on any platform: Android's High contrast text, iOS Increase Contrast, the browser's `prefers-contrast: more`. For
 * what the app draws in code over a person's picture or the sky (its veil and whether it keeps a light look), which no system setting reaches by itself.
 */
export function useMoreContrast(): boolean {
  return useA11y(reads.moreContrast);
}

/**
 * True while the screen this component lives on is the focused one. A screen pushed over it (the
 * native stack keeps it mounted) makes it false. Outside a route tree (never in this app, but a
 * primitive must not crash in isolation) it reads as focused.
 */
export function useScreenFocused(): boolean {
  const gate = useContext(ScreenGate);
  const navigation = useNavigationIfAny();
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (navigation === null) return;
    // why a transition: a tab switch flips this for every screen in both tabs, and the components that read it draw again for it. Urgent (as the
    // library's own useIsFocused makes it) that was 200-450 components in each of the two tabs, in the commit that follows the tap, with the thread
    // closed to touches for 250-400 ms. A transition is cut into slices that give way to a touch, and what it moves (a loop, a list's ask) is not
    // on screen on the frame the page is.
    const sync = () => startTransition(() => setFocused(navigation.isFocused()));
    const offFocus = navigation.addListener("focus", sync);
    const offBlur = navigation.addListener("blur", sync);
    sync();
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  return focused && gate;
}

/** The screen's navigation, or null outside a route tree (never in this app, but a primitive must not crash in isolation). */
function useNavigationIfAny() {
  // why try: useNavigation throws without a navigation context, and every hook after it is called the same way on every render
  try {
    // biome-ignore lint/correctness/useHookAtTopLevel: called on every render; the try only catches the throw outside a route tree
    return useNavigation();
  } catch {
    return null;
  }
}

/**
 * Whether this screen has been in front at least once: false for a tab mounted ahead of its first visit (nav/TabScreens preloads
 * them hidden), true from its first focus on and for good, and true at once outside a route tree. What only a person looking should
 * start waits for it (asking for a list that makes your Sylo begin a paid run or a round); what a hidden tab needs to be ready
 * doesn't.
 */
export function useFirstFocus(): boolean {
  return useSeen(useScreenFocused());
}

/**
 * A part of a screen kept mounted but out of sight (a tab's segment that is not showing) says so with `false`: everything under it reads
 * the screen as not focused, so its loops rest and it plays nothing unseen.
 */
export const ScreenGate = createContext(true);

/**
 * The ambient gate: a loop runs only when it was asked to move, Reduce Motion is off,
 * the app is not in the background and its screen is focused (Arrival stays mounted under every
 * onboarding step: its sky must not keep drawing under the forge). Never gates on `inactive` (Split
 * View leaves a visible app inactive). Gated loops hold their phase. Low Power Mode needs
 * expo-battery, which is not in this binary (noted in the README).
 */
export function useAmbientMotion(moving = true): boolean {
  const reduce = useA11y(reads.reduceMotion);
  const away = useA11y(reads.away);
  const focused = useScreenFocused();
  const choice = useLook((l) => l.motion);
  const calm = motionLevel(reduce, choice) === "calm";
  return moving && !calm && !away && focused;
}

/**
 * Living motion: Sylo's face and rings, a ring round a card that waits on you, a task's spinner and bar, the status line's shimmer. It runs when it was
 * asked to move, the app is not in the background and its screen is focused, and the person has not chosen Reduced. The device's own Reduce Motion is not
 * read here (see the header); the in-app Reduced is.
 */
export function useLivingMotion(moving = true): boolean {
  const away = useA11y(reads.away);
  const focused = useScreenFocused();
  const choice = useLook((l) => l.motion);
  return moving && livingLevel(choice) === "full" && !away && focused;
}

/**
 * True when the person chose Reduced: Sylo's signs of life are calm. For what is not a loop that waits on the screen's focus, a greeting that plays once as a
 * page opens, which clip is chosen (a clip swapped for a still on every tab switch would load again on return): the choice alone decides, never the device.
 */
export function useLivingCalm(): boolean {
  return livingLevel(useLook((l) => l.motion)) === "calm";
}

/**
 * How the typing indicator moves: the travelling wave unless the person chose Reduced, then a calm opacity pulse (it is the one sign that a reply is on its
 * way, so it is softened and never frozen), still beads while the app is in the background or its screen is not in front. It is living motion, so the
 * device's Reduce Motion does not soften it.
 */
export function useTypingMotion(moving = true): TypingMotion {
  const away = useA11y(reads.away);
  const focused = useScreenFocused();
  const choice = useLook((l) => l.motion);
  return typingMotion(livingLevel(choice), moving && !away && focused);
}

/** True while a screen reader (VoiceOver / TalkBack) is running. Live. */
export function useScreenReader(): boolean {
  return useSyncExternalStore(
    subscribeSR,
    () => srState,
    () => srState,
  );
}
let srState = false;
let srStarted = false;
const srListeners = new Set<() => void>();
function subscribeSR(l: () => void) {
  if (!srStarted) {
    srStarted = true;
    const set = (v: boolean) => {
      srState = v;
      srListeners.forEach((f) => f());
    };
    void screenReaderEnabled().then(set);
    watchScreenReader(set);
  }
  srListeners.add(l);
  return () => {
    srListeners.delete(l);
  };
}

/** Read the screen-reader flag outside React (e.g. sizing an Undo window at offer time). */
export function isScreenReaderOn(): boolean {
  subscribeSR(() => {})();
  return srState;
}

export { announce } from "../core/platform/announce";

/** Read the current value outside React (e.g. choosing a token at call time). */
export function isReducedMotion(): boolean {
  start();
  return currentLevel() === "calm";
}

/** Whether the app is calm once the system has answered (its answer reaches a native app a beat after launch): for what decides once, at its start. */
export async function reducedMotionSettled(): Promise<boolean> {
  start();
  const system = await AccessibilityInfo.isReduceMotionEnabled().catch(() => reads.systemMotion());
  emit({ reduceMotion: system });
  return currentLevel() === "calm";
}

/** Subscribe once at the root so the first screen reads real values on its first effect. */
export function useA11yBootstrap() {
  useEffect(() => {
    start();
    mountLiveRegions();
  }, []);
}
