/**
 * Library: everything Sylo made or you kept. The route file (app/(app)/library/index.tsx)
 * only renders this.
 *
 * DESIGN INTENT
 *  1. The things themselves. Every item shows what it is on its face: a letter's first lines on its page, a
 *     receipt's merchant and total on its slip, a photo, a site's letter and title (Face.tsx). A folder's
 *     face shows the first four things in it, so the grid reads like a shelf of your things.
 *  2. Where it came from is never lost. Each item keeps its errand (its thing in Things opens) or its
 *     chat (your words and Sylo's reply), so the Library is the record's other end.
 *  3. Folders are yours and first-class: make them, nest them, move things between them. The title's +
 *     adds (Upload files, Photos on a phone, New folder, Select); a long press opens Details (where it is,
 *     where it came from, Open, Move, Rename, Delete). One icon flips the grid and the list, the same on
 *     every device you use. Uploads show in a strip with Cancel. Find it too: the filters (All · Saved ·
 *     Documents · Files · Photos · Receipts) and search read across every folder as one flat list.
 *  4. Quiet by default. Nothing animates when the tab appears (tabs are 100+/day, and tab
 *     switches stay still). The list places its bands, so a deleted item goes at once and the items after it
 *     move up a place (FoldersRow says why); Undo puts it back where it was. The desktop browser
 *     (LibraryWide) keeps its leave and settle.
 *  5. Honest: the storage header is the plan's own number (Settings → Plan), the counts are only shown
 *     once the list is here, and the footnote says these are samples.
 *
 * TWO LAYOUTS, one screen (as Mepedia)
 *  - The phone (iOS, Android) and the web below WIDE_AT: one scrolling page in the tabs' frame: the
 *    storage header, search, the filter chips, a band of folders and a grid of 2 columns (4 from medium
 *    widths) or a list; at accessibility text sizes the grid becomes a list, so a title never squeezes
 *    into half a phone. Inside a folder the title is its name, back names the folder above, and the path
 *    under the title goes to any step.
 *  - The desktop shell (LibraryWide, the web from WIDE_AT): a desktop file browser in the same column, with the
 *    same head: a click selects, and what is picked shows its details in a pane that docks beside the column;
 *    a path bar inside a folder, a grid or a list with columns, keys, multi-select, and drag onto a folder to move.
 *
 * Dev (headless): ?state=empty|loading (&arrive=<ms>: the list lands after that long) · ?filter=saved|
 * documents|files|photos|receipts · ?q=<words> · ?open=<id> (pushes its page, as a tap) · ?autoplay=delete
 * (deletes the first item, then Undo) · ?y=<offset>|end · ?rm=1 · ?at=9:41 · ?folder=<id> (d-trips,
 * d-montreal, d-bills …) · ?view=grid|list · ?selecting=1&select=<id>[,<id>…] (select mode, phone) ·
 * ?sheet=move|details|rename (on the first of ?select=) or ?sheet=new. The wide web also takes ?look=1
 * (Space's preview open) · ?autoplay=keys.
 * Item page: /library/<id> (ItemScreen). Lab: src/features/library/devRoutes.ts.
 */

import type { LegendListRef } from "@legendapp/list/react-native";
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, RefreshControl, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOCK } from "@/api";
import { layout, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { openInChat } from "@/features/things/handoff";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PAGE_SCROLL, PageFrame, usePageFrame } from "@/nav/frame";
import { NavVeil } from "@/nav/NavVeil";
import { TabHeader, useTabPullOffset } from "@/nav/TabHeader";
import { TabTitle } from "@/nav/TabTitle";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import { useScrollTop } from "@/nav/useScrollTop";
import { useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Text } from "@/ui";
import { PlaceList } from "@/ui/list-place/PlaceList";
import { Skeleton } from "@/ui/Skeleton";
import { Toast } from "@/ui/Toast";
import { useFontScale } from "../../ui/useFontScale";
import { addMenu } from "./add-menu";
import { aboveTabBar, SelectBar, ViewIconToggle } from "./DriveBars";
import { BackButton, Caption, FolderRow, FolderTile, PathLine, Pick } from "./DriveFolders";
import { DriveSheetHost } from "./DriveSheetHost";
import { backLabel, faceItems, folderWords, listing, parentOf } from "./drive-nav";
import { useDriveAvailable } from "./drive-ops";
import type { DriveFolder } from "./drive-tree";
import { GridBones, ListBones } from "./LibraryBones";
import { LibraryWide, useLibraryWide } from "./LibraryWide";
import { LockedDriveCard, LockedSetupHost, useLockedMenuItem } from "./locked/LockedEntry";
import { Empty, FilterChips, SearchField, StorageHeader } from "./parts";
import { CAN_PICK_PHOTOS } from "./pick-files";
import { type LibraryParams, useArrival, useLibraryDev } from "./screen";
import { useDriveItems, useDriveTree, useLibrary } from "./store";
import { useLibraryPull, useLibrarySync } from "./sync";
import { Row, Tile } from "./Tile";
import { TrashEntry } from "./TrashEntry";
import { ThumbHost } from "./thumb/ThumbHost";
import { FILTERS, type LibraryFilter, type LibraryItem } from "./types";
import { UploadStrip } from "./UploadStrip";
import { useDriveActions } from "./use-drive-actions";
import { useDriveNav } from "./use-drive-nav";
import { useViewChoice } from "./use-view-choice";
import { counts as countsOf, emptyWords, footWords, moreWords } from "./words";

