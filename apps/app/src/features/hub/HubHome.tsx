/**
 * The Hub, as the App Store's Apps tab (hub B, "Shelves"): a large title with back, search and your Sylo's face; the story on top, which is a carousel of cards
 * with its dots; then a shelf each of Apps, Skills (your own first) and Souls; and a line on who reviews what is here. A page, not a sheet: Back leaves it.
 *
 * What it lists is the catalogue this build carries (./catalogue.ts, read from its checked seed); nothing here is written in the screen.
 */
import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, Platform, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";

import { knockout, typeScale, useTheme } from "@/design";
import { useAsksElsewhere } from "@/features/chat/approval/source";
import { usePeopleUnread } from "@/features/people-chats/use-people-unread";
import { useSideChatsUnread } from "@/features/sidechats/store";
import { toggleSidebar } from "@/features/sidechats/toggle";
import { useLanguageUpdates } from "@/i18n/updates";
import { TabHeaderRow } from "@/nav/TabHeader";
import { useWideShell } from "@/nav/use-wide";
import { Button, GlassIconButton } from "@/ui";
import { type Catalogue, type HubEntry, isStale } from "./catalogue";
import { withUnlistedFixture } from "./dev-fixture";
import { HubFrame, useGutter, useWide } from "./frame";
import { gutterFor } from "./gutter";
import { HEADER_TOP } from "./header-edge";
import { HubTitle } from "./hub-title";
import { BookmarkIcon, SearchIcon } from "./icons";
import { SoftFill, T } from "./look";
import { Audit, Dots, EntryRow, Header, RoundButton, SearchBar, ShelfHead, ShelfRow, StoryCard } from "./parts";
import { Columns } from "./shelf-columns";
import { type Shelves, search, YOUR_SKILLS_ID } from "./shelves";
import { said, useHubActions } from "./use-actions";
import { useHub } from "./use-hub";
import { useRoutineSkills } from "./use-routine-skills";
import { useSavedSkills } from "./use-saved";
import { shelvesFor } from "./use-shelves";
import { HUB_LINES } from "./words";

const CARD_H = 236;

/**
 * The sidebar's ☰ at the start of the home's pinned row, in the Hub's own round control: the way to the sidebar from the Hub wherever the window has
 * no rail (a phone, and a tablet, whose home is the wide one). Its dot says a side chat has a reply or something waits for an answer, as every
 * page's ☰ does.
 */
function SidebarRound() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const threadsUnread = useSideChatsUnread();
  const unread = usePeopleUnread() || threadsUnread;
  const asks = useAsksElsewhere();
  const dot = unread || asks;
  return (
    <View>
      <RoundButton
        onPress={toggleSidebar}
        label={dot ? t`Sidebar, something new` : t`Sidebar`}
        hint={t`Your side chats, your apps and settings`}
        testID="hub-sidebar"
      >
        <SymbolView name={{ ios: "line.3.horizontal", android: "menu", web: "menu" }} size={20} tintColor={colors.text.primary} />
      </RoundButton>
      {dot ? <View pointerEvents="none" style={[styles.sidebarDot, { backgroundColor: colors.accent.solid, borderColor: colors.bg.canvas }]} /> : null}
    </View>
  );
}

/** The home's search, at the end of Chat's header on a phone: one of the header's glass circles. */
function SearchRound({ onPress }: { onPress: () => void }) {
  useLanguageUpdates();
  return (
    <GlassIconButton
      flat
      symbol="magnifyingglass"
      fallback="search"
      label={HUB_LINES.searchLabel}
      onPress={onPress}
      raised={Platform.OS !== "ios"}
      testID="hub-search"
    />
  );
}

