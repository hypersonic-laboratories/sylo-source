/**
 * The full graph writes its names on a 2D canvas over cosmos's picture. Cosmos draws only while something moves; the names were cleared, measured and
 * drawn again every display frame whatever happened, and the loop kept asking for frames after another screen covered the graph. Here cosmos and the page
 * are stood in, the display's frames are counted, and the stage is left still for 10 s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { growthOf } from "../growth";
import { syntheticPages } from "../synthetic";
import { GPU_MAX_NODES, gpuLoadOf } from "./model";

type Config = { onSimulationEnd?: () => void; onSimulationTick?: () => void; onZoom?: (e: unknown, user: boolean) => void };
type Fake = Record<string, ReturnType<typeof vi.fn>> & { config: Config };
const made: Fake[] = [];
/** Where cosmos holds the tracked pages now, and its camera (a scale and an offset). */
const world = { tracked: new Map<number, [number, number]>(), k: 1, dx: 0 };

vi.mock("@cosmos.gl/graph", () => ({
  Graph: class {
    constructor(_el: unknown, config: unknown) {
      const own: Record<string | symbol, unknown> = {
        config,
        ready: undefined,
        getPointPositionsArray: vi.fn(() => new Float32Array(80)),
        getNeighboringPointIndices: vi.fn(() => []),
        getConnectedLinkIndices: vi.fn(() => []),
        getTrackedPointPositionsMap: vi.fn(() => world.tracked),
        getSampledPoints: vi.fn(() => ({ indices: [], positions: [] })),
        getZoomLevel: vi.fn(() => world.k),
        spaceToScreenPosition: vi.fn((p: [number, number]) => [p[0] * world.k + world.dx, p[1] * world.k]),
        screenToSpacePosition: vi.fn((p: [number, number]) => [(p[0] - world.dx) / world.k, p[1] / world.k]),
      };
      const fake = new Proxy(own, { get: (t, p) => (p in t ? t[p] : (t[p] = vi.fn())) }) as unknown as Fake;
      made.push(fake);
      // biome-ignore lint/correctness/noConstructorReturn: the fake stands in for the instance
      return fake;
    }
  },
}));

/** The display: frames asked for, run 60 times a second; `served` counts the callbacks it ran. */
const display = { queue: new Map<number, (t: number) => void>(), next: 1, now: 0, served: 0 };
function frames(n: number): void {
  for (let i = 0; i < n; i++) {
    display.now += 1000 / 60;
    const due = [...display.queue.values()];
    display.queue.clear();
    for (const cb of due) {
      display.served += 1;
      cb(display.now);
    }
  }
}

/** An element as the stage uses one: a style, children, a size and listeners. */
function element(): Record<string, unknown> {
  return {
    style: {},
    appendChild: () => undefined,
    replaceChildren: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setAttribute: () => undefined,
    clientWidth: 390,
    clientHeight: 560,
  };
}

/** The names canvas's context: every call does nothing, a name measures 40 px; `writes` counts the names written. */
const names = { writes: 0 };
function ctx2d(): unknown {
  const own: Record<string | symbol, unknown> = {
    measureText: () => ({ width: 40 }),
    fillText: () => {
      names.writes += 1;
    },
  };
  return new Proxy(own, { get: (t, p) => (p in t ? t[p] : (t[p] = () => undefined)), set: () => true });
}

/** A WebGL 2 context that passes the stage's probe. */
function gl(): unknown {
  const own: Record<string | symbol, unknown> = {
    getParameter: () => 16384,
    getProgramParameter: () => true,
    readPixels: (_x: number, _y: number, _w: number, _h: number, _f: unknown, _t: unknown, px: Uint8Array) => {
      px[3] = 255;
    },
  };
  const ctx: Record<string | symbol, unknown> = new Proxy(own, { get: (t, p) => (p in t ? t[p] : (t[p] = () => ({}))) });
  own.checkFramebufferStatus = () => ctx.FRAMEBUFFER_COMPLETE;
  own.getExtension = () => ({ loseContext: () => undefined });
  return ctx;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  made.length = 0;
  display.queue.clear();
  display.served = 0;
  names.writes = 0;
  world.k = 1;
  world.dx = 0;
  world.tracked = new Map(Array.from({ length: 12 }, (_, i) => [i, [40 + i * 25, 80 + i * 30] as [number, number]]));
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
    const id = display.next++;
    display.queue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => display.queue.delete(id));
  vi.stubGlobal("document", {
    createElement: (tag: string) => (tag === "canvas" ? { ...element(), getContext: (kind: string) => (kind === "2d" ? ctx2d() : gl()) } : element()),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ink = {
  kinds: ["#336699"],
  edge: "#888888",
  edgeStrong: "#444444",
  name: "#000000",
  halo: "#ffffff",
  centre: "#112233",
  glow: "#ffffff",
  ring: "#000000",
  bg: "#ffffff",
};

/** A stage with a graph on it whose layout has ended: nothing moves from here on. */
async function stillStage() {
  const { GpuStage } = await import("./stage");
  const stage = new GpuStage(element() as unknown as HTMLElement, { press: () => undefined });
  await stage.start();
  const graph = made[0];
  stage.set(gpuLoadOf(growthOf(syntheticPages(40), undefined, GPU_MAX_NODES)), ink, { reduced: false });
  frames(30);
  graph.config.onSimulationEnd?.();
  // the names are drawn as the layout ends; then nothing changes
  frames(30);
  return { stage, graph };
}

describe("the graph's names at rest", () => {
  // the break: the names loop cleared and drew every name every frame (~600 frames in 10 s), though nothing on the stage had moved
  it("asks for no frames while nothing on the stage moves", async () => {
    await stillStage();
    display.served = 0;
    names.writes = 0;
    frames(600);
    expect(display.served).toBeLessThanOrEqual(5);
    expect(names.writes).toBe(0);
  });

  // the break: the loop went on waking 60 times a second behind another screen
  it("asks for no frames while another screen covers it", async () => {
    const { stage } = await stillStage();
    stage.setActive(false);
    display.served = 0;
    frames(600);
    expect(display.served).toBe(0);
  });

  it("writes the names again when the view moves, then rests again", async () => {
    const { graph } = await stillStage();
    names.writes = 0;
    world.dx = 30;
    graph.config.onZoom?.({}, true);
    frames(2);
    expect(names.writes).toBeGreaterThan(0);
    display.served = 0;
    frames(600);
    expect(display.served).toBeLessThanOrEqual(30);
  });

  it("writes the names again while the layout moves them (a page held, a throw, a new load)", async () => {
    const { graph } = await stillStage();
    names.writes = 0;
    world.tracked = new Map([...world.tracked].map(([i, [x, y]]) => [i, [x + 12, y] as [number, number]]));
    graph.config.onSimulationTick?.();
    frames(2);
    expect(names.writes).toBeGreaterThan(0);
  });

  it("comes back with its names when its screen is in front again", async () => {
    const { stage } = await stillStage();
    stage.setActive(false);
    frames(10);
    world.k = 1.5;
    names.writes = 0;
    stage.setActive(true);
    frames(2);
    expect(names.writes).toBeGreaterThan(0);
  });
});
