/**
 * Your Sylo: Sylo's own page, a sheet that opens when you tap Sylo (the Chat header,
 * Today's chip). Five tabs:
 *
 *   ✕                                        ⚙        Close · Settings (Settings opens
 *                ( Sylo in its pod window ✎ )             from the Your Sylo header)
 *                         Sylo
 *                 ⁙ Awake in your pod                ← PodPulse, this page's one loop
 *   ( ▤ Journal ) ( 🏆 Achievements ) ( ▭ Computer ) ( ⟳ Routines ) ( 🧬 Customize )     ← the pill scrolls away with the page
 *
 *   Journal       what Sylo did, day by day, and the tasks under way
 *   Achievements  what you and Sylo have done together, collected (features/stickers)
 *   Computers     where you watch Sylo use the web, computer by computer, and take control
 *   Routines      everything it does at set times: each routine's state and next time, with pause, resume and stop
 *   Customize     your Sylo's look (the one place to choose it)
 *
 * - Memories live in Mepedia (the founder's call). Approvals and Your ways are not tabs: what your Sylo asked is in Chat, and the old links
 *   (`?section=approvals|ways|stickers|browser`) land on the tab that took their place (section.ts).
 * - The hedgehog is a still in its window (no clip: PodPulse is the loop here). The pencil on it, and the name, open Customize: the one
 *   place to change the name and the look. No "soul": a name, plainly.
 * - Rows leave the sheet for their thing, page or Chat.
 * - Nothing animates when it opens beyond the sheet's own rise; a tab switch is instant, the
 *   pill follows on `snap`. The pill sits in the page under the bust and scrolls away with it; it never pins
 *   (it has no title under it: the pill names the tab for a screen reader).
 *
 * Dev: /sylo?section=journal|achievements|computer|customize · &state=empty|some|all|new (Achievements: the pretend book,
 *   features/stickers/pretend.ts) · &sticker=<id> (opens with that sticker's sheet over the book) · &at= (the dev clock) · &y=<offset>
 *   (parks the page, for shots of what's below) · &autoplay=sections (each tab in turn, as taps on the pill)
 *   · &state=empty (a first day: the tabs' empty states) · &state=live|visited (Chat's browser open
 *   mid-errand: the Computer's sample window live; or closed: a visit "In Chat").
 */

