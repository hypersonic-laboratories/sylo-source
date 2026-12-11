/**
 * DetailSheet: the one panel every page opens to show a detail (an idea, a fact, a short question). A bottom sheet on a phone-width window, a
 * centred card on a wide one, over a page that is blurred and dimmed by the shared backdrop (./ModalBackdrop) so it reads as a modal. The phone's
 * sheet has a grab handle and goes down when it is dragged (or flicked) down; the wide card has a close button, and so does the phone's sheet on the web,
 * where nothing drags. Escape and a click on the backdrop close either. Whatever has more options or more to read goes in one of these, never inline. What goes in the body is built from ./SheetParts
 * (a heading and a card for each section), ./Segmented (a few words, one chosen) and ./Button (an act; `danger` for one that removes something).
 *
 *   ───  (grab handle)
 *   header (optional; stays in view)
 *   body   (scrolls when it is taller than the window)
 *   foot   (optional; stays in view)
 *
 * A route that shows one is a transparent modal (its stack's options), so the page stays in view behind the backdrop.
 *
 * A detail (`docks`: a task, an idea, a file) is not the card on a wide web window (from 900): it is the right side panel, the one container the
 * live browser and the reader live in (./side-panel), beside the page with no backdrop, one width for all of them. Under that width, and on every
 * phone and tablet app, it is the card and the sheet it always was.
 */