/** From this text scale the grid becomes a list (a title in half a phone at AX sizes breaks every word). */
export const LIST_AT = 1.4;

export function LibraryScreen() {
  const params = useLocalSearchParams<LibraryParams>();
  useLibraryDev(params);
  const wide = useLibraryWide();
  if (wide) return <LibraryWide params={params} />;
  return <PhoneLibrary params={params} />;
}

function PhoneLibrary({ params }: { params: LibraryParams }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const frame = usePageFrame();
  const name = useAgentName();
  const now = useNow();
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  const items = useDriveItems();
  const tree = useDriveTree();
  const undoable = useLibrary((s) => s.undoable);
  const notice = useLibrary((s) => s.notice);
  const more = moreWords(
    useLibrary((s) => s.documentsMore),
    "pull",
  );
  const loading = useArrival(params);
  const available = useDriveAvailable();
  useLibrarySync();
  const pull = useLibraryPull();
  const [filter, setFilter] = useState<LibraryFilter>(() => FILTERS.find((f) => f === params.filter) ?? "all");
  const [query, setQuery] = useState(() => (__DEV__ && params.q) || "");
  const nav = useDriveNav(params, tree, !loading, false);
  const actions = useDriveActions(nav, tree, items);
  const { view, onView } = useViewChoice(params);
  const listRef = useRef<LegendListRef>(null);
  const edge = useScrollEdge();
  const pullTop = useTabPullOffset();
  // the list scrolls by offset, where the tab's top press and the dev scroll ask for `scrollTo`
  const scrollRef = useMemo(
    () => ({ current: { scrollTo: ({ y, animated }: { y: number; animated: boolean }) => void listRef.current?.scrollToOffset({ offset: y, animated }) } }),
    [],
  );
  const devScroll = useDevScroll(params.open ? undefined : params.y, scrollRef);
  useScrollTop("library", scrollRef);

  const open = useCallback((id: string) => router.push(`/file/${encodeURIComponent(id)}` as Href), []);

  // dev: `?open=<id>` pushes the item's page the way a tap does (its real back button)
  useEffect(() => {
    if (!__DEV__ || !params.open) return;
    const t = setTimeout(() => open(params.open!), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const here = tree.node(nav.cwd);
  const shown = useMemo(() => listing(tree, items, here ? here.id : null, filter, query), [tree, items, here, filter, query]);
  const counts = useMemo(() => countsOf(items), [items]);
  const bands = useMemo(
    () => shown.folders.map((folder) => ({ folder, faces: faceItems(tree, items, folder.id), words: folderWords(tree, items, folder.id) })),
    [shown.folders, tree, items],
  );

  // the grid: 2 columns, 4 from medium widths; a list at accessibility sizes (and then there is nothing to flip)
  const forcedList = fontScale > LIST_AT;
  const list = forcedList || view === "list";
  const cols = width >= layout.breakpoints.medium ? 4 : 2;
  const gap = cols === 4 ? 16 : 12;
  const column = frame.columnWidth;
  const tile = Math.floor((column - gap * (cols - 1)) / cols);

  const empty = emptyWords(filter, query, name);
  const nothingAtAll = !loading && items.length === 0 && tree.folders.length === 0;
  const emptyFolder = !loading && here !== undefined && shown.folders.length === 0 && shown.items.length === 0;
  // Why refs: a row is a memoised piece of a virtualised list, and must not be drawn again for a new closure every time the page is.
  const navRef = useRef(nav);
  navRef.current = nav;
  const openRef = useRef(open);
  openRef.current = open;
  const tapFolder = useCallback((id: string) => (navRef.current.selecting ? navRef.current.toggle(id) : navRef.current.go(id)), []);
  const tapItem = useCallback((id: string) => (navRef.current.selecting ? navRef.current.toggle(id) : openRef.current(id)), []);
  const details = useCallback((id: string) => navRef.current.setSheet({ kind: "details", id }), []);

  const lockedItem = useLockedMenuItem();
  const menu = available
    ? addMenu({
        upload: actions.upload,
        photos: CAN_PICK_PHOTOS ? actions.photos : undefined,
        newFolder: () => nav.setSheet({ kind: "new" }),
        select: items.length + tree.folders.length > 0 ? () => nav.setSelecting(true) : undefined,
        locked: lockedItem,
      })
    : undefined;

  const both = bands.length > 0 && shown.items.length > 0;
  const emptyPage = nothingAtAll ? (
    <Empty title={empty.title} body={empty.body} action={{ label: t`Ask ${name} for a document`, onPress: () => openInChat(t`Write a letter to `) }} />
  ) : emptyFolder ? (
    <Empty
      title={t`Nothing in here yet`}
      body={t`Add files, or make a folder to keep things together.`}
      action={available ? { label: t`Add files`, onPress: actions.upload } : undefined}
    />
  ) : shown.items.length === 0 && bands.length === 0 ? (
    <Empty
      title={empty.title}
      body={empty.body}
      action={
        query
          ? { label: t`Clear search`, onPress: () => setQuery("") }
          : filter !== "all"
            ? { label: t`Show everything`, onPress: () => setFilter("all") }
            : undefined
      }
    />
  ) : null;
  // The rows: a caption, then folders and items in bands as wide as the grid has columns, so a phone draws the few rows it shows and not a shelf of tiles.
  const rows = useMemo<ListRow[]>(() => {
    if (loading || emptyPage !== null) return [];
    const step = list ? 1 : cols;
    const out: ListRow[] = [];
    if (bands.length > 0) {
      out.push({ kind: "caption", key: "folders", words: t`Folders`, space: false });
      for (let at = 0; at < bands.length; at += step)
        out.push({ kind: "folders", key: `folders-${bands[at].folder.id}`, bands: bands.slice(at, at + step), space: at + step < bands.length });
    }
    if (shown.items.length > 0) {
      if (both) out.push({ kind: "caption", key: "items", words: here ? t`Files` : t`Everything else`, space: true });
      for (let at = 0; at < shown.items.length; at += step)
        out.push({ kind: "items", key: `items-${shown.items[at].id}`, items: shown.items.slice(at, at + step), space: at + step < shown.items.length });
    }
    return out;
  }, [loading, emptyPage, list, cols, bands, shown.items, both, here]);
  const look = useMemo<RowLook>(
    () => ({ now, selected: nav.selected, selecting: nav.selecting, gap, tile, list, onOpen: tapItem, onFolder: tapFolder, onDetails: details }),
    [now, nav.selected, nav.selecting, gap, tile, list, tapItem, tapFolder, details],
  );
  const renderItem = useCallback(({ item }: { item: ListRow }) => renderRow(item, look), [look]);

  const add = menu ? { label: menu.label, hint: menu.hint, onPress: () => nav.setSheet({ kind: "add" }) } : undefined;
  const header = (
    <PageFrame>
      <TabTitle
        title={here?.name}
        lead={here ? <BackButton label={backLabel(tree, here.id)} onPress={() => nav.go(parentOf(tree, here.id))} /> : null}
        action={add}
      />
      {here ? (
        tree.path(here.id).length > 1 ? (
          <PathLine tree={tree} cwd={here.id} go={nav.go} />
        ) : null
      ) : (
        <>
          <StorageHeader items={items} loading={loading} style={styles.storage} />
          {nothingAtAll ? null : (
            <>
              <View style={styles.searchRow}>
                <SearchField value={query} onChange={setQuery} style={styles.searchField} />
                {forcedList ? null : <ViewIconToggle view={view} onView={onView} />}
              </View>
              <FilterChips filter={filter} counts={counts} onFilter={setFilter} loading={loading} gutter={frame.gutter} />
            </>
          )}
        </>
      )}

      {here || filter !== "all" || query.trim() !== "" || loading || nav.selecting ? null : (
        <View style={styles.lockedCard}>
          <LockedDriveCard />
        </View>
      )}

      {/* the list's first read on its way: its bones, one light across them (ui/Skeleton) */}
      <Skeleton
        loading={loading}
        label={t`Loading your Drive`}
        bones={list ? <ListBones thumb={56} /> : <GridBones cols={cols} tile={tile} gap={gap} />}
        style={styles.items}
      >
        {emptyPage}
      </Skeleton>
    </PageFrame>
  );

  const footer = loading ? null : (
    <PageFrame>
      {here ? null : <TrashEntry />}
      <View style={[styles.rule, { backgroundColor: colors.separator }]} />
      {more === null ? null : (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.more}>
          {more}
        </Text>
      )}
      <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(
          MOCK ? (nothingAtAll ? t`In this preview, ${name} doesn’t keep any files of yours.` : footWords(name, true, false)) : footWords(name, false, false),
        )}
      </Text>
    </PageFrame>
  );

  const page = (
    <PlaceList
      keepId="drive"
      // a list that fills after its bones fits the window at first, which is "the end" to a keeper that holds the end: it carried the filled list to the bottom
      keepsEnd={false}
      ref={listRef}
      {...PAGE_SCROLL}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      style={styles.fill}
      contentContainerStyle={StyleSheet.flatten([
        styles.content,
        { paddingHorizontal: frame.gutter, paddingTop: insets.top, paddingBottom: insets.bottom + CLEAR },
      ])}
      data={rows}
      extraData={look}
      keyExtractor={rowKey}
      renderItem={renderItem}
      estimatedItemSize={list ? 76 : tile + 44}
      // a row holds its own press state: never reused for another tile
      recycleItems={false}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      // a pull reads the list again now: the screen stays mounted, so what it holds is only as new as the events it heard; the web has no pull
      refreshControl={
        Platform.OS === "web" ? undefined : (
          <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={colors.text.secondary} progressViewOffset={pullTop} />
        )
      }
      onScroll={edge.onScroll}
      scrollEventThrottle={16}
      {...withEdgeSizes(edge, devScroll)}
    />
  );

  // the Undo for a Move to Trash just made, else a note that one your Sylo refused is back
  const toast = (
    <Toast
      message={undoable?.message ?? notice}
      action={undoable ? { label: t`Undo`, onPress: () => useLibrary.getState().undo() } : undefined}
      onDone={() => (useLibrary.getState().undoable ? useLibrary.getState().dismissUndo() : useLibrary.getState().clearNotice())}
      bottom={insets.bottom + 12}
    />
  );

  const bar = aboveTabBar(insets.bottom);
  // iOS: the ScrollView stays the screen's first view, so UIKit finds it for the large title and the
  // tab bar's automatic insets
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {page}
      <NavVeil bottom={insets.bottom} />
      <TabHeader progress={edge.progress} action={add} />
      {nav.selecting ? (
        <SelectBar
          n={nav.selected.length}
          bottom={bar}
          onDone={nav.clear}
          onMove={() => nav.setSheet({ kind: "move", ids: nav.selected })}
          onDelete={() => actions.remove(nav.selected)}
          deletes={actions.deletes(nav.selected)}
        />
      ) : null}
      <UploadStrip bottom={nav.selecting ? bar + 72 : bar} />
      {toast}
      <DriveSheetHost nav={nav} tree={tree} items={items} now={now} actions={actions} onOpen={open} addItems={menu?.items} />
      <LockedSetupHost />
      <ThumbHost />
    </View>
  );
}

