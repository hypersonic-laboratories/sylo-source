/**
 * The search's screen, apart from what it searches: a field, pills under it, and as you type (a beat after you stop) the results of each kind in
 * its own section, the words found in bold. The app's one search (./Search) and Remote's own (../../apps/code/search/CodeSearch) are this frame
 * over different sources, so they look and behave alike: the same field, pills, rows, keyboard and Escape. A phone draws it over the whole screen,
 * the field under the status bar and the results riding the keyboard; a desktop as a panel in the middle.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, FlatList, Keyboard, Platform, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { KeyboardAvoidingView, KeyboardController } from "react-native-keyboard-controller";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { duration, FloatScope, ms, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { EmptyArt, useEmptyArt } from "@/presence/media/EmptyArt";
import { Button, ModalBackdrop, PressableScale, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import type { TextInputInstance } from "@/ui/rn-refs";
import {
  ALL,
  type Answer,
  activeFilter,
  closeLabel,
  DEBOUNCE_MS,
  type Filter,
  filtersFor,
  type Has,
  KIND_LABEL,
  type Kind,
  layout,
  nothingFound,
  queryOf,
  type Section,
  STATE_ART,
  STATE_GAP,
  settled,
  stateRoom,
  WORDS,
} from "./model";
import { Pills } from "./Pills";

const WIDE = 720; // pt: from here a panel in the middle, not the whole screen
const PANEL_W = 560;
const GUTTER = 16;
/** How long Android takes to hand a gone field's focus to the next one. */
const FOCUS_HANDOVER_MS = 350;
const TARGET = 34; // pt: the smallest control here
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/**
 * The keyboard goes down while the field still holds it. Android hands a blurred field's focus to the next one, Chat's composer, and the
 * keyboard comes straight back up on it; with the focus kept where it is the field goes with the search, and the composer that takes the
 * focus then (without a keyboard) is let go of once it has it, so no caret waits in it either.
 */
function putKeyboardAway() {
  if (Platform.OS !== "android") return Keyboard.dismiss();
  KeyboardController.dismiss({ keepFocus: true });
  setTimeout(() => Keyboard.dismiss(), FOCUS_HANDOVER_MS);
}
/** One row of the list the screen draws. */
type Line<Row> =
  | { readonly type: "header"; readonly key: string; readonly label: string; readonly seeAll?: Kind }
  | { readonly type: "row"; readonly key: string; readonly result: Row }
  | { readonly type: "note"; readonly key: string; readonly kind: Kind; readonly why: "offline" | "later" | "unsupported" | "loading" }
  | { readonly type: "older"; readonly key: string; readonly paging: "idle" | "loading" | "failed" };

/** What a source gives the frame for the words typed: each kind's answer, the rows to offer before anything is typed, and how the messages page. */
export type Found<Row> = {
  readonly answers: Readonly<Record<Kind, Answer<Row>>>;
  readonly recents: readonly Row[];
  readonly paging?: "idle" | "loading" | "failed";
  readonly retry: () => void;
  readonly older: () => void;
};

export type Words = {
  readonly placeholder: string;
  readonly field: string;
  readonly intro: string;
  readonly empty: (query: string) => string;
};

export type FrameProps<Row extends { readonly key: string }> = {
  readonly onClose: () => void;
  /** Words in the field from the start (dev states). */
  readonly initial?: string;
  readonly has: Has;
  readonly words: Words;
  /** Kind names that differ from the app's search (Remote's conversations are its sessions). */
  readonly labels?: Partial<Record<Kind, string>>;
  /** Called on every draw, always the same hook: asks the source for what the debounced `query` finds under the lit filter. */
  readonly useFound: (query: string | null, lit: Filter) => Found<Row>;
  readonly renderRow: (row: Row, query: string, onPress: () => void) => ReactElement;
  /** Opens a row. */
  readonly onOpen: (row: Row) => void;
};
/** Search lies over the page (a card on a wide window, the whole screen on a phone): on the Sylo sky it takes its own opaque ground (FloatScope). */
export function SearchFrame<Row extends { readonly key: string }>(props: FrameProps<Row>) {
  return (
    <FloatScope>
      <SearchLayer<Row> {...props} />
    </FloatScope>
  );
}

