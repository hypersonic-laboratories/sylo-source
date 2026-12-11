// The lightbox keeps what the fingers left: a pinch followed by a release leaves the picture where the two fingers put it.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { pinchStart, pinchStep, pullIgnored, wheelTail } from "./zoomMath";

describe("pinchStep", () => {
  const hw = 206;
  const hh = 430;
  const at = (scale: number, fx: number, fy: number, pointers = 2) => ({ scale, focalX: fx, focalY: fy, pointers });

  it("follows two fingers: the point first under them stays under them", () => {
    const st = pinchStart({ s: 1, x: 0, y: 0 }, 300, 500, hw, hh);
    const { view } = pinchStep(st, { s: 1, x: 0, y: 0 }, at(2, 300, 500), hw, hh);
    expect(view).toEqual({ s: 2, x: -94, y: -70 });
  });

  it("holds still when a finger lifts: the lone finger's position is not the pinch's centre", () => {
    const st = pinchStart({ s: 1, x: 0, y: 0 }, 300, 500, hw, hh);
    const cur = { s: 2.5, x: -141, y: -105 };
    const step = pinchStep(st, cur, at(2.5, 350, 540, 1), hw, hh);
    expect(step.view).toBeNull();
    expect(step.st.live).toBe(false);
    // and keeps holding while it drags
    expect(pinchStep(step.st, cur, at(2.5, 380, 560, 1), hw, hh).view).toBeNull();
  });

  it("carries on from where the picture is when two fingers come back, never rescaling it", () => {
    const st0 = pinchStart({ s: 1, x: 0, y: 0 }, 300, 500, hw, hh);
    const cur = { s: 2.5, x: -141, y: -105 };
    const held = pinchStep(st0, cur, at(2.5, 350, 540, 1), hw, hh).st;
    const again = pinchStep(held, cur, at(2.5, 320, 520), hw, hh);
    expect(again.view?.s).toBeCloseTo(2.5, 9);
    expect(again.view?.x).toBeCloseTo(cur.x, 9);
    expect(again.view?.y).toBeCloseTo(cur.y, 9);
    expect(pinchStep(again.st, cur, at(3.75, 320, 520), hw, hh).view?.s).toBeCloseTo(3.75, 9);
  });
});

describe("the pull to close", () => {
  it("sits out the finger a pinch leaves behind", () => {
    expect(pullIgnored(true)).toBe(true);
    expect(pullIgnored(false)).toBe(false);
  });
});

describe("wheelTail", () => {
  it("lets a wheel through when no pinch came before it", () => {
    expect(wheelTail(0, 1000, false)).toEqual({ until: 0, swallow: false });
  });
  it("drops the plain wheel events that follow a pinch, and keeps dropping a continuing stream", () => {
    const pinch = wheelTail(0, 1000, true);
    expect(pinch).toEqual({ until: 1700, swallow: false });
    let w = wheelTail(pinch.until, 1100, false);
    expect(w.swallow).toBe(true);
    for (let t = 1116; t < 3000; t += 16) {
      w = wheelTail(w.until, t, false);
      expect(w.swallow).toBe(true);
    }
    expect(wheelTail(w.until, 3300, false).swallow).toBe(false);
  });
});

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

describe("the lightbox is wired to it", () => {
  const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
  it("the picture follows a pinch through pinchStep and the pager's pull sits it out", () => {
    const zoomable = read("./Zoomable.tsx");
    expect(zoomable).toContain("pinchStep(");
    expect(zoomable).toContain("pinchLive ?? ownPinching");
    const lightbox = read("../chat/attachments/Lightbox.tsx");
    expect(lightbox).toContain("pullIgnored(pinchLive.get())");
    expect(lightbox).toContain("pinchLive={pinchLive}");
  });
});
