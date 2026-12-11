/**
 * What a click and a right click do in the wide Drive, as decisions with no screen in them (./LibraryWide.tsx draws and runs them). As in Google
 * Drive and OneDrive on the web: a plain click opens, ⌘/Ctrl or Shift selects, and a right click opens the item's menu.
 */

export type ClickKeys = { meta?: boolean; shift?: boolean };

/** A click with a modifier picks (one, or a run); a plain click opens the thing: a folder goes in, a file shows its page. Nothing docks a pane. */
export function clickIntent(keys: ClickKeys): "open" | "select" {
  return keys.meta || keys.shift ? "select" : "open";
}

/** What a menu on `id` is about: the whole selection when `id` is one of several picked, else `id` alone. */
export function menuTargets(selected: readonly string[], id: string): readonly string[] {
  return selected.length > 1 && selected.includes(id) ? selected : [id];
}

export type MenuAct = "open" | "move" | "rename" | "details" | "download" | "share" | "trash";

/** The menu's rows, in order, for what it is about: Open and Rename are for one thing, Share for one file, Download for what can be saved. */
export function menuActs(about: { count: number; writable: boolean; canMove: boolean; canRename: boolean; saveable: number; shareable: boolean }): MenuAct[] {
  const one = about.count === 1;
  const acts: MenuAct[] = [];
  if (one) acts.push("open");
  if (about.writable && about.canMove) acts.push("move");
  if (about.writable && one && about.canRename) acts.push("rename");
  acts.push("details");
  if (about.saveable > 0) acts.push("download");
  if (one && about.shareable) acts.push("share");
  if (about.writable) acts.push("trash");
  return acts;
}
