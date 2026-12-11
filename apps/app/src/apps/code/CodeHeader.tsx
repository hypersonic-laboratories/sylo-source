/**
 * A coding session's header, and the new-session header: their own, not the main chat's. No bust, no sliders and no ⋯: ≡ for the app's sidebar (not while it
 * is docked beside the page), the name on a glass pill over the line that says where it runs and how it stands, and at the end the Background tasks circle, as RS has it.
 *
 *   ┌────────────────────────────────────────┐
 *   │ (≡)     ┌ Fix the sync bug ┐            │
 *   │         └ Codex on MacBook · Needs you ┘│
 *   └────────────────────────────────────────┘
 *
 * A wide window (the web and the desktop window, beside the rail) draws it as a coding toolbar instead: one solid bar across the page with a hairline under it.
 * Back, Forward and the sidebar's button (nav/PageSteps.web.tsx, whether the sidebar is open or put away; the rail leaves its own ☰ out, nav/page-steps.ts), then
 * the name with ⌄ (the session's options) and the quiet line after it; at the end the page's actions: Background tasks (the right panel, its width the person's)
 * and ⋯ (the session's options again, where a toolbar keeps them). No pill, no circles.
 *
 *   │ ‹ › ▯  Fix the sync bug ⌄  Codex on MacBook · Needs you                       ☰  ⋯ │
 *   ├──────────────────────────────────────────────────────────────────────────────────┤
 *
 * A tap on the pill is what the session's ⋯ used to be: it tells where the pill stands (window coordinates), and the screen opens the session's options there
 * (./useSessionMenu.tsx). The new-session header's pill is the choice of computer, or is no button where there is one only.
 *
 * The fade under it is the chat's own (ui/EdgeFade, sized by features/chat/top-edge.ts), so the messages leave through the same gradient; the header's height is
 * told on through `onLayout` as the chat's header tells it, for the thread's top room.
 */
import { t } from "@lingui/core/macro";
import { type ComponentRef, memo, type ReactNode, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, radius, useTheme } from "@/design";
import { MenuButton, MenuPill, PILL_TOP, TOP_PAD } from "@/features/chat/ChatHeader";
import { BAR_FOOT, fadeHeight, headerFoot } from "@/features/chat/top-edge";
import { useColumnEdge } from "@/features/chat/useChatColumn";
import { toggleSidebar, useSidebarOpen } from "@/features/sidechats/toggle";
import { useLanguageUpdates } from "@/i18n/updates";
import { useShell } from "@/nav/accessory/store";
import { PageSteps, ToolbarButton, ToolbarTitle, usePageSteps } from "@/nav/PageSteps";
import { STEPS_WIDTH } from "@/nav/page-steps";
import { desk } from "@/nav/sylonav/desk";
import { InTitleRow } from "@/nav/TitleRow";
import { TITLE_ROW_H, useStepsLeft, useTitleRow } from "@/nav/title-row";
import { useWebsiteWide } from "@/nav/website";
import { PressableScale, Text } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import { Glass } from "@/ui/Glass";

/** A soft lift under the pill where the system draws no glass (Android, the web), as the chat's pill has. */
const PILL_LIFT = ["0 2px 10px rgba(30,40,70,.16)", "0 2px 10px rgba(0,0,0,.5)"];
const LIFTED = Platform.OS !== "ios";
/** The pill's padding and its widest; the text stops growing at 1.3× size, as the chat's header's does. */
const PILL = { h: 14, v: 6, maxW: 300 };
const CHROME_CAP = 1.3;
/** A wide window's toolbar: from the page's edges, and the air over and under its row. */
const EDGE = 12;
const TOOLBAR = { v: 8 } as const;
/** The website's toolbar starts where Chat's sidebar button does (features/chat/ChatHeader.tsx `PILL_EDGE`). */
const PILL_START = 16;

/** Where the pill stands in the window. */
export type Frame = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export type CodeHeaderProps = {
  /** The session's name. */
  name: string;
  /** Under the name: the program on its computer, then how it stands ("Codex on MacBook · Needs you"). */
  line: string;
  /** ≡: the app's sidebar. Absent while the sidebar is docked beside the page. A wide window draws Back, Forward and the sidebar's button instead. */
  onMenu?: (() => void) | undefined;
  /** Another session waits on you: the dot on ≡. */
  menuNeedsYou: boolean;
  /** The thread has rows that can scroll under the bar: the fade is drawn. */
  veil: boolean;
  /** The pill is a button: what it does (told where the pill stands) and what a screen reader says of it. Absent: the pill is only words. */
  onPill?: ((frame: Frame) => void) | undefined;
  pillHint?: string | undefined;
  /** A wide window's toolbar: the name edits in place and keeps what is typed (⌄ opens the options). */
  onRename?: ((typed: string) => void) | undefined;
  /** Counts the times the options' Rename asked for the name's field. */
  renameSignal?: number | undefined;
  /** The session's Background tasks circle (./TasksSheet.tsx `SessionTasks`), at the end: always there, as RS's is. Absent where the session has none to show. */
  tasks?: ReactNode;
  /** A wide window's toolbar: ⋯ lists the session's panels, and this opens its Background tasks one. Absent: ⋯ is the session's options alone. */
  tasksPanel?: (() => void) | undefined;
  /** The header's foot (the thread's top room), as the chat's header tells it. */
  onLayout?: ((e: LayoutChangeEvent) => void) | undefined;
};

