/**
 * The storage breakdown on a phone (and on the web below the wide browser): pages pushed from Drive's storage line, in the Settings look.
 *
 *   /drive/storage              the number, the bar, one row per part, and (near the limit) Make room
 *   /drive/storage/apps         each app's share
 *   /drive/storage/app/<id>     an app's sealed folder: its files, its data by size, Clear this app's data
 *
 * Back walks them: an app to Apps to Storage to Drive. The wide web shows the same views in the inspector beside the grid (./Inspector.tsx).
 * Dev (headless): ?storage=near|full|pod (the sample situations) · ?clear=1 (the folder with its confirm open) · ?y=<offset>|end.
 */

import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { type ReactNode, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePinned } from "@/core/server/use-pinned";
import { layout, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { useDevPinned } from "@/features/settings/dev-pinned";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PageFrame } from "@/nav/frame";
import { NavVeil } from "@/nav/NavVeil";
import { PageTop, pageTopInset } from "@/nav/PageTop";
import { ScrollEdge } from "@/nav/TabTitle";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { Skeleton, SkeletonBlock, SkeletonText } from "@/ui/Skeleton";
import { Toast } from "@/ui/Toast";
import { driveHref } from "../drive-route";
import { useStorageRead } from "../sync";
import { ClearSheet } from "./ClearSheet";
import { useStorageDev } from "./dev";
import { type AppRow, clearedWords, noticeOf, type StorageView, type Thing } from "./model";
import { AppFolderView, AppNotFound, AppsGroup, Breakdown, ClearAction, Unreadable } from "./parts";
import { canClearApps, clearOffered, useAppFolder, useAppRow, useLibraryItems, useStorageUnreadable, useStorageView } from "./use";

type Params = { id?: string; storage?: string; clear?: string; y?: string };

/** A pushed page's chrome: the way back (iOS: the stack's own bar), the page's frame and the scroll edge, on the grouped ground the Settings pages stand on. */
function StoragePage({
  back,
  backLabel,
  title,
  note,
  onNote,
  children,
}: {
  back: () => void;
  backLabel: string;
  title?: string;
  note: string | null;
  onNote: (note: string | null) => void;
  children: ReactNode;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const edge = useScrollEdge();
  const { y } = useLocalSearchParams<Params>();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const devScroll = useDevScroll(y, scrollRef);
  const page = (
    <ScrollView
      ref={scrollRef}
      onScroll={edge.onScroll}
      scrollEventThrottle={16}
      {...withEdgeSizes(edge, devScroll)}
      style={[styles.fill, { backgroundColor: colors.bg.grouped }]}
      contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets), paddingBottom: insets.bottom + 32 }]}
    >
      <PageFrame>
        <PageTop label={t`Back to ${backLabel}`} onBack={back} title={title} large hang titleTop={12} style={styles.back} />
        {children}
      </PageFrame>
    </ScrollView>
  );
  const toast = <Toast message={note} onDone={() => onNote(null)} bottom={insets.bottom + 12} />;
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.grouped }]}>
      {page}
      <NavVeil bottom={insets.bottom} />
      <ScrollEdge progress={edge.progress} color={colors.bg.grouped} />
      {toast}
    </View>
  );
}

/** Back one page, or (a link that arrived alone) up to the page that is its parent, never out of the tab. */
function useBack(parent: string) {
  const navigation = useNavigation();
  return () => (navigation.getState()?.index ? navigation.goBack() : router.replace(parent as never));
}

function Bones() {
  useLanguageUpdates();
  return (
    <Skeleton
      loading
      label={t`Loading your storage`}
      bones={
        <View style={styles.bones}>
          <SkeletonText variant="title.1" widths={["40%"]} />
          <SkeletonBlock height={12} radius={6} />
          <SkeletonBlock height={220} radius={12} />
        </View>
      }
    >
      {null}
    </Skeleton>
  );
}

function useStorageScreen(params: Params): { view: StorageView | undefined; items: ReturnType<typeof useLibraryItems>; unreadable: boolean } {
  useStorageDev(params.storage);
  useStorageRead();
  const view = useStorageView();
  return { view, items: useLibraryItems(), unreadable: useStorageUnreadable(view) };
}

/** The page's body before there is a reading: its bones, or (the reading keeps missing) the plain words. */
const Waiting = ({ unreadable }: { unreadable: boolean }) => (unreadable ? <Unreadable /> : <Bones />);

const toThing = (thing: Thing) => (thing.kind === "app" ? router.push(`/drive/storage/app/${thing.id}` as never) : router.push(driveHref(thing.id) as never));

export function StorageScreen() {
  useDevPinned();
  useLanguageUpdates();
  // the view's words follow the pin (./model.ts reads it): drawn again when it is chosen, changed or left
  usePinned();
  const params = useLocalSearchParams<Params>();
  const { view, items, unreadable } = useStorageScreen(params);
  const back = useBack("/drive");
  const [note, setNote] = useState<string | null>(null);
  return (
    <StoragePage back={back} backLabel={t`Drive`} title={t`Storage`} note={note} onNote={setNote}>
      {view ? (
        <Breakdown
          view={view}
          notice={noticeOf(view, items)}
          items={items}
          onApps={() => router.push("/drive/storage/apps" as never)}
          onThing={toThing}
          onNote={setNote}
          plan={() => openSettingsPage("plan")}
        />
      ) : (
        <Waiting unreadable={unreadable} />
      )}
    </StoragePage>
  );
}

export function StorageAppsScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<Params>();
  const { view, unreadable } = useStorageScreen(params);
  const back = useBack("/drive/storage");
  const [note, setNote] = useState<string | null>(null);
  return (
    <StoragePage back={back} backLabel={t`Storage`} title={t`Apps`} note={note} onNote={setNote}>
      {view ? <AppsGroup view={view} onApp={(app) => router.push(`/drive/storage/app/${app.id}` as never)} /> : <Waiting unreadable={unreadable} />}
    </StoragePage>
  );
}

export function StorageAppScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<Params>();
  const { view, unreadable } = useStorageScreen(params);
  const back = useBack("/drive/storage/apps");
  const now = useNow();
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState(() => __DEV__ && params.clear === "1" && canClearApps());
  const id = params.id ?? "";
  const folder = useAppFolder(id, now, view?.used);
  // an app that kept something and was cleared is no longer in the reading: its folder is empty, not gone; an id that is none of the person's is not found
  const row: AppRow | undefined = useAppRow(view, id);
  return (
    <StoragePage back={back} backLabel={t`Apps`} note={note} onNote={setNote}>
      {row ? (
        <>
          <AppFolderView
            row={row}
            folder={folder}
            now={now}
            onOpenFile={(file) => router.push(`/file/${encodeURIComponent(file)}` as never)}
            clear={clearOffered(row) ? <ClearAction row={row} onPress={() => setAsking(true)} /> : undefined}
          />
          {asking ? <ClearSheet row={row} onClose={() => setAsking(false)} onCleared={(freed) => setNote(clearedWords(row.name, freed))} /> : null}
        </>
      ) : view ? (
        <AppNotFound />
      ) : (
        <Waiting unreadable={unreadable} />
      )}
    </StoragePage>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, paddingTop: 8, paddingBottom: 32 },
  back: { marginBottom: 8 },
  bones: { gap: 16 },
});
