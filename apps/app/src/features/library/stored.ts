/**
 * The person's Files and documents as Library items: what your Sylo keeps (`files_page`, `file`: core/files) and the documents it wrote
 * (`artifacts_page`: core/chat/documents), in the Library's own shape. Facts only; how an item looks is Face.tsx's.
 *
 *   itemFromFile(ref)        // a stored file: its name, type, size, folder, where it came from, and "Waiting to be stored" when it is
 *   itemFromDocument(ref)    // a document your Sylo wrote: Markdown whose words are its excerpt (the reader has the rest), or a web page (see below)
 *   itemFromPicture(ref)     // a picture your Sylo made, as a photo whose WebP is fetched by id when a tile or the viewer draws it
 *   itemFromRef(ref)         // either, by the ref's kind; a kind this app doesn't know is a plain file row
 *
 * A file's folder line is its `path`; the item holds it as `document.folder`, and `file.path` reads as the folder line ("Downloads", else "Files"). The folder
 * it is in (`drive_folders`) is `inFolder`.
 */

import { t } from "@lingui/core/macro";
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { FileRef } from "@sylo/protocol/client/files";
import { pictureFileBytes, pictureSizeOf } from "../../core/chat/pictures";
import { documentKind, documentName, fileMedia, SVG_MEDIA } from "../../core/files/kind";
import { hostOf } from "../../core/files/provenance";
import { htmlPreview } from "../chat/cards/artifacts/html";
import { fileName } from "../chat/cards/artifacts/names";
import { pagesFor, previewWords } from "../chat/cards/artifacts/wire";
import { appName } from "./storage/model";
import type { DocumentItem, LibrarySource, PhotoItem } from "./types";

/** The Library's id for a stored file, and for a document: one per thing, and apart from the samples' and the kept-from-Chat ids. */
export const fileItemId = (id: string) => id;
export const documentItemId = (id: string) => `doc-${id}`;

export { hostOf };

/** Where a file came from, in the words the Library says it ("From a browser task on example.com"). */
export function sourceOf(file: FileRef): LibrarySource {
  const at = Date.parse(file.at);
  // a copy the person saved from an app's folder says which app it came from
  if (file.fromApp !== undefined) {
    const app = appName(file.fromApp);
    return { kind: "stored", at, line: t`From ${app}` };
  }
  switch (file.source.kind) {
    case "download": {
      const host = hostOf(file.source.origin);
      return { kind: "stored", at, line: host ? t`From a browser task on ${host}` : t`From a browser task`, ...(host ? { site: host } : null) };
    }
    case "output":
      return { kind: "stored", at, line: t`Made by a task` };
    case "attachment":
      return { kind: "stored", at, line: t`Sent in Chat` };
    case "document":
      return { kind: "stored", at, line: t`Saved from a document` };
    case "device":
      return { kind: "stored", at, line: t`Added from a device` };
    default:
      // a kind a later minor adds: not claimed to come from a device
      return { kind: "stored", at, line: t`Kept by your Sylo` };
  }
}

/** A short word for the format: "PNG" for image/png, "CSV" for text/csv, from the name's extension when it has one, else the media type's subtype. */
export function labelOf(file: Pick<FileRef, "name" | "media">): string {
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(file.name)?.[1];
  const sub = file.media.split("/")[1] ?? "";
  const word = ext ?? sub.replace(/^x-/, "").split(/[+.]/)[0];
  return word ? word.toUpperCase() : t`File`;
}

/**
 * A stored file as an item. A PDF is a PDF; anything else is a file with its extension for a format. Its media type is its name's when the name says
 * (a file called hello.html is text/html whatever it was filed as: core/files/kind.ts), so a page is drawn as one by every viewer.
 */
export function itemFromFile(file: FileRef): DocumentItem {
  const pdf = file.media === "application/pdf";
  const folder = file.path;
  return {
    id: fileItemId(file.id),
    kind: "document",
    title: file.name,
    // what an agent kept from a task or a browser is Sylo's; what the person sent or added is theirs, so Saved holds it
    by: file.source.kind === "attachment" || file.source.kind === "device" ? "you" : "sylo",
    addedAt: Date.parse(file.at),
    source: sourceOf(file),
    remote: { kind: "file", id: file.id, ...(file.appFolder === true && file.app !== undefined ? { app: file.app } : null) },
    ...(file.thumb ? { thumb: file.thumb } : null),
    ...(file.folder === undefined ? null : { inFolder: file.folder }),
    contentOf: file.sha256,
    file: {
      name: file.name,
      mime: fileMedia(file),
      path: folder ?? "Files",
      bytes: file.size,
      id: file.id,
      sha256: file.sha256,
      ...(file.waiting ? { waiting: true } : null),
      ...(file.changed === undefined ? null : { changed: Date.parse(file.changed) }),
      ...(file.device === undefined ? null : { device: file.device }),
      ...(file.w === undefined || file.h === undefined ? null : { px: { w: file.w, h: file.h } }),
      ...(file.taken === undefined ? null : { taken: Date.parse(file.taken) }),
      ...(file.pages === undefined ? null : { pages: file.pages }),
      origin: file.source.kind,
    },
    document: { format: pdf ? "PDF" : "File", label: labelOf(file), ...(folder ? { folder } : null), pages: 0, excerpt: "", body: "" },
  };
}

