/**
 * A small PDF writer: an item's words as a real PDF (Letter pages, Helvetica), so Save to Files, Share
 * and Download hand over an actual document, made on the device from what the item holds. No module,
 * no network: the bytes are written here (PDF 1.4, the standard fonts, WinAnsi text).
 *
 *   const bytes = pdf('Montreal receipts', [{ t: 'title', text: 'Montreal receipts' }, { t: 'para', text: '…' }]);
 *
 * Blocks: a title, a muted meta line, headings, paragraphs (wrapped to the measure), label/value rows
 * (a receipt's lines: the value set flush right), a rule, and page breaks. Text the standard fonts
 * can't show (outside Windows-1252) becomes its nearest plain form ("→" "->"), never a missing glyph.
 */
import { pdfString, textWidth } from "./pdf-fonts";

export type PdfBlock =
  | { t: "title"; text: string }
  | { t: "meta"; text: string }
  | { t: "heading"; text: string }
  | { t: "para"; text: string }
  | { t: "row"; label: string; value: string; strong?: boolean }
  | { t: "rule" }
  | { t: "break" };

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 72;
const MEASURE = PAGE_W - MARGIN * 2;

const width = (s: string, size: number, bold: boolean) => textWidth(bold ? "sans-bold" : "sans", size, s);
const str = (s: string, bold: boolean) => pdfString(s, bold ? "sans-bold" : "sans");

/** Words into lines that fit the measure. */
function wrap(text: string, size: number, bold: boolean, measure = MEASURE): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && width(next, size, bold) > measure) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

type Op = { font: "F1" | "F2"; size: number; x: number; y: number; text: string; grey?: boolean } | { rule: number };

export function pdf(title: string, blocks: PdfBlock[]): Uint8Array {
  const pages: Op[][] = [[]];
  let y = PAGE_H - MARGIN;
  const page = () => pages[pages.length - 1];
  const room = (h: number) => {
    if (y - h < MARGIN) {
      pages.push([]);
      y = PAGE_H - MARGIN;
    }
  };
  const lines = (text: string, size: number, bold: boolean, lead: number, grey = false) => {
    for (const l of wrap(text, size, bold)) {
      room(lead);
      y -= lead;
      page().push({ font: bold ? "F2" : "F1", size, x: MARGIN, y, text: l, grey });
    }
  };
  for (const b of blocks) {
    switch (b.t) {
      case "title":
        lines(b.text, 20, true, 26);
        y -= 4;
        break;
      case "meta":
        lines(b.text, 10, false, 14, true);
        y -= 10;
        break;
      case "heading":
        y -= 10;
        lines(b.text, 13, true, 18);
        y -= 2;
        break;
      case "para":
        lines(b.text, 11, false, 16);
        y -= 8;
        break;
      case "row": {
        const size = b.strong ? 12 : 11;
        const bold = !!b.strong;
        const valueW = Math.min(width(b.value, size, bold), MEASURE * 0.6);
        const labels = wrap(b.label, size, bold, MEASURE - valueW - 16);
        room(18 * labels.length);
        y -= 18;
        page().push({ font: bold ? "F2" : "F1", size, x: PAGE_W - MARGIN - width(b.value, size, bold), y, text: b.value });
        labels.forEach((l, i) => page().push({ font: bold ? "F2" : "F1", size, x: MARGIN, y: y - i * 18, text: l, grey: !bold }));
        y -= 18 * (labels.length - 1);
        break;
      }
      case "rule":
        room(16);
        y -= 10;
        page().push({ rule: y });
        y -= 6;
        break;
      case "break":
        pages.push([]);
        y = PAGE_H - MARGIN;
        break;
    }
  }

  // ── the file: catalog, page tree, two fonts, info, then each page and its content stream
  const objects: string[] = [];
  // push returns the new length: the object's 1-based number
  const add = (body: string) => objects.push(body);
  const catalog = add("");
  const tree = add("");
  const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const info = add(`<< /Title ${str(title, false)} /Producer (Sylo) >>`);
  const kids: number[] = [];
  for (const ops of pages.filter((p, i) => p.length || i === 0)) {
    let s = "";
    for (const op of ops) {
      if ("rule" in op) s += `0.8 G 0.5 w ${MARGIN} ${op.rule.toFixed(1)} m ${PAGE_W - MARGIN} ${op.rule.toFixed(1)} l S\n`;
      else
        s += `BT ${op.grey ? "0.38 g" : "0.07 g"} /${op.font} ${op.size} Tf 1 0 0 1 ${op.x.toFixed(1)} ${op.y.toFixed(1)} Tm ${str(op.text, op.font === "F2")} Tj ET\n`;
    }
    const content = add(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  let file = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(file.length);
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) file += `${String(o).padStart(10, "0")} 00000 n \n`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // every character is 7-bit by now, so one char is one byte
  const bytes = new Uint8Array(file.length);
  for (let i = 0; i < file.length; i++) bytes[i] = file.charCodeAt(i);
  return bytes;
}
