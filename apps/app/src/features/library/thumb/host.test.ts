// The thumbnailer's host document: a page is only data to it. What it does with that data is run for real in a browser (the proof lane); what must hold
// whatever the page says is here.
import { describe, expect, it } from "vitest";

import {
  jobSource,
  scriptLiteral,
  THUMB_ASSET_MAX,
  THUMB_FIT,
  THUMB_HEADER_POLICY,
  THUMB_HOST,
  THUMB_PIXELS,
  THUMB_POLICY,
  THUMB_RENDERER,
  THUMB_SCRIPT,
  THUMB_SOURCE_MAX,
  thumbHostDocument,
} from "./host";
import { thumbHostUri } from "./host-uri";

// the app's tests have no Node types: the one module this needs, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { Script } = node.getBuiltinModule("node:vm") as { Script: new (code: string) => unknown };

const directives = (policy: string) =>
  new Map(
    policy.split(";").map((part) => {
      const [name = "", ...sources] = part.trim().split(/\s+/);
      return [name, sources] as const;
    }),
  );

describe("the host's policy", () => {
  it("lets in its own script and pictures held in data, and nothing from anywhere else", () => {
    const policy = directives(THUMB_POLICY);
    expect(policy.get("script-src")).toEqual(["'unsafe-inline'"]);
    expect(policy.get("img-src")).toEqual(["data:"]);
    for (const name of ["default-src", "connect-src", "frame-src", "child-src", "worker-src", "form-action", "base-uri", "object-src"])
      expect(policy.get(name), name).toEqual(["'none'"]);
    expect(THUMB_POLICY).not.toMatch(/unsafe-eval|blob:|https?:|\*/u);
    expect(THUMB_HEADER_POLICY).toBe(`sandbox allow-scripts; ${THUMB_POLICY}; frame-ancestors 'self'`);
  });
});

