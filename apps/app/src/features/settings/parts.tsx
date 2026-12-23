/**
 * Settings' pieces: the page, grouped cards, rows, toggles and choices (the grouped
 * ground, the type roles, the controls, accessibility).
 *
 *   <SettingsPage title="Settings" root>          // every platform: the page draws its own top (nav/PageTop), no system header
 *     <Group title="Your Sylo">
 *       <Row icon={POD} title="Pod" detail="Awake" href="/settings/pod" />
 *       <ToggleRow title="Reduce transparency" line="…" value={v} onChange={set} />
 *     </Group>
 *   </SettingsPage>
 *
 * - Ground `bg.grouped`, white cards on it; no wash (none on Settings).
 * - Rows: one anatomy everywhere. A 40 pt plate with a monochrome glyph (Plate.tsx) at the start,
 *   a `body` title with an optional `footnote` line under it, a quiet detail on the right, a
 *   chevron when it opens a page. 12 pt above and below, so a row is 64 pt high with its plate;
 *   hairlines start after the plate.
 * - One accessibility element per row with a combined label; a toggle row is one switch to
 *   assistive tech (the app's one Switch, ui/Switch.tsx, is only its picture) and describes the
 *   on state.
 * - No system bar on any platform (the stack's header is off in the sheet and in a tab's stack): the page draws its own header (./SettingsHeader).
 *   On a phone, Settings' first page has the X at the top's end and its large title under it; a page opened from another has Back, its title in the
 *   middle and its own act (`action`) at the end, in a row that stays as the page scrolls.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams, useNavigation, useRoute } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Children, Fragment, isValidElement, type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, type RefreshControlProps, StyleSheet, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cssEase, duration, layout, radius, typeScale, useTheme, type ViewStyleProp } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageColumn } from "@/nav/frame";
import { popOr } from "@/nav/PageTop";
import { firstPageNeedsClose } from "@/nav/settings-links";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import { FINE_POINTER, lastWordsTogether, PressableScale, Switch, Text } from "@/ui";
import { PlaceList } from "@/ui/list-place/PlaceList";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { slopToReach } from "../../ui/hit-area";
import { useFontScale } from "../../ui/useFontScale";
import { GlyphPlate } from "./Plate";
import { BLOCK_AIR, NOTE } from "./page-air";
import { hasNoPlate } from "./plate-group";
import { contentTop, type HeaderAction, headerButton, SettingsBar, SettingsHeader, useHeaderSwitch, useLargeTitleFade } from "./SettingsHeader";
import { closeSettings as closeSheet, useSettingsShell } from "./shell/context";
import { TAB_ROUTES } from "./shell/tabs";
import { switchRowAccess, turnsSwitch } from "./toggle-access";

/**
 * Web: the keyboard ring sits inside a row (PressableScale draws it 2 pt outside the face, and the
 * card's rounded clip cut it away entirely, so a focused row showed nothing).
 */
const INSET_RING = Platform.OS === "web" ? ({ outlineOffset: -3 } as object) : null;

/** From this text size rows stack (the detail under the title, the switch under the words): xxxLarge and up. */
export const STACK_AT = 1.35;

export type Glyph = SymbolViewProps["name"];

/** Close the Settings sheet on the phone (the web's overlay closes through `useSettingsShell().close`). */
export const closeSettings = closeSheet;

const DEFAULT_FIELD_ROOM = 24;

/** About the height of a list row when a page does not say (`PageList.estimate`). */
const LIST_ROW_ESTIMATE = 64;

/** The rows of a page's long list and what follows them (`SettingsPage`'s `list`, drawn by a `PlaceList`). */
export interface PageList {
  readonly data: readonly unknown[];
  readonly keyExtractor: (item: unknown, index: number) => string;
  readonly renderRow: (item: unknown, index: number) => ReactElement;
  readonly footer: ReactNode;
  /** What a row draws besides its item: the list draws its rows again when it changes. */
  readonly extraData?: unknown;
  /** About the height of one row, before the list has measured it (the list measures every row it draws). */
  readonly estimate?: number;
}

/** A page's long list, its rows typed as they are given. */
export function pageList<T>(list: {
  readonly data: readonly T[];
  readonly keyExtractor: (item: T) => string;
  readonly renderRow: (item: T, index: number) => ReactElement;
  readonly footer: ReactNode;
  readonly extraData?: unknown;
  readonly estimate?: number;
}): PageList {
  return list as unknown as PageList;
}

