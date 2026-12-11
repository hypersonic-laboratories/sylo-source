/**
 * The Files panel's state (a wide window: ./FilesPanel.web.tsx draws it): which session it is for, the files open in it as tabs and the one on show, the folder tree
 * of the session's folder (each folder listed when it is first opened, through the same source a file link reads), and the person's choices kept on this device: the
 * tree shown or not, and where the line between the file and the tree stands.
 *
 * The file on show is read by a preview of the panel's own (./preview.ts `createFilePreview`), so fetching, its progress and its failures are the file link's, word
 * for word. Switching tabs reads the file again: what is held is let go as another is shown, so a panel of many tabs holds one file's bytes at a time.
 */
import { create } from "zustand";

import { kv } from "@/state/storage";

import { fetchFolder, folderWords, isPicture, resolveCodePath } from "./files";
import { readMoved } from "./kv-moved";
import type { Session } from "./model";
import { bareName, codePreviewDeps, createFilePreview } from "./preview";
import type { ListedEntry } from "./source";

const TREE_KEY = "sylo.code.files.tree";
const SPLIT_KEY = "sylo.code.files.split";

/** The tree's width beside the file, at first and at its narrowest; at its widest it leaves the file 280. */
export const TREE = { initial: 280, min: 180, fileMin: 280 } as const;

export interface FileTab {
  readonly path: string;
  readonly name: string;
  /** The bare name the link had, so the tab finds the file again where the host found it. */
  readonly find?: string;
}

export type FolderListing =
  | { readonly phase: "loading" }
  | { readonly phase: "failed"; readonly words: string }
  | { readonly phase: "ready"; readonly entries: readonly ListedEntry[]; readonly more: number };

interface FilesState {
  /** The session the panel is for: another session on show starts it empty. */
  readonly sessionKey: string | undefined;
  readonly open: boolean;
  readonly tabs: readonly FileTab[];
  readonly active: string | undefined;
  /** The folders open in the tree, by path. */
  readonly expanded: ReadonlySet<string>;
  readonly listings: Readonly<Record<string, FolderListing | undefined>>;
  /** The files shown as their own text (a Markdown file's source) rather than drawn. */
  readonly source: ReadonlySet<string>;
  readonly showTree: boolean;
  /** The tree's width the person dragged it to, null until they have. */
  readonly split: number | null;
  /** The panel fills the page up to the sidebar. */
  readonly full: boolean;
}

const nameOf = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;
export const joinPath = (folder: string, name: string): string => `${folder.replace(/\/+$/, "")}/${name}`;

const stored = (raw: string | undefined): number | null => {
  const n = Number(raw);
  return raw !== undefined && Number.isFinite(n) && n >= TREE.min && n <= 4000 ? Math.round(n) : null;
};

const EMPTY = { open: false, tabs: [], active: undefined, expanded: new Set<string>(), listings: {}, source: new Set<string>(), full: false } as const;

export const useFilesPanel = create<FilesState>(() => ({
  sessionKey: undefined,
  ...EMPTY,
  showTree: readMoved(TREE_KEY, "sylo.remote.files.tree") !== "0",
  split: stored(readMoved(SPLIT_KEY, "sylo.remote.files.split")),
}));

/** The file on show, read as a file link reads one. */
export const usePanelFile = createFilePreview(codePreviewDeps);

/** The panel is for `session` from now on: a different one starts it empty (its tabs were another session's files). */
function forSession(session: Session): void {
  if (useFilesPanel.getState().sessionKey === session.key) return;
  usePanelFile.getState().close();
  useFilesPanel.setState({ sessionKey: session.key, ...EMPTY, expanded: new Set(), listings: {}, source: new Set() });
}

/**
 * Lists a folder of the tree, once: a listing already there, or on its way, is not asked again (Try again forgets it first). `fresh` asks again for a listing that is
 * ready, and leaves it on show until the new one arrives, so a folder made after the tree listed its parent can appear.
 */
