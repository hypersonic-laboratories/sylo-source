/**
 * The sidebar's body: who you're talking to, where you can go, and your side chats. The phone's sidebar
 * (Sidebar.tsx, under the app) and the desktop window's (SideDrawer.web.tsx, beside the page) both show it.
 *
 *   ┌───────────────────────────────┐
 *   │ Sylo                      ◧   │   your Sylo's name · Hide sidebar (the desktop window's only)
 *   │  ◌ Main chat                  │   a wide window's only: the main chat's own row (./rows.ts), fixed above the scroller, the filled one while it is on screen
 *   │ ───────────────────────────── │
 *   │ APPS                          │   the phone's only (./AppsList.tsx): Main chat first, the bottom bar's apps, a hairline, the others, the Hub,
 *   │  ◌ Main chat · ◌ Ideas · …    │   Create an app. A long press lifts a row to reorder it, onto or off the bar. Beside the page the rail holds
 *   │                               │   the apps (nav/sylonav/Rail.web.tsx), and the sidebar starts with the side chats
 *   │ ───────────────────────────── │
 *   │ PEOPLE                     ›  │   the latest chats with people where this device has chats (features/people-chats/SidebarPeople): a phone, and the
 *   │  (SL) Sam Lee            Wed  │   desktop window behind its own switch; › is the Chats page. In the window a chat opens in Chat's main column
 *   │ SIDE CHATS                 ▤  │   the archive icon swaps the list for the archived chats, under "Archived" (when there are some); tapped again, back
 *   │  Plan the Lisbon weekend      │   side chats: pinned first, then the newest. Press and hold: the row lifts and its menu opens (rename, pin, archive, delete)
 *   │                               │
 *   │ ▭ This Mac              Ready │   the desktop window's only: Computer use on this Mac (features/hands/ThisMac)
 *   │ (⚙) ( ⌕ Search            ) (✎)│   Settings · search everything · a new side chat: three controls of one height (a phone; beside the rail,
 *                                           Search alone at the composer's height: Settings is the rail's menu)
 *   └───────────────────────────────┘
 *
 * The search field opens the app's one search (features/search), over everything. On the web a row's
 * menu also opens on a right-click, and from its ⋯ (on hover, or with the keyboard's focus on the row).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ComponentRef, memo, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Platform, ScrollView, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { markStart } from "@/core/perf/marks";
import { layout, radius, useTheme } from "@/design";
import { appLabel } from "@/features/apps/label";
import { useAskThreads } from "@/features/chat/approval/source";
import { useGhostOpen } from "@/features/chat/ghost/lifetime";
import { ThisMacRow } from "@/features/hands/ThisMac";
import { usePane } from "@/features/people-chats/desk-pane";
import { SidebarPeople } from "@/features/people-chats/SidebarPeople";
import { useListMotion } from "@/features/things/motion";
import { useRowHeld } from "@/features/things/row-held";
import { useLanguageUpdates } from "@/i18n/Provider";
import { keepsOwnSidebar, useAppSidebar } from "@/nav/app-sidebar";
import { prefetchSettings } from "@/nav/sheet-prefetch";
import { ariaKeys, SHORTCUTS } from "@/nav/shortcuts";
import { AppGlyph } from "@/nav/sylonav/AppGlyph";
import { sidebarListsApps } from "@/nav/sylonav/desk";
import { useTitleRow } from "@/nav/title-row";
import { useAgentName } from "@/presence";
import { useLook } from "@/state/look";
import { GlassIconButton, PressableScale, Text } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import { SidebarGlyph } from "@/ui/SidebarGlyph";
import { titleWords } from "../../fx/plain-title";
import { AppsList, goTab } from "./AppsList";
import { useTabWhileShown } from "./follow-tab";
import type { RowFrame } from "./menu-place";
import { NewSideChatPlus } from "./NewSideChatPlus";
import { BusyNote, ChatRow, composeChat, openChat, RAISED_H, SearchLauncher, SectionLabel, useBusy } from "./parts";
import { type ChatListRow, chatListRows } from "./rows";
import { ScrollContent, setScrollWindow, WINDOW_FROM, WindowedRows } from "./scroll-window";
import { type SideChat, useSideChats } from "./store";
import { ThreadMenu } from "./ThreadMenu";
import { titleShown } from "./title";
import { toggleSidebar } from "./toggle";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

type SidebarBodyProps = {
  open: boolean;
  /** Beside the page (the desktop window), not under the app (the phone). */
  docked?: boolean;
  /** Puts the sidebar away: the header shows a button for it (the desktop window, where something on screen brings it back). */
  onHide?: () => void;
};