export function SettingsPage({
  title,
  root = false,
  children,
  footer,
  refreshControl,
  onTitlePress,
  scrollEndKey,
  fieldRoom = DEFAULT_FIELD_ROOM,
  actions,
  action,
  list,
}: {
  title: string;
  root?: boolean;
  children: ReactNode;
  footer?: string;
  /** Pull to refresh, on a page that reads something (the Unlock Log); phones only, the web has no such pull. */
  refreshControl?: ReactElement<RefreshControlProps>;
  /** A press on the title that nothing hints at (no highlight, no pointer): Account's way to the developer screen. */
  onTitlePress?: () => void;
  /** The page scrolls to its end when this becomes set (a question that opens below the fold); unset does nothing. */
  scrollEndKey?: string;
  /** How far above the keyboard the focused field's bottom is kept: what sits under the field (a helper, a button) stays in view too. */
  fieldRoom?: number;
  /** Buttons kept at the foot of the screen above the system's gesture bar, never scrolled under it (Android and the web; iOS keeps the page's own). */
  actions?: ReactNode;
  /** The page's own act, at its header's end (Devices' "+", which adds a device): a page opened from another on a phone, and the web's pane. */
  action?: HeaderAction;
  /**
   * A page whose middle is a long list (the Vault's logins): a `PlaceList` (Legend List) draws the rows near the screen as they scroll into view, never all at once, at every width.
   * `children` is what comes above the rows (the page's top and title included) and `list.footer` what follows them.
   */
  list?: PageList;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const shell = useSettingsShell();
  const pageColumn = usePageColumn();
  const route = useRoute();
  const navigation = useNavigation();
  const edge = useScrollEdge();
  // dev: `?y=<offset>|end` parks the page there (a headless look at a long page's end, e.g. at AX5)
  const { y } = useLocalSearchParams<{ y?: string }>();
  const scroll = useRef<ScrollViewInstance>(null);
  const devScroll = useDevScroll(y, scroll);
  useEffect(() => {
    if (scrollEndKey !== undefined) scroll.current?.scrollToEnd({ animated: true });
  }, [scrollEndKey]);
  // the web's two-pane modal: the pane's top is fixed (title, Back, the X) and the page scrolls under it
  const wide = shell.wide;
  // one header on every page (SettingsHeader): Close on Settings' first page and on a page a link opened alone, Back on every page pushed over another
  const button = headerButton({
    route: route.name,
    root,
    tabRoute: TAB_ROUTES.has(route.name),
    alone: Platform.OS !== "web" && firstPageNeedsClose(route, navigation.getState() ?? { routes: [] }),
    wide,
  });
  const press = button === "close" ? () => shell.close() : popOr("/settings");
  // the pane's top shows its hairline once something has scrolled under it (iOS's scroll edge)
  const [under, setUnder] = useState(false);
  // the pinned buttons' height: the page ends above them, so its last field can always be scrolled clear of them
  const [actionsHeight, setActionsHeight] = useState(0);
  // a phone: the large title is the page's and scrolls away; once it has mostly left, the header switches to SettingsBar's (below), which holds the button throughout
  const bar = useHeaderSwitch(edge.progress);
  const largeTitle = useLargeTitleFade(bar);
  // a phone's page opened from another: its title is in the row that stays (Back, the title, its act), and there is no large title under it
  const opened = !wide && button === "back";
  const top = (
    <>
      {wide || opened ? null : (
        <Animated.View style={largeTitle}>
          <SettingsHeader bare title={title} button={button} onPress={press} {...(onTitlePress ? { onTitlePress } : {})} />
        </Animated.View>
      )}
      {children}
    </>
  );
  const small = footer ? (
    // the small print never ends on one word alone ("…how they’ll / work.")
    <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.footer}>
      {lastWordsTogether(footer)}
    </Text>
  ) : null;
  // the pane's hairline on the wide web; everywhere else the header fade, from the scroll edge: the long list (Legend List, not an Animated component) takes the plain
  // handler on every width; the keyboard-aware scroller runs the edge's worklet (composed with its own)
  const onScrollJs = wide
    ? (e: { nativeEvent: { contentOffset: { y: number } } }) => {
        const now = e.nativeEvent.contentOffset.y > 0;
        if (now !== under) setUnder(now);
      }
    : edge.onScroll;
  const onScroll = wide ? onScrollJs : (edge.worklet as never);
  const contentContainerStyle = [
    styles.content,
    wide ? styles.paneContent : { paddingTop: contentTop(insets, button), paddingBottom: actions ? actionsHeight + 16 : insets.bottom + 32 },
  ];
  const page =
    list === undefined ? (
      // keyboard-aware: a page with a field (Your Sylo → Name, What Sylo keeps → a topic) scrolls it above
      // the keyboard; at AX5 the lede alone fills the screen and the field opened under the keyboard
      <KeyboardAwareScrollView
        ref={scroll as never}
        {...devScroll}
        bottomOffset={fieldRoom}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
        onScroll={onScroll}
        onContentSizeChange={wide ? undefined : edge.onContentSizeChange}
        onLayout={wide ? undefined : edge.onLayout}
        style={{ flex: 1, backgroundColor: colors.bg.grouped }}
        contentContainerStyle={contentContainerStyle}
      >
        <View style={[styles.column, pageColumn]}>
          {top}
          {small}
        </View>
      </KeyboardAwareScrollView>
    ) : (
      // a long list: the rows near the screen are drawn and the rest are not, so the page costs what is on the screen however long the list is. Legend List
      // places a row by the sizes it measured, the header on its own: rows inserted above ones already measured (a load, an Add, an Undo) cannot move it.
      // The keyboard and overscroll props are native's: the web's list hands props it does not know to its element.
      <PlaceList<unknown>
        ref={scroll as never}
        data={list.data as unknown[]}
        extraData={list.extraData}
        keyExtractor={list.keyExtractor}
        renderItem={({ item, index }) => <View style={[styles.column, pageColumn]}>{list.renderRow(item, index)}</View>}
        ListHeaderComponent={<View style={[styles.column, pageColumn]}>{top}</View>}
        ListFooterComponent={
          <View style={[styles.column, pageColumn]}>
            {list.footer}
            {small}
          </View>
        }
        estimatedItemSize={list.estimate ?? LIST_ROW_ESTIMATE}
        // a row holds its own press state: never reused for another item
        recycleItems={false}
        {...(Platform.OS === "web"
          ? null
          : { keyboardShouldPersistTaps: "handled", keyboardDismissMode: "on-drag", scrollToOverflowEnabled: devScroll.scrollToOverflowEnabled })}
        refreshControl={refreshControl}
        onScroll={onScrollJs}
        scrollEventThrottle={16}
        {...withEdgeSizes(wide ? undefined : edge, { onLayout: devScroll.onLayout, onContentSizeChange: devScroll.onContentSizeChange })}
        style={{ flex: 1, backgroundColor: colors.bg.grouped }}
        contentContainerStyle={contentContainerStyle}
      />
    );
  const pinned = actions ? (
    <View
      onLayout={(e) => setActionsHeight(Math.ceil(e.nativeEvent.layout.height))}
      style={[styles.actions, { backgroundColor: colors.bg.grouped, paddingBottom: insets.bottom + 12 }]}
    >
      <View style={[styles.column, pageColumn, styles.actionsColumn]}>{actions}</View>
    </View>
  ) : null;
  return (
    <View style={styles.fill}>
      {wide ? (
        <View style={[styles.paneTop, { borderBottomColor: under ? colors.separator : "transparent" }]}>
          <SettingsHeader pane title={title} button={button} onPress={press} action={action} {...(onTitlePress ? { onTitlePress } : {})} />
        </View>
      ) : null}
      {page}
      {pinned}
      {/* a phone's header, which stays: the button, the title small once the page's own has scrolled away, and the header fade in the grouped ground's
          colour under them, so nothing scrolls through them or under the clock (the wide pane has its own top and hairline) */}
      {wide ? null : (
        <SettingsBar
          title={title}
          button={button}
          onPress={press}
          shown={bar}
          // the first page's ground comes with its small title; a page opened from another has its title in the row all along, and the ground comes in as
          // the page scrolls under it
          ground={opened ? edge.progress : bar}
          color={colors.bg.grouped}
          column={pageColumn}
          action={action}
          onTitlePress={opened ? onTitlePress : undefined}
        />
      )}
    </View>
  );
}

