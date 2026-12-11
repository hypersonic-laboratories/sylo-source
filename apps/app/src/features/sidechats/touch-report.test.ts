import { beforeEach, describe, expect, it, vi } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL | string, encoding: "utf8"): string;
  readdirSync(path: URL, opts: { recursive: true }): string[];
};

// The worklets library has no UI thread in node: a shared value is a plain box with the same get and set.
vi.mock("react-native-reanimated", () => ({
  makeMutable: (value: number) => {
    const box = { value };
    return { get: () => box.value, set: (next: number) => void (box.value = next) };
  },
}));

const { bubbleLifted, bubbleTouched, fingerDown, onBubble, touchReport, touchSeen } = await import("./touch-report");
const { panLock, sidebarMove } = await import("./swipe-arbitration");

beforeEach(() => {
  touchSeen.set(0);
  onBubble.set(0);
});

describe("the JS touch report belongs to the finger, not to a pan", () => {
  it("a slow left swipe on a bubble reveals: the sidebar's pan yielding does not erase the report (the measured sequence)", () => {
    // the pans hear the finger first, then JS: the root, after the bubble's own handler in the same dispatch
    fingerDown({ numberOfTouches: 1 });
    bubbleTouched();
    touchReport.onTouchStart();
    // the sidebar's pan sees the bubble and yields; nothing it does afterwards touches the report (it has no way to, see the source guard)
    expect(sidebarMove(touchSeen.get(), onBubble.get(), 4, 0)).toBe("yield");
    // many moves later, still down, the left swipe crosses 10 pt
    expect(panLock(onBubble.get(), -13, 0, touchSeen.get())).toBe("reveal");
  });

  it("a finger that no bubble has: the sidebar takes it, the times' swipe still reveals", () => {
    fingerDown({ numberOfTouches: 1 });
    touchReport.onTouchStart();
    expect(sidebarMove(touchSeen.get(), onBubble.get(), 30, 0)).toBe("take");
    expect(panLock(onBubble.get(), -13, 0, touchSeen.get())).toBe("reveal");
  });

  it("a new finger clears what the last one left when its JS end never came", () => {
    bubbleTouched();
    touchReport.onTouchStart();
    fingerDown({ numberOfTouches: 1 });
    expect(touchSeen.get()).toBe(0);
    expect(onBubble.get()).toBe(0);
    // until JS hears it, both swipes wait
    expect(sidebarMove(touchSeen.get(), onBubble.get(), 40, 0)).toBe("wait");
    expect(panLock(onBubble.get(), -13, 0, touchSeen.get())).toBe("wait");
  });

  it("a second pointer landing is not a new finger", () => {
    bubbleTouched();
    touchReport.onTouchStart();
    fingerDown({ numberOfTouches: 2 });
    expect(touchSeen.get()).toBe(1);
    expect(onBubble.get()).toBe(1);
  });

  it("the finger lifting clears the report, from the bubble or from the root", () => {
    bubbleTouched();
    touchReport.onTouchStart();
    bubbleLifted();
    expect(onBubble.get()).toBe(0);
    expect(touchSeen.get()).toBe(1);
    touchReport.onTouchEnd();
    expect(touchSeen.get()).toBe(0);
    bubbleTouched();
    touchReport.onTouchCancel();
    expect(touchSeen.get()).toBe(0);
    expect(onBubble.get()).toBe(0);
  });
});

describe("only touch-report.ts writes the report, and each pan clears it at a new finger", () => {
  const src = new URL("../../", import.meta.url);
  const read = (file: string) => fs.readFileSync(new URL(file, src), "utf8");

  it("touchSeen.set( and onBubble.set( appear nowhere else in the app (a pan's lifecycle must never write them)", () => {
    const files = fs.readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/u.test(f) && !/\.test\.tsx?$/u.test(f));
    expect(files.length).toBeGreaterThan(100);
    const writers = files.filter((f) => /\b(?:touchSeen|onBubble)\.set\(/u.test(read(f)));
    expect(writers).toEqual(["features/sidechats/touch-report.ts"]);
  });

  it("both sideways pans clear the last finger's report in their touch-down", () => {
    for (const file of ["features/chat/SwipeReply.tsx", "features/sidechats/SideDrawer.tsx"]) {
      const text = read(file);
      const down = text.slice(text.indexOf("onTouchesDown: (e)"), text.indexOf("onTouchesMove: (e)"));
      expect(down, file).toContain("fingerDown(e);");
    }
  });
});
