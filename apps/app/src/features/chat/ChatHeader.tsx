/**
 * Chat header: Sylo's bust (a 52 pt pod window by default; Settings → Appearance makes it 40, 64 or 76, or hides it, and
 * everything below follows: avatar-size.ts) over its name, centred like a contact at the top of a
 * conversation; glass circles at the edges (≡ or the gear leading; the helpers icon, then Chats and New chat trailing, the last two only where
 * there is a chat to leave), level with the bust's centre. Search is not a circle here: the sidebar has it, and a side chat's ⋯ menu.
 *
 * The name pill: the name sits on a small Liquid Glass pill (the controls' glass) whose top tucks just
 * under the bust's lower edge. At rest it holds only the name. While Sylo works it grows to two lines,
 * the name over the status line ("Searching the web…", "Writing…", the "Done" beat, "Needs you"); the
 * glass's width and height spring to fit (springs.settle) while the words never move, and the status row
 * is drawn only as far as its glass has grown (opacity read off the glass's height, one driver for both). "Ready" never shows as words: the
 * name alone is rest (name-pill.ts decides). Each shape holds ≥ 2 s, as the status line's words do, so the pill never flickers between them. The pill's
 * room is the name's one line: the status row hangs below it and the glass grows over the room's foot, so the header is a line shorter and never
 * changes height as the pill opens. The transcript's top room (which it learns through onLayout) is sized for the open pill all the same, idle or
 * working, so the first resting message is always clear of the glass and never moves as a turn starts or ends (top-edge.ts `pillHang`, `headerFoot`).
 * Reduce Motion: the glass changes size at once and the row with it.
 *
 * Where your Sylo lives on the person's computer, the pill's status line shows the home's state at rest ("Online", "Asleep"; features/chat/home-chat.ts)
 * and work takes precedence; the header is the cloud's in size, with nothing under the pill.
 *
 * Messages scroll underneath the header and fade into it: the one fade (ui/EdgeFade, sized by top-edge.ts, its measured curve in ui/edgeFadeCurve.ts) is the
 * page's colour over the thread, strongest at the window's top and eased out over the whole header to nothing at the line the first message rests on. No blur,
 * no band: messages stay sharp and leave through the gradient, so the bust, the pill and the buttons float on the page and a message passing under them
 * has nearly gone. The same on iOS, Android and the web (the desktop apps render the web build).
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, Fragment, memo, type ReactNode, use, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dimensions, type LayoutChangeEvent, Platform, Pressable, Animated as RNAnimated, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cssEase, duration, ease, knockout, layout, ms, radius, ScreenGate, springs, useReducedMotion, useScreenFocused, useTheme } from "@/design";
import { taskHref } from "@/features/background/task";
import { useSidebarTap } from "@/features/sidechats/sidebar-tap";
import { useStickerTarget } from "@/features/stickers/celebrate/use-sticker-target";
import { openYourSylo } from "@/features/sylo/open";
import { StatusLine, useHeldValue } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { prefetchSettings, prefetchYourSylo } from "@/nav/sheet-prefetch";
import { SyloPresence, useClearWindow, usePresence, usePresenceMood } from "@/presence";
import { RestingIdleProvider, RoundSurfaceVideoProvider } from "@/presence/media/surface";
import { useLook } from "@/state/look";
import { GlassIconButton, type GlassIconButtonProps, PressableScale, Text } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import { heldStrip } from "@/ui/edgeFadeCurve";
import { Glass, useLiquidGlass } from "@/ui/Glass";
import { HiddenScope, hiddenProps } from "@/ui/hidden";
import { SidebarGlyph } from "@/ui/SidebarGlyph";
import { headerGeometry, PILL_NAME_H, pillPlace, pillTuck } from "./avatar-size";
import { useDeal } from "./cards/deal";
import { GhostButton } from "./ghost/GhostButton";
import { GHOST_WORDS } from "./ghost/ghost-words";
import { barFit, trailingCircles } from "./header-circles";
import type { HomeHeader } from "./home-chat";
import {
  bustPose,
  glassHolds,
  isWork,
  NEEDS_YOU,
  type PillMeasure,
  pillFollows,
  pillPadV,
  pillSize,
  poseWait,
  restLine,
  revealRange,
  SWAP_HOLD_MAX,
  takesAtOnce,
  wordsUp,
} from "./name-pill";
import { goToNeed, needsLine, useNeedSource } from "./needs";
import { BAR_FOOT, DEFAULT_HANG, fadeHeight, headerFoot, pillHang, TOP_PAD_NATIVE, TOP_PAD_WEB } from "./top-edge";
import { WORKING_ON_IT } from "./turn-status";
import { useColumnEdge } from "./useChatColumn";

export type ChatHeaderProps = {
  name: string;
  status: string;
  /** The task each line of a task's work names (./doing.ts): a tap on the bust or the pill while one shows opens that task. */
  taskOf?: ReadonlyMap<string, string>;
  shimmer: boolean;
  /** Show the bust, name and status (off in the empty state, where the big hedgehog speaks for itself). */
  identity?: boolean;
  /**
   * The transcript has rows that can scroll under the bar: the header's fade is drawn even while the
   * identity is hidden (Sylo's first message, whose starters scroll under the clock at large text).
   */
  veil?: boolean;
  /** The compose glyph, last at the trailing edge: a new side chat beside the main chat (features/sidechats/parts `composeChat`). Never dropped: a narrow bar gives way in the middle (header-circles.ts `barFit`). */
  onNewChat?: () => void;
  /** The gear: Settings, from Chat's own top (a build with one tab has no bar or sidebar to carry it). */
  onSettings?: () => void;
  /** Your chats: a list of conversations (release.ts `chat.history`). */
  onHistory?: () => void;
  /**
   * Side chats (release.ts `chat.sideChats`): ≡ at the leading edge opens the sidebar (the web: the chats panel), icon only. Takes the gear's place; Settings is in the sidebar.
   */
  onMenu?: () => void;
  /** The website beside the rail: ≡ as the header's own circle, called by these words ("Chats"). */
  menuPill?: string | undefined;
  /** What that circle draws (`MenuPillShows`): the sidebar's glyph, or three lines in the chat beside a page. */
  menuPillShows?: MenuPillShows | undefined;
  /** A reply waits in a chat you're not looking at: a dot on ≡. */
  menuDot?: boolean;
  /** An approval card waits in a chat you're not looking at: the same dot, said as what it is. */
  menuNeedsYou?: boolean;
  /**
   * A side chat's ⋯ (Search, rename, pin, archive, delete), last at the trailing edge. A side chat's header is the main chat's, bust and
   * name pill at the centre, with the helpers icon and this ⋯ as its only two circles (no Search, Chats or New chat: it is already a chat
   * beside the main one, and its Search is in this menu; header-circles.ts).
   */
  onMore?: () => void;
  /**
   * A new side chat with no message yet, on a connection that speaks `ghost`: the ghost circle takes the ⋯'s place (./ghost). Once the chat has a message it is gone, and a chat that has
   * started never becomes a ghost.
   */
  onGhost?: () => void;
  /** The chat on screen is a temporary one: its circle stays, chosen, with nothing to press (it ends on another chat, never from a button). */
  ghostOn?: boolean;
  /**
   * The helpers icon (features/background): first of the trailing circles, top right, in the main chat and in a side chat, whatever is
   * running. Where a third circle would reach the bust (a phone has 135 pt there at the default avatar size: two circles, not three),
   * the sample-data New chat circle steps aside; the icon never moves.
   */
  helpers?: ReactNode;
  /**
   * The helpers icon at the LEADING edge, right after ≡: where the trailing edge would hold more than two circles (the Uncensored toggle and the ⋯), the caller puts it here instead.
   */
  leadHelpers?: ReactNode;
  /** The Uncensored toggle (features/uncensored): the circle left of the hat or ⋯, drawn by the caller only where the Settings switch allows it. */
  uncensored?: ReactNode;
  /** A second circle of the helpers slot, right after the first (Remote's thread: the session's Background tasks); never in a side chat's header. */
  moreHelpers?: ReactNode;
  /**
   * Where your Sylo lives, when the person's chain names a computer (features/chat/home-chat.ts `homeHeader`): the pill's status line says the
   * home's state at rest, and a screen reader hears where it lives. Absent in the cloud.
   */
  home?: HomeHeader;
  /**
   * Remote's new-session header, which names the computer it starts on in the pill's status line and has more than one to choose from: a press on the pill
   * is that choice (the bust keeps opening Your Sylo). `homeHint` is what a screen reader says of it.
   */
  onHome?: () => void;
  homeHint?: string;
  /**
   * What a screen reader says of the buttons where the thread is not the main chat (a coding session in Remote, whose Chats button lists sessions and
   * whose compose button starts one). Each falls back to the main chat's words.
   */
  said?: HeaderSaid;
  onLayout?: (e: LayoutChangeEvent) => void;
};

