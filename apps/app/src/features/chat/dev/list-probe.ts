/**
 * The history torture rig's eye on the transcript (scripts/history-stress; the sample-data build only, inert everywhere else): a frame loop that reads
 * the list as it is drawn and writes what it sees to `globalThis.__syloProbe`. A dev state turns it on (`?probe=1`, long-history.ts); the transcripts
 * register their list with one call, `useListProbe`, which does nothing while the probe is off.
 *
 * Per frame: the scroll offset, the anchor (the drawn row nearest the middle of the band between the header and the composer) and its screen y,
 * the share of that band that holds a conversation but no drawn row, the drawn range, and (web) how far the person's own input (wheel, finger) says the
 * screen should have moved since the last frame. On the web the rows' rectangles are the page's own (the list's elements); on a phone they are where the
 * list believes its rows are, and a frame is logged (`HP f ...`, ReactNativeJS) only when something in it changed. On every change of the rows it also checks
 * them: a message id twice, a seq out of order or repeated, a gap inside the loaded run.
 */
import type { LegendListRef } from "@legendapp/list/react-native";
import { type RefObject, useEffect, useRef } from "react";
import { MOCK } from "@/api";

export type ProbeFrame = {
  /** performance.now() */
  t: number;
  /** The scroll offset the page or the list reports. */
  st: number;
  /** The anchor row's id and its top on screen relative to the list's top; null when no row is drawn at the middle. */
  key: string | null;
  y: number | null;
  /** How far (px) the anchor should have moved on screen since the last frame by the person's wheel or finger; null: no input was seen (or none is read). */
  inDy: number | null;
  /** A hand is on the list (a finger down, a wheel within 120 ms): the screen is the person's to move. */
  hand: boolean;
  /** The drawn rows in the band as [id, top on screen], for following one row from frame to frame whichever is nearest the middle. */
  rows: [string, number][];
  /** Share (0 to 1) of the band, where the conversation has rows, that no drawn row covers. */
  unc: number;
  /** The drawn range (indexes) and the rows' count. */
  from: number;
  to: number;
  n: number;
  /** The list's content length and view length. */
  len: number;
  view: number;
};

export type ProbeCheck = {
  t: number;
  rows: number;
  /** Ids that appear in more than one row. */
  dupIds: string[];
  /** Seqs that appear in more than one row. */
  dupSeqs: number[];
  /** Places (row index) where a seq is lower than the one before it. */
  outOfOrder: number[];
  /** Holes inside the loaded run: [seq after, seq before] pairs with seqs missing between (only seqs the rows carry). */
  gaps: [number, number][];
  firstSeq: number | null;
  lastSeq: number | null;
};

export type Probe = {
  frames: ProbeFrame[];
  checks: ProbeCheck[];
  /** Returns the frames recorded since the last call, and forgets them. */
  drain: () => ProbeFrame[];
  /** The rows now: ids, seqs and the list's own numbers, for a settle point. */
  snapshot: () => { ids: string[]; seqs: (number | null)[]; scroll: number; len: number; view: number; start: number; end: number } | null;
  check: () => ProbeCheck | null;
  /** The list key it is attached to (a switch of conversation re-attaches). */
  key: string | undefined;
  /** Frame lines for a phone: `HP f` lines go to the log. */
  log: boolean;
  /** (web) A driver's report of how far its finger just moved the screen (px, down is positive): counted in the frame's `inDy` in place of the page's own touchmove events. */
  finger?: (dy: number) => void;
};

type Row = { id?: unknown; seq?: unknown };
type Band = { top: number; bottom: number };

/** The probe, or undefined when this is not the sample-data build or nobody asked for it (a dev state, or `?probe=1` on the web's address). */
export function probeOf(): Probe | undefined {
  if (!__DEV__ || !MOCK) return undefined;
  const there = (globalThis as { __syloProbe?: Probe }).__syloProbe;
  if (there) return there;
  return ASKED ? startProbe() : undefined;
}

/** `?probe=1` on the page's address as the app loaded, or the runner's own flag set before any script ran (the router rewrites the address as screens push). */
const ASKED =
  (globalThis as { __syloProbeAsked?: boolean }).__syloProbeAsked === true ||
  new URLSearchParams((globalThis as { location?: { search?: string } }).location?.search ?? "").get("probe") === "1";

/** Turns the probe on (a dev state's call): a frame loop attaches to the list when it mounts. */
export function startProbe(): Probe {
  const existing = (globalThis as { __syloProbe?: Probe }).__syloProbe;
  if (existing) return existing;
  const probe: Probe = {
    frames: [],
    checks: [],
    drain: () => probe.frames.splice(0),
    snapshot: () => null,
    check: () => null,
    key: undefined,
    log: typeof document === "undefined",
  };
  (globalThis as { __syloProbe?: Probe }).__syloProbe = probe;
  return probe;
}

const MAX_FRAMES = 120_000;

