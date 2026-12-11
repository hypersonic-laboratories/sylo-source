import { type RefObject, useEffect, useRef } from "react";

/** The slice of the list's ref this reads: Legend List's own scroller (on the web, a div). */
type Scroller = { getScrollableNode(): unknown };

/**
 * The web's `onContentSizeChange`. React Native's scroll view says when its content changes size; Legend List on the web draws a plain element and hands every
 * prop it does not know to it, so the prop reached the page and React warned of an event handler it ignores ("Unknown event handler property"). `PlaceList` keeps the
 * prop off the list on the web and feeds it from here: the size of the scroller's content, said on a change only, as the native one says it.
 */
export function useWebContentSize(list: RefObject<Scroller | null>, onChange: ((width: number, height: number) => void) | undefined): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  const wanted = onChange !== undefined;
  useEffect(() => {
    if (!wanted || typeof ResizeObserver === "undefined") return;
    let observer: ResizeObserver | undefined;
    let frame = 0;
    let tries = 0;
    const attach = () => {
      const node = list.current?.getScrollableNode();
      const content = node instanceof HTMLElement ? (node.firstElementChild ?? node) : null;
      if (!content) {
        // the list has not drawn its scroller yet
        if (tries++ < 120) frame = requestAnimationFrame(attach);
        return;
      }
      let last = "";
      observer = new ResizeObserver((entries) => {
        const box = entries[entries.length - 1]?.contentRect;
        if (!box) return;
        const key = `${box.width}x${box.height}`;
        if (key === last) return;
        last = key;
        latest.current?.(box.width, box.height);
      });
      observer.observe(content);
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [list, wanted]);
}
