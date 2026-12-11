/**
 * The Drive on the desktop shell (the founder: "keep it different on the web app, more optimized"): a desktop file browser in the page's own
 * column, not the phone's grid with a pointer.
 *
 *   Drive                                              ＋
 *   ▓▓░░ 1.2 GB of 5 GB used · 29 items here                ›
 *   ( 🔍 Search your Drive                        / )  ▦ ☰        │  details pane     │
 *   (All 29) (Saved 7) (Documents 8) (Photos 8) …                 │  (what's picked,  │
 *   FOLDERS                                                       │   larger: viewer, │
 *   [folder][folder][folder][folder]                              │   facts, Open ·   │
 *   EVERYTHING ELSE                                               │   Move · Rename)  │
 *   [face][face][face][face]                                      │ [ Hold to delete ]│
 *
 * - The column: the page's own (nav/frame.ts), so the title, the search and the grid stand where Feed's, Ideas' and Mepedia's do and nothing
 *   moves when you switch tabs. The head is the phone-width Drive's (the storage line, the search, the filters as chips), so the two layouts
 *   read as one page; inside a folder the path bar takes the chips' place, each step goes there, and the grid or the list (one choice, kept
 *   with your preferences and the same on every device) shows the folders first, then what is in them. The whole page scrolls, as every tab's does.
 * - The pane: details beside the column, docked at the page's trailing edge at full height. It opens only when asked: Details in an item's menu, or
 *   the (i) in the header (the selection's, else this folder's, else the storage's). It slides in and away (Escape, or the (i) again), so a Drive
 *   nobody asked details of is the plain column. The grid keeps its columns when it opens (./pane.ts). The storage's breakdown opens in the same
 *   place. Under WIDE_AT the phone-width layout takes over.
 * - Clicks, as Google Drive's and OneDrive's: a click opens (a folder goes in, a file shows its page, the lightbox). ⌘ or Ctrl adds or takes away
 *   from the selection and Shift selects a run (a bar over the page then moves or trashes them). A right click, the ⋯ that shows on hover or focus,
 *   or the Menu key opens the item's menu: Open, Move, Rename, Details, Download, Share, Move to Trash. The folder and the selection live in the
 *   URL (`?folder=`, `?select=`), written a beat after they change.
 * - Keys (while the Drive is the page you're on, never while you type, never under a dialog):
 *   arrows move (Shift extends), Enter opens, F2 renames, Space previews larger (QuickLook), / searches, ⌘A
 *   selects all, ⌘↑ goes up a folder, Escape clears, and Delete (or Backspace) moves the selection to Trash.
 * - Drag selected things onto a folder (a tile, a row or a crumb) to move them; drag a file out:
 *   Chrome and Edge save it where you drop it (a file made from the sample; a link drops its address).
 *   Files from your computer are not taken by a drop: the + uploads them.
 * - Nothing animates when the Drive appears; a deleted item leaves and the grid settles into the gap.
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useFocusEffect } from "expo-router";
import { type ComponentRef, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type GestureResponderEvent, Platform, RefreshControl, StyleSheet, type TextInput, useWindowDimensions, View } from "react-native";
import Animated, { Easing, LayoutAnimationConfig, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOCK } from "@/api";
import { haptic, radius, useReducedMotion, useTheme } from "@/design";
import { CARD_W } from "@/features/sidechats/menu-place";
import { openInChat } from "@/features/things/handoff";
import { useListMotion } from "@/features/things/motion";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PAGE_SCROLL_ROOM, PAGE_SCROLL_VIEW, usePageFrame, usePageRoom } from "@/nav/frame";
import { BarMenu, type BarMenuItem } from "@/nav/sylonav/BarMenu";
import { TabHeader } from "@/nav/TabHeader";
import { TabTitle } from "@/nav/TabTitle";
import { useTitleRow } from "@/nav/title-row";
import { useScrollEdge } from "@/nav/useScrollEdge";
import { useScrollTop } from "@/nav/useScrollTop";
import { useBesideWindow } from "@/nav/website";
import { useAgentName } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";
import { keyIsAControls } from "@/ui/keyOwner";
import { PlaceScrollView } from "@/ui/list-place/PlaceScrollView";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { Skeleton } from "@/ui/Skeleton";
import { Toast } from "@/ui/Toast";
import { addMenu } from "./add-menu";
import { type DetailActions, DetailsPane, FolderDetails, SelectionDetails } from "./DetailsView";
import { SelectBar } from "./DriveBars";
import { Caption, dropHere, FolderRow, FolderTile, Glyph, PathBar } from "./DriveFolders";
import { DriveSheetHost } from "./DriveSheetHost";
import { domId, faceItems, folderWords, gridStep, isTile, listing, movable, parentOf } from "./drive-nav";
import { useDriveAvailable } from "./drive-ops";
import { canWriteDrive } from "./drive-writes";
import { canSave, canShare, download, shareItem } from "./files";
import { GridBones, ListBones } from "./LibraryBones";
import { LockedDriveCard, LockedSetupHost, useLockedMenuItem } from "./locked/LockedEntry";
import { PreviewPane } from "./PreviewPane";
import { browserGeometry, paneAbout } from "./pane";
import { Empty, FilterChips, SearchField, StorageHeader } from "./parts";
import { QuickLook } from "./QuickLook";
import { type LibraryParams, useArrival } from "./screen";
import { type InspectorPage, inspectorFrom, StorageInspector } from "./storage/Inspector";
import { useDriveItems, useDriveTree, useLibrary } from "./store";
import { useLibraryPull, useLibrarySync } from "./sync";
import { Row, Tile } from "./Tile";
import { TrashEntry } from "./TrashEntry";
import { ThumbHost } from "./thumb/ThumbHost";
import { deleteAct, moreHint } from "./trash";
import { FILTERS, type LibraryFilter, type LibraryItem } from "./types";
import { UploadStrip } from "./UploadStrip";
import { useDriveActions } from "./use-drive-actions";
import { useDriveDrag } from "./use-drive-drag";
import { useDriveNav } from "./use-drive-nav";
import { useViewChoice } from "./use-view-choice";
import { ListHead, ViewToggle } from "./WideSide";
import { clickIntent, type MenuAct, menuActs, menuTargets } from "./wide-clicks";
import { countLine, counts as countsOf, emptyWords, footWords, moreWords } from "./words";

/**
 * The page's width (beside the sidebar and Your Sylo's panel) from which the web shows the file browser: the least that holds the open pane
 * beside four tiles of the grid, clear of the website's ▯ (./pane.ts). A narrower page (a small window, or Your Sylo open beside it) keeps the
 * phone-width layout: the same column and the same four tiles, without the pointer's selection.
 */