import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Keyboard, Modal, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, GestureHandlerRootView, usePanGesture } from "react-native-gesture-handler";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import Animated, {
  cancelAnimation,
  Extrapolation,
  interpolate,
  LinearTransition,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { initialWindowMetrics, SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { calmRelease, cssEase, duration, ease, FloatScope, layout, ms, radius, snapPx, surfaceSpring, useReducedMotion, useTheme, withAlpha } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { focusedByKeyboard, installKeyboardFocus } from "./keyboard-focus";
import { keyboardRoom } from "./keyboard-room";
import { ModalBackdrop } from "./ModalBackdrop";
import { PressableScale } from "./PressableScale";
import { PageInsets } from "./page-insets";
import { FINE_POINTER } from "./pointer";
import { RevealFocused, revealFocused } from "./reveal-focused";
import { dismissesSheet, sheetOffset } from "./sheet-drag";
import { useDocking } from "./side-panel/context";
import { detailPlace } from "./side-panel/geometry";
import { SidePanel } from "./side-panel/SidePanel";
import { useSidePanel } from "./side-panel/use-side-panel";

/** A stack's options for a route that shows a DetailSheet: a transparent modal, so the page stays in view under the sheet's backdrop. */
export const detailOptions = {
  presentation: "transparentModal",
  animation: "none",
  headerShown: false,
  contentStyle: { backgroundColor: "transparent" },
} as const;

/** Under this window width (pt) the frame is a bottom sheet. */
export const SHEET_BELOW = 600;
/** Web: whichever way the focus got there (a dialog's first control, a route's screen), the grabber draws no browser ring. */
/** A shadow string with its first inset ring swapped for one hairline in `color` (the surface's single edge). */
export function oneEdge(shadow: string, color: string): string {
  const ring = `inset 0 0 0 ${StyleSheet.hairlineWidth}px ${color}`;
  const swapped = shadow.replace(/inset 0 0 0 1px (?:rgba?\([^)]*\)|#[0-9a-fA-F]{3,8})/, ring);
  return swapped === shadow ? `${ring}, ${shadow}` : swapped;
}

const WEB_NO_OUTLINE = Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined;

if (Platform.OS === "web") installKeyboardFocus();

/**
 * The wide card's close. The dialog opens with the focus on this, its first control; a browser's own `:focus-visible` shows a ring for that script
 * focus whenever nothing was focused before (a click that opened the sheet leaves nothing), so the ring was on the button from the first frame.
 * It shows the ring only for a focus the keyboard made (Tab, or the Enter that opened the sheet), as a browser does for a button it was clicked on.
 */
function CloseButton({ onPress }: { onPress: () => void }) {
  useLanguageUpdates();
  const { colors: c } = useTheme();
  const [ringed, setRinged] = useState(false);
  const web = Platform.OS === "web";
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={t`Close`}
      focusRing={false}
      {...(web ? { onFocus: () => setRinged(focusedByKeyboard()), onBlur: () => setRinged(false) } : null)}
      containerStyle={WEB_NO_OUTLINE}
      style={[
        styles.close,
        { backgroundColor: c.bg.sunken },
        ringed ? { outlineStyle: "solid", outlineWidth: 3, outlineOffset: 2, outlineColor: c.border.focus } : null,
      ]}
    >
      <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={14} weight="semibold" tintColor={c.text.secondary} />
    </PressableScale>
  );
}

const HANDLE = { w: 48, h: 6, zone: 28 };

type DetailSheetProps = Parameters<typeof SheetBody>[0];

/**
 * On the Sylo sky, a sheet or card floats over the page and takes its own opaque ground (FloatScope); the panel beside the page is part of the page
 * and stays on the sky's glass. One tree either way, so a window crossing the panel's width never remounts what the sheet holds.
 */
export function DetailSheet(props: DetailSheetProps) {
  const { width } = useWindowDimensions();
  const detail = detailPlace({
    web: Platform.OS === "web",
    docks: props.docks ?? false,
    docking: useDocking(),
    windowW: width,
    pageW: useSidePanel().pageW,
    sheetBelow: SHEET_BELOW,
  });
  const beside = !(props.full && !FINE_POINTER) && detail === "panel";
  return (
    <FloatScope off={beside}>
      <SheetBody {...props} />
    </FloatScope>
  );
}

function SheetBody({
  label,
  leaving = false,
  onDismiss,
  header,
  headerInBar = false,
  aside,
  foot,
  scroll = true,
  maxWidth,
  full = false,
  glide = false,
  avoidKeyboard = true,
  docks = false,
  expanded = false,
  onShow,
  backdropDismisses = true,
  onBack,
  closeIn,
  holdClose = false,
  onClosed,
  onFading,
  children,
}: {
  label: string;
  /** True while the caller fades it out, before it closes its route (one fade, `duration.quick`). */
  leaving?: boolean;
  onDismiss: () => void;
  header?: ReactNode;
  /**
   * The wide card puts the header in the close bar, the title at the left and the close at the right, rather than in a row of its own under it: a short list of choices
   * (a picker) has no room to spend on a bar of nothing. The phone's sheet is as it was.
   */
  headerInBar?: boolean;
  /** An act beside the wide card's close, in the same bar (a task's "..."); on the phone a slim row under the grabber. */
  aside?: ReactNode;
  foot?: ReactNode;
  /** False when the content brings its own scroll and its own padding (a list, a form with a fixed foot); it fills what room the sheet has. */
  scroll?: boolean;
  /** The wide card's width (pt) and the phone sheet's cap; default 510 (card) and 560 (sheet). */
  maxWidth?: number;
  /**
   * A bottom sheet, edge to edge, at every width on a touch device (a foldable open is about 900 dp wide): never the centred card, and no `maxWidth` cap. A fine pointer
   * (a mouse) still gets the card from 600, as every sheet does. For a short list of choices that belongs at the thumb (the attach sheet).
   */
  full?: boolean;
  /** The wide card follows its content's height smoothly when that changes (a dialog of pages of different heights). */
  glide?: boolean;
  /**
   * False for a sheet with nothing to type in: it is laid out against the window, never against the room the keyboard leaves, which a sheet opened while
   * the keyboard was up (or going down) read as a short window, and stood in its top part over a black gap.
   */
  avoidKeyboard?: boolean;
  /** A detail or a file, not a short question or a form: on a wide web window it opens as the right side panel (./side-panel), beside the page. */
  docks?: boolean;
  /** Docked as the side panel, it fills the page instead of its dragged width (the person's Expand); the width comes back as it was when it is false again. */
  expanded?: boolean;
  /** The sheet is on screen (the Modal's own `onShow`): a caller that must know a sheet it asked for really came up (a payment waiting on the person) hears it here. */
  onShow?: () => void;
  /**
   * Whether a touch on the backdrop dismisses the sheet. True for every sheet but one whose answer must not be lost to a stray touch (a payment waiting on the
   * person, which a finger that was typing under it would otherwise throw away); its swipe, grabber and own buttons still dismiss.
   */
  backdropDismisses?: boolean;
  /** What the back key does, where it is not what a swipe does (`onDismiss` when absent). */
  onBack?: () => void;
  /**
   * The sheet closes itself: after `delay` ms it fades over `fade` ms and then calls `onClosed`, all on the UI thread from the commit this is first set in, so a
   * busy JavaScript thread can delay only what `onClosed` does once the sheet is already gone from the screen (a payment that paid shows "Paid" and goes).
   */
  closeIn?: { readonly delay: number; readonly fade: number };
  /** True while something holds the close back (a screen reader is reading the sheet): the sequence is cancelled and the sheet is whole. */
  holdClose?: boolean;
  /** The sheet finished closing itself (`closeIn`): the caller puts it away. `at` is the UI thread's clock (`Date.now()`) at the moment it was gone. */
  onClosed?: (at: number) => void;
  /** The fade of `closeIn` began, `at` by the UI thread's clock: with `onClosed`, how long the sequence really took there, whatever the JavaScript thread was doing. */
  onFading?: (at: number) => void;
  children: ReactNode;
}) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const reduced = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const detail = detailPlace({
    web: Platform.OS === "web",
    docks,
    docking: useDocking(),
    windowW: width,
    pageW: useSidePanel().pageW,
    sheetBelow: SHEET_BELOW,
  });
  const place = full && !FINE_POINTER ? "sheet" : detail;
  const phone = place === "sheet";
  const y = useSharedValue(0);
  // where the drag caught the sheet (0 at rest; further down if it was caught mid-motion)
  const grabbedAt = useSharedValue(0);
  const high = useSharedValue(Math.max(height, 420));
  // the sheet's own rise from below: one snapped translateY from its height to 0, so the shadow's
  // blur mask is minted once instead of once per subpixel frame (see snapPx)
  const enterY = useSharedValue(1);
  const enter = useAnimatedStyle(() => ({ transform: [{ translateY: snapPx(enterY.get() * high.get()) }] }));
  const entered = useRef(false);
  // the sheet closing itself (`closeIn`): one sequence on the UI thread, started with the commit that asks for it
  const out = useSharedValue(1);
  const outStyle = useAnimatedStyle(() => ({ opacity: out.get() }));
  const closed = useRef(onClosed);
  closed.current = onClosed;
  const finish = useCallback((at: number) => closed.current?.(at), []);
  const fading = useRef(onFading);
  fading.current = onFading;
  const began = useCallback((at: number) => fading.current?.(at), []);
  useAnimatedReaction(
    () => out.get() < 1,
    (now, was) => {
      if (now && !was) scheduleOnRN(began, Date.now());
    },
  );
  const delay = closeIn?.delay;
  const fade = closeIn?.fade;
  useLayoutEffect(() => {
    cancelAnimation(out);
    out.set(1);
    if (delay === undefined || fade === undefined || holdClose) return;
    out.set(
      withDelay(
        delay,
        withTiming(0, { duration: fade, easing: ease.out }, (done) => done && scheduleOnRN(finish, Date.now())),
      ),
    );
    return () => cancelAnimation(out);
  }, [delay, fade, holdClose, out, finish]);

  const pan = usePanGesture({
    // down only, and a sideways swipe fails it
    activeOffsetY: [-6, 6],
    failOffsetX: [-24, 24],
    maxPointers: 1,
    enabled: phone,
    // caught while it still moves (springing home, or thrown): it stops where it is and follows the finger from there, never jumping to it
    onBegin: () => {
      "worklet";
      cancelAnimation(y);
      grabbedAt.set(y.get());
    },
    onUpdate: (e) => {
      "worklet";
      y.set(sheetOffset(grabbedAt.get() + e.translationY));
    },
    onDeactivate: (e) => {
      "worklet";
      // the flick decides how it leaves: the release spring carries the finger's speed off the bottom edge (held there, no bounce back into view), so a hard
      // flick is gone at once and a slow pull past the line leaves gently; the same spring snaps it home
      // (Reduce Motion: the calm release, short and without the throw)
      const to = dismissesSheet(grabbedAt.get() + e.translationY, e.velocityY, high.get()) ? high.get() : 0;
      const gone = (done?: boolean) => {
        "worklet";
        if (done && to > 0) scheduleOnRN(onDismiss);
      };
      y.set(reduced ? withTiming(to, calmRelease, gone) : withSpring(to, surfaceSpring("release", { velocity: e.velocityY }), gone));
    },
  });
  const drag = useAnimatedStyle(() => ({ transform: [{ translateY: snapPx(y.get()) }] }));
  // the dim behind follows the same drag: as dismissed as the sheet is, all the way off (one value, so the two never drift apart mid-gesture or on a reversal)
  const dragDim = useAnimatedStyle(() => ({ opacity: interpolate(y.get(), [0, high.get()], [1, 0], Extrapolation.CLAMP) }));

  // a surface a step off the dimmed page behind it (white; near black in dark), with a hairline edge all round (none under a phone's sheet, which runs off the screen): where the
  // panel ends and the page begins is never a guess, in light or dark
  // One edge: the hairline is drawn as the shadow's own inset ring (at the hairline's width, in border.strong) in place of lift's lighter ring, never a
  // border on top of a shadow's rim (two edges, a muddy line). An inset ring takes no room, so nothing inside moves
  const surface = {
    backgroundColor: c.bg.sheet,
    boxShadow: oneEdge(theme.elevation.lift, c.border.strong),
  };
  const pad = layout.sheetPad;
  // the card shrinks to what it holds; the panel is as tall as the window, so its body takes the room and a foot rests at the bottom
  const fit = place === "panel" ? styles.fill : styles.shrink;

  const inner = {
    paddingHorizontal: pad,
    paddingTop: 4,
    paddingBottom: foot ? 20 : 0,
    gap: 20,
  };
  const pinned = header ? <View style={{ paddingHorizontal: pad, paddingTop: 4, paddingBottom: 8 }}>{header}</View> : null;
  const scroller = useRef<ScrollView>(null);
  const room = useRef({ top: 0, viewport: 0 });
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  // the keyboard takes its room from this sheet after a field has the focus (the frame above it shrinks as it rises): the field is shown again once the room settles
  const reveal = useCallback(() => {
    if (Platform.OS === "web") return;
    clearTimeout(waiting.current);
    waiting.current = setTimeout(() => revealFocused(scroller.current, room.current), 60);
  }, []);
  useEffect(() => () => clearTimeout(waiting.current), []);
  // any input in the sheet, a `Field` or a bare TextInput: the keyboard rising or changing size shows the focused one again, and so does a touch inside the sheet
  // (a tap moves the focus to another input while the keyboard stays up). A `Field` also asks itself when it takes focus (reveal-focused.ts)
  useEffect(() => {
    if (Platform.OS === "web") return;
    const subs = (["keyboardDidShow", "keyboardDidChangeFrame"] as const).map((event) => Keyboard.addListener(event, reveal));
    return () => {
      for (const sub of subs) sub.remove();
    };
  }, [reveal]);
  const scrolling = (
    <RevealFocused.Provider value={reveal}>
      <ScrollView
        ref={scroller}
        style={fit}
        contentContainerStyle={inner}
        keyboardShouldPersistTaps="handled"
        onTouchEndCapture={reveal}
        alwaysBounceVertical={false}
        scrollEventThrottle={32}
        onScroll={(e) => {
          room.current.top = e.nativeEvent.contentOffset.y;
        }}
        onLayout={(e) => {
          room.current.viewport = e.nativeEvent.layout.height;
          reveal();
        }}
      >
        {children}
        {foot ? null : <SheetBottomInset min={pad} extra={-20} />}
      </ScrollView>
    </RevealFocused.Provider>
  );
  const surfaceColor = c.bg.sheet;
  const body = scroll ? (
    foot ? (
      // above a pinned foot, what the scroll cuts off fades into the surface: a row at the edge reads as more to scroll to, not as cut in half
      <View style={fit}>
        {scrolling}
        <LinearGradient colors={[withAlpha(surfaceColor, 0), surfaceColor]} pointerEvents="none" style={styles.fade} />
      </View>
    ) : (
      scrolling
    )
  ) : (
    // its own scroll and its own padding (a list, a form with a fixed foot)
    <View style={fit}>{children}</View>
  );
  // a hairline on the foot's top edge: what the scroll cuts off at it reads as an edge, not as a row half hidden behind the buttons
  const footer = foot ? (
    <View style={{ paddingHorizontal: pad, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border.subtle }}>
      {foot}
      <SheetBottomInset min={pad - 4} />
    </View>
  ) : null;

  if (place === "panel") {
    // beside the page, no backdrop and no Modal: the card's close bar and what it pins and holds, in the panel's own width
    return (
      <SidePanel label={label} kind="detail" onDismiss={onDismiss} leaving={leaving} expanded={expanded}>
        <View style={styles.fill}>
          <View style={styles.bar}>
            {aside}
            <CloseButton onPress={onDismiss} />
          </View>
          {pinned}
          {body}
          {footer}
        </View>
      </SidePanel>
    );
  }

  return (
    // the label rides the Modal: react-native-web makes its container the dialog
    <Modal
      transparent
      visible
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onBack ?? onDismiss}
      onShow={onShow}
      {...({ "aria-label": label } as object)}
    >
      {/*
        an Android modal is a window of its own: its gestures need a root of their own, and its insets are its own. The screen a sheet is opened from may have
        replaced the insets it reads (a tab's bottom is the tab bar's room above the system bar: nav/TabScreens), which is not what a window that runs to the
        screen's bottom edge needs, so a sheet padded by it stood on that room again (80 dp of empty sheet under the attach sheet's choices). Inside the modal
        the safe area is the window's own.
      */}
      <SafeAreaProvider initialMetrics={initialWindowMetrics} style={styles.root}>
        <PageInsets>
          <GestureHandlerRootView style={styles.root}>
            <Animated.View style={[StyleSheet.absoluteFill, outStyle]} pointerEvents="box-none">
              <Animated.View style={[StyleSheet.absoluteFill, FADE, { opacity: leaving ? 0 : 1 }]}>
                <Animated.View style={[StyleSheet.absoluteFill, ENTER_BACKDROP]}>
                  {/* not on iOS: its blur is a UIVisualEffectView, which looks wrong or vanishes while a parent's opacity is under 1, and a drag can hold it
                      there; the drag dim stays on Android and the web (no such view) until it is tried on an iPhone */}
                  <Animated.View style={[StyleSheet.absoluteFill, phone && Platform.OS !== "ios" ? dragDim : null]}>
                    <ModalBackdrop onPress={backdropDismisses ? onDismiss : undefined} />
                  </Animated.View>
                </Animated.View>
                {/* the sheet may be as tall as the room above the keyboard (the padding shrinks this box), under the status bar */}
                <Frame avoid={avoidKeyboard} phone={phone}>
                  <Animated.View
                    style={[styles.fit, phone ? styles.fitPhone : null, reduced ? ENTER_FADE : phone ? enter : ENTER_CARD]}
                    pointerEvents="box-none"
                  >
                    <Animated.View
                      style={[
                        phone ? styles.sheet : styles.card,
                        surface,
                        styles.fit,
                        // a wide window: the card clears its bottom edge as it does the top, and a tall one scrolls inside with its last control in view
                        phone ? null : { maxHeight: height - 48 },
                        full && phone ? styles.edgeToEdge : maxWidth ? (phone ? { maxWidth } : { width: maxWidth }) : null,
                        phone ? drag : null,
                      ]}
                      layout={glide && !reduced ? LinearTransition.duration(ms(duration.crossfade)) : undefined}
                      onLayout={(e) => {
                        high.set(e.nativeEvent.layout.height);
                        if (entered.current) return;
                        entered.current = true;
                        // only the phone sheet rises from below (a wide card uses ENTER_CARD): skip its animation, but
                        // settle enterY so a window that becomes a phone while open does not start the rise off-screen
                        if (phone && !reduced) enterY.set(withTiming(0, { duration: ms(duration.fast), easing: ease.out }));
                        else enterY.set(0);
                      }}
                    >
                      {phone ? (
                        // the grabber and what is pinned under it (a title, an aside) drag the sheet down; the body scrolls
                        <GestureDetector gesture={pan}>
                          <View collapsable={false}>
                            <View style={styles.zone}>
                              {/* the grabber is a Dismiss button too: a tap on it closes the sheet (a screen reader has no drag) */}
                              <PressableScale
                                onPress={onDismiss}
                                pressScale="pressSmall"
                                accessibilityRole="button"
                                accessibilityLabel={t`Dismiss`}
                                // the web's focus lands in a new dialog on its first control: the grabber is a drag handle, not a place to start (Escape and the
                                // backdrop close it there), so it takes no focus and wears no ring
                                focusRing={false}
                                {...(Platform.OS === "web" ? ({ tabIndex: -1, focusable: false } as object) : null)}
                                containerStyle={WEB_NO_OUTLINE}
                                style={styles.handleHit}
                              >
                                <View style={[styles.handle, { backgroundColor: c.border.grabber }]} />
                              </PressableScale>
                              {/* a mouse has no drag and the grabber looks like decoration: the web's sheet shows the wide card's close as well */}
                              {Platform.OS === "web" ? (
                                <View style={styles.phoneClose} pointerEvents="box-none">
                                  <CloseButton onPress={onDismiss} />
                                </View>
                              ) : null}
                            </View>
                            {aside ? <View style={styles.asideRow}>{aside}</View> : null}
                            {pinned}
                          </View>
                        </GestureDetector>
                      ) : null}
                      {phone ? null : (
                        // the wide card's close sits in a bar of its own, so the words below start level on both sides
                        <View style={styles.bar}>
                          {headerInBar && header ? <View style={styles.barTitle}>{header}</View> : null}
                          {aside}
                          <CloseButton onPress={onDismiss} />
                        </View>
                      )}
                      {phone || headerInBar ? null : pinned}
                      {body}
                      {footer}
                    </Animated.View>
                  </Animated.View>
                </Frame>
              </Animated.View>
            </Animated.View>
          </GestureHandlerRootView>
        </PageInsets>
      </SafeAreaProvider>
    </Modal>
  );
}

