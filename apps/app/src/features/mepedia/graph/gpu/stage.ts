/**
 * The GPU graph's stage: cosmos.gl lays the graph out and draws it on the video card (the forces run in shaders, one pass a frame, for
 * thousands of pages and tens of thousands of connections), and a 2D canvas over it writes the names. Plain DOM and no React, so the same
 * code runs in the page on the web and desktop, and in the web view that hosts it on the phones (./GpuGraph.dom).
 *
 *   const stage = new GpuStage(host, hands);
 *   await stage.start();
 *   stage.set(load, ink, { reduced });      // what is drawn (./model); a change of filter or view keeps the places the pages had
 *   stage.pick(i);                          // the picked page lights with its neighbours, the rest step back
 *   stage.stop();
 *
 * What a person does is the pages graph's, hand for hand: a finger on a page holds it and the others follow on their springs, and a throw
 * carries on a moment before the page is let go; pinch and wheel zoom about the point between the fingers, one finger or the mouse moves the
 * view, a tap picks a page (or lets go on the empty stage) and a double click brings the whole graph back into view.
 */
import { Graph, type GraphConfig } from "@cosmos.gl/graph";
import { ShaderAssembler, type ShaderModule } from "@luma.gl/shadertools";

import { FINE_FULL, FINE_K, FINE_MAX, FINE_PAD, NAME_PAD } from "../batches";
import {
  type Box,
  boxOf,
  discRadius,
  FRAME_PAD,
  framedBox,
  GPU_SPACE,
  type GpuLoad,
  linkStrengths,
  needsFraming,
  revealPlan,
  seeded,
  sizeScale,
  spaceFor,
  startPositions,
} from "./model";

/**
 * Cosmos's fragment shaders read the layout's float textures through `sampler2D`s declared with no precision, which GLSL ES 3 makes lowp.
 * Desktop GPUs and ANGLE on OpenGL ES read 32 bits anyway; a Mali under ANGLE's Vulkan backend reads 16, so a position near the middle of the
 * layout comes back rounded to 2 units, nodes a unit apart read as one point, and the repulsion between them kicks them up to a few hundred
 * units a tick: the graph boils and the camera swings with it. A default module puts `precision highp sampler2D` in every shader luma builds
 * (the vertex shaders that draw read the same positions).
 */
export const HIGHP_SAMPLERS: ShaderModule = { name: "highp-samplers", vs: "precision highp sampler2D;\n", fs: "precision highp sampler2D;\n" };

/** What the stage draws with, as the pages graph's own ink (../ink): colours as strings. */
export type GpuInk = {
  kinds: string[];
  edge: string;
  edgeStrong: string;
  name: string;
  halo: string;
  centre: string;
  glow: string;
  ring: string;
  bg: string;
};

export type GpuHands = {
  /** A tap: the node index, or -1 for the empty stage. */
  press: (i: number) => void;
  /** A haptic the phone gives: a page taken, a page let go. */
  haptic?: (kind: "arm" | "commit") => void;
};

export type GpuSet = { reduced: boolean };

/** The most device pixels to a page pixel the graph is drawn at: past two the picture is no sharper to the eye and the video card pays for every one. */
const MAX_DPR = 2;

/** Name sizes (pt), as the pages graph's. */
const NAME_SIZE = 11;

/**
 * Frames the names loop runs on with nothing changed before it sleeps: the pages' places come back from the video card a frame or two after cosmos draws
 * them, and the fine names are sampled every 90 ms.
 */
const IDLE_FRAMES = 8;

/** A throw: the page keeps the hand's speed for this long (s) and the speed falls by this share each 60th of a second. */
const THROW_S = 0.7;
const THROW_DECAY = 0.9;

/** The layout's forces. Tuned on a Mepedia-shaped graph from 1,000 to 20,000 pages (the bench in the lane's notes). */
export const FORCES: GraphConfig = {
  simulationGravity: 0.25,
  simulationCenter: 0,
  simulationRepulsion: 1.0,
  simulationLinkSpring: 1,
  simulationLinkDistance: 6,
  simulationFriction: 0.85,
  simulationDecay: 4000,
};

