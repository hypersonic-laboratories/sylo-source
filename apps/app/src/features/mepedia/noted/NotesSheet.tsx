/**
 * All notes: every note kept about you, in a sheet over the globe (Mepedia → All notes, /notes). The globe is always the tab's
 * only front (../MepediaScreen); this sheet comes up over it and goes back down, and the globe is where it was. The owner: "All notes
 * should be a bottom sheet; the globe is always standard. All notes should be way more minimal and a cleaner surface."
 *
 *   ━━━                                                    the grabber (the phone)
 *   Notes
 *   [ ⌕ Search                                       ]     only where there are notes enough to search (./view SEARCH_FROM)
 *   Prefers the aisle seat on long flights                 the note, whole
 *   ( ✈ Lisbon trip )                                      who or what it is about, where it names any (./SubjectChips)
 *   ─────────────────────────────────────────────
 *   Allergic to penicillin                                 press a note: it opens in its own sheet (./FactSheet): edit, mark, forget
 *
 * - Every platform: the shared DetailSheet (@/ui), a bottom sheet with a grabber on a phone and a card on a wide window, the globe blurred under
 *   it; a swipe down, Escape or the backdrop closes it. The ROOT stack presents the route (app/_layout.tsx, `detailOptions`), so it comes up
 *   over the globe on every platform. The sheet opens only where the pages are the list's notes (`pages.notes`); anywhere else it goes back
 *   to the globe (`NotesSheet` below). The old address, /mepedia/notes, still leads here (app/(app)/mepedia/notes.tsx).
 * - What it says is worked out in ./sheet-view: one flat list, newest first; no section titles, counts, filters or explanations; where
 *   there is nothing to list, one short line, with Try again only where it can help.
 * - On the phone the facts are a virtualized list (LegendList, as Chat's transcript is): of up to 2,000 facts only those on screen are
 *   drawn, each row a component of its own with handlers that stay the same, so opening one redraws that row and the one closing; the
 *   rows are worked out again only when the lines or what is said of them change (./sheet-view `newSheetMemo`).
 * - The list's own logic, unchanged: its source keeps it current (a note your Sylo adds, corrects or forgets in Chat shows here in place);
 *   lines that arrive above the ones being read wait until the reader is back at the top; what a read found and what became of the last thing asked are said once (aloud, or as a toast).
 * - Adding a note is the + in the header (../header), which carries you to Chat; importing, exporting, What Sylo keeps and Forget everything are in Memory
 *   (../MemoryScreen). None of them is repeated here.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, layout, radius, typeScale, useTheme } from "@/design";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, DetailSheet, PressableScale, Text, useSheetClose } from "@/ui";
import { PlaceList } from "@/ui/list-place/PlaceList";
import { Skeleton, SkeletonText } from "@/ui/Skeleton";
import { Toast } from "@/ui/Toast";
import { useFontScale } from "../../../ui/useFontScale";
import { useWatchSources } from "../sources/use-sources";
import { useLeaveSheet } from "./leave-sheet";
import { NotedRow } from "./NotedRow";
import { newSheetMemo, sheetTitle } from "./sheet-view";
import type { NotedDoing, NotedSource } from "./source";
import { setDevNoted, useMepediaSource, useNotedState } from "./use-noted";
import { heldBelow, type NotedRowView, notedSays, saidWords } from "./view";

const WEB = Platform.OS === "web";

/**
 * Down to the globe: back where the sheet came up over it; where nothing is under the sheet (a link straight to it), the globe in its
 * place. Never a replace while something is under it: at the root that would put a second app beneath the first.
 */
function backToGlobe() {
  if (router.canGoBack()) router.back();
  else router.replace("/mepedia" as Href);
}

export function NotesSheet() {
  // dev, in the sample-data build only: `?noted=<state>` stands the sheet on a pretend session in that state, as the globe does
  const { noted } = useLocalSearchParams<{ noted?: string }>();
  useLayoutEffect(() => setDevNoted(noted), [noted]);
  const notes = useMepediaSource().pages.notes;
  const { leaving, close } = useSheetClose("/mepedia" as Href);
  // only where the pages are the list's notes: anywhere else (a source with no list, a stale link) the sheet goes back to the globe. A
  // dev link that stands the list on a state (`?noted=<state>`) waits for its first frame rather than leaving before it has.
  const standing = __DEV__ && typeof noted === "string" && noted !== "";
  const away = notes === undefined && !standing;
  useEffect(() => {
    if (away) backToGlobe();
  }, [away]);
  if (notes === undefined) return null;
  return <Sheet source={notes} leaving={leaving} onClose={() => close()} />;
}

