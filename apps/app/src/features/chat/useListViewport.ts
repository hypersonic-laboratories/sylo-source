/**
 * The room a list fills, read in the commit that mounts it, so the list knows its viewport in its first render.
 *
 * A list that does not know its viewport (React Native's New Architecture hands it one only when the scroll view's layout event comes back to JavaScript, 60 to 120 ms
 * after the mount on an emulator) makes no row container before that, and a list that opens at its end waits for that event, then for the scroll to the end, before it
 * shows anything: the sheet of a task seen before stood empty for 3 to 7 frames (history-8, Android). The box is read from the committed layout (Fabric has laid the tree
 * out before layout effects run), synchronously, and the list is mounted in the render that follows, still before the first paint. A size read from the box it is
 * for: never a kept one, never a constant. A box that has no size yet gives none, and the list finds its room the way it always did.
 *
 * `ready` is false for the one render before the box is read: the list is not mounted then. It changes with `key`, the thread the box belongs to.
 */
import { type RefObject, useLayoutEffect, useState } from "react";
import type { View } from "react-native";

export type ListViewport = { width: number; height: number };

// What a transform on the box or above it (a sheet scaling in) does to the bounding rect is not the room the list has: the layout size is the whole number `offsetHeight`
// reports, so a rect that strays further than rounding from it is not used.
const ROUNDING = 1;

export function readListViewport(node: View | null): ListViewport | undefined {
  const box = node as unknown as { getBoundingClientRect?: () => { width: number; height: number }; offsetWidth?: number; offsetHeight?: number } | null;
  if (!box || typeof box.getBoundingClientRect !== "function") return undefined;
  const rect = box.getBoundingClientRect();
  const offsetW = box.offsetWidth ?? rect.width;
  const offsetH = box.offsetHeight ?? rect.height;
  const width = Math.abs(rect.width - offsetW) <= ROUNDING ? rect.width : offsetW;
  const height = Math.abs(rect.height - offsetH) <= ROUNDING ? rect.height : offsetH;
  return width > 0 && height > 0 ? { width, height } : undefined;
}

export function useListViewport(ref: RefObject<View | null>, key: string | undefined): { ready: boolean; size: ListViewport | undefined } {
  const [read, setRead] = useState<{ key: string | undefined; size: ListViewport | undefined }>();
  useLayoutEffect(() => {
    setRead({ key, size: readListViewport(ref.current) });
  }, [ref, key]);
  const mine = read !== undefined && read.key === key;
  return { ready: mine, size: mine ? read.size : undefined };
}
