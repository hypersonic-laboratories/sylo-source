/**
 * Clear clips on the web and in the desktop app: a stacked-alpha video (the creature's premultiplied colour on top, its transparency below as
 * grey) drawn into a 2D canvas with the halves put together, so whatever is behind the canvas shows through.
 *
 * One WebGL context does the work for every clip on the page, and each clip's own canvas gets the result by `drawImage` (a GPU copy): a page
 * may hold only a handful of WebGL contexts (Chrome: 16), and the lab shows dozens of creatures at once.
 *
 * Both are done at the size the clip is shown at (its box on the page, in device pixels), never larger than the clip: a header's face is 56 pt, and the
 * halves put together and copied at the clip's own 540 px were ~20 times the pixels it shows. The frame's upload is the video's own size either way.
 * That size is read when the canvas is resized and about once a second besides (a zoom above it changes it unseen by a resize), never on every frame:
 * reading a box while the page changes (a reply streaming in) forces a layout.
 */

const VERTEX = `attribute vec2 p; varying vec2 uv; void main() { uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
// colour from the top half, alpha from the same point in the bottom half; a whisper of codec grain in the alpha is nothing
const FRAGMENT = `precision mediump float; uniform sampler2D t; varying vec2 uv;
void main() {
  vec4 c = texture2D(t, vec2(uv.x, uv.y * 0.5));
  float a = clamp((texture2D(t, vec2(uv.x, 0.5 + uv.y * 0.5)).r - 0.03) / 0.94, 0.0, 1.0);
  gl_FragColor = vec4(min(c.rgb, vec3(a)), a);
}`;

type Renderer = { canvas: HTMLCanvasElement; gl: WebGLRenderingContext; texture: WebGLTexture };

/** How long a face's drawn size is trusted before it is read again (ms), when no resize says it changed. */
const SIZE_MS = 1000;
/** Each face canvas's drawn size in device pixels and when it was read; a resize of the canvas forgets it. */
const sizes = new WeakMap<HTMLCanvasElement, { w: number; h: number; at: number }>();
const watched = new WeakSet<HTMLCanvasElement>();
let resizes: ResizeObserver | null | undefined;

/** The size `target` is drawn at (its box, any zoom above it included, in device pixels), never larger than the clip: read rarely, as above. */
function drawnSize(target: HTMLCanvasElement, vw: number, vh: number): { w: number; h: number } {
  const now = performance.now();
  const held = sizes.get(target);
  if (held && now - held.at < SIZE_MS) return held;
  if (resizes === undefined)
    resizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((all) => all.forEach((e) => sizes.delete(e.target as HTMLCanvasElement)));
  if (resizes && !watched.has(target)) {
    watched.add(target);
    resizes.observe(target);
  }
  // its box includes any zoom above it (a bust's 1.55): the pixels it really covers; a box not laid out yet draws at the clip's size
  const box = target.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const size = { w: Math.min(vw, Math.ceil(box.width * dpr)) || vw, h: Math.min(vh, Math.ceil(box.height * dpr)) || vh, at: now };
  sizes.set(target, size);
  return size;
}
let renderer: Renderer | null | undefined;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
}

/** The page's one renderer, made on first use; null where there is no WebGL (the clip then shows its still alone). */
function shared(): Renderer | null {
  if (renderer !== undefined) return renderer;
  renderer = null;
  const canvas = document.createElement("canvas");
  // it grows to the largest clip drawn so far (`drawStacked`), so faces of two sizes never resize it back and forth
  canvas.width = 1;
  canvas.height = 1;
  // nothing is kept between frames: each draw is copied out in the same task, before the buffer is presented and cleared
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: false });
  if (!gl) return null;
  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  const texture = gl.createTexture();
  const quad = gl.createBuffer();
  if (!vs || !fs || !program || !texture || !quad) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  renderer = { canvas, gl, texture };
  return renderer;
}

/**
 * Draw `video`'s current frame, halves put together, into `target` (a 2D canvas laid out over the clip's square), at the size `target` is shown at
 * (never larger than the clip). False when it can't.
 */
export function drawStacked(video: HTMLVideoElement, target: HTMLCanvasElement): boolean {
  const r = shared();
  const ctx = target.getContext("2d");
  const vw = video.videoWidth;
  const vh = video.videoHeight / 2;
  if (!r || !ctx || vw === 0 || vh === 0) return false;
  const { w, h } = drawnSize(target, vw, vh);
  if (r.canvas.width < w || r.canvas.height < h) {
    r.canvas.width = Math.max(r.canvas.width, w);
    r.canvas.height = Math.max(r.canvas.height, h);
  }
  if (target.width !== w || target.height !== h) {
    target.width = w;
    target.height = h;
  }
  const { gl } = r;
  // drawn into the bottom-left w × h of the shared canvas (WebGL counts up from the bottom), which is its top-left at (0, height - h) for the copy
  gl.viewport(0, 0, w, h);
  gl.bindTexture(gl.TEXTURE_2D, r.texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(r.canvas, 0, r.canvas.height - h, w, h, 0, 0, w, h);
  return true;
}

/** Call `draw` for every new frame `video` shows: the engine's frame callback where it has one, else every animation frame. Returns a stop. */
export function everyFrame(video: HTMLVideoElement, draw: () => void): () => void {
  let live = true;
  const withFrames = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (id: number) => void };
  if (typeof withFrames.requestVideoFrameCallback === "function") {
    let id = 0;
    const tick = () => {
      if (!live) return;
      draw();
      id = withFrames.requestVideoFrameCallback?.(tick) ?? 0;
    };
    id = withFrames.requestVideoFrameCallback(tick);
    return () => {
      live = false;
      withFrames.cancelVideoFrameCallback?.(id);
    };
  }
  let raf = 0;
  const tick = () => {
    if (!live) return;
    draw();
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => {
    live = false;
    cancelAnimationFrame(raf);
  };
}