describe("the host's script", () => {
  it("compiles, and says its one thing once", () => {
    expect(() => new Script(THUMB_SCRIPT)).not.toThrow();
    expect(THUMB_SCRIPT.match(/parent\.postMessage\(message/gu)).toHaveLength(1);
    expect(THUMB_SCRIPT).toContain("if (done) { return; }");
  });
  it("parses the page inertly and never lets it run or load: no script, frame, link, handler or address that is not data", () => {
    expect(THUMB_SCRIPT).toContain('new DOMParser().parseFromString(html, "text/html")');
    for (const tag of ["script", "iframe", "object", "embed", "link", "meta", "base", "form", "noscript"])
      expect(THUMB_SCRIPT, tag).toMatch(new RegExp(`"[^"]*\\b${tag}\\b[^"]*"`, "u"));
    expect(THUMB_SCRIPT).toContain('lower.indexOf("on") === 0');
    expect(THUMB_SCRIPT).toContain("data:image\\/|#");
    // the page is never put into the host's own document, nor evaluated
    expect(THUMB_SCRIPT).not.toMatch(/innerHTML|document\.write|eval\(|new Function|insertAdjacentHTML|srcdoc/u);
    expect(THUMB_SCRIPT).toContain("new XMLSerializer()");
    expect(THUMB_SCRIPT).toContain('"data:image/svg+xml;charset=utf-8,"');
  });
  it("reads the size of every picture from its header before it is given to a decoder: the job's own, and those held in the page's markup and styles", () => {
    expect(THUMB_SCRIPT).toContain(THUMB_PIXELS);
    // a drawing and a picture are measured before they are laid out or decoded
    expect(THUMB_SCRIPT).toContain('if (!svgOk(source)) { throw new Error("size"); }');
    expect(THUMB_SCRIPT).toContain('if (!dataImageOk(source)) { throw new Error("size"); }');
    // a page's addresses are kept only when the picture is small enough, and its styles are cut the same way
    expect(THUMB_SCRIPT).toContain("!addressesOk(value)");
    expect(THUMB_SCRIPT).toContain("return capAddresses(String(text)");
    // it reads bytes and a declared size only
    expect(THUMB_PIXELS).not.toMatch(/innerHTML|eval\(|new Function|document\.|new Image/u);
  });
  it("takes its job from its parent window only, and only once (the web)", () => {
    expect(THUMB_SCRIPT).toContain("event.source !== parent");
    expect(THUMB_SCRIPT).toContain('removeEventListener("message", once)');
  });
});

describe("the web host page", () => {
  it("has its policy before its script, and the script once", () => {
    expect(THUMB_HOST.indexOf(`content="${THUMB_POLICY}"`)).toBeGreaterThan(0);
    expect(THUMB_HOST.indexOf(`content="${THUMB_POLICY}"`)).toBeLessThan(THUMB_HOST.indexOf("<script"));
    expect(THUMB_HOST.match(/<script>/gu)).toHaveLength(1);
  });
});

describe("the native host", () => {
  it("holds its one job as a literal no markup can close", () => {
    const evil = "</script><img src=x onerror=alert(1)>&amp;\u2028\u2029\"'\\";
    const literal = scriptLiteral({ id: "a", source: evil });
    expect(literal).not.toMatch(/[<>&\u2028\u2029]/u);
    expect(JSON.parse(literal)).toEqual({ id: "a", source: evil });
    const document = thumbHostDocument({ id: "a", source: evil });
    expect(document.match(/<\/script>/gu)).toHaveLength(2);
    expect(document).not.toContain("<img");
  });
  it("cuts a very large page to what the first screen needs", () => {
    const document = thumbHostDocument({ id: "a", source: "x".repeat(THUMB_SOURCE_MAX * 2) });
    expect(document.length).toBeLessThan(THUMB_SOURCE_MAX + 20_000);
  });
  it("takes a drawing or a picture whole or not at all, and a page cut to its first screen", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">${"<g/>".repeat(1000)}</svg>`;
    expect(jobSource("svg", svg)).toBe(svg);
    expect(jobSource("svg", "x".repeat(THUMB_ASSET_MAX + 1))).toBe("");
    expect(jobSource("image", "x".repeat(THUMB_ASSET_MAX + 1))).toBe("");
    expect(jobSource("page", "x".repeat(THUMB_SOURCE_MAX + 1))).toHaveLength(THUMB_SOURCE_MAX);
    expect(jobSource(undefined, "x".repeat(THUMB_SOURCE_MAX + 1))).toHaveLength(THUMB_SOURCE_MAX);
    expect(thumbHostDocument({ id: "a", kind: "svg", source: svg })).toContain('"kind":"svg"');
    expect(thumbHostDocument({ id: "a", source: "<p>x</p>" })).toContain('"kind":"page"');
  });
  it("is a data: address", () => {
    const uri = thumbHostUri({ id: "a", source: "<p>é</p>" });
    expect(uri.startsWith("data:text/html;charset=utf-8;base64,")).toBe(true);
    expect(new TextDecoder().decode(Uint8Array.from(atob(uri.split(",")[1] ?? ""), (c) => c.charCodeAt(0)))).toContain(
      "<p>é</p>".replace(/[<>]/gu, (c) => (c === "<" ? "\\u003c" : "\\u003e")),
    );
  });
});

describe("where a page's content is on its screen", () => {
  const { runInNewContext } = node.getBuiltinModule("node:vm") as { runInNewContext(code: string, context?: object): unknown };
  type Box = { x: number; y: number; w: number; h: number; bg: number[] } | null;
  const fitBox = runInNewContext(`${THUMB_FIT}; fitBox`) as (data: Uint8ClampedArray, w: number, h: number) => Box;
  /** A screen of one colour with rectangles of another on it. */
  const screen = (w: number, h: number, bg: number[], boxes: { x: number; y: number; w: number; h: number; c: number[] }[]) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([...bg, 255], i * 4);
    for (const b of boxes) for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) data.set([...b.c, 255], (y * w + x) * 4);
    return data;
  };

  it("is the box round everything that is not the colour of the edge, whatever that colour is", () => {
    expect(fitBox(screen(100, 100, [255, 255, 255], [{ x: 10, y: 12, w: 20, h: 30, c: [0, 0, 0] }]), 100, 100)).toMatchObject({ x: 10, y: 12, w: 20, h: 30 });
    expect(fitBox(screen(100, 100, [10, 10, 30], [{ x: 40, y: 40, w: 30, h: 30, c: [240, 240, 240] }]), 100, 100)).toMatchObject({
      x: 40,
      y: 40,
      w: 30,
      h: 30,
      bg: [10, 10, 30],
    });
  });

  it("is nothing for a page that fills its screen, or has no one colour at its edge, or nothing on it", () => {
    expect(fitBox(screen(100, 100, [255, 255, 255], [{ x: 2, y: 2, w: 96, h: 40, c: [0, 0, 0] }]), 100, 100)).toBeNull();
    expect(fitBox(screen(100, 100, [255, 255, 255], [{ x: 4, y: 4, w: 30, h: 94, c: [0, 0, 0] }]), 100, 100)).toBeNull();
    expect(fitBox(screen(100, 100, [255, 255, 255], []), 100, 100)).toBeNull();
    // an edge of two colours (a gradient) has no ground to take away
    const split = screen(100, 100, [255, 255, 255], [{ x: 0, y: 0, w: 50, h: 100, c: [0, 0, 0] }]);
    expect(fitBox(split, 100, 100)).toBeNull();
  });

  it("finds a lone small icon: a 24 px glyph on a 960 px screen (12 px in the 480 px probe) gets its box, so it is scaled to fill the tile", () => {
    const box = fitBox(screen(480, 480, [255, 255, 255], [{ x: 230, y: 236, w: 12, h: 12, c: [20, 20, 20] }]), 480, 480);
    expect(box).toMatchObject({ x: 230, y: 236, w: 12, h: 12 });
  });

  it("is the one fit for a page, a drawing and a picture: each is laid on the same screen and probed, scaled and centred the same way", () => {
    expect(THUMB_SCRIPT).toContain("function layoutOf(img, kind)");
    expect(THUMB_SCRIPT).toContain("contentOf(img, lay)");
    expect(THUMB_SCRIPT.match(/fitBox\(/gu)).toHaveLength(2);
    // a drawing is a page that holds it (parsed and cleaned like one), never handed to a decoder on its own: its own size, or none, does not matter
    expect(THUMB_SCRIPT).toContain("src = pageSource(drawingPage(source));");
    // a picture's address is only taken as a picture
    expect(THUMB_SCRIPT).toContain('source.indexOf("data:image/") !== 0');
    // a lone 24 px glyph is scaled to fill the tile: the cap on the scale is above (tile / glyph with its padding) and the padding is small and proportional
    const magnify = Number(/var MAGNIFY = (\d+);/u.exec(THUMB_SCRIPT)?.[1]);
    expect(magnify).toBeGreaterThanOrEqual(12);
    expect(THUMB_SCRIPT).toContain("var pad = Math.max(4, Math.round(Math.max(box.w, box.h) * k * 0.06));");
  });

  it("is in the host's script, the same text, and the tile fits what it finds to the tile and centres it", () => {
    expect(THUMB_SCRIPT).toContain(THUMB_FIT);
    expect(THUMB_SCRIPT).toContain("fitBox(pctx.getImageData");
    expect(THUMB_SCRIPT).toContain("ctx.setTransform(scale");
    // no page markup is reached by it: it reads pixels only
    expect(THUMB_FIT).not.toMatch(/innerHTML|eval\(|new Function|document\./u);
  });
});

describe("the renderer's version", () => {
  const { createHash } = node.getBuiltinModule("node:crypto") as { createHash(kind: string): { update(text: string): { digest(form: string): string } } };
  /**
   * Each renderer version and the hash of the script that drew it. A change to THUMB_SCRIPT is a new renderer: add the next number to THUMB_RENDERER and a
   * line here (never edit an old line). A thumbnail kept under a lower number is then drawn again, on every device, with nothing wiped by hand.
   */
  const RENDERERS: Record<number, string> = {
    2: "386027005f0ade56",
    3: "97db13f515c89279",
    // 4: a picture's size is read from its header before a decoder is given it (./pixel-cap.ts, THUMB_PIXELS)
    4: "c46eed493b197b7c",
  };

  it("goes up with any change to the script: the hash of today's script is the one on record for THUMB_RENDERER", () => {
    const hash = createHash("sha256").update(THUMB_SCRIPT).digest("hex").slice(0, 16);
    expect(RENDERERS[THUMB_RENDERER], `THUMB_SCRIPT changed (hash ${hash}): bump THUMB_RENDERER and record ${THUMB_RENDERER + 1}: "${hash}"`).toBe(hash);
    expect(Math.max(...Object.keys(RENDERERS).map(Number))).toBe(THUMB_RENDERER);
  });
});
