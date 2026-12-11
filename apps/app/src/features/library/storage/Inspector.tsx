/**
 * The storage inspector (the wide web): what is using the space, in the right-hand panel beside the grid, docked as the preview pane is (../pane.ts).
 * The storage line at the foot of the filters opens it and closes it; picking an item in the grid swaps the preview pane back in.
 *
 *   Storage  ✕                      Storage › Apps  ✕                 Storage › Apps › Price Watch  ✕
 *   14.2 GB of 25 GB used           8 apps use 3.4 GB                 [P] Price Watch · Uses 214 MB
 *   ▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱              [T] Podcast clips     1.4 GB  ›   Files · its files, listed
 *   ● Files           3.1 GB        ...                               Data · Saved items and settings, 2.1 MB
 *   ● Apps         3.4 GB  ›                                          ( Clear this app's data )   pinned at the foot
 *
 * The same views as the phone's pages (./pages.tsx), in the same parts (./parts.tsx), so a number is one place's number.
 * Dev (headless): `?inspector=storage|apps|app:<id>` opens it on that view, `?clear=1` with the confirm open on an app.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { nav, useTheme } from "@/design";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useBarInset } from "@/nav/barInset";
import { PressableScale } from "@/ui";
import { Toast } from "@/ui/Toast";
import type { LibraryItem } from "../types";
import { ClearSheet } from "./ClearSheet";
import { type AppRow, clearedWords, noticeOf, type Thing } from "./model";
import { AppFolderView, AppNotFound, AppsGroup, Breakdown, ClearAction, Crumbs, Unreadable } from "./parts";
import { canClearApps, clearOffered, useAppFolder, useAppRow, useStorageUnreadable, useStorageView } from "./use";

export type InspectorPage = { page: "storage" } | { page: "apps" } | { page: "app"; id: string };

const PAD = 16;

/** `?inspector=` as a page: "storage", "apps" or "app:<id>"; anything else is no inspector. */
export function inspectorFrom(word: string | undefined): InspectorPage | undefined {
  if (word === "storage") return { page: "storage" };
  if (word === "apps") return { page: "apps" };
  return word?.startsWith("app:") && word.length > 4 ? { page: "app", id: word.slice(4) } : undefined;
}

export function StorageInspector({
  width,
  at,
  onGo,
  onClose,
  items,
  onOpenItem,
  asking: askingFirst = false,
}: {
  width: number;
  at: InspectorPage;
  onGo: (page: InspectorPage) => void;
  onClose: () => void;
  items: readonly LibraryItem[];
  onOpenItem: (id: string) => void;
  /** Dev: the folder opens with its confirm. */
  asking?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // the shell's bar floats over the window's foot, wide enough to reach this pane: the scroll and the pinned foot stand clear of it
  const clear = useBarInset() + nav.bar + 12;
  const view = useStorageView();
  const unreadable = useStorageUnreadable(view);
  const now = useNow();
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState(askingFirst && canClearApps());
  const id = at.page === "app" ? at.id : "";
  const folder = useAppFolder(id, now, view?.used);
  const found = useAppRow(view, id);
  const row: AppRow | undefined = at.page === "app" ? found : undefined;
  const root = { label: t`Storage`, go: () => onGo({ page: "storage" }) };
  const trail =
    at.page === "storage"
      ? [{ label: t`Storage` }]
      : at.page === "apps"
        ? [root, { label: t`Apps` }]
        : [root, { label: t`Apps`, go: () => onGo({ page: "apps" }) }, { label: row?.name ?? t`App` }];
  const openThing = (thing: Thing) => (thing.kind === "app" ? onGo({ page: "app", id: thing.id }) : onOpenItem(thing.id));
  const pinned = row !== undefined && clearOffered(row);
  return (
    <View style={[styles.pane, { width, borderStartColor: colors.separator, backgroundColor: colors.bg.grouped }]} role="region" aria-label={t`Storage`}>
      <View style={[styles.head, { borderBottomColor: colors.separator }]}>
        <Crumbs trail={trail} />
        <PressableScale
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t`Close storage`}
          pressScale="pressSmall"
          style={[styles.close, { backgroundColor: colors.bg.sunken }]}
        >
          <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={13} weight="semibold" tintColor={colors.text.secondary} />
        </PressableScale>
      </View>
      <ScrollView style={styles.fill} contentContainerStyle={[styles.scroll, !pinned && { paddingBottom: 32 + clear }]} showsVerticalScrollIndicator={false}>
        {!view ? (
          unreadable ? (
            <Unreadable />
          ) : null
        ) : at.page === "storage" ? (
          <Breakdown
            view={view}
            notice={noticeOf(view, items)}
            items={items}
            inspector
            onApps={() => onGo({ page: "apps" })}
            onThing={openThing}
            onNote={setNote}
            plan={() => openSettingsPage("plan")}
          />
        ) : at.page === "apps" ? (
          <AppsGroup view={view} onApp={(app) => onGo({ page: "app", id: app.id })} />
        ) : row ? (
          <AppFolderView row={row} folder={folder} now={now} onOpenFile={onOpenItem} />
        ) : (
          <AppNotFound />
        )}
      </ScrollView>
      {pinned ? (
        <View style={[styles.foot, { borderTopColor: colors.separator, backgroundColor: colors.bg.grouped, paddingBottom: PAD + clear }]}>
          <ClearAction row={row} onPress={() => setAsking(true)} />
        </View>
      ) : null}
      {asking && row ? <ClearSheet row={row} onClose={() => setAsking(false)} onCleared={(freed) => setNote(clearedWords(row.name, freed))} /> : null}
      <Toast message={note} onDone={() => setNote(null)} bottom={pinned ? 120 + clear : 24 + clear} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  pane: { alignSelf: "stretch", borderStartWidth: StyleSheet.hairlineWidth },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: PAD,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  scroll: { padding: PAD, paddingBottom: 32 },
  foot: { padding: PAD, borderTopWidth: StyleSheet.hairlineWidth },
});