/** RoundButton's face, and how far its press reaches past it on each side to be the app's 44. */
const ROUND = 32;
const ROUND_REACH = slopToReach(ROUND, layout.hit);

/** A 32 pt round button with one glyph (the pane's Back and X; 44 pt to the pointer and the finger). */
export function RoundButton({ icon, label, onPress }: { icon: Glyph; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityLabel={label}
      hitSlop={ROUND_REACH}
      // the web ignores the slop: there the press box is padded to 44 and a margin as wide takes it back, so nothing moves (Button's `iconReach`)
      containerStyle={Platform.OS === "web" ? styles.roundReach : undefined}
      style={[styles.round, { backgroundColor: colors.bg.muted }]}
    >
      <SymbolView name={icon} size={18} weight="medium" tintColor={colors.text.secondary} />
    </PressableScale>
  );
}

/**
 * A card of rows, with an optional heading above and a note below (iOS grouped list). The hairlines start
 * at the rows' words, after the plate (PLATE_INSET). `plain`: rows without a plate (a setting's choices, a
 * field), so they start at the text's own edge. `inset`: any other start. `flush`: under a heading the page
 * drew itself. A group whose rows are all `Row`s or `ToggleRow`s with no icon is `plain` on its own: no plate, so the rule starts at the words.
 */
