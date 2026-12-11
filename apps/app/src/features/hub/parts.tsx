/**
 * The pieces the Hub's home is made of (hub B, "Shelves"): the header, a shelf's heading, the one row, a story's card and the dots under
 * the stories. Each is the mockups' markup in React Native, with the mockups' numbers.
 */
import type { ReactNode } from "react";
import { Image, Platform, StyleSheet, TextInput, View } from "react-native";

import { navMaterial, radius, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Clay, PressableScale } from "@/ui";
import { auditThis } from "./ask";
import type { HubEntry } from "./catalogue";
import { useGutter, useWide } from "./frame";
import { gutterFor } from "./gutter";
import { HEADER_TOP, ROUND } from "./header-edge";
import { ChevronLeft, SearchIcon } from "./icons";
import { linkHit, linkRowRoom } from "./link-hit";
import { LinkHit } from "./link-hit-box";
import { Disc, SoftFill, T, Tile, TYPE, WASH_ORDER, WashFill, type WashName } from "./look";
import { dateOf } from "./page-text";
import { PREVIEW_LINES } from "./preview";
import { PreviewTag } from "./preview-tag";
import { seeReport } from "./report";
import { KIND_LABEL } from "./shelves";
import { reportLink } from "./source";
import type { HubActions } from "./use-actions";
import { HUB_LINES } from "./words";

const web = Platform.OS === "web";

/**
 * A round control, flat: the opaque tonal surface with a rim and nothing blurred behind it (as the chat header's circles, ui/glassStyle.ts `solid`). The row is
 * pinned over the page now, so a translucent or blurred circle would show the page moving under it.
 */
export function RoundButton({
  onPress,
  label,
  hint,
  children,
  testID,
}: {
  onPress: () => void;
  label: string;
  hint?: string;
  children: React.ReactNode;
  testID?: string;
}) {
  const { colors, isDark } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      testID={testID}
      pressScale="pressSmall"
      style={[styles.round, { backgroundColor: navMaterial.tonal[isDark ? 1 : 0], boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]}
      hitSlop={4}
    >
      {children}
    </PressableScale>
  );
}

/**
 * The row of round controls every screen of the Hub draws for its own top: Back at the start on a page under the home, and Search at the end where
 * the screen has one. The home on a phone has Chat's own header instead, as every tab does (./HubHome.tsx, nav/TabHeader.tsx): the sidebar's ☰, your
 * Sylo's bust and name pill, and the search circle. The bar holds apps only, so that is where the Hub's sidebar opens.
 */
