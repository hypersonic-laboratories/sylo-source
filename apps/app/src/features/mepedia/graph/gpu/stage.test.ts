// The stage's camera, with cosmos and the page faked: it follows the layout while it settles, holds once the layout ends, and follows again when a filter
// or the other view sets a new load. A camera that went on re-fitting a still graph every half second swung with each ease.
import { ShaderAssembler } from "@luma.gl/shadertools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { growthOf } from "../growth";
import { syntheticPages } from "../synthetic";
import { FRAME_MIN_SPAN, FRAME_PAD, GPU_MAX_NODES, gpuLoadOf } from "./model";

type Fake = Record<string, ReturnType<typeof vi.fn>> & { config: { onSimulationEnd?: () => void } };
const made: Fake[] = [];
/** Where the fake layout has its nodes now: x, y pairs, as cosmos's `getPointPositionsArray`. */
let layout: Float32Array = new Float32Array(2000);

/** A layout of 1,000 nodes on a ring of `r` about the middle of the room, nudged by `wobble` in a pattern that changes with `tick`. */
function ring(r: number, wobble = 0, tick = 0): Float32Array {
  const out = new Float32Array(2000);
  for (let i = 0; i < 1000; i++) {
    const a = (i / 1000) * Math.PI * 2;
    const d = r + wobble * Math.sin(i * 1.7 + tick * 2.3);
    out[i * 2] = 4096 + Math.cos(a) * d;
    out[i * 2 + 1] = 4096 + Math.sin(a) * d;
  }
  return out;
}

vi.mock("@cosmos.gl/graph", () => ({
  Graph: class {
    constructor(_el: unknown, config: unknown) {
      const own: Record<string | symbol, unknown> = {
        config,
        ready: undefined,
        getPointPositionsArray: vi.fn(() => layout),
        getNeighboringPointIndices: vi.fn(() => []),
      };
      // every other method cosmos has is a spy that does nothing
      const fake = new Proxy(own, { get: (t, p) => (p in t ? t[p] : (t[p] = vi.fn())) }) as unknown as Fake;
      made.push(fake);
      // biome-ignore lint/correctness/noConstructorReturn: the fake stands in for the instance
      return fake;
    }
  },
}));

