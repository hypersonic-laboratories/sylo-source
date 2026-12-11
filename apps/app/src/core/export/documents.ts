// The documents your Sylo wrote, for the export: read whole from its connection with `artifacts_list` and `artifact_get` (client protocol, rules 434 and
// 436), since they are sealed in your Sylo's own storage and the backend holds none of them. Reads are paced under the connection's limit of 30 a minute
// (rule 438), so a library of two hundred takes minutes, not a refusal. Markdown is the body as it is; nothing is converted. A picture your Sylo made
// is a document whose body is its WebP in base64: the archive holds the WebP itself, under `pictures/` beside the pictures of pages.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";

import { documentBody, documentLibrary } from "../chat/documents.ts";
import { pictureBytes } from "../chat/pictures.ts";
import type { ChatStore } from "../chat/store.ts";
import { type DocumentKind, documentKind, startsAsPage } from "../files/kind.ts";

/** What the archive reads of the documents: the references, and each body (undefined when it could not be read). */
export interface ExportDocuments {
  readonly list: () => Promise<readonly ArtifactRef[]>;
  readonly body: (id: string) => Promise<string | undefined>;
}

/** A connection allows 30 reads a minute; the export keeps to 28 and waits for the oldest to age out. */
const READS = 28;
const WINDOW_MS = 60_000;
/** How often a body refused as busy is asked for again, and how many times before it is left unread. */
const RETRIES = 3;

/** The documents `chat` shows, or undefined when this connection takes none. `sleep` and `now` are the clock's, for a test. */
export function exportDocumentsOf(
  chat: ChatStore,
  clock: { readonly now: () => number; readonly sleep: (ms: number) => Promise<void> } = {
    now: () => Date.now(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  },
): ExportDocuments | undefined {
  if (!chat.takesDocuments) {
    return undefined;
  }
  const reads: number[] = [];
  /** Waits until a read may go out, and counts it. */
  const paced = async (): Promise<void> => {
    for (;;) {
      const now = clock.now();
      while (reads.length > 0 && now - (reads[0] ?? 0) >= WINDOW_MS) {
        reads.shift();
      }
      if (reads.length < READS) {
        reads.push(now);
        return;
      }
      await clock.sleep(WINDOW_MS - (now - (reads[0] ?? 0)) + 50);
    }
  };
  return {
    list: async () => {
      await paced();
      return documentLibrary(chat);
    },
    body: async (id) => {
      for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
        await paced();
        const answer = await documentBody(chat, id);
        if (answer.kind === "text") {
          return answer.text;
        }
        if (answer.kind !== "refused" || answer.code !== "busy") {
          return undefined;
        }
        await clock.sleep(2000);
      }
      return undefined;
    },
  };
}

const EXTENSION: Readonly<Record<DocumentKind, string>> = { html: "html", svg: "svg", json: "json", csv: "csv", markdown: "md" };

/**
 * A file name for a document: its title in lower-case letters, digits and hyphens, and the start of its id so two of one title differ; the extension of
 * what it is (`documentKind`, from its words and its title: the same answer the Library gives): `.md`, `.html` for a web page, `.svg`, `.json`, `.csv`.
 */
export function documentFile(ref: Pick<ArtifactRef, "id" | "title"> & { format?: ArtifactRef["format"]; excerpt?: string; bytes?: number }): string {
  const words = ref.title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "");
  const head = ref.excerpt ?? "";
  const whole = ref.bytes !== undefined && ref.bytes <= new TextEncoder().encode(head).length;
  const read = documentKind({ title: ref.title, format: ref.format ?? "md", head, whole });
  // a note that is only a fragment of a page stays `.md`: an export is not renamed into a file a browser would open with full network, outside the app's sandbox
  const kind = read === "html" && ref.format !== "html" && !startsAsPage(head) ? "markdown" : read;
  return `documents/${words === "" ? "document" : words}-${ref.id
    .slice(0, 6)
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, "x")}.${EXTENSION[kind]}`;
}

/** The file a picture your Sylo made is written to: its id (a picture's prompt is a sentence, not a name), so no two collide. */
export function pictureFileName(ref: Pick<ArtifactRef, "id">): string {
  return `pictures/${ref.id}.webp`;
}

/** Where a body goes in the archive and the bytes it is written as: a document's text as it is, a picture's base64 decoded to its WebP (none when it isn't). */
export function placeBody(
  ref: Pick<ArtifactRef, "id" | "title" | "kind"> & { format?: ArtifactRef["format"]; excerpt?: string; bytes?: number },
  text: string | undefined,
): { file: string; bytes: Uint8Array | undefined } {
  if (ref.kind === "picture") {
    return { file: pictureFileName(ref), bytes: text === undefined ? undefined : pictureBytes(text) };
  }
  const bytes = text === undefined ? undefined : new TextEncoder().encode(text);
  // what it is comes from all of its words when they are here
  return { file: documentFile(text === undefined || bytes === undefined ? ref : { ...ref, excerpt: text, bytes: bytes.length }), bytes };
}