/**
 * The same facts as a segment of the tab's front (../front): the list without the sheet around it, its title or the bar offering a forgotten
 * fact back, which float over the tab (./NotesOver) whichever segment is in front.
 */
export function FactsPane({ source }: { source: NotedSource }) {
  return <Sheet source={source} leaving={false} onClose={() => undefined} inline />;
}

function Sheet({ source, leaving, onClose, inline = false }: { source: NotedSource; leaving: boolean; onClose: () => void; inline?: boolean }) {
  useLanguageUpdates();
  const { openRoute, leaveThen } = useLeaveSheet();
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const name = useAgentName();
  const now = useNow();
  const state = useNotedState(source);
  const does = source.does;
  const [query, setQuery] = useState("");
  const [showFaded, setShowFaded] = useState(false);
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [toast, setToast] = useState<string | null>(null);
  // a fade's toast carries Undo, which brings that note back from Faded
  const [faded, setFaded] = useState<string | undefined>(undefined);

  // lines that arrive above the ones being read wait until the reader is back at the top (./view heldBelow)
  const [away, setAway] = useState(false);
  const drawn = useRef<readonly string[]>([]);
  const lines = useMemo(() => heldBelow(state.lines, drawn.current, away), [state.lines, away]);
  // worked out again only when the lines, what is said of them or the sheet's own options change: never for an op's progress alone
  const [sheetOf] = useState(newSheetMemo);
  const { view, sheet } = sheetOf(lines === state.lines ? state : { ...state, lines }, { name, now, query, can: does !== undefined, faded: showFaded });
  // the last faded fact brought back leaves nothing to look at: back to the facts
  const noFaded = showFaded && view.faded?.count === 0;
  useEffect(() => {
    if (noFaded) setShowFaded(false);
  }, [noFaded]);
  // where a fact came from is listed, and kept current, for as long as the sheet is
  const sources = useMepediaSource().sources;
  useWatchSources(sources);
  const hasSources = sources !== undefined;

  // read as the sheet comes up, where the last read didn't land (a list that is held is kept current without asking)
  useEffect(() => {
    void source.refresh();
  }, [source]);

  // what a read found, said aloud when it ends
  const heard = useRef(state);
  useEffect(() => {
    const said = notedSays(heard.current, state, name);
    heard.current = state;
    if (said) announce(said, { assertive: state.status === "unreachable" });
  }, [state, name]);

  // what became of the last thing asked, said once: a toast where the sheet has no other words for it, and aloud
  const saidSeq = useRef(state.said?.seq);
  useEffect(() => {
    const said = state.said;
    if (said === undefined || said.seq === saidSeq.current) return;
    saidSeq.current = said.seq;
    // the tab's own bar says it (./NotesOver)
    if (inline) return;
    const { words, toast: shows } = saidWords(said);
    setFaded(said.kind === "faded" ? said.line : undefined);
    if (shows) setToast(words);
    else announce(words);
  }, [state.said, inline]);
  const undoFade = faded === undefined ? undefined : state.lines.find((line) => line.id === faded);

  // the rows' handlers, the same for as long as the sheet is up, so a row redraws only when its own fact, receipt or open state does
  const toggle = useCallback((id: string) => setOpen((was) => (was === id ? undefined : id)), []);
  const leave = useRef(leaveThen);
  useEffect(() => {
    leave.current = leaveThen;
  }, [leaveThen]);
  // what the rows read beside their own fact: the virtualized list draws them again when it changes
  const rowsDrawnWith = useMemo(() => ({ open, doing: state.doing, name }), [open, state.doing, name]);
  const rowOf = (row: NotedRowView, first: boolean) => (
    <SheetRow key={row.id} row={row} first={first} name={name} doing={state.doing?.get(row.id)} open={open === row.id} onToggle={toggle} />
  );

  const foot = WEB ? 16 : insets.bottom + 12;

  const more = sheet.more ? (
    <View style={styles.more}>
      <Button
        variant="secondary"
        label={sheet.more.label}
        block={false}
        haptic="select"
        loading={sheet.more.loading}
        disabled={sheet.more.busy}
        onPress={source.loadMore}
        accessibilityHint={t`Loads the facts before these`}
      />
    </View>
  ) : null;
  // on the phone's sheet the rows are a virtualized list under this head; inline and on the web, a plain list inside it
  const listed = !inline && !WEB;
  // the sheet's list room: most of the window, so a long list has height to scroll in
  const room = Math.round(Math.min(winH * 0.72, 720));
  const body = (
    <View style={styles.body}>
      {inline ? null : (
        <Text variant="title.2" accessibilityRole="header">
          {sheetTitle()}
        </Text>
      )}
      <Skeleton loading={sheet.loading} label={sheet.loadingLabel} bones={<SheetBones />}>
        {sheet.line !== undefined ? (
          <View style={styles.empty}>
            <Text variant="body" color="secondary" accessibilityLiveRegion="polite" aria-live="polite">
              {sheet.line}
            </Text>
            {sheet.again ? <Again {...sheet.again} onPress={() => void source.refresh()} /> : null}
          </View>
        ) : (
          <View>
            {sheet.behind ? (
              <View style={styles.behind}>
                <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" aria-live="polite" style={styles.behindWords}>
                  {sheet.behind}
                </Text>
                {sheet.again ? <Again {...sheet.again} onPress={() => void source.refresh()} /> : null}
              </View>
            ) : null}
            {sheet.faded || (hasSources && !inline) ? (
              <View style={styles.links}>
                {hasSources && !inline ? (
                  <Again label={t`Sources`} busy={false} hint={t`Shows where your facts came from`} onPress={() => openRoute("/mepedia/sources" as Href)} />
                ) : null}
                {sheet.faded ? (
                  <Again label={sheet.faded.label} busy={false} hint={sheet.faded.hint} onPress={() => setShowFaded(!sheet.faded?.showing)} />
                ) : null}
              </View>
            ) : null}
            {sheet.search ? <SearchField value={query} onChange={setQuery} placeholder={sheet.search.placeholder} hint={sheet.search.hint} /> : null}
            {sheet.nothing ? (
              <Text variant="body" color="secondary" accessibilityLiveRegion="polite" aria-live="polite" style={styles.nothing}>
                {sheet.nothing}
              </Text>
            ) : null}
            {listed ? null : (
              <>
                <View role="list" style={styles.list}>
                  {sheet.rows.map((row, i) => rowOf(row, i === 0))}
                </View>
                {more}
              </>
            )}
          </View>
        )}
      </Skeleton>
    </View>
  );

  const over = (
    <>
      <Toast
        message={toast}
        onDone={() => setToast(null)}
        bottom={foot}
        {...(undoFade === undefined
          ? {}
          : {
              action: {
                label: t`Undo`,
                onPress: () => {
                  does?.weigh(undoFade, { faded: false });
                  setToast(null);
                },
              },
            })}
      />
    </>
  );

  if (inline) return body;
  return (
    <DetailSheet label={sheetTitle()} docks leaving={leaving} onDismiss={onClose} maxWidth={520} scroll={false}>
      {/* a room of its own height: the list scrolls inside it, and the toast floats over its foot */}
      <View collapsable={false} style={{ height: room }}>
        {listed ? (
          <PlaceList
            style={styles.fill}
            data={sheet.rows}
            keyExtractor={rowKey}
            renderItem={({ item, index }: { item: NotedRowView; index: number }) => rowOf(item, index === 0)}
            extraData={rowsDrawnWith}
            // a row keeps what it alone holds (a sensitive fact shown on this visit): rows are never reused for another fact
            recycleItems={false}
            estimatedItemSize={ROW_ESTIMATE}
            ListHeaderComponent={body}
            ListFooterComponent={more}
            role="list"
            // iOS: the search field stays above the keyboard
            automaticallyAdjustKeyboardInsets
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={64}
            onScroll={(e) => {
              const down = e.nativeEvent.contentOffset.y > AWAY;
              if (down !== away) setAway(down);
            }}
            contentContainerStyle={[styles.sheet, { paddingBottom: insets.bottom + 24 }]}
          />
        ) : (
          <ScrollView alwaysBounceVertical={false} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.sheet, { paddingBottom: 24 }]}>
            {body}
          </ScrollView>
        )}
        {over}
      </View>
    </DetailSheet>
  );
}

