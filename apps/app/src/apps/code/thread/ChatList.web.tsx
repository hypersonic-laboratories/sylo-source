// From sylo3-rs app/src/features/thread/ChatList.web.tsx @ fe58b765
/**
 * The transcript list on the web: an ordinary scroller, oldest at the top, pinned to the bottom. The native list is
 * upside down (a FlatList with `inverted`, ChatList.tsx), which on a browser flips the scroller itself: the wheel, the
 * trackpad, PageUp/PageDown, Space and the arrow keys all ran backwards wherever the pointer was not over a row (the side
 * gutters, an empty stretch of the column), and react-native-web's own wheel patch only repairs the case where the target
 * is a row. Nothing here is transformed, so every native way of scrolling works as the browser means it.
 *
 *  - Stays at the bottom while it is at the bottom: new messages, streaming text and late-loading pictures keep it
 *    there; once the reader scrolls up it holds still.
 *  - HOLDS STILL MEANS THE ROW BEING READ DOES NOT MOVE, WHATEVER CHANGES AROUND IT. The row at the top of the view is the
 *    anchor; whenever anything above it changes height (earlier rows drawn or read in, a picture loading, a code block or
 *    a folded group settling, a re-read of the Pod re-rendering the thread), the scroller moves by exactly that much before
 *    the frame is painted. It used to compensate once, by the scroller's height, at the moment earlier rows were drawn — and
 *    with the browser's own anchoring off, every height change after that moved the text under the reader, which then
 *    re-triggered the next page near the top: the "glitching like crazy" a reader saw scrolling far up a long session.
 *  - Draws the newest PAGE rows and brings back PAGE earlier ones each time the reader nears the top; when every loaded row
 *    is drawn it asks for the Pod's next older page (`onNearOldest`). The window is held by the KEY of its oldest drawn row,
 *    so rows read in above it never shift what is drawn.
 *  - Opened at a message (`anchor`): that row is drawn, put in view and held there while the rows around it load.
 *  - PageUp/PageDown, Space, Home, End and the arrows work before anything is clicked: the browser would aim them at the
 *    page, which does not scroll.
 *  - A short thread rests at the bottom, as the inverted one did.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ScrollView, type StyleProp, type ViewStyle } from "react-native";
import { keyIsAControls } from "@/ui/keyOwner";
import { wantsOlderPage } from "../data/history";
import type { ChatListHandle, ChatListProps } from "./chatListTypes";
import { countRender } from "./renderCount";
import { HANDS_ON_WITHIN, isPinned, readerPulledUp } from "./scrollAnchor";

export type { ChatListHandle, ChatListProps };

/** Rows drawn at first, and added each time the reader reaches the top. */
export const PAGE = 80;
/** How long the glide to the bottom after a send is given. */
const SETTLE_MS = 500;
/** Start bringing earlier rows back this far (px) before the top (and newer ones before the bottom of a window). */
const NEAR_TOP = 1200;

// built from an object key so the web font subset check does not read the event name as a Material icon name
const [VIEWPORT_EVENT = ""] = Object.keys({ resize: 0 });
const rest: StyleProp<ViewStyle> = { flexGrow: 1, justifyContent: "flex-end" };
// Chrome's scroll anchoring would adjust a second time for the rows added above; the list keeps its own place.
const noAnchor = { overflowAnchor: "none" } as unknown as ViewStyle;
// a row's wrapper takes no part in layout (a bubble's alignSelf still answers to the column)
const contents = { display: "contents" } as const;

