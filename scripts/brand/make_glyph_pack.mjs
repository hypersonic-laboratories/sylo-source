#!/usr/bin/env node
// biome-ignore-all lint: a build script run by hand to regenerate two data files, not shipped code
// biome-ignore-all format: the path walker is kept in dense one-line cases beside the SVG spec's command letters
// Builds the pod apps' nav glyph pack from Phosphor Icons (MIT, @phosphor-icons/core 2.1.1): one outline (idle) and one solid (selected) form per name in
// scripts/brand/glyph-pack/names.txt, each cropped by its own viewBox so every glyph has the same optical size and padding on the 24 box, with the outline
// thickened to the house stroke of 1.75. Output is static data in the repo (no runtime dependency):
//   packages/bundle/src/glyph-pack-index.ts   ids, categories, search words (Workers and Node: the checker and `sylo bundle glyphs`)
//   apps/app/src/design/glyphs/pod-pack.ts    the drawings (the app only)
// Run:  node scripts/brand/make_glyph_pack.mjs <unpacked @phosphor-icons/core dir>   (`npm pack @phosphor-icons/core@2.1.1`, then extract it)
//       add --check to fail when the committed outputs differ.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const check = args.includes("--check");
const core = args.find((a) => !a.startsWith("--"));
if (core === undefined) {
  console.error("usage: make_glyph_pack.mjs [--check] <unpacked @phosphor-icons/core dir>");
  process.exit(2);
}

const CUTOUT_FILLS = new Set(["chart-line", "chart-line-up", "chart-scatter"]);
const HOUSE = 1.75;
const PHOSPHOR_STROKE = 16; // the regular weight, on the 256 grid
const GRID = 256;
const BOX = 24;

/** Sampled bounding box of path data (absolute and relative M L H V C S Q T A Z). */
function pathBox(d) {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const grow = (x, y) => {
    box.x0 = Math.min(box.x0, x);
    box.x1 = Math.max(box.x1, x);
    box.y0 = Math.min(box.y0, y);
    box.y1 = Math.max(box.y1, y);
  };
  let i = 0;
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i])) i++;
  };
  const num = () => {
    skip();
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(d.slice(i));
    if (!m) throw new Error(`bad number at ${i} in ${d.slice(i, i + 20)}`);
    i += m[0].length;
    return Number(m[0]);
  };
  const flag = () => {
    skip();
    const c = d[i++];
    return c === "1";
  };
  let cx = 0,
    cy = 0,
    sx = 0,
    sy = 0,
    cmd = "",
    lastC = null,
    lastQ = null;
  while (true) {
    skip();
    if (i >= d.length) break;
    if (/[a-zA-Z]/.test(d[i])) cmd = d[i++];
    else if (cmd === "M") cmd = "L";
    else if (cmd === "m") cmd = "l";
    const rel = cmd === cmd.toLowerCase();
    const up = cmd.toUpperCase();
    const ox = rel ? cx : 0,
      oy = rel ? cy : 0;
    if (up === "Z") {
      cx = sx;
      cy = sy;
      lastC = lastQ = null;
      continue;
    }
    if (up === "M") {
      cx = num() + ox;
      cy = num() + oy;
      sx = cx;
      sy = cy;
      grow(cx, cy);
      lastC = lastQ = null;
    } else if (up === "L") {
      cx = num() + ox;
      cy = num() + oy;
      grow(cx, cy);
      lastC = lastQ = null;
    } else if (up === "H") {
      cx = num() + (rel ? cx : 0);
      grow(cx, cy);
      lastC = lastQ = null;
    } else if (up === "V") {
      cy = num() + (rel ? cy : 0);
      grow(cx, cy);
      lastC = lastQ = null;
    } else if (up === "C" || up === "S") {
      let x1, y1;
      if (up === "C") {
        x1 = num() + ox;
        y1 = num() + oy;
      } else {
        x1 = lastC ? 2 * cx - lastC[0] : cx;
        y1 = lastC ? 2 * cy - lastC[1] : cy;
      }
      const x2 = num() + ox,
        y2 = num() + oy,
        x3 = num() + ox,
        y3 = num() + oy;
      for (let t = 0; t <= 40; t++) {
        const u = t / 40,
          m = 1 - u;
        grow(m ** 3 * cx + 3 * m * m * u * x1 + 3 * m * u * u * x2 + u ** 3 * x3, m ** 3 * cy + 3 * m * m * u * y1 + 3 * m * u * u * y2 + u ** 3 * y3);
      }
      lastC = [x2, y2];
      lastQ = null;
      cx = x3;
      cy = y3;
    } else if (up === "Q" || up === "T") {
      let x1, y1;
      if (up === "Q") {
        x1 = num() + ox;
        y1 = num() + oy;
      } else {
        x1 = lastQ ? 2 * cx - lastQ[0] : cx;
        y1 = lastQ ? 2 * cy - lastQ[1] : cy;
      }
      const x2 = num() + ox,
        y2 = num() + oy;
      for (let t = 0; t <= 40; t++) {
        const u = t / 40,
          m = 1 - u;
        grow(m * m * cx + 2 * m * u * x1 + u * u * x2, m * m * cy + 2 * m * u * y1 + u * u * y2);
      }
      lastQ = [x1, y1];
      lastC = null;
      cx = x2;
      cy = y2;
    } else if (up === "A") {
      const rx0 = num(),
        ry0 = num(),
        rot = num(),
        large = flag(),
        sweep = flag();
      const x2 = num() + ox,
        y2 = num() + oy;
      arc(grow, cx, cy, rx0, ry0, rot, large, sweep, x2, y2);
      cx = x2;
      cy = y2;
      lastC = lastQ = null;
    } else throw new Error(`path command ${cmd}`);
  }
  return box;
}

