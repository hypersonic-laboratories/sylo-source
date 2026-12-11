/**
 * "See all" of a shelf: every app, skill or soul the Hub lists, one to a row, under the shelf's name. A shelf is addressed by its kind (`/hub/shelf?kind=skills`).
 */
import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";

import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { HubFrame, leaveHub, useWide } from "./frame";
import { gutterFor } from "./gutter";
import { T } from "./look";
import { EntryRow, Header } from "./parts";
import { useHubActions } from "./use-actions";
import { useHub } from "./use-hub";
import { shelvesFor } from "./use-shelves";
import { HUB_LINES } from "./words";

const titleOf = (kind: "apps" | "skills" | "souls"): string => (kind === "apps" ? HUB_LINES.apps : kind === "skills" ? HUB_LINES.skills : HUB_LINES.souls);

export function HubShelf() {
  useLanguageUpdates();
  const { kind } = useLocalSearchParams<{ kind?: string }>();
  const { colors } = useTheme();
  const wide = useWide();
  const hub = useHub();
  const shelves = hub.status === "ready" ? shelvesFor(hub.catalogue) : undefined;
  const actions = useHubActions(shelves?.souls ?? []);
  const which = kind === "apps" || kind === "skills" || kind === "souls" ? kind : undefined;
  const entries = shelves === undefined || which === undefined ? [] : shelves[which];
  const pad = gutterFor(wide);
  return (
    <HubFrame testID="hub-shelf" header={<Header onBack={leaveHub} />}>
      <View style={{ paddingHorizontal: pad, paddingTop: 8, paddingBottom: 10 }}>
        <T kind="large" accessibilityRole="header">
          {which === undefined ? HUB_LINES.title : titleOf(which)}
        </T>
      </View>
      <View style={{ paddingHorizontal: pad }}>
        {which === undefined || (shelves !== undefined && entries.length === 0) ? (
          <T kind="body" tone="secondary">
            {HUB_LINES.notHere}
          </T>
        ) : null}
        {hub.status === "loading" ? (
          <T kind="body" tone="secondary">
            {HUB_LINES.loading}
          </T>
        ) : null}
        {/* the Hub couldn't be read: say so, as the Hub's own page does, never a title over a blank page */}
        {hub.status === "unavailable" ? (
          <T kind="body" tone="secondary">
            {HUB_LINES.unavailable}
          </T>
        ) : null}
        {entries.map((entry, at) => (
          <View key={entry.id}>
            {at > 0 ? <View style={{ height: 1, marginLeft: 76, backgroundColor: colors.separator }} /> : null}
            <EntryRow entry={entry} actions={actions} onOpen={() => router.push({ pathname: "/hub/page", params: { id: entry.id } })} />
          </View>
        ))}
      </View>
    </HubFrame>
  );
}