/** The spoken words of the header's buttons that differ from the main chat's. */
export type HeaderSaid = {
  /** The history button (shown for `onHistory`): "Chats" · "Your conversations". */
  history?: { label: string; hint: string };
  /** The compose button (shown for `onNewChat`): "New side chat" · "Starts a side chat beside your main chat". */
  newChat?: { label: string; hint: string };
  /** The ≡ button (shown for `onMenu`): "Chats" · "Your main chat, side chats and tabs". */
  menu?: { label: string; hint: string };
  /** The ⋯ button (shown for `onMore`): "Side chat options" · "Search, rename, pin, archive or delete". */
  more?: { label: string; hint: string };
  /** The bust and the name pill, which open your Sylo's page whatever thread they head: what the press says it does. */
  identityHint?: string;
};

/**
 * The bar's top room. A phone's safe area already clears the status bar (2 below it). A browser window has no status bar, so the web keeps a margin of its own.
 * Its side room is the column's (./column.ts `columnEdge`, read by `useColumnEdge`): the ≡ button stands on the bubbles' and the composer's left edge and the last
 * button on the composer's right edge at every width, never at the page's gutter beside a centred column.
 */
const WEB = Platform.OS === "web";
export const TOP_PAD = WEB ? TOP_PAD_WEB : TOP_PAD_NATIVE;
/**
 * The round buttons carry a soft lift of their own where the system draws no glass (Android, the web), and the name pill the same one (`elevation.pill`, as
 * GlassIconButton's): a message that rests or passes close under one reads as under a floating shape.
 */
const LIFTED = Platform.OS !== "ios";
/** The name pill: its padding and its cap (how far it tucks under the bust: avatar-size.ts). */
/** The longest (ms) the bust waits for the pill to report its words up before it takes the pose anyway. */
const POSE_WAIT = 600;
const PILL_PAD = { h: 14, v: 7, maxW: 260 };
/** Chrome caps: the name and the status line stop growing at 1.3× text size. */
const CHROME_CAP = 1.3;

