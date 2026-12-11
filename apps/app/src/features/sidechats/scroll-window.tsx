/**
 * Which rows of a long sidebar list are drawn. Hundreds of side chats (or Remote sessions) mounted at once made the archive icon take seconds and
 * scrolling stutter; now only the rows near the scroller's view exist, and spacers of the rows' own height stand for the rest. The scroller reports
 * its offset and height here (SidebarBody), and each list reads only the range it draws, so a scroll re-renders a list once per chunk of rows, not per frame.
 */
import { createContext, memo, type ReactNode, type RefObject, useCallback, useContext, useRef, useState } from "react";
import { View } from "react-native";
import { create } from "zustand";

/** A row's height until the first one is measured: the least a chat row is (./sidebar-layout.ts `row`). */
export const ROW_H = 44;
/** The range moves in steps of this many rows. */
const CHUNK = 8;
/** Lists this short are drawn whole, and keep their rows' move animations. */
export const WINDOW_FROM = 40;

export const useScrollWindow = create<{ y: number; h: number }>(() => ({ y: 0, h: 0 }));

export function setScrollWindow(y: number, h: number): void {
  const s = useScrollWindow.getState();
  if (s.y !== y || s.h !== h) useScrollWindow.setState({ y, h });
}

/** The rows from `start` up to `end` (exclusive) to draw: what is in view plus a view's worth either side, in steps of a chunk. */
export function windowRange(o: { y: number; h: number; top: number; rowH: number; count: number }): { start: number; end: number } {
  const view = Math.max(o.h, 800);
  const first = Math.floor((o.y - o.top - view) / o.rowH / CHUNK) * CHUNK;
  const last = Math.ceil((o.y + o.h - o.top + view) / o.rowH / CHUNK) * CHUNK;
  return { start: Math.min(Math.max(first, 0), o.count), end: Math.min(Math.max(last, 0), o.count) };
}

/** The scroller's content view, and what pads it above, so a list finds where it starts in the content wherever it sits (the apps list above, Remote's banners). */
export const ScrollContent = createContext<{ ref: RefObject<View | null>; pad: number } | null>(null);

/**
 * `count` rows of one height, drawn only near the view. Not drawn: a spacer of the same height.
 * The row height is the first drawn row's own, so a larger text size keeps the spacers true.
 */
export const WindowedRows = memo(function WindowedRows({
  count,
  keyOf,
  draw,
}: {
  count: number;
  keyOf: (index: number) => string;
  draw: (index: number) => ReactNode;
}) {
  const [rowH, setRowH] = useState(ROW_H);
  const [top, setTop] = useState(0);
  const content = useContext(ScrollContent);
  const self = useRef<View>(null);
  const place = useCallback(() => {
    const within = content?.ref.current;
    if (within)
      self.current?.measureLayout(
        within,
        (_x, y) => setTop((was) => (was === y + content.pad ? was : y + content.pad)),
        () => {},
      );
  }, [content]);
  const key = useScrollWindow((s) => {
    const r = windowRange({ y: s.y, h: s.h, top, rowH, count });
    return `${r.start}:${r.end}`;
  });
  const [start, end] = key.split(":").map(Number) as [number, number];
  const measure = useCallback((h: number) => setRowH((was) => (h > 0 && Math.abs(was - h) >= 1 ? h : was)), []);
  // Rows differ in height (a two-line row, a larger text size): a row that has been drawn keeps its own height in its spacer, so a row leaving the range never moves the ones in view.
  const heights = useRef(new Map<number, number>());
  const spaceFor = (from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += heights.current.get(i) ?? rowH;
    return sum;
  };
  const rows: ReactNode[] = [];
  for (let i = start; i < end; i++) {
    rows.push(
      <View
        key={keyOf(i)}
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          heights.current.set(i, h);
          if (i === start) measure(Math.ceil(h));
        }}
        collapsable={false}
      >
        {draw(i)}
      </View>,
    );
  }
  return (
    <View ref={self} onLayout={place} collapsable={false}>
      <View style={{ height: spaceFor(0, start) }} />
      {rows}
      <View style={{ height: spaceFor(end, count) }} />
    </View>
  );
});
