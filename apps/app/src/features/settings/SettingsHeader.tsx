/**
 * Settings' one header, on every page of it. The sheet's top needs room to breathe, and a page opened from Settings
 * has a way back where a page's way back is, with the page's own act at the other end ("+" on Devices).
 *
 * A phone (and a narrow window): one row that stays at the top, a breath under the sheet's edge (`ROW_AIR`).
 *
 *   Settings' first page                 a page opened from it
 *                              (×)       (‹)         Devices          (+)
 *   Settings                             ┌ This device …
 *   ┌ Free plan …
 *
 * - Settings' first page (and a page a link opened alone, which has nothing under it): the X at the row's end, and the page's large title under the row,
 *   with room (`TITLE_AIR`). The title is the page's own and scrolls away; once it has mostly left, the same words come in small on the row (`SettingsBar`),
 *   over the page's own colour. Scrolling back down undoes it. One switch, a soft fade each way (./header-collapse).
 * - A page opened from another: Back at the row's start, the title in the row's middle, and the page's own act at its end where it has one (`action`). The
 *   row's ground comes in as the page scrolls under it. The system's own back (Android's, the iOS swipe, Escape) pops too.
 *
 * The web's two-pane modal draws it in its pane (`pane`): a smaller title on the pane's own top, the page's act and the button beside it.
 */
import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { type EdgeInsets, useSafeAreaInsets } from "react-native-safe-area-context";

import { ease, layout, ms, radius, useTheme, type ViewStyleProp } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { pageTopInset } from "@/nav/PageTop";
import { GlassIconButton, PressableScale, Text } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import { MAX_HOLD_SHARE } from "@/ui/edgeFadeCurve";

import { barGeometry, COLLAPSE_PROGRESS, largeOpacity, SWITCH_MS, smallOpacity, TITLE_AIR } from "./header-collapse";

export { TITLE_AIR };

export type HeaderButton = "close" | "back";

/** A page's own act, at the end of its header (Devices' "+"): a glyph and what it does. */
export type HeaderAction = { icon: { ios: string; android: string; web: string }; label: string; onPress: () => void; testID?: string };

/** The air between the top of a phone's page (the sheet's edge, or under the status bar) and its header's row. */
export const ROW_AIR = 8;
/** On a page opened from another, a sliver under the row: each block brings the air above it (./page-air `BLOCK_AIR`), the first one too. */
export const PAGE_AIR = 4;

/** Where a phone's header row starts from the top of the page: under the safe area, with a breath above it. */
export function rowTop(insets: Pick<EdgeInsets, "top">): number {
  return pageTopInset(insets) + ROW_AIR;
}

/** Where a phone's page content starts: under the row, then the large title's room (`close`) or a breath (`back`). */
export function contentTop(insets: Pick<EdgeInsets, "top">, button: HeaderButton): number {
  return rowTop(insets) + layout.hit + (button === "close" ? TITLE_AIR : PAGE_AIR);
}

/**
 * Close or Back. `wide`: the web's two-pane modal, where a tab's page sits beside the tabs with nothing under it. Otherwise only Settings' first page
 * and a page alone on its stack close; every other page, the tabs' pages included (a phone pushes them over Settings' list), goes back.
 */
export function headerButton(page: { route: string; root: boolean; tabRoute: boolean; alone: boolean; wide: boolean }): HeaderButton {
  if (page.root || page.route === "index" || page.alone) return "close";
  if (page.wide && page.tabRoute) return "close";
  return "back";
}

const CLOSE = { ios: "xmark", android: "close", web: "close" } as const;
const BACK = { ios: "chevron.left", android: "chevron_left", web: "chevron_left" } as const;

const buttonLabel = (button: HeaderButton) => (button === "close" ? t`Close Settings` : t`Back`);

