/**
 * What your Sylo's documents are on the wire, and how the app holds them. A document is a card on a message (an `ArtifactRef`: its title,
 * state, version and first lines), and its body is fetched by id when it is opened, so a thread never carries the words.
 *
 *   documentFromRef(ref)    // the chat's own card model (mock/cards/types DocumentArtifact) from a ref
 *   pictureFromRef(ref)     // the card model of a picture your Sylo made (PictureArtifact): its prompt, size and state; the WebP is fetched by id
 *   artifactFromRef(ref)    // either, by the ref's kind: a kind this app doesn't know is drawn as a document, as before it knew pictures
 *   pagesFor(bytes)         // "2 pages": a Markdown document's size as the PDF it exports to would run
 *   previewWords(t, e)      // an excerpt as plain words (a thumbnail, a screen reader), without the title it begins with
 *
 * The shapes are the client protocol's (packages/protocol client/artifacts.ts; docs/specs/client-protocol, rules 427 to 446 and 985, 986). A ref's
 * `excerpt` is the document's own source, at most 600 code points, cut at a block boundary: Markdown (`format` md), which a card draws with the safe
 * renderer (./DocumentMarkdown.tsx), or a web page's HTML (`format` html), which a card shows as its plain words (./html.ts). It is never shown as raw text.
 */
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { DocumentArtifact, PictureArtifact } from "@/mock/cards/types";
import { pictureSizeOf } from "../../../../core/chat/pictures";
import { documentKind } from "../../../../core/files/kind";

/** The answer to asking for a body (`artifact_get`). */
export type { BodyAnswer } from "@/core/chat/documents";
export type { ArtifactRef };

/** Characters one page of the exported PDF holds (Letter, Helvetica 11, 1 inch margins). */
const PAGE_BYTES = 3000;

export const pagesFor = (bytes: number) => Math.max(1, Math.ceil(bytes / PAGE_BYTES));

/** Markdown source as plain words: marks and structure gone, line breaks as spaces. */
export function plainWords(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, " ")
    .replace(/\|/g, " ")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The plain words of a card's excerpt without a repeat of the title it begins with (a document opens with its own heading). */
export function previewWords(title: string, excerpt: string): string {
  const words = plainWords(excerpt);
  const t = title.trim().toLowerCase();
  return t && words.toLowerCase().startsWith(t) ? words.slice(t.length).replace(/^[\s.:,;–—-]+/, "") : words;
}

/**
 * A web page is one page, however long its source. A document is a page by its format, and also when its words are one (a page kept as Markdown
 * before pages had a format of their own: read here, never rewritten), so the card and the reader draw the page, not its source.
 */
export function documentFromRef(ref: ArtifactRef): DocumentArtifact {
  // what it is comes from its words and its name together (core/files/kind.ts): the same answer the Library gives
  // a document still being written is not all of itself yet: its first words are read as the kind they begin as
  const whole = ref.state !== "writing" && ref.bytes <= new TextEncoder().encode(ref.excerpt).length;
  const kind = documentKind({ title: ref.title, format: ref.format, head: ref.excerpt, whole });
  const page = kind === "html";
  return {
    id: ref.id,
    kind: "document",
    title: ref.title,
    format: page ? "HTML" : kind === "svg" ? "SVG" : "Markdown",
    pages: page || kind === "svg" ? 1 : pagesFor(ref.bytes),
    excerpt: ref.excerpt,
    state: ref.state,
    version: ref.version,
    bytes: ref.bytes,
    kept: ref.kept,
    changedAt: Date.parse(ref.changedAt),
    ...(ref.runId ? { runId: ref.runId } : null),
    ...(ref.thread ? { thread: ref.thread } : null),
  };
}

export function pictureFromRef(ref: ArtifactRef): PictureArtifact {
  const { width, height } = pictureSizeOf(ref.excerpt);
  return {
    id: ref.id,
    kind: "picture",
    title: ref.title,
    width,
    height,
    version: ref.version,
    bytes: ref.bytes,
    kept: ref.kept,
    changedAt: Date.parse(ref.changedAt),
    ...(ref.runId ? { runId: ref.runId } : null),
    ...(ref.thread ? { thread: ref.thread } : null),
  };
}

export const artifactFromRef = (ref: ArtifactRef): DocumentArtifact | PictureArtifact => (ref.kind === "picture" ? pictureFromRef(ref) : documentFromRef(ref));
