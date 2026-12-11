// Regenerates the iOS tab symbols of the glyphs listed in GLYPHS from src/design/glyphs/sylo-nav.ts (the solid `selected` form):
// the 27 weight x scale variants of `sylo.<id>.fill.svg` and the four selected-image PDFs. The 24-unit drawing is scaled to
// each variant about the grid centre, using Chat's size per variant as the ruler, so a drawing change in sylo-nav.ts is one run.
//   node scripts/brand/make-nav-symbols.mjs [--check] [id ...]
// --check writes nothing and exits 1 when a file differs (the drift test runs it in-process).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "../..");
const dir = path.join(appRoot, "assets/ios-symbols");

/** svg: size against Chat in the symbol (1 = Chat's), pdf: the 24-unit drawing's scale about the centre in the selected image. */
export const GLYPHS = {
  library: { svg: 0.96, pdf: 1.08 },
  remote: { svg: 0.95, pdf: 1.06 },
};

const num = (n) => String(Math.round(n * 1000) / 1000);

export function parsePath(d) {
  const subs = [];
  for (const m of d.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
    const v = (m[2].match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
    if (m[1] === "M") {
      subs.push([{ c: "M", v }]);
    } else {
      subs.at(-1).push({ c: m[1], v });
    }
  }
  return subs;
}

function _area(sub) {
  const pts = [];
  for (const s of sub) {
    if (s.c !== "Z") {
      pts.push([s.v.at(-2), s.v.at(-1)]);
    }
  }
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

const mapPath = (subs, f) =>
  subs.map((sub) => sub.map((s) => (s.c === "Z" ? "Z" : `${s.c} ${s.v.map((n, i) => num(f(n, i % 2))).join(" ")}`)).join(" ")).join(" ");

function bboxOf(subs, f) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const sub of subs) {
    for (const s of sub) {
      for (let i = 0; i < s.v.length; i += 2) {
        const x = f(s.v[i], 0);
        const y = f(s.v[i + 1], 1);
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
  }
  return [x0, y0, x1, y1];
}

function loadNav() {
  const src = fs.readFileSync(path.join(appRoot, "src/design/glyphs/sylo-nav.ts"), "utf8");
  const out = {};
  for (const id of ["chat", ...Object.keys(GLYPHS)]) {
    const i = src.indexOf(`\n  ${id}: {`);
    const j = src.indexOf("selected:", i);
    out[id] = src.slice(j).match(/"([^"]+)"/)[1];
  }
  return out;
}

function variantsOf(svg) {
  const o = {};
  for (const m of svg.matchAll(/<g id="([A-Za-z]+-[SML])">\s*<path d="([^"]+)"/g)) {
    o[m[1]] = m[2];
  }
  return o;
}

/** Chat's own drawing placed in each variant gives that variant's scale and where grid (12, 12) lands. */
function ruler(chatSubs, chatSvg) {
  const [gx0, gy0, gx1, gy1] = bboxOf(chatSubs, (n) => n);
  const rule = {};
  for (const [name, d] of Object.entries(variantsOf(chatSvg))) {
    const [a, b, c, e] = bboxOf(parsePath(d), (n) => n);
    const s = (c - a) / (gx1 - gx0);
    rule[name] = { s, cx: (a + c) / 2, cy: (b + e) / 2 - s * ((gy0 + gy1) / 2 - 12) };
  }
  return rule;
}

export function symbolSvg(id, d, rule, size, template) {
  const subs = parsePath(d);
  return template
    .replace(/<g id="([A-Za-z]+-[SML])">\s*<path d="[^"]+"/g, (_m, name) => {
      const { s, cx, cy } = rule[name];
      const k = s * size;
      return `<g id="${name}">\n   <path d="${mapPath(subs, (n, axis) => (axis === 0 ? cx + k * (n - 12) : cy + k * (n - 12)))}"`;
    })
    .replace(/make_nav_symbols/, "make-nav-symbols")
    .replace(/sylo\.[a-z]+\.fill: Sylo tab glyph/, `sylo.${id}.fill: Sylo tab glyph`);
}

function pdfOf(template, d, f) {
  const subs = parsePath(d);
  const at = (n) => 12 + f * (n - 12);
  const [x0, y0, x1, y1] = bboxOf(subs, at);
  const lines = [];
  for (const sub of subs) {
    for (const s of sub) {
      if (s.c === "Z") {
        lines.push("h");
      } else {
        lines.push(`${s.v.map((n) => num(at(n))).join(" ")} ${s.c.toLowerCase()}`);
      }
    }
  }
  const old = template.slice(template.indexOf("stream\n") + 7, template.indexOf("endstream"));
  const clip = old.split("\n")[0];
  const stream = `${clip}\n${lines.join("\n")}\nW n\n/Sh0 sh\nQ\n`;
  let body = template.slice(0, template.indexOf("4 0 obj"));
  body += `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`;
  let rest = template.slice(template.indexOf("5 0 obj"), template.indexOf("xref"));
  rest = rest.replace(/Coords \[[^\]]+\]/, `Coords [${num(x0)} ${num(y0)} ${num(x1)} ${num(y1)}]`);
  const objs = body + rest;
  const offs = [];
  for (const m of objs.matchAll(/^(\d+) 0 obj/gm)) {
    offs[Number(m[1])] = m.index;
  }
  const xrefAt = objs.length;
  let xref = `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) {
    xref += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  return `${objs}${xref}trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
}

export function run({ check = false, ids = Object.keys(GLYPHS) } = {}) {
  const nav = loadNav();
  const chatSvg = fs.readFileSync(path.join(dir, "sylo.chat.fill.symbolset/sylo.chat.fill.svg"), "utf8");
  const rule = ruler(parsePath(nav.chat), chatSvg);
  const changed = [];
  const put = (file, text) => {
    if (fs.existsSync(file) && fs.readFileSync(file, "latin1") === text) {
      return;
    }
    changed.push(path.relative(appRoot, file));
    if (!check) {
      fs.writeFileSync(file, text, "latin1");
    }
  };
  for (const id of ids) {
    const cfg = GLYPHS[id];
    const d = nav[id];
    const svgFile = path.join(dir, `sylo.${id}.fill.symbolset/sylo.${id}.fill.svg`);
    put(svgFile, symbolSvg(id, d, rule, cfg.svg, fs.readFileSync(svgFile, "utf8")));
    for (const suffix of ["", ".dark", ".hc", ".dark.hc"]) {
      const file = path.join(dir, `sylo.${id}.selected.imageset/sylo.${id}.selected${suffix}.pdf`);
      put(file, pdfOf(fs.readFileSync(file, "latin1"), d, cfg.pdf));
    }
  }
  return changed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const ids = args.filter((a) => !a.startsWith("--"));
  const changed = run({ check, ids: ids.length ? ids : undefined });
  process.stdout.write(`${check ? "would change" : "wrote"} ${changed.length} files\n`);
  for (const f of changed) {
    process.stdout.write(`  ${f}\n`);
  }
  if (check && changed.length) {
    process.exit(1);
  }
}