/** Settings opens over the sidebar; the sidebar is put away this long after, once the sheet has covered it (ms). */
const SETTINGS_CLOSE_MS = 400;

export function SidebarBody({ open, docked = false, onHide }: SidebarBodyProps) {
  useLanguageUpdates();
  const { colors, frame } = useTheme();
  const shortcuts = useLook((s) => s.keyboardShortcuts);
  const _insets = useSafeAreaInsets();
  const name = useAgentName();
  const tab = useTabWhileShown(open || docked);
  // inside an app that keeps its own list (Remote: your coding sessions) the sidebar shows that, in place of the side chats
  const appSide = useAppSidebar(tab);
  const current = useSideChats((s) => s.current);
  // a chat where an approval card waits carries the dot too, until it's answered
  const asks = useAskThreads();
  const threads = useSideChats((s) => s.threads);
  const archiveOpen = useSideChats((s) => s.showArchived);
  const isBusy = useBusy();
  const motion = useListMotion();
  const rowHeld = useRowHeld((s) => s.held);
  const reflow = motion.settle;
  const nameRef = useRef<View>(null);
  const [bodyH, setBodyH] = useState(0);
  const [footTop, setFootTop] = useState(0);
  const [menu, setMenu] = useState<{ id: string; row: RowFrame } | null>(null);
  // rows scrolling under the hairline above them or toward the footer below fade into the sidebar's ground, as content does under the app's headers
  const [under, setUnder] = useState({ top: false, bottom: false });
  const scrolled = useRef({ y: 0, h: 0, content: 0 });
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const content = useRef<View>(null);
  // a long list draws only the rows near the view, and finds where it starts in this content (./scroll-window.tsx)
  const inContent = useMemo(() => ({ ref: content, pad: docked ? RING : 0 }), [docked]);
  const readEdges = () => {
    const { y, h, content } = scrolled.current;
    setScrollWindow(y, h);
    const next = { top: y > 1, bottom: content - (y + h) > 1 };
    setUnder((was) => (was.top === next.top && was.bottom === next.bottom ? was : next));
  };
  // the web's panel and the desktop's sidebar stand on the surface (see-through over a person's picture, as they chose: the theme's `frame`), the
  // phone's card on the page's canvas
  const ground = Platform.OS === "web" ? frame : colors.bg.canvas;
  const mainUnread = useSideChats((s) => s.mainUnread);
  // the one list every platform draws: the main chat first, then the side chats (./rows.ts)
  const archivedCount = threads.filter((t) => t.archived).length;
  // the archive's list stands in for the side chats, so it was easy to miss below a long list; unarchiving the last one comes back out of it
  const showArchived = archiveOpen && archivedCount > 0;
  const ghost = useGhostOpen();
  // the desktop window: a chat with a person open in Chat's main column (features/people-chats/desk-pane.ts) stands over your Sylo's chat, so neither the
  // main chat nor a side chat is the chat on screen; the People row of the one open is lit instead
  const isPaneUp = usePane((s) => s.shown !== null);
  const rows = useMemo(
    () => chatListRows({ threads, current, tab: isPaneUp ? null : tab, mainUnread, showArchived, ghost }),
    [threads, current, tab, isPaneUp, mainUnread, showArchived, ghost],
  );
  // the other list starts from its top: the scroller kept the offset of the one it replaced
  useEffect(() => {
    scroller.current?.scrollTo({ y: 0, animated: false });
  }, [showArchived]);
  const menuThread = menu ? (threads.find((t) => t.id === menu.id) ?? null) : null;

  // VoiceOver and TalkBack start inside the phone's sidebar: ≡, where focus was, is hidden with the app's card. Beside the page, focus stays
  useEffect(() => {
    // the web's panel is a dialog that takes focus itself; react-native-web has no such event
    if (Platform.OS !== "web" && open && !docked && nameRef.current) AccessibilityInfo.sendAccessibilityEvent(nameRef.current, "focus");
  }, [open, docked]);

  const close = () => useSideChats.getState().setDrawer(false);
  // an app that lists its own things (Remote's sessions) has the sidebar to itself: no apps list, and no icon to manage them
  // (and while the app's slot has not arrived yet, a cold start straight into it: a quiet empty section, never the apps list and the side chats for a few frames)
  const waiting = !appSide && keepsOwnSidebar(tab);
  const own = appSide?.ownList === true || waiting;
  const listsApps = sidebarListsApps(docked);
  const titleRow = useTitleRow();
  // a phone lists Main chat as the first of its apps (./AppsList.tsx): its own row above the scroller is a wide window's, and an app's own list's
  const mainInApps = listsApps && !own;

  // the main chat: one row, fixed above the scroller, so it is on screen however many side chats there are (and when there are none)
  const mainChat = (r: Extract<ChatListRow, { kind: "main" }>) => (
    <ChatRow
      key="main"
      variant="row"
      label={appLabel("chat")}
      icon={<AppGlyph id="chat" selected={r.selected} size={24} />}
      selected={r.selected}
      unread={r.unread}
      needsYou={asks(null)}
      disabled={isBusy && current !== null}
      testID="sidebar-main-chat"
      hint={t`Your main conversation`}
      onPress={() => openChat(null)}
    />
  );

  // a side chat that moves (pinned, a reply landing), leaves (archived, deleted) or arrives travels there, as a thing changing group
  const row = (r: Extract<ChatListRow, { kind: "side" }>) => (
    <Animated.View key={r.id} layout={reflow} entering={motion.enter} exiting={motion.exit}>
      <ChatRow
        label={titleWords(titleShown(r.thread.title))}
        selected={r.selected}
        unread={r.thread.unread}
        needsYou={asks(r.id)}
        pinned={r.thread.pinned}
        disabled={isBusy}
        menuOpen={menu?.id === r.id}
        onPress={() => openChat(r.id)}
        onLongPress={(frame) => setMenu({ id: r.id, row: frame })}
        hint={t`Press and hold for options`}
      />
    </Animated.View>
  );
  // beside the rail the foot's controls stand at the composer's height (layout.hit), a touch slimmer than a phone's 48
  const footH = docked ? layout.hit : RAISED_H;
  const settings = (
    <GlassIconButton
      symbol="gearshape"
      fallback="settings"
      label={appSide?.settings ? appSide.settings.label : t`Settings`}
      size={footH}
      iconSize={ICON}
      raised
      // Search's own ground beside it (SearchLauncher): over a picture or the sky, bare Liquid Glass let the picture through
      ground={colors.bg.surfaceRaised}
      onPressIn={prefetchSettings}
      onPress={() => {
        // an app with settings of its own (Remote's) opens those; the app's are a row away in them
        if (appSide?.settings) {
          appSide.settings.run();
          return;
        }
        // Settings goes first: closing the sidebar re-renders its list, which queued ahead of Settings' first paint; it closes under the sheet
        markStart("settings");
        router.push("/settings");
        setTimeout(close, SETTINGS_CLOSE_MS);
      }}
    />
  );
  // beside the rail the app's Settings is the rail's menu; an app's own settings (Remote's) keep their button
  const gear = docked && !appSide?.settings ? null : settings;
  const mainRow = rows[0];
  // an app's own name at the top (nav/app-sidebar.ts `title`): its + stands beside it, and the foot keeps Search and Settings
  const ownTitle = appSide?.title;
  // the list on show is the only one drawn (chatListRows), so a long one is windowed whole; a short one keeps its rows' moves
  const sideRows = useMemo(() => rows.filter((r): r is Extract<ChatListRow, { kind: "side" }> => r.kind === "side"), [rows]);
  const windowed = sideRows.length >= WINDOW_FROM;

  return (
    <View style={styles.fill}>
      <View style={styles.header}>
        <PressableScale
          ref={nameRef}
          onPress={() => (ownTitle ? undefined : goTab("chat", close))}
          accessibilityRole={ownTitle ? "header" : "button"}
          accessibilityLabel={ownTitle ?? t`${name}, main chat`}
          style={styles.who}
        >
          <Text variant="title.large" numberOfLines={1} style={[styles.name, { color: colors.text.primary }]} maxFontSizeMultiplier={1.3}>
            {ownTitle ?? name}
          </Text>
        </PressableScale>
        <View style={styles.headerEnd}>
          {/* an app with a name of its own at the top (Code: "Sylo Code") starts its own thing from a + beside that name, not from a row under it.
              The Code rig taps it by its test id (tools/dev-qa/code-host.ts): it has no word to press by */}
          {appSide && ownTitle ? (
            <PressableScale
              onPress={() => {
                close();
                appSide.add.run();
              }}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={appSide.add.label}
              accessibilityHint={appSide.add.hint}
              testID="sidebar-app-new"
              hitSlop={4}
              style={styles.hide}
            >
              <SymbolView name={sym("plus", "add")} size={20} tintColor={colors.text.primary} />
            </PressableScale>
          ) : null}
          {/* beside the rail (a wide window) the sidebar puts itself away here, where Manage apps was: the rail sorts and hides apps by dragging and its
              menu. The Mac window's title row holds the sidebar's own button, so the sidebar draws none there */}
          {docked && !onHide && !titleRow ? (
            <PressableScale
              onPress={toggleSidebar}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={t`Hide sidebar`}
              testID="sidebar-collapse"
              style={styles.hide}
              {...({ "aria-keyshortcuts": shortcuts ? ariaKeys(SHORTCUTS.sidebar.key) : undefined } as object)}
            >
              <SidebarGlyph size={20} color={colors.text.secondary} />
            </PressableScale>
          ) : null}
          {onHide ? (
            <PressableScale
              onPress={onHide}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={t`Hide sidebar`}
              style={styles.hide}
              {...({ "aria-keyshortcuts": shortcuts ? ariaKeys(SHORTCUTS.sidebar.key) : undefined } as object)}
            >
              <SidebarGlyph size={20} color={colors.text.secondary} />
            </PressableScale>
          ) : null}
        </View>
      </View>

      {/* the main chat never scrolls away: its own row and a hairline, above the one scroller */}
      {/* an app with a name of its own at the top (Code: "Sylo Code") has no main chat's row: its + is beside its name, in the header above */}
      {appSide && ownTitle ? null : mainRow?.kind === "main" && !mainInApps ? (
        <View style={styles.pinned} collapsable={false}>
          {mainChat(mainRow)}
          <View style={[styles.pinnedRule, { backgroundColor: colors.separator }]} />
        </View>
      ) : null}

      <View style={styles.fill} onLayout={(e) => setBodyH(e.nativeEvent.layout.height)}>
        <View style={styles.fill}>
          <ScrollView
            ref={scroller}
            // a held app row moves under the finger: the list holds still meanwhile, or it scrolls under the drag (features/things/Reorder.tsx)
            scrollEnabled={!rowHeld}
            // room at the sides the scroller doesn't clip: the desktop's for a focus ring; a phone's for a held app row, which grows 6% as it
            // lifts (features/things/Reorder.tsx FLOAT_SCALE), so its sides were cut flat at the scroller's edge
            style={[styles.fill, docked ? styles.ringRoom : styles.liftRoom]}
            contentContainerStyle={[styles.list, docked ? styles.ringPad : styles.liftPad]}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            scrollEventThrottle={32}
            onScroll={(e) => {
              scrolled.current.y = e.nativeEvent.contentOffset.y;
              readEdges();
            }}
            onLayout={(e) => {
              scrolled.current.h = e.nativeEvent.layout.height;
              readEdges();
            }}
            onContentSizeChange={(_w, h) => {
              scrolled.current.content = h;
              readEdges();
            }}
          >
            {
              // the list is simply there when the sidebar opens; only changes to it move.
              // One view under the config: given several children, it skips each one's own exit, a deleted row's included
              <LayoutAnimationConfig skipEntering skipExiting>
                <ScrollContent.Provider value={inContent}>
                  <View ref={content} collapsable={false} {...({ dataSet: { sideChats: "" } } as object)}>
                    {mainInApps ? (
                      <>
                        <AppsList
                          tab={tab}
                          close={close}
                          main={{
                            selected: mainRow?.kind === "main" && mainRow.selected,
                            unread: mainRow?.kind === "main" && mainRow.unread,
                            needsYou: asks(null),
                            disabled: isBusy && current !== null,
                          }}
                        />
                        <View style={[styles.rule, { backgroundColor: colors.separator }]} />
                      </>
                    ) : null}
                    {appSide ? (
                      <appSide.Section />
                    ) : waiting ? (
                      <View testID="sidebar-own-pending" />
                    ) : (
                      <>
                        {/* the chats with people, where this device has them (a phone; the desktop window behind its switch): none, and nothing is drawn */}
                        <SidebarPeople open={open} docked={docked} />
                        <SectionLabel
                          trailing={
                            <>
                              {/* beside the rail: "+" shows over the side chats and starts one (the footer keeps Search and Settings alone) */}
                              {docked && !showArchived ? <NewSideChatPlus onPress={composeChat} /> : null}
                              {archivedCount ? (
                                <PressableScale
                                  onPress={() => useSideChats.getState().setShowArchived(!showArchived)}
                                  pressScale="pressSmall"
                                  accessibilityRole="button"
                                  accessibilityState={{ expanded: showArchived }}
                                  accessibilityLabel={t`Archived chats, ${archivedCount}`}
                                  testID="sidebar-archive"
                                  style={styles.archiveToggle}
                                >
                                  <SymbolView
                                    name={sym(showArchived ? "archivebox.fill" : "archivebox", "archive")}
                                    size={17}
                                    weight="medium"
                                    tintColor={showArchived ? colors.accent.text : colors.text.secondary}
                                  />
                                </PressableScale>
                              ) : null}
                            </>
                          }
                        >
                          {showArchived ? t`Archived` : t`Side chats`}
                        </SectionLabel>
                        {/* the line comes and goes as a row does: it waits for what is under it to make room, so the two never draw over each other */}
                        {isBusy ? (
                          <Animated.View key="busy" layout={reflow} entering={motion.enter} exiting={motion.exit}>
                            <BusyNote />
                          </Animated.View>
                        ) : null}
                        {windowed ? (
                          <WindowedRows
                            count={sideRows.length}
                            keyOf={(i) => sideRows[i]?.id ?? String(i)}
                            draw={(i) => {
                              const r = sideRows[i];
                              return r ? (
                                <SideRow
                                  thread={r.thread}
                                  selected={r.selected}
                                  asked={asks(r.id)}
                                  disabled={isBusy}
                                  menuOpen={menu?.id === r.id}
                                  onMenu={setMenu}
                                />
                              ) : null;
                            }}
                          />
                        ) : sideRows.length ? (
                          sideRows.map(row)
                        ) : (
                          <Animated.View key="none" layout={reflow} entering={motion.enter} exiting={motion.exit}>
                            <Text variant="subheadline" style={[styles.empty, { color: colors.text.tertiary }]}>
                              <Trans>Side chats you start appear here.</Trans>
                            </Text>
                          </Animated.View>
                        )}
                      </>
                    )}
                  </View>
                </ScrollContent.Provider>
              </LayoutAnimationConfig>
            }
          </ScrollView>
          <EdgeFade edge="top" color={ground} shown={under.top} style={styles.fadeTop} />
          <EdgeFade edge="bottom" color={ground} shown={under.bottom} style={styles.fadeBottom} />
        </View>

        {docked ? <ThisMacRow /> : null}
        <View style={styles.footer} onLayout={(e) => setFootTop(e.nativeEvent.layout.y)}>
          {/* beside the rail (a wide window): Search alone, the composer's height, since Settings is the rail's menu for good (nav/sylonav/RailMenu.web.tsx);
              an app's own settings (Remote's) keep their button. A side chat starts from the "+" over Side chats. A phone keeps Settings, Search and compose */}
          {(docked && !appSide) || ownTitle ? (
            <>
              <SearchLauncher raised height={footH} {...(appSide?.search && tab ? { own: { app: tab, hint: appSide.search.hint } } : null)} />
              {gear}
            </>
          ) : (
            <>
              {gear}
              <SearchLauncher raised height={footH} {...(appSide?.search && tab ? { own: { app: tab, hint: appSide.search.hint } } : null)} />
              <GlassIconButton
                symbol="square.and.pencil"
                fallback="edit_square"
                label={appSide ? appSide.add.label : t`New side chat`}
                hint={appSide ? appSide.add.hint : t`Starts a side chat beside your main chat`}
                size={footH}
                iconSize={ICON}
                raised
                ground={colors.bg.surfaceRaised}
                onPress={
                  appSide
                    ? () => {
                        close();
                        appSide.add.run();
                      }
                    : composeChat
                }
              />
            </>
          )}
        </View>
        {/* an app's note that must be seen with the sidebar open (the phone's sidebar is under the app's card), above the footer where it was last measured */}
        {appSide?.Over ? <appSide.Over foot={Math.max(0, bodyH - footTop)} /> : null}
      </View>

      <ThreadMenu thread={menuThread} row={menu?.row ?? null} onClose={() => setMenu(null)} />
    </View>
  );
}