function list(session: Session, path: string, fresh = false): void {
  const now = useFilesPanel.getState().listings[path];
  if (now !== undefined && (now.phase === "loading" || (now.phase === "ready" && !fresh))) return;
  const set = (listing: FolderListing) => {
    if (useFilesPanel.getState().sessionKey !== session.key) return;
    useFilesPanel.setState((s) => ({ listings: { ...s.listings, [path]: listing } }));
  };
  if (now?.phase !== "ready") set({ phase: "loading" });
  void fetchFolder(() => codePreviewDeps.listing(session, path), { aborted: () => useFilesPanel.getState().sessionKey !== session.key }).then((got) => {
    if (got.ok) set({ phase: "ready", entries: got.entries, more: got.more });
    // a refresh that fails leaves the listing that was there
    else if (got.code !== "aborted" && now?.phase !== "ready")
      set({ phase: "failed", words: folderWords(got.code, "detail" in got ? got.detail : undefined, codePreviewDeps.host(session)) });
  });
}

/** Opens the panel on the session's folder, its first level listed. */
export function openFilesPanel(session: Session): void {
  forSession(session);
  useFilesPanel.setState({ open: true });
  list(session, session.folder.replace(/\/+$/, ""));
}

export function toggleFilesPanel(session: Session): void {
  if (useFilesPanel.getState().open && useFilesPanel.getState().sessionKey === session.key) closeFilesPanel();
  else openFilesPanel(session);
}

/** Puts the panel away; its tabs stay for when it opens again on the same session. */
export function closeFilesPanel(): void {
  usePanelFile.getState().close();
  useFilesPanel.setState({ open: false, full: false });
}

/** Shows `path` (resolved: `~/…` or `/…`) as the tab on show, a tab of its own if it had none. */
export function showFile(session: Session, path: string, hints?: readonly string[], find?: string): void {
  openFilesPanel(session);
  const { tabs } = useFilesPanel.getState();
  const held = tabs.find((tab) => tab.path === path);
  if (held === undefined) useFilesPanel.setState({ tabs: [...tabs, { path, name: nameOf(path), ...(find === undefined ? {} : { find }) }] });
  const search = find ?? held?.find;
  useFilesPanel.setState({ active: path });
  usePanelFile.getState().open(session, path, undefined, { ...(hints === undefined ? {} : { hints }), ...(search === undefined ? {} : { find: search }) });
}

/** Whether a file link opens in the Files panel (a wide window) and not in the viewer over the thread; a picture takes the lightbox unless the person chose the panel for pictures. */
export function opensInPanel(
  path: string,
  options: { readonly folder?: boolean } | undefined,
  where: { readonly wide: boolean; readonly picturesInPanel: boolean },
): boolean {
  if (!where.wide) return false;
  if (options?.folder === true) return true;
  return where.picturesInPanel || !isPicture(path);
}

/** A file link in the thread (or a row of the session rail), opened in the panel: a folder opens in the tree, a file as a tab. */
export function openInFilesPanel(
  session: Session,
  raw: string,
  from?: string,
  options?: { readonly folder?: boolean; readonly hints?: readonly string[] },
): void {
  const path = resolveCodePath(raw, from ?? session.folder);
  if (path === undefined) return;
  if (options?.folder === true) {
    openFilesPanel(session);
    revealFolder(session, path);
    return;
  }
  showFile(session, path, options?.hints, bareName(raw));
}

/** Opens a folder in the tree, and the folders between the session's folder and it, so it is in sight. */
export function revealFolder(session: Session, path: string): void {
  const root = session.folder.replace(/\/+$/, "");
  const chain: string[] = [];
  if (path === root || path.startsWith(`${root}/`)) {
    let at = root;
    for (const part of path.slice(root.length).split("/").filter(Boolean)) {
      at = joinPath(at, part);
      chain.push(at);
    }
  }
  useFilesPanel.setState((s) => ({ expanded: new Set([...s.expanded, ...chain]), showTree: true }));
  // a folder made after the tree listed the one above it is not in that listing: the folders above are listed again where they do not hold the next name on the way
  const above = [root, ...chain];
  for (const [at, folder] of chain.entries()) {
    const parent = above[at] as string;
    const held = useFilesPanel.getState().listings[parent];
    const known = held?.phase === "ready" && held.entries.some((entry) => entry.name === nameOf(folder));
    if (held?.phase === "ready" && !known) list(session, parent, true);
    list(session, folder);
  }
}