export const CodeHeader = memo(function CodeHeader({
  name,
  line,
  onMenu,
  menuNeedsYou,
  veil,
  onPill,
  pillHint,
  onRename,
  renameSignal,
  tasks,
  tasksPanel,
  onLayout,
}: CodeHeaderProps) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { isDark } = useTheme();
  // the buttons stand on the chat column's edges, as the bubbles and the composer do (features/chat/column.ts)
  const columnEdge = useColumnEdge();
  const steps = usePageSteps();
  // the slots at both ends are as wide as what the start holds, so the pill stands on the middle
  const slotWidth = steps ? { width: STEPS_WIDTH } : null;
  const { colors } = useTheme();
  // ⋯'s list on a wide window: the session's panels, then its options
  // the Mac window's title row (nav/title-row.ts): with the sidebar put away the page starts at the rail, under Back, Forward and the sidebar's button, so the
  // toolbar starts past them; with it open they stand over the sidebar
  const titleRow = useTitleRow();
  // the title row is the window's, shared by every app: Code's toolbar is in it only while Code is the app in front (the tab stays mounted behind the others)
  const inFront = useShell((s) => s.tab) === "remote";
  // the website: the sidebar's button opens the sidebar with the sessions, as Chat's does (no Back and Forward: the browser has its own)
  const website = useWebsiteWide();
  const sidebarOpen = useSidebarOpen();
  // the row's Back, Forward and sidebar's button stand past the rail, or at the window's edge in full screen: with the sidebar away the toolbar starts after them
  const stepsLeft = useStepsLeft();
  const titleRowStart = sidebarOpen ? EDGE + 4 : Math.max(EDGE + 4, stepsLeft - desk.rail + STEPS_WIDTH + EDGE);
  // where the page's own edges stand in the window, for its toolbar drawn in the title row
  const pageEdge = useRef<ComponentRef<typeof View>>(null);
  const [edges, setEdges] = useState<{ left: number; right: number } | null>(null);
  const measureEdges = () =>
    pageEdge.current?.measureInWindow((x, _y, width) => {
      const next = { left: Math.round(x), right: Math.round(window.innerWidth - (x + width)) };
      setEdges((was) => (was && was.left === next.left && was.right === next.right ? was : next));
    });
  const [barH, setBarH] = useState(0);
  const pill = useRef<ComponentRef<typeof View>>(null);
  const fade = fadeHeight(insets.top, barH);
  const bar = (e: LayoutChangeEvent) => {
    setBarH(e.nativeEvent.layout.height);
    onLayout?.({ nativeEvent: { layout: { ...e.nativeEvent.layout, height: headerFoot(e.nativeEvent.layout.height, 0) } } } as LayoutChangeEvent);
  };
  const press = () => pill.current?.measureInWindow((x, y, width, height) => onPill?.({ x, y, width, height }));
  if (steps) {
    const toolbar = (
      <View
        // the Mac window's title row: the toolbar is drawn in that row (nav/TitleRow.web.tsx `InTitleRow`), and its empty parts drag the window
        {...(titleRow ? ({ dataSet: { tauriDragRegion: "" } } as object) : null)}
        style={[
          styles.toolbar,
          titleRow
            ? { flex: 1, height: TITLE_ROW_H, paddingTop: 0, paddingBottom: 0, paddingStart: titleRowStart, paddingEnd: EDGE }
            : {
                // the website's toolbar stands where Chat's button does, so the sidebar's button is in one place on both pages
                paddingTop: insets.top + (website ? PILL_TOP : TOOLBAR.v),
                paddingStart: Math.max(website ? PILL_START : EDGE, insets.left),
                paddingEnd: Math.max(EDGE, insets.right),
              },
        ]}
      >
        {titleRow || (website && sidebarOpen) ? null : website ? (
          <MenuPill words={t`Sessions`} onPress={toggleSidebar} dot={menuNeedsYou} needsYou={menuNeedsYou} hint={t`Your coding sessions`} />
        ) : (
          <PageSteps dot={menuNeedsYou} />
        )}
        <View style={styles.title}>
          {onPill ? (
            <ToolbarTitle
              name={name}
              line={line}
              hint={pillHint ?? t`Session options`}
              onPress={onPill}
              {...(onRename ? { onRename } : {})}
              editSignal={renameSignal ?? 0}
            />
          ) : (
            <Text variant="footnote" numberOfLines={1} accessibilityRole="header" style={[styles.name, styles.plain]}>
              {name}
              <Text variant="caption" color="tertiary">{`  ${line}`}</Text>
            </Text>
          )}
        </View>
        <View style={styles.actions}>
          {tasks}
          {/* a phone's ⋯: the session's options. A wide window has none: the name opens them, and Background tasks is a tab of the side panel */}
          {onPill && !tasksPanel ? <ToolbarButton icon="more" label={t`More`} menu onPress={(frame) => onPill(frame)} testID="code-session-more" /> : null}
        </View>
      </View>
    );
    if (titleRow) {
      // the page keeps no header of its own (its top room is none): the toolbar is the window's title row, over the page's own edges
      return (
        <>
          <View
            ref={pageEdge}
            pointerEvents="none"
            style={[styles.bar, styles.edgeProbe]}
            onLayout={(e) => {
              bar(e);
              measureEdges();
            }}
            testID="code-header"
          />
          {edges && inFront ? (
            <InTitleRow left={edges.left} right={edges.right}>
              {toolbar}
            </InTitleRow>
          ) : null}
        </>
      );
    }
    return (
      <View
        style={[styles.bar, styles.toolbarBar, { backgroundColor: colors.bg.canvas, borderBottomColor: colors.separator }]}
        onLayout={bar}
        testID="code-header"
      >
        {toolbar}
      </View>
    );
  }
  const words = (
    <>
      <Text variant="footnote" numberOfLines={1} maxFontSizeMultiplier={CHROME_CAP} accessibilityRole="header" style={styles.name}>
        {name}
      </Text>
      <Text variant="caption" color="secondary" numberOfLines={1} maxFontSizeMultiplier={CHROME_CAP} style={styles.line}>
        {line}
      </Text>
    </>
  );
  return (
    <View pointerEvents="box-none" style={styles.bar} onLayout={bar} testID="code-header">
      <EdgeFade edge="top" shown={veil} strip={insets.top} height={fade} style={[styles.topFade, { height: fade }]} />
      <View
        pointerEvents="box-none"
        style={[
          styles.row,
          {
            paddingTop: insets.top + TOP_PAD,
            paddingBottom: BAR_FOOT,
            // a wide window's header is the page's toolbar: Back, Forward and the sidebar at the page's own start edge, as a window has them, not on the column's
            paddingStart: Math.max(steps ? EDGE : columnEdge, insets.left),
            paddingEnd: Math.max(steps ? EDGE : columnEdge, insets.right),
          },
        ]}
      >
        <View pointerEvents="box-none" style={[styles.slot, slotWidth]}>
          {steps ? (
            <PageSteps dot={menuNeedsYou} />
          ) : onMenu ? (
            <MenuButton onPress={onMenu} dot={menuNeedsYou} needsYou={menuNeedsYou} said={{ label: t`Sessions`, hint: t`Your coding sessions and apps` }} />
          ) : null}
        </View>
        <View pointerEvents="box-none" style={styles.middle}>
          <View ref={pill} collapsable={false} style={[styles.pill, LIFTED ? ({ boxShadow: PILL_LIFT[isDark ? 1 : 0] } as object) : null]}>
            <Glass interactive={onPill !== undefined} flat style={styles.glass} />
            {onPill ? (
              <PressableScale
                onPress={press}
                pressScale="pressSmall"
                accessibilityRole="button"
                accessibilityLabel={t`${name}, ${line}`}
                accessibilityHint={pillHint ?? t`Session options`}
                testID="code-session-pill"
                style={styles.words}
              >
                {words}
              </PressableScale>
            ) : (
              <View style={styles.words}>{words}</View>
            )}
          </View>
        </View>
        {/* the end holds a slot as wide as the start's, so the pill stands on the middle; the tasks circle stands in it */}
        <View pointerEvents="box-none" style={[styles.slot, styles.end, slotWidth]}>
          {tasks}
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  bar: { position: "absolute", top: 0, start: 0, end: 0 },
  toolbarBar: { borderBottomWidth: StyleSheet.hairlineWidth },
  edgeProbe: { height: 0 },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: TOOLBAR.v },
  title: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" },
  plain: { textAlign: "left", paddingHorizontal: 8 },
  actions: { flexDirection: "row", alignItems: "center", gap: 2 },
  topFade: { position: "absolute", top: 0, left: 0, right: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  slot: { width: layout.hit, minHeight: layout.hit, alignItems: "flex-start", justifyContent: "center" },
  end: { alignItems: "flex-end" },
  // a row, so the pill can shrink to what is left between the two slots; the words in it are cut with an ellipsis, centred when they fit
  middle: { flex: 1, minWidth: 0, flexDirection: "row", justifyContent: "center" },
  pill: { maxWidth: PILL.maxW, minWidth: 0, flexShrink: 1, borderRadius: radius.full, overflow: "hidden", justifyContent: "center" },
  glass: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, borderRadius: radius.full },
  words: { alignItems: "stretch", paddingHorizontal: PILL.h, paddingVertical: PILL.v, alignSelf: "stretch", minWidth: 0 },
  name: { fontWeight: "600", textAlign: "center" },
  line: { textAlign: "center" },
});