export function Group({
  title,
  note,
  noteAbove,
  plain = false,
  inset,
  flush = false,
  children,
}: {
  title?: string;
  note?: string;
  /** Words that come before the rows, under the heading: what a person should know before they choose (always shown). */
  noteAbove?: string;
  plain?: boolean;
  inset?: number;
  flush?: boolean;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const rows = Children.toArray(children).filter(isValidElement);
  const noPlate = hasNoPlate(rows, [Row, ToggleRow]);
  const bare = plain || noPlate;
  return (
    // flush: right under a heading of the page's own (no second gap)
    <View style={[styles.group, flush && styles.groupFlush]}>
      {title ? (
        <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
          {title}
        </Text>
      ) : null}
      {noteAbove ? (
        <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out" style={styles.groupNoteAbove}>
          {lastWordsTogether(noteAbove)}
        </Text>
      ) : null}
      <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
        {rows.map((r, i) => (
          <Fragment key={r.key ?? i}>
            {i > 0 ? (
              <View
                style={[styles.hairline, bare && styles.hairlinePlain, inset !== undefined && { marginStart: inset }, { backgroundColor: colors.separator }]}
              />
            ) : null}
            {r}
          </Fragment>
        ))}
      </View>
      {note ? (
        <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.groupNote}>
          {lastWordsTogether(note)}
        </Text>
      ) : null}
    </View>
  );
}

/** A section's heading where the section isn't a Group (the plan card under "Usage"): the Group's own heading. */
export function GroupTitle({ children }: { children: ReactNode }) {
  return (
    <Text variant="footnote" color="secondary" accessibilityRole="header" style={[styles.groupTitle, styles.groupTitleAlone]}>
      {children}
    </Text>
  );
}

/** What's missing, next to where it is: red words with their glyph, announced as an alert. */
export function ErrorLine({ text, style }: { text: string; style?: ViewStyleProp }) {
  const { colors } = useTheme();
  const fontScale = useFontScale();
  return (
    <View style={[styles.error, style]}>
      <SymbolView
        name={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
        size={14}
        tintColor={colors.status.dangerText}
        style={{ marginTop: Math.max(0, (typeScale.footnote.lineHeight * fontScale - 14) / 2) }}
      />
      <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.errorText}>
        {text}
      </Text>
    </View>
  );
}

/** A state that isn't a failure ("Calls aren't available here yet"): the group note's quiet words, no glyph, no colour. `first`: the page opens with it, so it has the page's own air above. */
export function QuietLine({ text, first = false }: { text: string; first?: boolean }) {
  return (
    <Text variant="footnote" color="tertiary" accessibilityLiveRegion="polite" lineBreakStrategyIOS="push-out" style={first ? NOTE : styles.groupNote}>
      {text}
    </Text>
  );
}

/**
 * A quiet line made of pieces ("Your message", "Today, 2:10 AM", "1 fact"), the least important last, always one line tall. A piece that does
 * not fit the line's width wraps to a second line the box clips, so the line drops WHOLE pieces from the end and never ends mid-word
 * ("· 1 f…"). Only the first piece can shrink, with the ellipsis, when even it is wider than the row. The row's height is the same whatever
 * the width (a list whose rows are drawn before all their words are known). The row's accessibility label carries every piece.
 */
export function PiecesLine({ pieces, color }: { pieces: readonly string[]; color: "secondary" | "tertiary" }) {
  const fontScale = useFontScale();
  return (
    <View style={[styles.pieces, { height: Math.round(typeScale.footnote.lineHeight * fontScale) }]}>
      {pieces.map((piece, at) => (
        <Text key={at} variant="footnote" color={color} numberOfLines={1} style={at === 0 ? styles.piecesFirst : styles.piecesNext}>
          {/* the separator starts with a no-break space: a box trims a plain one at its start */}
          {at === 0 ? piece : `\u00A0· ${piece}`}
        </Text>
      ))}
    </View>
  );
}

/** Where a row's words start after its 40 pt plate (16 + 40 + 12): the hairlines start there too. */
export const PLATE_INSET = 16 + 40 + 12;

