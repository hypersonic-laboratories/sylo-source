/**
 * Dropping files on the page (the browser, and the desktop app's window, which is the same page): `ref` is the element that takes them, `onFiles`
 * gets them as sources (./sources), and the answer is whether a drag is over it now, for the highlight. Only files count: text or a link dragged
 * over does nothing, so a drag of the page's own words never lights it up.
 */
import { type RefObject, useEffect, useState } from "react";

import { fromBrowserFile } from "./sources";
import type { ByteSource } from "./zip";

const hasFiles = (event: DragEvent): boolean => Array.from(event.dataTransfer?.types ?? []).includes("Files");

export function useFileDrop(ref: RefObject<unknown>, onFiles: (files: ByteSource[]) => void, enabled: boolean): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!enabled || !(node instanceof HTMLElement)) return;
    // a drag moves across the element's children, each of which says it left: count them in and out
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setOver(true);
    };
    const hover = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault();
    };
    const leave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      const files = Array.from(event.dataTransfer?.files ?? []).map(fromBrowserFile);
      if (files.length > 0) onFiles(files);
    };
    // a file dropped beside the target would open in the tab and leave the app: the page takes it and does nothing
    const miss = (event: DragEvent) => {
      if (hasFiles(event) && !node.contains(event.target as Node)) event.preventDefault();
    };
    document.addEventListener("dragover", miss);
    document.addEventListener("drop", miss);
    node.addEventListener("dragenter", enter);
    node.addEventListener("dragover", hover);
    node.addEventListener("dragleave", leave);
    node.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragover", miss);
      document.removeEventListener("drop", miss);
      node.removeEventListener("dragenter", enter);
      node.removeEventListener("dragover", hover);
      node.removeEventListener("dragleave", leave);
      node.removeEventListener("drop", drop);
    };
  }, [ref, onFiles, enabled]);
  return over;
}
