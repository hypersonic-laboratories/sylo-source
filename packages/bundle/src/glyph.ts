// Nav glyphs of the bundle standard (docs/specs/bundle/v1.md, rules 17 to 21): a closed subset of SVG that is checked, measured and rewritten to one
// normal form, which is what a device draws. Nothing outside the subset is ever read, so a glyph cannot carry script, style, a link or an image.

export interface GlyphProblem {
  readonly rule: number;
  readonly message: string;
}
export type GlyphResult = { readonly ok: true; readonly svg: string } | { readonly ok: false; readonly problems: readonly GlyphProblem[] };
export type GlyphState = "idle" | "selected" | "inactive";

export const GLYPH_MAX_BYTES = 4096;
export const GLYPH_MAX_COMMANDS = 400;
const BOX_MIN = 1.25;
const BOX_MAX = 22.75;
const STROKE = 1.75;

const PRESENTATION = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "fill-rule"] as const;
const GEOMETRY: Readonly<Record<string, readonly string[]>> = {
  path: ["d"],
  circle: ["cx", "cy", "r"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  polyline: ["points"],
  ellipse: ["cx", "cy", "rx", "ry"],
  g: [],
};

interface Node {
  readonly tag: string;
  readonly attrs: Map<string, string>;
  readonly children: Node[];
}

class Bad extends Error {
  readonly rule: number;
  constructor(rule: number, message: string) {
    super(message);
    this.rule = rule;
  }
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over the tags, so each bad shape is refused where it is seen
function parse(source: string): Node {
  const root: Node = { tag: "#root", attrs: new Map(), children: [] };
  const stack: Node[] = [root];
  let covered = 0;
  for (const match of source.matchAll(/<([^<>]*)>|([^<>]+)/g)) {
    if (match.index !== covered) {
      throw new Bad(18, "a stray < or > in a glyph");
    }
    covered += match[0].length;
    if (match[2] !== undefined) {
      if (match[2].trim() !== "") {
        throw new Bad(18, "text in a glyph");
      }
      continue;
    }
    const inner = (match[1] ?? "").trim();
    if (inner.startsWith("/")) {
      const open = stack.pop();
      if (open === undefined || stack.length === 0 || open.tag !== inner.slice(1).trim()) {
        throw new Bad(18, "a closing tag that matches no opening tag");
      }
      continue;
    }
    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1).trim() : inner;
    const named = body.match(/^([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z:-]+\s*=\s*"[^"<>]*")*)\s*$/);
    if (named === null || named[1] === undefined) {
      throw new Bad(18, "markup outside the subset (a comment, declaration, entity or single-quoted attribute)");
    }
    const node: Node = { tag: named[1], attrs: new Map(), children: [] };
    for (const attr of (named[2] ?? "").matchAll(/([a-zA-Z:-]+)\s*=\s*"([^"]*)"/g)) {
      const name = attr[1] ?? "";
      if (node.attrs.has(name)) {
        throw new Bad(18, `attribute ${name} twice`);
      }
      node.attrs.set(name, attr[2] ?? "");
    }
    (stack[stack.length - 1] as Node).children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }
  if (stack.length !== 1) {
    throw new Bad(18, "a tag that is not closed");
  }
  return root;
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A number of the glyph's own, finite and within a few viewBox widths, so no arithmetic on it can overflow into NaN and slip past the box check. */
function read(text: string): number {
  const value = Number(text);
  if (!Number.isFinite(value) || Math.abs(value) > 1000) {
    throw new Bad(18, "a number is within -1000 and 1000");
  }
  return value;
}

function num(node: Node, name: string): number {
  const raw = node.attrs.get(name);
  if (raw === undefined || !NUMBER.test(raw.trim())) {
    throw new Bad(18, `${node.tag} ${name} is not a plain number`);
  }
  return read(raw);
}

function optional(node: Node, name: string): number {
  return node.attrs.has(name) ? num(node, name) : 0;
}

/** Numbers to three decimals, no trailing zeros. */
function fmt(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function grow(box: Box, x: number, y: number): void {
  box.minX = Math.min(box.minX, x);
  box.maxX = Math.max(box.maxX, x);
  box.minY = Math.min(box.minY, y);
  box.maxY = Math.max(box.maxY, y);
}

/** The command a run of extra numbers repeats: after a move it is a line. */
function implied(last: string): string {
  if (last === "M") {
    return "L";
  }
  return last === "m" ? "l" : last;
}

const ARITY: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** Reads a path's data into absolute segments, growing `box` by sampled curve points. Returns the number of commands and the normalized text. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a path is read as one state machine over its commands; splitting it hides the shared position and control point
function walkPath(d: string, box: Box): { commands: number; text: string } {
  const tokens = d.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [];
  if (tokens.join("").length === 0 || d.replace(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[\s,]/g, "") !== "") {
    throw new Bad(18, "path data holds something but commands and numbers");
  }
  let at = 0;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtl: [number, number] | undefined;
  let lastCmd = "";
  let commands = 0;
  const out: string[] = [];
  let started = false;
  const point = (x: number, y: number): void => {
    grow(box, x, y);
    cx = x;
    cy = y;
  };
  while (at < tokens.length) {
    let cmd = tokens[at] as string;
    if (/^[a-zA-Z]$/.test(cmd)) {
      at += 1;
    } else if (lastCmd !== "" && lastCmd.toUpperCase() !== "Z") {
      cmd = implied(lastCmd);
    } else {
      throw new Bad(18, "numbers with no command");
    }
    const upper = cmd.toUpperCase();
    const arity = ARITY[upper];
    if (arity === undefined) {
      throw new Bad(18, `path command ${cmd} is outside the subset`);
    }
    if (!started && upper !== "M") {
      throw new Bad(18, "a path begins with M");
    }
    started = true;
    const relative = cmd !== upper;
    const args: number[] = [];
    for (let i = 0; i < arity; i += 1) {
      const raw = tokens[at];
      if (raw === undefined || /^[a-zA-Z]$/.test(raw)) {
        throw new Bad(18, `path command ${cmd} lacks numbers`);
      }
      args.push(read(raw));
      at += 1;
    }
    commands += 1;
    if (commands > GLYPH_MAX_COMMANDS) {
      throw new Bad(21, `more than ${GLYPH_MAX_COMMANDS} path commands`);
    }
    const ox = relative ? cx : 0;
    const oy = relative ? cy : 0;
    const a = (i: number): number => args[i] as number;
    let written = args.map(fmt);
    switch (upper) {
      case "M":
        point(a(0) + ox, a(1) + oy);
        sx = cx;
        sy = cy;
        lastCtl = undefined;
        break;
      case "L":
        point(a(0) + ox, a(1) + oy);
        lastCtl = undefined;
        break;
      case "H":
        point(a(0) + (relative ? cx : 0), cy);
        lastCtl = undefined;
        break;
      case "V":
        point(cx, a(0) + (relative ? cy : 0));
        lastCtl = undefined;
        break;
      case "C":
      case "S": {
        const [x0, y0] = [cx, cy];
        let x1: number;
        let y1: number;
        let rest = 0;
        if (upper === "C") {
          x1 = a(0) + ox;
          y1 = a(1) + oy;
          rest = 2;
        } else {
          x1 = lastCtl !== undefined && "CS".includes(lastCmd.toUpperCase()) ? 2 * cx - lastCtl[0] : cx;
          y1 = lastCtl !== undefined && "CS".includes(lastCmd.toUpperCase()) ? 2 * cy - lastCtl[1] : cy;
        }
        const x2 = a(rest) + ox;
        const y2 = a(rest + 1) + oy;
        const x3 = a(rest + 2) + ox;
        const y3 = a(rest + 3) + oy;
        for (let t = 0; t <= 32; t += 1) {
          const u = t / 32;
          const m = 1 - u;
          grow(box, m ** 3 * x0 + 3 * m * m * u * x1 + 3 * m * u * u * x2 + u ** 3 * x3, m ** 3 * y0 + 3 * m * m * u * y1 + 3 * m * u * u * y2 + u ** 3 * y3);
        }
        lastCtl = [x2, y2];
        point(x3, y3);
        break;
      }
      case "Q":
      case "T": {
        const [x0, y0] = [cx, cy];
        let x1: number;
        let y1: number;
        let rest = 0;
        if (upper === "Q") {
          x1 = a(0) + ox;
          y1 = a(1) + oy;
          rest = 2;
        } else {
          x1 = lastCtl !== undefined && "QT".includes(lastCmd.toUpperCase()) ? 2 * cx - lastCtl[0] : cx;
          y1 = lastCtl !== undefined && "QT".includes(lastCmd.toUpperCase()) ? 2 * cy - lastCtl[1] : cy;
        }
        const x2 = a(rest) + ox;
        const y2 = a(rest + 1) + oy;
        for (let t = 0; t <= 32; t += 1) {
          const u = t / 32;
          const m = 1 - u;
          grow(box, m * m * x0 + 2 * m * u * x1 + u * u * x2, m * m * y0 + 2 * m * u * y1 + u * u * y2);
        }
        lastCtl = [x1, y1];
        point(x2, y2);
        break;
      }
      case "A": {
        const x2 = a(5) + ox;
        const y2 = a(6) + oy;
        sampleArc(box, cx, cy, a(0), a(1), a(2), a(3) !== 0, a(4) !== 0, x2, y2);
        written = [fmt(a(0)), fmt(a(1)), fmt(a(2)), a(3) !== 0 ? "1" : "0", a(4) !== 0 ? "1" : "0", fmt(a(5)), fmt(a(6))];
        point(x2, y2);
        lastCtl = undefined;
        break;
      }
      default:
        point(sx, sy);
        lastCtl = undefined;
    }
    lastCmd = cmd;
    out.push(`${cmd}${written.join(" ")}`);
  }
  return { commands, text: out.join("") };
}

/** Samples an elliptical arc (SVG 1.1 appendix F.6.5) into `box`. */
function sampleArc(
  box: Box,
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  degrees: number,
  large: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
): void {
  grow(box, x2, y2);
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if ((x1 === x2 && y1 === y2) || rx === 0 || ry === 0) {
    return;
  }
  const phi = (degrees * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosP * dx + sinP * dy;
  const y1p = -sinP * dx + cosP * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const top = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, top / den));
  const cxp = (co * rx * y1p) / ry;
  const cyp = (-co * ry * x1p) / rx;
  const cxc = cosP * cxp - sinP * cyp + (x1 + x2) / 2;
  const cyc = sinP * cxp + cosP * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number): number => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const start = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) {
    delta -= 2 * Math.PI;
  } else if (sweep && delta < 0) {
    delta += 2 * Math.PI;
  }
  for (let t = 0; t <= 64; t += 1) {
    const theta = start + (delta * t) / 64;
    grow(box, cxc + rx * Math.cos(theta) * cosP - ry * Math.sin(theta) * sinP, cyc + rx * Math.cos(theta) * sinP + ry * Math.sin(theta) * cosP);
  }
}