/**
 * The room a sheet leaves at its bottom edge for the system's bar: `min` or the inset of the window the sheet is in (inside a sheet, the window's own, never the
 * screen behind it), plus `extra`. The one place a sheet pads for it: put it last in a sheet's body, or give a sheet's own content (`scroll={false}`) this at its end.
 */
export function SheetBottomInset({ min = 0, extra = 0 }: { min?: number; extra?: number }) {
  const { bottom } = useSafeAreaInsets();
  return <View style={{ height: Math.max(0, Math.max(bottom, min) + extra) }} />;
}

/**
 * Android: the room the keyboard takes from this frame, measured, not inferred. An Android modal is its own window, and the avoiding view of the keyboard library kept the
 * keyboard's height after it went down (the sheet then rested above the tab bar). So the frame's bottom padding is how far the keyboard's top reaches into the frame when
 * it shows or moves, and nothing when it hides, whether or not the window resized for it.
 */
function useKeyboardRoom(frame: RefObject<View | null>, active: boolean): number {
  const [room, setRoom] = useState(0);
  useEffect(() => {
    if (!active) return;
    // a late measure after the keyboard went down must not bring the room back
    let hidden = false;
    const take = (event: { endCoordinates: { screenY: number; height: number } }) => {
      const view = frame.current;
      if (!view) return;
      hidden = false;
      // the padding does not shrink the frame's own box, so its bottom is the same whatever room was given
      view.measureInWindow((_x, y, _w, height) => {
        if (!hidden) setRoom(keyboardRoom(y + height, event.endCoordinates.screenY));
      });
    };
    const hide = () => {
      hidden = true;
      setRoom(0);
    };
    const subs = [
      Keyboard.addListener("keyboardDidShow", take),
      Keyboard.addListener("keyboardDidChangeFrame", take),
      Keyboard.addListener("keyboardDidHide", hide),
    ];
    return () => {
      for (const sub of subs) sub.remove();
    };
  }, [frame, active]);
  return room;
}