export function HubHome() {
  useLanguageUpdates();
  const hub = useHub();
  const { fixture } = useLocalSearchParams<{ fixture?: string }>();
  const catalogue = hub.status === "ready" ? withUnlistedFixture(hub.catalogue, fixture) : undefined;
  const shelves = useMemo(() => (catalogue === undefined ? undefined : shelvesFor(catalogue)), [catalogue]);
  const actions = useHubActions(shelves?.souls ?? []);
  const wide = useWide();
  const rail = useWideShell();
  const [query, setQuery] = useState<string | undefined>(undefined);
  // a phone's home: the top every tab has (Chat's header); a page under it, a search, a rail's window or a wide one keep the Hub's own row
  const chatTop = !wide && !rail && query === undefined;
  const open = useCallback((id: string) => router.push({ pathname: "/hub/page", params: { id } }), []);
  const seeAll = useCallback((kind: string) => router.push({ pathname: "/hub/shelf", params: { kind } }), []);

  return (
    <HubFrame
      testID="hub-home"
      // a phone: Chat's own header, as every tab's top (nav/TabHeader.tsx), with the search circle at its end
      chatHead={chatTop ? <TabHeaderRow trailing={<SearchRound onPress={() => setQuery("")} />} /> : undefined}
      header={
        wide ? (
          <WideTop query={query} onQuery={setQuery} lead={rail ? undefined : <SidebarRound />} />
        ) : query === undefined ? (
          // a window with a rail has ☰ and the face there already
          <Header onSearch={() => setQuery("")} />
        ) : (
          <SearchBar query={query} onQuery={setQuery} />
        )
      }
    >
      {wide || query !== undefined ? null : <Top />}
      {hub.status === "loading" ? (
        <Note testID="hub-loading">{HUB_LINES.loading}</Note>
      ) : hub.status === "unavailable" ? (
        <Note testID="hub-unavailable" alert>
          {HUB_LINES.unavailable}
        </Note>
      ) : null}
      {catalogue !== undefined && shelves !== undefined ? (
        query !== undefined && query.trim() !== "" ? (
          <Results entries={search(shelves, query)} actions={actions} open={open} />
        ) : query !== undefined ? (
          <Note>{HUB_LINES.searchHint}</Note>
        ) : (
          <Body catalogue={catalogue} shelves={shelves} actions={actions} wide={wide} open={open} seeAll={seeAll} />
        )
      ) : null}
    </HubFrame>
  );
}

function Note({ children, alert, testID }: { children: ReactNode; alert?: boolean; testID?: string }) {
  // the page's own gutter: on the wide page its lines start under its title (44), never 28 pt left of it
  const gutter = useGutter();
  return (
    <View style={{ paddingHorizontal: gutter, paddingTop: 12 }}>
      <T kind="body" tone="secondary" accessibilityRole={alert ? "text" : undefined} testID={testID}>
        {children}
      </T>
    </View>
  );
}

/** The large title and the rule under it, under the frame's pinned row of round controls. */
function Top() {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <>
      <View style={styles.titleBox}>
        <HubTitle title={HUB_LINES.title} />
      </View>
      <View style={[styles.rule, { backgroundColor: colors.separator }]} />
    </>
  );
}

function Results({ entries, actions, open }: { entries: readonly HubEntry[]; actions: ReturnType<typeof useHubActions>; open: (id: string) => void }) {
  useLanguageUpdates();
  const gutter = useGutter();
  return (
    <View style={{ paddingHorizontal: gutter, paddingTop: 8 }} testID="hub-results">
      {entries.length === 0 ? (
        <T kind="body" tone="secondary">
          {HUB_LINES.searchNone}
        </T>
      ) : null}
      {entries.map((entry) => (
        <EntryRow key={entry.id} entry={entry} actions={actions} onOpen={() => open(entry.id)} />
      ))}
    </View>
  );
}

// ───────────────────────────────────────────── the body

