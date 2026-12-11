/**
 * What Legend List keeps in place while the reader scrolls toward the history (patches/@legendapp__list@3.6.0.patch, the web builds): the rows the reader had seen.
 * A wheel step brings rows into view at the top; they are drawn at a guess and measured in the same frame, before anything is painted. The list used to anchor on
 * the first row in view, one of those new rows, so its own error (and that of the new rows measured after it) moved every row the reader was reading, by 10 to 60 px
 * (rig scenario S9, desktop: 26 jumps). Now a row measured for the first time in this frame is marked fresh (`applyItemSize`), the anchor is the first row in view that
 * is not (`prepareMVCP`), and sizes are whole pixels (`roundSize`), as the browser scrolls whole pixels and a fraction in the correction is an error that adds up.
 * The functions are run here as the patch has them, against a stand-in list state.
 */
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this makes, typed here (as ./list-place.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const require = (node.getBuiltinModule("node:module") as { createRequire(url: string): { resolve(id: string): string } }).createRequire(import.meta.url);
const dir = require.resolve("@legendapp/list/react-native").replace(/[^/]*$/, "");

type Scope = Record<string, unknown>;
type Cb = () => void;

/** The source of one top-level function of a build, compiled against `scope` (its helpers are stand-ins). */
function compile<T>(file: string, name: string, scope: Scope): T {
  const src = fs.readFileSync(`${dir}${file}`, "utf8");
  const from = src.indexOf(`function ${name}(`);
  expect(from, `${name} in ${file}`).toBeGreaterThan(-1);
  const body = src.slice(from, src.indexOf("\n}\n", from) + 3);
  const make = new Function("scope", `with (scope) { ${body}\nreturn ${name}; }`) as (scope: unknown) => T;
  return make(new Proxy(scope, { has: (t, k) => typeof k === "string" && k in t, get: (t, k) => t[k as string] }));
}

/** A list of rows r0..r5, each 100 tall, the reader at the top of r3 (scroll 300), r3..r5 in view; r1 and r2 have just come into view and are drawn at a guess of 100. */
function list(known: Record<string, number>) {
  const ids = ["r0", "r1", "r2", "r3", "r4", "r5"];
  const sizes = new Map(ids.map((id) => [id, known[id] ?? 100]));
  const positions = ids.map((_, i) => ids.slice(0, i).reduce((s, id) => s + (sizes.get(id) ?? 0), 0));
  const frames: Cb[] = [];
  const timeouts: Cb[] = [];
  const adjusted: number[] = [];
  const state = {
    idsInView: ["r2", "r3", "r4"],
    positions,
    indexByKey: new Map(ids.map((id, i) => [id, i])),
    sizesKnown: new Map(Object.entries(known)),
    didContainersLayout: true,
    scroll: 300,
    mvcpAnchorLock: undefined as undefined | { id: string },
    mvcpFreshKeys: undefined as undefined | Set<string>,
    userScrollAnchorReset: undefined,
    containerItemKeys: new Set<string>(),
    startBuffered: 0,
    endBuffered: 5,
    props: { data: ids, maintainVisibleContentPosition: { data: false, size: true, shouldRestorePosition: undefined }, horizontal: false },
    scrollingTo: undefined,
    pendingNativeMVCPAdjust: undefined,
    maintainingScrollAtEnd: undefined,
  };
  const scope: Scope = {
    Platform: { OS: "web" },
    requestAnimationFrame: (cb: Cb) => frames.push(cb),
    setTimeout: (cb: Cb) => timeouts.push(cb),
    roundSize: (n: number) => Math.round(n),
    updateOneItemSize: (_c: unknown, id: string, o: { height: number }) => {
      const before = sizes.get(id) ?? 0;
      sizes.set(id, Math.round(o.height));
      state.sizesKnown.set(id, Math.round(o.height));
      return Math.round(o.height) - before;
    },
    updateOtherAxisSizeIfNeeded: () => undefined,
    checkAllSizesKnown: () => true,
    resolveAnchorLock: () => undefined,
    getContentSize: () => 600,
    getId: (_s: unknown, i: number) => ids[i],
    shouldQueueNativeMVCPAdjust: () => false,
    updateAnchorLock: (s: typeof state, a: { anchorId: string }) => {
      s.mvcpAnchorLock = a.anchorId === undefined ? undefined : { id: a.anchorId };
    },
    requestAdjust: (_c: unknown, diff: number) => adjusted.push(diff),
    peek$: () => false,
    absorbNativeClamp: () => 0,
    MVCP_POSITION_EPSILON: 0.1,
    IsNewArchitecture: true,
  };
  return { ids, sizes, state, scope, frames, timeouts, adjusted };
}

describe.each(["react-native.web.mjs", "react-native.web.js"])("the anchor in %s", (file) => {
  // r1 and r2 are measured for the first time: r1 grows by 30, r2 shrinks by 20. r3 is the row the reader had.
  function measureAndAnchor(measures: [string, number][], known: Record<string, number> = { r0: 100, r3: 100, r4: 100, r5: 100 }) {
    const l = list(known);
    const apply = compile<(ctx: unknown, key: string, size: { height: number; width: number }) => unknown>(file, "applyItemSize", l.scope);
    const prepare = compile<(ctx: unknown, dataChanged: boolean) => (() => void) | undefined>(file, "prepareMVCP", l.scope);
    const ctx = { state: l.state };
    for (const [id, h] of measures) apply(ctx, id, { height: h, width: 300 });
    const closure = prepare(ctx, false);
    // what updateItemPositions does with the sizes
    l.ids.forEach((_, i) => {
      l.state.positions[i] = l.ids.slice(0, i).reduce((s, id) => s + (l.sizes.get(id) ?? 0), 0);
    });
    closure?.();
    return { ...l, ctx };
  }

  it("is the first row in view that the reader had, so every size change above it is compensated, the new rows' included", () => {
    const r = measureAndAnchor([
      ["r1", 130],
      ["r2", 80],
    ]);
    // r2 (first in view) is fresh; r3 is the anchor: it moved by +30 -20 = 10
    expect(r.state.mvcpAnchorLock?.id).toBe("r3");
    expect(r.adjusted).toEqual([10]);
  });

  it("keeps a row that measures again before the frame is painted a fresh one", () => {
    const r = measureAndAnchor([
      ["r2", 80],
      ["r2", 115],
    ]);
    expect(r.state.mvcpFreshKeys?.has("r2")).toBe(true);
    expect(r.state.mvcpAnchorLock?.id).toBe("r3");
    expect(r.adjusted).toEqual([15]);
  });

  it("forgets the fresh rows once the frame is painted, so a row that grows later (a picture loading) is an anchor like any other", () => {
    const l = list({ r0: 100, r3: 100, r4: 100, r5: 100 });
    const apply = compile<(ctx: unknown, key: string, size: { height: number; width: number }) => unknown>(file, "applyItemSize", l.scope);
    apply({ state: l.state }, "r2", { height: 80, width: 300 });
    expect(l.state.mvcpFreshKeys?.size).toBe(1);
    l.frames.forEach((f) => f());
    l.timeouts.forEach((f) => f());
    expect(l.state.mvcpFreshKeys).toBeUndefined();
  });

  it("falls back to the first row in view when all of them are fresh, and anchors on it when nothing is", () => {
    const all = measureAndAnchor(
      [
        ["r2", 80],
        ["r3", 120],
        ["r4", 90],
      ],
      { r0: 100, r5: 100 },
    );
    expect(all.state.mvcpAnchorLock?.id).toBe("r2");
    const none = measureAndAnchor([["r1", 130]]);
    expect(none.state.mvcpAnchorLock?.id).toBe("r2");
    expect(none.adjusted).toEqual([30]);
  });
});

describe.each(["react-native.web.mjs", "react-native.web.js"])("sizes in %s", (file) => {
  it("are whole pixels: a fraction in an estimate is a fraction in the correction, which the browser's whole-pixel scroll cannot make", () => {
    const roundSize = compile<(n: number) => number>(file, "roundSize", {});
    expect(roundSize(100.625)).toBe(101);
    expect(roundSize(345.5)).toBe(346);
    expect(roundSize(86)).toBe(86);
  });
});