type Paint = { fill?: string; stroke?: string; width?: string; cap?: string; join?: string; rule?: string };

function paintOf(node: Node, inherited: Paint): Paint {
  const own: Paint = { ...inherited };
  const set = (name: string, key: keyof Paint): void => {
    const value = node.attrs.get(name);
    if (value !== undefined) {
      own[key] = value.trim();
    }
  };
  set("fill", "fill");
  set("stroke", "stroke");
  set("stroke-width", "width");
  set("stroke-linecap", "cap");
  set("stroke-linejoin", "join");
  set("fill-rule", "rule");
  return own;
}

/** Checks one glyph and answers its normal form. `state` says which house-style rule (rule 19) it answers to. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the glyph rules are checked in one walk so every problem names the rule it breaks
export function checkGlyph(source: string, state: GlyphState): GlyphResult {
  const problems: GlyphProblem[] = [];
  try {
    if (new TextEncoder().encode(source).length > GLYPH_MAX_BYTES) {
      throw new Bad(21, `more than ${GLYPH_MAX_BYTES} bytes`);
    }
    const tree = parse(source);
    const svg = tree.children[0];
    if (tree.children.length !== 1 || svg === undefined || svg.tag !== "svg") {
      throw new Bad(18, "one svg element is the root");
    }
    for (const name of svg.attrs.keys()) {
      if (name !== "viewBox" && name !== "xmlns") {
        throw new Bad(18, `svg attribute ${name} is outside the subset`);
      }
    }
    if (
      svg.attrs
        .get("viewBox")
        ?.trim()
        .split(/[\s,]+/)
        .join(" ") !== "0 0 24 24"
    ) {
      throw new Bad(18, 'the viewBox is "0 0 24 24"');
    }
    if (svg.attrs.has("xmlns") && svg.attrs.get("xmlns") !== "http://www.w3.org/2000/svg") {
      throw new Bad(18, "xmlns is the SVG namespace");
    }
    const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    let commands = 0;
    let shapes = 0;
    let filledShapes = 0;
    const lines: string[] = [];
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one switch per element kind, each measured and normalized where it is read
    const visit = (node: Node, inherited: Paint, depth: number): void => {
      if (depth > 4) {
        throw new Bad(18, "groups nest at most 3 deep");
      }
      const allowedGeometry = GEOMETRY[node.tag];
      if (allowedGeometry === undefined) {
        throw new Bad(18, `element ${node.tag} is outside the subset`);
      }
      for (const [name, value] of node.attrs) {
        if (!(allowedGeometry.includes(name) || (PRESENTATION as readonly string[]).includes(name))) {
          throw new Bad(18, `${node.tag} attribute ${name} is outside the subset`);
        }
        if ((name === "fill" || name === "stroke") && value.trim() !== "none" && value.trim() !== "currentColor") {
          throw new Bad(18, `${name} is none or currentColor`);
        }
        if (name === "fill-rule" && value.trim() !== "evenodd" && value.trim() !== "nonzero") {
          throw new Bad(18, "fill-rule is evenodd or nonzero");
        }
        if (name === "stroke-linecap" && !["round", "butt", "square"].includes(value.trim())) {
          throw new Bad(18, "stroke-linecap is round, butt or square");
        }
        if (name === "stroke-linejoin" && !["round", "miter", "bevel"].includes(value.trim())) {
          throw new Bad(18, "stroke-linejoin is round, miter or bevel");
        }
      }
      const paint = paintOf(node, inherited);
      if (node.tag === "g") {
        const inner: string[] = [];
        const before = lines.length;
        for (const child of node.children) {
          visit(child, paint, depth + 1);
        }
        const body = lines.splice(before);
        inner.push(...body);
        lines.push(`<g${attrText(node, [])}>${inner.join("")}</g>`);
        return;
      }
      if (node.children.length > 0) {
        throw new Bad(18, `${node.tag} holds no children`);
      }
      shapes += 1;
      const normal: Array<[string, string]> = [];
      switch (node.tag) {
        case "path": {
          const walked = walkPath(node.attrs.get("d") ?? "", box);
          commands += walked.commands;
          if (commands > GLYPH_MAX_COMMANDS) {
            throw new Bad(21, `more than ${GLYPH_MAX_COMMANDS} path commands`);
          }
          normal.push(["d", walked.text]);
          break;
        }
        case "circle": {
          const [x, y, r] = [num(node, "cx"), num(node, "cy"), num(node, "r")];
          if (r <= 0) {
            throw new Bad(18, "circle r is above 0");
          }
          grow(box, x - r, y - r);
          grow(box, x + r, y + r);
          normal.push(["cx", fmt(x)], ["cy", fmt(y)], ["r", fmt(r)]);
          break;
        }
        case "ellipse": {
          const [x, y, rx, ry] = [num(node, "cx"), num(node, "cy"), num(node, "rx"), num(node, "ry")];
          if (rx <= 0 || ry <= 0) {
            throw new Bad(18, "ellipse radii are above 0");
          }
          grow(box, x - rx, y - ry);
          grow(box, x + rx, y + ry);
          normal.push(["cx", fmt(x)], ["cy", fmt(y)], ["rx", fmt(rx)], ["ry", fmt(ry)]);
          break;
        }
        case "rect": {
          const [x, y, w, h] = [optional(node, "x"), optional(node, "y"), num(node, "width"), num(node, "height")];
          if (w <= 0 || h <= 0) {
            throw new Bad(18, "rect size is above 0");
          }
          grow(box, x, y);
          grow(box, x + w, y + h);
          normal.push(["x", fmt(x)], ["y", fmt(y)], ["width", fmt(w)], ["height", fmt(h)]);
          for (const name of ["rx", "ry"]) {
            if (node.attrs.has(name)) {
              normal.push([name, fmt(num(node, name))]);
            }
          }
          break;
        }
        case "line": {
          const [x1, y1, x2, y2] = [num(node, "x1"), num(node, "y1"), num(node, "x2"), num(node, "y2")];
          grow(box, x1, y1);
          grow(box, x2, y2);
          normal.push(["x1", fmt(x1)], ["y1", fmt(y1)], ["x2", fmt(x2)], ["y2", fmt(y2)]);
          break;
        }
        default: {
          const values = (node.attrs.get("points") ?? "").trim().split(/[\s,]+/);
          if (values.length < 4 || values.length % 2 !== 0 || values.some((value) => !NUMBER.test(value))) {
            throw new Bad(18, "polyline points are pairs of plain numbers");
          }
          for (let i = 0; i < values.length; i += 2) {
            grow(box, read(values[i] ?? ""), read(values[i + 1] ?? ""));
          }
          normal.push(["points", values.map((value) => fmt(read(value))).join(" ")]);
        }
      }
      const filled = paint.fill === "currentColor";
      const stroked = paint.stroke === "currentColor";
      if (filled) {
        filledShapes += 1;
      }
      if (stroked) {
        if (paint.width === undefined || !NUMBER.test(paint.width) || Number(paint.width) !== STROKE) {
          throw new Bad(19, `a stroked element has stroke-width ${STROKE}`);
        }
        if (paint.cap !== "round" || paint.join !== "round") {
          throw new Bad(19, "a stroked element has round caps and joins");
        }
      }
      if (state === "selected") {
        if ((!filled && !stroked) || paint.fill === undefined) {
          throw new Bad(19, "a selected glyph element is filled with currentColor or has fill none, and is filled or stroked with currentColor");
        }
      } else if (paint.fill !== "none" || !stroked) {
        throw new Bad(19, "an idle or inactive glyph element is stroked with currentColor and has fill none");
      }
      lines.push(`<${node.tag}${attrText(node, normal)}/>`);
    };
    for (const child of svg.children) {
      visit(child, {}, 1);
    }
    if (shapes === 0) {
      throw new Bad(18, "a glyph draws something");
    }
    if (state === "selected" && filledShapes === 0) {
      throw new Bad(19, "a selected glyph is solid: some element is filled with currentColor");
    }
    if (!(box.minX >= BOX_MIN && box.minY >= BOX_MIN && box.maxX <= BOX_MAX && box.maxY <= BOX_MAX)) {
      throw new Bad(20, `the drawing (${fmt(box.minX)}, ${fmt(box.minY)}) to (${fmt(box.maxX)}, ${fmt(box.maxY)}) leaves ${BOX_MIN} to ${BOX_MAX}`);
    }
    return { ok: true, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${lines.join("")}</svg>` };
  } catch (error) {
    if (error instanceof Bad) {
      problems.push({ rule: error.rule, message: error.message });
      return { ok: false, problems };
    }
    throw error;
  }
}

/** Presentation attributes in a fixed order after the geometry, which the caller has already normalized. */
function attrText(node: Node, geometry: ReadonlyArray<[string, string]>): string {
  const parts = geometry.map(([name, value]) => ` ${name}="${value}"`);
  for (const name of PRESENTATION) {
    const value = node.attrs.get(name);
    if (value !== undefined) {
      if (name === "stroke-width" && !NUMBER.test(value.trim())) {
        throw new Bad(18, "stroke-width is a plain number");
      }
      parts.push(` ${name}="${name === "stroke-width" ? fmt(read(value)) : value.trim()}"`);
    }
  }
  return parts.join("");
}
