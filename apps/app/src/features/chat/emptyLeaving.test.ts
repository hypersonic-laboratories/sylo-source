import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { type LeavingState, leavingStart, leavingStep } from "./leaving-step";

// the renders a caller goes through: [hasItems, listShown, emptyDefined] each
type Render = readonly [boolean, boolean, boolean];

function walk(renders: readonly Render[]): LeavingState[] {
  const [first, ...rest] = renders;
  if (!first) return [];
  const states = [leavingStart(first[0], first[2])];
  // the first render also takes its step, as the hook's does
  states[0] = leavingStep(states[0] as LeavingState, first[0], first[1], first[2]);
  for (const [items, shown, empty] of rest) states.push(leavingStep(states.at(-1) as LeavingState, items, shown, empty));
  return states;
}
const phases = (states: readonly LeavingState[]) => states.map((s) => s.phase);

describe("the cover over a list that is not yet painted (the main chat's empty state)", () => {
  it("a hold still fades out, the main chat's empty state as the first message arrives", () => {
    const got = walk([
      [false, false, true],
      [true, false, true],
      [true, true, true],
    ]);
    expect(phases(got)).toEqual(["none", "holding", "fading"]);
    expect(got[1]?.washed).toBe(true);
    // and again after it has been shown once: rows to none and back hold as before
    const again = walk([
      [true, true, true],
      [false, false, true],
      [true, false, true],
      [true, true, true],
    ]);
    expect(phases(again)).toEqual(["none", "none", "holding", "fading"]);
  });

  it("a list that opens with rows holds nothing, whenever it is shown", () => {
    const got = walk([
      [true, false, false],
      [true, true, false],
    ]);
    expect(phases(got)).toEqual(["none", "none"]);
  });

  it("rows going to none drop the hold at once", () => {
    const got = walk([
      [true, false, false],
      [false, false, true],
      [true, false, true],
    ]);
    expect(phases(got)).toEqual(["none", "none", "holding"]);
    expect(got[2]?.washed).toBe(true);
  });

  it("returns the same object when nothing changed, so a render does not set state", () => {
    const s = walk([[true, false, false]])[0] as LeavingState;
    expect(leavingStep(s, true, false, false)).toBe(s);
  });

  it("has no placeholder cover any more: no hold on mount, no spent list", () => {
    const step = read("./leaving-step.ts");
    expect(step).not.toContain("holdOnMount");
    expect(step).not.toContain("spent");
    expect(read("./emptyLeaving.tsx")).not.toContain("holdOnMount");
  });
});

function read(relative: string): string {
  return ts.sys.readFile(filePathOf(new URL(relative, import.meta.url))) ?? "";
}

describe("the layer that leaves, and the cover that stands for a wait", () => {
  const layer = read("./emptyLeaving.tsx");

  it("is out of the layout a beat after its fade (display none), so the skeleton it holds has no layout when it unmounts, and whole again when it is wanted back", () => {
    expect(layer).toMatch(/display: "none"/);
    expect(layer).toMatch(/out \? styles\.out : null/);
    // rows gone to none inside the fade leave the empty state to come back: not stuck out, not stuck transparent
    const stop = layer.slice(layer.indexOf("if (!fading) {"), layer.indexOf("k.set(withTiming"));
    expect(stop).toContain("k.set(1)");
    expect(stop).toContain("setOut(false)");
  });

  it("ends a hold in the timer too, at HOLD_MAX", () => {
    expect(layer).toMatch(/export const HOLD_MAX = 4000;/);
    expect(layer).toMatch(/\}, \[phase\]\);/);
  });

  it("tells its caller once per list, before the frame is painted (a layout effect), that the rows are on screen with nothing over them", () => {
    expect(layer).toMatch(/export function useDrawn\(/);
    expect(layer).toMatch(/useLayoutEffect\(\(\) => \{\s+if \(!drawn \|\| \(told\.current !== null && told\.current\.key === listKey\)\) return;/);
  });

  it("is told by both transcripts, which tell their caller when the list is drawn, and have no placeholder", () => {
    for (const file of ["./Transcript.tsx", "./Transcript.web.tsx"]) {
      const src = read(file);
      expect(src, file).toMatch(/useEmptyLeaving\(items\.length > 0, listShown, empty !== undefined\)/);
      expect(src, file).toMatch(/useDrawn\(isDrawn \|\| \(/);
      expect(src, file).not.toContain("placeholder");
    }
  });

  it("leaves the wait's bones no exit of their own: a cut, not a fade drawn a second time over the rows", () => {
    expect(read("./ThreadWait.tsx")).toContain('<ChatBones delay={0} exit="cut" />');
    expect(read("./ChatBones.tsx")).toMatch(/\{\.\.\.\(exit === undefined \? null : \{ exit \}\)\}/);
    for (const file of ["../../ui/Skeleton.tsx", "../../ui/Skeleton.web.tsx"]) {
      expect(read(file), file).toContain('exiting={exit === "cut" ? undefined : reduced ? CALM_OUT : LEAVE}');
    }
  });
});