export function toggleFolder(session: Session, path: string): void {
  const open = useFilesPanel.getState().expanded.has(path);
  useFilesPanel.setState((s) => {
    const next = new Set(s.expanded);
    if (open) next.delete(path);
    else next.add(path);
    return { expanded: next };
  });
  if (!open) list(session, path);
}

/** Asks again for a folder whose listing failed. */
export function relist(session: Session, path: string): void {
  useFilesPanel.setState((s) => ({ listings: { ...s.listings, [path]: undefined } }));
  list(session, path);
}

export function collapseAll(): void {
  useFilesPanel.setState({ expanded: new Set() });
}

/** Closes a tab; the one beside it is shown when it was the one on show, and nothing when it was the last. */
export function closeTab(session: Session, path: string): void {
  const { tabs, active } = useFilesPanel.getState();
  const at = tabs.findIndex((tab) => tab.path === path);
  if (at < 0) return;
  const rest = tabs.filter((tab) => tab.path !== path);
  useFilesPanel.setState({ tabs: rest });
  if (active !== path) return;
  const next = rest[Math.min(at, rest.length - 1)];
  if (next === undefined) {
    usePanelFile.getState().close();
    useFilesPanel.setState({ active: undefined });
  } else showFile(session, next.path);
}

export function toggleSource(path: string): void {
  useFilesPanel.setState((s) => {
    const next = new Set(s.source);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return { source: next };
  });
}

export function toggleTree(): void {
  const showTree = !useFilesPanel.getState().showTree;
  useFilesPanel.setState({ showTree });
  kv.set(TREE_KEY, showTree ? "1" : "0");
}

export function toggleFull(): void {
  useFilesPanel.setState((s) => ({ full: !s.full }));
}

/** The tree's width while it is dragged (on screen at once); `keep` writes it to this device as the drag ends. */
export function setSplit(width: number, keep: boolean): void {
  useFilesPanel.setState({ split: Math.round(width) });
  if (keep) kv.set(SPLIT_KEY, String(Math.round(width)));
}

/** The tree's width in a panel `panelW` wide: the person's, else the first, held so the file keeps its least. */
export function treeWidth(panelW: number, split: number | null): number {
  const max = Math.max(TREE.min, panelW - TREE.fileMin);
  return Math.round(Math.min(max, Math.max(TREE.min, split ?? TREE.initial)));
}

/**
 * The tree's rows, folder by folder as they are open, with a filter: a name holding the words (any case) shows, with the folders above it; a folder whose own name
 * matches shows what it holds. Only what has been listed can match: the tree never lists folders to answer a filter.
 */
export interface TreeRow {
  readonly path: string;
  readonly name: string;
  readonly kind: ListedEntry["kind"];
  readonly depth: number;
  readonly open: boolean;
}

export function treeRows(
  root: string,
  listings: Readonly<Record<string, FolderListing | undefined>>,
  expanded: ReadonlySet<string>,
  filter: string,
): readonly TreeRow[] {
  const words = filter.trim().toLowerCase();
  const out: TreeRow[] = [];
  const walk = (folder: string, depth: number, shownAbove: boolean): boolean => {
    const listing = listings[folder];
    if (listing?.phase !== "ready") return false;
    let any = false;
    for (const entry of listing.entries) {
      const path = joinPath(folder, entry.name);
      const isFolder = entry.kind === "folder" || entry.kind === "guarded";
      const open = isFolder && (expanded.has(path) || words !== "");
      const hit = words === "" || shownAbove || entry.name.toLowerCase().includes(words);
      const at = out.length;
      if (isFolder) {
        out.push({ path, name: entry.name, kind: entry.kind, depth, open: expanded.has(path) || (words !== "" && listings[path]?.phase === "ready") });
        const inner = open ? walk(path, depth + 1, hit && words !== "") : false;
        if (!hit && !inner) out.splice(at, 1);
        else any = true;
      } else if (hit) {
        out.push({ path, name: entry.name, kind: entry.kind, depth, open: false });
        any = true;
      }
    }
    return any;
  };
  walk(root.replace(/\/+$/, ""), 0, false);
  return out;
}
