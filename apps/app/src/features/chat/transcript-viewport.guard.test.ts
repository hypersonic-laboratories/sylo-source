import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// A list that opens at its end with every row height known (a task page seen before) is drawn in its first frame. Legend List on the New Architecture knows no viewport until
// the scroll view's layout event comes back to JavaScript (60 to 120 ms on an emulator), makes no row before it, and the sheet stood empty for 3 to 7 recorded frames
// (history-8, Android). The Transcript reads the room its list fills in the commit that mounts it, and mounts the list in the render that follows (before the first paint).
describe("the phone's transcript knows its list's room before the list renders", () => {
  const src = readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
  const hook = readFileSync(new URL("./useListViewport.ts", import.meta.url), "utf8");

  it("hands the list the room it read, never a constant or a kept size", () => {
    expect(src).toMatch(/const viewport = useListViewport\(viewportRef, listKey\);/);
    expect(src).toMatch(/estimatedListSize=\{landsInFirstFrame && startAt === undefined \? viewport\.size : undefined\}/);
    expect(src).not.toMatch(/estimatedListSize=\{\{/);
  });

  it("tells the list whether its scroll view applies the opening offset at layout, from the native module's answer, never a literal", () => {
    expect(src).toMatch(/import \{ offsetAtContentLayout \} from "\.\.\/\.\.\/\.\.\/modules\/sylo-scroll";/);
    expect(src).toMatch(/contentOffsetAtLayout=\{landsInFirstFrame && offsetAtContentLayout && startAt === undefined\}/);
    expect(src).not.toMatch(/contentOffsetAtLayout=\{(true|false)\}/);
  });

  it("reads the box the list fills, the one the list is a child of", () => {
    expect(src).toMatch(/<View\s+ref=\{viewportRef\}\s+style=\{underStyles\.viewport\}\s+onTouchStart=/);
  });

  it("mounts the list of a page that lands in its first frame only once the box is read, and any other list at once", () => {
    expect(src).toMatch(/\{items\.length && \(viewport\.ready \|\| !landsInFirstFrame\) \? \(\s*<RevealTopContext/);
    expect(src).not.toMatch(/\{items\.length \? \(\s*<RevealTopContext/);
  });

  it("reads the size from the committed layout in a layout effect (before paint), once per list", () => {
    expect(hook).toMatch(/useLayoutEffect\(\(\) => \{\s*setRead\(\{ key, size: readListViewport\(ref\.current\) \}\);\s*\}, \[ref, key\]\);/);
    expect(hook).toContain("getBoundingClientRect");
    expect(hook).not.toContain("useEffect(");
    expect(hook).not.toMatch(/Dimensions|useWindowDimensions/);
  });
});