type RowProps = {
  icon?: Glyph;
  /** Instead of a glyph: something wider at the row's start (a logo plate, a device). */
  leading?: ReactNode;
  title: string;
  /** The title is cut to `max` lines with an ellipsis (a person's own words), and holds `reserve` lines of room from the start, so words that arrive later move nothing. */
  titleLines?: { max: number; reserve: boolean };
  /** A quiet line under the title ("Phone number, keys and security"). */
  line?: string;
  /** The quiet line is one line, cut with an ellipsis, so the row's height is the same whatever the words (a list whose rows are drawn before all their words are known). */
  lineOne?: boolean;
  /** The line in the warning tone (a lapsed connection: "Connect again"). */
  lineTone?: "warning";
  /** `line` in its pieces, the least important last: drawn instead of `line` (which is still what is read aloud) on one line of fixed height; where they do not all fit, whole pieces drop from the end (see PiecesLine). */
  linePieces?: readonly string[];
  /** Quiet words on the right ("Awake", "Match the phone"). */
  detail?: string;
  /** Something on the right instead of words (a PodPulse, a meter). */
  trailing?: ReactNode;
  href?: Href;
  /** The row's end is a chevron though it has no `href` (its press leaves for somewhere else). */
  chevron?: boolean;
  onPress?: () => void;
  /** Opens outside Sylo (a page in the browser): an arrow out instead of the chevron. */
  external?: boolean;
  /** A disclosure: the rows it shows sit under it (a chevron that turns; the expanded state read out). */
  expanded?: boolean;
  /**
   * `action`: a quiet command in the list (blue words, no chevron), as iOS Settings has them.
   * `danger`: one that erases or ends something (red words; the words say it too).
   */
  tone?: "action" | "danger";
  /**
   * The row's one command as a text button at its end ("Connect", "Sign out"): the row itself is
   * then not a button (no button inside a button), only its command is. `name`: what assistive tech calls it,
   * where several rows in a list carry the same words ("Allow…, Accessibility").
   */
  action?: { label: string; name?: string; onPress: () => void; hint?: string; tone?: "danger"; busy?: boolean; disabled?: boolean };
  /** A command under way: a spinner on the right, and no second press. */
  busy?: boolean;
  disabled?: boolean;
  /**
   * Coming soon: greyed (title and plate) with no chevron, yet still pressed, so its `onPress` can say so (a sheet); never a dead tap.
   * Dimmed to VoiceOver, which still activates it; TalkBack and the web don't activate a disabled control, so there its words say it.
   */
  soon?: boolean;
  accessibilityHint?: string;
  /**
   * What a screen reader says for the row, where the title, line and detail read out as written would not say it (a share shown as "<1%"
   * is heard as "under 1 percent", a badge drawn at the row's end). A row that is a button says it as its name.
   */
  accessibilityLabel?: string;
};