export function ChatHeader({
  name,
  status,
  taskOf,
  shimmer,
  identity = true,
  veil = identity,
  onNewChat,
  onSettings,
  onHistory,
  onMenu,
  menuPill,
  menuPillShows,
  menuDot,
  menuNeedsYou,
  onMore,
  onGhost,
  ghostOn,
  helpers,
  leadHelpers,
  uncensored,
  moreHelpers,
  home,
  onHome,
  homeHint,
  said,
  onLayout,
}: ChatHeaderProps) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const columnEdge = useColumnEdge();
  // the avatar's size (Settings → Appearance): the bust, the pill's tuck and the buttons' height all follow it
  const stored = useHeaderGeometry();
  // hidden, the pill shares the buttons' row: it keeps clear of them (the edges' clusters, measured)
  const [sides, setSides] = useState({ bar: 0, lead: 0, trail: 0 });
  // the circles are never dropped: at a narrow bar the edge air shrinks, then the bust stands between the clusters, then it gives way to the pill
  // (header-circles.ts `barFit`)
  const trail = trailingCircles({
    helpers: !!helpers,
    moreHelpers: !!moreHelpers,
    chats: !!onHistory,
    newChat: !!onNewChat,
    more: !!onMore,
    ghost: !!onGhost || !!ghostOn,
    uncensored: !!uncensored,
  });
  const fit = barFit({
    bar: sides.bar,
    bust: stored.bust,
    lead: (onMenu || onSettings ? 1 : 0) + (leadHelpers ? 1 : 0),
    trail: trail.length,
    edge: columnEdge,
    inset: { left: insets.left, right: insets.right },
    pillCap: PILL_PAD.maxW,
  });
  const geo = fit.bust === "none" && stored.bust !== null ? headerGeometry("hidden", layout.hit) : stored;
  const edge = fit.edge;
  // the website beside the rail (its sidebar button): the buttons sit at the page's own top and edges, with the regular air, not level with the bust
  const website = menuPill !== undefined;
  const buttonTop = website ? insets.top + PILL_TOP : insets.top + TOP_PAD + geo.buttonTop;
  const mood = usePresenceMood();
  // a cut-out creature stands in a glass circle where Liquid Glass draws (BustGlass); elsewhere it floats with nothing behind it
  const clearBust = useClearWindow();
  const liquid = useLiquidGlass();
  const glassBust = clearBust && liquid;
  // the pill's one hold: each status (and so each shape) stays ≥ 2 s; the status line draws what is held without holding again. The bust takes
  // its working pose from the same value, so it and the pill start work in one moment
  const lastWork = useRef(WORKING_ON_IT());
  // only the turn's own work is held as "the last words of work": work the presence shows for a task or a command has its words in `status`
  // (a task's line), and a held "Writing…" would otherwise outlast the reply for as long as it ran
  const turnMood = usePresence((st) => (st.snapshot.activity?.turn === true ? "working" : "idle"));
  const followed = mood === "working" ? turnMood : mood;
  if (isWork(status)) lastWork.current = status;
  else if (followed !== "working") lastWork.current = WORKING_ON_IT();
  const source = useNeedSource();
  const held = useHeldValue(pillFollows(status, followed, lastWork.current, source !== null), undefined, takesAtOnce);
  // "Needs you" says what it is and a tap on the bust or the pill goes to it; anything else they say opens Your Sylo
  const pointing = held === NEEDS_YOU() && source !== null;
  // a task's line opens that task
  const task = pointing ? undefined : taskOf?.get(held);
  // a screen reader hears where the Sylo lives, which the status line's one word does not say
  const spoken = home === undefined ? name : `${name}, ${home.said}`;
  // the pill's press is the computer choice (Remote) unless it points at a need or a task; the avatar always opens Your Sylo
  const press = () => (pointing ? goToNeed() : task !== undefined ? router.push(taskHref(task)) : openYourSylo());
  const chooses = onHome !== undefined && !pointing && task === undefined;
  const pillPress = chooses ? onHome : press;
  // the finger down loads the sheet's code (nav/sheet-prefetch); a press that goes to a need or a task, or chooses the computer, opens none
  const prefetchOnPress = !pointing && task === undefined && !chooses ? prefetchYourSylo : undefined;
  // the bust takes the pose of the words once they are up in their glass (the pill tells, off the glass's own height), so words, glass and
  // bust come in one moment; a pill that never reports it (unmeasured, unseen) lets the bust go after POSE_WAIT
  const [up, setUp] = useState(false);
  const [late, setLate] = useState(false);
  const posed = isWork(held) || held === NEEDS_YOU();
  // leaving a pose beside swapping words (Done after work): the bust goes as the new words are half drawn (name-pill.ts POSE_SWAP_MS), not
  // before them; it was the clip's slow decode that used to make the two agree there
  const wantPose = bustPose(held, mood, up || late);
  const [stayPose, setStayPose] = useState(wantPose);
  const wait = poseWait(stayPose, wantPose, up);
  const bustShows = wait > 0 ? stayPose : wantPose;
  useEffect(() => {
    if (wait === 0) {
      setStayPose(wantPose);
      return;
    }
    const t = setTimeout(() => setStayPose(wantPose), wait);
    return () => clearTimeout(t);
  }, [wantPose, wait]);
  useEffect(() => {
    setLate(false);
    if (!posed) return;
    const t = setTimeout(() => setLate(true), POSE_WAIT);
    return () => clearTimeout(t);
  }, [posed]);
  const reduced = useReducedMotion();
  const focused = useScreenFocused();
  // the screen's own sight: the bust is out of it too while hidden (the first-run hero stands in its place), so its face plays nothing at opacity 0
  const gate = use(ScreenGate);
  const bust = useRef<ComponentRef<typeof View>>(null);
  // where the deal starts: the bust's centre, in window coordinates
  const measure = () =>
    bust.current?.measureInWindow((x, y, w, h) => {
      if (w > 0) useDeal.getState().setOrigin({ x: x + w / 2, y: y + h / 2 });
    });

  // the calm nod after a "Not now": one small dip and home; never a sad face
  const nod = useSharedValue(0);
  const gesture = usePresence((st) => st.gesture);
  const lastNod = useRef(gesture?.name === "nod" ? gesture.at : 0);
  useEffect(() => {
    if (!gesture || gesture.name !== "nod" || gesture.at === lastNod.current) return;
    lastNod.current = gesture.at;
    if (reduced) return;
    // why 3 pt / 160 ms: a nod is acknowledgement, not emotion; it dips and settles home
    nod.set(withSequence(withTiming(3, { duration: ms(160), easing: ease.out }), withSpring(0, springs.settle)));
  }, [gesture, reduced, nod]);
  const nodStyle = useAnimatedStyle(() => ({ transform: [{ translateY: nod.get() }] }));
  // a kept sticker flies here, and the bust squashes as it lands
  const squash = useStickerTarget("bust", bust, focused && identity && geo.bust !== null);
  // the header's bar height, told to the transcript with the pill's hang (the list's top room, top-edge.ts)
  const [barH, setBarH] = useState(0);
  // the status line hangs below the bar's measured bottom while the pill is open; the transcript's top room and the material's end are sized
  // for it open or not, so a turn starting or ending never moves the messages (top-edge.ts). Before the line is measured it is
  // the default text size's, so the first frame already has the room it keeps
  const [hang, setHang] = useState(DEFAULT_HANG);
  const fade = fadeHeight(insets.top, barH > 0 ? barH + pillHang(hang) : 0);
  // the transcript learns the header's real foot: the bar's height, and more at large text where the hanging line outgrows TOP_GAP. The
  // layout is copied out of the event (it is recycled once the handler returns) and told on, whenever either number changes
  const barBox = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const tellFoot = useRef(onLayout);
  tellFoot.current = onLayout;
  useEffect(() => {
    const box = barBox.current;
    if (!box) return;
    tellFoot.current?.({ nativeEvent: { layout: { ...box, height: headerFoot(box.height, hang) } } } as LayoutChangeEvent);
  }, [hang, barH]);
  const side = (which: "bar" | "lead" | "trail") => (e: LayoutChangeEvent) => {
    const { x, width } = e.nativeEvent.layout;
    const v = which === "bar" ? width : which === "lead" ? x + width : x;
    setSides((prev) => (prev[which] === v ? prev : { ...prev, [which]: v }));
  };
  const leadW = onMenu || onSettings || leadHelpers ? sides.lead : 0;
  // hidden, the pill shares the circles' row. It is on the bar's middle, to the pixel, whatever stands at either edge, as wide as the nearer-reaching cluster
  // leaves it (symmetric about the middle, the name cut to fit); only where no readable pill fits there (a crowded end reaches the middle) does it stand in
  // the free gap between the clusters, never over a circle (avatar-size.ts `pillPlace`)
  const place = geo.bust === null ? pillPlace(sides.bar, leadW, trail.length > 0 ? sides.trail : 0, PILL_PAD.maxW) : null;
  const pillMax = place ? place.maxW : fit.pillMax;
  const inGap = place?.mode === "gap" ? { start: place.start, end: place.end } : null;
  return (
    <View
      pointerEvents="box-none"
      style={styles.bar}
      onLayout={(e) => {
        barBox.current = { ...e.nativeEvent.layout };
        side("bar")(e);
        setBarH(e.nativeEvent.layout.height);
      }}
    >
      {/* the header's fade: the page's colour over the messages, strongest at the window's top and gone where the first message rests (the same on every
          platform, no blur). It comes and goes with `veil`, never a band across the empty chat's wash */}
      <EdgeFade edge="top" shown={veil} strip={heldStrip(insets.top)} height={fade} haze style={[styles.topFade, { height: fade }]} />
      {/* the identity comes and goes with a crossfade (it waits for the first-run hero to leave the screen) */}
      <Animated.View
        style={[
          styles.center,
          styles.fade,
          { paddingTop: insets.top + TOP_PAD, opacity: identity ? 1 : 0 },
          // too narrow for the bust on the middle: it stands in the gap between the clusters
          fit.bust === "between" ? { paddingStart: fit.start, paddingEnd: fit.end } : null,
        ]}
        // hidden, it takes no pointer and no Tab stop, and leaves every screen reader's tree (ui/hidden)
        {...hiddenProps(!identity, "box-none")}
      >
        <HiddenScope hidden={!identity}>
          {/* tap Sylo: its own page, Your Sylo (journal, approvals, browser, routines, memory), whatever the pill says. Hidden (Settings →
            Appearance), the pill alone stays, and still opens it */}
          {geo.bust === null ? null : (
            <PressableScale
              // the avatar is always Sylo's own page; the pill beside it is what goes to a need or a running task it names
              onPress={() => openYourSylo()}
              onPressIn={prefetchYourSylo}
              disabled={!identity}
              // in its glass circle under Liquid Glass, the glass answers the press itself (it grows), as the edge circles do
              pressScale={glassBust ? 1 : "pressSmall"}
              accessibilityRole="button"
              accessibilityLabel={spoken}
              accessibilityHint={said?.identityHint ?? t`Opens ${name}’s page: what it did, what it asked, and how you like things done`}
              style={styles.who}
              // above the pill, whose top tucks under it
              containerStyle={styles.whoHit}
            >
              <BustGlass on={glassBust} size={geo.bust}>
                <Animated.View ref={bust} onLayout={measure} style={nodStyle} collapsable={false}>
                  <Animated.View style={squash}>
                    {/* Android: its video plays on a surface of its own, clipped round, so its frames redraw no window, and its idle rests between plays,
                    as the tab faces' do (presence/media/surface.ts) */}
                    <ScreenGate value={gate && identity}>
                      <RoundSurfaceVideoProvider value>
                        <RestingIdleProvider value>
                          <Bust
                            size={geo.bust}
                            // at the top of Chat (the founder) it thinks with bubbles as a turn starts, works at its laptop, waves,
                            // blinks. The one still pose is guard: while a money approval waits it never moves toward Allow
                            live={mood !== "guard"}
                            pose={bustShows}
                            // the pose changes in the moment the pill's words do: no two-second walk through its idle hub, whose laptop arrives a second after
                            // "Working on it…" and leaves a second after "Done"
                            direct
                            // no ring, no halo: the picture fills the whole circle (the ring was a gradient edge around it, and the halo drew as a
                            // square on Android). The pose and the name pill say what Sylo is doing
                            ring="none"
                            glow={false}
                          />
                        </RestingIdleProvider>
                      </RoundSurfaceVideoProvider>
                    </ScreenGate>
                  </Animated.View>
                </Animated.View>
              </BustGlass>
            </PressableScale>
          )}
          <Pill
            alone={geo.bust === null}
            tuck={geo.tuck}
            top={geo.pillTop}
            minH={geo.pillMinH}
            name={name}
            spoken={spoken}
            rest={home?.word}
            held={needsLine(held, pointing ? source : null)}
            onPress={pillPress}
            onPressIn={prefetchOnPress}
            pointing={pointing}
            opensTask={task !== undefined}
            chooses={chooses}
            idleHint={chooses ? (homeHint ?? t`Choose the computer`) : said?.identityHint}
            shimmer={shimmer}
            announce={focused && identity}
            seen={focused}
            disabled={!identity}
            maxW={pillMax}
            inGap={inGap}
            onHang={setHang}
            onWordsUp={setUp}
          />
        </HiddenScope>
      </Animated.View>
      {onMenu ? (
        <View
          // the website's pill stands beside the rail, at the page's own start, not on the column's edge
          pointerEvents="box-none"
          onLayout={side("lead")}
          style={[styles.leading, { top: buttonTop, start: website ? PILL_EDGE : Math.max(edge, insets.left) }]}
        >
          <MenuButton
            onPress={onMenu}
            dot={!!menuDot || !!menuNeedsYou}
            needsYou={!!menuNeedsYou}
            said={said?.menu}
            pill={menuPill}
            pillShows={menuPillShows}
          />
          {leadHelpers}
        </View>
      ) : onSettings ? (
        // the leading edge, level with the bust (the same top as the trailing circles)
        <View
          pointerEvents="box-none"
          onLayout={side("lead")}
          style={[styles.leading, { top: buttonTop, start: website ? PILL_EDGE : Math.max(edge, insets.left) }]}
        >
          <HeaderButton symbol="gearshape" fallback="settings" label={t`Settings`} onPressIn={prefetchSettings} onPress={onSettings} raised={LIFTED} />
          {leadHelpers}
        </View>
      ) : leadHelpers ? (
        <View
          pointerEvents="box-none"
          onLayout={side("lead")}
          style={[styles.leading, { top: buttonTop, start: website ? PILL_EDGE : Math.max(edge, insets.left) }]}
        >
          {leadHelpers}
        </View>
      ) : null}
      {trail.length ? (
        <View
          pointerEvents="box-none"
          // level with the bust: the 44 pt circle's middle on the bust's (both start at insets.top + TOP_PAD)
          onLayout={side("trail")}
          style={[styles.trailing, { top: buttonTop, end: website ? PILL_EDGE : Math.max(edge, insets.right) }]}
        >
          {trail.map((c) =>
            c === "helpers" ? (
              <Fragment key={c}>{helpers}</Fragment>
            ) : c === "helpers2" ? (
              <Fragment key={c}>{moreHelpers}</Fragment>
            ) : c === "chats" ? (
              <HeaderButton
                key={c}
                symbol="clock.arrow.circlepath"
                fallback="history"
                label={said?.history?.label ?? t`Chats`}
                hint={said?.history?.hint ?? t`Your conversations`}
                onPress={onHistory!}
                raised={LIFTED}
              />
            ) : c === "new" ? (
              <HeaderButton
                key={c}
                symbol="square.and.pencil"
                fallback="edit_square"
                label={said?.newChat?.label ?? t`New side chat`}
                hint={said?.newChat?.hint ?? t`Starts a side chat beside your main chat`}
                onPress={onNewChat!}
                raised={LIFTED}
              />
            ) : c === "uncensored" ? (
              <Fragment key={c}>{uncensored}</Fragment>
            ) : c === "ghost" ? (
              <GhostButton key={c} flat on={ghostOn} label={GHOST_WORDS.make()} hint={GHOST_WORDS.makeHint()} onPress={onGhost} />
            ) : (
              <HeaderButton
                key={c}
                symbol="ellipsis"
                fallback="more_horiz"
                label={said?.more?.label ?? t`Side chat options`}
                hint={said?.more?.hint ?? t`Search, rename, pin, archive or delete`}
                onPress={onMore!}
                raised={LIFTED}
              />
            ),
          )}
        </View>
      ) : null}
    </View>
  );
}

