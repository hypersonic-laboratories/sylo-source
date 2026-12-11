/**
 * Memory (/mepedia/memory): the one page for a person's say over what their Sylo keeps. Mepedia's settings button opens it, and so does
 * Settings → Data controls → Memory settings; nothing else holds any of this.
 *
 *   Memory
 *   What Sylo keeps
 *   ┌ Remember new things                     (on) ┐   ./KeepingScreen: the switches, the topics left out and what they do, as the
 *   │ Tell me when it remembers               (on) │   person's Sylo keeps them (or the sample choices)
 *   └───────────────────────────────────────────────┘
 *   Leave out
 *   ┌ Facts with these words won’t be kept. …       ┐
 *   └───────────────────────────────────────────────┘
 *   Your facts
 *   ┌ Export your facts                             ┐   the list's own export (./noted/ExportPanel), Markdown or JSON
 *   │ Your facts as a file, made on this device. …  │
 *   │ [ Markdown ] [ JSON ]                         │
 *   │ 🗑 Forget everything Sylo noted             › │   its own page, with the count and a hold (./noted/ForgetAllScreen)
 *   └───────────────────────────────────────────────┘
 *   Sylo keeps 375 facts about you.                     only where this device knows the number now (./memory-view)
 *
 * - Each part only where the source has it: the setting where it has one (and the build has its part), Your facts where it can forget,
 *   and the sample pages' Export all pages where those pages export. A source with none of them has no page (`hasMemory`): the tab's
 *   layout leads back to the globe, and so does this screen in a build without the setting's part.
 * - Bringing memories in is not here: the + beside the button does that, and Settings has its own row for it.
 * - Your facts never wait for the setting: they are drawn under it whatever it is doing (on its way, not connected, an older Sylo).
 * - Nothing here forgets: the last row opens the page that says how many facts there are and takes the hold.
 */
import { Redirect, router, Stack } from "expo-router";
import { StyleSheet, View } from "react-native";

import { FORGET } from "@/features/settings/glyphs";
import { Group, Row, SettingsPage } from "@/features/settings/parts";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { useAgentName } from "@/state/onboarding";

import { KeepingScreen } from "./KeepingScreen";
import { keepingTitle } from "./keeping/view";
import { allMarkdown, fileName } from "./markdown";
import { factsView, hasMemory, memoryTitle } from "./memory-view";
import { ExportPanel } from "./noted/ExportPanel";
import type { MepediaSource } from "./noted/source";
import { useMepediaSource, useNotedState } from "./noted/use-noted";
import type { PagesSource } from "./pages/source";
import { usePages } from "./pages/use-pages";
import { frontView } from "./pages/view";
import { shareMarkdown } from "./share";

const WEB_SAVES = process.env.EXPO_OS === "web";
const SHARE: { ios: "square.and.arrow.up"; android: "ios_share"; web: "ios_share" } = { ios: "square.and.arrow.up", android: "ios_share", web: "ios_share" };

export function MemoryScreen() {
  useLanguageUpdates();
  const source = useMepediaSource();
  const name = useAgentName();
  const title = memoryTitle();
  const keeping = RELEASE.mepedia.keeping ? source.keeping : undefined;
  // the tab's layout lets the route through for the setting whatever the build: a build without the setting's part has no page for it alone
  if (!hasMemory(source, RELEASE.mepedia.keeping)) return <Redirect href="/mepedia" />;
  const facts = (
    <>
      <YourFacts source={source} name={name} />
      {!source.noted.does && source.pages.has.export ? <PagesExport pages={source.pages} name={name} /> : null}
    </>
  );
  if (keeping !== undefined) {
    return (
      <KeepingScreen source={keeping} rebuild={source.rebuild} preview={source.hasPages} title={title} heading={keepingTitle(name)}>
        {facts}
      </KeepingScreen>
    );
  }
  return (
    <View style={styles.fill}>
      <SettingsPage title={title}>
        <Stack.Screen options={{ title }} />
        {facts}
      </SettingsPage>
    </View>
  );
}

/** Your facts: the export, the way to forgetting them all, and how many are kept. Only for a source that can forget. */
function YourFacts({ source, name }: { source: MepediaSource; name: string }) {
  useLanguageUpdates();
  const state = useNotedState(source.noted);
  const does = source.noted.does;
  const view = factsView(source, state, name);
  if (view === undefined || does === undefined) return null;
  return (
    <Group title={view.title} note={view.kept}>
      <View style={styles.block}>
        <ExportPanel state={state} does={does} name={name} words={view.exports} />
      </View>
      <Row
        icon={FORGET}
        tone="danger"
        title={view.forget.title}
        line={view.forget.line}
        chevron
        onPress={() => router.push(view.forget.href)}
        disabled={view.forget.disabled}
        accessibilityHint={view.forget.hint}
      />
    </Group>
  );
}

/** The sample pages' own Export all pages, where they export (a build whose Mepedia is the samples has no list to export or forget). */
function PagesExport({ pages: source, name }: { pages: PagesSource; name: string }) {
  useLanguageUpdates();
  const now = useNow();
  const { pages, loading } = usePages(source);
  const exportAll = frontView(pages, loading, source, now, name).exportAll;
  if (exportAll === undefined || loading) return null;
  return (
    <Group>
      <Row
        icon={SHARE}
        title={exportAll.title}
        line={WEB_SAVES ? exportAll.saves : exportAll.hint}
        onPress={() => void shareMarkdown(allMarkdown(pages, now), fileName())}
      />
    </Group>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // the export's own block in the card, on the rows' inset (the page that forgets everything draws it the same way)
  block: { paddingHorizontal: 16, paddingVertical: 14 },
});