function rgba(css: string, alpha = 1): [number, number, number, number] {
  let h = css.trim();
  if (h.startsWith("#")) {
    h = h.slice(1);
    if (h.length === 3) h = h.replace(/(.)/g, "$1$1");
    const n = Number.parseInt(h.slice(0, 6), 16);
    const a = h.length >= 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a * alpha];
  }
  const m = /rgba?\(([^)]+)\)/.exec(h);
  if (m !== null) {
    const p = m[1]
      .split(/[ ,/]+/)
      .filter(Boolean)
      .map(Number);
    return [(p[0] ?? 0) / 255, (p[1] ?? 0) / 255, (p[2] ?? 0) / 255, (p[3] ?? 1) * alpha];
  }
  return [0.6, 0.6, 0.7, alpha];
}

/**
 * Asks the video card for what the layout and the drawing need, on a scratch canvas, before cosmos takes the real one: WebGL 2, float
 * colour targets (the layout lives in float textures), and a point that really lands on the screen. Returns why not, or the largest texture the
 * card takes (the layout's room follows it). A card that fails any of these is the pages graph's, never a stage that runs and draws nothing.
 */
export function probeGpu(): { why: string } | { maxTexture: number } {
  const c = document.createElement("canvas");
  c.width = 8;
  c.height = 8;
  const gl = c.getContext("webgl2", { alpha: true, antialias: false, premultipliedAlpha: true });
  if (gl === null) return { why: "no WebGL 2" };
  try {
    if (gl.getExtension("EXT_color_buffer_float") === null) return { why: "no float colour targets" };
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, 4, 0, gl.RGBA, gl.FLOAT, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const floatOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!floatOk) return { why: "float targets not renderable" };
    const shader = (type: number, src: string): WebGLShader => {
      const sh = gl.createShader(type);
      if (sh === null) throw new Error("no shader");
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, "#version 300 es\nvoid main(){gl_Position=vec4(0.,0.,0.,1.);gl_PointSize=6.;}"));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, "#version 300 es\nprecision mediump float;out vec4 o;void main(){o=vec4(1.,0.,0.,1.);}"));
    gl.linkProgram(prog);
    if (gl.getProgramParameter(prog, gl.LINK_STATUS) !== true) return { why: "shaders do not link" };
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a hook
    gl.useProgram(prog);
    gl.viewport(0, 0, 8, 8);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.POINTS, 0, 1);
    const px = new Uint8Array(4);
    gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    if (px[3] === 0) return { why: "a point is not drawn" };
    return { maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number };
  } catch (e) {
    return { why: e instanceof Error ? e.message : "probe failed" };
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

export class GpuStage {
  private graph: Graph | null = null;
  private readonly overlay: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly cosmos: HTMLDivElement;
  private load: GpuLoad | null = null;
  private ink: GpuInk | null = null;
  private reduced = false;
  private selected = -1;
  private ids: string[] = [];
  private raf = 0;
  private dead = false;
  private held = -1;
  private throwing: number | null = null;
  private sampleAt = 0;
  private sampled: { indices: number[]; positions: number[] } = { indices: [], positions: [] };
  private w = 0;
  private h = 0;
  private active = true;
  private readonly rand = seeded(7);
  private neighbours: Set<number> = new Set();
  private fitTimer: ReturnType<typeof setInterval> | null = null;
  /** The layout's box the camera last framed, while it follows (./model `needsFraming`). */
  private framed: Box | null = null;
  /** The layout's room (./model `spaceFor`): positions live in [0, space), and the layout starts in its middle. */
  private space = GPU_SPACE;
  private touched = false;
  /** With reduced motion the picture is held back until the layout has settled (or `REDUCED_REVEAL_MS` has passed): names wait with it. */
  private revealed = true;
  private revealTimer: ReturnType<typeof setTimeout> | null = null;
  private warmFrame = 0;
  /** How much smaller the discs are drawn at this size of graph (./model `sizeScale`). */
  private sizeK = 1;
  /** What the names were last written from (the camera, the pages' places, the pick, the size), and the frames since anything in it changed. */
  private drawnKey = "";
  private idle = 0;

  private readonly host: HTMLElement;
  private readonly hands: GpuHands;

  constructor(host: HTMLElement, hands: GpuHands) {
    this.host = host;
    this.hands = hands;
    host.style.position = "relative";
    host.style.overflow = "hidden";
    host.style.touchAction = "none";
    this.cosmos = document.createElement("div");
    this.cosmos.style.cssText = "position:absolute;inset:0";
    host.appendChild(this.cosmos);
    this.overlay = document.createElement("canvas");
    this.overlay.style.cssText = "position:absolute;inset:0;pointer-events:none;width:100%;height:100%";
    this.overlay.setAttribute("aria-hidden", "true");
    host.appendChild(this.overlay);
    const ctx = this.overlay.getContext("2d");
    if (ctx === null) throw new Error("no 2d canvas");
    this.ctx = ctx;
  }

  /** Brings the GPU up. Rejects where the device cannot (no WebGL 2, no float textures): the caller shows the pages graph instead. */
  async start(): Promise<void> {
    const probe = probeGpu();
    if ("why" in probe) throw new Error(probe.why);
    this.space = spaceFor(probe.maxTexture);
    ShaderAssembler.getDefaultShaderAssembler().addDefaultModule(HIGHP_SAMPLERS);
    const graph = new Graph(this.cosmos, {
      spaceSize: this.space,
      rescalePositions: false,
      enableDrag: false,
      fitViewOnInit: false,
      renderHoveredPointRing: false,
      scalePointsOnZoom: false,
      pointSamplingDistance: 28,
      pixelRatio: Math.min(MAX_DPR, window.devicePixelRatio || 1),
      backgroundColor: [0, 0, 0, 0],
      ...FORCES,
      onZoomStart: (_e, userDriven) => {
        if (userDriven) this.touch();
      },
      // the names follow the camera and the layout: each wakes their loop
      onZoom: () => this.wake(),
      onSimulationTick: () => this.wake(),
      onSimulationEnd: () => this.settled(),
    });
    this.graph = graph;
    if (graph.ready !== undefined) await graph.ready;
    if (this.dead) return;
    const h = this.host;
    h.addEventListener("pointerdown", this.onDown, true);
    h.addEventListener("pointermove", this.onMove, true);
    h.addEventListener("pointerup", this.onUp, true);
    h.addEventListener("pointercancel", this.onUp, true);
    // d3's pan and zoom (inside cosmos) must not also take a touch that went down on a page
    h.addEventListener("mousedown", this.onBlock, true);
    h.addEventListener("touchstart", this.onBlock, true);
    h.addEventListener("dblclick", this.onDouble, true);
    this.measure();
    this.wake();
  }

  /** A double click brings the whole graph back into view. */
  private readonly onDouble = (e: Event): void => {
    e.stopImmediatePropagation();
    this.fit(500);
  };

  /** Brings the stage's size in line with the host (the host reports it; cosmos follows its own element). */
  measure(): void {
    if (this.resize()) this.wake();
  }

  private resize(): boolean {
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w === this.w && h === this.h) return false;
    this.w = w;
    this.h = h;
    this.overlay.width = Math.round(w * dpr);
    this.overlay.height = Math.round(h * dpr);
    // a resized canvas is blank: the names are written again
    this.drawnKey = "";
    return true;
  }

  /** The screen is in front or not: the layout sleeps behind another screen, and so do the names. */
  setActive(active: boolean): void {
    this.active = active;
    if (active) this.wake();
    else {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    const g = this.graph;
    if (g === null) return;
    if (active) {
      if (!(this.reduced && this.revealed)) g.unpause();
    } else g.pause();
  }

  /** The names loop, asleep until something can have moved them: the layout, the camera, a pick, a held page, the size, the screen coming back. */
  private wake(): void {
    this.idle = 0;
    if (this.raf !== 0 || this.dead || !this.active) return;
    this.raf = requestAnimationFrame(this.frame);
  }

  /** Where a node is on the stage (px), or null: for the page's own tests and rigs, which tap and drag by a node's place. */
  screenOf(i: number): [number, number] | null {
    const g = this.graph;
    if (g === null || i < 0 || i >= this.ids.length) return null;
    const p = g.getPointPositionsArray();
    if (Number.isNaN(p[i * 2])) return null;
    return g.spaceToScreenPosition([p[i * 2], p[i * 2 + 1]]);
  }

  /** The node ids in the order of the load, as drawn. */
  nodeIds(): readonly string[] {
    return this.ids;
  }

  /** A hand moved the view: it stays where it was put until the graph is brought back. */
  private touch(): void {
    this.touched = true;
    if (this.fitTimer !== null) {
      clearInterval(this.fitTimer);
      this.fitTimer = null;
    }
  }

  /** The camera: the whole graph in view. */
  private fit(ms: number): void {
    const g = this.graph;
    if (g === null) return;
    const box = boxOf(g.getPointPositionsArray());
    if (box === null) return;
    this.framed = framedBox(box);
    g.fitViewByPointPositions(this.framed.slice(), ms, FRAME_PAD, false);
  }

  /** The camera following a settling layout: it frames the graph again only when the graph has outgrown the frame or shrunk well inside it. */
  private follow(): void {
    const g = this.graph;
    if (g === null) return;
    const box = boxOf(g.getPointPositionsArray());
    if (needsFraming(this.framed, box === null ? null : framedBox(box))) this.fit(this.reduced ? 0 : 350);
  }

  /** What is drawn. Pages that were in the last load keep the place they had, so a filter or the other view is a settling and not a jump. */
  set(load: GpuLoad, ink: GpuInk, opts: GpuSet): void {
    const g = this.graph;
    if (g === null || this.dead) return;
    const first = this.load === null;
    const before = new Map<string, [number, number]>();
    if (!first) {
      const pos = g.getPointPositionsArray();
      for (let i = 0; i < this.ids.length; i++) before.set(this.ids[i], [pos[i * 2], pos[i * 2 + 1]]);
    }
    this.load = load;
    this.ink = ink;
    this.reduced = opts.reduced;
    this.ids = load.ids;
    const n = load.ids.length;
    this.sizeK = sizeScale(n);
    const spread = Math.min(this.space * 0.42, 90 * Math.sqrt(n) + 120);
    const pos = startPositions(load, before, [this.space / 2, this.space / 2], spread, this.rand);
    const colors = new Float32Array(n * 4);
    const sizes = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const kind = load.nodes[i * 3];
      const centre = (load.nodes[i * 3 + 2] & 1) === 1;
      colors.set(centre ? rgba(ink.centre) : rgba(ink.kinds[kind] ?? ink.kinds[0], 0.95), i * 4);
      sizes[i] = discRadius(load.nodes[i * 3 + 1], centre) * 2 * this.sizeK;
    }
    const m = load.edges.length / 2;
    const links = new Float32Array(load.edges);
    const lcol = new Float32Array(m * 4);
    const edge = rgba(ink.edge);
    for (let k = 0; k < m; k++) {
      const w = Math.max(load.nodes[load.edges[k * 2] * 3 + 1], load.nodes[load.edges[k * 2 + 1] * 3 + 1]) / 1000;
      const a = w < 0.35 ? 0.2 : w < 0.7 ? 0.3 : 0.46;
      lcol.set([edge[0], edge[1], edge[2], a], k * 4);
    }
    g.setPointPositions(pos, true);
    g.setPointColors(colors);
    g.setPointSizes(sizes);
    g.setLinks(links);
    g.setLinkColors(lcol);
    g.setLinkStrength(linkStrengths(load));
    g.trackPointPositionsByIndices(load.names.map(([i]) => i));
    this.applyPick(g);
    this.drawnKey = "";
    this.wake();
    const plan = revealPlan(opts.reduced);
    if (plan.hide) {
      // the layout runs unseen for a moment, then the picture comes in still
      this.revealed = false;
      this.cosmos.style.opacity = "0";
      if (this.revealTimer !== null) clearTimeout(this.revealTimer);
      this.revealTimer = setTimeout(() => this.reveal(), plan.afterMs);
      g.unpause();
      this.warmUp(g, load.ids.length, plan.afterMs);
    } else {
      this.reveal();
    }
    g.render(first ? 1 : 0.5, 0);
    // `render` sets the heat but does not restart a layout that has ended: a filter or the other view would sit unlaid, its follow never ending
    g.start(first ? 1 : 0.5);
    if (!this.active) g.pause();
    if (first || !this.touched) {
      // the camera follows the layout while it settles, until a hand moves it (the pages graph's own fit does the same)
      if (this.fitTimer !== null) clearInterval(this.fitTimer);
      this.fit(0);
      this.fitTimer = setInterval(() => this.follow(), 500);
    }
  }

  /** The picked node (-1 for none): it lights with its neighbours, and everything else steps back. */
  pick(i: number): void {
    this.selected = i;
    if (this.graph !== null) this.applyPick(this.graph);
    this.drawnKey = "";
    this.wake();
  }

  private applyPick(g: Graph): void {
    const sel = this.selected;
    const n = this.ids.length;
    if (sel < 0 || sel >= n) {
      this.neighbours = new Set();
      g.setConfigPartial({ highlightedPointIndices: undefined, highlightedLinkIndices: undefined, focusedPointIndex: undefined });
      return;
    }
    const near = g.getNeighboringPointIndices(sel);
    this.neighbours = new Set(near);
    this.neighbours.add(sel);
    g.setConfigPartial({
      highlightedPointIndices: [sel, ...near],
      highlightedLinkIndices: g.getConnectedLinkIndices(sel),
      focusedPointIndex: sel,
      pointGreyoutOpacity: 0.3,
      linkGreyoutOpacity: 0.3,
    });
  }

  // ───────────────────────────────────────────── the hands

  /** The hand's own path while a page is held (when, stage x and y), from the pointer: a throw takes its speed from this. */
  private path: [number, number, number][] = [];
  /** The finger or mouse that went down: the page under it (-1 none), where, when, and whether it has become a hold or moved off. */
  private down: { id: number; node: number; x: number; y: number; t: number; held: boolean; moved: boolean } | null = null;
  private blockNext = false;

  /** The page under a point (stage px), or -1: the nearest within reach. Cosmos only knows a hover, and a touch has none. */
  private hit(x: number, y: number, reach: number): number {
    const g = this.graph;
    const load = this.load;
    if (g === null || load === null) return -1;
    const n = load.ids.length;
    const pos = g.getPointPositionsArray();
    const o = g.spaceToScreenPosition([0, 0]);
    const ex = g.spaceToScreenPosition([1000, 0]);
    const ey = g.spaceToScreenPosition([0, 1000]);
    const kxx = (ex[0] - o[0]) / 1000;
    const kxy = (ex[1] - o[1]) / 1000;
    const kyx = (ey[0] - o[0]) / 1000;
    const kyy = (ey[1] - o[1]) / 1000;
    let best = -1;
    let bestD = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      const px = pos[i * 2];
      const py = pos[i * 2 + 1];
      if (Number.isNaN(px) || Number.isNaN(py)) continue;
      const sx = o[0] + kxx * px + kyx * py;
      const sy = o[1] + kxy * px + kyy * py;
      const d = Math.hypot(sx - x, sy - y);
      const r = Math.max(reach, discRadius(load.nodes[i * 3 + 1], (load.nodes[i * 3 + 2] & 1) === 1) * this.sizeK + 4);
      if (d <= r && d < bestD) {
        best = i;
        bestD = d;
      }
    }
    return best;
  }

  private local(e: PointerEvent): [number, number] {
    const r = this.host.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private readonly onBlock = (e: Event): void => {
    if (!this.blockNext) return;
    this.blockNext = false;
    e.stopImmediatePropagation();
  };

  private readonly onDown = (e: PointerEvent): void => {
    if (this.down !== null) {
      // a second finger: a hold lets go, and the two fingers are the view's
      this.cancelHold();
      this.down.moved = true;
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const [x, y] = this.local(e);
    const node = this.hit(x, y, e.pointerType === "mouse" ? 10 : 22);
    this.down = { id: e.pointerId, node, x, y, t: performance.now(), held: false, moved: false };
    this.blockNext = node >= 0;
    if (node >= 0) {
      try {
        this.host.setPointerCapture(e.pointerId);
      } catch {
        // the pointer is gone already
      }
    }
  };

  private readonly onMove = (e: PointerEvent): void => {
    const d = this.down;
    if (d === null || e.pointerId !== d.id) return;
    const [x, y] = this.local(e);
    if (!d.moved && Math.hypot(x - d.x, y - d.y) > 6) d.moved = true;
    if (d.node < 0) return;
    if (!d.held && d.moved) {
      d.held = true;
      this.touch();
      this.throwing = null;
      this.held = d.node;
      this.path = [];
      const g = this.graph;
      if (g !== null) {
        g.setPinnedPoint(d.node, true);
        g.start(0.3);
      }
      this.hands.haptic?.("arm");
    }
    if (d.held) {
      const g = this.graph;
      if (g === null) return;
      this.path.push([performance.now(), x, y]);
      if (this.path.length > 6) this.path.shift();
      const p = g.screenToSpacePosition([x, y]);
      g.setPointPosition(d.node, p[0], p[1]);
      this.wake();
    }
  };

  private readonly onUp = (e: PointerEvent): void => {
    const d = this.down;
    if (d === null || e.pointerId !== d.id) return;
    this.down = null;
    this.blockNext = false;
    if (d.held) {
      this.release(d.node);
      return;
    }
    if (!d.moved && performance.now() - d.t < 600 && e.type === "pointerup") {
      this.touch();
      this.hands.press(d.node);
    }
  };

  /** The hold ends with no throw (a second finger, or the stage going). */
  private cancelHold(): void {
    const d = this.down;
    if (d === null || !d.held) return;
    d.held = false;
    this.held = -1;
    this.graph?.setPinnedPoint(d.node, false);
    d.node = -1;
  }

  /** A held page is let go: it keeps the hand's speed a moment (a throw), or just rests where it is. */
  private release(i: number): void {
    const g = this.graph;
    this.held = -1;
    this.hands.haptic?.("commit");
    const s = this.path;
    if (g === null) return;
    if (s.length < 2 || performance.now() - s[s.length - 1][0] > 80) {
      g.setPinnedPoint(i, false);
      return;
    }
    const a = s[0];
    const b = s[s.length - 1];
    const dt = (b[0] - a[0]) / 1000;
    if (dt <= 0) {
      g.setPinnedPoint(i, false);
      return;
    }
    // the hand's speed in space: two screen points a moment apart, taken through the camera
    const p0 = g.screenToSpacePosition([a[1], a[2]]);
    const p1 = g.screenToSpacePosition([b[1], b[2]]);
    this.throwFrom(i, p1[0], p1[1], (p1[0] - p0[0]) / dt, (p1[1] - p0[1]) / dt);
  }

  /** A throw: the page is held where the hand let it go and carries on with the hand's speed, slowing, so the pages on its springs follow; then it is let go. */
  private throwFrom(i: number, x: number, y: number, vx: number, vy: number): void {
    const g = this.graph;
    if (g === null) return;
    this.throwing = i;
    g.setPinnedPoint(i, true);
    let px = x;
    let py = y;
    let vxx = vx;
    let vyy = vy;
    const t0 = performance.now();
    let last = t0;
    const run = (now: number) => {
      if (this.throwing !== i || this.dead) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      px += vxx * dt;
      py += vyy * dt;
      const decay = THROW_DECAY ** (dt * 60);
      vxx *= decay;
      vyy *= decay;
      g.setPointPosition(i, px, py);
      this.wake();
      if ((now - t0) / 1000 < THROW_S && Math.hypot(vxx, vyy) > 8) requestAnimationFrame(run);
      else {
        g.setPinnedPoint(i, false);
        this.throwing = null;
      }
    };
    requestAnimationFrame(run);
  }

  // ───────────────────────────────────────────── frames: the names

  private settled(): void {
    this.reveal();
    this.wake();
    // a camera still re-fitting a still layout swings with every 350 ms ease; one last fit, then it holds
    if (this.fitTimer !== null) {
      clearInterval(this.fitTimer);
      this.fitTimer = null;
      if (!this.touched) this.fit(this.reduced ? 0 : 350);
    }
  }

  /** The layout is worked ahead while the picture is held back: a few ticks of the simulation each frame, for as long as the picture waits. */
  private warmUp(g: Graph, nodes: number, ms: number): void {
    cancelAnimationFrame(this.warmFrame);
    const per = nodes <= 2000 ? 10 : nodes <= 8000 ? 4 : 2;
    const t0 = performance.now();
    const run = (): void => {
      if (this.dead || this.revealed || performance.now() - t0 >= ms) return;
      for (let k = 0; k < per; k++) g.step();
      this.warmFrame = requestAnimationFrame(run);
    };
    this.warmFrame = requestAnimationFrame(run);
  }

  /** The picture comes in. With reduced motion the layout is then held where it is: nothing moves on its own. */
  private reveal(): void {
    if (this.dead) return;
    if (this.revealTimer !== null) {
      clearTimeout(this.revealTimer);
      this.revealTimer = null;
    }
    cancelAnimationFrame(this.warmFrame);
    this.cosmos.style.opacity = "1";
    if (this.revealed) return;
    this.revealed = true;
    if (this.reduced) this.graph?.pause();
    this.wake();
  }

  /**
   * One frame of the names: written again only when what they are written from has changed (cosmos draws only while something moves; the names did
   * every frame), and the loop asks for no more frames once nothing has for IDLE_FRAMES: `wake` starts it again.
   */
  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (this.dead || !this.active) return;
    const g = this.graph;
    const ink = this.ink;
    const load = this.load;
    if (g === null || ink === null || load === null) return;
    this.resize();
    const tracked = g.getTrackedPointPositionsMap({ nonBlocking: true });
    const fineOn = load.fine.length > 0;
    const k = g.getZoomLevel();
    if (fineOn && k >= FINE_K && now - this.sampleAt > 90) {
      this.sampleAt = now;
      this.sampled = g.getSampledPoints();
    }
    const key = this.keyOf(g, tracked, fineOn && k >= FINE_K);
    if (key === this.drawnKey) {
      if (++this.idle < IDLE_FRAMES) this.raf = requestAnimationFrame(this.frame);
      return;
    }
    this.drawnKey = key;
    this.idle = 0;
    this.raf = requestAnimationFrame(this.frame);
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    if (!this.revealed) return;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3.5;
    const placed: number[] = [];
    const place = (i: number, text: string, sx: number, sy: number, strong: boolean, pad: number, a: number): boolean => {
      const r = discRadius(load.nodes[i * 3 + 1], (load.nodes[i * 3 + 2] & 1) === 1) * this.sizeK;
      ctx.font = `${strong ? 600 : 500} ${NAME_SIZE}px system-ui, sans-serif`;
      const tw = ctx.measureText(text).width;
      const py = sy + r + 12;
      if (sx < -tw || sx > this.w + tw || py < 0 || py > this.h + 14) return false;
      const lx = Math.max(tw / 2 + 4, Math.min(this.w - tw / 2 - 4, sx));
      const x0 = lx - tw / 2 - pad;
      const x1 = lx + tw / 2 + pad;
      const y0 = py - 11 - pad / 2;
      const y1 = py + 3 + pad / 2;
      for (let j = 0; j < placed.length; j += 4) if (x0 < placed[j + 2] && x1 > placed[j] && y0 < placed[j + 3] && y1 > placed[j + 1]) return false;
      placed.push(x0, y0, x1, y1);
      ctx.globalAlpha = a * 0.9;
      ctx.strokeStyle = ink.halo;
      ctx.strokeText(text, lx, py);
      ctx.globalAlpha = a;
      ctx.fillStyle = ink.name;
      ctx.fillText(text, lx, py);
      return true;
    };
    const stepped = this.selected >= 0;
    for (const [i, text] of load.names) {
      if (stepped && !this.neighbours.has(i)) continue;
      const p = tracked.get(i);
      if (p === undefined) continue;
      const s = g.spaceToScreenPosition(p);
      place(i, text, s[0], s[1], (load.nodes[i * 3 + 2] & 1) === 1, fineOn ? NAME_PAD : 2, 1);
    }
    // fine names: once zoomed in far enough, newest first, each only where it has room
    if (fineOn && k >= FINE_K) {
      const fade = this.reduced ? 1 : Math.max(0, Math.min(1, (k - FINE_K) / (FINE_FULL - FINE_K)));
      const want = new Map<number, string>(load.fine);
      const { indices, positions } = this.sampled;
      let drawn = 0;
      // newest first: the order of `load.fine`, over the sampled points that are fine
      const at = new Map<number, number>();
      for (let s = 0; s < indices.length; s++) at.set(indices[s], s);
      for (const [i, text] of load.fine) {
        if (drawn >= FINE_MAX) break;
        const s = at.get(i);
        if (s === undefined || !want.has(i)) continue;
        if (stepped && !this.neighbours.has(i)) continue;
        const sc = g.spaceToScreenPosition([positions[s * 2], positions[s * 2 + 1]]);
        if (place(i, text, sc[0], sc[1], false, FINE_PAD, fade)) drawn++;
      }
    }
    ctx.globalAlpha = 1;
  };

  /** What the names are written from, as one string: the camera (two points through it), the size, the pick, the pages' places and the fine sample. */
  private keyOf(g: Graph, tracked: ReadonlyMap<number, [number, number]>, fine: boolean): string {
    const o = g.spaceToScreenPosition([0, 0]);
    const e = g.spaceToScreenPosition([1000, 1000]);
    let places = 0;
    for (const [i, p] of tracked) places += (i + 1) * (p[0] * 3.1 + p[1] * 1.7);
    let sampled = 0;
    if (fine) {
      const { indices, positions } = this.sampled;
      for (let s = 0; s < indices.length; s++) sampled += (indices[s] + 1) * (positions[s * 2] * 3.1 + positions[s * 2 + 1] * 1.7);
    }
    return `${o[0]},${o[1]},${e[0]},${e[1]}|${this.w}x${this.h}|${this.selected}|${this.revealed}|${tracked.size}:${places}|${fine ? `${this.sampled.indices.length}:${sampled}` : "-"}`;
  }

  stop(): void {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    if (this.fitTimer !== null) clearInterval(this.fitTimer);
    if (this.revealTimer !== null) clearTimeout(this.revealTimer);
    cancelAnimationFrame(this.warmFrame);
    this.throwing = null;
    const h = this.host;
    h.removeEventListener("pointerdown", this.onDown, true);
    h.removeEventListener("pointermove", this.onMove, true);
    h.removeEventListener("pointerup", this.onUp, true);
    h.removeEventListener("pointercancel", this.onUp, true);
    h.removeEventListener("mousedown", this.onBlock, true);
    h.removeEventListener("touchstart", this.onBlock, true);
    h.removeEventListener("dblclick", this.onDouble, true);
    try {
      this.graph?.destroy();
    } catch {
      // the context may already be gone with the page
    }
    this.graph = null;
    this.host.replaceChildren();
  }
}