export const WIDE_AT = 1000;
/** What the website's ▯ takes at the page's leading edge (16 in, 44 across, nav/ChatBesideToggle.web.tsx) and the air after it. */
const TOGGLE_CLEAR = 72;
const PANE_MS = 240;

export function useLibraryWide(): boolean {
  const { main } = usePageRoom();
  return Platform.OS === "web" && main >= WIDE_AT;
}

export function LibraryWide({ params }: { params: LibraryParams }) {
  useLanguageUpdates();
  const writable = canWriteDrive();
  const { colors, scheme } = useTheme();
  const motion = useListMotion();
  const name = useAgentName();
  const now = useNow();
  const { height } = useWindowDimensions();

  const items = useDriveItems();
  const tree = useDriveTree();
  const undoable = useLibrary((s) => s.undoable);
  const notice = useLibrary((s) => s.notice);
  const documentsMore = useLibrary((s) => s.documentsMore);
  // the web has no pull: reopening the page reads again
  const more = moreWords(documentsMore, Platform.OS === "web" ? "reopen" : "pull");
  const loading = useArrival(params);
  const available = useDriveAvailable();
  useLibrarySync();
  const pull = useLibraryPull();
  const [filter, setFilter] = useState<LibraryFilter>(() => FILTERS.find((f) => f === params.filter) ?? "all");
  const [query, setQuery] = useState(() => (__DEV__ && params.q) || "");
  const nav = useDriveNav(params, tree, !loading, true);
  const actions = useDriveActions(nav, tree, items);
  const { view, onView } = useViewChoice(params);
  const { selected, setSelected } = nav;
  const [cursor, setCursor] = useState<string | null>(() => selected[selected.length - 1] ?? null);
  const anchor = useRef<string | null>(cursor);
  // the cursor as of the last render, for callbacks that run later (Quick Look's close)
  const cursorRef = useRef<string | null>(cursor);
  const [look, setLookState] = useState(() => __DEV__ && params.look === "1" && selected.length > 0);
  /** Quick Look on or off; off puts keyboard focus back on the item it ended on. */
  const setLook = (on: boolean) => {
    setLookState(on);
    if (!on && cursorRef.current) {
      const id = cursorRef.current;
      requestAnimationFrame(() => focusTile(id));
    }
  };
  /** What the details pane is about, once asked for (the menu's Details, the header's (i)); a click never docks it. */
  const [detailsIds, setDetailsIds] = useState<readonly string[] | null>(null);
  /** An item's menu: whose, and where it hangs (the pointer, or the ⋯). */
  const [itemMenu, setMenu] = useState<{ ids: readonly string[]; x: number; y: number } | null>(null);
  /** The item the pointer or the keyboard focus is on: it shows its ⋯. */
  const [hot, setHot] = useState<string | null>(null);
  const search = useRef<ComponentRef<typeof TextInput>>(null);
  /** The Drive's own element (on the web, a DOM element): what its keys, its drags and its double click listen under. */
  const rootEl = useRef<View>(null);

  // ── geometry: computed from the window and the panel, never measured
  // the page: what the shell leaves, less a panel docked beside it and the website's main chat where it stands beside the page (nav/frame.ts)
  const { main } = usePageRoom();
  // what's on show: this folder's folders and files, or one flat list while a filter or a search is on
  const here = tree.node(nav.cwd);
  const listed = useMemo(() => listing(tree, items, here ? here.id : null, filter, query), [tree, items, here, filter, query]);
  // everything on show in the order the browser draws it: the folders first
  const order = useMemo(() => [...listed.folders.map((f) => f.id), ...listed.items.map((i) => i.id)], [listed]);
  const bands = useMemo(
    () => listed.folders.map((folder) => ({ folder, faces: faceItems(tree, items, folder.id), words: folderWords(tree, items, folder.id) })),
    [listed.folders, tree, items],
  );
  // of it what's selected (a filter or a search can hide some: they stay selected, out of sight)
  const picked = useMemo(() => (loading ? NONE : listed.items.filter((i) => selected.includes(i.id))), [loading, listed.items, selected]);
  const pickedFolders = useMemo(() => (loading ? [] : listed.folders.filter((f) => selected.includes(f.id))), [loading, listed.folders, selected]);
  const pickedN = picked.length + pickedFolders.length;
  // what the pane is about (asked for, not picked): it can be in a folder other than the one on show
  const detailItems = useMemo(() => (loading || !detailsIds ? NONE : items.filter((i) => detailsIds.includes(i.id))), [loading, detailsIds, items]);
  const detailFolders = useMemo(() => (loading || !detailsIds ? [] : detailsIds.flatMap((id) => tree.node(id) ?? [])), [loading, detailsIds, tree]);
  const detailN = detailItems.length + detailFolders.length;
  // the storage inspector takes the pane's place while it is open; picking an item brings the preview back
  const [inspector, setInspector] = useState<InspectorPage | null>(() => (__DEV__ ? (inspectorFrom(params.inspector) ?? null) : null));
  const insets = useSafeAreaInsets();
  const frame = usePageFrame();
  // the pane docks while details are asked for (or the storage's breakdown is open) and is away otherwise: a Drive is the page's column
  const paneOpen = inspector !== null || detailN > 0;
  // the ▯ on the page stands at its leading edge (the website's, and a desktop window with no title row): beside the open pane the column keeps clear of it
  const besideWindow = useBesideWindow();
  const titleRow = useTitleRow();
  const toggleOnPage = besideWindow && !titleRow;
  const { paneW, column, cols, tile, gap, outset } = browserGeometry({
    main,
    columnMax: frame.columnMax,
    gutter: frame.gutter,
    scroll: PAGE_SCROLL_ROOM,
    pane: paneOpen,
    clear: toggleOnPage ? TOGGLE_CLEAR : 0,
  });
  // the list's From and When columns, where the column has room for them
  const columns = { from: column >= 560, when: column >= 400 };

  const counts = useMemo(() => countsOf(items), [items]);
  const focusId = cursor && order.includes(cursor) ? cursor : (order[0] ?? null);

  // the details of a place are not the details of the next one
  useEffect(() => setDetailsIds(null), [nav.cwd]);

  const open = useCallback((id: string) => router.push(`/file/${encodeURIComponent(id)}` as Href), []);
  /** Open a thing: a folder goes in, a file shows its page. */
  const openEntry = (id: string) => (tree.node(id) ? nav.go(id) : open(id));

  const focusTile = (id: string) => {
    const el = document.getElementById(domId(id));
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  };

  /** Select `id` as a click with these keys would. */
  const choose = (id: string, how: { meta?: boolean; shift?: boolean } = {}) => {
    if (how.shift && anchor.current) {
      const a = order.indexOf(anchor.current);
      const b = order.indexOf(id);
      if (a >= 0 && b >= 0) {
        const run = order.slice(Math.min(a, b), Math.max(a, b) + 1);
        setSelected(how.meta ? [...new Set([...selected, ...run])] : run);
        setCursor(id);
        return;
      }
    }
    if (how.meta) {
      setSelected(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
      setCursor(id);
      anchor.current = id;
      return;
    }
    setSelected([id]);
    setCursor(id);
    anchor.current = id;
  };

  const onTile = (id: string) => (e: GestureResponderEvent) => {
    const ev = e as unknown as {
      metaKey?: boolean;
      ctrlKey?: boolean;
      shiftKey?: boolean;
      nativeEvent?: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean };
    };
    const n = ev.nativeEvent ?? {};
    const meta = !!(ev.metaKey ?? n.metaKey) || !!(ev.ctrlKey ?? n.ctrlKey);
    const shift = !!(ev.shiftKey ?? n.shiftKey);
    if (clickIntent({ meta, shift }) === "select") {
      choose(id, { meta, shift });
      return;
    }
    // a plain click opens, as in Google Drive: a folder goes in, a file shows its page
    setCursor(id);
    anchor.current = id;
    if (selected.length) setSelected([]);
    openEntry(id);
  };

  /** What a menu on `id` is about: the selection when `id` is one of several picked, else `id` alone. */
  const targetsOf = (id: string): readonly string[] => menuTargets(ids, id);
  const openMenuAt = (id: string, x: number, y: number) => {
    setCursor(id);
    setMenu({ ids: targetsOf(id), x, y });
  };
  /** The menu from a control's own box (the ⋯, or the Menu key on a tile): hung from its lower edge. */
  const openMenuFrom = (id: string, from: string) => {
    const r = document.getElementById(from)?.getBoundingClientRect();
    if (r) openMenuAt(id, r.left, r.bottom);
  };

  /** After a delete of files, the one that took the first one's place (or the one before) is the new selection. */
  const remove = () => {
    const ids = picked.map((i) => i.id);
    if (!ids.length || !writable) return;
    const first = Math.min(...ids.map((id) => order.indexOf(id)));
    const rest = order.filter((id) => !ids.includes(id));
    const next = rest[Math.min(first, rest.length - 1)] ?? null;
    actions.remove(ids);
    setLook(false);
    setSelected(next ? [next] : []);
    setCursor(next);
    anchor.current = next;
    if (next) requestAnimationFrame(() => focusTile(next));
  };

  /** Quick Look's arrows: the next or previous file in the grid's order, selected alone. */
  const step = (by: -1 | 1) => {
    const ids = listed.items.map((i) => i.id);
    const at = focusId ? ids.indexOf(focusId) : -1;
    const id = ids[Math.min(ids.length - 1, Math.max(0, at + by))];
    if (!id) return;
    setCursor(id);
    anchor.current = id;
    focusTile(id);
  };

  /** What the details pane's buttons do to what is selected. */
  const ids = selected.filter((id) => order.includes(id));
  const askMove = (these: readonly string[]) => nav.setSheet({ kind: "move", ids: these });
  const canRename = (id: string) => !!tree.node(id) || items.some((i) => i.id === id && movable(i, MOCK));
  const rename = (id: string) => {
    if (canRename(id)) nav.setSheet({ kind: "rename", id });
  };

  // ── drag: out to the desktop, and onto a folder to move
  const drop = useDriveDrag({
    items,
    tree,
    selected,
    pick: (id) => choose(id),
    move: (these, to) => void actions.moveNow(these, to),
    redo: `${order.join(",")}:${view}`,
    root: rootEl,
  });

  // ── keys
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const active = document.activeElement as HTMLElement | null;
    const root = rootEl.current as HTMLElement | null;
    const typing = !!active && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable);
    const inSearch = typing && active === (search.current as unknown as HTMLElement | null);
    // never under a dialog or a panel that isn't ours (Settings, the shortcuts, Your Sylo, a menu)
    if (active && active !== document.body && root && !root.contains(active)) return;
    // a sheet over the Drive (move, a name, details) takes its own keys
    if (nav.sheet) return;
    // a key pressed on a control is the control's (the storage line is a link, a header button is a button): only the tiles are the grid's own
    if (!inSearch && keyIsAControls(e, isTile)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (inSearch) {
      if (e.key === "Escape" || e.key === "ArrowDown") {
        e.preventDefault();
        (search.current as unknown as HTMLElement | null)?.blur();
        // into the grid: the selection if any of it is on show, else the first result
        const id = focusId ?? order[0];
        if (id) {
          setCursor(id);
          focusTile(id);
        }
      }
      return;
    }
    if (look) {
      if (e.key === " " || e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setLook(false);
        return;
      }
      if (e.key === "Enter" && focusId) {
        e.preventDefault();
        e.stopPropagation();
        setLook(false);
        open(focusId);
        return;
      }
      if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        step(e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1);
      }
      return;
    }
    if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && focusId) {
      e.preventDefault();
      const r = document.getElementById(domId(focusId))?.getBoundingClientRect();
      if (r) openMenuAt(focusId, r.left + 24, r.top + Math.min(r.height, 48));
      return;
    }
    if (e.key === "/" && !mod) {
      e.preventDefault();
      search.current?.focus();
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected([...order]);
      return;
    }
    if (mod && e.key === "ArrowUp" && here) {
      e.preventDefault();
      nav.go(parentOf(tree, here.id));
      return;
    }
    if (e.key === "Escape" && selected.length) {
      e.preventDefault();
      setSelected([]);
      return;
    }
    if (e.key === "Escape" && detailsIds) {
      e.preventDefault();
      setDetailsIds(null);
      return;
    }
    // the storage inspector closes the way the preview does; a dialog over it (Clear's confirm) takes the key first
    if (e.key === "Escape" && inspector && !document.querySelector('[role="dialog"]')) {
      e.preventDefault();
      setInspector(null);
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && pickedN) {
      e.preventDefault();
      // a Move to Trash, a plain press; the documents your Sylo wrote hold first, in their sheet
      if (!e.repeat) {
        if (pickedFolders.length) actions.remove(ids);
        else remove();
      }
      return;
    }
    if (e.key === "F2" && focusId) {
      e.preventDefault();
      rename(focusId);
      return;
    }
    if (e.key === "Enter" && focusId && !mod) {
      e.preventDefault();
      e.stopPropagation();
      openEntry(focusId);
      return;
    }
    if (e.key === " " && focusId && !tree.node(focusId)) {
      e.preventDefault();
      e.stopPropagation();
      setLook(true);
      return;
    }
    const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!dir || !order.length) return;
    e.preventDefault();
    const at = focusId ? order.indexOf(focusId) : -1;
    const vertical = e.key === "ArrowDown" || e.key === "ArrowUp";
    const to =
      at < 0
        ? 0
        : vertical && view === "grid"
          ? gridStep(listed.folders.length, order.length, cols, at, dir as -1 | 1)
          : Math.min(order.length - 1, Math.max(0, at + dir));
    const id = order[to];
    // arrows move the cursor; Shift extends a selection, a plain arrow picks nothing (nothing docks)
    if (e.shiftKey) choose(id, { shift: true });
    else {
      setCursor(id);
      anchor.current = id;
    }
    focusTile(id);
  };
  const menuAt = useRef<(id: string, x: number, y: number) => void>(() => {});
  // the listeners call the newest handlers (set after each render, never during one)
  useEffect(() => {
    keys.current = onKeyDown;
    menuAt.current = openMenuAt;
    cursorRef.current = cursor;
  });
  // on the Drive's own element: a right click on an item opens its menu, and the pointer or the focus on one shows its ⋯. The element is this screen's
  // own (its ref), never the one its id finds: a folder is another Drive screen over this one, and the page keeps the one beneath
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const root = rootEl.current as HTMLElement | null;
    if (!root) return;
    const itemOf = (e: Event) => (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[id^="lib-"]');
    const context = (e: MouseEvent) => {
      const el = itemOf(e);
      if (!el) return;
      e.preventDefault();
      menuAt.current(el.id.slice(4), e.clientX, e.clientY);
    };
    const over = (e: Event) => {
      const el = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[id^="lib-"], [id^="more-"]');
      if (el) setHot(el.id.slice(el.id.startsWith("lib-") ? 4 : 5));
    };
    const leave = () => setHot(null);
    root.addEventListener("contextmenu", context);
    root.addEventListener("pointerover", over);
    root.addEventListener("focusin", over);
    root.addEventListener("pointerleave", leave);
    return () => {
      root.removeEventListener("contextmenu", context);
      root.removeEventListener("pointerover", over);
      root.removeEventListener("focusin", over);
      root.removeEventListener("pointerleave", leave);
    };
  }, []);

  // the keys listen only while the Library is the page you're on (a tab stays mounted when you leave it)
  useFocusEffect(
    useCallback(() => {
      const down = (e: KeyboardEvent) => keys.current(e);
      // capture: Enter and Space reach us before a focused tile's own button press
      window.addEventListener("keydown", down, true);
      return () => {
        window.removeEventListener("keydown", down, true);
      };
    }, []),
  );

  // dev: `?autoplay=keys` walks the keys as a hand would (focus, arrows, Shift, Space, step, Escape, Enter)
  useEffect(() => {
    if (!__DEV__ || params.autoplay !== "keys") return;
    const press = (key: string, opts: KeyboardEventInit = {}) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true, ...opts }));
    };
    const beats: [number, () => void][] = [
      [1500, () => press("ArrowRight")],
      [2300, () => press("ArrowRight")],
      [3100, () => press("ArrowDown")],
      [3900, () => press("ArrowRight", { shiftKey: true })],
      [4700, () => press("ArrowLeft")],
      [5500, () => press(" ")],
      [7000, () => press("ArrowRight")],
      [8000, () => press("ArrowRight")],
      [9000, () => press("Escape")],
      [10000, () => press("/")],
    ];
    const ts = beats.map(([at, run]) => setTimeout(run, at + (Number(params.delay) || 0)));
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const empty = emptyWords(filter, query, name);
  const nothingAtAll = !loading && items.length === 0 && tree.folders.length === 0;
  const emptyFolder = !loading && here !== undefined && order.length === 0 && !listed.flat;
  const focusItem = listed.items.find((i) => i.id === focusId);
  const lockedItem = useLockedMenuItem();
  const menu = available ? addMenu({ upload: actions.upload, newFolder: () => nav.setSheet({ kind: "new" }), locked: lockedItem }) : undefined;
  const count = listed.items.length + listed.folders.length;
  const both = bands.length > 0 && listed.items.length > 0;

  /** The ⋯ over an item's corner, while the pointer or focus is on it: the same menu as a right click (a touch screen's, a keyboard's way in). */
  const moreButton = (id: string) =>
    hot === id || itemMenu?.ids.includes(id) ? (
      <PressableScale
        nativeID={`more-${id}`}
        onPress={() => openMenuFrom(id, `more-${id}`)}
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={t`More actions`}
        accessibilityHint={moreHint(actions.deletes([id]))}
        containerStyle={[styles.moreBox, view === "grid" ? styles.moreGrid : styles.moreList]}
        style={[styles.moreBtn, { backgroundColor: colors.bg.surface, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]}
      >
        <Glyph ios="ellipsis" web="more_horiz" size={20} tint={colors.text.primary} />
      </PressableScale>
    ) : null;

  const downloadable = ids.flatMap((id) => items.find((i) => i.id === id && canSave(i)) ?? []);
  const downloadPicked = () =>
    void (async () => {
      for (const f of downloadable) {
        await download(f, scheme);
        await new Promise((r) => setTimeout(r, 250));
      }
    })();

  const menuItems = (these: readonly string[]): BarMenuItem[] => {
    const one = these.length === 1 ? these[0] : null;
    const files = these.flatMap((id) => items.find((i) => i.id === id) ?? []);
    const saveable = files.filter(canSave);
    const sym = (ios: string, web: string) => ({ ios, android: web, web }) as BarMenuItem["icon"];
    const del = deleteAct(actions.deletes(these));
    const acts = menuActs({
      count: these.length,
      writable,
      canMove: these.every((id) => tree.node(id) || items.some((i) => i.id === id && movable(i, MOCK))),
      canRename: !!one && canRename(one),
      saveable: saveable.length,
      shareable: files.length === 1 && canShare(files[0]),
    });
    const row: Record<MenuAct, BarMenuItem> = {
      open: { key: "open", label: t`Open`, icon: sym("arrow.up.forward.app", "open_in_new"), onPress: () => one && openEntry(one) },
      move: { key: "move", label: t`Move`, icon: sym("folder", "drive_file_move"), onPress: () => askMove(these) },
      rename: { key: "rename", label: t`Rename`, icon: sym("pencil", "edit"), onPress: () => one && rename(one) },
      details: {
        key: "details",
        label: t`Details`,
        icon: sym("info.circle", "info"),
        onPress: () => {
          setInspector(null);
          setDetailsIds(these);
        },
      },
      download: {
        key: "download",
        label: t`Download`,
        icon: sym("arrow.down.circle", "download"),
        onPress: () =>
          void (async () => {
            for (const f of saveable) {
              await download(f, scheme);
              await new Promise((r) => setTimeout(r, 250));
            }
          })(),
      },
      share: { key: "share", label: t`Share`, icon: sym("square.and.arrow.up", "share"), onPress: () => void shareItem(files[0], scheme) },
      trash: {
        key: "trash",
        label: del.label,
        icon: sym(del.ios, del.web),
        danger: true,
        onPress: () => {
          actions.remove(these);
          setSelected([]);
          setDetailsIds(null);
        },
      },
    };
    return acts.map((act) => row[act]);
  };

  const folderEntry = ({ folder, faces, words }: (typeof bands)[number]) =>
    view === "grid" ? (
      <Animated.View key={folder.id} layout={motion.settle} entering={motion.enter} exiting={motion.exit}>
        {moreButton(folder.id)}
        <FolderTile
          folder={folder}
          faces={faces}
          words={words}
          size={tile}
          now={now}
          option
          selected={selected.includes(folder.id)}
          drop={dropHere(drop, folder.id)}
          focusable={folder.id === focusId}
          nativeID={domId(folder.id)}
          onPress={onTile(folder.id)}
        />
      </Animated.View>
    ) : (
      <Animated.View key={folder.id} layout={motion.settle} entering={motion.enter} exiting={motion.exit}>
        {moreButton(folder.id)}
        <FolderRow
          folder={folder}
          words={words}
          now={now}
          wide={columns}
          option
          thumb={36}
          selected={selected.includes(folder.id)}
          drop={dropHere(drop, folder.id)}
          focusable={folder.id === focusId}
          nativeID={domId(folder.id)}
          onPress={onTile(folder.id)}
        />
      </Animated.View>
    );

  const itemEntry = (item: LibraryItem) => (
    <Animated.View key={item.id} layout={motion.settle} entering={motion.enter} exiting={motion.exit}>
      {moreButton(item.id)}
      {view === "grid" ? (
        <Tile
          item={item}
          size={tile}
          now={now}
          dense={tile < DENSE_UNDER}
          option
          selected={selected.includes(item.id)}
          focusable={item.id === focusId}
          nativeID={domId(item.id)}
          onPress={onTile(item.id)}
        />
      ) : (
        <Row
          item={item}
          now={now}
          wide={columns}
          option
          thumb={36}
          selected={selected.includes(item.id)}
          focusable={item.id === focusId}
          nativeID={domId(item.id)}
          onPress={onTile(item.id)}
        />
      )}
    </Animated.View>
  );

  const gridOrList = (children: ReactNode) =>
    view === "grid" ? (
      <View style={[styles.grid, { gap, marginHorizontal: -outset }]} {...listbox()}>
        {children}
      </View>
    ) : (
      <View {...listbox()}>{children}</View>
    );

  // what the docked pane shows: one file keeps its viewer (./PreviewPane.tsx); a folder, or a mix, the details body
  const paneActions = (these: readonly string[]): DetailActions => ({
    onMove: writable && these.every((id) => tree.node(id) || items.some((i) => i.id === id && movable(i, MOCK))) ? () => askMove(these) : undefined,
    onRename: writable && these.length === 1 && canRename(these[0]) ? () => rename(these[0]) : undefined,
    onDelete: writable
      ? () => {
          actions.remove(these);
          setDetailsIds(null);
        }
      : undefined,
    deletes: actions.deletes(these),
  });
  const detailIds = [...detailFolders.map((f) => f.id), ...detailItems.map((i) => i.id)];
  const pane = inspector ? (
    <StorageInspector
      width={paneW}
      at={inspector}
      onGo={setInspector}
      onClose={() => setInspector(null)}
      items={items}
      onOpenItem={open}
      asking={__DEV__ && params.clear === "1"}
    />
  ) : detailN === 0 ? null : detailFolders.length === 0 ? (
    <PreviewPane
      width={paneW}
      items={detailItems}
      now={now}
      tree={tree}
      onDelete={writable ? () => paneActions(detailIds).onDelete?.() : undefined}
      deletes={actions.deletes(detailIds)}
      onMove={writable ? () => askMove(detailIds) : undefined}
      onRename={writable ? () => rename(detailItems[0].id) : undefined}
      onGo={(to) => nav.go(to)}
      sample={MOCK}
    />
  ) : (
    <DetailsPane width={paneW}>
      {detailN === 1 && detailFolders[0] ? (
        <FolderDetails folder={detailFolders[0]} tree={tree} items={items} now={now} actions={paneActions(detailIds)} onGo={(to) => nav.go(to)} />
      ) : (
        <SelectionDetails n={detailN} bytes={detailItems.reduce((n, i) => n + (i.kind === "link" ? 0 : i.file.bytes), 0)} actions={paneActions(detailIds)} />
      )}
    </DetailsPane>
  );

  /** The header's (i): the details of what is selected, else of this folder, else the storage's breakdown; again, it closes. */
  const toggleDetails = () => {
    if (paneOpen) {
      setInspector(null);
      setDetailsIds(null);
    } else showAbout(paneAbout(ids, here?.id));
  };
  const showAbout = (about: ReturnType<typeof paneAbout>) => {
    if (about.kind === "ids") {
      setInspector(null);
      setDetailsIds(about.ids);
    } else setInspector({ page: "storage" });
  };
  // an open pane follows the selection: a pick shows its details, and letting go falls back to the folder's, then the storage's
  const pickKey = selected.join("\n");
  const followed = useRef(pickKey);
  useEffect(() => {
    if (followed.current === pickKey) return;
    followed.current = pickKey;
    if (paneOpen) showAbout(paneAbout(ids, here?.id));
  }, [pickKey]);

  // the page's own ground (not a tile, a button or a field) lets the selection go, as a click on a folder's empty space does on a desktop
  const onGround = (e: { target: unknown }) => {
    if (selected.length === 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.(CONTROLS)) return;
    setSelected([]);
  };
  const scroller = useRef<ScrollViewInstance>(null);
  useScrollTop("library", scroller);
  const edge = useScrollEdge();

  return (
    <View ref={rootEl} nativeID={ROOT_ID} style={[styles.fill, styles.row, { backgroundColor: colors.bg.canvas }]}>
      <View style={styles.fill} {...({ onClick: onGround } as object)}>
        <PlaceScrollView
          ref={scroller}
          {...PAGE_SCROLL_VIEW}
          style={styles.fill}
          contentContainerStyle={[styles.content, { paddingHorizontal: frame.gutter, paddingTop: insets.top }]}
          keyboardShouldPersistTaps="handled"
          onScroll={edge.onScroll}
          scrollEventThrottle={16}
          onContentSizeChange={edge.onContentSizeChange}
          onLayout={edge.onLayout}
          refreshControl={
            Platform.OS === "web" ? undefined : <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={colors.text.secondary} />
          }
        >
          {/* the page's column: every tab's (nav/frame.ts), or what the docked pane leaves of it */}
          <View style={[styles.column, { maxWidth: column }]}>
            <TabTitle menu={menu} />
            {here ? null : (
              <StorageHeader
                items={items}
                parts
                loading={loading}
                open={inspector !== null}
                onOpen={() => {
                  setDetailsIds(null);
                  setInspector((now) => (now ? null : { page: "storage" }));
                }}
                style={styles.storage}
              />
            )}
            <View style={styles.toolbar}>
              <SearchField ref={search} value={query} onChange={setQuery} slashHint style={styles.search} />
              <ViewToggle view={view} onView={onView} />
              <PressableScale
                onPress={toggleDetails}
                pressScale="pressSmall"
                accessibilityRole="button"
                accessibilityLabel={t`Details`}
                accessibilityState={{ expanded: paneOpen }}
                style={[styles.info, { backgroundColor: paneOpen ? colors.bg.surface : colors.bg.sunken }]}
              >
                <Glyph ios="info.circle" web="info" size={20} tint={paneOpen ? colors.text.primary : colors.text.tertiary} />
              </PressableScale>
            </View>
            {here ? (
              // inside a folder: where you are, each step a way back (and a place to drop), and how much is here
              <View style={styles.pathRow}>
                <View style={styles.path}>
                  <PathBar tree={tree} cwd={here.id} go={nav.go} drop={drop} />
                </View>
                <Text variant="footnote" color="secondary" numberOfLines={1} style={[styles.tabular, styles.count]} accessibilityLiveRegion="polite">
                  {loading ? t`Loading…` : countLine(count, documentsMore, pickedN)}
                </Text>
              </View>
            ) : (
              <FilterChips filter={filter} counts={counts} onFilter={setFilter} loading={loading} gutter={frame.gutter} />
            )}
            {here || filter !== "all" || query.trim() !== "" || loading ? null : (
              <View style={styles.lockedCard}>
                <LockedDriveCard />
              </View>
            )}
            <View style={styles.items}>
              {/* the list's head names its columns before the read too, so it holds still as the rows land */}
              {view === "list" && (loading || order.length > 0) ? <ListHead columns={columns} /> : null}
              {/* the list's first read on its way: its bones in the grid's (or the list's) own geometry,
                  one light across them (ui/Skeleton); then the items crossfade in where they were */}
              <Skeleton
                loading={loading}
                label={t`Loading your Drive`}
                bones={
                  view === "grid" ? (
                    <View style={{ marginHorizontal: -outset }}>
                      <GridBones cols={cols} tile={tile} gap={gap} dense={tile < DENSE_UNDER} />
                    </View>
                  ) : (
                    <ListBones rows={8} thumb={36} wide={columns} />
                  )
                }
              >
                {nothingAtAll || emptyFolder || order.length === 0 ? (
                  <Empty
                    title={emptyFolder ? t`Nothing in here yet` : empty.title}
                    body={emptyFolder ? t`Add files, or make a folder to keep things together.` : empty.body}
                    action={
                      nothingAtAll
                        ? { label: t`Ask ${name} for a document`, onPress: () => openInChat(t`Write a letter to `) }
                        : emptyFolder
                          ? available
                            ? { label: t`Add files`, onPress: actions.upload }
                            : undefined
                          : query
                            ? { label: t`Clear search`, onPress: () => setQuery("") }
                            : filter !== "all"
                              ? { label: t`Show everything`, onPress: () => setFilter("all") }
                              : undefined
                    }
                    style={styles.empty}
                  />
                ) : (
                  <LayoutAnimationConfig skipEntering>
                    {bands.length > 0 ? (
                      <>
                        <Caption>{t`Folders`}</Caption>
                        {gridOrList(bands.map(folderEntry))}
                      </>
                    ) : null}
                    {listed.items.length > 0 ? (
                      <>
                        {both ? <Caption style={styles.second}>{here ? t`Files` : t`Everything else`}</Caption> : null}
                        {gridOrList(listed.items.map(itemEntry))}
                      </>
                    ) : null}
                  </LayoutAnimationConfig>
                )}
              </Skeleton>
            </View>
            {loading || nothingAtAll ? null : (
              <>
                {here ? null : <TrashEntry />}
                <View style={[styles.rule, { backgroundColor: colors.separator }]} />
                {more === null ? null : (
                  <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.more}>
                    {more}
                  </Text>
                )}
                <Text variant="footnote" color="tertiary">
                  {footWords(name, MOCK, true)}
                </Text>
              </>
            )}
          </View>
        </PlaceScrollView>
        <TabHeader progress={edge.progress} menu={menu} />
        {ids.length > 0 ? (
          <SelectBar
            n={ids.length}
            bottom={88}
            onDone={() => setSelected([])}
            onMove={() => askMove(ids)}
            onDelete={() => actions.remove(ids)}
            deletes={actions.deletes(ids)}
            readOnly={writable ? undefined : { onDownload: downloadable.length > 0 ? downloadPicked : undefined }}
          />
        ) : null}
        <UploadStrip bottom={24} />
        <Toast
          message={undoable?.message ?? notice}
          action={undoable ? { label: t`Undo`, onPress: () => useLibrary.getState().undo() } : undefined}
          onDone={() => (useLibrary.getState().undoable ? useLibrary.getState().dismissUndo() : useLibrary.getState().clearNotice())}
          bottom={24}
        />
      </View>

      {/* the pane docks while something is picked; it never previews what the grid doesn't show yet (picked is empty while loading) */}
      <PaneDock open={paneOpen} width={paneW}>
        {pane}
      </PaneDock>

      {look && focusItem ? (
        <QuickLook
          item={focusItem}
          now={now}
          index={listed.items.indexOf(focusItem)}
          count={listed.items.length}
          onClose={() => setLook(false)}
          onStep={step}
          onOpen={() => {
            setLook(false);
            open(focusItem.id);
          }}
          area={{ w: main, h: height }}
        />
      ) : null}
      {itemMenu ? (
        <BarMenu
          anchor={{ x: itemMenu.x + CARD_HALF, y: itemMenu.y, width: 0, height: 0 }}
          label={t`Actions`}
          items={menuItems(itemMenu.ids).map((i) => ({ ...i, onPress: () => (haptic("select"), i.onPress()) }))}
          onClose={() => {
            setMenu(null);
            const id = cursorRef.current;
            if (id) requestAnimationFrame(() => focusTile(id));
          }}
        />
      ) : null}
      <DriveSheetHost nav={nav} tree={tree} items={items} now={now} actions={actions} onOpen={open} />
      <LockedSetupHost />
      <ThumbHost />
    </View>
  );
}