/** The box the sheet sits in: as tall as the room above the keyboard, unless the sheet has nothing to type in (`avoidKeyboard`). */
function Frame({ avoid, phone, children }: { avoid: boolean; phone: boolean; children: ReactNode }) {
  const { top } = useSafeAreaInsets();
  const own = Platform.OS === "android";
  const frame = useRef<View>(null);
  const room = useKeyboardRoom(frame, own && avoid);
  const style = [StyleSheet.absoluteFill, phone ? styles.bottom : styles.center, { paddingTop: phone ? top + 16 : 24 }];
  if (!avoid) {
    return (
      <View style={style} pointerEvents="box-none">
        {children}
      </View>
    );
  }
  if (own) {
    return (
      <View ref={frame} collapsable={false} style={[style, { paddingBottom: room }]} pointerEvents="box-none">
        {children}
      </View>
    );
  }
  return (
    <KeyboardAvoidingView behavior="padding" style={style} pointerEvents="box-none">
      {children}
    </KeyboardAvoidingView>
  );
}

const FADE = { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as const;
const ENTER_BACKDROP = {
  animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
  animationDuration: duration.fast,
  animationTimingFunction: cssEase.out,
} as const;
const ENTER_CARD = {
  animationName: { from: { opacity: 0, transform: [{ translateY: 8 }, { scale: 0.96 }] }, to: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] } },
  animationDuration: duration.fast,
  animationTimingFunction: cssEase.out,
} as const;
const ENTER_FADE = {
  animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
  animationDuration: duration.crossfade,
  animationTimingFunction: cssEase.out,
} as const;