function SearchLayer<Row extends { readonly key: string }>({ onClose, initial = "", has, words, labels, useFound, renderRow, onOpen }: FrameProps<Row>) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const wide = width >= WIDE;
  const art = useEmptyArt();
  const [field, setField] = useState(initial);
  const [typed, setTyped] = useState(field);
  const [chosen, setChosen] = useState<Filter>(ALL);
  const [focused, setFocused] = useState(false);
  const input = useRef<TextInputInstance>(null);

  // a beat after the typing stops
  useEffect(() => {
    const timer = setTimeout(() => setTyped(field), field === "" ? 0 : DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [field]);
  const query = queryOf(typed);

  const pills = useMemo(
    () => filtersFor(has).map((pill) => (pill.id !== ALL && labels?.[pill.id] ? { ...pill, label: labels[pill.id] as string } : pill)),
    [has, labels],
  );
  const lit = activeFilter(chosen, pills);
  const found = useFound(query, lit);
  const kindName = (kind: Kind) => labels?.[kind] ?? KIND_LABEL[kind];

  const sections = useMemo(
    () => layout<Row>(lit, has, found.answers).map((section) => (labels?.[section.kind] ? { ...section, label: labels[section.kind] as string } : section)),
    [lit, has, found.answers, labels],
  );

  const lines = useMemo((): Line<Row>[] => {
    if (query === null) {
      if (lit !== ALL && lit !== "conversations") return [];
      return found.recents.length === 0
        ? []
        : [{ type: "header", key: "h:recent", label: WORDS.recents }, ...found.recents.map((result): Line<Row> => ({ type: "row", key: result.key, result }))];
    }
    const out: Line<Row>[] = [];
    for (const section of sections as Section<Row>[]) {
      const alone = lit !== ALL;
      if (!alone) out.push({ type: "header", key: `h:${section.kind}`, label: section.label, ...(section.hidden > 0 ? { seeAll: section.kind } : null) });
      if (section.answer.status === "loading") out.push({ type: "note", key: `n:${section.kind}`, kind: section.kind, why: "loading" });
      else if (section.answer.status === "failed") out.push({ type: "note", key: `n:${section.kind}`, kind: section.kind, why: section.answer.why });
      for (const result of section.rows) out.push({ type: "row", key: result.key, result });
      const paging = section.kind === "messages" && section.answer.status === "ready" && section.answer.more === true ? found.paging : undefined;
      if (alone && paging !== undefined && section.kind === "messages") out.push({ type: "older", key: "older", paging });
    }
    return out;
  }, [query, lit, found.recents, sections, found.paging]);

  // why a beat: the layer mounts first (focus on mount loses to the page's own focus on the web)
  useEffect(() => {
    const timer = setTimeout(() => input.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, []);

  // Escape on the web closes it, typed in the field or not (@/ui/escape: heard on the way down, as the field stops its keys)
  useEscape(true, onClose);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => back.remove();
  }, [onClose]);

  const open = (result: Row) => {
    putKeyboardAway();
    onOpen(result);
  };
  const first = lines.find((line): line is Extract<Line<Row>, { type: "row" }> => line.type === "row");

  const empty = query !== null && settled(sections) && nothingFound(sections);
  const panel = wide
    ? {
        width: Math.min(PANEL_W, width - 48),
        height: Math.min(680, height - 120),
        alignSelf: "center" as const,
        marginTop: Math.max(24, Math.min(120, (height - Math.min(680, height - 120)) / 3)),
      }
    : { flex: 1, alignSelf: "stretch" as const, paddingTop: insets.top + 8 };

  const body = (
    <>
      <View style={[styles.top, wide && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator }]}>
        <View
          style={[styles.field, { backgroundColor: colors.bg.sunken, boxShadow: `inset 0 0 0 1px ${focused ? colors.border.strong : colors.border.subtle}` }]}
        >
          <SymbolView name={sym("magnifyingglass", "search")} size={16} weight="medium" tintColor={colors.text.tertiary} />
          <TextInput
            ref={input}
            value={field}
            onChangeText={setField}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onSubmitEditing={() => first && open(first.result)}
            placeholder={words.placeholder}
            placeholderTextColor={colors.text.tertiary}
            accessibilityLabel={words.field}
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            // Android draws its own line under a focused field in the theme's accent: ours is the pill's rim alone
            underlineColorAndroid="transparent"
            selectionColor={colors.accent.solid}
            cursorColor={colors.accent.solid}
            style={[styles.input, { color: colors.text.primary }, Platform.OS === "web" && ({ outlineStyle: "none" } as object)]}
          />
          {field ? (
            <PressableScale
              onPress={() => {
                setField("");
                input.current?.focus();
              }}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={WORDS.clear}
              hitSlop={6}
              style={styles.clear}
            >
              <SymbolView name={sym("xmark.circle.fill", "cancel")} size={17} tintColor={colors.text.tertiary} />
            </PressableScale>
          ) : null}
        </View>
        <PressableScale
          onPress={onClose}
          haptic="select"
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={closeLabel(wide)}
          style={styles.cancel}
        >
          {wide ? (
            <SymbolView name={sym("xmark", "close")} size={15} weight="semibold" tintColor={colors.text.secondary} />
          ) : (
            <Text variant="body" color="accent">
              {WORDS.cancel}
            </Text>
          )}
        </PressableScale>
      </View>
      {pills.length > 0 ? <Pills pills={pills} lit={lit} gutter={GUTTER} onChoose={setChosen} /> : null}
      {empty ? (
        <SearchState art={art} words={words.empty(query ?? "")} live />
      ) : query === null && lines.length === 0 ? (
        <SearchState art={false} words={words.intro} />
      ) : (
        <FlatList
          data={lines}
          keyExtractor={(line) => line.key}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: (wide ? 12 : insets.bottom) + 24 }}
          accessibilityLiveRegion="polite"
          renderItem={({ item }) => {
            switch (item.type) {
              case "header":
                return (
                  <View style={styles.header}>
                    <Text variant="footnote" accessibilityRole="header" style={[styles.headerText, { color: colors.text.tertiary }]}>
                      {item.label}
                    </Text>
                    {item.seeAll ? (
                      <PressableScale
                        onPress={() => setChosen(item.seeAll as Filter)}
                        pressScale="pressSmall"
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={WORDS.seeAllKind(kindName(item.seeAll))}
                      >
                        <Text variant="footnote" color="accent">
                          {t`See all`}
                        </Text>
                      </PressableScale>
                    ) : null}
                  </View>
                );
              case "row":
                return renderRow(item.result, query ?? "", () => open(item.result));
              case "note":
                return item.why === "loading" ? (
                  <View style={styles.note}>
                    <ActivityIndicator color={colors.text.tertiary} />
                  </View>
                ) : (
                  <View style={styles.note}>
                    <Text variant="footnote" color="secondary">
                      {WORDS[item.why]}
                    </Text>
                    {item.why !== "unsupported" ? <Button label={WORDS.retry} variant="secondary" block={false} onPress={found.retry} /> : null}
                  </View>
                );
              case "older":
                return (
                  <View style={styles.note}>
                    {item.paging === "loading" ? (
                      <ActivityIndicator color={colors.text.tertiary} />
                    ) : (
                      <Button
                        label={item.paging === "failed" ? WORDS.retry : WORDS.moreMessages}
                        variant="secondary"
                        block={false}
                        onPress={item.paging === "failed" ? found.retry : found.older}
                      />
                    )}
                  </View>
                );
            }
          }}
        />
      )}
    </>
  );

  return (
    <View style={styles.layer} accessibilityViewIsModal>
      {wide ? (
        <Animated.View entering={reduced ? undefined : FadeIn.duration(ms(duration.quick))} style={StyleSheet.absoluteFill}>
          <ModalBackdrop onPress={onClose} />
        </Animated.View>
      ) : null}
      <Animated.View
        entering={reduced ? undefined : FadeIn.duration(ms(duration.quick))}
        style={[
          wide ? [styles.panelWide, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }] : { backgroundColor: colors.bg.canvas },
          panel,
        ]}
      >
        {/* the phone's keyboard never sits on the results: the whole panel rides it (Android draws under the system bars, so nothing resizes) */}
        {Platform.OS === "web" || wide ? (
          <View style={styles.fill}>{body}</View>
        ) : (
          <KeyboardAvoidingView behavior="padding" style={styles.fill}>
            {body}
          </KeyboardAvoidingView>
        )}
      </Animated.View>
    </View>
  );
}