/** An element as the stage uses one: a style, children, a size and listeners. */
function element(): Record<string, unknown> {
  return {
    style: {},
    appendChild: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    clientWidth: 390,
    clientHeight: 560,
    setAttribute: () => undefined,
  };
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
  vi.useFakeTimers();
  made.length = 0;
  layout = ring(600);
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.stubGlobal("document", {
    createElement: (tag: string) => (tag === "canvas" ? { ...element(), getContext: (kind: string) => (kind === "2d" ? {} : gl()) } : element()),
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

async function stageWithLoad() {
  const { GpuStage } = await import("./stage");
  const stage = new GpuStage(element() as unknown as HTMLElement, { press: () => undefined });
  await stage.start();
  const graph = made[0];
  stage.set(gpuLoadOf(growthOf(syntheticPages(40), undefined, GPU_MAX_NODES)), ink, { reduced: false });
  return { stage, graph };
}

/** The layout drawing in from its spread, as it does in its first seconds, for `ms`. */
function settleFor(ms: number): void {
  for (let t = 0; t < ms; t += 500) {
    layout = ring(600 * 0.6 ** ((t + 500) / 500));
    vi.advanceTimersByTime(500);
  }
}

describe("the stage's camera", () => {
  it("follows the layout while it settles and holds once it has ended", async () => {
    const { graph } = await stageWithLoad();
    settleFor(3000);
    expect(graph.fitViewByPointPositions.mock.calls.length).toBeGreaterThan(3);
    graph.config.onSimulationEnd?.();
    const atEnd = graph.fitViewByPointPositions.mock.calls.length;
    vi.advanceTimersByTime(10000);
    expect(graph.fitViewByPointPositions.mock.calls.length).toBe(atEnd);
  });

  it("runs the layout again for a new load, follows it, and holds again when it ends", async () => {
    const { stage, graph } = await stageWithLoad();
    graph.config.onSimulationEnd?.();
    graph.start.mockClear();
    stage.set(gpuLoadOf(growthOf(syntheticPages(12), undefined, GPU_MAX_NODES)), ink, { reduced: false });
    expect(graph.start).toHaveBeenCalled();
    const before = graph.fitViewByPointPositions.mock.calls.length;
    settleFor(3000);
    expect(graph.fitViewByPointPositions.mock.calls.length).toBeGreaterThan(before + 3);
    graph.config.onSimulationEnd?.();
    const atEnd = graph.fitViewByPointPositions.mock.calls.length;
    vi.advanceTimersByTime(10000);
    expect(graph.fitViewByPointPositions.mock.calls.length).toBe(atEnd);
  });
});

describe("the stage's camera on a layout still moving", () => {
  it("stays still while the nodes wobble about their places, however long the layout runs", async () => {
    const { graph } = await stageWithLoad();
    const atStart = graph.fitViewByPointPositions.mock.calls.length;
    for (let t = 0; t < 20; t++) {
      layout = ring(600, 20, t);
      vi.advanceTimersByTime(500);
    }
    expect(graph.fitViewByPointPositions.mock.calls.length).toBe(atStart);
  });

  it("frames the graph again when it grows past the frame, then holds", async () => {
    const { graph } = await stageWithLoad();
    const atStart = graph.fitViewByPointPositions.mock.calls.length;
    layout = ring(800);
    vi.advanceTimersByTime(500);
    expect(graph.fitViewByPointPositions.mock.calls.length).toBe(atStart + 1);
    vi.advanceTimersByTime(5000);
    expect(graph.fitViewByPointPositions.mock.calls.length).toBe(atStart + 1);
  });
});

describe("the stage's camera on a graph of a few pages", () => {
  /** The box the camera was last asked to frame: [left, top, right, bottom] in layout units, and the padding. */
  function lastFrame(graph: Fake): { box: number[]; pad: number } {
    const call = graph.fitViewByPointPositions.mock.calls.at(-1) as [number[], number, number, boolean];
    return { box: call[0], pad: call[2] };
  }

  async function stageWith(pages: number) {
    const { GpuStage } = await import("./stage");
    const stage = new GpuStage(element() as unknown as HTMLElement, { press: () => undefined });
    await stage.start();
    const graph = made[0];
    layout = new Float32Array([2000, 2000, 2006, 2001]);
    stage.set(gpuLoadOf(growthOf(syntheticPages(pages), undefined, GPU_MAX_NODES)), ink, { reduced: false });
    return { stage, graph };
  }

  it("frames room for the pair and not the few units between them, so they do not sit at the two edges of the screen", async () => {
    const { graph } = await stageWith(2);
    const { box, pad } = lastFrame(graph);
    expect(box[2] - box[0]).toBeGreaterThanOrEqual(FRAME_MIN_SPAN);
    expect(box[3] - box[1]).toBeGreaterThanOrEqual(FRAME_MIN_SPAN);
    expect(pad).toBe(FRAME_PAD);
    // about their middle
    expect((box[0] + box[2]) / 2).toBeCloseTo(2003);
  });

  it("holds still while a pair settles about its place, instead of framing it again every half second", async () => {
    const { graph } = await stageWith(2);
    const atStart = graph.fitViewByPointPositions.mock.calls.length;
    for (let t = 0; t < 20; t++) {
      layout = new Float32Array([2000 + (t % 2), 2000, 2006 - (t % 2), 2001]);
      vi.advanceTimersByTime(500);
    }
    expect(graph.fitViewByPointPositions.mock.calls.length).toBe(atStart);
  });
});

describe("the stage's shaders", () => {
  it("read every texture at full precision: a fragment shader luma builds declares highp samplers before its own", async () => {
    await stageWithLoad();
    const fs =
      "#version 300 es\nprecision highp float;\nuniform sampler2D positionsTexture;\nout vec4 c;\nvoid main(){ c = texelFetch(positionsTexture, ivec2(0), 0); }";
    const vs = "#version 300 es\nvoid main(){ gl_Position = vec4(0.0); }";
    const platformInfo = { type: "webgl", shaderLanguage: "glsl", shaderLanguageVersion: 300, gpu: "test", features: new Set() } as const;
    const out = ShaderAssembler.getDefaultShaderAssembler().assembleGLSLShaderPair({ platformInfo, vs, fs } as never);
    const at = out.fs.indexOf("precision highp sampler2D;");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(out.fs.indexOf("uniform sampler2D positionsTexture"));
  });
});