export function ChatList<T>({
  data,
  keyExtractor,
  renderItem,
  contentContainerStyle,
  ListHeaderComponent,
  ListFooterComponent,
  ref,
  onNearOldest,
  onNearNewest,
  hasOlder,
  loadingOlder,
  olderFailed,
  anchor,
  onPinnedChange,
  onPlace,
}: ChatListProps<T>) {
  countRender("ChatList");
  const scroller = useRef<ScrollView>(null);
  // oldest first, the order a page reads in
  const chron = useMemo(() => data.slice().reverse(), [data]);
  const keys = useMemo(() => chron.map(keyExtractor), [chron, keyExtractor]);
  /** The oldest drawn row, by key: rows read in above it stay undrawn until the reader nears the top. */
  const [firstKey, setFirstKey] = useState<string | null>(() => keys[Math.max(0, keys.length - PAGE)] ?? null);
  const lastStart = useRef(0);
  let start = firstKey === null ? Math.max(0, keys.length - PAGE) : keys.indexOf(firstKey);
  if (start < 0) start = Math.min(lastStart.current, Math.max(0, keys.length - 1));
  lastStart.current = start;
  const pinned = useRef(true);
  /** Our own smooth scroll is under way until this time: its steps are not the reader leaving the bottom. */
  const settling = useRef(0);
  /** The row being read and where it was on screen: what every height change is measured against. */
  const held = useRef<{ el: Element; top: number; key: string } | null>(null);
  /** Home was pressed with earlier rows still undrawn: draw them all and go to the very top. */
  const jumpTop = useRef(false);
  /** A row to bring into view once it is drawn (`seekTick` makes the render that does it). */
  const seek = useRef<string | null>(null);
  const [seekTick, setSeekTick] = useState(0);
  const hidden = useRef(start);
  hidden.current = start;
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const asks = useRef({ onNearOldest, onNearNewest, onPinnedChange, onPlace });
  asks.current = { onNearOldest, onNearNewest, onPinnedChange, onPlace };
  const shown = useMemo(() => chron.slice(start), [chron, start]);
  const el = () => scroller.current?.getScrollableNode() as HTMLElement | null | undefined;

  const setPinned = (v: boolean) => {
    if (pinned.current === v) return;
    pinned.current = v;
    asks.current.onPinnedChange?.(v);
  };
  /** Take the row at the top of the view as the one being read. */
  const capture = () => {
    const e = el();
    if (!e) return;
    const r = e.getBoundingClientRect();
    for (const dy of [8, 40, 96, r.height / 3]) {
      let n = document.elementFromPoint(r.left + r.width / 2, r.top + dy);
      while (n && n !== e && !(n instanceof HTMLElement && n.dataset.row !== undefined)) n = n.parentElement;
      const row = n && n !== e ? (n.firstElementChild ?? null) : null;
      if (row && n instanceof HTMLElement) {
        held.current = { el: row, top: row.getBoundingClientRect().top, key: n.dataset.row ?? "" };
        if (held.current.key !== "") asks.current.onPlace?.(held.current.key);
        return;
      }
    }
  };
  /** Put the row being read back where it was (before the frame is painted). */
  const restore = () => {
    const e = el();
    const h = held.current;
    if (!e || !h || pinned.current || Date.now() < settling.current) return;
    if (!h.el.isConnected) {
      // the row's content was drawn again (a streamed reply becoming the saved one): the same row, by its key, is the anchor
      const again = h.key ? e.querySelector(`[data-row="${CSS.escape(h.key)}"]`)?.firstElementChild : null;
      if (!again) {
        capture();
        return;
      }
      h.el = again;
    }
    const moved = h.el.getBoundingClientRect().top - h.top;
    if (Math.abs(moved) >= 0.5) e.scrollTop += moved;
  };

  useImperativeHandle(
    ref,
    () => ({
      scrollToBottom: (animated = true) => {
        const e = el();
        if (!e) return;
        setPinned(true);
        held.current = null;
        if (!animated) {
          e.scrollTop = e.scrollHeight;
          return;
        }
        settling.current = Date.now() + SETTLE_MS;
        // the DOM method itself: react-native-web puts its own scrollTo({ x, y, animated }) on the node, which reads `top` as 0
        (Element.prototype.scrollTo as (this: Element, o: ScrollToOptions) => void).call(e, { top: e.scrollHeight, behavior: "smooth" });
        // whatever the thread grew by while it glided (the typing dots, the sent bubble): land on the real bottom
        setTimeout(() => {
          if (settling.current === 0 || !pinned.current) return;
          settling.current = 0;
          e.scrollTop = e.scrollHeight;
        }, SETTLE_MS);
      },
    }),
    [],
  );

  // a hard load starts at the bottom, before the first paint
  useLayoutEffect(() => {
    const e = el();
    if (!e) return;
    e.scrollTop = e.scrollHeight;
    // The keys go where focus is: after a click on a session in the list that is the list's row, and Space or PageDown
    // would scroll the list. Opening a thread hands the keys to it, unless a field already has them.
    const a = document.activeElement;
    const typing = a instanceof HTMLElement && (a.isContentEditable || a.tagName === "INPUT" || a.tagName === "TEXTAREA");
    if (!typing) {
      e.tabIndex = -1;
      e.style.outline = "none";
      e.focus({ preventScroll: true });
    }
  }, []);

  // older rows were read in while the reader waits at the top of what is drawn: draw the next of them now
  useLayoutEffect(() => {
    const e = el();
    if (e && !pinned.current && e.scrollTop < NEAR_TOP && hidden.current > 0) setFirstKey(keys[Math.max(0, hidden.current - PAGE)] ?? null);
  }, [keys]);

  // KEEP PAGING WHILE THE READER IS NEAR THE TOP. The scroll handler is the only thing that asked, and a scroller resting at the
  // very top makes no more scroll events: an ask dropped because a page was on its way, a page that failed, or a burst of flicks
  // that ended at the top left the reader there with more history above and nothing to ask again until a nudge down and up. So
  // whenever the state that blocked the ask changes (a page landed, failed, Retry), look again: rows already read but not drawn
  // first, then the Pod's next older page.
  useEffect(() => {
    const t = setTimeout(() => {
      const e = el();
      if (!e || e.scrollTop >= NEAR_TOP) return;
      if (hidden.current > 0) setFirstKey(keysRef.current[Math.max(0, hidden.current - PAGE)] ?? null);
      else if (
        wantsOlderPage({ hasOlder: !!hasOlder, loading: !!loadingOlder, failed: !!olderFailed, fromTop: e.scrollTop, viewport: e.clientHeight, near: NEAR_TOP })
      )
        asks.current.onNearOldest?.();
    }, 100);
    return () => clearTimeout(t);
  }, [hasOlder, loadingOlder, olderFailed, keys.length, start]);

  // opened at a message: draw it (with a page of rows above it), then bring it into view
  useEffect(() => {
    if (!anchor) return;
    const at = keysRef.current.indexOf(anchor.key);
    if (at < 0) return;
    seek.current = anchor.key;
    setPinned(false);
    if (at < hidden.current) setFirstKey(keysRef.current[Math.max(0, at - PAGE / 2)] ?? null);
    setSeekTick((n) => n + 1);
  }, [anchor]);

  // every render that changed what is drawn: hold the row being read still, or go where we were asked to
  useLayoutEffect(() => {
    const e = el();
    if (!e) return;
    if (jumpTop.current) {
      jumpTop.current = false;
      e.scrollTop = 0;
      capture();
      return;
    }
    if (seek.current) {
      const wanted = seek.current;
      const node = e.querySelector(`[data-row="${CSS.escape(wanted)}"]`)?.firstElementChild;
      if (node) {
        seek.current = null;
        const box = e.getBoundingClientRect();
        e.scrollTop += node.getBoundingClientRect().top - (box.top + box.height / 4);
        held.current = { el: node, top: node.getBoundingClientRect().top, key: wanted };
        return;
      }
    }
    restore();
  }, [shown, seekTick]);

  useEffect(() => {
    const e = el();
    if (!e) return;
    let lastTop = e.scrollTop;
    // a finger down or a wheel just turned: the reader is steering, and growth must not pull the list out of their hand
    let touching = false;
    let wheelUntil = 0;
    const handsOn = () => touching || Date.now() < wheelUntil;
    // with a hand on the scroller only the very bottom counts as at it; once the hand is off, a rest a few points above the bottom is judged again
    let restTimer: ReturnType<typeof setTimeout> | undefined;
    const restSoon = (ms: number) => {
      clearTimeout(restTimer);
      restTimer = setTimeout(onScroll, ms);
    };
    const onScroll = () => {
      const top = e.scrollTop;
      // our own glide to the bottom only ever goes down: a step up is the reader (a scrollbar drag, a key), and it ends the glide
      if (Date.now() < settling.current && readerPulledUp(lastTop, top)) settling.current = 0;
      lastTop = top;
      if (Date.now() < settling.current) return;
      const fromBottom = e.scrollHeight - e.clientHeight - top;
      setPinned(isPinned(fromBottom, handsOn() ? HANDS_ON_WITHIN : undefined));
      if (!pinned.current) capture();
      if (handsOn() && !pinned.current) restSoon(280);
      if (e.scrollTop < NEAR_TOP) {
        const keys = keysRef.current;
        if (hidden.current > 0) setFirstKey(keys[Math.max(0, hidden.current - PAGE)] ?? null);
        else asks.current.onNearOldest?.();
      }
      if (fromBottom < NEAR_TOP) asks.current.onNearNewest?.();
    };
    // growth (a reply streaming in, a picture loading, the composer getting taller) keeps a thread that is at the bottom there,
    // and anywhere else keeps the row being read where it is
    const grow = new ResizeObserver(() => {
      if (Date.now() < settling.current) return;
      if (pinned.current) {
        if (!handsOn()) e.scrollTop = e.scrollHeight;
      } else restore();
    });
    grow.observe(e);
    if (e.firstElementChild) grow.observe(e.firstElementChild);
    // the keyboard of a phone's browser shrinks the visual viewport (and some browsers the layout one too): at the bottom the
    // newest words stay above it, anywhere else the row being read stays where it is
    const vv = window.visualViewport;
    const onViewport = () => {
      if (pinned.current) e.scrollTop = e.scrollHeight;
      else restore();
    };
    vv?.addEventListener(VIEWPORT_EVENT, onViewport);
    e.addEventListener("scroll", onScroll, { passive: true });
    // the reader taking over ends a glide to the bottom
    const takeOver = () => {
      settling.current = 0;
    };
    const wheeled = () => {
      takeOver();
      wheelUntil = Date.now() + 250;
    };
    const touched = () => {
      takeOver();
      touching = true;
    };
    const released = () => {
      touching = false;
      restSoon(280);
    };
    e.addEventListener("wheel", wheeled, { passive: true });
    e.addEventListener("touchstart", touched, { passive: true });
    e.addEventListener("touchend", released, { passive: true });
    e.addEventListener("touchcancel", released, { passive: true });
    // the wheel over the header or the composer's margins moves the thread too, as it does over the side gutters
    const pane = e.parentElement;
    const onPaneWheel = (ev: WheelEvent) => {
      const target = ev.target instanceof HTMLElement ? ev.target : null;
      if (ev.defaultPrevented || ev.ctrlKey || !target || e.contains(target)) return;
      for (let n: HTMLElement | null = target; n && n !== pane; n = n.parentElement) {
        const o = getComputedStyle(n).overflowY;
        if ((o === "auto" || o === "scroll") && n.scrollHeight > n.clientHeight) return; // the composer's own field scrolls itself
      }
      const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? e.clientHeight : 1;
      e.scrollTop += ev.deltaY * unit;
      ev.preventDefault();
    };
    pane?.addEventListener("wheel", onPaneWheel, { passive: false });
    // keys aimed at nothing in particular: where the reader last pressed decides who owns them (another scroller, say the
    // sessions list, keeps its own)
    let lastDown: EventTarget | null = null;
    const onDown = (ev: Event) => {
      lastDown = ev.target;
    };
    const drawAll = () => {
      jumpTop.current = true;
      setFirstKey(keysRef.current[0] ?? null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const active = document.activeElement;
      // Home with earlier rows undrawn: all of them, then the top (the browser alone would stop at the top of what is drawn)
      if (ev.key === "Home" && active === e && hidden.current > 0 && !ev.shiftKey) {
        drawAll();
        ev.preventDefault();
        return;
      }
      if (active && active !== document.body && active !== document.documentElement) return; // a field or button has the keys
      if (keyIsAControls(ev)) return;
      if (lastDown instanceof Node && pane && !pane.contains(lastDown)) return;
      const page = e.clientHeight * 0.875;
      const by: Record<string, number> = { PageDown: page, PageUp: -page, ArrowDown: 48, ArrowUp: -48, " ": ev.shiftKey ? -page : page };
      if (ev.key === "Home") {
        if (hidden.current > 0) drawAll();
        else e.scrollTop = 0;
      } else if (ev.key === "End") e.scrollTop = e.scrollHeight;
      else if (ev.key in by) e.scrollTop += by[ev.key] as number;
      else return;
      ev.preventDefault();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      clearTimeout(restTimer);
      grow.disconnect();
      vv?.removeEventListener(VIEWPORT_EVENT, onViewport);
      e.removeEventListener("scroll", onScroll);
      e.removeEventListener("wheel", wheeled);
      e.removeEventListener("touchstart", touched);
      e.removeEventListener("touchend", released);
      e.removeEventListener("touchcancel", released);
      pane?.removeEventListener("wheel", onPaneWheel);
    };
  }, []);

  return (
    <ScrollView ref={scroller} style={noAnchor} contentContainerStyle={[rest, contentContainerStyle]} keyboardShouldPersistTaps="handled">
      {ListFooterComponent}
      {shown.map((item) => {
        const key = keyExtractor(item);
        return (
          <div key={key} data-row={key} style={contents}>
            {renderItem(item)}
          </div>
        );
      })}
      {ListHeaderComponent}
    </ScrollView>
  );
}
