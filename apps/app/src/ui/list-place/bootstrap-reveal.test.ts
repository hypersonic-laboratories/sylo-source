/**
 * How Legend List's web builds open a list at a place (patches/@legendapp__list@3.6.0.patch, react-native.web.js / .mjs): the reveal that holds the rows hidden until the list stands where it
 * opens. Two things made a thread come back from another one with nothing on it for 7 frames and more (rig scenario S14, 1280 and 390):
 *  - the reveal waits for every row of the window it will show to be measured, and read that window one top padding too far down the content (the offset it resolves is a place in the scroll
 *    view, the rows' positions are places in the content), so it named a row below the drawn range, which is never drawn, so never measured: it waited for its 8-frame watchdog;
 *  - when it did scroll, it finished a frame (and a scroll event) later, though the browser had taken the offset in the call.
 * The functions are run here as the patch has them, against a stand-in list state.
 */
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this makes, typed here (as ./mvcp-fresh.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const require = (node.getBuiltinModule("node:module") as { createRequire(url: string): { resolve(id: string): string } }).createRequire(import.meta.url);
const dir = require.resolve("@legendapp/list/react-native").replace(/[^/]*$/, "");

type Scope = Record<string, unknown>;

/** The source of one top-level function of a build, compiled against `scope` (its helpers are stand-ins). */
function compile<T>(file: string, name: string, scope: Scope): T {
  const src = fs.readFileSync(`${dir}${file}`, "utf8");
  const from = src.indexOf(`function ${name}(`);
  expect(from, `${name} in ${file}`).toBeGreaterThan(-1);
  const body = src.slice(from, src.indexOf("\n}\n", from) + 3);
  const make = new Function("scope", `with (scope) { ${body}\nreturn ${name}; }`) as (scope: unknown) => T;
  return make(new Proxy(scope, { has: (t, k) => typeof k === "string" && k in t, get: (t, k) => t[k as string] }));
}

const BUILDS = ["react-native.web.mjs", "react-native.web.js"] as const;
/** The room the list keeps over its first row (stylePaddingTop + header): the offsets Legend resolves include it, the rows' positions do not. */
const PADDING = 102;
const RESOLVED = 3294;

type Landing = { observed: number | undefined; target: number; animated?: boolean; os?: string };

function landing({ observed, target, animated = false, os = "web" }: Landing) {
  const finished: unknown[] = [];
  const scrollingTo = { isInitialScroll: true, animated, targetOffset: target, offset: target, waitForInitialScrollCompletionFrame: true };
  const state = {
    scrollingTo,
    scroll: 0,
    scrollPending: 0,
    refScroller: { current: observed === undefined ? null : { getCurrentScrollOffset: () => observed } },
  };
  const scope: Scope = { Platform: { OS: os }, finishScrollTo: () => finished.push({ wait: scrollingTo.waitForInitialScrollCompletionFrame }) };
  return { state, scrollingTo, finished, scope };
}

describe.each(BUILDS)("the web reveal of a list that opens at a place (%s)", (file) => {
  it("reads the window it waits for in the rows' own space, one top padding up from the offset it resolves", () => {
    const seen: number[] = [];
    const state = {
      initialScroll: { index: 53 },
      initialScrollSession: { kind: "bootstrap" },
      scrollingTo: undefined,
      scrollLength: 800,
      startBuffered: 52,
      endBuffered: 66,
      positions: [] as number[],
      idCache: [] as string[],
      sizes: new Map<string, number>(),
      sizesKnown: new Map<string, boolean>(),
      props: { data: new Array(120).fill(0) },
    };
    const bootstrap = {
      passCount: 0,
      mountFrameCount: 0,
      scroll: RESOLVED,
      previousResolvedOffset: undefined as number | undefined,
      visibleIndices: undefined,
      targetIndexSeed: 53,
    };
    const scope: Scope = {
      getBootstrapInitialScrollSession: () => bootstrap,
      isOffsetInitialScrollSession: () => false,
      abortBootstrapRevealIfNeeded: () => false,
      resolveInitialScrollOffset: () => RESOLVED,
      getStartOffsetAdjustment: () => PADDING,
      checkAllSizesKnown: () => true,
      getBootstrapRevealVisibleIndices: (o: { offset: number }) => {
        seen.push(o.offset);
        return [];
      },
      getId: () => "id",
      getItemSize: () => 100,
      queueBootstrapInitialScrollReevaluation: () => undefined,
      doVisibleIndicesMatch: () => true,
      clearBootstrapInitialScrollSession: () => undefined,
      dispatchInitialScroll: () => undefined,
      finishLandedInitialScroll: () => undefined,
      DEFAULT_BOOTSTRAP_REVEAL_EPSILON: 1,
      Platform: { OS: "web" },
    };
    compile<(ctx: unknown) => void>(file, "evaluateBootstrapInitialScroll", scope)({ state });
    expect(seen).toEqual([RESOLVED - PADDING]);
  });

  it("finishes in the turn it scrolled in, when the view took the offset, and not before the completion frame otherwise", () => {
    const order: string[] = [];
    const state = {
      initialScroll: { index: 53 },
      initialScrollSession: { kind: "bootstrap" },
      scrollingTo: undefined,
      scrollLength: 800,
      startBuffered: 0,
      endBuffered: 5,
      positions: [0],
      idCache: ["a"],
      sizes: new Map(),
      sizesKnown: new Map([["a", true]]),
      props: { data: ["a"] },
    };
    const bootstrap = { passCount: 0, mountFrameCount: 0, scroll: RESOLVED, previousResolvedOffset: RESOLVED, visibleIndices: [0], targetIndexSeed: 0 };
    const scope: Scope = {
      getBootstrapInitialScrollSession: () => bootstrap,
      isOffsetInitialScrollSession: () => false,
      abortBootstrapRevealIfNeeded: () => false,
      resolveInitialScrollOffset: () => RESOLVED,
      getStartOffsetAdjustment: () => 0,
      checkAllSizesKnown: () => true,
      getBootstrapRevealVisibleIndices: () => [0],
      getId: () => "a",
      getItemSize: () => 100,
      queueBootstrapInitialScrollReevaluation: () => order.push("again"),
      doVisibleIndicesMatch: () => true,
      clearBootstrapInitialScrollSession: () => order.push("clear"),
      dispatchInitialScroll: () => order.push("dispatch"),
      finishLandedInitialScroll: () => order.push("finish"),
      DEFAULT_BOOTSTRAP_REVEAL_EPSILON: 1,
      Platform: { OS: "web" },
    };
    compile<(ctx: unknown) => void>(file, "evaluateBootstrapInitialScroll", scope)({ state });
    expect(order).toEqual(["clear", "dispatch", "finish"]);
  });

  it("takes the second look that settles the reveal in the same turn, once, and keeps the frame wait for a look that does not settle either", () => {
    const calls: string[] = [];
    const run = (os: string, lookingAgain: boolean) => {
      calls.length = 0;
      const state = {
        initialScroll: { index: 53 },
        initialScrollSession: { kind: "bootstrap" },
        scrollingTo: undefined,
        scrollLength: 800,
        startBuffered: 0,
        endBuffered: 5,
        positions: [0],
        idCache: ["a"],
        sizes: new Map(),
        sizesKnown: new Map([["a", true]]),
        props: { data: ["a"] },
        triggerCalculateItemsInView: (p: unknown) => calls.push(`trigger ${JSON.stringify(p)}`),
      };
      const bootstrap = {
        passCount: 0,
        mountFrameCount: 0,
        scroll: RESOLVED,
        previousResolvedOffset: RESOLVED,
        visibleIndices: [0, 1],
        targetIndexSeed: 0,
        lookingAgain,
      };
      const scope: Scope = {
        getBootstrapInitialScrollSession: () => bootstrap,
        isOffsetInitialScrollSession: () => false,
        abortBootstrapRevealIfNeeded: () => false,
        resolveInitialScrollOffset: () => RESOLVED,
        getStartOffsetAdjustment: () => 0,
        checkAllSizesKnown: () => true,
        getBootstrapRevealVisibleIndices: () => [0],
        getId: () => "a",
        getItemSize: () => 100,
        queueBootstrapInitialScrollReevaluation: () => calls.push("next frame"),
        // the rows in view are not the ones the last look saw: the reveal has not settled
        doVisibleIndicesMatch: () => false,
        clearBootstrapInitialScrollSession: () => calls.push("clear"),
        dispatchInitialScroll: () => calls.push("dispatch"),
        finishLandedInitialScroll: () => calls.push("finish"),
        DEFAULT_BOOTSTRAP_REVEAL_EPSILON: 1,
        Platform: { OS: os },
      };
      compile<(ctx: unknown) => void>(file, "evaluateBootstrapInitialScroll", scope)({ state });
      return [...calls];
    };
    expect(run("web", false)).toEqual(['trigger {"forceFullItemPositions":true}']);
    expect(run("web", true)).toEqual(["next frame"]);
    expect(run("android", false)).toEqual(["next frame"]);
  });

  it("takes the offset as landed only when the view reads it back as asked", () => {
    const run = (l: Landing) => {
      const world = landing(l);
      compile<(ctx: unknown) => void>(file, "finishLandedInitialScroll", world.scope)({ state: world.state });
      return world;
    };
    const landed = run({ observed: 3294, target: 3294 });
    expect(landed.finished).toEqual([{ wait: false }]);
    expect(landed.state.scroll).toBe(3294);
    expect(landed.state.scrollPending).toBe(3294);
    // a content not tall enough yet clamped the offset: the completion frame is still waited for
    expect(run({ observed: 1200, target: 3294 }).finished).toEqual([]);
    expect(run({ observed: undefined, target: 3294 }).finished).toEqual([]);
    expect(run({ observed: 3294, target: 3294, animated: true }).finished).toEqual([]);
    expect(run({ observed: 3294, target: 3294, os: "android" }).finished).toEqual([]);
  });
});
