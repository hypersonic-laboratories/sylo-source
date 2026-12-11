// Text out of a PDF without trusting its cross-reference table: pages are found through the catalog's page tree (or, failing that, by
// scanning for page objects), their content streams are read in order, and the text is laid out per page.

import type { Budget } from "./attachment-extract-core.ts";
import { charge, ExtractFail, type Gathered } from "./attachment-extract-core.ts";
import {
  arrayOf,
  type Doc,
  decodeStream,
  deref,
  dictOf,
  expandObjectStreams,
  nameOf,
  newDoc,
  objectAt,
  objectsOfType,
  scanObjects,
} from "./attachment-extract-pdf-doc.ts";
import type { PdfFont } from "./attachment-extract-pdf-font.ts";
import { indexOfAscii, isArray, isRef, newLexer, type PdfDict, type PdfValue, readValue } from "./attachment-extract-pdf-lex.ts";
import { interpret, newContext } from "./attachment-extract-pdf-text.ts";

const PAGES_MAX = 300;
const TREE_DEPTH_MAX = 40;
const TRAILERS_MAX = 64;
const PAGE_TEXT_MAX = 1_000_000;
const SPACE = new Uint8Array([32]);

interface Page {
  readonly dict: PdfDict;
  readonly resources: PdfDict | undefined;
}

/** The dictionaries after each `trailer` keyword, which may be missing (cross-reference streams) or stale (incremental updates). */
function trailerDicts(doc: Doc): readonly PdfDict[] {
  const out: PdfDict[] = [];
  let at = indexOfAscii(doc.bytes, "trailer", 0, doc.bytes.length);
  while (at >= 0 && out.length < TRAILERS_MAX) {
    const dict = dictOf(doc, readValue(newLexer(doc.bytes, at + 7, doc.bytes.length, doc.work), 0, true));
    if (dict !== undefined) {
      out.push(dict);
    }
    at = indexOfAscii(doc.bytes, "trailer", at + 7, doc.bytes.length);
  }
  return out;
}

function findRoot(doc: Doc): PdfDict | undefined {
  for (const trailer of trailerDicts(doc)) {
    const root = dictOf(doc, trailer.get("Root"));
    if (root !== undefined) {
      return root;
    }
  }
  return objectsOfType(doc, "Catalog")[0];
}

function isEncrypted(doc: Doc): boolean {
  return [...trailerDicts(doc), ...objectsOfType(doc, "XRef")].some((dict) => dict.has("Encrypt"));
}

/** Visits the page tree in document order; true once the page limit is hit with pages still to come. */
function walkPages(doc: Doc, node: PdfValue | undefined, inherited: PdfDict | undefined, depth: number, visited: Set<number>, out: Page[]): boolean {
  if (isRef(node)) {
    if (visited.has(node.n)) {
      return false;
    }
    visited.add(node.n);
  }
  const dict = dictOf(doc, node);
  if (dict === undefined || depth > TREE_DEPTH_MAX) {
    return false;
  }
  const resources = dictOf(doc, dict.get("Resources")) ?? inherited;
  const kids = arrayOf(doc, dict.get("Kids"));
  if (kids !== undefined && nameOf(doc, dict.get("Type")) !== "Page") {
    return kids.some((kid) => walkPages(doc, kid, resources, depth + 1, visited, out));
  }
  if (out.length >= PAGES_MAX) {
    return true;
  }
  out.push({ dict, resources });
  return false;
}

function inheritedResources(doc: Doc, dict: PdfDict): PdfDict | undefined {
  let current: PdfDict | undefined = dict;
  for (let hops = 0; hops < 10 && current !== undefined; hops++) {
    const own = dictOf(doc, current.get("Resources"));
    if (own !== undefined) {
      return own;
    }
    current = dictOf(doc, current.get("Parent"));
  }
  return undefined;
}

/** The pages by the tree, or, when the tree gives none, every page object in file order. */
function collectPages(doc: Doc): { readonly pages: readonly Page[]; readonly more: boolean } {
  const pages: Page[] = [];
  const root = findRoot(doc);
  const more = root === undefined ? false : walkPages(doc, root.get("Pages"), undefined, 0, new Set(), pages);
  if (pages.length > 0) {
    return { pages, more };
  }
  const scanned = objectsOfType(doc, "Page");
  return { pages: scanned.slice(0, PAGES_MAX).map((dict) => ({ dict, resources: inheritedResources(doc, dict) })), more: scanned.length > PAGES_MAX };
}

async function pageContent(doc: Doc, page: Page): Promise<Uint8Array> {
  const contents = page.dict.get("Contents");
  const resolved = deref(doc, contents);
  const entries = isArray(resolved) ? resolved.v : [contents];
  const chunks: Uint8Array[] = [];
  const seen = new Set<number>();
  for (const entry of entries) {
    // One stream named twice is read once, and what is joined is paid for: a page can't multiply a stream into more memory than the file may hold.
    if (!isRef(entry) || seen.has(entry.n)) {
      continue;
    }
    seen.add(entry.n);
    const data = await decodeStream(doc, objectAt(doc, entry.n));
    if (data !== undefined) {
      charge(doc.budget, data.length + SPACE.length);
      chunks.push(data, SPACE);
    }
  }
  const joined = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.length;
  }
  return joined;
}

async function pageText(doc: Doc, fonts: WeakMap<object, PdfFont>, page: Page): Promise<string> {
  const ctx = newContext(doc, fonts);
  await interpret(ctx, await pageContent(doc, page), page.resources, 0);
  return ctx.out.parts.join("");
}

/** The text of each page in order; a bound hit after some pages were read keeps those pages and reports the rest as cut. */
async function readPages(doc: Doc, pages: readonly Page[]): Promise<{ readonly texts: readonly string[]; readonly cut: boolean }> {
  const fonts = new WeakMap<object, PdfFont>();
  const texts: string[] = [];
  let total = 0;
  try {
    for (const page of pages) {
      if (total >= PAGE_TEXT_MAX) {
        return { texts, cut: true };
      }
      texts.push(await pageText(doc, fonts, page));
      total += texts[texts.length - 1]?.length ?? 0;
    }
  } catch (error) {
    if (!(error instanceof ExtractFail) || error.code !== "too_complex" || texts.length === 0) {
      throw error;
    }
    return { texts, cut: true };
  }
  return { texts, cut: false };
}

export async function extractPdf(bytes: Uint8Array, budget: Budget): Promise<Gathered> {
  const doc = newDoc(bytes, budget);
  scanObjects(doc);
  await expandObjectStreams(doc);
  if (isEncrypted(doc)) {
    throw new ExtractFail("unreadable");
  }
  const { pages, more } = collectPages(doc);
  if (pages.length === 0) {
    throw new ExtractFail(doc.scanCut ? "too_complex" : "unreadable");
  }
  const read = await readPages(doc, pages);
  return { text: read.texts.join("\n\n"), overflowed: more || doc.scanCut || read.cut, pages: read.texts.length };
}