export function Row({
  icon,
  leading,
  title,
  titleLines,
  line,
  lineOne = false,
  lineTone,
  linePieces,
  detail,
  trailing,
  href,
  chevron = false,
  onPress,
  external = false,
  expanded,
  tone,
  action,
  busy = false,
  disabled = false,
  soon = false,
  accessibilityHint,
  accessibilityLabel,
}: RowProps) {
  const { colors, isDark } = useTheme();
  const fontScale = useFontScale();
  const [hovered, setHovered] = useState(false);
  const act = onPress ?? (href ? () => router.push(href) : undefined);
  const off = !act || busy || disabled;
  // accessibility sizes: the detail goes under the title, as iOS lists do, so neither is squeezed
  // into a column that breaks words ("Toron / to") beside the other
  const stacked = fontScale >= STACK_AT && !!(detail || trailing || action);
  const plateTint = (soon && { tint: colors.text.disabled }) || (tone === "danger" && { tint: colors.status.dangerText }) || {};
  const titleStyle =
    (soon && { color: colors.text.disabled }) ||
    (tone === "action" && { color: disabled && !busy ? colors.text.disabled : colors.accent.text }) ||
    (tone === "danger" && { color: disabled && !busy ? colors.text.disabled : colors.status.dangerText });
  const end =
    trailing || detail || action ? (
      <View style={stacked ? styles.endStacked : detail || trailing ? styles.end : styles.endAction}>
        {trailing}
        {detail ? (
          // never clipped (truncation without a way to the rest is a HIGH finding): it wraps
          <Text variant="body" color="secondary" style={stacked ? styles.detailStacked : styles.detail}>
            {detail}
          </Text>
        ) : null}
        {action ? <TextAction {...action} under={stacked} /> : null}
      </View>
    ) : null;
  const words = (
    <>
      <Text
        variant="body"
        style={[titleStyle, titleLines?.reserve ? { minHeight: Math.round(typeScale.body.lineHeight * fontScale) * titleLines.max } : null]}
        {...(titleLines === undefined ? {} : { numberOfLines: titleLines.max })}
      >
        {title}
      </Text>
      {linePieces !== undefined && linePieces.length > 0 ? (
        <PiecesLine pieces={linePieces} color="secondary" />
      ) : line ? (
        <Text variant="footnote" color={lineTone ?? "secondary"} lineBreakStrategyIOS="push-out" {...(lineOne ? { numberOfLines: 1 } : {})}>
          {lastWordsTogether(line)}
        </Text>
      ) : null}
    </>
  );
  const body = (
    <>
      {leading ??
        (icon ? (
          // large text stacks the words, and the plate stays by the title
          <View style={stacked ? styles.plateTop : undefined}>
            <GlyphPlate icon={icon} {...plateTint} />
          </View>
        ) : null)}
      {stacked ? (
        <View style={styles.stack}>
          {words}
          {end}
        </View>
      ) : (
        <>
          {/* with a detail, the title keeps its words and the detail wraps; alone, it fills the row */}
          <View style={detail || trailing || busy ? styles.rowTitleBeside : action ? styles.rowTitleBeforeAction : styles.rowTitle}>{words}</View>
          {busy ? <ActivityIndicator size="small" color={colors.text.secondary} style={styles.busy} /> : null}
          {end}
        </>
      )}
      {(href || chevron) && !soon ? (
        <SymbolView
          name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
          size={13}
          weight="semibold"
          tintColor={colors.text.tertiary}
        />
      ) : null}
      {external ? (
        <SymbolView
          name={{ ios: "arrow.up.right", android: "arrow_outward", web: "arrow_outward" }}
          size={14}
          weight="semibold"
          tintColor={colors.text.tertiary}
        />
      ) : null}
      {expanded !== undefined ? (
        <Animated.View
          style={{
            transform: [{ rotate: expanded ? "180deg" : "0deg" }],
            transitionProperty: "transform",
            transitionDuration: duration.fast,
            transitionTimingFunction: cssEase.out,
          }}
        >
          <SymbolView name={{ ios: "chevron.down", android: "expand_more", web: "expand_more" }} size={13} weight="semibold" tintColor={colors.text.tertiary} />
        </Animated.View>
      ) : null}
    </>
  );
  const label = [title, line, detail].filter(Boolean).join(", ");
  if (action || !act) {
    // not a button itself: words with their own command (the command is the button), words alone
    // (one element, read as one), or words beside a control of their own (the control stays reachable)
    const wordsOnly = !action && !trailing;
    return (
      <View style={styles.row} accessible={wordsOnly} accessibilityLabel={wordsOnly ? (accessibilityLabel ?? label) : undefined}>
        {body}
      </View>
    );
  }
  return (
    <PressableScale
      onPress={act}
      disabled={off}
      pressScale="pressLarge"
      accessibilityRole={href || external ? "link" : "button"}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint ?? (external ? t`Opens in your browser` : undefined)}
      accessibilityState={{ busy, disabled: off || (soon && Platform.OS === "ios"), expanded }}
      aria-busy={busy}
      aria-disabled={off}
      onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
      onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
      style={[styles.row, INSET_RING]}
      // a pointer over a row lights it a step (the card clips the fill to its corners); on the hit
      // area, not the face, so the fill stays edge to edge while the face sinks on a click
      containerStyle={hovered && !off ? { backgroundColor: isDark ? colors.bg.surfaceRaised : colors.bg.muted } : undefined}
    >
      {body}
    </PressableScale>
  );
}

/** A row's command in words ("Connect", "Sign out"): blue, or red when it ends something; 44 pt to the finger. */
export function TextAction({
  label,
  name,
  onPress,
  hint,
  tone,
  busy = false,
  disabled = false,
  under = false,
}: NonNullable<RowProps["action"]> & { under?: boolean }) {
  const { colors } = useTheme();
  const off = busy || disabled;
  return (
    <PressableScale
      onPress={onPress}
      disabled={off}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={name ?? label}
      accessibilityHint={hint}
      accessibilityState={{ busy, disabled: off }}
      aria-busy={busy}
      aria-disabled={off}
      // under the words (large text): its words start on theirs, not 8 pt in
      style={[styles.textAction, under && styles.textActionUnder]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={colors.text.secondary} />
      ) : (
        <Text variant="subheadline.strong" style={{ color: off ? colors.text.disabled : tone === "danger" ? colors.status.dangerText : colors.accent.text }}>
          {label}
        </Text>
      )}
    </PressableScale>
  );
}

