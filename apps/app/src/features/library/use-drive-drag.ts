/**
 * Drags on the wide web, both ways, on the Library's root element (`#library-wide`):
 *
 * - Out: a file dragged to the desktop is saved where it is dropped (Chrome and Edge: `DownloadURL`, a file made from the sample; a link drops its address).
 * - Onto a folder: dragging selected things (or the one under the pointer) onto a folder's tile or row, a folder in the side tree or a crumb of the path bar moves
 *   them. A folder cannot go into itself or under itself: the target shows why instead of taking the drop.
 *
 * Files from the computer dropped here are not taken (a drop is for moving what is already in the Drive; Add uploads). Targets are found by element id: `lib-<id>`
 * (a tile or row) and `drop-<id>` (a crumb or a tree row; `drop-root` is the top).
 */
import { t } from "@lingui/core/macro";
import { type RefObject, useEffect, useRef, useState } from "react";

import { useTheme } from "@/design";
import { DROP_PREFIX, type DropState } from "./DriveFolders";
import { alreadyIn, canMoveInto, type DriveTree } from "./drive-tree";
import { fileFor } from "./files";
import type { LibraryItem } from "./types";

const TILE = "lib-";
const refused = () => t`A folder can’t go inside itself`;

/** The folder a drop on this element lands in (`null`: the top), or undefined when it is not a folder. */
export function targetOf(target: EventTarget | null, tree: DriveTree): string | null | undefined {
  const el = target instanceof HTMLElement ? (target.closest(`[id^="${DROP_PREFIX}"], [id^="${TILE}"]`) as HTMLElement | null) : null;
  if (!el) return undefined;
  const raw = el.id.startsWith(DROP_PREFIX) ? el.id.slice(DROP_PREFIX.length) : el.id.slice(TILE.length);
  if (raw === "root" && el.id.startsWith(DROP_PREFIX)) return null;
  return tree.node(raw) ? raw : undefined;
}

export function useDriveDrag({
  items,
  tree,
  selected,
  pick,
  move,
  redo,
  root: rootRef,
}: {
  /** The Drive's own element. Never looked up by its id: a folder is another Drive screen over this one, and the one beneath stays in the page. */
  root: RefObject<unknown>;
  items: readonly LibraryItem[];
  tree: DriveTree;
  selected: readonly string[];
  /** A drag that starts on something not selected selects just that. */
  pick: (id: string) => void;
  move: (ids: readonly string[], to: string | null) => void;
  /** What makes the tiles draggable again when the page redraws (what is on show). */
  redo: unknown;
}): DropState {
  const { scheme } = useTheme();
  const [drop, setDrop] = useState<DropState>(null);
  const dragging = useRef<readonly string[]>([]);
  const latest = useRef({ items, tree, selected, pick, move });
  latest.current = { items, tree, selected, pick, move };
  const made = useRef(new Map<string, string>());

  useEffect(() => {
    const root = rootRef.current as HTMLElement | null;
    if (!root) return;
    const tileOf = (t: EventTarget | null) => (t instanceof HTMLElement ? t.closest(`[id^="${TILE}"]`) : null) as HTMLElement | null;
    const itemOf = (el: HTMLElement | null) => (el ? latest.current.items.find((i) => i.id === el.id.slice(TILE.length)) : undefined);
    // the file is made when a press starts, so it's ready by the time a drag begins
    const prepare = (e: PointerEvent) => {
      const item = itemOf(tileOf(e.target));
      if (!item || item.kind === "link" || made.current.has(`${item.id}:${scheme}`)) return;
      fileFor(item, scheme).then((f) => {
        if (f) made.current.set(`${item.id}:${scheme}`, `${f.mime}:${f.name}:${URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: f.mime }))}`);
      });
    };
    const start = (e: DragEvent) => {
      const el = tileOf(e.target);
      if (!el || !e.dataTransfer) return;
      const id = el.id.slice(TILE.length);
      const { selected: chosen, tree: t, pick: choose } = latest.current;
      if (!chosen.includes(id)) choose(id);
      dragging.current = chosen.includes(id) ? chosen : [id];
      // a drag to a folder here moves; a drag out to the desktop copies
      e.dataTransfer.effectAllowed = "copyMove";
      const item = itemOf(el);
      if (!item) {
        e.dataTransfer.setData("text/plain", t.node(id)?.name ?? "");
        return;
      }
      const url = item.kind === "link" ? item.link.url : `${location.origin}/drive/${item.id}`;
      e.dataTransfer.setData("text/uri-list", url);
      e.dataTransfer.setData("text/plain", item.kind === "link" ? item.link.url : item.title);
      const file = made.current.get(`${item.id}:${scheme}`);
      if (file) e.dataTransfer.setData("DownloadURL", file);
    };
    const over = (e: DragEvent) => {
      const ids = dragging.current;
      if (ids.length === 0) return;
      const { tree: t, items: all } = latest.current;
      const to = targetOf(e.target, t);
      if (to === undefined || alreadyIn(t, all, ids, to)) {
        setDrop((d) => (d === null ? d : null));
        return;
      }
      const ok = canMoveInto(t, ids, to);
      if (ok) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      }
      setDrop((d) => (d && d.id === to && d.ok === ok && d.n === ids.length ? d : { id: to, ok, n: ids.length, ...(ok ? {} : { words: refused() }) }));
    };
    const end = () => {
      dragging.current = [];
      setDrop(null);
    };
    const land = (e: DragEvent) => {
      const ids = dragging.current;
      const to = targetOf(e.target, latest.current.tree);
      end();
      if (ids.length === 0 || to === undefined) return;
      e.preventDefault();
      latest.current.move(ids, to);
    };
    for (const el of root.querySelectorAll<HTMLElement>(`[id^="${TILE}"]`)) el.draggable = true;
    root.addEventListener("pointerdown", prepare);
    root.addEventListener("dragstart", start);
    root.addEventListener("dragover", over);
    root.addEventListener("drop", land);
    root.addEventListener("dragend", end);
    return () => {
      root.removeEventListener("pointerdown", prepare);
      root.removeEventListener("dragstart", start);
      root.removeEventListener("dragover", over);
      root.removeEventListener("drop", land);
      root.removeEventListener("dragend", end);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheme, redo]);

  useEffect(() => {
    const urls = made.current;
    return () => urls.forEach((v) => URL.revokeObjectURL(v.slice(v.indexOf(":blob:") + 1)));
  }, []);

  return drop;
}