function arc(grow, x1, y1, rxIn, ryIn, deg, large, sweep, x2, y2) {
  grow(x2, y2);
  let rx = Math.abs(rxIn),
    ry = Math.abs(ryIn);
  if ((x1 === x2 && y1 === y2) || rx === 0 || ry === 0) return;
  const phi = (deg * Math.PI) / 180,
    cp = Math.cos(phi),
    sp = Math.sin(phi);
  const dx = (x1 - x2) / 2,
    dy = (y1 - y2) / 2;
  const xp = cp * dx + sp * dy,
    yp = -sp * dx + cp * dy;
  const lam = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lam > 1) {
    rx *= Math.sqrt(lam);
    ry *= Math.sqrt(lam);
  }
  const top = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const den = rx * rx * yp * yp + ry * ry * xp * xp;
  const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, top / den));
  const cxp = (co * rx * yp) / ry,
    cyp = (-co * ry * xp) / rx;
  const cxc = cp * cxp - sp * cyp + (x1 + x2) / 2,
    cyc = sp * cxp + cp * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const start = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let delta = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  else if (sweep && delta < 0) delta += 2 * Math.PI;
  for (let t = 0; t <= 80; t++) {
    const th = start + (delta * t) / 80;
    grow(cxc + rx * Math.cos(th) * cp - ry * Math.sin(th) * sp, cyc + rx * Math.cos(th) * sp + ry * Math.sin(th) * cp);
  }
}

/** The one path of a Phosphor svg: its `d` strings joined (they are all `<path>`s; anything else stops the build). */
function dOf(file) {
  const svg = fs.readFileSync(file, "utf8");
  const tags = [...svg.matchAll(/<(\w+)([^>]*)>/g)].filter((m) => m[1] !== "svg");
  const ds = [];
  for (const [, tag, attrs] of tags) {
    const d = /\sd="([^"]+)"/.exec(attrs)?.[1];
    if (tag !== "path" || d === undefined || /opacity|transform/.test(attrs)) throw new Error(`${file}: ${tag} is not a plain path`);
    ds.push(d);
  }
  return ds.join("");
}

const r2 = (n) => String(Math.round(n * 100) / 100);

