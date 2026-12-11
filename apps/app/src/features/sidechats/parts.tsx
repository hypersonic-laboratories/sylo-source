/**
 * What the phone's sidebar and the web's chats panel share: going to a chat, the rows, the search
 * field (which opens the app's one search), and the line that says why switching waits.
 *
 *   openChat(id)       // that chat on screen (null: the main chat), the sidebar closed
 *   composeChat()      // a new side chat, the composer focused
 *   <ChatRow … />  <SearchLauncher />
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { cssEase, duration, haptic, radius, type TypeToken, useTheme, withAlpha } from "@/design";
import { isLive } from "@/features/chat/live-chat";
import { useSearchOpen } from "@/features/chat/search/open-search";
import { useChat } from "@/features/chat/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/presence";
import { FINE_POINTER, PressableScale, Text } from "@/ui";
import type { RowFrame } from "./menu-place";
import { MORE_INSET, MORE_ROOM, moreEnd, ROW_INSET, roomAtEnd, sidebarLayout } from "./sidebar-layout";

export { composeChat, openChat } from "./open-chat";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** What a name keeps free for an act of this width at the row's end: its inset from the edge, the act, and a gap before it. */
const endRoom = (width: number): number => ROW_INSET + width + END_GAP;
/** The room between a name and the act at the row's end. */
const END_GAP = 8;
/** About the width of a compact pill (Unarchive) before it is measured: the name keeps its room from the first frame, so it does not jump when the act reports. */
const END_ESTIMATE = 96;

/** The sidebar's round buttons and its search pill share one height. */
export const RAISED_H = 48;
/** How long a row is held before its menu opens: quick, as a messages app's. */
const HOLD_MS = 250;
/** A held row's menu, for VoiceOver and TalkBack, which can't hold: an action, as a message's. */
const menuAction = () => [{ name: "menu", label: t`More options` }];

/** Prototype only: while Sylo is answering, switching waits. Signed in, a side chat is a thread of one conversation and nothing waits. */
export function useBusy(): boolean {
  return useChat((s) => !isLive() && !!s.activeTurnId);
}

/**
 * A sidebar section's name, in the one style every section of the sidebar has (the Apps list, the side chats, Remote's sessions), with what belongs at
 * its end (a button). The header is one height whether or not it has a button (./sidebar-layout.ts).
 */
export function SectionLabel({ children, trailing }: { children: string; trailing?: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={styles.section}>
      <Text variant="footnote" accessibilityRole="header" style={[styles.sectionText, { color: colors.text.tertiary }]}>
        {children}
      </Text>
      <View style={styles.sectionEnd}>{trailing}</View>
    </View>
  );
}