/** Checks the rows for a repeated id or seq, a seq out of order, a hole between neighbours. Pure, tested. */
export function checkRows(rows: readonly Row[], t = 0): ProbeCheck {
  const ids = new Map<string, number>();
  const seqs = new Map<number, number>();
  const dupIds: string[] = [];
  const dupSeqs: number[] = [];
  const outOfOrder: number[] = [];
  const gaps: [number, number][] = [];
  let prev: number | null = null;
  let first: number | null = null;
  rows.forEach((row, i) => {
    const id = typeof row.id === "string" ? row.id : undefined;
    if (id !== undefined) {
      const n = (ids.get(id) ?? 0) + 1;
      ids.set(id, n);
      if (n === 2) dupIds.push(id);
    }
    const seq = typeof row.seq === "number" ? row.seq : undefined;
    if (seq === undefined) return;
    first ??= seq;
    const m = (seqs.get(seq) ?? 0) + 1;
    seqs.set(seq, m);
    if (m === 2) dupSeqs.push(seq);
    if (prev !== null) {
      if (seq < prev) outOfOrder.push(i);
      else if (seq > prev + 1) gaps.push([prev, seq]);
    }
    prev = seq;
  });
  return { t, rows: rows.length, dupIds, dupSeqs, outOfOrder, gaps, firstSeq: first, lastSeq: prev };
}

