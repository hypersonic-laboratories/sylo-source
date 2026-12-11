/**
 * A small PDF canvas: pages of text, boxes, lines, circles, polygons, clips and links, in points with the origin at the top left and y growing down
 * (the way the screen is laid out). The file is PDF 1.4 with the standard fonts (./pdf-fonts.ts), so nothing is loaded and nothing leaves the device.
 *
 *   const c = new PdfCanvas({ title: "Report", background: "#FFFFFF" });
 *   c.text("sans-bold", 20, 72, 90, "Report", "#111217");
 *   c.rect({ x: 72, y: 100, w: 468, h: 1, fill: "#CCCCCC" });
 *   const bytes = c.toBytes();
 *
 * Every drawing is kept as a plain op (`pages`), so a test reads what a page holds without parsing the file, and the file is written from the same ops.
 */
import { zlibSync } from "fflate";
import { FONTS, type FontKey, fallbackFonts, glyphRuns, literal, pdfString } from "./pdf-fonts";

export const PAGE_W = 612;
export const PAGE_H = 792;

type Paint = { fill?: string; stroke?: string; lineWidth?: number; opacity?: number };

export type Op =
  | { k: "text"; font: FontKey; size: number; x: number; y: number; text: string; color: string; tracking?: number }
  | ({ k: "rect"; x: number; y: number; w: number; h: number; radius?: number } & Paint)
  | { k: "line"; x1: number; y1: number; x2: number; y2: number; color: string; lineWidth: number }
  | ({ k: "circle"; x: number; y: number; r: number } & Paint)
  | ({ k: "poly"; points: readonly (readonly [number, number])[] } & Paint)
  | { k: "clip"; x: number; y: number; w: number; h: number; radius?: number }
  | { k: "unclip" }
  | { k: "link"; x: number; y: number; w: number; h: number; url: string };

/** A page's size in points: Letter upright, or on its side for a table too wide for the measure. */
export type PageSize = { w: number; h: number };
export const PORTRAIT: PageSize = { w: PAGE_W, h: PAGE_H };
export const LANDSCAPE: PageSize = { w: PAGE_H, h: PAGE_W };

export type CanvasPage = { ops: Op[]; w: number; h: number };

/** "#RRGGBB" as the three 0..1 numbers a PDF colour takes. */
function rgb(hex: string): string {
  const n = Number.parseInt(hex.replace("#", "").slice(0, 6), 16);
  const c = (v: number) => (v / 255).toFixed(3);
  return `${c((n >> 16) & 255)} ${c((n >> 8) & 255)} ${c(n & 255)}`;
}

const num = (n: number) => (Math.round(n * 100) / 100).toString();

export class PdfCanvas {
  readonly pages: CanvasPage[] = [{ ops: [], ...PORTRAIT }];
  readonly title: string;
  readonly background: string | undefined;

  constructor(options: { title: string; background?: string }) {
    this.title = options.title;
    this.background = options.background;
  }

  get page(): CanvasPage {
    return this.pages[this.pages.length - 1] as CanvasPage;
  }

  /** A new page; the first is made with the canvas. */
  newPage(size: PageSize = PORTRAIT): void {
    this.pages.push({ ops: [], w: size.w, h: size.h });
  }

  /** `tracking`: extra space after every character, in points (a label set in capitals is spaced out). */
  text(font: FontKey, size: number, x: number, y: number, text: string, color: string, tracking = 0): void {
    this.page.ops.push({ k: "text", font, size, x, y, text, color, ...(tracking === 0 ? {} : { tracking }) });
  }

  rect(r: { x: number; y: number; w: number; h: number; radius?: number } & Paint): void {
    this.page.ops.push({ k: "rect", ...r });
  }

  line(x1: number, y1: number, x2: number, y2: number, color: string, lineWidth = 0.75): void {
    this.page.ops.push({ k: "line", x1, y1, x2, y2, color, lineWidth });
  }

  circle(c: { x: number; y: number; r: number } & Paint): void {
    this.page.ops.push({ k: "circle", ...c });
  }

  poly(points: readonly (readonly [number, number])[], paint: Paint): void {
    this.page.ops.push({ k: "poly", points, ...paint });
  }

  /** Everything drawn by `inside` is cut to the box (a drawing that fills a frame without spilling out of it). */
  clipped(box: { x: number; y: number; w: number; h: number; radius?: number }, inside: () => void): void {
    this.page.ops.push({ k: "clip", ...box });
    inside();
    this.page.ops.push({ k: "unclip" });
  }