const rowKey = (row: NotedRowView) => row.id;

/**
 * One fact of the sheet: the list's own row, plain, redrawn only when what it shows changes. Its handlers take the fact's id from it, so
 * the sheet hands every row the same two.
 */
const SheetRow = memo(function SheetRow({
  row,
  first,
  name,
  doing,
  open,
  onToggle,
}: {
  row: NotedRowView;
  first: boolean;
  name: string;
  doing: NotedDoing | undefined;
  open: boolean;
  onToggle: (id: string) => void;
}) {
  return <NotedRow row={row} first={first} plain name={name} doing={doing} open={open} onToggle={() => onToggle(row.id)} />;
});

/** Reading again: a quiet word that takes no press while a read is on its way. */
function Again({ label, busy, onPress, hint }: { label: string; busy: boolean; onPress: () => void; hint?: string }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={busy ? undefined : onPress}
      disabled={busy}
      haptic="select"
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: busy }}
      style={styles.again}
    >
      <Text variant="subheadline.strong" style={{ color: busy ? colors.text.tertiary : colors.text.link }}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** The sheet's search: through the notes on this device, as you type. */
function SearchField({ value, onChange, placeholder, hint }: { value: string; onChange: (q: string) => void; placeholder: string; hint: string }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const fontScale = useFontScale();
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.search, { backgroundColor: colors.bg.sheetWell }, focused && { boxShadow: elevation.fieldFocus }]} accessibilityRole="search">
      <SymbolView
        name={{ ios: "magnifyingglass", android: "search", web: "search" }}
        size={Math.round(17 * Math.min(2, Math.max(1, fontScale)))}
        weight="medium"
        tintColor={colors.text.tertiary}
      />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.text.tertiary}
        accessibilityLabel={t`Search your facts`}
        accessibilityHint={hint}
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        clearButtonMode="never"
        enterKeyHint="search"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[styles.input, { color: colors.text.primary }]}
      />
      {value ? (
        <PressableScale onPress={() => onChange("")} pressScale="pressSmall" accessibilityLabel={t`Clear search`} hitSlop={10} style={styles.clear}>
          <SymbolView name={{ ios: "xmark.circle.fill", android: "cancel", web: "cancel" }} size={17} tintColor={colors.text.tertiary} />
        </PressableScale>
      ) : null}
    </View>
  );
}