/**
 * The header draws again with its own state (the sides' layouts, the pill's held words, the pose waits), a few dozen times in a burst of messages.
 * These three take props that stay the same across those draws (numbers, strings, flags, callbacks made once), so they stand still: the bust
 * (the picture, its layers and its clip), the name pill with its status line and glass, and the round buttons.
 */
const Bust = memo(SyloPresence);

/**
 * A cut-out creature's glass circle, on Liquid Glass only (iOS 26+, Reduce Transparency off): the bust sits in a glass circle of its own size, so
 * what scrolls under the header shows through around it, bent by the glass. Android, the web and the desktop apps have no Liquid Glass, and there
 * the creature floats with nothing behind it (a solid circle would only hide what passes). The bust is inside the glass, as a circle's symbol is,
 * so the glass's own press response carries it too. A bot or the drawn rig has its warm window and no glass.
 */
function BustGlass({ on, size, children }: { on: boolean; size: number; children: ReactNode }) {
  if (!on) return children;
  return (
    // a touch sheerer than the edge circles' glass, so what passes behind the creature reads through it
    <Glass interactive flat sheer style={[styles.bustGlass, { width: size, height: size }]}>
      {children}
    </Glass>
  );
}
// the header blurs nothing on any platform: its circles are flat, as on Android
const HeaderButton = memo(function HeaderButton(props: GlassIconButtonProps) {
  return <GlassIconButton flat {...props} />;
});