/**
 * A setting that's on or off: one row that is the control (a press anywhere on it turns the setting), the app's Switch drawn at its end, and
 * the on state in words. `icon`: the plate at its start, where the rows around it have one. `disabled`: it can't be changed just now, and says
 * so to assistive tech. `busy`: a change of it is on its way (its line says so), and it takes no second press.
 */
export function ToggleRow({
  icon,
  leading,
  title,
  line,
  value,
  onChange,
  disabled = false,
  busy = false,
}: {
  icon?: Glyph;
  /** Instead of a glyph: something wider at the row's start (a tile of a page's own). */
  leading?: ReactNode;
  title: string;
  line?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
  /** No effect: every toggle row is the control. Kept until the last caller that still passes it (the Coding sessions row) is gone. */
  wholeRow?: boolean;
}) {
  useLanguageUpdates();
  const fontScale = useFontScale();
  // accessibility sizes: the switch goes under the words (as iOS Settings does), so the title keeps
  // the row's whole width instead of breaking mid-word beside it ("transpare / ncy")
  const stacked = fontScale >= STACK_AT;
  // while a change is on its way the line says so in fewer words than it had: the words keep the height they had, so nothing under
  // the row moves up and back again
  const [rested, setRested] = useState<number | undefined>(undefined);
  const off = disabled || busy;
  // held down, the row's switch stretches its knob as a switch of its own does (ui/Switch.tsx)
  const [held, setHeld] = useState(false);
  return (
    <PressableScale
      onPress={() => onChange(!value)}
      onPressIn={() => setHeld(true)}
      onPressOut={() => setHeld(false)}
      disabled={off}
      pressScale="pressLarge"
      {...switchRowAccess({ title, line, value, disabled, busy })}
      // web: Enter presses the row (react-native-web does that for any pressable) but Space only presses a button, so the row turns on Space itself
      {...(Platform.OS === "web"
        ? ({ onKeyDown: (event: { key: string; preventDefault(): void }) => !off && turnsSwitch(event, () => onChange(!value)) } as object)
        : null)}
      style={[styles.row, stacked && styles.toggleStacked, INSET_RING]}
    >
      {leading ?? (icon ? <GlyphPlate icon={icon} /> : null)}
      {/* the row is the one stop for assistive tech and the keyboard; the words and the switch are only what it draws */}
      <View
        style={[styles.toggleText, stacked && styles.toggleTextStacked, busy && rested !== undefined && { minHeight: rested }]}
        onLayout={busy ? undefined : (e) => setRested(e.nativeEvent.layout.height)}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text variant="body" color={disabled && !busy ? "secondary" : "primary"}>
          {title}
        </Text>
        {line ? (
          // push-out: iOS rebalances the last lines so a line never ends with one word alone
          <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(line)}
          </Text>
        ) : null}
      </View>
      <Switch decorative value={value} disabled={off} pressed={held} />
    </PressableScale>
  );
}

/** One of a few choices (a radio group's member): a check on the chosen one. */
/**
 * One choice of a few, a radio row with a check on the chosen one. In a RadioRows group (`id` given), on the web only the chosen
 * row is a Tab stop and the arrows move the choice.
 */
export function ChoiceRow({
  title,
  line,
  selected,
  onPress,
  id,
  disabled = false,
}: {
  title: string;
  line?: string;
  selected: boolean;
  onPress: () => void;
  /** The row's id in a RadioRows group (its roving focus). */
  id?: string;
  /** The choice cannot be changed now: the held one stays shown, and a press does nothing. */
  disabled?: boolean;
}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const [hovered, setHovered] = useState(false);
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      pressScale="pressLarge"
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      aria-checked={selected}
      accessibilityLabel={line ? t`${title}. ${line}` : title}
      nativeID={id}
      {...(Platform.OS === "web" && id ? ({ focusable: selected, tabIndex: selected ? 0 : -1 } as object) : null)}
      onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
      onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
      style={[styles.row, INSET_RING]}
      // lit like Row under a pointer, in the same cards
      containerStyle={hovered ? { backgroundColor: isDark ? colors.bg.surfaceRaised : colors.bg.muted } : undefined}
    >
      <View style={styles.toggleText}>
        <Text variant="body">{title}</Text>
        {line ? (
          <Text variant="footnote" color="secondary">
            {line}
          </Text>
        ) : null}
      </View>
      {selected ? <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={17} weight="semibold" tintColor={colors.accent.text} /> : null}
    </PressableScale>
  );
}