/** One band of folders, its first few faces and its count, as the shelf draws it. */
type FolderBand = { folder: DriveFolder; faces: readonly LibraryItem[]; words: string };

/** A row of the list: a caption, one band of folders, or one band of items (one item each in the list view). */
type ListRow =
  | { kind: "caption"; key: string; words: string; space: boolean }
  /** `space`: another band of the same grid follows, and the grid's own gap has to keep the gap under this one (a band is one line, so its `gap` is a column gap only). */
  | { kind: "folders"; key: string; bands: FolderBand[]; space: boolean }
  | { kind: "items"; key: string; items: LibraryItem[]; space: boolean };

/** What every row draws itself with: the page's current look, and the taps. Kept as one object so a row is drawn again only when one of these changes. */
type RowLook = {
  now: number;
  selected: readonly string[];
  selecting: boolean;
  gap: number;
  tile: number;
  list: boolean;
  onOpen: (id: string) => void;
  onFolder: (id: string) => void;
  onDetails: (id: string) => void;
};

const rowKey = (row: ListRow) => row.key;

function renderRow(row: ListRow, look: RowLook) {
  if (row.kind === "caption") return <CaptionRow words={row.words} space={row.space} />;
  if (row.kind === "folders") return <FoldersRow bands={row.bands} space={row.space} look={look} />;
  return <ItemsRow items={row.items} space={row.space} look={look} />;
}