/**
 * A document your Sylo wrote as an item: Markdown or a web page, its first lines for its face (the whole of it opens in the reader). A page is one by
 * its format, and also, read at the door, when its words begin as a page's (a document kept as Markdown before pages had a format of their own, titled
 * `hello.html`): nothing stored is rewritten, it is only drawn as what it is. A title alone decides nothing.
 */
export function itemFromDocument(ref: ArtifactRef): DocumentItem {
  const at = Date.parse(ref.changedAt);
  const whole = ref.bytes <= new TextEncoder().encode(ref.excerpt).length;
  const kind = documentKind({ title: ref.title, format: ref.format, head: ref.excerpt, whole });
  const made = {
    id: documentItemId(ref.id),
    kind: "document" as const,
    title: ref.title,
    by: "sylo" as const,
    addedAt: at,
    ...(ref.thumb ? { thumb: ref.thumb } : null),
    contentOf: String(ref.version),
  };
  const source: LibrarySource = { kind: "stored", at, line: t`Written by your Sylo` };
  const remote = { kind: "document" as const, id: ref.id, version: ref.version };
  switch (kind) {
    case "html": {
      const name = documentName(ref.title, "html");
      const { heading, text } = htmlPreview(ref.excerpt, ref.title);
      return {
        ...made,
        source,
        remote,
        file: { name, mime: "text/html", path: "Documents", bytes: ref.bytes },
        document: { format: "HTML", pages: 1, excerpt: ref.excerpt, body: [heading, text].filter(Boolean).join("\n\n") },
      };
    }
    case "svg":
      // a drawing: opened and drawn as an image from its whole words (the viewer and the thumbnailer ask for them), never as text and never as a page
      return {
        ...made,
        source,
        remote,
        file: { name: documentName(ref.title, "svg"), mime: SVG_MEDIA, path: "Documents", bytes: ref.bytes },
        document: { format: "File", label: t`SVG`, pages: 0, excerpt: ref.excerpt, body: "" },
      };
    case "json":
    case "csv": {
      // data filed as a note: read at the door as the file it is; nothing stored is rewritten. The viewer asks for the rest when the excerpt is not all of it
      const name = documentName(ref.title, kind);
      return {
        ...made,
        source,
        remote,
        file: { name, mime: fileMedia({ name, media: "text/plain" }), path: "Documents", bytes: ref.bytes },
        document: { format: "Code", language: kind, pages: ref.excerpt.split("\n").length, excerpt: ref.excerpt, body: ref.excerpt },
      };
    }
    default: {
      const name = documentName(ref.title, "markdown");
      return {
        ...made,
        source,
        remote,
        file: { name, mime: fileMedia({ name, media: "text/markdown" }), path: "Documents", bytes: ref.bytes },
        document: { format: "Markdown", pages: pagesFor(ref.bytes), excerpt: ref.excerpt, body: previewWords(ref.title, ref.excerpt) },
      };
    }
  }
}

/** What it takes to make a photo of a picture your Sylo made, from a ref or from the chat's card. */
export type PictureFacts = { id: string; title: string; width: number; height: number; bytes: number; at: number; kept: boolean };

/**
 * A picture your Sylo made as a photo. Its WebP is the document's body, fetched by `remote.id` when drawn, so `image` has no address yet (the list kept
 * for the next launch holds no pixels). One you saved is yours (Saved); one it made and you left is Sylo's.
 */
export function photoOfPicture(p: PictureFacts, source: LibrarySource = { kind: "stored", at: p.at, line: t`Made by your Sylo` }): PhotoItem {
  return {
    id: documentItemId(p.id),
    kind: "photo",
    title: p.title,
    by: p.kept ? "you" : "sylo",
    addedAt: p.at,
    source,
    remote: { kind: "document", id: p.id },
    // `bytes` counts the base64 text the body is; the file the person gets is the WebP itself
    file: { name: fileName(p.title, "webp"), mime: "image/webp", path: "Pictures", bytes: pictureFileBytes(p.bytes) },
    photo: { image: { uri: "" }, width: p.width, height: p.height },
  };
}

export function itemFromPicture(ref: ArtifactRef): PhotoItem {
  const at = Date.parse(ref.changedAt);
  return photoOfPicture({ id: ref.id, title: ref.title, ...pictureSizeOf(ref.excerpt), bytes: ref.bytes, at, kept: ref.kept });
}

/** A kind a later version adds, as a plain file: its title, its size, and its format as the word on it. */
function itemFromUnknown(ref: ArtifactRef): DocumentItem {
  const at = Date.parse(ref.changedAt);
  return {
    id: documentItemId(ref.id),
    kind: "document",
    title: ref.title,
    by: "sylo",
    addedAt: at,
    source: { kind: "stored", at, line: "Made by your Sylo" },
    remote: { kind: "document", id: ref.id },
    file: { name: ref.title, mime: "application/octet-stream", path: "Documents", bytes: ref.bytes },
    document: { format: "File", label: ref.format.toUpperCase(), pages: 0, excerpt: "", body: "" },
  };
}

export function itemFromRef(ref: ArtifactRef): DocumentItem | PhotoItem {
  switch (ref.kind) {
    case "document":
      return itemFromDocument(ref);
    case "picture":
      return itemFromPicture(ref);
    default:
      return itemFromUnknown(ref);
  }
}

/** Whether `bytes` start as a PDF does (`%PDF-`): a file called a PDF that is a page of HTML is never given to the browser's viewer. */
export function isPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}