/** What the panel says with nothing to list. Over a phone's keyboard the room can be shorter than the picture and the words: the picture goes first. */
function SearchState({ art, words, live = false }: { art: boolean; words: string; live?: boolean }) {
  const [room, setRoom] = useState<number>();
  const [wordsHeight, setWordsHeight] = useState<number>();
  const fit = stateRoom(room, wordsHeight, art);
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
      contentContainerStyle={[styles.state, { paddingTop: fit.top }]}
      {...(live ? { accessibilityLiveRegion: "polite" as const } : {})}
    >
      {fit.art ? <EmptyArt name="search-empty" size={STATE_ART} /> : null}
      <View onLayout={(event) => setWordsHeight(event.nativeEvent.layout.height)}>
        <Text variant="body" color="secondary" style={styles.stateWords}>
          {words}
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  layer: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 60 },
  fill: { flex: 1 },
  panelWide: {
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    borderCurve: "continuous",
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 32,
    shadowOffset: { width: 0, height: 12 },
  },
  top: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: GUTTER, paddingVertical: 10 },
  field: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40, borderRadius: radius.full, paddingHorizontal: 12 },
  input: { flex: 1, minWidth: 0, fontSize: typeScale.input.fontSize, minHeight: 40 },
  clear: { minWidth: TARGET, minHeight: TARGET, alignItems: "center", justifyContent: "center", marginEnd: -8 },
  cancel: { minWidth: TARGET, minHeight: TARGET, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 16, paddingBottom: 4 },
  headerText: { fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase" },
  note: { alignItems: "center", gap: 12, paddingHorizontal: 32, paddingVertical: 14 },
  state: { alignItems: "center", gap: STATE_GAP, paddingHorizontal: 32, paddingBottom: STATE_GAP },
  stateWords: { textAlign: "center" },
});