export function Header({ onBack, onSearch }: { onBack?: () => void; onSearch?: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const wide = useWide();
  return (
    <View style={[styles.header, wide && styles.headerWide]}>
      <View style={styles.headerEnd}>
        {onBack === undefined ? null : (
          <RoundButton onPress={onBack} label={HUB_LINES.back} testID="hub-back">
            <ChevronLeft color={colors.text.primary} />
          </RoundButton>
        )}
      </View>
      {onSearch === undefined ? null : (
        <RoundButton onPress={onSearch} label={HUB_LINES.searchLabel} testID="hub-search">
          <SearchIcon size={22} color={colors.text.primary} />
        </RoundButton>
      )}
    </View>
  );
}

/** What the card at the foot of the page says was done: Sylo's audit, or, for an entry from the community, the checks or the maintainer (hub spec, rule 10). */
const auditTitle = (entry: HubEntry): string =>
  entry.review === "checked"
    ? HUB_LINES.checkedOn(dateOf(entry.reviewed))
    : entry.review === "maintainer"
      ? HUB_LINES.maintainerOn(dateOf(entry.reviewed))
      : HUB_LINES.auditedOn(dateOf(entry.reviewed));

/**
 * The card that closes the Hub's home and every item's page: Sylo's audit, the same for every item, so it is its own card and not part of Safety. On a page it
 * says when, what was found and that anyone can audit it, with the person's own audit one tap away; the home says it of the whole Hub. The source's link is the
 * page's own Source row and What's inside, never here.
 */
export function Audit({ entry, flush = false }: { entry?: HubEntry; flush?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const gutter = useGutter();
  return (
    <View style={[styles.audit, { marginHorizontal: flush ? 0 : gutter, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]} testID="hub-reviewed">
      <SoftFill />
      <Clay name="shield" size={64} />
      <View style={styles.auditWords}>
        <T kind="rowTitle">{entry === undefined ? HUB_LINES.auditedTitle : auditTitle(entry)}</T>
        <T kind="foot" tone="secondary">
          {entry === undefined
            ? HUB_LINES.auditedHome
            : entry.review === "checked"
              ? HUB_LINES.checkedFound
              : entry.review === "maintainer"
                ? HUB_LINES.maintainerFound
                : HUB_LINES.auditedFound}
        </T>
        {entry === undefined ? null : (
          <View style={styles.auditButton}>
            {reportLink(entry.report) === undefined ? (
              <Button
                label={HUB_LINES.auditThis}
                variant="soft"
                size="compact"
                block={false}
                accessibilityLabel={HUB_LINES.verbColonTitle(HUB_LINES.auditThis, entry.title)}
                onPress={() => auditThis(entry)}
                testID="hub-audit"
              />
            ) : (
              <Button
                label={HUB_LINES.seeReport}
                variant="soft"
                size="compact"
                block={false}
                accessibilityLabel={HUB_LINES.verbColonTitle(HUB_LINES.seeReport, entry.title)}
                onPress={() => seeReport(entry)}
                testID="hub-audit-report"
              />
            )}
          </View>
        )}
      </View>
    </View>
  );
}

/** The line "See all" is set on: tighter than body, so it sits on the heading's baseline. */
const SEE_ALL_LINE = 16;
/**
 * The room the two links of a shelf's head need above and below their lines (a slop never reaches past its row): the row is padded by it and takes it back with a
 * negative margin, so the heading is where it was. `pointerEvents` leaves the padding to whatever it overlaps; only the links take a press there.
 */
const HEAD_ROOM = linkRowRoom(TYPE.heading.lineHeight, SEE_ALL_LINE);

/** The search field of the Hub's pinned row, with its Cancel: the field is 38 and the row pads 8 either side, so the Cancel's wrapper holds its 44 inside it. */
export function SearchBar({ query, onQuery }: { query: string; onQuery: (next: string | undefined) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.search}>
      <View style={[styles.searchField, { backgroundColor: colors.bg.muted }]}>
        <SearchIcon size={16} color={colors.text.tertiary} />
        <TextInput
          value={query}
          onChangeText={onQuery}
          autoFocus
          placeholder={HUB_LINES.searchLabel}
          placeholderTextColor={colors.text.tertiary}
          accessibilityLabel={HUB_LINES.searchLabel}
          returnKeyType="search"
          testID="hub-search-field"
          style={[styles.searchInput, { color: colors.text.primary }]}
        />
      </View>
      <View style={linkRowRoom(TYPE.body.lineHeight)} pointerEvents="box-none">
        <PressableScale
          onPress={() => onQuery(undefined)}
          accessibilityRole="button"
          accessibilityLabel={HUB_LINES.cancel}
          testID="hub-search-cancel"
          hitSlop={linkHit(TYPE.body.lineHeight)}
        >
          <T kind="body" tone="link">
            {HUB_LINES.cancel}
          </T>
          <LinkHit height={TYPE.body.lineHeight} />
        </PressableScale>
      </View>
    </View>
  );
}

/** A shelf's heading: its name, a chevron, and "See all" at the far end. */
export function ShelfHead({
  title,
  onSeeAll,
  seeAll,
  pad = gutterFor(false),
  top = 36,
}: {
  title: string;
  onSeeAll?: () => void;
  seeAll?: string;
  pad?: number;
  top?: number;
}) {
  useLanguageUpdates();
  const inner = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <T kind="heading" accessibilityRole="header">
        {title}
      </T>
      <T kind="heading" tone="disabled">
        ›
      </T>
    </View>
  );
  return (
    <View
      style={[
        styles.shelfHead,
        {
          paddingHorizontal: pad,
          paddingTop: HEAD_ROOM.paddingVertical,
          // the gap under the head is 12 and stays 12: the room gives way on that side rather than reaching into the row below
          paddingBottom: Math.min(HEAD_ROOM.paddingVertical, 12),
          marginTop: top - HEAD_ROOM.paddingVertical,
          marginBottom: 12 - Math.min(HEAD_ROOM.paddingVertical, 12),
        },
      ]}
      pointerEvents="box-none"
    >
      {onSeeAll === undefined ? (
        inner
      ) : (
        <PressableScale
          onPress={onSeeAll}
          accessibilityRole="link"
          accessibilityLabel={HUB_LINES.seeAllLabel(title, seeAll ?? HUB_LINES.seeAll)}
          testID={`hub-shelf-${title}`}
          hitSlop={linkHit(TYPE.heading.lineHeight)}
        >
          {inner}
          <LinkHit height={TYPE.heading.lineHeight} />
        </PressableScale>
      )}
      {onSeeAll === undefined || seeAll === undefined ? null : (
        <PressableScale onPress={onSeeAll} accessibilityRole="link" accessibilityLabel={HUB_LINES.verbTitle(seeAll, title)} hitSlop={linkHit(SEE_ALL_LINE)}>
          <T kind="body" tone="link" style={{ lineHeight: SEE_ALL_LINE }}>
            {seeAll}
          </T>
          <LinkHit height={SEE_ALL_LINE} />
        </PressableScale>
      )}
    </View>
  );
}

/** One picture of an entry, in the shape its kind has: a clay tile for an app or a skill, a round creature for a soul. */
export function Picture({ entry, size }: { entry: HubEntry; size: number }) {
  return entry.kind === "soul" ? (
    <Disc uri={entry.picture} size={size} />
  ) : (
    <Tile uri={entry.picture} size={size} kind={entry.kind === "app" ? "app" : "skill"} />
  );
}

/**
 * The one row the Hub lists anything in (an app, a skill, a soul, your saved skills): a picture, a name, a line or two under it, and a button at the end. The
 * picture and the words together are one target that opens the item; the button beside it does the one thing it says. Every shelf, "See all" and search draws
 * this and nothing else, so no kind of item can be listed in a shape of its own.
 */
export function ShelfRow({
  picture,
  title,
  tag,
  said,
  note,
  onOpen,
  openLabel,
  button,
  testID,
  openTestID,
}: {
  picture: ReactNode;
  title: string;
  /** A small tag after the name (an app's "Research preview"): the name gives way to it. `said` is what a screen reader hears for it. */
  tag?: ReactNode;
  said?: string;
  note?: string;
  onOpen: () => void;
  /** What a screen reader says for the row (the title and the line, by default). */
  openLabel?: string;
  button: ReactNode;
  testID?: string;
  openTestID?: string;
}) {
  return (
    <View style={styles.row} testID={testID}>
      <PressableScale
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={openLabel ?? [title, said, note].filter((words) => words !== undefined && words !== "").join(". ")}
        testID={openTestID}
        containerStyle={styles.rowOpen}
        style={styles.rowFace}
        pressScale="pressLarge"
      >
        {picture}
        <View style={styles.grow}>
          {tag === undefined ? (
            <T kind="rowTitle" lines={1}>
              {title}
            </T>
          ) : (
            <View style={styles.rowName}>
              <T kind="rowTitle" lines={1} style={styles.rowNameWords}>
                {title}
              </T>
              {tag}
            </View>
          )}
          {note === undefined ? null : (
            <T kind="foot" tone="tertiary" lines={2}>
              {note}
            </T>
          )}
        </View>
      </PressableScale>
      <View style={styles.rowButton}>{button}</View>
    </View>
  );
}

/** An entry as a row: its picture in the shape of its kind, its name and line, and its own button. */
export function EntryRow({
  entry,
  actions,
  size = 62,
  onOpen,
  testID,
  note,
}: {
  entry: HubEntry;
  actions: HubActions;
  size?: number;
  onOpen: () => void;
  testID?: string;
  /** A line to show under the name instead of the entry's own, such as how a skill is kept. */
  note?: string;
}) {
  return (
    <ShelfRow
      picture={<Picture entry={entry} size={size} />}
      title={entry.title}
      // the Hub's apps are what is in preview: each says so beside its name (./preview-tag.tsx)
      {...(entry.kind === "app" ? { tag: <PreviewTag testID={`hub-row-preview-${entry.id}`} />, said: PREVIEW_LINES.tag } : null)}
      note={note ?? entry.subtitle}
      onOpen={onOpen}
      button={<EntryButton entry={entry} actions={actions} />}
      testID={testID}
      openTestID={`hub-row-${entry.id}`}
    />
  );
}

/** The word of a button as a test id: "Try", "Add", "Remove" are try, add and remove. */
const verbOf = (label: string): string => label.toLowerCase().replace(/\s+/g, "-");

/**
 * The button of an entry, the same on every shelf, card and page: its verb (Add, Try, Use) until the person has it, then Remove (Stop using, for a soul) in the
 * same place, in the colour of what it takes away.
 */
export function EntryButton({
  entry,
  actions,
  primary = false,
  size = "compact",
}: {
  entry: HubEntry;
  actions: HubActions;
  primary?: boolean;
  size?: "compact" | "default";
}) {
  useLanguageUpdates();
  const label = actions.label(entry);
  const has = actions.has(entry) && label !== HUB_LINES.update;
  return (
    <Button
      label={label}
      variant={has ? "danger" : primary ? "accent" : "soft"}
      size={size}
      block={false}
      disabled={!actions.enabled(entry)}
      accessibilityLabel={HUB_LINES.verbTitle(label, entry.title)}
      onPress={() => actions.press(entry)}
      testID={`hub-${verbOf(label)}-${entry.id}`}
    />
  );
}

/** The dots under the stories: the one in view is the darker. */
export function Dots({ count, at }: { count: number; at: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  if (count < 2) return null;
  return (
    <View style={styles.dots} accessible accessibilityRole="image" accessibilityLabel={HUB_LINES.storyOf(at + 1, count)}>
      {Array.from({ length: count }, (_, i) => (
        // the dots are a position, never a list that reorders
        <View key={i} style={{ width: 6, height: 6, borderRadius: 9, backgroundColor: i === at ? colors.text.secondary : colors.border.default }} />
      ))}
    </View>
  );
}

/** One story: art on a soft wash, and under it a glass bar with the entry and its button. */
export function StoryCard({
  entry,
  actions,
  index,
  width,
  height = 236,
  onOpen,
}: {
  entry: HubEntry;
  actions: HubActions;
  index: number;
  /** Points; the width of the space it is in when left out. */
  width?: number;
  height?: number;
  onOpen: () => void;
}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const wash: WashName = WASH_ORDER[index % WASH_ORDER.length] ?? "sky";
  const story = entry.story;
  if (story === undefined) return null;
  return (
    <View style={[styles.card, { width: width ?? "100%", height, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]} testID={`hub-story-${entry.id}`}>
      <WashFill name={wash} id={`wash-${entry.id}`} />
      <PressableScale
        onPress={onOpen}
        // the art is for a finger only: the bar under it opens the same entry, so a screen reader and the Tab key stop once
        accessible={false}
        focusable={false}
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        containerStyle={StyleSheet.absoluteFill}
        style={StyleSheet.absoluteFill}
        pressScale="pressLarge"
      >
        <Image source={{ uri: story.picture }} resizeMode="contain" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors />
      </PressableScale>
      <View
        style={[
          styles.bar,
          { backgroundColor: isDark ? "#16161A" : "rgba(255,255,255,.6)" },
          isDark ? { boxShadow: "inset 0 1px 0 rgba(255,255,255,.07)" } : null,
          web && !isDark ? ({ backdropFilter: "blur(24px) saturate(160%)" } as object) : null,
        ]}
      >
        {/* the bar's picture and name open the entry as its row's do; its button acts */}
        <PressableScale
          onPress={onOpen}
          accessibilityRole="button"
          accessibilityLabel={HUB_LINES.storyLabel(story.title, entry.title, KIND_LABEL[entry.kind])}
          testID={`hub-story-open-${entry.id}`}
          containerStyle={styles.rowOpen}
          style={styles.barFace}
          pressScale="pressLarge"
        >
          <Picture entry={entry} size={40} />
          <View style={styles.grow}>
            <T kind="rowTitle" lines={1}>
              {entry.title}
            </T>
            <T kind="cap" tone="secondary" lines={1} style={{ fontWeight: "500" }}>
              {KIND_LABEL[entry.kind]}
            </T>
          </View>
        </PressableScale>
        <EntryButton entry={entry} actions={actions} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  round: { width: ROUND, height: ROUND, borderRadius: ROUND / 2, alignItems: "center", justifyContent: "center" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingTop: HEADER_TOP.phone },
  headerWide: { paddingHorizontal: 44, paddingTop: HEADER_TOP.wide },
  audit: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 30, padding: 16, borderRadius: 20, overflow: "hidden" },
  auditWords: { flex: 1, minWidth: 0, gap: 2 },
  auditButton: { flexDirection: "row", marginTop: 10 },
  headerEnd: { flexDirection: "row", alignItems: "center", gap: 10 },
  search: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  searchField: { flex: 1, minHeight: 38, borderRadius: radius.full, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14 },
  searchInput: { flex: 1, fontSize: typeScale.input.fontSize, minHeight: 38, padding: 0, outlineStyle: "none" } as object,
  shelfHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
  rowOpen: { flex: 1, minWidth: 0 },
  // the row's height is its face's padding, so a tap just above or below the words still opens the item
  rowFace: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 10 },
  rowButton: { flexDirection: "row" },
  grow: { flex: 1, minWidth: 0 },
  // the tag stands after the name where both fit, and under it where they do not (a phone's column beside the row's button): the name keeps its room
  rowName: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2 },
  rowNameWords: { flexShrink: 1 },
  barFace: { flexDirection: "row", alignItems: "center", gap: 10 },
  dots: { flexDirection: "row", gap: 6, justifyContent: "center", marginTop: 12 },
  card: { borderRadius: 20, overflow: "hidden" },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, paddingHorizontal: 14 },
});
