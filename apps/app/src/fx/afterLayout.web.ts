/**
 * A read of the page's layout made once the browser has laid the page out (web). A ResizeObserver reports each element it starts to watch after the
 * frame's layout and before its paint, so a read there costs nothing, where the same read in a commit makes the browser lay the page out there and then.
 * What the read sets is committed in that same frame (`flushSync`), so it is on the frame's first paint as before. Native: ./afterLayout.native.ts.
 */
import { flushSync } from "react-dom";

const due = new Map<Element, () => void>();
// observers report in the order they were made: a list's, made first, places a row grown by a new line before this reads, and that read lays the page out (once a line)
let observer: ResizeObserver | null = null;

function report(entries: ResizeObserverEntry[]): void {
  const reads: (() => void)[] = [];
  for (const { target } of entries) {
    observer?.unobserve(target);
    const read = due.get(target);
    if (!read) continue;
    due.delete(target);
    reads.push(read);
  }
  if (reads.length)
    flushSync(() => {
      for (const read of reads) read();
    });
}

/** Calls `read` once `node` is laid out, before the frame paints; returns what cancels it. Without an observer or an element to watch, it reads now. */
export function afterLayout(node: unknown, read: () => void): () => void {
  if (typeof ResizeObserver === "undefined" || typeof Element === "undefined" || !(node instanceof Element)) {
    read();
    return () => undefined;
  }
  observer ??= new ResizeObserver(report);
  due.set(node, read);
  // a watch reports once when it starts, whatever the size (a hidden element too): watched anew, it reports again
  observer.unobserve(node);
  observer.observe(node);
  return () => {
    if (due.get(node) !== read) return;
    due.delete(node);
    observer?.unobserve(node);
  };
}