/** Where the header's pieces go for the avatar size chosen (Settings → Appearance); Chat's ⋯ menu hangs from the buttons with it. */
export function useHeaderGeometry() {
  const size = useLook((s) => s.avatarSize);
  // the avatar scales with the screen's height (a phone's whole screen; a browser's window)
  const { height } = useWindowDimensions();
  return headerGeometry(size, layout.hit, Platform.OS === "web" ? height : Dimensions.get("screen").height);
}

/**
 * The name on a glass pill: the name alone at rest; the name over the status line while Sylo works. The words sit in a fixed
 * two-line room and never move; the glass behind them springs to fit what is shown (see the file's top comment).
 */
function NamePill({
  alone,
  tuck,
  top,
  name,
  spoken,
  rest,
  held,
  onPress,
  onPressIn,
  pointing,
  opensTask,
  chooses,
  idleHint,
  shimmer,
  announce,
  seen,
  disabled,
  maxW,
  minH,
  inGap,
  onHang,
  onWordsUp,
}: {
  /** The status line's hang below the bar's bottom, told up so the veil and the transcript's top room clear it (open or not). */
  onHang: (hang: number) => void;
  /** Told when the status words come up in their glass and when they leave it (name-pill.ts `wordsUp`). */
  onWordsUp: (up: boolean) => void;
  /** The closed glass's least height: the round buttons' size with the bust hidden, so the pill and the circles are one row (0 with a bust). */
  minH: number;
  /** Only where the bar's middle has no room for a readable pill: the room kept at each end, the pill centred in the gap between the clusters (avatar-size.ts `pillPlace`). */
  inGap: { start: number; end: number } | null;
  /** The glass's widest (narrower than its cap when it shares the buttons' row). */
  maxW: number;
  /** No bust above (hidden): the pill is then the one button to Your Sylo. */
  alone: boolean;
  tuck: number;
  top: number;
  name: string;
  /** What a screen reader calls the pill when it is the one button (the name, and where the Sylo lives). */
  spoken: string;
  /** The status line at rest on a home Sylo: the home's state in a word; any status of work or a wait takes precedence (name-pill.ts `restLine`). */
  rest: string | undefined;
  /** The status the pill shows: held ≥ 2 s per shape, except work starting or ending (name-pill.ts `takesAtOnce`). */
  held: string;
  /** What a tap on the pill does: Your Sylo, or the card a "Needs you" names. */
  onPress: () => void;
  /** The finger down on it (loads the sheet a tap opens). */
  onPressIn?: (() => void) | undefined;
  /** The pill's words name what waits on the person, so the screen reader says a tap goes there. */
  pointing: boolean;
  /** The line names a task: a tap opens it. */
  opensTask: boolean;
  /** A tap on the pill is the computer choice (Remote's new-session header): then the pill is its own button for a screen reader, beside the bust that opens Your Sylo. */
  chooses: boolean;
  /** What the screen reader says a tap does when nothing waits and no task shows (a thread that is not the main chat words it). */
  idleHint: string | undefined;
  shimmer: boolean;
  announce: boolean;
  seen: boolean;
  disabled: boolean;
}) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const { elevation } = useTheme();
  const line = restLine(held, rest);
  const [m, setM] = useState<PillMeasure | null>(null);
  // on the buttons' row the pill has only what the circles leave: a status line that would be cut ("Finding a …") is not shown; the name stays
  const cut = alone && m !== null && m.lineW > 0 && m.lineW >= maxW - PILL_PAD.h * 2 - 1;
  const open = line !== null && !cut;
  // closing, the last line fades out where it was rather than blanking first
  const last = useRef(line ?? "");
  // one word swapping for another: the glass may grow for the new word at once, but closes in only when the old word has left (StatusLine's onSettled)
  const swap = useRef(false);
  const [settledAt, setSettledAt] = useState(0);
  if (line && last.current && line !== last.current) swap.current = true;
  if (line) last.current = line;
  // a pill that closes has no swap to wait for: the glass is the name's one line at once (name-pill.ts `glassHolds`)
  if (!open) swap.current = false;
  const settled = useRef(() => {});
  settled.current = () => {
    if (!swap.current) return;
    swap.current = false;
    setSettledAt((n) => n + 1);
  };
  const measure = (part: "name" | "line") => (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setM((prev) => {
      const base = prev ?? { nameW: 0, nameH: 0, lineW: 0, lineH: 0 };
      const next = part === "name" ? { ...base, nameW: width, nameH: height } : { ...base, lineW: width, lineH: height };
      return next.nameW === base.nameW && next.nameH === base.nameH && next.lineW === base.lineW && next.lineH === base.lineH && prev ? prev : next;
    });
  };
  // the padding above and below the name: more than PILL_PAD.v where the glass is stretched to the buttons' height, so the name stays on its middle
  const padV = pillPadV(m?.nameH || PILL_NAME_H, { v: PILL_PAD.v, minH });
  const size = m && m.nameW > 0 ? pillSize(m, open, { ...PILL_PAD, maxW, minH }) : null;
  const lineH = m?.lineH ?? 0;
  useEffect(() => {
    // not measured yet: the default hang stays
    if (lineH > 0) onHang(pillHang(lineH));
  }, [lineH, onHang]);
  // the glass's height, spring-driven from JS (PillGlass): the status row's opacity is read off it, so the words are drawn only as far as
  // their glass has grown. The row's own fade on the UI thread ran ahead of a glass whose spring a busy JS thread had held back
  // a pill that opens afresh draws its words afresh: the line left from the last time (a "Done" fading out as the next turn's words rise in)
  // is never carried over, so no word is drawn over a glass that has not grown to it yet
  const openings = useRef(0);
  const wasOpen = useRef(open);
  if (open && !wasOpen.current) openings.current += 1;
  wasOpen.current = open;
  const glassH = useRef(new RNAnimated.Value(0)).current;
  const rowOpacity = useMemo(() => {
    const { from, to } = revealRange({ closedH: padV * 2 + (m?.nameH ?? 0), lineH: m?.lineH ?? 0, padV });
    return glassH.interpolate({ inputRange: [from, Math.max(to, from + 1)], outputRange: [0, 1], extrapolate: "clamp" });
  }, [glassH, m?.nameH, m?.lineH, padV]);
  // the words are up when the glass has grown to them: told once on each crossing, off the same height the row's opacity is read from
  const geometry = { closedH: padV * 2 + (m?.nameH ?? 0), lineH: m?.lineH ?? 0, padV };
  const closedH = geometry.closedH;
  const rowH = geometry.lineH;
  useEffect(() => {
    if (rowH <= 0) return;
    const g = { closedH, lineH: rowH, padV };
    let up = false;
    const id = glassH.addListener(({ value }) => {
      const now = wordsUp(value, g);
      if (now === up) return;
      up = now;
      onWordsUp(now);
    });
    return () => glassH.removeListener(id);
  }, [glassH, closedH, rowH, padV, onWordsUp]);
  // a swap that is never reported over (the status line unseen or frozen) lets go on its own: the glass is never held for long
  useEffect(() => {
    if (!swap.current) return;
    const t = setTimeout(() => settled.current(), SWAP_HOLD_MAX);
    return () => clearTimeout(t);
  }, [line]);
  return (
    // a tap on the pill opens Your Sylo as the bust does; it is not a second button for a screen reader (the bust is the one), unless the
    // bust is hidden
    <Pressable
      onPress={onPress}
      onPressIn={onPressIn}
      disabled={disabled}
      accessible={alone || chooses}
      accessibilityRole={alone || chooses ? "button" : undefined}
      accessibilityLabel={alone || chooses ? spoken : undefined}
      accessibilityHint={
        alone || chooses
          ? pointing
            ? t`Goes to what ${name} needs`
            : opensTask
              ? t`Opens that task`
              : (idleHint ?? t`Opens ${name}’s page: what it did, what it asked, and how you like things done`)
          : undefined
      }
      style={[
        styles.pillRoom,
        // on the bar's middle (the centre column's alignItems) unless `inGap`: a start and an end margin are only ever the gap's, never a centred pill's
        { marginTop: top - pillTuck(tuck, m?.nameH ?? 0), paddingTop: padV, paddingBottom: padV },
        inGap ? { alignSelf: "stretch", marginStart: inGap.start, marginEnd: inGap.end } : null,
      ]}
    >
      <View pointerEvents="none" style={styles.pillGlassRow}>
        {/* drawn only once it has a size, born at that size: a glass sized by an update to a view that was already mounted could be undone by the
            render that mounted it (it stayed 0 x 0 under a busy JS thread, and the status line read over the bubbles with no glass behind it) */}
        {size ? (
          <PillGlass
            size={size}
            height={glassH}
            open={open}
            swap={swap}
            settledAt={settledAt}
            reduced={reduced}
            lift={Platform.OS === "ios" ? undefined : elevation.pill}
          />
        ) : null}
      </View>
      <Text
        variant="footnote"
        style={[styles.name, { maxWidth: maxW - PILL_PAD.h * 2 }]}
        numberOfLines={1}
        fillLine
        maxFontSizeMultiplier={CHROME_CAP}
        accessibilityRole="header"
        onLayout={measure("name")}
      >
        {name}
      </Text>
      {/* the status row: its words, unseen, give the row its natural width; the status line draws over them. Closed, it leaves the
          screen reader's tree (and says nothing: "Ready" is never spoken as news) */}
      {/* The row is as wide as the pill may be, set by us. Its one in-flow child is the unseen twin of the words, whose box is as wide as the
          words (up to the row): that box sizes the glass. The words drawn are NOT inside that box but across the whole row, centred on it: on
          Android the box came out a pixel narrower than the words it was measured from (layout snaps to whole pixels), and a Text that is
          one pixel short ends in an ellipsis, so a status read "Writin…" for as long as it was shown; a leaving line, squeezed to the new
          line's box, read "Workin…". Drawn across the row, a line has room whatever size the glass is springing to */}
      <RNAnimated.View
        style={[styles.statusRow, { top: padV + (m?.nameH ?? 0), width: Math.max(0, maxW - PILL_PAD.h * 2), opacity: rowOpacity }]}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? "auto" : "no-hide-descendants"}
        aria-hidden={!open}
        pointerEvents="box-none"
      >
        <View onLayout={measure("line")} style={styles.statusBox}>
          <Text variant="caption" numberOfLines={1} fillLine maxFontSizeMultiplier={CHROME_CAP} style={styles.measure} accessible={false} aria-hidden>
            {last.current || " "}
          </Text>
        </View>
        {/* the row's width, and none of its taps: the pill is the one button */}
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {/* off screen, a status that moves on lands as a cut: back on Chat, a line that moved on never swaps at you */}
          <StatusLine
            key={openings.current}
            text={last.current}
            announceFirst={openings.current > 0}
            shimmer={shimmer && open}
            hold={0}
            announce={announce && open}
            seen={seen}
            onSettled={() => settled.current()}
            maxFontSizeMultiplier={CHROME_CAP}
            style={StyleSheet.absoluteFill}
          />
        </View>
      </RNAnimated.View>
    </Pressable>
  );
}