const styles = StyleSheet.create({
  root: { flex: 1 },
  bottom: { justifyContent: "flex-end" },
  center: { alignItems: "center", justifyContent: "center", padding: 24 },
  fit: { maxHeight: "100%" },
  fitPhone: { width: "100%" },
  sheet: {
    width: "100%",
    maxWidth: 560,
    alignSelf: "center",
    borderTopLeftRadius: radius.panel,
    borderTopRightRadius: radius.panel,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  edgeToEdge: { maxWidth: "100%" },
  card: { width: 510, maxWidth: "100%", borderRadius: radius.panel, borderCurve: "continuous", overflow: "hidden" },
  zone: { height: HANDLE.zone + 8, alignItems: "center", justifyContent: "center", paddingTop: 6 },
  phoneClose: { position: "absolute", top: 6, right: layout.sheetPad },
  handleHit: { alignItems: "center", justifyContent: "center", paddingHorizontal: 40, paddingVertical: 6 },
  handle: { width: HANDLE.w, height: HANDLE.h, borderRadius: HANDLE.h / 2 },
  asideRow: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: layout.sheetPad, marginBottom: -8 },
  shrink: { flexShrink: 1, minHeight: 0 },
  fill: { flex: 1, minHeight: 0 },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 28 },
  barTitle: { flex: 1, minWidth: 0 },
  bar: { height: 52, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4, paddingHorizontal: layout.sheetPad },
  close: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
});