const CaptionRow = memo(function CaptionRow({ words, space }: { words: string; space: boolean }) {
  return (
    <PageFrame>
      <Caption style={space ? styles.second : undefined}>{words}</Caption>
    </PageFrame>
  );
});

/**
 * A band is plain: the list places it, with no layout or exit animation of its own, as Tasks' Done rows and Mepedia's rows are. A band is keyed by its
 * first tile, so a delete or an Undo gives every band below it a new key: each was drawn again, and the old one's exit fade played over the band that
 * took its place, a double image down the grid. Now a delete is a cut.
 */
const FoldersRow = memo(function FoldersRow({ bands, space, look }: { bands: FolderBand[]; space: boolean; look: RowLook }) {
  return (
    <PageFrame>
      <View style={look.list ? styles.listRow : [styles.grid, { gap: look.gap }, space ? { marginBottom: look.gap } : null]}>
        {bands.map(({ folder, faces, words }) => {
          const on = look.selected.includes(folder.id);
          return (
            <Pick key={folder.id} on={on} selecting={look.selecting} inset={look.list ? 10 : 0}>
              {look.list ? (
                <FolderRow
                  folder={folder}
                  words={words}
                  now={look.now}
                  thumb={56}
                  selected={on}
                  onPress={() => look.onFolder(folder.id)}
                  onLongPress={() => look.onDetails(folder.id)}
                />
              ) : (
                <FolderTile
                  folder={folder}
                  faces={faces}
                  words={words}
                  size={look.tile}
                  now={look.now}
                  selected={on}
                  onPress={() => look.onFolder(folder.id)}
                  onLongPress={() => look.onDetails(folder.id)}
                />
              )}
            </Pick>
          );
        })}
      </View>
    </PageFrame>
  );
});