/** The part of [lo, hi] that none of `spans` covers, as a share of its length. */
export function uncoveredShare(lo: number, hi: number, spans: readonly [number, number][]): number {
  if (hi <= lo) return 0;
  const sorted = spans
    .map(([a, b]) => [Math.max(lo, a), Math.min(hi, b)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let at = lo;
  let covered = 0;
  for (const [a, b] of sorted) {
    if (b <= at) continue;
    covered += b - Math.max(a, at);
    at = b;
  }
  return Math.max(0, (hi - lo - covered) / (hi - lo));
}

type State = ReturnType<LegendListRef["getState"]>;
type Domish = { getBoundingClientRect?: () => { top: number; bottom: number; height: number } };

/** Attaches the frame loop to a list; returns how to stop it. */
function attach(probe: Probe, list: () => LegendListRef | null, band: () => Band): () => void {
  const web = typeof document !== "undefined";
  let live = true;
  let raf = 0;
  let lastData: unknown;
  let last: ProbeFrame | undefined;
  // the person's input since the last frame (web): a wheel's delta moves the screen the other way, a finger's with it
  const input = { dy: 0, seen: false, handUntil: 0, fingers: 0 };
  const onWheel = (e: WheelEvent) => {
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? globalThis.innerHeight : 1;
    input.dy -= e.deltaY * unit;
    input.seen = true;
    input.handUntil = performance.now() + 120;
  };
  const touchY = new Map<number, number>();
  // a driver that reports the finger's distance itself (`finger`): the page's own touchmove events stop coming once the browser has the scroll, so they are not counted twice
  let driven = false;
  const onTouch = (e: TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      const prev = touchY.get(t.identifier);
      if (e.type === "touchmove" && prev !== undefined && !driven) {
        input.dy += t.clientY - prev;
        input.seen = true;
      }
      if (e.type === "touchend" || e.type === "touchcancel") touchY.delete(t.identifier);
      else touchY.set(t.identifier, t.clientY);
    }
    input.fingers = touchY.size;
  };
  if (web) {
    document.addEventListener("wheel", onWheel, { capture: true, passive: true });
    for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"])
      document.addEventListener(type, onTouch as EventListener, { capture: true, passive: true });
  }
  const frame = () => {
    if (!live) return;
    raf = requestAnimationFrame(frame);
    const ref = list();
    if (!ref) return;
    let state: State;
    try {
      state = ref.getState();
    } catch {
      return;
    }
    const t = performance.now();
    if (state.data !== lastData) {
      lastData = state.data;
      const c = checkRows(state.data as Row[], t);
      probe.checks.push(c);
      if (probe.checks.length > 5000) probe.checks.splice(0, 1000);
      if (probe.log && (c.dupIds.length || c.dupSeqs.length || c.outOfOrder.length || c.gaps.length)) {
        console.log(
          `HP c ${Date.now()} rows ${c.rows} dupId ${c.dupIds.length} dupSeq ${c.dupSeqs.length} ooo ${c.outOfOrder.length} gaps ${c.gaps.length} seq ${c.firstSeq}-${c.lastSeq}`,
        );
      }
    }
    const b = band();
    const scroller = web ? (ref.getNativeScrollRef?.() as { getScrollableNode?: () => HTMLElement } | undefined)?.getScrollableNode?.() : undefined;
    const box = scroller?.getBoundingClientRect();
    const st = web && scroller ? scroller.scrollTop : state.scroll;
    const viewH = web && box ? box.height : state.scrollLength;
    const bandTop = b.top;
    const bandBottom = viewH - b.bottom;
    const spans: [number, number, number][] = []; // top, bottom, index of the drawn rows, relative to the list's top
    const lo = Math.max(0, state.startBuffered ?? state.start);
    const hi = Math.min(state.data.length - 1, state.endBuffered ?? state.end);
    for (let i = lo; i <= hi; i++) {
      const el = (state.elementAtIndex(i) as Domish | null | undefined) ?? null;
      if (!el) continue;
      if (web && el.getBoundingClientRect && box) {
        const r = el.getBoundingClientRect();
        if (r.height <= 0) continue;
        const style = getComputedStyle(el as unknown as Element);
        if (Number(style.opacity) < 0.05 || style.visibility === "hidden" || style.display === "none") continue;
        spans.push([r.top - box.top, r.bottom - box.top, i]);
      } else {
        const pos = state.positionAtIndex(i);
        const size = state.sizeAtIndex(i);
        if (pos === undefined || size === undefined) continue;
        spans.push([pos - st, pos - st + size, i]);
      }
    }
    // where the conversation has rows, in the list's own frame: from its first row's top to its last row's bottom (the padding is not a row)
    const firstPos = state.positionAtIndex(0);
    const content0 = (firstPos ?? 0) - st;
    const lastIndex = state.data.length - 1;
    const lastPos = state.positionAtIndex(lastIndex);
    const lastSize = state.sizeAtIndex(lastIndex);
    const contentEnd = lastPos !== undefined && lastSize !== undefined ? lastPos + lastSize - st : state.contentLength - st;
    const expectFrom = Math.max(bandTop, content0);
    const expectTo = Math.min(bandBottom, contentEnd);
    const unc = uncoveredShare(
      expectFrom,
      expectTo,
      spans.map(([a, z]) => [a, z]),
    );
    const mid = (bandTop + bandBottom) / 2;
    let anchor: [number, number, number] | undefined;
    let best = Number.POSITIVE_INFINITY;
    for (const s of spans) {
      const d = s[0] <= mid && s[1] >= mid ? 0 : Math.min(Math.abs(s[0] - mid), Math.abs(s[1] - mid));
      if (d < best) {
        best = d;
        anchor = s;
      }
    }
    const row = anchor ? (state.data[anchor[2]] as Row) : undefined;
    const f: ProbeFrame = {
      t,
      st,
      key: typeof row?.id === "string" ? row.id : null,
      y: anchor ? anchor[0] : null,
      inDy: web ? (input.seen ? input.dy : 0) : null,
      hand: input.fingers > 0 || t < input.handUntil,
      rows: spans.filter((s) => s[1] >= bandTop && s[0] <= bandBottom).map((s) => [String((state.data[s[2]] as Row).id), s[0]] as [string, number]),
      unc,
      from: lo,
      to: hi,
      n: spans.length,
      len: state.contentLength,
      view: viewH,
    };
    input.dy = 0;
    input.seen = false;
    probe.frames.push(f);
    if (probe.frames.length > MAX_FRAMES) probe.frames.splice(0, MAX_FRAMES / 4);
    if (probe.log && (!last || last.st !== f.st || last.key !== f.key || last.y !== f.y || last.unc !== f.unc || last.n !== f.n)) {
      console.log(
        `HP f ${Date.now()} ${Math.round(f.st)} ${f.key ?? "-"} ${f.y === null ? "-" : Math.round(f.y)} ${f.unc.toFixed(2)} ${f.from}-${f.to} ${f.n} ${Math.round(f.len)}`,
      );
    }
    last = f;
  };
  probe.snapshot = () => {
    const ref = list();
    if (!ref) return null;
    const s = ref.getState();
    const rows = s.data as Row[];
    return {
      ids: rows.map((r) => (typeof r.id === "string" ? r.id : "")),
      seqs: rows.map((r) => (typeof r.seq === "number" ? r.seq : null)),
      scroll: s.scroll,
      len: s.contentLength,
      view: s.scrollLength,
      start: s.start,
      end: s.end,
    };
  };
  probe.finger = (dy: number) => {
    driven = true;
    input.dy += dy;
    input.seen = true;
  };
  probe.check = () => {
    const ref = list();
    return ref ? checkRows(ref.getState().data as Row[], performance.now()) : null;
  };
  raf = requestAnimationFrame(frame);
  return () => {
    live = false;
    cancelAnimationFrame(raf);
    if (web) {
      document.removeEventListener("wheel", onWheel, { capture: true });
      for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"])
        document.removeEventListener(type, onTouch as EventListener, { capture: true });
    }
  };
}

/** The transcripts' one call: while the probe is on, a frame loop reads this list (and starts again for another conversation). Nothing happens otherwise. */
export function useListProbe(ref: RefObject<LegendListRef | null>, listKey: string | undefined, band: Band, listed: boolean): void {
  const bandNow = useRef(band);
  useEffect(() => {
    bandNow.current = band;
  });
  useEffect(() => {
    const probe = probeOf();
    if (!probe || !listed) return;
    probe.key = listKey;
    return attach(
      probe,
      () => ref.current,
      () => bandNow.current,
    );
  }, [listKey, listed, ref]);
}