  link(x: number, y: number, w: number, h: number, url: string): void {
    this.page.ops.push({ k: "link", x, y, w, h, url });
  }

  toBytes(): Uint8Array {
    const objects: string[] = [];
    // push returns the new length: the object's 1-based number
    const add = (body: string) => objects.push(body);
    const catalog = add("");
    const tree = add("");
    const fontRefs = Object.values(FONTS).map((f) => ({
      res: f.res,
      ref: add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f.base} /Encoding /WinAnsiEncoding >>`),
    }));
    const info = add(`<< /Title ${titleString(this.title)} /Producer (Sylo) >>`);
    const kids: number[] = [];
    // one graphics state per opacity, shared by every page
    const states = new Map<number, string>();
    const stateOf = (opacity: number) => {
      const key = Math.round(opacity * 100) / 100;
      let name = states.get(key);
      if (name === undefined) {
        name = `G${states.size + 1}`;
        states.set(key, name);
      }
      return name;
    };
    // the glyphs each fallback font was asked for, numbered 1.. in the order they first appear (the subset's own glyph numbers)
    const used = fallbackFonts().map(() => new Map<number, { cid: number; cp: number }>());
    const cidOf = (font: number, gid: number, cp: number) => {
      const table = used[font] as Map<number, { cid: number; cp: number }>;
      let entry = table.get(gid);
      if (entry === undefined) {
        entry = { cid: table.size + 1, cp };
        table.set(gid, entry);
      }
      return entry.cid;
    };
    const pageObjects: { contentRef: number; annots: string[]; pageRef: number; page: CanvasPage }[] = [];
    const contents = this.pages.map((p) => ({
      stream: this.stream(p, stateOf, cidOf),
      links: p.ops.filter((o): o is Extract<Op, { k: "link" }> => o.k === "link"),
    }));
    const gs = add("");
    this.pages.forEach((page, n) => {
      const { stream, links } = contents[n] as (typeof contents)[number];
      const contentRef = add(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
      const annots = links.map((l) =>
        add(
          `<< /Type /Annot /Subtype /Link /Rect [${num(l.x)} ${num(page.h - l.y - l.h)} ${num(l.x + l.w)} ${num(page.h - l.y)}] /Border [0 0 0] /A << /S /URI /URI ${pdfString(l.url, "sans")} >> >>`,
        ),
      );
      const pageRef = add("");
      pageObjects.push({ contentRef, annots: annots.map((a) => `${a} 0 R`), pageRef, page });
    });
    objects[gs - 1] = `<< ${[...states].map(([opacity, name]) => `/${name} << /ca ${opacity} /CA ${opacity} >>`).join(" ")} >>`;
    // a fallback font that set something: its subset (only the glyphs the pages used), compressed, with the widths and the text each glyph stands for
    fallbackFonts().forEach((ttf, font) => {
      const table = used[font] as Map<number, { cid: number; cp: number }>;
      if (table.size === 0) return;
      const glyphs = [...table.entries()];
      const raw = ttf.subset(glyphs.map(([gid]) => gid));
      const packed = latin1(zlibSync(raw, { level: 9 }));
      const name = `S${String(font + 1).padStart(5, "A")}+SyloFallback${font + 1}`;
      const file = add(`<< /Length ${packed.length} /Length1 ${raw.length} /Filter /FlateDecode >>\nstream\n${packed}\nendstream`);
      const [x0, y0, x1, y1] = ttf.bbox;
      const descriptor = add(
        `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${x0} ${y0} ${x1} ${y1}] /ItalicAngle 0 /Ascent ${ttf.ascent} /Descent ${ttf.descent} ` +
          `/CapHeight ${ttf.capHeight} /StemV 80 /FontFile2 ${file} 0 R >>`,
      );
      const widths = glyphs.map(([gid]) => ttf.advance(gid)).join(" ");
      const cid = add(
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
          `/FontDescriptor ${descriptor} 0 R /DW 1000 /W [1 [${widths}]] /CIDToGIDMap /Identity >>`,
      );
      const unicode = toUnicode(glyphs.map(([, g]) => g.cp));
      const map = add(`<< /Length ${unicode.length} >>\nstream\n${unicode}endstream`);
      fontRefs.push({
        res: fallbackRes(font),
        ref: add(`<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${map} 0 R >>`),
      });
    });
    const fonts = fontRefs.map((f) => `/${f.res} ${f.ref} 0 R`).join(" ");
    for (const p of pageObjects) {
      objects[p.pageRef - 1] =
        `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${p.page.w} ${p.page.h}] /Resources << /Font << ${fonts} >> /ExtGState ${gs} 0 R >> ` +
        `/Contents ${p.contentRef} 0 R${p.annots.length ? ` /Annots [${p.annots.join(" ")}]` : ""} >>`;
      kids.push(p.pageRef);
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
    objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

    let file = "%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n";
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(file.length);
      file += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = file.length;
    file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) file += `${String(o).padStart(10, "0")} 00000 n \n`;
    file += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    // every character is one byte by now (the text is 7-bit and a font stream is written as Latin-1), so one char is one byte
    const bytes = new Uint8Array(file.length);
    for (let i = 0; i < file.length; i++) bytes[i] = file.charCodeAt(i);
    return bytes;
  }

  /** One page's content stream. */
  private stream(page: CanvasPage, stateOf: (opacity: number) => string, cidOf: (font: number, gid: number, cp: number) => number): string {
    const H = page.h;
    const Y = (y: number) => num(H - y);
    let s = "";
    if (this.background !== undefined) s += `${rgb(this.background)} rg 0 0 ${page.w} ${H} re f\n`;
    const paint = (p: Paint, path: string): string => {
      const fill = p.fill !== undefined;
      const stroke = p.stroke !== undefined;
      if (!fill && !stroke) return "";
      const opacity = p.opacity !== undefined && p.opacity < 1 ? `q /${stateOf(p.opacity)} gs\n` : "q\n";
      const colors = `${fill ? `${rgb(p.fill as string)} rg ` : ""}${stroke ? `${rgb(p.stroke as string)} RG ${num(p.lineWidth ?? 0.75)} w ` : ""}`;
      return `${opacity}${colors}${path} ${fill && stroke ? "B" : fill ? "f" : "S"}\nQ\n`;
    };
    for (const op of page.ops) {
      switch (op.k) {
        case "text":
          if (op.text !== "") s += this.textOp(op, H, cidOf);
          break;
        case "rect": {
          const { x, y, w, h } = op;
          const r = Math.min(op.radius ?? 0, w / 2, h / 2);
          if (r <= 0) s += paint(op, `${num(x)} ${Y(y + h)} ${num(w)} ${num(h)} re`);
          else s += paint(op, roundedPath(x, y, w, h, r, H));
          break;
        }
        case "line":
          s += `q ${rgb(op.color)} RG ${num(op.lineWidth)} w ${num(op.x1)} ${Y(op.y1)} m ${num(op.x2)} ${Y(op.y2)} l S Q\n`;
          break;
        case "circle": {
          const k = 0.5523 * op.r;
          const { x, r } = op;
          const y = H - op.y;
          const path =
            `${num(x + r)} ${num(y)} m ${num(x + r)} ${num(y + k)} ${num(x + k)} ${num(y + r)} ${num(x)} ${num(y + r)} c ` +
            `${num(x - k)} ${num(y + r)} ${num(x - r)} ${num(y + k)} ${num(x - r)} ${num(y)} c ` +
            `${num(x - r)} ${num(y - k)} ${num(x - k)} ${num(y - r)} ${num(x)} ${num(y - r)} c ` +
            `${num(x + k)} ${num(y - r)} ${num(x + r)} ${num(y - k)} ${num(x + r)} ${num(y)} c h`;
          s += paint(op, path);
          break;
        }
        case "poly":
          s += paint(op, `${op.points.map(([px, py], i) => `${num(px)} ${Y(py)} ${i === 0 ? "m" : "l"}`).join(" ")} h`);
          break;
        case "clip":
          s += op.radius
            ? `q ${roundedPath(op.x, op.y, op.w, op.h, Math.min(op.radius, op.w / 2, op.h / 2), H)} W n\n`
            : `q ${num(op.x)} ${Y(op.y + op.h)} ${num(op.w)} ${num(op.h)} re W n\n`;
          break;
        case "unclip":
          s += "Q\n";
          break;
        case "link":
          break;
      }
    }
    return s;
  }

  /**
   * One string of text: the standard font's words as one `Tj`, and each run a fallback font sets after it in the same text object (the pen carries on).
   * A fallback glyph is its glyph number in the subset, two bytes; set bold it is filled and stroked, as the fallback fonts have one weight.
   */
  private textOp(op: Extract<Op, { k: "text" }>, H: number, cidOf: (font: number, gid: number, cp: number) => number): string {
    const runs = glyphRuns(op.text, op.font);
    const bold = op.font === "sans-bold" || op.font === "sans-bold-italic" || op.font === "mono-bold";
    const size = num(op.size);
    const res = (font: number | undefined) => (font === undefined ? FONTS[op.font].res : fallbackRes(font));
    // the first face opens the text object, so a text of the standard font alone is written as it always was
    let current = res(runs[0]?.font);
    let body = "";
    let stroked = false;
    for (const run of runs) {
      if (res(run.font) !== current) {
        current = res(run.font);
        body += `/${current} ${size} Tf `;
      }
      // the fallback fonts have one weight: bold is the same glyph filled and stroked
      const wantStroke = bold && run.font !== undefined;
      if (wantStroke !== stroked) {
        body += wantStroke ? `${rgb(op.color)} RG ${num(op.size * 0.03)} w 2 Tr ` : "0 Tr ";
        stroked = wantStroke;
      }
      if (run.font === undefined) body += `${literal(run.glyphs)} Tj `;
      else body += `<${run.glyphs.map((g) => (cidOf(g.fb?.font ?? 0, g.fb?.gid ?? 0, g.fb?.cp ?? 0) + 0x10000).toString(16).slice(1)).join("")}> Tj `;
    }
    if (stroked) body += "0 Tr ";
    return `BT ${rgb(op.color)} rg /${res(runs[0]?.font)} ${size} Tf ${num(op.tracking ?? 0)} Tc 1 0 0 1 ${num(op.x)} ${num(H - op.y)} Tm ${body.trimEnd()} ET\n`;
  }
}

const fallbackRes = (font: number) => `FB${font + 1}`;

/** Bytes as a string of one char each (a stream's body in the file's text). */
function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

/** The document's title as a PDF string: plain text as it is, anything else as UTF-16 (a title in Korean reads in the viewer's title bar). */
function titleString(title: string): string {
  if (/^[\x20-\x7e]*$/.test(title)) return pdfString(title, "sans");
  let hex = "feff";
  for (let i = 0; i < title.length; i++) hex += (title.charCodeAt(i) + 0x10000).toString(16).slice(1);
  return `<${hex}>`;
}

/** The glyph numbers 1..n of a fallback subset back to their characters, so the text of a made PDF selects, copies and searches. */
function toUnicode(codePoints: readonly number[]): string {
  const hex4 = (n: number) => (n + 0x10000).toString(16).slice(1);
  const utf16 = (cp: number) => (cp > 0xffff ? hex4(0xd800 + ((cp - 0x10000) >> 10)) + hex4(0xdc00 + ((cp - 0x10000) & 0x3ff)) : hex4(cp));
  let s =
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n";
  s += "1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n";
  for (let i = 0; i < codePoints.length; i += 100) {
    const chunk = codePoints.slice(i, i + 100);
    s += `${chunk.length} beginbfchar\n${chunk.map((cp, k) => `<${hex4(i + k + 1)}> <${utf16(cp)}>`).join("\n")}\nendbfchar\n`;
  }
  return `${s}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
}

/** A rounded box as a path (corner arcs as Bézier curves). */
function roundedPath(x: number, y: number, w: number, h: number, r: number, H: number): string {
  const top = H - y;
  const bottom = H - y - h;
  const k = r * 0.5523;
  const p = (a: number, b: number) => `${num(a)} ${num(b)}`;
  return (
    `${p(x + r, bottom)} m ${p(x + w - r, bottom)} l ${p(x + w - r + k, bottom)} ${p(x + w, bottom + r - k)} ${p(x + w, bottom + r)} c ` +
    `${p(x + w, top - r)} l ${p(x + w, top - r + k)} ${p(x + w - r + k, top)} ${p(x + w - r, top)} c ` +
    `${p(x + r, top)} l ${p(x + r - k, top)} ${p(x, top - r + k)} ${p(x, top - r)} c ` +
    `${p(x, bottom + r)} l ${p(x, bottom + r - k)} ${p(x + r - k, bottom)} ${p(x + r, bottom)} c h`
  );
}
