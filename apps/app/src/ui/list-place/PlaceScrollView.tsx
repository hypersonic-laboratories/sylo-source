/**
 * The scroll view every long tab page of the app is (Feed, Today, Library, Ideas): a `ScrollView` that keeps its reading place when everything is laid
 * out again, with the same keeper the lists have (./usePlaceKeeper.ts) over a stand-in for Legend List's place channel. A page marks the rows it can be read
 * at (`usePlaceRows`, a post, a tile) and the view records the first one past the top of the screen and how far into it the top sits. While the keeper holds
 * that place the view puts it back, as an absolute offset, whenever the content or the view changes size (the app is the only writer here: a plain scroll view
 * has no native position keeping on Android), and lets go when a person drags. A page read at its end keeps its end.
 *
 * A row's position is measured against the scroll view's content (`measureLayout`), so a title or a header above the rows that changes size moves the
 * rows' measured positions and not the place.
 */
import { type ComponentType, type Ref, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, Platform, ScrollView, type ScrollViewProps, type View } from "react-native";
import Animated from "react-native-reanimated";

import type { ScrollViewInstance } from "../rn-refs";
import { intoAfter, type ReadingPlace } from "./place-keeper";
import { holdWrote, scrollVerdict } from "./scroll-verdict";
import { type PlaceEvent, type PlaceHandle, usePlaceKeeper } from "./usePlaceKeeper";

/** Within this far of the end, a page is read at its end. */
const END_SLOP = 4;
/** A measuring that never answers (a node that went away) must not stop the page from ever measuring again. */
const MEASURE_GIVE_UP_MS = 250;
/**
 * The place is kept on Android, where a plain scroll view has no native position keeping and a rotation or a text size left the page 100 pt off. iOS scrolls
 * under automatic content insets (a large title) and keeps its own place; the web's browser does.
 */
const ACTIVE = Platform.OS === "android";

type Row = { node: View | null; top?: number; height?: number };

type RowBinding = { refresh(): void };

/** The rows of a page that its place can be recorded at, by key. */
export type PlaceRows = {
  /** Spread on a row's view: its ref, and its layout (a row that moved or changed size is measured again). */
  rowProps(key: string): { ref: (node: View | null) => void; onLayout: () => void; collapsable: false };
  /** Internal: the scroll view that reads the rows. */
  readonly store: {
    rows: Map<string, Row>;
    bind(binding: RowBinding | null): void;
    /** Measures every row against `inner`, then calls `done`. */
    measure(inner: unknown, done: () => void): void;
  };
};

export function usePlaceRows(): PlaceRows {
  return useMemo(() => {
    const rows = new Map<string, Row>();
    const refs = new Map<string, (node: View | null) => void>();
    let binding: RowBinding | null = null;
    return {
      rowProps(key) {
        let ref = refs.get(key);
        if (!ref) {
          ref = (node: View | null) => {
            if (node) rows.set(key, { ...rows.get(key), node });
            else {
              rows.delete(key);
              refs.delete(key);
            }
          };
          refs.set(key, ref);
        }
        // collapsable: a view that only lays out its children is dropped from the native tree on Android, and cannot be measured
        return { ref, onLayout: () => binding?.refresh(), collapsable: false as const };
      },
      store: {
        rows,
        bind(next) {
          binding = next;
        },
        measure(inner, done) {
          const entries = [...rows.values()].filter((row) => row.node !== null);
          if (entries.length === 0 || !inner) {
            done();
            return;
          }
          let waiting = entries.length;
          const one = () => {
            waiting -= 1;
            if (waiting === 0) done();
          };
          for (const row of entries) {
            try {
              (
                row.node as unknown as { measureLayout(to: unknown, ok: (x: number, y: number, w: number, h: number) => void, fail: () => void): void }
              ).measureLayout(
                inner,
                (_x, y, _w, h) => {
                  row.top = y;
                  row.height = h;
                  one();
                },
                one,
              );
            } catch {
              one();
            }
          }
        },
      },
    };
  }, []);
}

type PlaceScrollViewProps = Omit<ScrollViewProps, "ref"> & {
  ref?: Ref<ScrollViewInstance>;
  rows?: PlaceRows;
  /** Draw with Reanimated's scroll view (a page whose scroll handler is a worklet). */
  animated?: boolean;
};

