import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// The class of bug reported about ten times: the composer standing mid-screen over the thread with no keyboard under it. It cannot stand
// anywhere but the column's last child when it is not placed by a keyboard-driven translateY, so the native chat may not bring that back.
const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const code = (file: string) =>
  read(file)
    .split("\n")
    .filter((line: string) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");

describe("the composer is a child of the chat column, never a view lifted over the thread", () => {
  const native = ["Transcript.tsx", "KeyboardColumn.tsx", "useKeyboardRide.ts"];

  it("imports no keyboard-driven sticky view or dock", () => {
    for (const file of native) {
      expect(code(file), file).not.toMatch(/ComposerDock|KeyboardStickyView|dock-guard|useKeyboardRoom/);
    }
  });

  it("moves nothing by a translateY of the keyboard's height", () => {
    for (const file of native) {
      const src = code(file);
      expect(src, file).not.toMatch(/translateY:[^}]*(?:height|kb)\.get\(\)/);
    }
  });

  it("puts the composer inside KeyboardColumn, after the list, in the flow", () => {
    const src = code("Transcript.tsx");
    const column = src.indexOf("<KeyboardColumn");
    const composer = src.indexOf("{composer}");
    const end = src.indexOf("</KeyboardColumn>");
    expect(column).toBeGreaterThan(0);
    expect(composer).toBeGreaterThan(column);
    expect(end).toBeGreaterThan(composer);
    // the composer's wrappers take part in the layout: no absolute position on them, inline or in the style they name
    expect(src).not.toMatch(/composerDock/);
    const wrappers = src.slice(src.lastIndexOf("<Animated.View", composer), composer);
    expect(wrappers).not.toMatch(/position:\s*["']absolute["']/);
    const padStyle = src.match(/composerPad:\s*\{[^}]*\}/)?.[0] ?? "";
    expect(padStyle).not.toBe("");
    expect(padStyle).not.toMatch(/position:\s*["']absolute["']/);
  });

  it("measures only the composer, never the view whose padding the keyboard animates", () => {
    const src = code("Transcript.tsx");
    const composer = src.indexOf("{composer}");
    const wrappers = src.slice(src.lastIndexOf("<Animated.View", composer), composer);
    const inner = wrappers.indexOf("<View");
    expect(inner, "the composer sits in a plain View of its own").toBeGreaterThan(0);
    // the padded view changes height in every frame of the keyboard: a layout event per frame re-renders the thread
    expect(wrappers.slice(0, inner)).toMatch(/padLift/);
    expect(wrappers.slice(0, inner)).not.toMatch(/onLayout/);
    expect(wrappers.slice(inner)).toMatch(/onLayout/);
    expect(wrappers.slice(inner)).not.toMatch(/padLift|Animated/);
  });

  it("rides the list by the keyboard's room less the pad the composer gives back, in every frame of the motion", () => {
    const src = code("useKeyboardRide.ts");
    // the pad shrinks with the keyboard's progress (useComposerPad), so the ride takes that progress in each frame, and keeps it for the next motion's start
    expect(src.match(/keyboardRoom\(e\.height, offset, e\.progress\)/g)?.length).toBe(2);
    expect(src).toMatch(/keyboardRoom\(last\.get\(\), offset, lastProgress\.get\(\)\)/);
    expect(src.match(/lastProgress\.set\(e\.progress\)/g)?.length).toBe(3);
    expect(src).not.toMatch(/keyboardRoom\([^)]*offset\)/);
  });

  it("leaves the thread's scroll to the keyboard ride while the keyboard moves", () => {
    const src = code("Transcript.tsx");
    const follow = src.slice(src.indexOf("const follow = ("), src.indexOf("// the composer says a send begins"));
    expect(follow).toMatch(/if \(keyboardRiding\.current\) return;/);
  });

  it("lifts the column by padding it, never by transforming it", () => {
    const src = code("KeyboardColumn.tsx");
    expect(src).toMatch(/paddingBottom:\s*Math\.max\(-height\.get\(\), 0\)/);
    expect(src).not.toMatch(/translateY/);
  });

  it("keeps the list at its end at rest, whatever moved it off: every event that can leave it short asks for the rest check, which reads the gap itself", () => {
    const src = code("Transcript.tsx");
    // the level, not an edge: a window that closes, a row that changes size, a scroll that ends short and a composer that changes height all ask for it
    expect(src).toMatch(/restStep\(\{[\s\S]*?pinned: followerState\.pinned\.get\(\) === 1[\s\S]*?gap,/);
    // the reader's scroll up is the pin itself (./end-follow.ts scrollStep), decided on the UI thread in the pin's latch from every scroll event of the list (./useEndFollower.ts)
    expect(code("useEndFollower.ts")).toMatch(
      /const step = scrollLatch\(before, key, \{ y: e\.contentOffset\.y, gap, at: Date\.now\(\), declared: Platform\.OS === "android" \}\)/,
    );
    expect(src).not.toContain("movedUp");
    const close = src.slice(src.indexOf("const closeWindow = () =>"), src.indexOf("const glideIn"));
    expect(close).toMatch(/settleRest\(\)/);
    const moved = src.slice(src.indexOf("const endMoved = ("), src.indexOf("const latched = ("));
    expect(moved).toMatch(/settleRest\(\)/);
    expect(src).toMatch(/if \(gap > 0\.5\) settleRest\(\)/);
    // it takes the list to the end the list itself reports (content less what shows), through the follower's one UI-thread move
    expect(src).toMatch(/follower\.toEnd\(endTarget\(\{ contentLength: state\.contentLength, scrollLength: state\.scrollLength \}\)\);\s*settleRest\(\);/);
  });
});

// Seen 47 px left of the messages at 1280: the web's list wraps its footer in a plain block, where a column's own centring in a flex row or column does nothing.
describe("what waits at the end of the chat stands in the messages' column", () => {
  it("is centred on the web by its margins, which a plain block keeps too", () => {
    const src = code("Transcript.web.tsx");
    const footer = src.slice(src.indexOf("ListFooterComponent={"), src.indexOf("estimatedItemSize="));
    expect(footer).toMatch(/style=\{\[styles\.column, styles\.end, \{ maxWidth: colMax \}\]\}/);
    expect(src).toMatch(/end:\s*\{\s*marginHorizontal:\s*"auto"\s*\}/);
  });
});
