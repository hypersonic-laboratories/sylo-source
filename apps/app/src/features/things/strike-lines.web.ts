/**
 * The web's lines of a struck title (./strike-lines.ts has the native reading and the maths): read from the page, as the browser drew them. The title is the
 * box's first child; a Range over its words gives one rect per line fragment, and fragments on one line are one strike. Read before the browser paints:
 * the layout effect queues the read behind the clamp's own cut (ui/ClampedText.web.tsx cuts in a microtask its layout effect queued, and a child's layout
 * effect runs before its parent's), so a title is never seen struck along words it no longer has. Read again when the box changes width or the
 * fonts finish loading.
 */
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { type StrikeLine, sameLines, strikeable, strikeTopInGlyphs } from "./strike-math";

export { STRIKE, type StrikeLine } from "./strike-math";

/** The drawn lines of the box's first child (the title), from the box's top left. */
function readLines(box: HTMLElement): StrikeLine[] {
  const title = box.firstElementChild;
  if (!(title instanceof HTMLElement)) return [];
  const range = document.createRange();
  range.selectNodeContents(title);
  const at = box.getBoundingClientRect();
  const size = Number.parseFloat(getComputedStyle(title).fontSize) || 17;
  const rows: { top: number; left: number; right: number }[] = [];
  for (const r of Array.from(range.getClientRects())) {
    if (r.width < 1 || r.height < 1) continue;
    const row = rows.find((x) => Math.abs(x.top - r.top) < 2);
    if (row) {
      row.left = Math.min(row.left, r.left);
      row.right = Math.max(row.right, r.right);
    } else rows.push({ top: r.top, left: r.left, right: r.right });
  }
  return rows
    .sort((a, b) => a.top - b.top)
    .map((r) => ({ x: r.left - at.left, y: strikeTopInGlyphs(r.top - at.top, size), width: r.right - r.left }))
    .filter(strikeable);
}

export function useStrikeLines(on: boolean, _type: { fontSize: number; lineHeight: number }) {
  const box = useRef<HTMLElement | null>(null);
  const [lines, setLines] = useState<readonly StrikeLine[] | null>(null);
  const ref = useCallback((node: unknown) => {
    box.current = node instanceof HTMLElement ? node : null;
  }, []);
  useLayoutEffect(() => {
    if (!on) return;
    const el = box.current;
    if (el === null) return;
    let live = true;
    const read = () => {
      if (!live) return;
      const next = readLines(el);
      setLines((was) => (sameLines(was, next) ? was : next));
    };
    queueMicrotask(read);
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    watch?.observe(el);
    document.fonts?.addEventListener?.("loadingdone", read);
    return () => {
      live = false;
      watch?.disconnect();
      document.fonts?.removeEventListener?.("loadingdone", read);
    };
  }, [on]);
  return { lines, box: { ref }, text: {} };
}