import { t } from "@lingui/core/macro";
import type { ParamListBase } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { FadeIn, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { markFrame } from "@/core/perf/marks";
import { duration, layout, useLivingCalm, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { playScenario, seedExchange, useChat } from "@/features/chat/store";
import { useMepedia } from "@/features/mepedia/store";
import { isPretendState, loadDevStickers } from "@/features/stickers/build";
import { StickersTab } from "@/features/stickers/StickersTab";
import { useListMotion } from "@/features/things/motion";
import { useThings } from "@/features/things/store";
import { setDevClock } from "@/features/things/time";
import { useNow } from "@/features/things/useNow";
import { podLine } from "@/features/today/words";
import { PodPulse } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageColumn } from "@/nav/frame";
import { usePresence } from "@/presence";
import { characterOf } from "@/presence/looks";
import { GREETING } from "@/presence/media/names";
import { playCreatureOneShot } from "@/presence/media/oneshot";
import { RELEASE } from "@/release";
import { useAgentName, useOnboarding } from "@/state/onboarding";
import { GlassIconButton, PressableScale, Text } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { NoDocking } from "@/ui/side-panel";
import { useFontScale } from "../../ui/useFontScale";
import { ComputersTab } from "./ComputersTab";
import { CustomizeTab } from "./customize/CustomizeTab";
import { isNearEnd, reportNearEnd } from "./journal/nearEnd";
import { JournalTab } from "./journal/ui/JournalView";
import { stickerHref, useSyloPanel } from "./open";
import { PodHandover } from "./PodHandover";
import { SECTIONS, type SectionId, Segments, useSections } from "./Segments";
import { sectionAlias } from "./section";
import { afterRender, type SwitchGreeting } from "./switch-greeting";
import { edgeFade, edgeOpacity, PILL_BELOW, pastRest } from "./topEdge";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const parking = __DEV__ ? (require("@/mock/cards/browser") as typeof import("@/mock/cards/browser")) : undefined;

const POD = 112;
/** Room kept between the keyboard and a focused field's caret: the field's lower half, its buttons' row (10 + 50) and a breath. */
const KEYBOARD_CLEAR = 96;
/** The status line: PodPulse beside subheadline's 20 pt line (which grows with the text). */
const PULSE = 14;
const STATUS_LINE = 20;
/** The top buttons' row: 8 under the top, 44 tall, and a breath before the pill. */
const BUTTONS = 8 + 44 + 8;
/** The pill's height. The top edge's and the plate's numbers are in ./topEdge. */
const PILL = 48;
/** The room under the pill for a tab that doesn't open on a heading (the others' first heading carries its own 20). */
const BODY_GAP = 16;

export function YourSyloScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{
    section?: string;
    at?: string;
    y?: string;
    autoplay?: string;
    state?: string;
    sticker?: string;
  }>();
  const risen = useRisen();
  // the speed suite's mark: the frame that draws the sheet after the tap (core/perf/marks)
  useEffect(() => markFrame("sylo", "paint"), []);
  useState(() => setDevClock(params.at));
  // dev: a pretend sticker book (`state=empty|some|all|new`), loaded before the first render reads it
  const devState = params.state;
  useState(() => __DEV__ && isPretendState(devState) && loadDevStickers(devState));
  const firstState = useRef(devState);
  useEffect(() => {
    // a later `state` (the URL changed under a mounted page): load that one too
    if (__DEV__ && devState !== firstState.current && isPretendState(devState)) loadDevStickers(devState);
    firstState.current = devState;
  }, [devState]);
  // `openYourSylo({ section: "achievements", sticker })`: the sticker's sheet over the book, once
  const stickerAsked = params.sticker;
  useEffect(() => {
    if (stickerAsked) router.push(stickerHref(stickerAsked));
  }, [stickerAsked]);
  const [section, setSection] = useState<SectionId>(() => SECTIONS.find((s) => s.id === sectionAlias(params.section))?.id ?? SECTIONS[0]?.id ?? "journal");
  // Settings' Name and Avatar rows come back to this page with `section=customize`
  const asked = params.section;
  useEffect(() => {
    const to = SECTIONS.find((s) => s.id === sectionAlias(asked))?.id;
    if (to) setSection(to);
  }, [asked]);
  // dev: a pinned clock rebuilds the samples around it (as Today does), so times agree; `state=empty`
  // is a first day (nothing done, asked or visited yet)
  useEffect(() => {
    if (!__DEV__) return;
    if (params.at || params.state === "empty") {
      useThings.getState().load(params.state === "empty" ? "empty" : "default");
      useMepedia.getState().load("default");
    }
    // `state=live`: Chat's browser is open mid-errand (parking, a date just chosen), so the Computer's
    // sample window shows it live with Watch; `state=visited`: that errand finished, an earlier visit "In Chat"
    if (parking && (params.state === "live" || params.state === "visited")) {
      const s = parking.parkingScenario();
      if (params.state === "live") {
        useChat.setState((c) => ({ items: [...c.items, { kind: "user", id: "dev-live", text: parking.PARKING_PROMPT, at: Date.now() - 60_000 }] }));
        playScenario(s, { seek: parking.actionAt(s, t`Chose “Fri, Oct 9”`) + 900, freeze: true });
      } else seedExchange(s);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <YourSylo
      variant="page"
      section={section}
      onSection={setSection}
      dev={
        __DEV__
          ? {
              y: params.y,
              walk: params.autoplay === "sections",
            }
          : undefined
      }
      onClose={() => (router.canDismiss() ? router.dismiss() : router.replace("/chat"))}
      risen={risen}
    />
  );
}

export type YourSyloProps = {
  /** `page`: the sheet (Close and Settings up top, the safe area). `panel`: the web's right sidebar (an X only; the page around it keeps the safe area). */
  variant: "page" | "panel";
  section: SectionId;
  onSection: (id: SectionId) => void;
  /** Dev (the page's params): `y` parks the page, `walk` taps each tab. */
  dev?: { y?: string; walk?: boolean };
  onClose: () => void;
  /** False while the sheet is still rising: the tabs wait for it (the panel is there already, and draws them at once). */
  risen?: boolean;
};

/** The last avatar-tap open this app session has greeted (the sheet mounts after the tap, the panel is already mounted: both read it). */
let greeted = 0;
/** The sheet's tabs wait for its rise (about 400 ms): the page, its creature and its pill are all the first frame has to draw. */
const BODY_GIVE_UP = 600;

/**
 * Opened from the avatar, the creature greets once, right away, and then goes on into its state's clip: not on a tab switch or a
 * re-render, not under Reduce Motion, not while the web panel is only warmed. The sheet's creature greets as it mounts (its first clip, so
 * the greeting is what the rise shows: `greet` on the presence); the web's panel is mounted already, and asks the one on screen. Needs
 * you, guard and covering are never greeted over.
 */
function useGreeting(variant: YourSyloProps["variant"], reduced: boolean): boolean {
  const asked = useSyloPanel((s) => s.greet);
  const [atMount] = useState(() => variant === "page" && !reduced && asked > greeted);
  useEffect(() => {
    if (atMount) greeted = asked;
  }, [atMount, asked]);
  useEffect(() => {
    if (variant !== "panel" || reduced || asked <= greeted) return;
    greeted = asked;
    playCreatureOneShot(GREETING);
  }, [variant, asked, reduced]);
  return atMount;
}

/**
 * Choosing another look in Customize: the new character's presence is mounted afresh (PodHandover keeps the old one up until it is drawn) and greets as it appears,
 * then goes on into its state's clip (its idle, or working). Not on the first look the page opens with (the avatar tap above greets
 * that one), and not under Reduce Motion, which shows stills.
 */
function useCharacterGreeting(reduced: boolean): { character: string; switched: boolean } {
  const character = useOnboarding((s) => characterOf(s));
  const [state, setState] = useState<SwitchGreeting>(() => ({ seen: character, switched: false }));
  // while rendering, so the presence keyed by the new character mounts already asked to greet
  const next = afterRender(state, character, reduced);
  if (next !== state) setState(next);
  return { character, switched: next.switched };
}

/** True once the sheet's rise is over (or has taken too long): the tabs draw then, not in the frame that opens the page. */
function useRisen(): boolean {
  const [risen, setRisen] = useState(false);
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  useEffect(() => {
    if (risen) return;
    const done = () => setRisen(true);
    const t = setTimeout(done, BODY_GIVE_UP);
    const off = navigation.addListener("transitionEnd", done);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [risen, navigation]);
  return risen;
}

/**
 * Sylo's page itself, for both presentations: the sheet (YourSyloScreen) and the web's right
 * sidebar (SyloPanel.web.tsx: an X at its top right, the avatar large with the
 * pencil badge, the name, the status line with its dot, the segmented icons, then the tab).
 */
export function YourSylo(props: YourSyloProps) {
  // the page is on the right edge (the panel) or its own sheet: what opens in it from a row (a fact) is a card over it, not a second panel
  return (
    <NoDocking>
      <YourSyloPage {...props} />
    </NoDocking>
  );
}

function YourSyloPage({ variant, section: asked, onSection: choose, dev, onClose, risen = true }: YourSyloProps) {
  useLanguageUpdates();
  // the greeting is a sign of life: only the person's Reduced holds it, not the device's Reduce Motion
  const reduced = useLivingCalm();
  const motion = useListMotion();
  const greet = useGreeting(variant, reduced);
  const look = useCharacterGreeting(reduced);
  const onSection = choose;
  // the tabs shown now: Achievements waits for the book to arrive
  const sections = useSections();
  // a tab this build doesn't have, or not yet (the panel opens on the Journal at first), shows the first it has
  const section = sections.some((s) => s.id === asked) ? asked : (sections[0]?.id ?? asked);
  const { colors, sky } = useTheme();
  const page = variant === "page";
  // on a wide web window the sheet's page reads in the app's one page column (centred, as every tab's page is); the panel is its own narrow column
  const wide = usePageColumn();
  const column = [styles.column, page ? wide : null];
  const safe = useSafeAreaInsets();
  // the panel sits beside the page, under no status bar and over no home indicator
  const insets = page ? safe : NO_INSETS;
  const { height: windowHeight } = useWindowDimensions();
  const fontScale = useFontScale();
  const now = useNow();
  const name = useAgentName();
  const pod = usePresence((s) => s.snapshot.podState);
  const offline = usePresence((s) => s.snapshot.isOffline);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const devScroll = useDevScroll(dev?.y, scrollRef);
  // the top edge comes in as the page leaves its rest (UI thread; nothing re-renders per frame)
  const scrollY = useSharedValue(0);
  // the end of the page within a screen: told once as it comes (the Journal asks for its next seven days), again after it has gone
  const endNear = useSharedValue(false);
  // whether the page has left its rest: the top scrims are in the tree only then, so a resting page can never be covered by one
  const away = useSharedValue(false);
  const [scrolled, setScrolled] = useState(false);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.set(e.contentOffset.y);
    const left = pastRest(e.contentOffset.y);
    if (left !== away.get()) {
      away.set(left);
      scheduleOnRN(setScrolled, left);
    }
    const near = isNearEnd(e.contentOffset.y, e.layoutMeasurement.height, e.contentSize.height);
    if (near !== endNear.get()) {
      endNear.set(near);
      if (near) scheduleOnRN(reportNearEnd);
    }
  });
  const edgeIn = useAnimatedStyle(() => ({ opacity: edgeOpacity(scrollY.get()) }));
  const edge = edgeFade(insets.top);
  // on the sky or a picture the grouped ground is clear: the fade is then the sky or the picture itself (ui/EdgeFade with no colour), or it drew nothing
  const grouped = sky ? undefined : colors.bg.grouped;

  // The pill: it holds its place in the page (a slot of its own height), is drawn over the page at that place and scrolls away with it; it never pins.
  const pinTop = (page ? insets.top + 8 : 12) + BUTTONS - 8;
  const columnY = useRef(0);
  const flowY = useRef(0);
  const slotY = useSharedValue(-1);
  const placeSlot = () => slotY.set(columnY.current + flowY.current);
  const pillAt = useAnimatedStyle(() => {
    const at = slotY.get();
    return { opacity: at < 0 ? 0 : 1, transform: [{ translateY: at - scrollY.get() }] };
  });
  // the pencil and the name: Customize, with the pill brought up to the pin when it sits below the fold (large text, a short window)
  const customize = () => {
    onSection("customize");
    const at = slotY.get();
    if (at + PILL + PILL_BELOW > windowHeight - insets.bottom) scrollRef.current?.scrollTo({ y: Math.max(0, at - pinTop), animated: !reduced });
  };
  const many = sections.length > 1;

  return (
    // the grouped ground (grouped lists: Settings and Your Sylo), so cards read on it
    <View style={[styles.fill, { backgroundColor: colors.bg.grouped }]}>
      {/* the pill, first in the tree (reading and tab order: the pill leads its page), drawn over the page */}
      {many ? (
        <Animated.View pointerEvents="box-none" style={[styles.pillLayer, page ? styles.contentGutter : styles.panelGutter, pillAt]}>
          <View style={column}>
            <Segments value={section} onChange={onSection} walk={!!dev?.walk} />
          </View>
        </Animated.View>
      ) : null}

      <KeyboardAwareScrollView
        ref={scrollRef as never}
        {...devScroll}
        onScroll={onScroll}
        bottomOffset={KEYBOARD_CLEAR}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[page ? styles.content : styles.contentPanel, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }]}
      >
        <View style={column} onLayout={(e) => ((columnY.current = e.nativeEvent.layout.y), placeSlot())}>
          <View style={styles.identity}>
            <View>
              {/* greets on open and when Customize picks another look, then blends into its state's clip */}
              <PodHandover character={look.character} greet={greet || look.switched} size={POD} />
              <GlassIconButton symbol="pencil" fallback="edit" label={t`Customize`} size={36} onPress={customize} style={styles.pencil} />
            </View>
            {/* the name opens Customize too: it's what the pencil changes */}
            <PressableScale
              onPress={customize}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={name}
              accessibilityHint={t`Opens Customize`}
              style={styles.name}
            >
              <Text variant="title.1" accessibilityRole="header">
                {name}
              </Text>
            </PressableScale>
            <View style={styles.status} accessible accessibilityLabel={podLine({ podState: pod, isOffline: offline })}>
              {/* on the first line's middle: at the largest sizes the words wrap and the glyph stays beside "Awake" */}
              <View style={{ marginTop: (STATUS_LINE * fontScale - PULSE) / 2 }}>
                <PodPulse size={PULSE} color={colors.text.secondary} />
              </View>
              <Text variant="subheadline" color="secondary" style={styles.statusText}>
                {podLine({ podState: pod, isOffline: offline })}
              </Text>
            </View>
          </View>

          <Animated.View onLayout={(e) => ((flowY.current = e.nativeEvent.layout.y), placeSlot())} layout={motion.settle}>
            {/* the pill's place in the page: one tab needs no way to switch, so it has none */}
            {many ? <View style={styles.slot} /> : null}

            {/* only a tab this build has (release.ts): `section` defaults to the Journal, so each is checked. The sheet draws them once it has
                risen: a tab's first draw took the better part of a second on a phone, and the page did not open until it was done */}
            {risen ? (
              <Animated.View entering={page ? FadeIn.duration(duration.quick) : undefined}>
                {section === "journal" ? (
                  <View style={styles.bodyGap}>
                    <JournalTab now={now} />
                  </View>
                ) : null}
                {RELEASE.yourSylo.stickers && section === "achievements" ? (
                  <View style={styles.bodyGap}>
                    <StickersTab gutter={page ? layout.gutter.compact : layout.gutter.medium} />
                  </View>
                ) : null}
                {RELEASE.yourSylo.computer && section === "computer" ? <ComputersTab now={now} /> : null}
                {RELEASE.yourSylo.customize && section === "customize" ? <CustomizeTab /> : null}
              </Animated.View>
            ) : null}
          </Animated.View>
        </View>
      </KeyboardAwareScrollView>

      {/* the top edge (as every tab's page top, nav/TabTitle ScrollEdge): once the page scrolls, the ground comes in under the status bar and
          the top buttons, translucent and fading out, so text dissolves there instead of being sliced flat under the clock or running into
          the buttons. Nothing at rest, and not in the tree then: the avatar is never covered (./topEdge). A still gradient of the ground:
          content is never glass. */}
      {scrolled ? (
        <Animated.View pointerEvents="none" style={[styles.edge, { height: edge.height }, edgeIn]}>
          <EdgeFade color={grouped} strip={edge.strip} height={edge.height} style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : null}

      {/* the top buttons stay put while the page scrolls (chrome: glass is allowed). The
          sheet: Close and Settings. The web’s sidebar: an X at its top right (Settings lives in the
          web sidebar’s ≡ menu, the founder’s point 14) */}
      {page ? (
        <View pointerEvents="box-none" style={[styles.topPage, { top: insets.top + 8 }]}>
          <View pointerEvents="box-none" style={[styles.topRow, wide]}>
            <GlassIconButton symbol="xmark" fallback="close" label={t`Close`} onPress={onClose} />
            <GlassIconButton symbol="gearshape" fallback="settings" label={t`Settings`} onPress={() => router.push("/settings")} />
          </View>
        </View>
      ) : (
        <View pointerEvents="box-none" style={[styles.top, styles.topPanel]}>
          <GlassIconButton symbol="xmark" fallback="close" label={t`Close`} hint={t`Closes ${name}’s page`} onPress={onClose} />
        </View>
      )}
    </View>
  );
}