function Body({
  catalogue,
  shelves,
  actions,
  wide,
  open,
  seeAll,
}: {
  catalogue: Catalogue;
  shelves: Shelves;
  actions: ReturnType<typeof useHubActions>;
  wide: boolean;
  open: (id: string) => void;
  seeAll: (kind: string) => void;
}) {
  useLanguageUpdates();
  const keeps = useSavedSkills();
  const kept = useRoutineSkills();
  const routineOnly = [...kept.keys()].filter((id) => !keeps.saved.includes(id) && shelves.skills.some((skill) => skill.id === id)).length;
  // a wide window draws the stories as two big cards, where an app's only way in is its story: an app without one still has its shelf
  const apps = wide ? shelves.apps.filter((app) => !shelves.stories.slice(0, 2).includes(app)) : shelves.apps;
  const gone = actions.soul.inUse !== undefined && !catalogue.souls.some((each) => each.id === actions.soul.inUse);
  return (
    <>
      {isStale(catalogue, Date.now()) ? (
        <View style={{ paddingHorizontal: gutterFor(wide), paddingTop: 8 }}>
          <T kind="foot" tone="disabled" testID="hub-stale">
            {HUB_LINES.stale}
          </T>
        </View>
      ) : null}
      {gone ? <GoneSoul actions={actions} /> : null}
      <Stories shelves={shelves} actions={actions} wide={wide} open={open} />
      {apps.length > 0 ? (
        <View testID="hub-apps">
          <Head title={HUB_LINES.apps} kind="apps" count={apps.length} wide={wide} seeAll={seeAll} />
          <Columns entries={apps} actions={actions} open={open} wide={wide} />
        </View>
      ) : null}
      {shelves.skills.length > 0 ? (
        <View testID="hub-skills">
          <Head title={HUB_LINES.skills} kind="skills" count={shelves.skills.length + 1} wide={wide} seeAll={seeAll} />
          <Columns
            entries={shelves.skills}
            actions={actions}
            open={open}
            wide={wide}
            lead={<YourSkillsRow saved={keeps.saved.length} routines={routineOnly} size={wide ? 52 : 62} />}
          />
        </View>
      ) : null}
      {shelves.souls.length > 0 ? (
        <View testID="hub-souls">
          <Head title={HUB_LINES.souls} kind="souls" count={shelves.souls.length} wide={wide} seeAll={seeAll} />
          <Columns entries={shelves.souls} actions={actions} open={open} wide={wide} />
        </View>
      ) : null}
      <Audit />
    </>
  );
}

/** The heading of a shelf, the same for all three: its name a step above the rows under it, and "See all" once there is more than the first screenful. */
function Head({ title, kind, count, wide, seeAll }: { title: string; kind: string; count: number; wide: boolean; seeAll: (kind: string) => void }) {
  useLanguageUpdates();
  const more = count > 3;
  return (
    <ShelfHead
      title={title}
      pad={gutterFor(wide)}
      top={wide ? 22 : 36}
      onSeeAll={more ? () => seeAll(kind) : undefined}
      seeAll={more ? HUB_LINES.seeAll : undefined}
    />
  );
}

function GoneSoul({ actions }: { actions: ReturnType<typeof useHubActions> }) {
  useLanguageUpdates();
  const { soul } = actions;
  const gutter = useGutter();
  return (
    <View style={{ paddingHorizontal: gutter, paddingTop: 12, gap: 10 }} testID="hub-soul-gone">
      <T kind="body">{HUB_LINES.gone}</T>
      <View style={{ flexDirection: "row" }}>
        <Button
          label={HUB_LINES.goBack}
          variant="soft"
          size="compact"
          block={false}
          disabled={soul.why !== undefined}
          testID="hub-go-back"
          onPress={() => said(soul.goBack(), HUB_LINES.wentBack)}
        />
      </View>
    </View>
  );
}

// ───────────────────────────────────────────── stories

function Stories({ shelves, actions, wide, open }: { shelves: Shelves; actions: ReturnType<typeof useHubActions>; wide: boolean; open: (id: string) => void }) {
  const { width } = useWindowDimensions();
  const [at, setAt] = useState(0);
  const stories = shelves.stories;
  if (stories.length === 0) return null;
  if (wide) {
    return (
      <View style={styles.deskStories} testID="hub-stories">
        {stories.slice(0, 2).map((entry, index) => (
          <View key={entry.id} style={{ flex: 1, minWidth: 0 }}>
            <T kind="eyebrow" tone="link">
              {entry.story?.kicker}
            </T>
            <T kind="t2" style={{ marginTop: 2 }}>
              {entry.story?.title}
            </T>
            <T kind="sub" tone="tertiary" lines={1} style={{ marginBottom: 12, minHeight: 20 }}>
              {entry.story?.subtitle ?? " "}
            </T>
            <StoryCard entry={entry} actions={actions} index={index} height={214} onOpen={() => open(entry.id)} />
          </View>
        ))}
      </View>
    );
  }
  const cardW = Math.min(Math.max(width - (gutterFor(false) + 34), 270), 440);
  const step = cardW + 12;
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.round(event.nativeEvent.contentOffset.x / step);
    if (next !== at) setAt(Math.min(Math.max(next, 0), stories.length - 1));
  };
  const current = stories[at]?.story ?? stories[0]?.story;
  return (
    <View testID="hub-stories">
      <View style={{ paddingHorizontal: gutterFor(false) }}>
        <T kind="eyebrow" tone="link">
          {current?.kicker}
        </T>
        <T kind="t2" style={{ marginTop: 2, marginBottom: 12, minHeight: 56 }} lines={2}>
          {current?.title}
        </T>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        snapToInterval={step}
        snapToAlignment="start"
        decelerationRate="fast"
        scrollEventThrottle={32}
        onScroll={onScroll}
        contentContainerStyle={{ paddingHorizontal: gutterFor(false), gap: 12 }}
      >
        {stories.map((entry, index) => (
          <StoryCard key={entry.id} entry={entry} actions={actions} index={index} width={cardW} height={CARD_H} onOpen={() => open(entry.id)} />
        ))}
      </ScrollView>
      <Dots count={stories.length} at={at} />
    </View>
  );
}

