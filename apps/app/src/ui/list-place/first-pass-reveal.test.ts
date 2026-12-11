/**
 * A list that opens at its end with the viewport known and every row's height known settles its reveal in its first pass, and on a phone whose scroll view honours the content
 * offset it opened with (modules/sylo-scroll, Android) finishes there without scrolling (history-8 and history-9).
 *
 * Legend List's bootstrap reveal (patches/@legendapp__list@3.6.0.patch, `evaluateBootstrapInitialScroll`) settled a reveal only when two passes agreed, the second queued
 * for a later frame, and on Android it always sent the native scroll view a `scrollTo` and waited for its scroll event, so a task page reopened (30 rows, every height a hint)
 * stood empty for 3 to 7 frames. Now the FIRST pass is final when the viewport is known and every size it reads is known: sizes known (a hint, a measure) do not change under the
 * reveal. Any unknown size, or no viewport, keeps the two passes. With `contentOffsetAtLayout` (true only in a binary that has SyloScrollView, which applies the offset the view was
 * created with when its content gets a size, before the first draw) a first pass that is final and whose offset is the one the view was created with finishes as iOS does: no
 * scroll sent, no scroll event awaited. Without it, today's dispatch-and-confirm path. iOS and the web builds are not touched. The function is run here as the patched builds have it,
 * against a stand-in list state.
 */
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this makes, typed here (as ./mvcp-fresh.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const require = (node.getBuiltinModule("node:module") as { createRequire(url: string): { resolve(id: string): string } }).createRequire(import.meta.url);
const dir = require.resolve("@legendapp/list/react-native").replace(/[^/]*$/, "");

type Scope = Record<string, unknown>;

function compile<T>(file: string, name: string, scope: Scope): T {
  const src = fs.readFileSync(`${dir}${file}`, "utf8");
  const from = src.indexOf(`function ${name}(`);
  expect(from, `${name} in ${file}`).toBeGreaterThan(-1);
  const body = src.slice(from, src.indexOf("\n}\n", from) + 3);
  const make = new Function("scope", `with (scope) { ${body}\nreturn ${name}; }`) as (scope: unknown) => T;
  return make(new Proxy(scope, { has: (t, k) => typeof k === "string" && k in t, get: (t, k) => t[k as string] }));
}

/** A list of 6 rows of 100 that opens at its end: the room is 300, the end offset 300 (rows 3..5 in view). */
function list(options: { os: string; scrollLength?: number; seed?: number; known?: boolean; session?: "fresh" | "after-a-pass"; atLayout?: boolean }) {
  const { os, scrollLength = 300, seed = 300, known = true, atLayout } = options;
  const calls: string[] = [];
  const session = {
    passCount: 0,
    mountFrameCount: 0,
    scroll: seed,
    seedContentOffset: seed,
    targetIndexSeed: undefined as number | undefined,
    previousResolvedOffset: undefined as number | undefined,
    visibleIndices: undefined as number[] | undefined,
  };
  if (options.session === "after-a-pass") {
    session.previousResolvedOffset = 300;
    session.visibleIndices = [3, 4, 5];
  }
  session.scroll = 300; // what the reveal last resolved; the scroll view's own mount offset is `seed`
  const ids = ["r0", "r1", "r2", "r3", "r4", "r5"];
  const state = {
    initialScroll: { index: 5, viewPosition: 1 },
    scrollingTo: undefined,
    startBuffered: 0,
    endBuffered: 5,
    scrollLength,
    idCache: ids,
    positions: [0, 100, 200, 300, 400, 500],
    sizes: new Map(ids.map((id) => [id, 100])),
    sizesKnown: new Map(known ? ids.map((id) => [id, 100] as [string, number]) : []),
    props: { data: ids, contentOffsetAtLayout: atLayout },
  };
  const scope: Scope = {
    Platform: { OS: os },
    getBootstrapInitialScrollSession: () => session,
    isOffsetInitialScrollSession: () => false,
    readerHoldsTheList: () => false,
    abortBootstrapRevealIfNeeded: () => false,
    resolveInitialScrollOffset: () => 300,
    checkAllSizesKnown: () => known,
    getBootstrapRevealVisibleIndices: () => [3, 4, 5],
    getItemSize: () => 100,
    getId: (_s: unknown, i: number) => ids[i],
    doVisibleIndicesMatch: (a: number[] | undefined, b: number[]) => !!a && a.length === b.length && a.every((v, i) => v === b[i]),
    DEFAULT_BOOTSTRAP_REVEAL_EPSILON: 1,
    getObservedBootstrapInitialScrollOffset: () => 0,
    queueBootstrapInitialScrollReevaluation: () => calls.push("queue"),
    finishBootstrapInitialScrollWithoutScroll: () => calls.push("finish"),
    clearBootstrapInitialScrollSession: () => calls.push("clear"),
    dispatchInitialScroll: () => calls.push("dispatch"),
  };
  return { calls, ctx: { state }, scope, state };
}

describe.each(["react-native.mjs", "react-native.js"])("the phone's reveal in %s", (file) => {
  const run = (o: Parameters<typeof list>[0]) => {
    const l = list(o);
    compile<(ctx: unknown) => void>(file, "evaluateBootstrapInitialScroll", l.scope)(l.ctx);
    return l.calls;
  };

  it("Android: a list whose scroll view does not apply its opening offset at layout (a list that opens at a place, a binary without the view) keeps the two passes, as before", () => {
    expect(run({ os: "android" })).toEqual(["queue"]);
    expect(run({ os: "android", atLayout: false })).toEqual(["queue"]);
  });

  it("Android with a scroll view that applies its opening offset at layout: the first pass finishes with no scroll sent and no scroll event awaited", () => {
    expect(run({ os: "android", atLayout: true })).toEqual(["finish"]);
  });

  it("Android: finishes only when the offset the view was created with is the one the reveal resolves", () => {
    expect(run({ os: "android", atLayout: true, seed: 0 })).toEqual(["clear", "dispatch"]);
    expect(run({ os: "android", atLayout: true, seed: 299.5 })).toEqual(["finish"]);
  });

  it("Android: a size not known yet waits (nothing is finished or sent), and a later pass keeps the dispatch and confirm path, whatever the view does", () => {
    expect(run({ os: "android", known: false })).toEqual([]);
    expect(run({ os: "android", known: false, atLayout: true })).toEqual([]);
    expect(run({ os: "android", session: "after-a-pass" })).toEqual(["clear", "dispatch"]);
    expect(run({ os: "android", session: "after-a-pass", atLayout: true })).toEqual(["clear", "dispatch"]);
  });

  it("without a viewport it does not settle: the pass is queued again, as before", () => {
    expect(run({ os: "android", scrollLength: 0 })).toEqual(["queue"]);
    expect(run({ os: "android", scrollLength: 0, atLayout: true })).toEqual(["queue"]);
  });

  it("iOS keeps its two passes, and the prop changes nothing there", () => {
    expect(run({ os: "ios" })).toEqual(["queue"]);
    expect(run({ os: "ios", atLayout: true })).toEqual(["queue"]);
  });
});
