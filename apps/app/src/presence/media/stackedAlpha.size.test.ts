/**
 * A clear clip on the web is drawn at the size it shows at. The face in a header is at most 56 pt, and the clip is 540 px square: putting its halves
 * together at 540 px and copying 540 × 540 into the face's canvas every video frame was a full-size draw and copy for a picture a tenth of the size.
 * The page and its canvases are stood in here; the WebGL calls and the copy are recorded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Rec = { glCanvas: { width: number; height: number } | null; attrs: Record<string, unknown> | null; viewports: number[][]; copies: number[][] };
const rec: Rec = { glCanvas: null, attrs: null, viewports: [], copies: [] };

/** A WebGL context that compiles and links everything, recording the viewport it draws into. */
function gl(): unknown {
  const own: Record<string | symbol, unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    createShader: () => ({}),
    createProgram: () => ({}),
    createTexture: () => ({}),
    createBuffer: () => ({}),
    getAttribLocation: () => 0,
    viewport: (...a: number[]) => void rec.viewports.push(a),
  };
  return new Proxy(own, { get: (t, p) => (p in t ? t[p] : (t[p] = () => undefined)) });
}

/** The face's own canvas: laid out at `css` pt on a page of `dpr` device pixels to the point. */
function faceCanvas(css: number) {
  const ctx = new Proxy({ drawImage: (_img: unknown, ...a: number[]) => void rec.copies.push(a) } as Record<string | symbol, unknown>, {
    get: (t, p) => (p in t ? t[p] : (t[p] = () => undefined)),
  });
  return {
    width: 300,
    height: 150,
    clientWidth: css,
    clientHeight: css,
    getBoundingClientRect: () => ({ width: css, height: css, left: 0, top: 0, right: css, bottom: css }),
    getContext: () => ctx,
  };
}

/** The clip's <video>: 540 wide, its two halves 1080 tall. */
const video = { videoWidth: 540, videoHeight: 1080 } as unknown as HTMLVideoElement;

beforeEach(() => {
  vi.resetModules();
  rec.glCanvas = null;
  rec.attrs = null;
  rec.viewports = [];
  rec.copies = [];
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  vi.stubGlobal("devicePixelRatio", 2);
  vi.stubGlobal("document", {
    createElement: () => {
      const c = {
        width: 300,
        height: 150,
        getContext: (_kind: string, attrs: Record<string, unknown>) => {
          rec.attrs = attrs;
          return gl();
        },
      };
      rec.glCanvas = c;
      return c;
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a clear clip on the web", () => {
  // the break: the halves put together at the clip's own 540 px and copied whole into a canvas the size of the clip, for a 56 pt face
  it("puts its halves together, and copies them, at the size the face is drawn at", async () => {
    const { drawStacked } = await import("./stackedAlpha.web");
    const target = faceCanvas(56);
    expect(drawStacked(video, target as unknown as HTMLCanvasElement)).toBe(true);
    // 56 pt on a page of two device pixels to the point
    expect([target.width, target.height]).toEqual([112, 112]);
    expect([rec.glCanvas?.width, rec.glCanvas?.height]).toEqual([112, 112]);
    expect(rec.viewports.at(-1)).toEqual([0, 0, 112, 112]);
  });

  it("never draws larger than the clip itself, however large the face", async () => {
    const { drawStacked } = await import("./stackedAlpha.web");
    const target = faceCanvas(400);
    drawStacked(video, target as unknown as HTMLCanvasElement);
    expect([target.width, target.height]).toEqual([540, 540]);
  });

  // what is drawn is copied out in the same task, so the context need not keep its buffer between frames (a copy the browser makes every frame)
  it("asks for no preserved drawing buffer", async () => {
    const { drawStacked } = await import("./stackedAlpha.web");
    drawStacked(video, faceCanvas(56) as unknown as HTMLCanvasElement);
    expect(rec.attrs?.preserveDrawingBuffer).not.toBe(true);
  });
});

describe("a clear clip on the web, frame after frame", () => {
  /** A face canvas that counts its layout reads and its resizes; its box is `size()` pt now (an ancestor's scale can change it every frame). */
  function counted(size: () => number) {
    const n = { reads: 0, resizes: 0 };
    let w = 300;
    let h = 150;
    const ctx = new Proxy({} as Record<string | symbol, unknown>, { get: (t, p) => (p in t ? t[p] : (t[p] = () => undefined)) });
    const canvas = {
      get width() {
        return w;
      },
      set width(v: number) {
        n.resizes += 1;
        w = v;
      },
      get height() {
        return h;
      },
      set height(v: number) {
        h = v;
      },
      getBoundingClientRect: () => {
        n.reads += 1;
        const css = size();
        return { width: css, height: css, left: 0, top: 0, right: css, bottom: css };
      },
      getContext: () => ctx,
    };
    return { canvas: canvas as unknown as HTMLCanvasElement, n };
  }
  let now = 0;
  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // the break: the face's box was read on every video frame, a forced layout each time the page had changed (a reply streaming in)
  it("reads the face's box about once a second, not once a frame", async () => {
    const { drawStacked } = await import("./stackedAlpha.web");
    const { canvas, n } = counted(() => 56);
    // two seconds of a 24 fps clip
    for (let i = 0; i < 48; i++) {
      drawStacked(video, canvas);
      now += 1000 / 24;
    }
    expect(n.reads).toBeLessThanOrEqual(3);
    expect([canvas.width, canvas.height]).toEqual([112, 112]);
  });

  // the break: while an ancestor's scale moved (a bust zooming in), the face's canvas was resized on every frame, each a new, cleared buffer
  it("is not resized on every frame while its box grows, and ends at the box's size", async () => {
    const { drawStacked } = await import("./stackedAlpha.web");
    let k = 0;
    const { canvas, n } = counted(() => 56 * (1 + 0.55 * Math.min(1, k / 24)));
    for (; k < 72; k++) {
      drawStacked(video, canvas);
      now += 1000 / 24;
    }
    expect(n.resizes).toBeLessThanOrEqual(3);
    // 56 × 1.55 pt on a page of two device pixels to the point
    expect(canvas.width).toBe(174);
  });
});