// ───────────────────────────────────────────── shelves

/** The first row of Skills: the ones you saved and the ones your routines use, which your Sylo reaches for first. It is the same row as every other. */
function YourSkillsRow({ saved, routines, size }: { saved: number; routines: number; size: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const open = () => router.push({ pathname: "/hub/page", params: { id: YOUR_SKILLS_ID } });
  return (
    <ShelfRow
      picture={
        <View style={{ width: size, height: size, borderRadius: Math.round(size * 0.23), overflow: "hidden", alignItems: "center", justifyContent: "center" }}>
          <SoftFill />
          <View>
            <BookmarkIcon size={Math.round(size * 0.42)} color={colors.accent.text} filled />
          </View>
          <View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { borderRadius: Math.round(size * 0.23), boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]}
          />
        </View>
      }
      title={HUB_LINES.yourSkills}
      note={saved + routines === 0 ? HUB_LINES.yourSkillsNone : HUB_LINES.yourSkillsCount(saved, routines)}
      openLabel={HUB_LINES.yourSkills}
      onOpen={open}
      openTestID="hub-your-skills"
      button={
        <Button
          label={HUB_LINES.open}
          variant="soft"
          size="compact"
          block={false}
          onPress={open}
          accessibilityLabel={HUB_LINES.verbTitle(HUB_LINES.open, HUB_LINES.yourSkills)}
        />
      }
    />
  );
}

// ───────────────────────────────────────────── desktop top

function WideTop({ query, onQuery, lead }: { query: string | undefined; onQuery: (next: string | undefined) => void; lead?: ReactNode }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.deskTop}>
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 14 }}>
        {lead}
        <HubTitle title={HUB_LINES.title} />
      </View>
      <View style={[styles.deskField, { backgroundColor: colors.bg.muted }]}>
        <SearchIcon size={16} color={colors.text.tertiary} />
        <TextInput
          value={query ?? ""}
          onChangeText={(text) => onQuery(text === "" ? undefined : text)}
          placeholder={HUB_LINES.searchLabel}
          placeholderTextColor={colors.text.tertiary}
          accessibilityLabel={HUB_LINES.searchLabel}
          testID="hub-search-field"
          style={[styles.input, { color: colors.text.primary }]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // the ☰'s dot, on the round control's shoulder
  // the ☰ dot every page draws (ChatHeader's): 11 pt with a knockout ring in the canvas colour, centred where the 9 pt dot was
  sidebarDot: { position: "absolute", top: 5, end: 5, width: 11, height: 11, borderRadius: 5.5, borderWidth: knockout.dot },
  titleBox: { paddingHorizontal: gutterFor(false), paddingTop: 8, paddingBottom: 14 },
  rule: { height: 1, marginHorizontal: gutterFor(false), marginBottom: 14 },
  input: { flex: 1, fontSize: typeScale.input.fontSize, minHeight: 38, padding: 0, outlineStyle: "none" } as object,
  deskTop: { flexDirection: "row", alignItems: "center", paddingHorizontal: 44, paddingTop: HEADER_TOP.wide },
  deskField: { width: 280, minHeight: 38, borderRadius: 999, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14 },
  deskStories: { flexDirection: "row", gap: 24, paddingHorizontal: 44, paddingTop: 18, alignItems: "flex-start" },
});
