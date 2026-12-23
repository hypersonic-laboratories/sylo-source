/**
 * Connectors: the accounts your Sylo can reach, and where they're connected and disconnected. Two tabs, then rows
 * that open a detail. Email first (the founder's call).
 *
 *   (  Search connectors  )                     matches a name, what it covers, or its group; both tabs
 *   [ Available | Connected ]
 *   Featured                                    Available, not searching: three cards, connectors with no account yet
 *   Email
 *   ┌ [logo] Gmail                         View ┐   Available: every provider this build can connect, in groups
 *   │        2 accounts connected               │   a connector with accounts says how many, and its button is View
 *   │ [logo] Outlook                    Connect │   one with none says what it covers, and its button is Connect
 *   │        Outlook.com and Microsoft 365      │   (its sheet asks what Sylo may do)
 *   └───────────────────────────────────────────┘
 *   Connected: the same rows, only the connectors that have an account; none, and it says so with a way to Available.
 *   Sylo uses each app only as you allowed, and sends nothing until you say yes in Chat. …
 *
 * - View opens the connector's detail (/settings/connector): its accounts, what each allows, each one's Permissions and Disconnect, and
 *   "Connect another account". The page itself connects and disconnects nothing.
 * - The rows and their words come from ./view over a `ConnectorsSource` (features/onboarding/connect/use-connectors): the person's real
 *   accounts in a build with a backend, the sample store in the sample-data build. Nothing here knows which.
 * - Connecting: a provider's Connect opens the sheet (what it may do: read, read and draft, or read, draft and send); the sheet's Continue
 *   starts the connection. Getting ready, waiting on the provider's page, connecting, and how it ended are said on that row.
 * - While the accounts are being read, or can't be, a line at the top of the list says which, and Try again reads them again.
 * - The providers are the ones your Sylo offers (this build's table until it says). A connection through Composio says so on its sheet's
 *   first step. Calendar's "Coming soon" row goes once a calendar is offered.
 *
 * Dev (the sample-data build): /settings/connectors?state=none|gmail|both|failed (the sample store's seeds) · ?tab=connected ·
 * ?state=loading|unavailable|empty|one|two|many|lapsed|unlisted|preparing|consent|connecting|declined|expired|refused|unchecked|less|removing|
 * remove-failed|remove-unsure|offered|composio|composio-lapsed (a stand-in core through the live source: features/onboarding/connect/fake-core).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useLayoutEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig } from "react-native-reanimated";
import { duration, ms, radius, useTheme } from "@/design";
import { useHands } from "@/features/hands/store";
import { nothingConnected } from "@/features/hands/vaults";
import { SearchField } from "@/features/library/parts";
import { catalogue, searchCatalogue } from "@/features/onboarding/connect/catalogue/catalogue";
import { GROUP_TITLES } from "@/features/onboarding/connect/look";
import { PROVIDER_TEXT_INSET } from "@/features/onboarding/connect/ProviderRow";
import { openPreapproval, setDevConnectors, useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import {
  type ConnectorsTab,
  type ConnectorsView,
  type ConnectRowView,
  connectorsNote,
  connectorsView,
  emptyConnectedWords,
  noMatchWords,
} from "@/features/onboarding/connect/view";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Segmented, Text } from "@/ui";
import { ConnectorRow, connectProvider } from "./ConnectorRow";
import { CustomConnectors } from "./custom/CustomConnectors";
import { useCustomSource, useCustomState } from "./custom/use-custom";
import { FeaturedConnectors } from "./FeaturedConnectors";
import { MoreApps } from "./MoreApps";
import { ObsidianRow, obsidianMatches, useObsidian } from "./ObsidianVaults";
import { CONTROL_AIR } from "./page-air";
import { SettingsPage, TextAction } from "./parts";
import { CALENDAR_SOON } from "./soon";

const tabs = () =>
  [
    { id: "available", label: t`Available` },
    { id: "connected", label: t`Connected` },
  ] as const;

/** Connectors' page (Settings → Connectors on a phone, the Connectors tab of the web's Settings). */
export function ConnectorsScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string; tab?: string }>();
  // dev: the state is in place before the first paint (a layout effect: never a store write during a render)
  useLayoutEffect(() => {
    if (__DEV__) setDevConnectors(params.state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <SettingsPage title={t`Connectors`}>
      <ConnectorsSection tab={__DEV__ && params.tab === "connected" ? "connected" : undefined} />
    </SettingsPage>
  );
}

/** Connectors' content: the two tabs of connectors, and what your Sylo does with a connected mailbox. */
export function ConnectorsSection({ tab: first }: { tab?: ConnectorsTab }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const source = useConnectorsSource();
  const state = useConnectorsState(source);
  const handsState = useHands((s) => s.state);
  const [tab, setTab] = useState<ConnectorsTab>(first ?? "available");
  const [retrying, setRetrying] = useState(false);
  const [query, setQuery] = useState("");
  const view = connectorsView(state, query);
  const obsidian = useObsidian();
  const searchingNow = query.trim() !== "";
  // Obsidian is an app like the rest: in Notes while a search keeps it, and on Connected once a vault is chosen
  const obsidianShown = obsidian.here && (!searchingNow || obsidianMatches(query));
  const obsidianOnTab = tab === "available" ? obsidianShown : obsidianShown && obsidian.vaults > 0;

  // a wait that has been quiet for about a minute: it ends first (and the edge is told), then the sheet asks again
  const connectAgain = (provider: string) => {
    source.cancel();
    connectProvider(provider);
  };
  const retry = () => {
    setRetrying(true);
    void source.refresh().finally(() => setRetrying(false));
  };

  const connectHint = t`Asks what ${name} may do, then opens the sign-in`;
  const notice = view.notice ? <Notice notice={view.notice} retrying={retrying} onRetry={retry} /> : null;
  const fade = { entering: FadeIn.duration(ms(duration.quick)), exiting: FadeOut.duration(ms(duration.quick)) };
  const row = (r: ConnectRowView) => <ConnectorRow row={r} />;
  const groups = tab === "available" ? view.available.map((section) => ({ key: section.key, title: section.title, rows: section.rows })) : [];
  const searching = view.search.query.trim() !== "";
  // A custom connector is a connection: with one, the Connected tab is not empty.
  const customHeld = useCustomState(useCustomSource()).servers.length > 0;
  const nothing = tab === "connected" && view.connected.length === 0 && !obsidianOnTab && !customHeld;
  const noMatch = searching && view.search.none[tab] && !obsidianOnTab && (tab === "connected" || searchCatalogue(catalogue(), query).length === 0);
  const obsidianRow = obsidianOnTab ? <ObsidianRow vaults={obsidian.vaults} /> : null;
  const hasNotes = groups.some((section) => section.key === "notes");

  return (
    <>
      <SearchField label={t`Search connectors`} value={query} onChange={setQuery} style={styles.search} />
      <View style={styles.tabs}>
        <Segmented label={t`Connectors`} options={tabs()} value={tab} onChange={setTab} />
      </View>
      {tab === "available" && !searching && view.featured.length > 0 ? (
        <View style={styles.group}>
          <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
            <Trans>Featured</Trans>
          </Text>
          <FeaturedConnectors rows={view.featured} hint={connectHint} onPress={connectProvider} onCancel={() => source.cancel()} onAgain={connectAgain} />
        </View>
      ) : null}
      {/* no rows at all (a build with no provider, and nothing connected): the line still has its card */}
      {notice && view.available.length === 0 && view.connected.length === 0 ? (
        <View style={[styles.group, styles.card, { backgroundColor: colors.bg.surface }]}>{notice}</View>
      ) : null}
      {groups.map((section, at) => (
        <View key={section.key} style={styles.group}>
          <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
            {section.title}
          </Text>
          <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
            {/* rows there at mount sit still; one that arrives or leaves later fades */}
            <LayoutAnimationConfig skipEntering>
              {at === 0 && notice ? (
                <Animated.View key="notice" {...fade}>
                  {notice}
                  <View style={[styles.hairline, { backgroundColor: colors.separator }]} />
                </Animated.View>
              ) : null}
              {section.rows.map((r, i) => (
                <Animated.View key={r.key} {...fade}>
                  {i > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
                  {row(r)}
                </Animated.View>
              ))}
              {section.key === "notes" && obsidianRow ? (
                <View>
                  <View style={[styles.hairline, { backgroundColor: colors.separator }]} />
                  {obsidianRow}
                </View>
              ) : null}
            </LayoutAnimationConfig>
          </View>
        </View>
      ))}
      {tab === "available" && obsidianRow && !hasNotes ? (
        <View style={styles.group}>
          <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
            {GROUP_TITLES.notes}
          </Text>
          <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>{obsidianRow}</View>
        </View>
      ) : null}
      {tab === "connected" && !nothing ? (
        <View style={styles.group}>
          <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
            <LayoutAnimationConfig skipEntering>
              {notice ? (
                <Animated.View key="notice" {...fade}>
                  {notice}
                  <View style={[styles.hairline, { backgroundColor: colors.separator }]} />
                </Animated.View>
              ) : null}
              {view.connected.map((r, i) => (
                <Animated.View key={r.key} {...fade}>
                  {i > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
                  {row(r)}
                </Animated.View>
              ))}
              {obsidianRow ? (
                <View>
                  {view.connected.length > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
                  {obsidianRow}
                </View>
              ) : null}
            </LayoutAnimationConfig>
          </View>
        </View>
      ) : null}
      {nothing || noMatch ? (
        <View style={[styles.group, styles.card, { backgroundColor: colors.bg.surface }]}>
          {notice ??
            (noMatch ? (
              <NoMatch query={view.search.query} onClear={() => setQuery("")} />
            ) : (
              <EmptyConnected name={name} onSeeAvailable={() => setTab("available")} />
            ))}
        </View>
      ) : null}
      {tab === "connected" ? <CustomConnectors query={view.search.query} /> : null}
      {tab === "available" ? <MoreApps query={query} /> : null}
      <PreapprovalOffer name={sentenceCase(name)} />
      {tab === "available" && !searching && RELEASE.settings.calendarSoon && !state.providers.some((p) => p.calendar) ? <CalendarSoon /> : null}
      <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.note}>
        {lastWordsTogether(connectorsNote(sentenceCase(name), nothingConnected(view.empty, handsState), state.companion === true))}
      </Text>
      {/* what is happening now, for a screen reader wherever its focus is (iOS is told as it happens: use-connectors' tell) */}
      <Text style={styles.offscreen} accessibilityLiveRegion="polite">
        {view.live}
      </Text>
    </>
  );
}

/** The Connected tab with nothing on it: what that means, and the way to the connectors there are. */
function EmptyConnected({ name, onSeeAvailable }: { name: string; onSeeAvailable: () => void }) {
  useLanguageUpdates();
  const words = emptyConnectedWords(name);
  return (
    <View style={styles.nothing}>
      <Text variant="body">{words.title}</Text>
      <Text variant="footnote" color="secondary">
        {words.line}
      </Text>
      <TextAction label={words.action} name={t`Show the connectors you can connect`} onPress={onSeeAvailable} under />
    </View>
  );
}

/** A search that kept nothing on the tab: said, with a way to clear it. */
function NoMatch({ query, onClear }: { query: string; onClear: () => void }) {
  useLanguageUpdates();
  const words = noMatchWords(query);
  return (
    <View style={styles.nothing}>
      <Text variant="body">{words.title}</Text>
      <Text variant="footnote" color="secondary">
        {words.line}
      </Text>
      <TextAction label={words.action} name={t`Show every connector again`} onPress={onClear} under />
    </View>
  );
}

/**
 * The connect flow's end: an account just connected here that can send, and has no pre-approval, is offered one: a line with Set up, which
 * opens its permissions at the pre-approval, where the person picks and signs. Nothing is pre-approved from here.
 */
function PreapprovalOffer({ name }: { name: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const source = useConnectorsSource();
  const state = useConnectorsState(source);
  const end = state.ended?.end;
  const made = end?.kind === "connected" ? state.accounts.find((account) => account.id === end.connection) : undefined;
  if (made === undefined || made.lapsed || source.setPreapproval === undefined || state.preapprovals?.[made.id] !== undefined) return null;
  if (!(made.allow ?? []).includes("act")) return null;
  const madeLabel = made.label;
  return (
    <View style={[styles.group, styles.card, styles.offer, { backgroundColor: colors.bg.surface }]}>
      <Text variant="footnote" color="secondary" style={styles.flex}>
        {t`Pre-approve what ${name} sends from ${madeLabel}, so it needn’t ask you each time?`}
      </Text>
      <TextAction label={t`Set up`} name={t`Set up pre-approval for ${madeLabel}`} onPress={() => openPreapproval(made.provider)} />
    </View>
  );
}

/** Calendar, until your Sylo offers a provider that serves calendars: a row that says so and does nothing, so there is no button to press. */
function CalendarSoon() {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.group}>
      <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
        {CALENDAR_SOON.heading}
      </Text>
      <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
        <View accessible accessibilityLabel={CALENDAR_SOON.label} style={styles.soonRow}>
          <View style={[styles.soonPlate, { backgroundColor: colors.bg.muted }]}>
            <SymbolView name={{ ios: "calendar", android: "calendar_month", web: "calendar_month" }} size={22} tintColor={colors.text.secondary} />
          </View>
          <View style={styles.flex}>
            <Text variant="body">{CALENDAR_SOON.title}</Text>
            <Text variant="footnote" color="secondary">
              {CALENDAR_SOON.line}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

const WARN = { ios: "exclamationmark.circle", android: "error", web: "error" } as const;
const INFO = { ios: "info.circle", android: "info", web: "info" } as const;

/** The accounts aren't known: being read, couldn't be read (Try again reads them again), or not possible on this device yet. */
function Notice({ notice, retrying, onRetry }: { notice: NonNullable<ConnectorsView["notice"]>; retrying: boolean; onRetry: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const failed = notice.kind === "unavailable";
  return (
    <View style={styles.notice}>
      <View style={styles.noticeMark}>
        {notice.kind === "loading" ? (
          <ActivityIndicator size="small" color={colors.text.secondary} />
        ) : (
          <SymbolView name={failed ? WARN : INFO} size={20} tintColor={colors.text.secondary} />
        )}
      </View>
      <Text variant="subheadline" color="secondary" style={styles.flex}>
        {notice.text}
      </Text>
      {failed ? <TextAction label={t`Try again`} name="Read your accounts again" onPress={onRetry} busy={retrying} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Settings' Group geometry (parts.tsx), drawn here so the hairlines start at the providers' words
  search: { marginTop: CONTROL_AIR },
  tabs: { marginTop: 12 },
  group: { marginTop: 24 },
  // words and their way on, one under the other, the action on the words' own edge (TextAction pulls its 8 pt of padding back)
  nothing: { alignItems: "flex-start", gap: 2, paddingStart: 16, paddingEnd: 16, paddingTop: 14, paddingBottom: 0 },
  groupTitle: { marginHorizontal: 16, marginBottom: 6 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: PROVIDER_TEXT_INSET },
  note: { marginHorizontal: 16, marginTop: 8 },
  // the line's mark stands in the plates' column, so its words start where the rows' do
  notice: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 8 },
  noticeMark: { width: 40, alignItems: "center" },
  offer: { flexDirection: "row", alignItems: "center", gap: 8, paddingStart: 16, paddingEnd: 8, paddingVertical: 8 },
  soonRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 64 },
  soonPlate: { width: 40, height: 40, borderRadius: 10, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  offscreen: { position: "absolute", width: 1, height: 1, opacity: 0 },
});
