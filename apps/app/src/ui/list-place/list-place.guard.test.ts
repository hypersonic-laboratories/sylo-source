/**
 * How every scrolling surface of the app keeps its reading place when the text size, the width or the rotation changes. The behaviour is on devices (the notes
 * of the lane that made it) and in the simulator (./list-sim.test.ts); what a unit test can hold is the wiring round it, and the dependency behaviour it rests on:
 *
 * - every Legend List and every long tab page goes through the place keeper (./usePlaceKeeper.ts), and nothing else holds a place, lets one go or asks a list to
 *   measure its rows again;
 * - nothing re-measures on the VALUE of the text size or the width (1.0 -> 2.0 -> 1.0 read at once is the value it was): it goes through the layout epoch;
 * - the scroll view's native position keeping is never switched on a layout change (it is the transport of Legend List's own correction);
 * - Legend List is 3.6.0 with the patch that holds a place (patches/@legendapp__list@3.6.0.patch).
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as chat/test-compiler.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  statSync(path: string): { isDirectory(): boolean };
};
const SRC = filePathOf(new URL("../../", import.meta.url)).replace(/\/$/, "");
const join = (dir: string, name: string) => `${dir}/${name}`;
const relative = (from: string, to: string) => to.slice(from.length + 1);
const read = (rel: string) => fs.readFileSync(join(SRC, rel), "utf8");
/** Code only: comments that explain what is absent may name it. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function walk(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((name: string) => {
    const path = join(dir, name);
    if (fs.statSync(path).isDirectory()) return name === "node_modules" ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const sources = walk(SRC).map((file) => ({ rel: relative(SRC, file), text: code(fs.readFileSync(file, "utf8")) }));

describe("every Legend List and long page of the app keeps its reading place", () => {
  const raw = sources.filter((file) => /<\w*LegendList\b/.test(file.text));

  it("draws a raw Legend List only where the keeper is called on its ref: the wrapper, and Chat's transcript", () => {
    expect(raw.map((file) => file.rel).sort()).toEqual(["features/chat/Transcript.tsx", "ui/list-place/PlaceList.tsx"]);
    for (const file of raw) expect(file.text, file.rel).toMatch(/usePlaceKeeper\(/);
  });

  it("draws every row again when the window's width changes: the wrapper puts it in the list's extra data (a fold or an unfold left rows at the old width)", () => {
    const wrapper = code(read("ui/list-place/PlaceList.tsx"));
    expect(wrapper).toMatch(/useWindowDimensions\(\)/);
    expect(wrapper).toMatch(/useMemo\(\(\) => \(\{ extra: props\.extraData, width \}\), \[props\.extraData, width\]\)/);
    expect(wrapper).toMatch(/<LegendList \{\.\.\.props\} extraData=\{extraData\}/);
    // the list's extra data is the wrapper's now: no row reads it back as the screen's own
    for (const file of sources.filter((f) => f.rel !== "ui/list-place/PlaceList.tsx")) {
      expect(file.text, file.rel).not.toMatch(/renderItem=\{\(\{[^}]*extraData/);
    }
  });

  it("gives Tasks, Ideas, Mepedia's tab (both lists), the notes sheet and the web's transcript the wrapper", () => {
    for (const file of [
      "features/things/ThingsList.tsx",
      "features/ideas/IdeasScreen.tsx",
      "features/mepedia/noted/NotesSheet.tsx",
      "features/chat/Transcript.web.tsx",
    ]) {
      expect(code(read(file)), file).toContain("<PlaceList");
    }
    expect((code(read("features/mepedia/tab/TabView.tsx")).match(/<PlaceList\b/g) ?? []).length).toBe(2);
  });

  it("draws Settings' long list (the Logins page) with a PlaceList, and nothing under Settings or the Vault with a FlatList or a VirtualizedList", () => {
    // a FlatList mis-estimates a row's place once rows are inserted above ones it has measured (a load in chunks, an Add, an Undo) and then mounts every row
    expect(code(read("features/settings/parts.tsx"))).toContain("<PlaceList");
    const flat = sources.filter((file) => /^features\/(settings|vault)\//.test(file.rel) && /FlatList|VirtualizedList/.test(file.text));
    expect(flat.map((file) => file.rel)).toEqual([]);
  });

  it("writes the web list's padding shorthands as sides in the wrapper, and Settings' long list takes its page gutter through them (the Logins page margins)", () => {
    // Legend List's web build puts both styles on DOM elements, which drop `paddingHorizontal` (./domPadding.ts): nothing but the wrapper hands them over
    const wrapper = code(read("ui/list-place/PlaceList.tsx"));
    expect(wrapper).toMatch(/web \? \{ style: domPadding\(props\.style\), contentContainerStyle: domPadding\(props\.contentContainerStyle\) \} : null/);
    // the page's gutter is the list's content padding, as the short pages' scroll view has it
    const parts = code(read("features/settings/parts.tsx"));
    expect(parts).toMatch(/const contentContainerStyle = \[\s*styles\.content,\s*wide \? styles\.paneContent/);
    expect(parts).toMatch(/content: \{ paddingHorizontal: layout\.gutter\.compact,/);
    expect(parts).toMatch(/paneContent: \{ paddingHorizontal: layout\.gutter\.medium,/);
    const list = parts.slice(parts.indexOf("<PlaceList<unknown>"), parts.indexOf("const pinned"));
    expect(list).toContain("contentContainerStyle={contentContainerStyle}");
  });

  it("has the wrapper and the transcript call the keeper on the list's own ref", () => {
    expect(code(read("ui/list-place/PlaceList.tsx"))).toMatch(/usePlaceKeeper\(inner as/);
    expect(code(read("features/chat/Transcript.tsx"))).toMatch(
      /usePlaceKeeper\(\s*innerRef as unknown as \{ current: PlaceHandle \| null \},\s*forgetHeights,\s*keeperOptions,?\s*\)/,
    );
  });

  it("keeps onContentSizeChange off the web's list: it would reach the page's element and React warns of an unknown event handler", () => {
    const wrapper = code(read("ui/list-place/PlaceList.tsx"));
    // taken out of the props, handed to the list on a device only, and fed from the content's own size on the web
    expect(wrapper).toMatch(/\{\s*ref,\s*onContentSizeChange,\s*keepsEnd = true,\s*keepId,\s*\.\.\.props,?\s*\}/);
    expect(wrapper).toMatch(
      /<LegendList \{\.\.\.props\} extraData=\{extraData\} \{\.\.\.dom\} \{\.\.\.\(web \? null : \{ onContentSizeChange \}\)\} ref=\{setRef\} \/>/,
    );
    expect(wrapper).toMatch(/useWebContentSize\(inner, web \? onContentSizeChange : undefined\)/);
    expect(code(read("ui/list-place/useWebContentSize.ts"))).toMatch(/new ResizeObserver\(/);
  });

  it("draws every tab page that scrolls to the top on a tab press (useScrollTop) with a PlaceScrollView, never a raw ScrollView", () => {
    const pages = sources.filter((file) => /\buseScrollTop\(/.test(file.text) && !file.rel.startsWith("nav/"));
    // the Drive on the desktop shell is a scroll view; the rest are Legend Lists (above)
    expect(pages.map((file) => file.rel).sort()).toEqual([
      "features/feed/FeedScreen.tsx",
      "features/ideas/IdeasScreen.tsx",
      "features/library/LibraryScreen.tsx",
      "features/library/LibraryWide.tsx",
      "features/mepedia/tab/MepediaTab.tsx",
      "features/things/ThingsScreen.tsx",
      "features/today/TodayScreen.tsx",
    ]);
    for (const file of pages) {
      expect(file.text, file.rel).not.toMatch(/<(Animated\.)?ScrollView\b/);
      if (/ScrollViewInstance/.test(file.text)) expect(file.text, file.rel).toMatch(/<PlaceScrollView\b/);
    }
  });
});

describe("only the keeper holds a place", () => {
  it("is the one caller of clearCaches, holdPlace and releasePlace on a list", () => {
    for (const file of sources) {
      // the keeper, and the one put-back of a place kept across a restart (./useKeptScroll.ts: once, when the list first has rows)
      if (file.rel === "ui/list-place/usePlaceKeeper.ts" || file.rel === "ui/list-place/useKeptScroll.ts") continue;
      expect(file.text, file.rel).not.toMatch(/\??\.(clearCaches|holdPlace|releasePlace)\(/);
    }
    const keeper = code(read("ui/list-place/usePlaceKeeper.ts"));
    expect(keeper).toContain('clearCaches?.({ mode: "sizes" })');
    // a hold for a change of the layout (the epoch) says so: the list then keeps the line of the row, not the px into it
    expect(keeper).toMatch(/handle\.holdPlace\(place, \{ relayout: cause === "epoch" \}\)/);
    expect(keeper).toContain("releasePlace()");
  });

  it("re-measures on the layout epoch, never on a sampled value of the width or the text size", () => {
    for (const file of sources) {
      if (file.rel === "ui/layout-epoch.ts") continue;
      if (/useSyncExternalStore/.test(file.text)) expect(file.text, file.rel).not.toMatch(/getFontScale\(|Dimensions\.get\(/);
    }
    const hook = code(read("ui/list-place/usePlaceKeeper.ts"));
    expect(hook).toContain("useLayoutKey()");
    expect(hook).toContain("useScreenFocused()");
    expect(hook).toMatch(/ON_WEB = Platform\.OS === "web"/);
    expect(code(read("ui/useLayoutKey.ts"))).toContain("useLayoutEpoch");
  });

  it("never switches the scroll view's position keeping on a layout change: no prop of it is conditioned on a hold or the layout key", () => {
    for (const file of sources) {
      expect(file.text, file.rel).not.toMatch(/maintainVisibleContentPosition=\{\s*(holding|held|layoutKey|hold)\b/);
      expect(file.text, file.rel).not.toMatch(/maintainVisibleContentPosition=\{[^}]*\?\s*undefined\s*:/);
    }
    expect(sources.filter((file) => file.rel.startsWith("ui/list-place/")).filter((file) => /maintainVisibleContentPosition/.test(file.text))).toEqual([]);
  });

  it("passes Chat's native position keeping through its scroll view untouched", () => {
    const transcript = code(read("features/chat/Transcript.tsx"));
    const scrollView = transcript.slice(transcript.indexOf("const TranscriptScrollView"));
    expect(scrollView).not.toMatch(/maintainVisibleContentPosition/);
    expect(transcript).not.toMatch(/HoldingContext|useHeldPlace|useListPlace/);
    expect(sources.map((file) => file.text).join("\n")).not.toContain("holdingPlace");
  });

  it("reads a list at rest again when its rows change (a new feed in place of the old leaves no stale rest place)", () => {
    const hook = code(read("ui/list-place/usePlaceKeeper.ts"));
    expect(hook).toMatch(
      /case "rows":[\s\S]*?if \(k\.isOpen\(\)\) changed\("rows", false\);\s*else if \(timers\.current\.rest === undefined\) armRest\(REST_QUIET_MS\);/,
    );
  });

  it("scrolls nothing of its own on a Legend List: the lists' relayout path moves them through the list's own held place", () => {
    for (const file of ["ui/list-place/usePlaceKeeper.ts", "ui/list-place/relayout.ts", "ui/list-place/PlaceList.tsx"]) {
      expect(code(read(file)), file).not.toMatch(/scrollTo(Index|Offset|End|Item)?\(|requestAnimationFrame|\.scrollBy\(/);
    }
  });
});

describe("the heights Chat measured ahead follow the same change", () => {
  it("are forgotten by the same hook, as the list is asked to measure again, and not by a render-time mutation", () => {
    const transcript = code(read("features/chat/Transcript.tsx"));
    expect(transcript).toMatch(/const forgetHeights = \(\) => \{\s*forgetRowSizes\(\);\s*forgetMeasured\(\);\s*\};/);
    const held = code(read("features/chat/held-rows.ts"));
    expect(held).not.toMatch(/rowSizesAt|layout-key|useLayoutKey/);
  });

  it("never holds the end: no hold while the thread follows its end (the follower and the pin are the one writer of it), a send's window ends the hold", () => {
    const transcript = code(read("features/chat/Transcript.tsx"));
    // the keeper holds nothing while the pin is on (a reveal that took the list away from the end is read at its row like any list)
    // the thread's end is the follower's: the keeper neither records nor holds it
    expect(transcript).toMatch(/keeperOptions\.current = \{\s*ownsEnd: true,/);
    expect(transcript).toMatch(/const followsEnd = \(\) => followerHeld\(\) && revealedAway\.current === null;/);
    expect(transcript).toMatch(/canHold: \(\) => !sendWin\.current && !keyboardRiding\.current && !followsEnd\(\)/);
    expect(transcript).toMatch(/const openWindow = [\s\S]{0,120}?=> \{\s*placeScrollRequest\(\);/);
    // and nothing of a hold of the end is left to wait for: the follower never skips a follow for a hold
    expect(transcript).not.toMatch(/placeHoldsEnd|followSkipped|heldEnd|following:/);
    const hook = code(read("ui/list-place/usePlaceKeeper.ts"));
    expect(hook).not.toMatch(/following|heldEnd|holdsEnd/);
    expect(code(read("ui/list-place/place-keeper.ts"))).not.toMatch(/following/);
  });
});

describe("the patch that gives Legend List a held place", () => {
  const patch = fs.readFileSync(`${SRC}/../../../patches/@legendapp__list@3.6.0.patch`, "utf8");

  it("holds, releases and reads a place, and no longer lets go of one because a scroll event it caused arrived", () => {
    for (const name of ["holdPlace", "releasePlace", "getPlace", "listenPlace", "applyHeldPlace", "getHeldTarget"]) expect(patch, name).toContain(name);
    // a native scroll event while a place is held: a drag lets go; so does any other scroll away from it (a wheel notch, a key, the scroll bar, TalkBack), and the
    // keeper is told (`taken`) instead of the hold being put back on the next frame; only the list's own write (no move) and the view's clamp re-aim it
    expect(patch).toMatch(/\+\s+if \(state\.isDragging\) releaseHeldPlace\(ctx, "drag"\);/);
    expect(patch).toMatch(
      /\+\s+else if \(scrollDelta > PLACE_TAKEN_SLOP && !state\.pendingNativeMVCPAdjust && !isNativeClamp\(ctx, prevScroll, newScroll\)\) \{\s*\+\s+releaseHeldPlace\(ctx, "taken"\);/,
    );
    // the window's resync judges by position too: a swallowed notch is the person's (M2 of review 4)
    expect(patch).toMatch(/\+\s+resyncHeldPlace\(ctx, ignored == null \? void 0 : ignored\.from\);/);
    expect(patch).toMatch(/\+\s+state\.ignoreScrollFromMVCP = \{ from: state\.scroll - positionDiff \};/);
    expect(patch).toMatch(/\+\s+\} else scheduleHeldPass\(ctx, "scroll"\);/);
    expect(patch).toMatch(/notifyPlaceListeners\(ctx, placeTaken \? "taken" : "scroll"\)/);
    expect(patch).not.toMatch(/^\+.*state\.visibleContentAnchor = void 0;/m);
  });
});

describe("PlaceScrollView's rule for a scroll that is not the hold's own write (review 4, M3)", () => {
  const view = read("ui/list-place/PlaceScrollView.tsx");
  it("asks scrollVerdict about every scroll event, and a `taken` verdict drops the hold and tells the keeper", () => {
    expect(view).toMatch(
      /const seen = scrollVerdict\(\{ held: held\.current !== null, y: g\.y, was, written: written\.current, content: g\.content, view: g\.view \}\);\s*written\.current = seen\.written;\s*if \(seen\.verdict === "taken"\) \{\s*held\.current = null;\s*emit\("taken"\);\s*\} else emit\("scroll"\);/,
    );
  });
  it("records every write of the hold with its offset, and clears them when the hold ends (a drag, an app scroll, a release)", () => {
    expect(view).toMatch(/g\.y = target;\s*written\.current = holdWrote\(written\.current, target\);/);
    expect(view.match(/written\.current = \[\];/g)?.length).toBe(3);
  });
});

describe("the dependency the foundation rests on", () => {
  const require = (node.getBuiltinModule("node:module") as { createRequire(url: string): { resolve(id: string): string } }).createRequire(import.meta.url);
  // Node resolves the web build; the phone's is react-native.js (Metro's `import` condition takes react-native.mjs): both carry the patch
  const dir = require.resolve("@legendapp/list/react-native").replace(/[^/]*$/, "");
  const version = (JSON.parse(fs.readFileSync(`${dir}package.json`, "utf8")) as { version: string }).version;
  describe.each(["react-native.js", "react-native.mjs"])("%s", (file) => {
    const legend = fs.readFileSync(`${dir}${file}`, "utf8");
    const clear = legend.slice(legend.indexOf("const clearCaches = (options) =>"), legend.indexOf("return {\n    clearCaches,"));
    const held = legend.slice(legend.indexOf("// Sylo patch: the held place."), legend.indexOf("function requestAdjust(ctx, positionDiff, source)"));

    it("is Legend List 3.6.0 with our patch (patches/@legendapp__list@3.6.0.patch): 3.7.1 alone blanked Chat read at its end on Android at the largest text size", () => {
      expect(version).toBe("3.6.0");
      expect(clear).toContain("Sylo patch");
      expect(held).toContain("Sylo patch");
    });

    describe("the list reports the moves it makes to keep the reader's place (a shift), run as the patch has them", () => {
      const from = legend.indexOf("var ScrollAdjustHandler = class {");
      const handlerSrc = legend.slice(from, legend.indexOf("\n};\n", from) + 4);
      const notifySrc = legend.slice(legend.indexOf("function notifyPlaceListeners("), legend.indexOf("function releaseHeldPlace("));
      type Heard = [string, number | undefined];
      const make = (breaksScroll: boolean) => {
        const heard: Heard[] = [];
        const order: string[] = [];
        const ctx = {
          state: {
            scrollingTo: undefined as undefined | { animated?: boolean; isInitialScroll?: boolean },
            scroll: 100,
            placeListeners: new Set<(e: string, d?: number) => void>(),
          },
        };
        ctx.state.placeListeners.add((e, d) => {
          heard.push([e, d]);
          order.push(`heard ${e}`);
        });
        const build = new Function(
          "set$",
          "checkFinishedScroll",
          "PlatformAdjustBreaksScroll",
          "clampScrollOffset",
          "calculateOffsetForIndex",
          "calculateOffsetWithOffsetPosition",
          "calculateItemsInView",
          `${notifySrc}\n${handlerSrc}\nreturn ScrollAdjustHandler;`,
        ) as (...a: unknown[]) => new (ctx: unknown) => { requestAdjust(add: number): void; commitPendingAdjust(target?: unknown): void };
        const Handler = build(
          (_c: unknown, key: string) => order.push(`set ${key}`),
          () => {},
          breaksScroll,
          (_c: unknown, o: number) => o,
          () => 0,
          (_c: unknown, o: number) => o,
          () => {},
        );
        return { heard, order, ctx, handler: new Handler(ctx) };
      };
      it("says so, after the spacer that moves the offset is set and with the size of the move, for every adjustment it applies", () => {
        const { heard, order, handler } = make(false);
        handler.requestAdjust(-18);
        handler.requestAdjust(7.5);
        expect(heard).toEqual([
          ["keepshift", -18],
          ["keepshift", 7.5],
        ]);
        expect(order.slice(0, 2)).toEqual(["set scrollAdjust", "heard keepshift"]);
      });
      it("says nothing for an adjustment it parks while an animated scroll runs, and reports what is applied when the scroll has landed", () => {
        const { heard, ctx, handler } = make(true);
        ctx.state.scrollingTo = { animated: true };
        handler.requestAdjust(-18);
        expect(heard).toEqual([]);
        ctx.state.scrollingTo = undefined;
        handler.commitPendingAdjust();
        expect(heard).toEqual([["keepshift", -18]]);
      });
    });

    // the pieces of the patch that end a scroll the app asked for, run as they are in the file with a stand-in list state
    const quiet = legend.slice(
      legend.indexOf("// Sylo patch: a scroll the app asked for cannot outlive"),
      legend.indexOf("// src/core/checkFinishedScroll.ts"),
    );

    it("lets no scroll the app asked for outlive its movement: a quiet deadline, re-armed by every native scroll event, and one that ends it on purpose", () => {
      expect(quiet).toContain("var SCROLL_QUIET_MS");
      expect(legend).toMatch(
        /function cancelScrollCompletionChecks[\s\S]*?scheduledWork\.cancel\("scrollToQuiet"\);\s*\}\s*function settlePendingImperativeScroll/,
      );
      // armed at the end of every scrollTo (a clamp correction cancelled it above), and again by every native scroll event while it is set
      expect(legend).toMatch(/state\.scroll = offset;\s*\}\s*(\/\/[^\n]*\n\s*)?armScrollToQuiet\(ctx\);\s*\}/);
      expect(legend).toMatch(/if \(state\.scrollingTo\) \{\s*armScrollToQuiet\(ctx\);\s*checkFinishedScroll\(ctx\);/);
      // the handle the keeper drives
      expect(legend).toMatch(/const supersedeScroll = \(\) => supersedeScrollTo\(ctx\);/);
      expect(legend).toMatch(/releasePlace,\s*supersedeScroll,/);
    });

    describe("the quiet deadline and the supersede, run", () => {
      type Target = { isInitialScroll?: boolean };
      type Ctx = {
        state: { scrollingTo: Target | undefined; isDragging?: boolean; scheduledWork: { timeout(cb: () => void, delay: number, key: string): void } };
      };
      const make = () => {
        const timers = new Map<string, { cb: () => void; delay: number }>();
        const finished: Target[] = [];
        const ctx: Ctx = {
          state: {
            scrollingTo: undefined,
            scheduledWork: {
              timeout: (cb, delay, key) => {
                timers.set(key, { cb, delay });
              },
            },
          },
        };
        const finishScrollTo = (c: Ctx) => {
          finished.push(c.state.scrollingTo as Target);
          c.state.scrollingTo = undefined;
        };
        const run = new Function("finishScrollTo", `${quiet}\nreturn { armScrollToQuiet, supersedeScrollTo, SCROLL_QUIET_MS };`) as (
          f: typeof finishScrollTo,
        ) => {
          armScrollToQuiet(ctx: Ctx): void;
          supersedeScrollTo(ctx: Ctx): void;
          SCROLL_QUIET_MS: number;
        };
        return { ctx, timers, finished, ...run(finishScrollTo) };
      };

      it("finishes a scroll that was not moving when the deadline came, and only the one it was armed for", () => {
        const w = make();
        const first: Target = {};
        w.ctx.state.scrollingTo = first;
        w.armScrollToQuiet(w.ctx);
        expect(w.timers.get("scrollToQuiet")?.delay).toBe(w.SCROLL_QUIET_MS);
        // a newer scroll replaced it before the deadline: the deadline of the old one does nothing
        const second: Target = {};
        w.ctx.state.scrollingTo = second;
        w.timers.get("scrollToQuiet")?.cb();
        expect(w.finished).toEqual([]);
        w.armScrollToQuiet(w.ctx);
        w.timers.get("scrollToQuiet")?.cb();
        expect(w.finished).toEqual([second]);
      });

      it("does not finish a scroll under a finger that holds still", () => {
        const w = make();
        const target: Target = {};
        w.ctx.state.scrollingTo = target;
        w.ctx.state.isDragging = true;
        w.armScrollToQuiet(w.ctx);
        w.timers.get("scrollToQuiet")?.cb();
        expect(w.finished).toEqual([]);
        w.ctx.state.isDragging = false;
        w.armScrollToQuiet(w.ctx);
        w.timers.get("scrollToQuiet")?.cb();
        expect(w.finished).toEqual([target]);
      });

      it("never arms for the initial scroll or for none", () => {
        const w = make();
        w.armScrollToQuiet(w.ctx);
        w.ctx.state.scrollingTo = { isInitialScroll: true };
        w.armScrollToQuiet(w.ctx);
        expect(w.timers.size).toBe(0);
      });

      it("ends a scroll in flight on purpose, but not the initial one", () => {
        const w = make();
        w.ctx.state.scrollingTo = { isInitialScroll: true };
        w.supersedeScrollTo(w.ctx);
        expect(w.finished).toEqual([]);
        const plain: Target = {};
        w.ctx.state.scrollingTo = plain;
        w.supersedeScrollTo(w.ctx);
        expect(w.finished).toEqual([plain]);
        w.supersedeScrollTo(w.ctx);
        expect(w.finished).toEqual([plain]);
      });
    });

    it("asks to measure its rows again without reading a place: the sizes are forgotten and kept as estimates, the total is not zeroed", () => {
      expect(clear).toContain("state.sizesKnown.clear();");
      expect(clear).toContain("invalidateContainerFixedItemSizes(state);");
      const sizesMode = clear.slice(0, clear.indexOf('if (mode === "full")'));
      expect(sizesMode).not.toContain("state.sizes.clear()");
      expect(sizesMode).not.toContain('set$(ctx, "totalSize", 0)');
      // the caller holds the place first; clearing reads nothing
      expect(sizesMode).not.toContain("visibleContentAnchor");
      expect(sizesMode).not.toContain("findVisibleItemIndex");
      expect(clear).toContain('doMVCP: mode === "sizes"');
      expect(legend).not.toContain("visibleContentAnchor");
    });

    it("reads a place (the end, or the row at the top and how far into it, the header and padding not counted) and holds it as an absolute position", () => {
      expect(held).toContain("function getPlaceSample(ctx)");
      expect(held).toContain("into: viewportStart - state.positions[index]");
      expect(held).toContain("before: index > 0");
      expect(held).toContain("function getHeldTarget(ctx, place)");
      expect(held).toContain("top + into + getStartOffsetAdjustment(ctx)");
      expect(held).toContain('if (place.kind === "end") return maxScroll;');
      // the clamp is absorbed first, so the scroll we hold is the one native has; the target is absolute, never a difference from a remembered scroll
      expect(held).toMatch(/absorbNativeClamp\(ctx\);\s*const target = getHeldTarget\(ctx, place\);/);
      expect(held).toContain("const diff = target - state.scroll;");
      expect(held).toContain("if (Math.abs(diff) > Math.max(0.5, NATIVE_LAYOUT_MEASUREMENT_EPSILON)) requestAdjust(ctx, diff, source);");
      // a keeper that went away does not leave a place held for good
      expect(held).toContain("Date.now() - (state.heldPlaceAt || 0) > PLACE_HOLD_MAX_MS");
    });

    it("keeps the reader's line in a row through a change of the layout: the row's height goes with the place, and the share is worked out once, when it is measured again", () => {
      expect(held).toContain("size: rowSizeNow(state, getId(state, index)),");
      expect(held).toContain("let into = heldInto(ctx, place);");
      // only a hold for a change of the layout sets it, and it ends with the hold (a person's drag, a scroll asked for, the keeper's release, a full clear)
      expect(legend).toMatch(/const holdPlace = \(place, options\) => \{[\s\S]*?if \(options && options\.relayout\) \{\s*state\.heldScale = /);
      expect(legend).toMatch(/state\.heldPlace = void 0;\s*state\.heldScale = void 0;\s*if \(placeProbeOn\(\)\)/);
      expect(legend).toMatch(/if \(mode === "full"\) \{\s*state\.heldPlace = void 0;\s*state\.heldScale = void 0;/);
    });

    describe("the line of a row, run as the patch has it", () => {
      type Scale = { key: string; from: number; factor: number | undefined };
      type Ctx = { state: { heldScale: Scale | undefined; sizesKnown: Map<string, number>; sizes: Map<string, number> } };
      const fns = legend.slice(legend.indexOf("function rowSizeNow(state, key)"), legend.indexOf("function getPlaceSample(ctx)"));
      const { heldInto, rowSizeNow } = new Function(`${fns}\nreturn { heldInto, rowSizeNow };`)() as {
        heldInto(ctx: Ctx, place: { key: string; into: number }): number;
        rowSizeNow(state: Ctx["state"], key: string): number | undefined;
      };
      const ctx = (scale: Scale | undefined, known: [string, number][] = []): Ctx => ({
        state: { heldScale: scale, sizesKnown: new Map(known), sizes: new Map() },
      });

      it("is the px it was until the row is measured again, then the same share of it, and stays that share as the row grows by a streamed word", () => {
        const c = ctx({ key: "reply", from: 590, factor: undefined });
        expect(heldInto(c, { key: "reply", into: 559 })).toBe(559);
        c.state.sizesKnown.set("reply", 1180);
        expect(heldInto(c, { key: "reply", into: 559 })).toBe(1118);
        // the reply grows by a line afterwards: not a change of layout, the place does not creep with it
        c.state.sizesKnown.set("reply", 1250);
        expect(heldInto(c, { key: "reply", into: 559 })).toBe(1118);
      });

      it("is the px it was for a hold that is no change of the layout, for another row, and for a row that has no height", () => {
        expect(heldInto(ctx(undefined, [["reply", 1180]]), { key: "reply", into: 559 })).toBe(559);
        expect(heldInto(ctx({ key: "other", from: 590, factor: undefined }, [["reply", 1180]]), { key: "reply", into: 559 })).toBe(559);
        expect(heldInto(ctx({ key: "reply", from: 0, factor: undefined }, [["reply", 1180]]), { key: "reply", into: 559 })).toBe(559);
      });

      it("reads a row's height as measured at this layout first, then what it last measured", () => {
        const c = ctx(undefined, [["a", 10]]);
        c.state.sizes.set("a", 99);
        c.state.sizes.set("b", 20);
        expect(rowSizeNow(c.state, "a")).toBe(10);
        expect(rowSizeNow(c.state, "b")).toBe(20);
        expect(rowSizeNow(c.state, "c")).toBeUndefined();
      });
    });

    it("puts the place back on every pass of any cause: row sizes, a viewport, a header, a padding, a native scroll event, the data", () => {
      expect(legend).toMatch(/const heldPlace = state\.heldPlace;\s*const shouldMVCP = !!heldPlace \|\| \(dataChanged \? mvcpData : mvcpScroll\);/);
      expect(legend).toMatch(
        /if \(heldPlace && scrollTarget === void 0 && !isWeb\) \{\s*return \(\) => applyHeldPlace\(ctx, "held", dataChanged \? "data" : "calc"\);/,
      );
      expect(legend).toContain('scheduleHeldPass(ctx, "rows");');
      expect(legend).toContain('scheduleHeldPass(ctx, "padding");');
      expect(legend).toContain('applyHeldPlace(ctx, "held", "header");');
      expect(legend).toContain('applyHeldPlace(ctx, "held", "viewport");');
      expect(legend).toContain('else scheduleHeldPass(ctx, "scroll");');
      expect(legend).toContain("const preferCachedSize = !!state.heldPlace ||");
      // one pass a frame
      expect(held).toContain('state.scheduledWork.frame(() => applyHeldPlace(ctx, "held", cause), "heldPlace");');
    });

    it("lets go only when a person drags, a scroll is asked for, or the keeper says so", () => {
      expect(legend).toMatch(/if \(!isInitialScroll\) \{\s*releaseHeldPlace\(ctx, "scrollTo"\);/);
      expect(legend).toMatch(/state\.isDragging = true;\s*releaseHeldPlace\(ctx, "drag"\);/);
      expect(legend).toContain('const releasePlace = () => releaseHeldPlace(ctx, "release");');
      // a native scroll event the relayout itself caused is not a reason to let go
      expect(legend).not.toMatch(/isUserScrollEvent\) \{[^}]*heldPlace = void 0/);
    });

    it("tells the keeper what happens to it: a viewport, a header, a padding, row sizes, and the person's and the app's scrolls", () => {
      for (const cause of ["viewport", "header", "padding", "rows", "scrollrequest", "dragbegin", "dragend", "momentum"]) {
        expect(legend, cause).toContain(`notifyPlaceListeners(ctx, "${cause}")`);
      }
      // a native scroll is `scroll`, and `taken` when it let go of the hold it found (a wheel notch, a key, the scroll bar)
      expect(legend).toContain('notifyPlaceListeners(ctx, placeTaken ? "taken" : "scroll")');
      expect(legend).toContain("listenPlace,");
      expect(legend).toContain("getPlace,");
      expect(legend).toContain("holdPlace,");
    });

    describe("a scroll that is not the hold's own write", () => {
      const clampSlice = legend.slice(legend.indexOf("var PLACE_TAKEN_SLOP"), legend.indexOf("// Sylo patch: how tall a row is"));
      const run = new Function("getContentSize", "getContentInsetEnd", `${clampSlice}\nreturn { isNativeClamp, PLACE_TAKEN_SLOP };`) as (
        size: (ctx: unknown) => number,
        inset: (ctx: unknown) => number,
      ) => { isNativeClamp(ctx: unknown, prev: number, next: number): boolean; PLACE_TAKEN_SLOP: number };
      const list = (content: number, view: number) => ({ state: { scrollLength: view }, content });
      const helpers = run(
        (ctx) => (ctx as { content: number }).content,
        () => 0,
      );

      it("is a move of more than a point; the view's own clamp (the content became shorter than the offset) is not one", () => {
        expect(helpers.PLACE_TAKEN_SLOP).toBe(1);
        // a wheel notch up from the end of 1000 pt of content in a 400 pt view
        expect(helpers.isNativeClamp(list(1000, 400), 600, 344)).toBe(false);
        // a text size that shortened the content to 900 while the offset was 600: the view clamps it to 500
        expect(helpers.isNativeClamp(list(900, 400), 600, 500)).toBe(true);
        // a move toward the end is never a clamp
        expect(helpers.isNativeClamp(list(1000, 400), 300, 556)).toBe(false);
      });
      describe("the window's resync (M2): a notch swallowed inside the hold's ignore window is the person's, not to be put back over", () => {
        const resyncSlice = legend.slice(legend.indexOf("function resyncHeldPlace"), legend.indexOf("// Sylo patch: how tall a row is"));
        const resync = new Function(
          "getContentSize",
          "getContentInsetEnd",
          "scheduleHeldPass",
          "releaseHeldPlace",
          "notifyPlaceListeners",
          `${clampSlice}\n${resyncSlice}\nreturn resyncHeldPlace;`,
        ) as (
          size: (ctx: unknown) => number,
          inset: (ctx: unknown) => number,
          pass: (ctx: unknown, why: string) => void,
          release: (ctx: unknown, why: string) => void,
          notify: (ctx: unknown, cause: string) => void,
        ) => (ctx: unknown, from: number | undefined) => string;
        const drive = (o: { expected: number; native: number; from?: number; content?: number; view?: number }) => {
          const calls: string[] = [];
          const ctx = {
            state: { scroll: o.expected, lastNativeScroll: o.native, scrollLength: o.view ?? 800, heldPlace: { kind: "row" } },
            content: o.content ?? 20000,
          };
          const fn = resync(
            (c) => (c as { content: number }).content,
            () => 0,
            (_c, why) => calls.push(`pass:${why}`),
            (_c, why) => calls.push(`release:${why}`),
            (_c, cause) => calls.push(`notify:${cause}`),
          );
          const verdict = fn(ctx, o.from);
          return { verdict, calls, scroll: ctx.state.scroll };
        };

        it("releases with `taken` when the real offset is neither where the correction put it nor where the list stood: the notch is the person's", () => {
          // the hold moved the list from 5000 to 5300 and a notch of -100 landed inside the window: the last native offset is 4900
          const r = drive({ expected: 5300, native: 4900, from: 5000 });
          expect(r.verdict).toBe("taken");
          expect(r.calls).toEqual(["release:taken", "notify:taken"]);
          // the list's own belief is the real offset from then on
          expect(r.scroll).toBe(4900);
        });
        it("goes on holding when the list is where the correction put it", () => {
          const r = drive({ expected: 5300, native: 5300.4, from: 5000 });
          expect(r.verdict).toBe("resync");
          expect(r.calls).toEqual(["pass:resync"]);
        });
        it("goes on holding when the correction has not been seen to land (the last event is the offset before it): the hold puts the place back", () => {
          const r = drive({ expected: 5300, native: 5000.5, from: 5000 });
          expect(r.verdict).toBe("resync");
          expect(r.calls).toEqual(["pass:resync"]);
        });
        it("is not fooled by the view's own clamp (the content became shorter than the offset)", () => {
          // text size: content 5000 in a 800 view, expected 5300 was past the new end 4200: the view clamped to 4200
          const r = drive({ expected: 5300, native: 4200, from: 5000, content: 5000 });
          expect(r.verdict).toBe("resync");
        });
        it("a move the other way (down) is taken the same way", () => {
          expect(drive({ expected: 5300, native: 5600, from: 5000 }).verdict).toBe("taken");
        });
      });
    });

    it("moves the rows by a changed header on every platform when nothing is held (3.7.1 did it on the web only)", () => {
      const header = legend.slice(legend.indexOf("function shouldAdjustForHeaderSizeChange"), legend.indexOf("function setFooterSize"));
      expect(header).not.toContain('Platform.OS === "web"');
      expect(header).toContain("props.maintainVisibleContentPosition.size");
      expect(header).toContain("requestAdjust(ctx, headerMove)");
    });

    it("counts the scroll view's own clamp as part of a shrink, so a list read near its end is moved once by it, not by the clamp and by the correction", () => {
      // measured from the offset the view stands at (the last one it reported), not from the list's own scroll, which can already be the shorter end (history-3)
      expect(legend).toContain("const at = state.lastNativeScroll !== void 0 ? Math.max(state.scroll, state.lastNativeScroll) : state.scroll;");
      expect(legend).toContain("const clamp = Math.min(0, max - at);");
      expect(legend).toMatch(/if \(Platform\.OS !== "android"\) return 0;/);
      expect(legend).toMatch(/positionDiff < 0 && state\.props\.maintainVisibleContentPosition\.size\) \{\s*const clamp = absorbNativeClamp\(ctx\);/);
      expect(legend).toContain("nativeAdjust = Math.min(0, positionDiff - clamp);");
      expect(legend).toContain("const headerClamp = headerShift < 0 ? absorbNativeClamp(ctx) : 0;");
    });

    it("puts the total back to the list's own after a top padding shrinks, instead of taking the padding off whatever it is by then (Chat read at its end came back 224 pt short)", () => {
      const pad = legend.slice(legend.indexOf("function setPaddingTop"), legend.indexOf("function useThrottleDebounce"));
      expect(pad).toContain('set$(ctx, "totalSize", (_b = (_a3 = state.pendingTotalSize) != null ? _a3 : state.totalSize) != null ? _b : 0);');
      expect(pad).not.toContain("prevTotalSize - prevStylePaddingTop");
    });

    it("keeps the scroll view's native position keeping on whatever the app passes (the transport of that correction)", () => {
      expect(legend).toContain("maintainVisibleContentPosition.size || maintainVisibleContentPosition.data ? { minIndexForVisible: 0 } : void 0");
      expect(legend).toMatch(/return \{ data: false, size: true \};/);
    });
  });
  // The web runs react-native.web.mjs (Metro's `import` condition) or .js: a row under a `display: none` ancestor (a screen a push hides, a collapsed panel) has no
  // box and reads 0 x 0, and that is not its size.
  describe.each(["react-native.web.js", "react-native.web.mjs"])("%s", (file) => {
    const web = fs.readFileSync(`${dir}${file}`, "utf8");
    const measure = web.slice(web.indexOf("function measureContainersInLayoutEffect("), web.indexOf("ContainerLayoutCoordinator.tsx"));

    it("never takes the box of an element that is not rendered as a row's size", () => {
      expect(web).toMatch(
        /function isElementRendered\(element\) \{\s*return typeof element\.getClientRects !== "function" \|\| element\.getClientRects\(\)\.length > 0;\s*\}/,
      );
      expect(measure).toMatch(/if \(itemKey !== void 0 && element && isElementRendered\(element\)\) \{\s*const rect = element\.getBoundingClientRect\(\);/);
      expect(web).toMatch(/if \(rect && isElementRendered\(element\)\) \{\s*layout = \{ height: rect\.height, width: rect\.width \};/);
    });
  });
});