/**
 * The pane's dock at the page's trailing edge: it opens to the pane's width and closes to nothing, and the column beside it glides with its edge.
 * What it held stays drawn while it leaves. Reduced motion: it is there or it is not.
 */
function PaneDock({ open, width, children }: { open: boolean; width: number; children: ReactNode }) {
  const reduced = useReducedMotion();
  const room = useSharedValue(open ? width : 0);
  const [drawn, setDrawn] = useState(open);
  const [held, setHeld] = useState<ReactNode>(null);
  // while it is open it draws what it is given; on its way out, what it last held
  if (open && !drawn) setDrawn(true);
  useEffect(() => {
    if (open) setHeld(children);
  }, [open, children]);
  useEffect(() => {
    const to = open ? width : 0;
    room.value = reduced ? to : withTiming(to, { duration: PANE_MS, easing: Easing.bezier(0.2, 0, 0, 1) });
    if (open) return;
    const t = setTimeout(() => setDrawn(false), reduced ? 0 : PANE_MS);
    return () => clearTimeout(t);
  }, [open, width, reduced, room]);
  const dock = useAnimatedStyle(() => ({ width: room.value, opacity: width > 0 ? Math.min(1, (room.value / width) * 1.5) : 0 }));
  if (!drawn) return null;
  return (
    <Animated.View style={[styles.dock, dock]} pointerEvents={open ? "auto" : "none"} aria-hidden={!open}>
      <View style={[styles.docked, { width }]}>{open ? children : held}</View>
    </Animated.View>
  );
}