const ItemsRow = memo(function ItemsRow({ items, space, look }: { items: LibraryItem[]; space: boolean; look: RowLook }) {
  return (
    <PageFrame>
      <View style={look.list ? styles.listRow : [styles.grid, { gap: look.gap }, space ? { marginBottom: look.gap } : null]}>
        {items.map((item) => {
          const on = look.selected.includes(item.id);
          return (
            <Pick key={item.id} on={on} selecting={look.selecting} inset={look.list ? 10 : 0}>
              {look.list ? (
                <Row
                  item={item}
                  now={look.now}
                  thumb={56}
                  nativeID={`lib-${item.id}`}
                  selected={on}
                  onPress={() => look.onOpen(item.id)}
                  onLongPress={() => look.onDetails(item.id)}
                />
              ) : (
                <Tile
                  item={item}
                  size={look.tile}
                  now={look.now}
                  nativeID={`lib-${item.id}`}
                  selected={on}
                  onPress={() => look.onOpen(item.id)}
                  onLongPress={() => look.onDetails(item.id)}
                />
              )}
            </Pick>
          );
        })}
      </View>
    </PageFrame>
  );
});

/** Items in the grid's order, for a caller that needs them (the wide web's keys). */
export type Shown = readonly LibraryItem[];

/** pt between the last line and the glass (the bar's own inset is in the safe area). */
const CLEAR = 24;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingTop: 4, paddingBottom: CLEAR },
  storage: { marginTop: 2 },
  lockedCard: { marginTop: 12 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 14, marginBottom: 12 },
  searchField: { flex: 1 },
  items: { marginTop: 16 },
  second: { marginTop: 18 },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  listRow: { width: "100%" },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 32, marginBottom: 16 },
  more: { marginBottom: 8 },
});