export function PlaceScrollView({
  ref,
  rows,
  animated = false,
  onScroll,
  onScrollBeginDrag,
  onScrollEndDrag,
  onMomentumScrollEnd,
  onLayout,
  onContentSizeChange,
  ...props
}: PlaceScrollViewProps) {
  const scroller = useRef<ScrollViewInstance | null>(null);
  const geometry = useRef({ y: 0, view: 0, content: 0 });
  const held = useRef<ReadingPlace | null>(null);
  // the offsets the hold has written whose events have not arrived yet (./scroll-verdict.ts)
  const written = useRef<number[]>([]);
  // the row the held place is in, as tall as it was when the place was read (a change of the layout: its text is another height now, and the place keeps its line)
  const heldFrom = useRef<{ key: string; size: number } | null>(null);
  const listeners = useRef(new Set<(event: PlaceEvent) => void>());
  const measuring = useRef<{ busy: boolean; again: boolean; generation: number; giveUp?: ReturnType<typeof setTimeout> }>({
    busy: false,
    again: false,
    generation: 0,
  });
  // the view's own scrollTo, kept apart from the one the app calls (which ends a hold): the hold itself scrolls through this one
  const rawScrollTo = useRef<((options: { x?: number; y?: number; animated?: boolean }) => void) | null>(null);

  const emit = useCallback((event: PlaceEvent) => {
    for (const listener of [...listeners.current]) listener(event);
  }, []);

  const apply = useCallback(() => {
    const place = held.current;
    const list = scroller.current;
    const g = geometry.current;
    if (!place || !list || g.view <= 0) return;
    const max = Math.max(0, g.content - g.view);
    let target: number | undefined;
    if (place.kind === "end") target = max;
    else if (place.kind === "top") target = Math.min(max, place.offset);
    else {
      const store = rows?.store.rows;
      const own = store?.get(place.key);
      const row = own ?? (place.before ? store?.get(place.before) : undefined) ?? (place.after ? store?.get(place.after) : undefined);
      const from = heldFrom.current?.key === place.key ? heldFrom.current.size : undefined;
      if (row?.top !== undefined) target = Math.max(0, Math.min(max, row.top + (own ? intoAfter(place.into, from, own.height) : 0)));
    }
    if (target === undefined || Math.abs(target - g.y) <= 0.5) return;
    if (Reflect.get(globalThis, "__SYLO_PLACE_PROBE") === true)
      console.log(`P scroll ${place.kind === "row" ? place.key.slice(0, 10) : place.kind} target ${Math.round(target)} scroll ${Math.round(g.y)}`);
    g.y = target;
    written.current = holdWrote(written.current, target);
    (rawScrollTo.current ?? list.scrollTo.bind(list))({ y: target, animated: false });
  }, [rows]);

  /** Every row is measured again against the content, then the held place is put back (one measuring at a time, one more if something changed meanwhile). */
  const refresh = useCallback(() => {
    // nothing is held, so nothing is measured, where the platform keeps the place itself
    if (!ACTIVE) return;
    if (!rows) {
      apply();
      return;
    }
    const m = measuring.current;
    if (m.busy) {
      m.again = true;
      return;
    }
    m.busy = true;
    m.generation += 1;
    const generation = m.generation;
    const finish = () => {
      if (m.generation !== generation || !m.busy) return;
      m.busy = false;
      apply();
      if (m.again) {
        m.again = false;
        refresh();
      }
    };
    // a measure of a node that is gone never answers: give up on it and go on
    clearTimeout(m.giveUp);
    m.giveUp = setTimeout(finish, MEASURE_GIVE_UP_MS);
    const inner = (scroller.current as unknown as { getInnerViewRef?: () => unknown } | null)?.getInnerViewRef?.();
    rows.store.measure(inner, finish);
  }, [rows, apply]);

  const handle = useMemo<PlaceHandle>(
    () => ({
      getPlace() {
        const g = geometry.current;
        if (g.view <= 0 || g.content <= 0) return null;
        if (g.content - g.y - g.view <= END_SLOP) return { kind: "end" };
        const store = rows?.store.rows;
        if (!store) return null;
        // above the first row (a title, a header): an offset from the top, which a title that changes size never moved
        const firstTop = Math.min(...[...store.values()].map((r) => r.top ?? Number.POSITIVE_INFINITY));
        if (Number.isFinite(firstTop) && g.y < firstTop) return { kind: "top", offset: g.y };
        const sorted = [...store.entries()].filter(([, r]) => r.top !== undefined && r.height !== undefined).sort((a, b) => (a[1].top ?? 0) - (b[1].top ?? 0));
        const at = sorted.findIndex(([, r]) => (r.top ?? 0) + (r.height ?? 0) > g.y);
        const found = sorted[at];
        if (!found) return null;
        return { kind: "row", key: found[0], into: g.y - (found[1].top ?? 0), size: found[1].height, before: sorted[at - 1]?.[0], after: sorted[at + 1]?.[0] };
      },
      holdPlace(place, options) {
        if (!ACTIVE) return;
        const sameSession = held.current === place;
        held.current = place;
        if (options?.relayout) heldFrom.current = place.kind === "row" && place.size ? { key: place.key, size: place.size } : null;
        else if (!sameSession) heldFrom.current = null;
        refresh();
      },
      releasePlace() {
        held.current = null;
        written.current = [];
      },
      listenPlace(listener) {
        listeners.current.add(listener);
        return () => {
          listeners.current.delete(listener);
        };
      },
    }),
    [rows, refresh],
  );
  const handleRef = useRef<PlaceHandle | null>(handle);
  handleRef.current = handle;
  usePlaceKeeper(handleRef);
  useLayoutEffect(
    () => () => {
      clearTimeout(measuring.current.giveUp);
    },
    [],
  );
  // the rows tell the view when one of them moved
  useLayoutEffect(() => {
    rows?.store.bind({ refresh });
    return () => rows?.store.bind(null);
  }, [rows, refresh]);

  const setRef = useCallback(
    (node: ScrollViewInstance | null) => {
      scroller.current = node;
      // the app's own scrolls (a tab pressed again, a jump) end a hold and are the place's new rest; the hold scrolls through the view's own
      const target = node as unknown as { scrollTo?: (o: { x?: number; y?: number; animated?: boolean }) => void; __placeKept?: boolean } | null;
      if (target?.scrollTo && !target.__placeKept) {
        const own = target.scrollTo.bind(target);
        rawScrollTo.current = own;
        target.__placeKept = true;
        target.scrollTo = (o) => {
          held.current = null;
          written.current = [];
          if (typeof o?.y === "number") geometry.current.y = o.y;
          emit("scrollrequest");
          own(o);
        };
      }
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as { current: ScrollViewInstance | null }).current = node;
    },
    [ref, emit],
  );

  const handlers: ScrollViewProps = {
    onScroll:
      typeof onScroll === "function"
        ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
            const g = geometry.current;
            const was = g.y;
            g.y = e.nativeEvent.contentOffset.y;
            // the hold's own write lands at an offset it wrote (`apply` records each, so two writes before the first event are both its own); a scroll that lands anywhere
            // else is somebody else's (a wheel notch, a key, the scroll bar, TalkBack) and wins, as a drag does: the hold lets go and does not put the place back.
            // The native clamp (the content got shorter than the offset) is the view's own. The rule is ./scroll-verdict.ts.
            const seen = scrollVerdict({ held: held.current !== null, y: g.y, was, written: written.current, content: g.content, view: g.view });
            written.current = seen.written;
            if (seen.verdict === "taken") {
              held.current = null;
              emit("taken");
            } else emit("scroll");
            onScroll(e);
          }
        : onScroll,
    onScrollBeginDrag: (e) => {
      held.current = null;
      written.current = [];
      emit("dragbegin");
      onScrollBeginDrag?.(e);
    },
    onScrollEndDrag: (e) => {
      geometry.current.y = e.nativeEvent.contentOffset.y;
      emit("dragend");
      onScrollEndDrag?.(e);
    },
    onMomentumScrollEnd: (e) => {
      geometry.current.y = e.nativeEvent.contentOffset.y;
      emit("momentum");
      onMomentumScrollEnd?.(e);
    },
    onLayout: (e: LayoutChangeEvent) => {
      const height = e.nativeEvent.layout.height;
      const before = geometry.current.view;
      geometry.current.view = height;
      if (before > 0 && before !== height) emit("viewport");
      refresh();
      onLayout?.(e);
    },
    onContentSizeChange: (w, h) => {
      geometry.current.content = h;
      emit("rows");
      refresh();
      onContentSizeChange?.(w, h);
    },
  };
  // a page that draws with a worklet scroll handler (not a function) keeps it; the offset is then read from the ends of drags and flings
  const Component = (animated ? Animated.ScrollView : ScrollView) as unknown as ComponentType<ScrollViewProps & { ref?: Ref<ScrollViewInstance> }>;
  return <Component {...props} {...handlers} ref={setRef} />;
}