export function SettingsHeader({
  title,
  button,
  onPress,
  onTitlePress,
  action,
  pane = false,
  bare = false,
  style,
}: {
  title: string;
  button: HeaderButton;
  onPress: () => void;
  /** A press on the title that nothing hints at (Account's way to the developer screen). */
  onTitlePress?: () => void;
  /** The page's own act (the web's pane: beside the button). */
  action?: HeaderAction | undefined;
  pane?: boolean;
  /** A phone's first page: the large title alone, under the row `SettingsBar` draws over the page. */
  bare?: boolean;
  style?: ViewStyleProp;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const label = buttonLabel(button);
  // the web's pane keeps an X for both (its tabs are beside it); a phone's row draws Back as a chevron (`SettingsBar`)
  const glyph = CLOSE;
  return (
    <View style={[styles.row, pane && styles.paneRow, style]} testID="settings-header">
      <Text
        variant={pane ? "title.2" : "title.large"}
        accessibilityRole="header"
        numberOfLines={pane ? 1 : undefined}
        style={[styles.title, onTitlePress && QUIET_PRESS]}
        {...quietPress(onTitlePress)}
      >
        {title}
      </Text>
      {bare ? null : pane && action ? (
        <PressableScale
          onPress={action.onPress}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={action.label}
          hitSlop={6}
          testID={action.testID ?? "settings-action"}
          style={[styles.round, { backgroundColor: colors.bg.muted }]}
        >
          <SymbolView name={action.icon as never} size={18} weight="medium" tintColor={colors.text.secondary} />
        </PressableScale>
      ) : null}
      {bare ? null : pane ? (
        <PressableScale
          onPress={onPress}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={label}
          hitSlop={6}
          testID={`settings-${button}`}
          style={[styles.round, { backgroundColor: colors.bg.muted }]}
        >
          <SymbolView name={glyph} size={18} weight="medium" tintColor={colors.text.secondary} />
        </PressableScale>
      ) : (
        <GlassIconButton symbol={glyph.ios} fallback={glyph.android} label={label} onPress={onPress} testID={`settings-${button}`} />
      )}
    </View>
  );
}

/**
 * Whether a phone's page shows the bar: 0 (the page's own large title) to 1 (the bar), eased on a clock from the moment the page's scroll edge
 * (`progress`, nav/useScrollEdge) crosses the switch, either way. Watched and written on the UI thread: a scroll re-renders nothing.
 */
export function useHeaderSwitch(progress: SharedValue<number>): SharedValue<number> {
  const shown = useSharedValue(0);
  useAnimatedReaction(
    () => progress.get() >= COLLAPSE_PROGRESS,
    (bar, was) => {
      if (bar !== was) shown.set(withTiming(bar ? 1 : 0, { duration: ms(SWITCH_MS), easing: ease.out }));
    },
  );
  return shown;
}

/**
 * A phone's header row, which stays as the page scrolls: over the page, after its scroller.
 * - Settings' first page (`close`): the X at the row's end; the title comes in small on the row once the page's own large title has gone (`shown`, the
 *   page's `useHeaderSwitch`), for the eye only: screen readers keep the page's own header and are not told it twice.
 * - A page opened from another (`back`): Back at the row's start, the title in the row's middle all the time (the page's header, for screen readers too),
 *   and the page's act at the end where it has one.
 * - The ground is the page's own colour (the header fade, ui/EdgeFade), whole down to the row's foot and eased away under it, coming in as `ground` (0 to 1)
 *   does: no band, no line, no blur.
 * - `column` is the page's column, so the row's buttons stand at the edges of the page's own words at every width.
 */
export function SettingsBar({
  title,
  button,
  onPress,
  shown,
  ground,
  color,
  column,
  action,
  onTitlePress,
}: {
  title: string;
  button: HeaderButton;
  onPress: () => void;
  /** The small title's switch (Settings' first page). */
  shown: SharedValue<number>;
  /** How far the ground has come in, 0 to 1: the switch on the first page, the scroll edge on the others. */
  ground: SharedValue<number>;
  /** The page's ground: what the header dissolves the page into. */
  color: string;
  column?: ViewStyleProp;
  action?: HeaderAction | undefined;
  /** A press on the title that nothing hints at (Account's way to the developer screen): a page opened from another has its title here. */
  onTitlePress?: (() => void) | undefined;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const bar = barGeometry(rowTop(insets), layout.hit, MAX_HOLD_SHARE);
  const back = button === "back";
  const small = useAnimatedStyle(() => ({ opacity: back ? 1 : smallOpacity(shown.get()) }));
  const close = (
    <GlassIconButton
      symbol={back ? BACK.ios : CLOSE.ios}
      fallback={back ? BACK.android : CLOSE.android}
      label={buttonLabel(button)}
      onPress={onPress}
      testID={`settings-${button}`}
    />
  );
  const act = action ? (
    <GlassIconButton
      symbol={action.icon.ios}
      fallback={action.icon.android}
      label={action.label}
      onPress={action.onPress}
      testID={action.testID ?? "settings-action"}
    />
  ) : (
    <View style={styles.slot} />
  );
  return (
    <View pointerEvents="box-none" style={[styles.bar, { height: bar.fade }]} testID="settings-bar">
      <EdgeFade edge="top" color={color} progress={ground} strip={bar.solid} height={bar.fade} style={StyleSheet.absoluteFill} />
      <View pointerEvents="box-none" style={[styles.barGutter, { marginTop: bar.top }]}>
        <View pointerEvents="box-none" style={[styles.barRow, column]}>
          <Animated.View
            pointerEvents={back && onTitlePress ? "auto" : "none"}
            {...(back ? null : ({ accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as object))}
            style={[styles.small, small]}
          >
            <Text
              variant="headline"
              numberOfLines={1}
              {...(back ? { accessibilityRole: "header" as const } : null)}
              style={back && onTitlePress ? QUIET_PRESS : undefined}
              {...(back ? quietPress(onTitlePress) : {})}
            >
              {title}
            </Text>
          </Animated.View>
          {back ? close : <View style={styles.slot} />}
          {back ? act : close}
        </View>
      </View>
    </View>
  );
}

/** The large title's fade as the header switches (the page wraps its `bare` header in an animated view with this). */
export function useLargeTitleFade(shown: SharedValue<number>) {
  return useAnimatedStyle(() => ({ opacity: largeOpacity(shown.get()) }));
}

/**
 * A press on a title that looks like any other: no highlight on iOS, and on the web a click rather than a press, as react-native-web gives
 * a pressable text the pointer; no selection either, which quick taps would make.
 */
function quietPress(onPress: (() => void) | undefined) {
  if (!onPress) return {};
  return Platform.OS === "web" ? ({ onClick: onPress } as object) : { onPress, suppressHighlighting: true };
}
const QUIET_PRESS = Platform.OS === "web" ? ({ userSelect: "none" } as const) : null;

const styles = StyleSheet.create({
  // the button's 44 pt circle and the title share one centre line; a title that wraps keeps the button on its middle
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: layout.hit, marginBottom: 8 },
  paneRow: { minHeight: 64, marginBottom: 0 },
  title: { flex: 1 },
  // an end of the row with nothing at it: its place is kept, so the title stays in the middle
  slot: { width: layout.hit, height: layout.hit },
  bar: { position: "absolute", top: 0, start: 0, end: 0 },
  // the page's own gutter, then its column (features/settings/parts `content`, `column`), so the button is where the row's slot is at every width
  barGutter: { paddingHorizontal: layout.gutter.compact },
  // the row's two ends: Back (or nothing) at the start, the page's act or the X at the end
  barRow: { width: "100%", alignSelf: "center", height: layout.hit, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  // centred on the row, clear of the button on its side and of the same room on the other, so it is centred on the page too
  small: { position: "absolute", top: 0, bottom: 0, start: layout.hit + 12, end: layout.hit + 12, alignItems: "center", justifyContent: "center" },
  round: { width: 32, height: 32, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
});