/**
 * A Group of ChoiceRows as one radio group: named for assistive tech, and on the web the arrows move the choice (roving focus, as
 * Segmented and the avatar picker do). Each row gets `id={rowId(value)}`.
 *
 *   <RadioRows id="appearance-size" label="Avatar size" title="Avatar size" values={ids} value={size} onChange={setSize}>
 *     {ids.map((v) => <ChoiceRow key={v} id={`appearance-size-${v}`} … />)}
 *   </RadioRows>
 */
export function RadioRows<T extends string>({
  id,
  label,
  title,
  note,
  values,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  title?: string;
  note?: string;
  values: readonly T[];
  value: T;
  onChange: (v: T) => void;
  children: ReactNode;
}) {
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = values[(values.indexOf(value) + step + values.length) % values.length];
    onChange(next);
    if (Platform.OS === "web") document.getElementById(`${id}-${next}`)?.focus();
  };
  return (
    <View role="radiogroup" aria-label={label} {...({ onKeyDown } as object)}>
      <Group title={title} note={note} plain>
        {children}
      </Group>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  actions: { paddingHorizontal: layout.gutter.compact, paddingTop: 8 },
  actionsColumn: { gap: 8 },
  content: { paddingHorizontal: layout.gutter.compact, paddingTop: 8 },
  // the pane: the page's cards on the title's 24 pt edge, a breath at the end
  paneContent: { paddingHorizontal: layout.gutter.medium, paddingTop: 0, paddingBottom: 32 },
  paneTop: { paddingStart: layout.gutter.medium, paddingEnd: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  round: { width: ROUND, height: ROUND, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  roundReach: { padding: ROUND_REACH, margin: -ROUND_REACH },
  column: { width: "100%", alignSelf: "center" },
  // on the same 16 pt inset as the group headings and notes: one left edge for every line of small print
  footer: NOTE,
  group: { marginTop: BLOCK_AIR },
  groupFlush: { marginTop: 4 },
  groupTitle: { marginHorizontal: 16, marginBottom: 6, textTransform: "none" },
  // a heading over a card that isn't a Group: the Group's gap above it
  groupTitleAlone: { marginTop: BLOCK_AIR },
  error: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginHorizontal: 16, marginTop: 8 },
  errorText: { flex: 1 },
  groupNote: { marginHorizontal: 16, marginTop: 8 },
  groupNoteAbove: { marginHorizontal: 16, marginBottom: 8 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  // after the plate (16 + 40 + 12): the rows read as one list, the plates as one column
  hairline: { height: StyleSheet.hairlineWidth, marginStart: PLATE_INSET },
  hairlinePlain: { marginStart: 16 },
  // one row for every list: 12 pt above and below, the 40 pt plate (or the words alone, 52 pt) setting its height
  row: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  plateTop: { alignSelf: "flex-start" },
  pieces: { flexDirection: "row", flexWrap: "wrap", overflow: "hidden" },
  piecesFirst: { flexShrink: 1 },
  piecesNext: { flexShrink: 0 },
  rowTitle: { flex: 1, gap: 2 },
  rowTitleBeside: { flexShrink: 0, maxWidth: "55%", gap: 2 },
  rowTitleBeforeAction: { flex: 1, gap: 2 },
  // a text command's 44 pt target, its words optically on the row's end edge
  textAction: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, marginEnd: -8, alignItems: "center", justifyContent: "center" },
  textActionUnder: { marginStart: -8, marginEnd: 0, alignItems: "flex-start" },
  end: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 },
  // a row whose only end is its command: the command takes its own width, the words the rest. Its
  // own style, never `end` with an override: Yoga resolves `flex: 1`'s zero basis even under
  // `flexBasis: 'auto'` (iOS broke "Connect" into letters), and `flex: 0` is a zero basis on the web
  endAction: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", flexShrink: 0 },
  busy: { marginStart: "auto" },
  // why minWidth: a long title beside a short word ("Agregar") left the word room for two letters in a 320 dp window
  detail: { flexShrink: 1, minWidth: 56, textAlign: "right" },
  stack: { flex: 1, gap: 2 },
  endStacked: { flexDirection: "row", alignItems: "center", gap: 8 },
  detailStacked: { flexShrink: 1 },
  toggleStacked: { flexDirection: "column", alignItems: "flex-start" },
  toggleText: { flex: 1, gap: 2 },
  toggleTextStacked: { flex: 0, alignSelf: "stretch" },
});