const NONE: readonly LibraryItem[] = [];
/** BarMenu hangs its card centred over its anchor: shifted by half a card, the card's leading edge is at the pointer. */
const CARD_HALF = CARD_W / 2;
/** The Drive's element as the page names it (a mark for tests and styles; the screen itself reaches it by its ref). */
const ROOT_ID = "library-wide";

/** The grid is a listbox of options you can select several of (ARIA's file-browser pattern); RN's Role type has no 'listbox'. */
const listbox = () => ({ role: "listbox", "aria-multiselectable": true, "aria-label": t`Your Drive` }) as object;

/** Under this a tile draws densely (smaller words under a smaller face), as the open pane's narrower column makes them. */
const DENSE_UNDER = 150;
/** What a click on the page's ground is not: anything that takes a press of its own. */
const CONTROLS =
  '[role="option"], [role="button"], [role="link"], [role="radio"], [role="tab"], [role="menuitem"], [role="dialog"], [data-sylo-press], a, button, input, textarea';

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row" },
  content: { paddingBottom: 56 },
  // the page's column, centred in what the pane leaves (the frame's own numbers come from nav/frame.ts through ./pane.ts)
  column: { width: "100%", alignSelf: "center" },
  storage: { marginTop: 2 },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 14, marginBottom: 12 },
  search: { flex: 1 },
  info: { width: 36, height: 36, borderRadius: radius.tile, alignItems: "center", justifyContent: "center" },
  moreBox: { position: "absolute", zIndex: 2, width: 32, height: 32 },
  moreBtn: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  moreGrid: { top: 8, end: 8 },
  moreList: { top: 10, end: 8 },
  pathRow: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 36 },
  path: { flex: 1, minWidth: 0 },
  count: { flexShrink: 0 },
  lockedCard: { marginTop: 12 },
  items: { marginTop: 16 },
  tabular: { fontVariant: ["tabular-nums"] },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  second: { marginTop: 24 },
  empty: { alignItems: "center", paddingTop: 48 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 32, marginBottom: 16 },
  more: { marginBottom: 8 },
  dock: { overflow: "hidden" },
  // a row, so the pane it holds runs the dock's whole height whatever it has to say
  docked: { flex: 1, flexDirection: "row" },
});