const NO_INSETS = { top: 0, bottom: 0, left: 0, right: 0 } as const;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact },
  // the web's sidebar: a 24 gutter in its 400 (medium), so its column is the phone's
  contentPanel: { paddingHorizontal: layout.gutter.medium },
  contentGutter: { paddingHorizontal: layout.gutter.compact },
  panelGutter: { paddingHorizontal: layout.gutter.medium },
  column: { width: "100%", alignSelf: "center" },
  identity: { alignItems: "center", paddingTop: 8, paddingBottom: 20 },
  pencil: { position: "absolute", right: -6, bottom: -2 },
  name: { marginTop: 14 },
  status: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 4 },
  statusText: { flexShrink: 1 },
  slot: { height: PILL },
  bodyGap: { paddingTop: BODY_GAP },
  // over the page, under the top edge and the buttons (the pill is first in the tree for reading order, so it takes its layer from zIndex)
  pillLayer: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 1 },
  top: { position: "absolute", left: layout.gutter.compact, right: layout.gutter.compact, flexDirection: "row", justifyContent: "space-between", zIndex: 3 },
  // the sheet's buttons: a row across the page, held to the page column on a wide window
  topPage: { position: "absolute", left: 0, right: 0, paddingHorizontal: layout.gutter.compact, zIndex: 3 },
  topRow: { flexDirection: "row", justifyContent: "space-between" },
  // the X alone, at the top right, as far from the edges as the pencil sits from the avatar's
  topPanel: { top: 12, left: "auto", right: 12, justifyContent: "flex-end" },
  // over the pill and the page, under the top buttons: the tabs scroll away under it, never over it
  edge: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 2 },
});