const { icons } = await import(pathToFileURL(path.join(core, "dist/index.mjs")).href);
const meta = new Map(icons.map((icon) => [icon.name, icon]));
const lines = fs.readFileSync(path.join(here, "glyph-pack/names.txt"), "utf8").trim().split("\n");
const index = [];
const art = [];
const aliases = JSON.parse(fs.readFileSync(path.join(here, "glyph-pack/words.json"), "utf8"));
const seen = new Set();
const bolded = [];
for (const line of lines) {
  const [category, rest] = line.split("|");
  for (const name of rest.trim().split(/\s+/)) {
    if (seen.has(name)) continue;
    seen.add(name);
    const info = meta.get(name);
    const idleD = dOf(path.join(core, "assets/regular", `${name}.svg`));
    const a = pathBox(idleD);
    // the selected form keeps the idle silhouette like the tab glyphs: Phosphor's fill where its outer box is the regular's (a closed shape filled), else the bold
    // weight (an open line, a check or an arrow, whose fill is a boxed cutout of another shape)
    let solidD = dOf(path.join(core, "assets/fill", `${name}-fill.svg`));
    let b = pathBox(solidD);
    const slack = 0.04 * Math.max(a.x1 - a.x0, a.y1 - a.y0);
    // the box test cannot see an open plot (an axis and a line) whose fill is the whole tile with the plot cut out, so those are named
    if (CUTOUT_FILLS.has(name) || [a.x0 - b.x0, a.y0 - b.y0, a.x1 - b.x1, a.y1 - b.y1].some((d) => Math.abs(d) > slack)) {
      solidD = dOf(path.join(core, "assets/bold", `${name}-bold.svg`));
      b = pathBox(solidD);
      bolded.push(name);
    }
    const box = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
    const w = box.x1 - box.x0,
      h = box.y1 - box.y0,
      long = Math.max(w, h),
      ratio = long / Math.max(1, Math.min(w, h));
    // the long side is 20 of the 24 box (2 clear each side), up to 21.5 for a wide or tall one, as the tab glyphs are; the scale stays near 1 so a sparse glyph is not blown up
    const target = 20 + 1.5 * Math.min(1, Math.max(0, (ratio - 1.15) / 0.45));
    const k = Math.min(1.15, Math.max(0.9, target / ((long / GRID) * BOX)));
    const unit = GRID / BOX / k; // grid units per box unit
    const viewSide = BOX * unit;
    const x = (box.x0 + box.x1) / 2 - viewSide / 2;
    const y = (box.y0 + box.y1) / 2 - viewSide / 2;
    const thicken = (HOUSE - PHOSPHOR_STROKE / unit) * unit; // grid units added to the outline so its weight is the house 1.75 on the box
    const words = [name.replaceAll("-", " "), ...(aliases[name] ?? []), ...(info?.tags ?? []).filter((t) => !t.startsWith("*"))];
    index.push({ id: name, category, words: [...new Set(words)].join(",") });
    art.push({ id: name, box: `${r2(x)} ${r2(y)} ${r2(viewSide)} ${r2(viewSide)}`, stroke: r2(thicken), idle: idleD, solid: solidD });
  }
}

const header = "// GENERATED by scripts/brand/make_glyph_pack.mjs from Phosphor Icons 2.1.1 (MIT). Do not edit by hand.\n";
const indexTs =
  `// biome-ignore-all format: generated, one glyph to a line.\n${header}// The ids of the nav glyph pack, their categories and search words (docs/specs/bundle/v1.md, rule 47). The drawings are in the app (apps/app/src/design/glyphs/pod-pack.ts).\n` +
  `export const GLYPH_PACK_INDEX: readonly (readonly [id: string, category: string, words: string])[] = [\n${index.map((e) => `  ${JSON.stringify([e.id, e.category, e.words])},`).join("\n")}\n];\n`;
const artTs =
  `// biome-ignore-all format: generated, one glyph to a line.\n// biome-ignore-all lint/security/noSecrets: path data, not secrets.\n${header}// Each glyph: [viewBox, outline path, solid path, outline thickening]. The viewBox crops the 256 grid so the glyph has the house optical size on the 24 box; the\n` +
  `// outline is drawn filled with an added stroke of the last number (grid units), so its weight is 1.75 of the 24 box like the tab glyphs.\n` +
  `export const POD_PACK: Readonly<Record<string, readonly [box: string, idle: string, solid: string, thicken: string]>> = {\n${art.map((e) => `  ${JSON.stringify(e.id)}: ${JSON.stringify([e.box, e.idle, e.solid, e.stroke])},`).join("\n")}\n};\n`;
const outputs = [
  [path.join(root, "packages/bundle/src/glyph-pack-index.ts"), indexTs],
  [path.join(root, "apps/app/src/design/glyphs/pod-pack.ts"), artTs],
];
let drift = false;
for (const [file, text] of outputs) {
  if (check) {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) {
      console.error(`${path.relative(root, file)} differs from the generator's output`);
      drift = true;
    }
  } else fs.writeFileSync(file, text);
}
if (drift) process.exit(1);
console.log(`${index.length} glyphs, ${bolded.length} selected in bold: ${bolded.join(" ")}`);
