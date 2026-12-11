import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// A chat that opens on its kept rows must show them where they will stay, in the first frame they are drawn: the list is given the room it will have
// (the window's size, the composer's real height, the header's own first foot) before it is laid out, instead of finding each out a frame later and
// moving every row by the difference. Measured in a browser, 1280 and 390 wide: the last message's position changed 0 times from its first visible frame.
describe("the web transcript's first frame", () => {
  const src = readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");

  it("reads the composer's real height before the first paint, not a frame after the rows are drawn", () => {
    expect(src).toMatch(
      /useLayoutEffect\(\(\) => \{\s*const h = \(composerRef\.current as unknown as HTMLElement \| null\)\?\.getBoundingClientRect\(\)\.height;/,
    );
    expect(src).toMatch(/if \(h && Math\.abs\(h - composerH\) > 0\.5\) setComposerH\(h\);/);
  });

  it("mounts its list only once that height is read, so the list's first scroll to the end is made for the room it keeps", () => {
    // Mounted with the guess (72) and re-aimed a frame later when the real height came, a list that fits its window waited for the fallback of each aim (100 ms, twice):
    // a task page that was over showed nothing for 100 to 230 ms (history-7, web, 1280 and 390)
    expect(src).toMatch(/const \[dockMeasured, setDockMeasured\] = useState\(false\);/);
    expect(src).toMatch(/const hasList = items\.length > 0 && dockMeasured;/);
    expect(src).toMatch(/setComposerH\(h\);\s*setDockMeasured\(true\);/);
    expect(src).toMatch(/\{hasList \? \(\s*<RevealTopContext/);
    expect(src).not.toMatch(/\{items\.length \? \(\s*<RevealTopContext/);
  });

  it("hands the list its size up front, so its first render draws its rows", () => {
    expect(src).toMatch(/estimatedListSize=\{\{ height: dims\.height, width: Math\.min\(dims\.width, colMax \?\? dims\.width\) \}\}/);
  });

  it("is shown when its list says its rows are painted (onReady), not at the first viewable rows that come before", () => {
    expect(src).toMatch(/onReady=\{\(\) => setListShown\(true\)\}/);
    // viewability reports the visible ids and nothing else
    const viewable = src.slice(src.indexOf("onViewableItemsChanged="), src.indexOf("onReady="));
    expect(viewable).toContain("onVisibleIdsChange?.(");
    expect(viewable).not.toContain("setListShown");
    // a list that never says ready is shown after the same cap native uses
    expect(src).toContain('import { PLACING_MAX_MS } from "./place-watch";');
    expect(src).toMatch(/setTimeout\(\(\) => setListShown\(true\), PLACING_MAX_MS\)/);
  });

  it("has no placeholder (Remote's wait is one layer in its layout), and tells its caller once the rows are on screen with nothing drawn over them", () => {
    expect(src).not.toContain("placeholder");
    expect(src).toMatch(/useEmptyLeaving\(items\.length > 0, listShown, empty !== undefined\)/);
    expect(src).toMatch(/useDrawn\(isDrawn \|\| \(items\.length > 0 && listShown && empty === undefined\), listKey, onDrawn\)/);
    // the empty state's wash holds only when an empty state was drawn before the rows
    expect(src).toMatch(/!items\.length \|\| \(leaving && washed\)/);
  });
});