export function ChatRow({
  label,
  icon,
  selected,
  unread,
  needsYou,
  pinned,
  disabled,
  menuStays,
  menuOpen,
  onPress,
  onLongPress,
  hint,
  moves,
  variant = "body",
  detail,
  status,
  accent,
  trailing,
  end,
  extra,
  testID,
}: {
  label: string;
  testID?: string;
  icon?: ReactNode;
  /** The type token of the name: a chat's title is `body`, an app or a place in the drawer is `row`. */
  variant?: TypeToken;
  /** The name in the accent colour (the Hub's row: its icon is the accent too). */
  accent?: boolean;
  selected?: boolean;
  unread?: boolean;
  /** An approval card waits in this chat: the same dot, said as what it is. */
  needsYou?: boolean;
  pinned?: boolean;
  disabled?: boolean;
  /** A dimmed row still has its menu: Remote's session on a computer that is away is put away from it, and read again when the computer is back. */
  menuStays?: boolean;
  /** Its menu is open: the web's ⋯ stays lit under it. */
  menuOpen?: boolean;
  onPress: () => void;
  /** Press and hold (the web: a right-click, or its ⋯): one firm tap, then where the row sits, for its menu to lift it in place. */
  onLongPress?: (row: RowFrame) => void;
  hint?: string;
  /** For VoiceOver and TalkBack, which can't hold and drag: moving the row up or down (undefined where it can't go that way). */
  moves?: { up?: () => void; down?: () => void };
  /** A quiet second line under the name (a coding session's folder and how long ago). */
  detail?: string;
  /** What the row's mark says, for VoiceOver and TalkBack ("Working", "Needs you"). */
  status?: string;
  /** At the row's end, after the name: how long ago. Quiet: it takes no press (the row's press is the row's), so put an act in `end`. */
  trailing?: ReactNode;
  /**
   * An act at the row's end that a press reaches (Remote's Unarchive). It is the row pressable's sibling, never inside it: a button nested in the row's
   * pressable lost its press to the row (the visible Unarchive did nothing). The name keeps the room it takes.
   */
  end?: ReactNode;
  /** One more act for VoiceOver and TalkBack, where a swipe or a hover button does it for everyone else (Remote's archive). */
  extra?: { name: string; label: string; run: () => void };
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const face = useRef<ComponentRef<typeof View>>(null);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [endW, setEndW] = useState(END_ESTIMATE);
  // the menu is out of reach of a dimmed row, unless it says its menu stays
  const noMenu = !!disabled && !menuStays;
  const hold = onLongPress
    ? () =>
        face.current?.measureInWindow((x, y, width, height) => {
          haptic("heavy");
          onLongPress({ x, y, width, height });
        })
    : undefined;
  // the desktop: a right-click opens the row's menu, as a long press does (and Shift+F10 or the Menu key on the focused row)
  const onContextMenu = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    hold?.();
  };
  // the web's way to the menu for the keyboard, as a message's: a ⋯ at the row's end on hover or keyboard focus, next in the Tab order
  const more = Platform.OS === "web" && !!hold;
  const actions = [
    ...(hold && !noMenu ? menuAction() : []),
    ...(moves?.up ? [{ name: "moveUp", label: t`Move up` }] : []),
    ...(moves?.down ? [{ name: "moveDown", label: t`Move down` }] : []),
    ...(extra ? [{ name: extra.name, label: extra.label }] : []),
  ];
  const shown = !noMenu && (hover || focused || !!menuOpen);
  // one mark at a time, in one column at the row's end: a reply or an approval that waits outranks the pin (the label still says "pinned")
  const mark = unread || needsYou ? "dot" : pinned ? "pin" : null;
  // a name gives up room for its mark, and for the ⋯ only while the ⋯ shows
  const markRoom = more || mark ? roomAtEnd({ mark: !!mark, moreShown: more && shown }) : null;
  // and for the act at the end: what it takes (estimated until measured), its inset from the edge and a gap before it
  // and when the ⋯ shows beside that act, for the ⋯ too (it sits past the act: `moreEnd`)
  const room = end ? Math.max(markRoom ?? 0, endRoom(endW) + (more && shown ? MORE_ROOM - MORE_INSET : 0)) : markRoom;
  // what the ⋯ sits on: the row's fill when it's the chat on screen, else the list's (the chats panel and the desktop window's sidebar share it)
  const under = selected ? colors.bg.sunken : colors.bg.surface;
  const within = {
    ...(FINE_POINTER ? { onPointerEnter: () => setHover(true), onPointerLeave: () => setHover(false) } : null),
    // keyboard focus shows it; the focus a click leaves (or the menu hands back after one) doesn't keep it showing
    onFocus: (e: { nativeEvent: { target: unknown } }) => setFocused((e.nativeEvent.target as HTMLElement).matches?.(":focus-visible") ?? true),
    onBlur: () => setFocused(false),
  };
  return (
    <View ref={face} collapsable={false} {...(more ? (within as object) : null)}>
      <PressableScale
        testID={testID}
        onPress={onPress}
        onLongPress={hold}
        delayLongPress={HOLD_MS}
        {...(Platform.OS === "web" && hold && !noMenu ? ({ onContextMenu } as object) : null)}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={[label, status, detail, pinned ? t`pinned` : "", needsYou ? t`needs your answer` : "", unread ? t`new reply` : ""]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint={hint}
        accessibilityState={{ selected: !!selected, disabled: !!disabled }}
        accessibilityActions={actions.length ? actions : undefined}
        onAccessibilityAction={(e) => {
          const name = e.nativeEvent.actionName;
          if (name === "menu") hold?.();
          else if (name === "moveUp") moves?.up?.();
          else if (name === "moveDown") moves?.down?.();
          else if (extra && name === extra.name) extra.run();
        }}
        style={[
          styles.row,
          detail ? styles.rowTwo : null,
          room !== null && { paddingEnd: room },
          selected && { backgroundColor: colors.bg.sunken },
          disabled && !selected && styles.dim,
        ]}
      >
        {icon}
        {detail ? (
          <View style={styles.rowText}>
            <Text variant={variant} numberOfLines={1} style={{ color: accent ? colors.accent.text : colors.text.primary }}>
              {label}
            </Text>
            <Text variant="footnote" numberOfLines={1} style={{ color: colors.text.tertiary }}>
              {detail}
            </Text>
          </View>
        ) : (
          <Text variant={variant} numberOfLines={1} style={[styles.rowText, { color: accent ? colors.accent.text : colors.text.primary }]}>
            {label}
          </Text>
        )}
        {trailing ? (
          <View pointerEvents="none" collapsable={false}>
            {trailing}
          </View>
        ) : null}
        {mark ? (
          <View pointerEvents="none" style={styles.marks}>
            {mark === "dot" ? (
              <View style={[styles.dot, { backgroundColor: colors.accent.solid }]} />
            ) : (
              <SymbolView name={sym("pin.fill", "keep")} size={13} tintColor={colors.text.tertiary} />
            )}
          </View>
        ) : null}
      </PressableScale>
      {end ? (
        <View pointerEvents="box-none" style={styles.endAt}>
          <View collapsable={false} onLayout={(e) => setEndW(Math.ceil(e.nativeEvent.layout.width))}>
            {end}
          </View>
        </View>
      ) : null}
      {more ? (
        <View pointerEvents="box-none" style={[styles.moreAt, end ? { end: moreEnd(endW) } : null]}>
          <View pointerEvents={shown ? "box-none" : "none"} style={[styles.moreBand, { opacity: shown ? 1 : 0 }, styles.fade]}>
            {/* a long name running under the ⋯ fades out rather than ending in a hard edge */}
            <LinearGradient
              pointerEvents="none"
              colors={[withAlpha(under, 0), under]}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={styles.moreFade}
            />
            <View style={{ backgroundColor: under }}>
              <PressableScale
                onPress={hold}
                disabled={noMenu}
                pressScale="pressSmall"
                accessibilityRole="button"
                accessibilityLabel={t`Options for ${label}`}
                style={[styles.more, { backgroundColor: colors.bg.surfaceRaised }]}
              >
                <SymbolView name={sym("ellipsis", "more_horiz")} size={16} tintColor={colors.text.secondary} />
              </PressableScale>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The sidebar's search: a field that only looks like one. Pressing it opens THE search (features/search): the same one Chat's magnifier opens,
 * over everything, with the field focused and the keyboard riding the results; an app with a search of its own on show (Remote) has its own opened in
 * its place (nav/app-sidebar.ts `search`). There is no text input here to take a focus ring or sit under
 * the keyboard.
 */
export function SearchLauncher({
  raised,
  height = RAISED_H,
  own,
}: {
  raised?: boolean;
  /** A raised field's height: a phone's 48, or the composer's beside the rail. */
  height?: number;
  /** An app on show with a search of its own: the app's id and what the field says it searches. */
  own?: { readonly app: string; readonly hint: string };
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  return (
    <PressableScale
      onPress={() => (own ? useSearchOpen.getState().show("", own.app) : useSearchOpen.getState().show())}
      pressScale="pressLarge"
      containerStyle={styles.searchHit}
      accessibilityRole="button"
      accessibilityLabel={t`Search`}
      accessibilityHint={own ? own.hint : t`Searches your conversations, messages, Mepedia and tasks`}
      style={[
        styles.search,
        raised
          ? { height, backgroundColor: colors.bg.surfaceRaised, boxShadow: elevation.pill }
          : { backgroundColor: colors.bg.sunken, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` },
      ]}
    >
      <SymbolView name={sym("magnifyingglass", "search")} size={17} weight="medium" tintColor={colors.text.tertiary} />
      <Text variant="body" numberOfLines={1} style={{ color: colors.text.tertiary }}>
        <Trans>Search</Trans>
      </Text>
    </PressableScale>
  );
}

/** Why the rows wait: one quiet line while Sylo answers. */
export function BusyNote() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  if (!useBusy()) return null;
  return (
    <Text variant="footnote" style={[styles.busy, { color: colors.text.tertiary }]} accessibilityLiveRegion="polite">
      {t`${name} is answering. You can switch chats when it’s done.`}
    </Text>
  );
}

const styles = StyleSheet.create({
  section: sidebarLayout.section,
  sectionEnd: sidebarLayout.sectionEnd,
  sectionText: { fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase" },
  row: { ...sidebarLayout.row, gap: 14, borderRadius: radius.row, borderCurve: "continuous" },
  rowText: { flex: 1 },
  rowTwo: { paddingVertical: 6 },
  dim: { opacity: 0.45 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  // the marks column (./sidebar-layout.ts): one x on every row
  marks: sidebarLayout.marks,
  // an act at the row's end (`end`): over the row, beside its press and not inside it, centred
  endAt: { position: "absolute", top: 0, bottom: 0, end: ROW_INSET, justifyContent: "center" },
  // over the row's end (its mark) while it shows; centred, so a row grown with the text keeps it in line
  moreAt: { position: "absolute", top: 0, bottom: 0, end: 8, justifyContent: "center" },
  moreBand: { flexDirection: "row", alignItems: "center" },
  moreFade: { width: 20, height: 28 },
  more: { width: 28, height: 28, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  fade: { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
  // the room is taken by PressableScale's outer view: a flex on the face had no row to share, and the pill hugged its word
  searchHit: { flex: 1, minWidth: 0 },
  search: { flexDirection: "row", alignItems: "center", gap: 8, height: 46, borderRadius: radius.full, paddingHorizontal: 14 },
  busy: { paddingHorizontal: 12, paddingTop: 8 },
});
