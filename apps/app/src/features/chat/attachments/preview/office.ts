/**
 * Word, Excel and PowerPoint files, read as text in the app (pure; tested). An OOXML file is a zip of XML: `fflate` (a few KB
 * of plain JS) unpacks only the parts needed, and a small reader pulls the words out. This is an extract, not a rendering:
 * no fonts, colours, images or charts. A document is Markdown (headings, lists, tables), a workbook is a table per sheet, a
 * deck is its slides' words. Read on the device; nothing is sent.
 */
import { t } from "@lingui/core/macro";
import { strFromU8, unzipSync } from "fflate";

import { MAX_COLS, MAX_ROWS, type Table } from "./csv";
import { decodeEntities } from "./entities";

export type OfficeDoc = { type: "markdown"; text: string } | { type: "sheets"; sheets: { name: string; table: Table }[] };

/** Biggest file unpacked in the page. */
export const MAX_OFFICE_BYTES = 40 * 1024 * 1024;

function unzip(bytes: Uint8Array, want: (name: string) => boolean): Record<string, Uint8Array> {
  return unzipSync(bytes, { filter: (f) => want(f.name) && f.originalSize < 60 * 1024 * 1024 });
}

const text = (xml: string) => decodeEntities(xml.replace(/<[^>]+>/g, ""));

// ───────────────────────────────────────── docx

function paragraphText(p: string): string {
  let out = "";
  for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g)) {
    if (m[1] !== undefined) out += decodeEntities(m[1]);
    else out += m[0].startsWith("<w:tab") ? "\t" : "\n";
  }
  return out;
}

export function docxToMarkdown(xml: string): string {
  const parts: string[] = [];
  for (const m of xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const block = m[0];
    if (block.startsWith("<w:tbl>")) {
      const rows = [...block.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) =>
        [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) =>
          [...c[0].matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
            .map((p) => paragraphText(p[0]).replace(/\s+/g, " ").trim())
            .filter(Boolean)
            .join(" ")
            .replace(/\|/g, "\\|"),
        ),
      );
      const cols = rows.reduce((n, r) => Math.max(n, r.length), 0);
      if (cols) {
        const line = (r: string[]) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? "").join(" | ")} |`;
        parts.push(`${line(rows[0])}\n| ${Array(cols).fill("---").join(" | ")} |\n${rows.slice(1).map(line).join("\n")}`);
      }
      continue;
    }
    const t = paragraphText(block)
      .replace(/[ \t]+\n/g, "\n")
      .trim();
    if (!t) continue;
    const style = /<w:pStyle w:val="([^"]+)"/.exec(block)?.[1] ?? "";
    const heading = /^Heading(\d)$/i.exec(style);
    if (heading) parts.push(`${"#".repeat(Math.min(6, Number(heading[1])))} ${t}`);
    else if (/^Title$/i.test(style)) parts.push(`# ${t}`);
    else if (/^Subtitle$/i.test(style)) parts.push(`## ${t}`);
    else if (/<w:numPr>/.test(block) || /^List/i.test(style)) parts.push(`- ${t}`);
    else parts.push(t);
  }
  // consecutive list items stay one list
  return parts.join("\n\n").replace(/(\n- [^\n]*)\n\n(?=- )/g, "$1\n");
}

// ───────────────────────────────────────── xlsx

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function sharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => decodeEntities(t[1])).join(""));
}

export function sheetToTable(xml: string, strings: string[]): Table {
  const rows: string[][] = [];
  let truncated = false;
  for (const r of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (rows.length >= MAX_ROWS) {
      truncated = true;
      break;
    }
    const cells: string[] = [];
    for (const c of (r[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const body = c[2] ?? "";
      const v = /<v>([^<]*)<\/v>/.exec(body)?.[1];
      let value = "";
      if (type === "s") value = v === undefined ? "" : (strings[Number(v)] ?? "");
      else if (type === "inlineStr") value = text(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
      else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
      else value = v === undefined ? "" : decodeEntities(v);
      const at = ref ? colIndex(ref) : cells.length;
      if (at >= MAX_COLS) continue;
      while (cells.length < at) cells.push("");
      cells[at] = value;
    }
    rows.push(cells);
  }
  while (rows.length && rows[rows.length - 1].every((c) => c === "")) rows.pop();
  return { rows, truncated, columns: rows.reduce((n, r) => Math.max(n, r.length), 0) };
}

function xlsxSheets(files: Record<string, Uint8Array>): { name: string; table: Table }[] {
  const workbook = files["xl/workbook.xml"] ? strFromU8(files["xl/workbook.xml"]) : "";
  const rels = files["xl/_rels/workbook.xml.rels"] ? strFromU8(files["xl/_rels/workbook.xml.rels"]) : "";
  const strings = files["xl/sharedStrings.xml"] ? sharedStrings(strFromU8(files["xl/sharedStrings.xml"])) : [];
  const target = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const t = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && t) target.set(id, t.startsWith("/") ? t.slice(1) : `xl/${t}`);
  }
  const out: { name: string; table: Table }[] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decodeEntities(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? `Sheet ${out.length + 1}`);
    const id = /\br:id="([^"]+)"/.exec(m[0])?.[1];
    const file = id ? target.get(id) : undefined;
    const data = file ? files[file] : undefined;
    if (data) out.push({ name, table: sheetToTable(strFromU8(data), strings) });
  }
  return out;
}

// ───────────────────────────────────────── pptx

export function slideToMarkdown(xml: string, n: number): string {
  const paras = [...xml.matchAll(/<a:p>[\s\S]*?<\/a:p>|<a:p [^>]*>[\s\S]*?<\/a:p>/g)]
    .map((p) =>
      [...p[0].matchAll(/<a:t>([^<]*)<\/a:t>|<a:br\s*\/>/g)]
        .map((t) => (t[1] === undefined ? "\n" : decodeEntities(t[1])))
        .join("")
        .trim(),
    )
    .filter(Boolean);
  if (!paras.length)
    return t`## Slide ${n}

(no text)`;
  const [title, ...rest] = paras;
  return `## ${n}. ${title}${rest.length ? `\n\n${rest.map((r) => `- ${r}`).join("\n")}` : ""}`;
}

// ───────────────────────────────────────── the entry

/** Read an Office file's words. Throws when it is not a zip of the kind its name says. */
export function readOffice(bytes: Uint8Array, name: string): OfficeDoc {
  const ext = name.split(".").pop()?.toLowerCase();
  if (bytes.length > MAX_OFFICE_BYTES) throw new Error("too large");
  if (ext === "docx") {
    const f = unzip(bytes, (n) => n === "word/document.xml");
    const xml = f["word/document.xml"];
    if (!xml) throw new Error("not a Word document");
    return { type: "markdown", text: docxToMarkdown(strFromU8(xml)) };
  }
  if (ext === "xlsx") {
    const f = unzip(
      bytes,
      (n) => n === "xl/workbook.xml" || n === "xl/_rels/workbook.xml.rels" || n === "xl/sharedStrings.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(n),
    );
    const sheets = xlsxSheets(f);
    if (!sheets.length) throw new Error("not a workbook");
    return { type: "sheets", sheets };
  }
  if (ext === "pptx") {
    const f = unzip(bytes, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    const slides = Object.keys(f).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]));
    if (!slides.length) throw new Error("not a presentation");
    return { type: "markdown", text: slides.map((s, i) => slideToMarkdown(strFromU8(f[s]), i + 1)).join("\n\n") };
  }
  throw new Error("unsupported");
}
