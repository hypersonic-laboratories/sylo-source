/**
 * Trash: what the person deleted from their Drive, kept 30 days and restorable, on every device. Each item is dimmed and says how long it has left ("Deleted in 12 days").
 * A tap opens the file's preview (More: Restore, Delete forever); a folder opens its sheet (a trashed folder holds no listing: restore it to open it). Select makes
 * a bar of Restore and Delete forever; the header's More has Select and Empty Trash. The two acts that are for good hold first (./DriveSheets.tsx ForeverSheet).
 *
 *   testIDs: trash-screen · trash-empty · trash-more · trash-more-select · trash-more-empty · trash-item-<id> · trash-folder-<id> · trash-sheet-restore ·
 *   trash-sheet-forever · trash-select-bar
 */
import { plural, t } from "@lingui/core/macro";
import { type Href, router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout, useTheme } from "@/design";
import { clockNow } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PageFrame, usePageFrame } from "@/nav/frame";
import { NavVeil } from "@/nav/NavVeil";
import { pageTopInset } from "@/nav/PageTop";
import { TabTitle } from "@/nav/TabTitle";
import { Button, DetailSheet, PressableScale, Skeleton, Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { SelectBar, ViewIconToggle } from "./DriveBars";
import { BackButton, FolderRow, FolderTile, Glyph, Pick } from "./DriveFolders";
import { ForeverSheet } from "./DriveSheets";
import { useDriveView } from "./drive-view";
import { Face, faceCorner } from "./Face";
import { ListBones } from "./LibraryBones";
import type { TrashFolder } from "./library-store";
import { TILE_PAD } from "./pane";
import { useLibrary } from "./store";
import { emptyTrashWords, leavesWords, pickedByLongPress, type Root, rootsOf, trashFailedWords, trashPhase } from "./trash";
import { sizeOf } from "./words";

type Sheet = { kind: "more" } | { kind: "folder"; id: string } | { kind: "forever"; ids: readonly string[] } | { kind: "empty" };

/** What a folder in Trash holds, with when it goes: "3 items · Deleted in 12 days". */
const folderLine = (folder: TrashFolder, now: number): string => {
  const { count } = folder;
  const items = plural(count, { one: "# item", other: "# items" });
  return `${items} · ${leavesWords(folder.trashed, now)}`;
};

export function TrashScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const frame = usePageFrame();
  const trash = useLibrary((s) => s.trash);
  const notice = useLibrary((s) => s.notice);
  const { view, setView } = useDriveView();
  // the storage notice's Empty Trash link arrives with ?empty=1: the hold to empty is already asking
  const params = useLocalSearchParams<{ empty?: string }>();
  const [sheet, setSheet] = useState<Sheet | null>(() => (params.empty === "1" ? { kind: "empty" } : null));
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const now = clockNow();

  // reading again each time the screen comes forward: another device may have trashed or restored since
  useFocusEffect(
    useCallback(() => {
      void useLibrary.getState().loadTrash();
    }, []),
  );

  const roots = useMemo(() => rootsOf(trash.files, trash.folders), [trash.files, trash.folders]);
  const list = view === "list";
  const cols = width >= layout.breakpoints.medium ? 4 : 2;
  const gap = cols === 4 ? 16 : 12;
  // the tiles share the page's column (Drive's own sizing), never the window: beside the sidebar 4 window-wide tiles didn't fit and wrapped 3 + 1
  const tile = Math.floor((frame.columnWidth - gap * (cols - 1)) / cols);

  const back = () => (router.canGoBack() ? router.back() : router.replace("/drive" as Href));
  const leave = () => {
    setSelecting(false);
    setSelected([]);
  };
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  // a long press starts Select with the pressed row picked (and in Select, picks or drops it as a tap does)
  const hold = (id: string) => {
    if (!selecting) setSelecting(true);
    setSelected((s) => pickedByLongPress(s, id));
  };
  const open = (root: Root) => {
    if (selecting) return toggle(root.id);
    if (root.kind === "folder") return setSheet({ kind: "folder", id: root.id });
    router.push(`/file/${encodeURIComponent(root.id)}` as Href);
  };
  const restore = (ids: readonly string[]) => {
    useLibrary.getState().restore(ids);
    const count = ids.length;
    setNote(count === 1 ? t`Restored` : t`Restored ${count} items`);
    leave();
  };
  const forever = (ids: readonly string[]) => {
    useLibrary.getState().deleteForever(ids);
    leave();
  };

  const empty = emptyTrashWords();
  const phase = trashPhase(trash);
  const failedWords = trashFailedWords();
  const sheetView = () => {
    if (!sheet) return null;
    const close = () => setSheet(null);
    if (sheet.kind === "more") {
      type Row = { key: string; label: string; icon: { ios: string; web: string }; danger?: true; onPress: () => void };
      const rows: Row[] =
        roots.length === 0
          ? []
          : [
              { key: "select", label: t`Select`, icon: { ios: "checkmark.circle", web: "check_circle" }, onPress: () => setSelecting(true) },
              { key: "empty", label: t`Empty Trash`, icon: { ios: "trash", web: "delete_forever" }, danger: true, onPress: () => setSheet({ kind: "empty" }) },
            ];
      return (
        <DetailSheet label={t`More`} onDismiss={close} maxWidth={420} avoidKeyboard={false}>
          <View style={styles.menu}>
            {rows.length === 0 ? (
              <Text variant="callout" color="secondary">
                {empty.title}
              </Text>
            ) : null}
            {rows.map((row) => (
              <PressableScale
                key={row.key}
                accessibilityRole="button"
                accessibilityLabel={row.label}
                testID={`trash-more-${row.key}`}
                onPress={() => {
                  // the next sheet opens as this one leaves; the select mode only closes it
                  if (row.key === "select") close();
                  row.onPress();
                }}
                style={styles.menuRow}
              >
                <Glyph ios={row.icon.ios} web={row.icon.web} size={22} tint={row.danger ? colors.status.dangerText : colors.text.primary} weight="regular" />
                <Text variant="body" color={row.danger ? "danger" : undefined}>
                  {row.label}
                </Text>
              </PressableScale>
            ))}
          </View>
        </DetailSheet>
      );
    }
    if (sheet.kind === "folder") {
      const folder = trash.folders.find((f) => f.id === sheet.id);
      if (!folder) return null;
      return (
        <DetailSheet label={folder.name} onDismiss={close} maxWidth={420} avoidKeyboard={false}>
          <View style={styles.menu}>
            <Text variant="title.3" numberOfLines={2}>
              {folder.name}
            </Text>
            <Text variant="footnote" color="secondary">
              {folderLine(folder, now)}
            </Text>
            <Text variant="callout" color="secondary">
              {t`Restore it to open it.`}
            </Text>
            <View style={styles.acts}>
              <Button
                label={t`Restore`}
                variant="ink"
                testID="trash-sheet-restore"
                onPress={() => {
                  close();
                  restore([folder.id]);
                }}
              />
              <Button label={t`Delete forever`} variant="danger" testID="trash-sheet-forever" onPress={() => setSheet({ kind: "forever", ids: [folder.id] })} />
            </View>
          </View>
        </DetailSheet>
      );
    }
    if (sheet.kind === "empty") {
      return (
        <ForeverSheet
          title={t`Empty Trash?`}
          body={t`Everything in Trash is deleted for good.`}
          label={t`Empty Trash`}
          action={t`Empty Trash. Deletes everything in it for good`}
          onConfirm={() => useLibrary.getState().emptyTrash()}
          onDismiss={close}
        />
      );
    }
    const ids = sheet.ids;
    const first = roots.find((r) => r.id === ids[0]);
    const name = first ? (first.kind === "file" ? first.item.title : first.folder.name) : "";
    const count = ids.length;
    return (
      <ForeverSheet
        title={count === 1 ? t`Delete ${name} forever?` : t`Delete ${count} items forever?`}
        label={t`Delete forever`}
        action={count === 1 ? t`Delete ${name} forever` : t`Delete ${count} items forever`}
        onConfirm={() => forever(ids)}
        onDismiss={close}
      />
    );
  };

  const rowOf = (root: Root) => {
    const picked = selected.includes(root.id);
    if (root.kind === "folder") {
      const folder = { id: root.folder.id, name: root.folder.name, at: root.trashed };
      return (
        <View key={root.id} style={styles.dim} testID={`trash-folder-${root.id}`}>
          <Pick on={picked} selecting={selecting} inset={list ? 18 : TILE_PAD + 8}>
            {list ? (
              <FolderRow
                folder={folder}
                words={folderLine(root.folder, now)}
                now={now}
                selected={picked}
                onPress={() => open(root)}
                onLongPress={() => hold(root.id)}
              />
            ) : (
              <FolderTile
                folder={folder}
                faces={[]}
                words={folderLine(root.folder, now)}
                size={tile}
                now={now}
                selected={picked}
                onPress={() => open(root)}
                onLongPress={() => hold(root.id)}
              />
            )}
          </Pick>
        </View>
      );
    }
    const item = root.item;
    const words = `${leavesWords(root.trashed, now)} · ${item.kind === "document" ? sizeOf(item.file.bytes) : ""}`.replace(/ · $/, "");
    return (
      <View key={root.id} style={[styles.dim, !list && { width: tile }]}>
        <Pick on={picked} selecting={selecting} inset={list ? 18 : TILE_PAD + 8}>
          <PressableScale
            testID={`trash-item-${root.id}`}
            onPress={() => open(root)}
            onLongPress={() => hold(root.id)}
            pressScale="pressLarge"
            accessibilityRole="button"
            accessibilityLabel={`${item.title}, ${words}`}
            accessibilityState={{ selected: picked }}
            style={[
              list ? styles.listRow : styles.tile,
              picked && { backgroundColor: colors.accent.subtle },
              { borderRadius: faceCorner(list ? 40 : tile) + TILE_PAD },
            ]}
          >
            <Face item={item} size={list ? 40 : tile - TILE_PAD * 2} now={now} />
            <View style={list ? styles.fill : styles.words}>
              <Text variant={list ? "headline" : "subheadline.strong"} numberOfLines={2}>
                {item.title}
              </Text>
              <Text variant="caption" color="tertiary" numberOfLines={list ? 1 : 2}>
                {words}
              </Text>
            </View>
          </PressableScale>
        </Pick>
      </View>
    );
  };

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} testID="trash-screen">
      <ScrollView
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets), paddingBottom: insets.bottom + (selecting ? 120 : 24) }]}
      >
        <PageFrame>
          <BackButton label={t`Drive`} onPress={back} />
          <TabTitle inline title={t`Trash`} />
          <View style={styles.tools}>
            {roots.length > 0 ? <ViewIconToggle view={view} onView={setView} /> : null}
            <PressableScale
              testID="trash-more"
              accessibilityRole="button"
              accessibilityLabel={t`More`}
              accessibilityHint={t`Select, or empty Trash`}
              onPress={() => setSheet({ kind: "more" })}
              style={styles.more}
            >
              <Glyph ios="ellipsis" web="more_horiz" size={22} tint={colors.text.primary} weight="regular" />
            </PressableScale>
          </View>
          {phase === "failed" ? (
            <View style={styles.emptyBox} testID="trash-failed">
              <Glyph ios="exclamationmark.circle" web="error" size={40} tint={colors.text.tertiary} weight="regular" />
              <Text variant="title.3" align="center" accessibilityRole="header">
                {failedWords.title}
              </Text>
              <Text variant="callout" color="secondary" align="center">
                {failedWords.line}
              </Text>
              <Button label={failedWords.retry} variant="ink" testID="trash-retry" onPress={() => void useLibrary.getState().loadTrash()} />
            </View>
          ) : phase === "loading" ? (
            <Skeleton loading label={t`Loading Trash`} bones={<ListBones thumb={40} />} style={styles.loadingBox}>
              {null}
            </Skeleton>
          ) : roots.length === 0 ? (
            <View style={styles.emptyBox} testID="trash-empty">
              <Glyph ios="trash" web="delete" size={40} tint={colors.text.tertiary} weight="regular" />
              <Text variant="title.3" align="center" accessibilityRole="header">
                {empty.title}
              </Text>
              <Text variant="callout" color="secondary" align="center">
                {empty.line}
              </Text>
            </View>
          ) : (
            <>
              {roots.length > 0 ? (
                <Text variant="footnote" color="secondary" style={styles.lead}>
                  {empty.line}
                </Text>
              ) : null}
              <View style={list ? styles.list : [styles.grid, { gap }]}>{roots.map(rowOf)}</View>
            </>
          )}
        </PageFrame>
      </ScrollView>
      {selecting ? (
        <View testID="trash-select-bar" style={styles.bar} pointerEvents="box-none">
          <SelectBar
            n={selected.length}
            bottom={insets.bottom + 8}
            onDone={leave}
            onMove={() => undefined}
            onDelete={() => undefined}
            trash={{ onRestore: () => restore(selected), onForever: () => setSheet({ kind: "forever", ids: selected }) }}
          />
        </View>
      ) : null}
      <Toast
        message={note ?? notice}
        onDone={() => (note ? setNote(null) : useLibrary.getState().clearNotice())}
        bottom={insets.bottom + (selecting ? 84 : 12)}
      />
      <NavVeil bottom={insets.bottom} />
      {sheetView()}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact },
  tools: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 4 },
  more: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  lead: { marginBottom: 12 },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  list: { gap: 4 },
  dim: { opacity: 0.64 },
  tile: { padding: TILE_PAD, gap: 6 },
  words: { gap: 2, paddingHorizontal: 2 },
  listRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6, paddingHorizontal: 6, minHeight: layout.hit },
  loadingBox: { paddingTop: 8 },
  emptyBox: { alignItems: "center", gap: 10, paddingVertical: 56, paddingHorizontal: 24 },
  menu: { gap: 8 },
  menuRow: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 52 },
  acts: { gap: 4, marginTop: 12 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0 },
});