/** The pill, still while the header draws for something that is not its own (see `Bust`). */
const Pill = memo(NamePill);

/**
 * The pill's glass: sized, never moved (iOS draws Liquid Glass itself and ignores a parent's transform, so the pill is centred by layout in a
 * full-width row). It is born at the size it first has; after that the glass's width and height spring to fit what is shown. A glass that gets
 * smaller waits for the word it holds to be gone (the status line says when: `settledAt`), so that word is never drawn over the glass's edge as
 * the glass closes in on the next one; one that gets bigger grows at once, for the word that rises in.
 *
 * The spring is React Native's own Animated, driven from JS, not a Reanimated shared value: an animated style of layout props (width, height)
 * set on the UI thread was undone by React's own commits on Android under a busy JS thread, and the glass stayed the name's one line (or 0 x 0)
 * while the status line read over the bubbles beneath. Here every frame is a prop set from JS, so the glass always ends at its size.
 */
function PillGlass({
  size,
  height: h,
  open,
  swap,
  settledAt,
  reduced,
  lift,
}: {
  lift: string | undefined;
  size: { width: number; height: number };
  /** The glass's height, owned by the pill: the status row's opacity is read off it. */
  height: RNAnimated.Value;
  open: boolean;
  swap: { current: boolean };
  settledAt: number;
  reduced: boolean;
}) {
  const w = useRef(new RNAnimated.Value(size.width)).current;
  // born at its size, before anything draws: a layout effect runs before the browser or the native side paints, and (unlike setting the value in
  // render) is not an update to the status row's Animated view, which reads this value, made while this component renders
  useLayoutEffect(() => {
    h.setValue(size.height);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // the size the glass is at or springing to (what a held glass compares the next one with)
  const shown = useRef({ width: size.width, height: size.height });
  const born = useRef(true);
  useEffect(() => {
    if (born.current) {
      born.current = false;
      return;
    }
    if (reduced) {
      shown.current = { width: size.width, height: size.height };
      w.setValue(size.width);
      h.setValue(size.height);
      return;
    }
    if (glassHolds({ open, swapping: swap.current, next: size, now: shown.current })) return;
    shown.current = { width: size.width, height: size.height };
    RNAnimated.parallel([
      RNAnimated.spring(w, { toValue: size.width, ...springs.settle, useNativeDriver: false }),
      RNAnimated.spring(h, { toValue: size.height, ...springs.settle, useNativeDriver: false }),
    ]).start();
  }, [size.width, size.height, open, reduced, w, h, settledAt]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <RNAnimated.View style={[styles.pillGlass, { width: w, height: h }, lift ? ({ boxShadow: lift } as object) : null]}>
      <Glass interactive flat style={styles.pillGlassFill} />
    </RNAnimated.View>
  );
}

/** ≡: opens the sidebar (phone) or the chats panel (web). Only the icon, round like its neighbours and centred in it: the label is for a screen reader. */
export function MenuButton({
  onPress,
  dot,
  needsYou,
  said,
  pill,
  pillShows,
}: {
  onPress: () => void;
  dot: boolean;
  needsYou: boolean;
  said?: { label: string; hint: string } | undefined;
  /** The website beside the rail: the header's circle called by these words (Chats, Code's Sessions) in place of the phone's (nav/website.web.ts). */
  pill?: string | undefined;
  pillShows?: MenuPillShows | undefined;
}) {
  if (pill !== undefined) return <MenuPill words={pill} onPress={onPress} dot={dot} needsYou={needsYou} hint={said?.hint} shows={pillShows} />;
  return <MenuCircle onPress={onPress} dot={dot} needsYou={needsYou} said={said} />;
}

function MenuCircle({
  onPress,
  dot,
  needsYou,
  said,
}: {
  onPress: () => void;
  dot: boolean;
  needsYou: boolean;
  said?: { label: string; hint: string } | undefined;
}) {
  const { colors } = useTheme();
  const name = said?.label ?? t`Chats`;
  const label = needsYou ? t`${name}, one needs your answer` : dot ? t`${name}, new reply` : name;
  // the touch is a tap gesture on the UI thread: the sidebar starts moving while a reply is still being drawn (features/sidechats/sidebar-tap.ts)
  const sidebar = useSidebarTap(onPress);
  const native = Platform.OS !== "web";
  const button = (
    <HeaderButton
      symbol="line.3.horizontal"
      fallback="menu"
      label={label}
      hint={said?.hint ?? t`Your main chat, side chats and tabs`}
      // a touch is the gesture's on a phone; the web's click is the button's own
      onPressIn={native ? sidebar.pressIn : undefined}
      onPress={native ? sidebar.press : onPress}
      onPressOut={native ? sidebar.pressOut : undefined}
      haptic="select"
      raised={LIFTED}
    />
  );
  return (
    <View>
      {native ? <GestureDetector gesture={sidebar.tap}>{button}</GestureDetector> : button}
      {dot ? <View pointerEvents="none" style={[styles.dot, { backgroundColor: colors.accent.solid, borderColor: colors.bg.canvas }]} /> : null}
    </View>
  );
}

/** The website's button: this far from the page's start, beside the rail, and this far under the page's top, where a page's ▯ stands too. */
export const PILL_EDGE = 16;
export const PILL_TOP = 12;

/** What the website's button draws: the sidebar's own glyph where it shows the sidebar beside the page, three lines where it lists the chats over a page the chat stands beside. */
export type MenuPillShows = "sidebar" | "lines";

/**
 * The website's ≡ on the header's glass, a circle with one glyph and no words: the sidebar's glyph on Chat and Code (on Chat the same button, in the same
 * place, as the ▯ a page has: nav/ChatBesideToggle.web.tsx; Code's toolbar places its own, apps/code/CodeHeader.tsx), or three lines in the chat that stands
 * beside a page, where it lists the chats over that page. `words` is what
 * the sidebar holds here (Chats, Code's Sessions): what the button is called, never drawn. A dot when something new waits there.
 */
export function MenuPill({
  words,
  onPress,
  dot,
  needsYou,
  hint,
  shows = "sidebar",
}: {
  words: string;
  onPress: () => void;
  dot: boolean;
  needsYou: boolean;
  hint?: string | undefined;
  shows?: MenuPillShows | undefined;
}) {
  const { colors, elevation } = useTheme();
  const label = needsYou ? t`${words}, one needs your answer` : dot ? t`${words}, new reply` : words;
  // the glyph's rule stands at the layout's start, as the title row's does (nav/PageSteps.web.tsx)
  const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      testID="header-menu-pill"
      style={[styles.menuPill, LIFTED ? ({ boxShadow: elevation.pill } as object) : null]}
    >
      <Glass interactive flat style={styles.pillGlassFill} />
      <View>
        {shows === "sidebar" ? (
          <SidebarGlyph size={20} color={colors.text.secondary} rtl={rtl} />
        ) : (
          <SymbolView name={{ ios: "line.3.horizontal", android: "menu", web: "menu" }} size={20} tintColor={colors.text.secondary} />
        )}
        {dot ? <View pointerEvents="none" style={[styles.pillDot, { backgroundColor: colors.accent.solid, borderColor: colors.bg.canvas }]} /> : null}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  // the header's own circle, as the page's ▯ is: 44 across on its flat glass
  menuPill: { alignItems: "center", justifyContent: "center", width: layout.hit, height: layout.hit, borderRadius: radius.full, overflow: "hidden" },
  // the dot keeps its 6 pt inside a knockout ring (design/tokens.ts): 10 across, centred where the 9 with its 1.5 ring was
  pillDot: { position: "absolute", top: -3.5, end: -4.5, width: 10, height: 10, borderRadius: 5, borderWidth: knockout.dot },
  bar: { position: "absolute", top: 0, start: 0, end: 0 },
  center: { alignItems: "center", paddingBottom: BAR_FOOT },
  who: { alignItems: "center" },
  whoHit: { zIndex: 2 },
  bustGlass: { borderRadius: radius.full, overflow: "hidden" },
  name: { fontWeight: "600", textAlign: "center" },
  // the name's room alone (its padding is set inline, `pillPadV`): the words never move, whichever shape the glass has; its top tucks under the bust
  pillRoom: { alignItems: "center" },
  pillGlassRow: { position: "absolute", top: 0, left: 0, right: 0, alignItems: "center" },
  pillGlass: { borderRadius: radius.full, overflow: "hidden" },
  pillGlassFill: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, borderRadius: radius.full },
  // out of the flow: the status row hangs from the name's foot (the glass grows over it) instead of taking room in the header; `top` is the
  // name's measured foot (a percentage top and a zero-height wrapper both left it unmeasured or over the name on Android)
  statusRow: { position: "absolute", alignSelf: "center", alignItems: "center" },
  // the unseen twin's box: as wide as its words, never wider than the row; it sizes the glass
  statusBox: { maxWidth: "100%", alignItems: "center" },
  measure: { opacity: 0 },
  topFade: { position: "absolute", top: 0, left: 0, right: 0 },
  trailing: { position: "absolute", flexDirection: "row", gap: 8 },
  leading: { position: "absolute", flexDirection: "row", gap: 8 },
  dot: { position: "absolute", top: 1, end: 1, width: 11, height: 11, borderRadius: 6, borderWidth: knockout.dot },
  fade: { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
});
