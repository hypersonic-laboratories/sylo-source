/**
 * What a Markdown document in the Drive is read from. A document your Sylo wrote is listed with its raw excerpt (its first lines, marks and all) and,
 * for the face, a flat plain-words body; the reader draws Markdown, so it is given the excerpt or the whole text, never the plain words (those ran
 * a list, a table and a heading into one paragraph). The whole text is asked for when the document is open and the excerpt is not all of it.
 */
import type { DocumentItem } from "./types";

const encoder = new TextEncoder();

/** Whether the excerpt is the whole document, so there is nothing more to ask for. */
export function excerptIsWhole(item: DocumentItem): boolean {
  return item.file.bytes <= encoder.encode(item.document.excerpt).length;
}

/** The text the reader draws: the whole text once it is here, else a document's raw excerpt, else (a sample, which holds all of it) its body. */
export function markdownSource(item: DocumentItem, loaded: string | undefined): string {
  if (loaded !== undefined) return loaded;
  return item.remote?.kind === "document" ? item.document.excerpt : item.document.body;
}

/** Whether the document's text is asked for: it is open (not folded into a pane), it is the person's own to fetch, and its excerpt is not all of it. */
export function asksForBody(item: DocumentItem, folded: boolean, isPage: boolean): boolean {
  if (folded || item.remote?.kind !== "document") return false;
  return isPage || !excerptIsWhole(item);
}
