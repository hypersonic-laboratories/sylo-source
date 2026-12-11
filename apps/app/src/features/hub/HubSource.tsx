/**
 * "See full source" where the item's address does not open for a person (./source.ts): the Hub's own page of every line the item is made of, exactly as it is
 * signed into the Hub (its main text, each reference file, or an app's listing), each in the app's code view with its copy. It answers for every item, so the
 * button never leads to "not found", and it reads the same on a phone and a desktop.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { CodeView } from "@/features/chat/cards/artifacts/CodeView";
import { useLanguageUpdates } from "@/i18n/updates";
import type { HubEntry } from "./catalogue";
import { HubFrame, leaveHub, useGutter } from "./frame";
import { T } from "./look";
import { Header } from "./parts";
import { useHub } from "./use-hub";
import { shelvesFor } from "./use-shelves";
import { HUB_LINES } from "./words";

/** Each file of an item, by the name a person reads, with its text. */
export function sourceFiles(entry: HubEntry): { name: string; text: string }[] {
  if (entry.kind === "skill") return [{ name: HUB_LINES.sourceMain, text: entry.body }, ...entry.files.map((file) => ({ name: file.name, text: file.text }))];
  if (entry.kind === "soul") return [{ name: HUB_LINES.sourceMain, text: entry.body }];
  const listing = { abilities: entry.abilities, reaches: entry.reaches, never: entry.never, works: entry.works };
  return [{ name: HUB_LINES.sourceListing, text: JSON.stringify(listing, null, 2) }];
}

function File({ name, text }: { name: string; text: string }) {
  const [open, setOpen] = useState(true);
  return (
    <View style={{ gap: 8 }} testID="hub-source-file">
      <T kind="rowTitle">{name}</T>
      <CodeView code={text} language="csv" label={name} corner={16} foldAt={100000} open={open} onToggle={() => setOpen(!open)} />
    </View>
  );
}

/** The page of one item's full source (`/hub/source?id=coach`). */
export function HubSource() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const hub = useHub();
  const shelves = hub.status === "ready" ? shelvesFor(hub.catalogue) : undefined;
  // found as its own page finds it (HubPage): a pod app is on no shelf, so "See full source" on one found nothing and said it wasn't here
  const pods = hub.status === "ready" ? hub.catalogue.apps.filter((each) => each.pod) : [];
  const entry =
    shelves === undefined ? undefined : ([...shelves.apps, ...shelves.skills, ...shelves.souls, ...pods] as HubEntry[]).find((each) => each.id === id);
  return <SourceView entry={entry} loading={hub.status === "loading"} />;
}

/** The page drawn from an entry (or none), so each state of it can be shown as it is. */
export function SourceView({ entry, loading = false }: { entry: HubEntry | undefined; loading?: boolean }) {
  useLanguageUpdates();
  const gutter = useGutter();
  return (
    <HubFrame testID="hub-source-page" header={<Header onBack={() => (router.canGoBack() ? router.back() : leaveHub())} />}>
      <View style={{ paddingHorizontal: gutter, paddingTop: 8, gap: 20 }}>
        <View style={{ gap: 4 }}>
          <T kind="large" accessibilityRole="header">
            {entry === undefined ? HUB_LINES.title : HUB_LINES.sourceOf(entry.title)}
          </T>
          <T kind="sub" tone="tertiary">
            {entry === undefined ? (loading ? HUB_LINES.loading : HUB_LINES.notHere) : HUB_LINES.sourceLede}
          </T>
        </View>
        {entry === undefined ? null : sourceFiles(entry).map((file) => <File key={file.name} name={file.name} text={file.text} />)}
      </View>
    </HubFrame>
  );
}