/** A side chat's row in a long list: nothing moves it, so it draws only when what it shows changes (a list of hundreds redraws a few). */
const SideRow = memo(function SideRow({
  thread,
  selected,
  asked,
  disabled,
  menuOpen,
  onMenu,
}: {
  thread: SideChat;
  selected: boolean;
  asked: boolean;
  disabled: boolean;
  menuOpen: boolean;
  onMenu: (menu: { id: string; row: RowFrame }) => void;
}) {
  useLanguageUpdates();
  return (
    <ChatRow
      label={titleWords(titleShown(thread.title))}
      selected={selected}
      unread={thread.unread}
      needsYou={asked}
      pinned={thread.pinned}
      disabled={disabled}
      menuOpen={menuOpen}
      onPress={() => openChat(thread.id)}
      onLongPress={(frame) => onMenu({ id: thread.id, row: frame })}
      hint={t`Press and hold for options`}
    />
  );
});

/** Settings' and compose's symbols, sized to their 48 pt circles. */
const ICON = 21;
/** A row's keyboard focus ring reaches 5 past its face (3, 2 off the edge): the list's scroller would cut it off at its edges. */
const RING = 6;
/** A held app row's growth past its sides on a phone (6% of a sidebar about 300 pt wide, 9 pt a side), with a breath for its shadow. */
const LIFT_ROOM = 14;
/** How tall the fade is where rows scroll under the hairline or toward the footer. */
const FADE = 18;

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingStart: 12, paddingBottom: 12, gap: 12 },
  who: { flexShrink: 1 },
  headerEnd: { flexDirection: "row", alignItems: "center", gap: 4 },
  hide: { width: 36, height: 36, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  name: { flexShrink: 1, fontWeight: "700" },
  fill: { flex: 1 },
  list: { paddingBottom: 16 },
  // beside the page, where a keyboard walks the rows: the scroller reaches out by the ring and pads back in, so the rows stay where they were
  ringRoom: { marginHorizontal: -RING, marginTop: -RING },
  ringPad: { paddingHorizontal: RING, paddingTop: RING },
  liftRoom: { marginHorizontal: -LIFT_ROOM },
  liftPad: { paddingHorizontal: LIFT_ROOM },
  rule: { height: StyleSheet.hairlineWidth, marginHorizontal: 12, marginTop: 12 },
  fadeTop: { position: "absolute", top: 0, left: 0, right: 0, height: FADE },
  fadeBottom: { position: "absolute", bottom: 0, left: 0, right: 0, height: FADE },
  pinned: { paddingBottom: 2 },
  pinnedRule: { height: StyleSheet.hairlineWidth, marginHorizontal: 12, marginVertical: 10 },
  empty: { paddingHorizontal: 12, paddingVertical: 8 },
  archiveToggle: { width: 36, height: 36, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  footer: { flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 8 },
});
