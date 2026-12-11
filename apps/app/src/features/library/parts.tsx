/**
 * The Library's smaller parts: the storage header, the search field, the filter chips (the phone)
 * and the empty state (its loading bones: LibraryBones).
 *
 *   ▓▓▓▓▓░░░░░░░░░░░░░░░░░░░░                 the pod's storage (the same numbers as Settings → Plan)
 *   1.2 GB of 5 GB used · 20 items here, 4.3 MB   ›
 *   ( 🔍 Search your Drive            ⓧ )
 *   ( All 20 ) ( Saved 6 ) ( Documents 6 ) ( Photos 4 ) ( Receipts 8 )
 */

import { plural, t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, forwardRef, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { cssEase, duration, layout, radius, type Style, typeScale, useTheme, type ViewStyleProp } from "@/design";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { bytes as storageBytes, usePlanStorage } from "@/features/settings/sparks";
import { useLanguageUpdates } from "@/i18n/Provider";
import { EmptyArt, type EmptyArtName, useEmptyArt } from "@/presence/media/EmptyArt";
import { Clay, PressableScale, Text } from "@/ui";
import type { ClayName } from "@/ui/assets";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { useFontScale } from "../../ui/useFontScale";
import { SLOW_AFTER } from "./library-store";
import { lineOpens, noticeOf, overageWords, trashFreesWords } from "./storage/model";
import { StorageBar } from "./storage/parts";
import { useStorageView } from "./storage/use";
import { useLibrary } from "./store";
import { useStorageKnown } from "./sync";
import { FILTERS, filterLabel, type LibraryFilter, type LibraryItem } from "./types";
import { NO_FOLDER, size } from "./words";

// ───────────────────────────────────────── the storage header

/**
 * What your pod holds, as Settings → Plan says it (one source: the plan), and this Library's share in
 * words. The whole line opens the breakdown of what is using the space (./storage/pages.tsx; on the wide web `onOpen` opens it in the inspector),
 * and Plan & Sparks, where storage and plans live, is one row down in it. Nearly full or full, the line says so in the words of `drive_full`.
 */
export function StorageHeader({
  items,
  parts = false,
  loading = false,
  open = false,
  onOpen,
  style,
}: {
  items: readonly LibraryItem[];
  /** The desktop shell's Drive: the meter shows the parts of what is kept, where your Sylo sends them (the phone's stays the one slim bar, the parts a tap away). */
  parts?: boolean;
  loading?: boolean;
  /** The breakdown is open beside the grid (the wide web's inspector): the line is its pressed button. */
  open?: boolean;
  /** Where a press goes: the wide web opens its inspector; the phone pushes the page. */
  onOpen?: () => void;
  style?: ViewStyleProp;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // a signed-in build draws the bar from your Sylo's own reading, never from the plan's sample before it
  const known = useStorageKnown();
  const { used, limit } = usePlanStorage();
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  const mine = items.reduce((n, i) => n + (i.kind === "link" ? 0 : i.file.bytes), 0);
  const usedWord = storageBytes(used);
  const limitWord = limit ? storageBytes(limit) : "";
  const pod = limit ? t`${usedWord} of ${limitWord} used` : t`${usedWord} used`;
  // nothing is let go to make room (rules 430 and 913): a Drive near its limit or at it says so, plainly, and where to make room
  const view = useStorageView();
  const notice = loading ? undefined : noticeOf(view, items);
  // what is kept past the plan, in the words the Storage page and the Plan row use (one builder), under the line in a paid and an unpaid Drive alike
  const past = loading ? undefined : overageWords(view?.overage);
  const frees = trashFreesWords(view);
  // the line opens the breakdown once your Sylo sends one; until then (every Sylo today) it opens Plan and Sparks, where it always went
  const breakdown = lineOpens(view) === "breakdown";
  const opens = breakdown && onOpen !== undefined;
  // while the list is on its way, only the plan's own number (never a made-up share of it)
  // a first read that keeps finding nothing to read says so, plainly, under the bones (never "Nothing here yet" for a Library nobody has looked in)
  const slow = useLibrary((s) => s.loading && s.misses >= SLOW_AFTER);
  const share = size(mine);
  const here = loading
    ? slow
      ? t`Taking longer than usual`
      : null
    : items.length
      ? plural(items.length, { one: `# item here, ${share}`, other: `# items here, ${share}` })
      : t`Nothing here yet`;
  const hereWord = here ?? "";
  // the line's place is kept (an empty line at its height) until the pod's number or this Library's own words come, so "Taking longer than usual" does not push the list down
  if (!known && !here) {
    return (
      <View style={style} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <View style={styles.storage}>
          <View style={styles.storageLine}>
            <Text variant="footnote" color="secondary" style={[styles.flex, styles.tabular]}>
              {"\u00A0"}
            </Text>
          </View>
        </View>
      </View>
    );
  }
  const line = (
    <PressableScale
      onPress={breakdown ? (onOpen ?? (() => router.push("/drive/storage" as Href))) : () => openSettingsPage("plan")}
      accessibilityRole={opens ? "button" : "link"}
      accessibilityState={opens ? { expanded: open } : undefined}
      accessibilityLabel={!known ? t`${hereWord}.` : here ? t`Your pod: ${pod}. ${hereWord}.` : t`Your pod: ${pod}.`}
      accessibilityHint={!breakdown ? t`Shows your plan and storage` : opens && open ? t`Closes what is using your space` : t`Shows what is using your space`}
      // the line is 40 dp tall on a phone; the slop makes it a 48 dp target without moving the list
      hitSlop={{ top: 4, bottom: 4 }}
      containerStyle={notice || past ? undefined : style}
      style={styles.storage}
    >
      {known ? (
        // the desktop shell's meter shows the five parts, the phone's stays the one slim bar (the parts are a tap away)
        parts && view?.parts ? (
          <StorageBar view={view} height={6} />
        ) : (
          <View style={[styles.bar, { backgroundColor: colors.bg.sunken }]}>
            <View
              style={[
                styles.barFill,
                {
                  width: `${pct}%`,
                  backgroundColor: view?.room === "full" ? colors.status.dangerSolid : view?.room === "near" ? colors.status.warningSolid : colors.accent.solid,
                },
              ]}
            />
          </View>
        )
      ) : null}
      <View style={styles.storageLine}>
        <Text variant="footnote" color="secondary" style={[styles.flex, styles.tabular]}>
          {!known ? here : !here ? pod : `${pod}\u00A0· ${here}`}
        </Text>
        <SymbolView
          name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
          size={12}
          weight="semibold"
          tintColor={colors.text.tertiary}
        />
      </View>
    </PressableScale>
  );
  if (!notice && !past) return line;
  const ink = notice?.room === "full" ? colors.status.dangerText : colors.status.warningText;
  return (
    <View style={style}>
      {line}
      {past ? (
        <Text variant="footnote" color="secondary" style={styles.tabular}>
          {past}
        </Text>
      ) : null}
      {notice ? (
        <Text variant="footnote" accessibilityRole="alert" style={{ color: ink }}>
          {`${notice.title} ${notice.body}`}
        </Text>
      ) : null}
      {notice && frees ? (
        <PressableScale
          testID="storage-empty-trash"
          accessibilityRole="link"
          accessibilityLabel={`${frees} ${t`Empty Trash`}`}
          onPress={() => router.push("/drive/trash?empty=1" as Href)}
          hitSlop={{ top: 4, bottom: 4 }}
        >
          <Text variant="footnote" color="secondary">
            {`${frees} `}
            <Text variant="footnote" style={{ color: colors.text.link }}>
              {t`Empty Trash`}
            </Text>
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

// ───────────────────────────────────────── search

export type SearchFieldProps = {
  value: string;
  onChange: (q: string) => void;
  /** The web's `/` key cap, shown while the field is empty and unfocused. */
  slashHint?: boolean;
  /** What the field is called, for the placeholder and a screen reader. Default: the Library's. */
  label?: string;
  style?: ViewStyleProp;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Keys inside the field (the wide web: ↓ moves into the grid, Esc leaves). */
  onKeyPress?: (key: string) => void;
};

/** The Library's search field: the list's own (Search is not a tab). On device, as you type. Settings' Connectors uses it too, with its own `label`. */
export const SearchField = forwardRef<ComponentRef<typeof TextInput>, SearchFieldProps>(function SearchField(
  { value, onChange, slashHint, label, style, onFocus, onBlur, onKeyPress },
  ref,
) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const fontScale = useFontScale();
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.search, { backgroundColor: colors.bg.sunken }, focused && { boxShadow: elevation.fieldFocus }, style]} accessibilityRole="search">
      {/* the glyph grows with the words, as a symbol set in their text style does (capped at 2×) */}
      <SymbolView
        name={{ ios: "magnifyingglass", android: "search", web: "search" }}
        size={Math.round(17 * Math.min(2, Math.max(1, fontScale)))}
        weight="medium"
        tintColor={colors.text.tertiary}
      />
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChange}
        placeholder={label ?? t`Search your Drive`}
        placeholderTextColor={colors.text.tertiary}
        accessibilityLabel={label}
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        clearButtonMode="never"
        enterKeyHint="search"
        onFocus={() => {
          setFocused(true);
          onFocus?.();
        }}
        onBlur={() => {
          setFocused(false);
          onBlur?.();
        }}
        onKeyPress={onKeyPress ? (e) => onKeyPress(e.nativeEvent.key) : undefined}
        style={[styles.input, { color: colors.text.primary }]}
      />
      {value ? (
        <PressableScale onPress={() => onChange("")} pressScale="pressSmall" accessibilityLabel={t`Clear search`} hitSlop={10} style={styles.clear}>
          <SymbolView name={{ ios: "xmark.circle.fill", android: "cancel", web: "cancel" }} size={17} tintColor={colors.text.tertiary} />
        </PressableScale>
      ) : slashHint && !focused ? (
        <View style={[styles.key, { borderColor: colors.border.default }]} aria-hidden>
          <Text variant="caption.strong" color="tertiary" maxFontSizeMultiplier={1.2}>
            /
          </Text>
        </View>
      ) : null}
    </View>
  );
});

// ───────────────────────────────────────── the filters, as chips

/** A chip as a screen reader says it ("Documents, 6"). */
export const chipSaid = (label: string, count: number): string => t`${label}, ${count}`;

export function FilterChips({
  filter,
  counts,
  onFilter,
  loading = false,
  gutter = layout.gutter.compact,
}: {
  filter: LibraryFilter;
  counts: Record<LibraryFilter, number>;
  onFilter: (f: LibraryFilter) => void;
  loading?: boolean;
  gutter?: number;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const scroller = useRef<ScrollViewInstance>(null);
  // where each chip sits (read from layout: a chip's width is its words), so the chosen one is never
  // left off the edge of a narrow phone (Receipts, or a link that arrives with a filter)
  const spots = useRef(new Map<LibraryFilter, { x: number; w: number }>());
  // what the chips are seen through: their own scroller (the page's column and its two gutters), which beside the sidebar is narrower than the window
  const seen = useRef(0);
  const reveal = (f: LibraryFilter, animated: boolean) => {
    const at = spots.current.get(f);
    if (!at) return;
    const view = (seen.current || width) - gutter * 2;
    if (at.x + at.w > view) scroller.current?.scrollTo({ x: at.x + at.w - view + gutter, animated });
    else if (at.x < gutter) scroller.current?.scrollTo({ x: 0, animated });
  };
  return (
    // the chips scroll to the screen's edge (content bleeds) but start on the gutter, as Mepedia's do
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[styles.chips, { paddingHorizontal: gutter }]}
      style={[styles.chipScroller, { marginHorizontal: -gutter }]}
      accessibilityRole="tablist"
      onLayout={(e) => {
        seen.current = e.nativeEvent.layout.width;
        // the chips lay out before their scroller does, and the column narrows when a pane docks beside it: the chosen one comes into view at each width
        reveal(filter, false);
      }}
    >
      {FILTERS.map((f) => {
        const on = filter === f;
        return (
          <PressableScale
            key={f}
            onLayout={(e) => {
              spots.current.set(f, { x: e.nativeEvent.layout.x, w: e.nativeEvent.layout.width });
              // a filter chosen before the chips laid out (a link, a dev route) comes into view at once
              if (f === filter) reveal(f, false);
            }}
            onPress={() => {
              onFilter(f);
              reveal(f, true);
            }}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={loading ? filterLabel(f) : chipSaid(filterLabel(f), counts[f])}
            hitSlop={6}
            style={[
              styles.chip,
              { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken, boxShadow: on ? `inset 0 0 0 1px ${colors.accent.border}` : undefined },
            ]}
          >
            <Text variant="subheadline.strong" style={{ color: on ? colors.accent.text : colors.text.primary }}>
              {filterLabel(f)}
            </Text>
            {/* counts only once the list is here (never a made-up 0 while it loads): the slot keeps its
                width meanwhile, so no chip changes size when they fade in */}
            <Animated.View
              style={[COUNT_FADE, { opacity: loading ? 0 : 1 }]}
              aria-hidden={loading}
              accessibilityElementsHidden={loading}
              importantForAccessibility={loading ? "no-hide-descendants" : "auto"}
            >
              <Text variant="subheadline" style={[styles.tabular, { color: on ? colors.accent.text : colors.text.tertiary }]}>
                {String(counts[f])}
              </Text>
            </Animated.View>
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}

// ───────────────────────────────────────── the Files filter's folders, as chips

/** The folders the stored files are in (a file's `path`), under the Files filter: Everything, then each folder with its count. */
export function FolderChips({
  folders,
  folder,
  onFolder,
  gutter = layout.gutter.compact,
  style,
}: {
  folders: readonly { folder: string; count: number }[];
  folder: string | undefined;
  onFolder: (folder: string | undefined) => void;
  gutter?: number;
  style?: ViewStyleProp;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  if (!folders.some((f) => f.folder !== NO_FOLDER)) return null;
  const all = folders.reduce((n, f) => n + f.count, 0);
  const chips: { key: string; value: string | undefined; label: string; count: number }[] = [
    { key: "all", value: undefined, label: t`Everything`, count: all },
    ...folders.map((f) => ({ key: `f:${f.folder}`, value: f.folder, label: f.folder === NO_FOLDER ? t`No folder` : f.folder, count: f.count })),
  ];
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[styles.chips, { paddingHorizontal: gutter }]}
      style={[styles.chipScroller, { marginHorizontal: -gutter }, style]}
      accessibilityRole="tablist"
      accessibilityLabel={t`Folders`}
    >
      {chips.map((c) => {
        const on = folder === c.value;
        return (
          <PressableScale
            key={c.key}
            onPress={() => onFolder(c.value)}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={chipSaid(c.label, c.count)}
            hitSlop={6}
            style={[
              styles.chip,
              { backgroundColor: on ? colors.accent.subtle : "transparent", boxShadow: `inset 0 0 0 1px ${on ? colors.accent.border : colors.separator}` },
            ]}
          >
            <Text variant="footnote" style={{ color: on ? colors.accent.text : colors.text.secondary }}>
              {c.label}
            </Text>
            <Text variant="footnote" style={[styles.tabular, { color: on ? colors.accent.text : colors.text.tertiary }]}>
              {String(c.count)}
            </Text>
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}

// ───────────────────────────────────────── empty

/** What this place is, what fills it, and one way forward. */
export function Empty({
  title,
  body,
  action,
  style,
  art: scene = "library-empty",
  clay = "files",
}: {
  title: string;
  body: string;
  action?: { label: string; onPress: () => void };
  style?: ViewStyleProp;
  /** The filmed scene, and the clay drawn when the creatures aren't filmed; the library's own by default. */
  art?: EmptyArtName;
  clay?: ClayName;
}) {
  const { colors } = useTheme();
  const art = useEmptyArt();
  return (
    <View style={[styles.empty, style]}>
      {art ? <EmptyArt name={scene} size={128} /> : <Clay name={clay} size={72} />}
      <Text variant="title.3" align="center" accessibilityRole="header" style={styles.emptyTitle}>
        {title}
      </Text>
      <Text variant="callout" color="secondary" align="center" lineBreakStrategyIOS="push-out" style={styles.emptyBody}>
        {body}
      </Text>
      {action ? (
        <PressableScale onPress={action.onPress} accessibilityRole="button" accessibilityLabel={action.label} style={styles.emptyAction}>
          <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
            {action.label}
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** The chips' counts fading in as the list lands (`quick`, a fade only: fine under Reduce Motion too). */
const COUNT_FADE = { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as unknown as Style;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  storage: { gap: 8, paddingVertical: 4 },
  storageLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  bar: { height: 6, borderRadius: 3, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 3 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: layout.hit,
    paddingHorizontal: 12,
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: Platform.OS === "web" ? 10 : 8,
    fontSize: typeScale.body.fontSize,
    lineHeight: typeScale.body.lineHeight,
    fontFamily: typeScale.body.fontFamily,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  clear: { width: 28, height: 28, alignItems: "center", justifyContent: "center", marginEnd: -6 },
  key: { minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 6, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  chipScroller: { flexGrow: 0 },
  chips: { gap: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 34, paddingHorizontal: 13, borderRadius: radius.full, borderCurve: "continuous" },
  empty: { alignItems: "center", paddingTop: 32, paddingBottom: 16 },
  emptyTitle: { marginTop: 16 },
  emptyBody: { marginTop: 6, maxWidth: 340 },
  emptyAction: { minHeight: layout.hit, justifyContent: "center", paddingHorizontal: 12, marginTop: 6 },
});