/** The sheet while its first read is on its way: a few notes where they will be. */
function SheetBones(): ReactNode {
  return (
    <View style={styles.list}>
      {BONES.map((width, i) => (
        <View key={i} style={styles.bone}>
          <SkeletonText variant="body" lines={1} widths={[width]} />
        </View>
      ))}
    </View>
  );
}

/** The bones' lines, as wide as notes tend to be. */
const BONES = ["78%", "92%", "54%", "84%"] as const;
/** pt the bar that offers a forgotten note back takes over the foot at the least (one line of words, and the gap over it). */
/** Scrolled further than this (pt), the reader is down the list: notes that arrive above the first one drawn wait. */
const AWAY = 8;
/** pt a fact's row tends to take (a line or two of words, with room around them): where the list guesses rows not yet drawn. */
const ROW_ESTIMATE = 64;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sheet: { paddingHorizontal: 24, paddingTop: 4 },
  body: { gap: 12 },
  empty: { gap: 4, alignItems: "flex-start" },
  behind: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, minHeight: layout.hit },
  behindWords: { flexShrink: 1 },
  links: { flexDirection: "row", flexWrap: "wrap", columnGap: 20 },
  again: { minHeight: layout.hit, justifyContent: "center" },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: layout.hit,
    paddingHorizontal: 12,
    marginBottom: 4,
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: WEB ? 10 : 8,
    fontSize: typeScale.body.fontSize,
    lineHeight: typeScale.body.lineHeight,
    fontFamily: typeScale.body.fontFamily,
    ...(WEB ? ({ outlineStyle: "none" } as object) : null),
  },
  clear: { width: 28, height: 28, alignItems: "center", justifyContent: "center", marginEnd: -6 },
  nothing: { marginTop: 12 },
  list: { marginTop: 0 },
  bone: { paddingVertical: 12 },
  more: { marginTop: 16, alignItems: "center" },
});
