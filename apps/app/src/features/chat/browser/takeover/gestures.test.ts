import { describe, expect, it } from "vitest";

import { DOUBLETAP_MS, type Gesture, Gestures, LONGPRESS_MS, MOVE_THRESHOLD } from "./gestures";

function rig() {
  let now = 0;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const out: Gesture[] = [];
  const clock = {
    now: () => now,
    later: (ms: number, run: () => void) => {
      const t = { at: now + ms, run, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
  };
  const g = new Gestures((x) => out.push(x), clock);
  const advance = (ms: number) => {
    now += ms;
    for (const t of timers) {
      if (t.live && t.at <= now) {
        t.live = false;
        t.run();
      }
    }
  };
  return { g, out, advance };
}

describe("the takeover's gestures", () => {
  it("a tap is a click, and a second near the first, soon, a double click at the first", () => {
    const { g, out, advance } = rig();
    g.down(1, 100, 100);
    advance(80);
    g.up(1);
    advance(200);
    g.down(1, 120, 110);
    g.up(1);
    expect(out).toEqual([
      { kind: "tap", at: { x: 100, y: 100 }, count: 1 },
      { kind: "tap", at: { x: 100, y: 100 }, count: 2 },
    ]);
  });

  it("a second tap after the window, or far off, is a single tap again", () => {
    const { g, out, advance } = rig();
    g.down(1, 0, 0);
    g.up(1);
    advance(DOUBLETAP_MS + 1);
    g.down(1, 5, 5);
    g.up(1);
    g.down(1, 300, 300);
    g.up(1);
    expect(out.map((x) => (x.kind === "tap" ? x.count : 0))).toEqual([1, 1, 1]);
  });

  it("a finger that moves past the threshold drags, from where it began", () => {
    const { g, out } = rig();
    g.down(1, 10, 10);
    g.move(1, 10, 10 + MOVE_THRESHOLD - 1);
    expect(out).toEqual([]);
    g.move(1, 10, 10 + MOVE_THRESHOLD + 10);
    g.move(1, 10, 80);
    g.up(1);
    const kinds = out.map((x) => (x.kind === "drag" ? x.phase : x.kind));
    expect(kinds).toEqual(["start", "move", "move", "end"]);
    const first = out[1] as Extract<Gesture, { kind: "drag" }>;
    expect(first.by).toEqual({ x: 0, y: MOVE_THRESHOLD + 10 });
  });

  it("a finger held still a second is a long press, until it lifts", () => {
    const { g, out, advance } = rig();
    g.down(1, 50, 50);
    advance(LONGPRESS_MS + 1);
    g.move(1, 55, 55);
    g.up(1);
    expect(out.map((x) => (x.kind === "longpress" ? x.phase : x.kind))).toEqual(["start", "move", "end"]);
  });

  it("two fingers lifting together tap right, three tap middle", () => {
    const a = rig();
    a.g.down(1, 10, 10);
    a.advance(50);
    a.g.down(2, 60, 10);
    a.advance(50);
    a.g.up(1);
    a.g.up(2);
    expect(a.out.map((x) => x.kind)).toEqual(["twotap"]);
    const b = rig();
    b.g.down(1, 10, 10);
    b.g.down(2, 60, 10);
    b.g.down(3, 110, 10);
    b.g.up(1);
    b.g.up(2);
    b.g.up(3);
    expect(b.out.map((x) => x.kind)).toEqual(["threetap"]);
  });

  it("two fingers travelling together drag the wheel", () => {
    const { g, out } = rig();
    g.down(1, 100, 300);
    g.down(2, 160, 300);
    g.move(1, 100, 250);
    g.move(2, 160, 250);
    g.move(1, 100, 200);
    g.move(2, 160, 200);
    g.up(1);
    g.up(2);
    const drags = out.filter((x) => x.kind === "twodrag") as Extract<Gesture, { kind: "twodrag" }>[];
    expect(drags.length).toBeGreaterThan(0);
    expect(drags.reduce((sum, x) => sum + x.by.y, 0)).toBeLessThan(-40);
    expect(out.some((x) => x.kind === "pinch")).toBe(false);
  });

  it("two fingers spreading pinch, by how far they have spread from the start", () => {
    const { g, out } = rig();
    g.down(1, 200, 300);
    g.down(2, 260, 300);
    g.move(1, 160, 300);
    g.move(2, 300, 300);
    g.move(1, 100, 300);
    g.move(2, 360, 300);
    g.up(1);
    g.up(2);
    const pinches = out.filter((x) => x.kind === "pinch") as Extract<Gesture, { kind: "pinch" }>[];
    expect(pinches[0]?.phase).toBe("start");
    const last = pinches.filter((x) => x.phase === "move").at(-1);
    expect(last?.spread).toBeCloseTo(260 / 60);
    expect(pinches.at(-1)?.phase).toBe("end");
  });

  it("a finger that lands late joins nothing", () => {
    const { g, out, advance } = rig();
    g.down(1, 10, 10);
    advance(400);
    g.down(2, 60, 10);
    g.up(2);
    g.up(1);
    expect(out.filter((x) => x.kind !== "tap")).toEqual([]);
  });

  it("cancelling ends a drag", () => {
    const { g, out } = rig();
    g.down(1, 0, 0);
    g.move(1, 0, 80);
    g.cancel();
    expect(out.at(-1)).toMatchObject({ kind: "drag", phase: "end" });
  });
});
