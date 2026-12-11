/**
 * "Custom connectors" on Settings → Connectors → Connected: a row per MCP server the person connected, and the way to add another.
 *
 *   Custom connectors
 *   ┌ [Q] QUOLL                    mcp.quoll.example · 14 tools View ┐
 *   │ [S] Sentry                   Connect again                View │   the warning tone when every account lapsed
 *   │ Add a custom connector                                         │   always there, so the group is the way in
 *   └────────────────────────────────────────────────────────────────┘
 *
 * Self-contained: one mount line in the Connected tab. It draws nothing where this build has none (`RELEASE.settings.customConnectors`) or this device
 * can't connect them. `query` is the page's search words: a server shows when they match its title, host or a tool's name. A row's letter tile is the title's
 * first letter: a device fetches nothing from a server (no icon, no favicon).
 *
 * Dev (the sample-data build): ?custom=none|one|many|lapsed|unreachable|hostile.
 */

import { useLocalSearchParams } from "expo-router";
import { ProviderPlate } from "@/features/onboarding/connect/ProviderRow";
import { RELEASE } from "@/release";
import { Group, Row } from "../parts";
import { openSettingsPage } from "../shell/open-page";
import { customRows, customWords, viewWords } from "./custom-connectors";
import { useCustomSource, useCustomState, useDevCustom } from "./use-custom";

export function CustomConnectors({ query = "" }: { query?: string }) {
  if (!RELEASE.settings.customConnectors) return null;
  return <Mounted query={query} />;
}

function Mounted({ query }: { query: string }) {
  const params = useLocalSearchParams<{ custom?: string }>();
  useDevCustom(typeof params.custom === "string" ? params.custom : undefined);
  const source = useCustomSource();
  const state = useCustomState(source);
  if (state.status === "off") return null;
  const words = customWords();
  const rows = customRows(state.servers, query);
  const searching = query.trim() !== "";
  // a search that matches no server leaves nothing of the group to show
  if (searching && rows.length === 0) return null;
  return (
    <Group title={words.group} {...(rows.length === 0 ? { noteAbove: words.none } : {})}>
      {rows.map((row) => (
        <Row
          key={row.server}
          leading={<ProviderPlate provider={row.server} name={row.title} />}
          title={row.title}
          titleLines={{ max: 1, reserve: false }}
          line={row.line}
          lineOne
          {...(row.lapsed ? { lineTone: "warning" as const } : {})}
          action={{ label: words.view, name: viewWords(row.title), onPress: () => openSettingsPage("custom-connector", { server: row.server }) }}
        />
      ))}
      {searching ? null : <Row key="add" tone="action" title={words.add} onPress={() => openSettingsPage("custom-add")} />}
    </Group>
  );
}
