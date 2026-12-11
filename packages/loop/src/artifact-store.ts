// Where the documents your Sylo writes are kept (client protocol, rules 427 to 446): one record for each document, with its body apart. Every
// store implements it, the sealed one for an account and the plaintext one for local development, so the desk that writes documents and the
// frames that read them see one shape. What a store keeps in the clear is content-free (an id, times, a version, a state, a size, the message and
// run and thread it hangs on, whether it is kept); the title, the excerpt and the body are sealed.
import {
  type ArtifactRef,
  artifactRefSchema,
  artifactTitle,
  checkArtifactBody,
  excerptOf,
  MAX_ARTIFACTS,
  MAX_ARTIFACTS_TOTAL_BYTES,
  pictureExcerpt,
} from "@sylo/protocol/client/artifacts";

export type { ArtifactRef };

/** The clear columns of a document, as a store holds them. */
export interface ArtifactRow {
  readonly id: string;
  /** Created and last changed, in milliseconds. */
  readonly at: number;
  readonly changed: number;
  readonly version: number;
  readonly state: ArtifactRef["state"];
  readonly kept: boolean;
  readonly bytes: number;
  readonly seq: number | undefined;
  readonly runId: string | undefined;
  readonly thread: string | undefined;
}

/** What is sealed of a document besides its body. A picture (rule 910) says so here, so no column changes; its excerpt is its size. */
export interface ArtifactWords {
  readonly title: string;
  readonly excerpt: string;
  readonly picture?: true;
  /** A document that is a web page, `format` `html` (rules 985 and 986): its body and excerpt are HTML source. Sealed here too, so no column changes. */
  readonly html?: true;
  /**
   * Whether outside words (a page, a mail, a download, what a program printed) were in view of the work that wrote the body: true or false, sealed
   * with the words so the mark and the document are one record. Absent on a document kept before it was recorded: read as outside (`ArtifactStore.outside`),
   * since only a model writes a document and what it had in view then is not known.
   */
  readonly outside?: boolean;
  /** When the person moved it to Trash (ms), while it is there (capability `doc_trash`): sealed with the words, and only while it is in Trash. */
  readonly trashed?: number;
}

/** The format a reference names for what its words say it is (rules 910 and 985). */
function formatOf(words: ArtifactWords): ArtifactRef["format"] {
  if (words.picture === true) {
    return "webp";
  }
  return words.html === true ? "html" : "md";
}

/** The marks of what a library item is that its words carry: a picture, a web page, or neither (Markdown). */
export function formatMarks(words: { readonly picture?: unknown; readonly html?: unknown }): { readonly picture?: true; readonly html?: true } {
  if (words.picture === true) {
    return { picture: true };
  }
  return words.html === true ? { html: true } : {};
}

/** The outside mark of what a record says, or none for a record that does not: `ArtifactWords.outside`. */
export function outsideMark(words: { readonly outside?: unknown }): { readonly outside?: boolean } {
  return typeof words.outside === "boolean" ? { outside: words.outside } : {};
}

/**
 * The outside mark a document has after `change` (`ArtifactWords.outside`) when it had `was`: once true it stays true; a new body written with outside
 * words in view makes it true; a document with no mark stays so (it is read as outside), since the new body is whole but its writer may have read the old one.
 */
export function outsideAfter(was: boolean | undefined, change: Pick<ArtifactChange, "text" | "outside">): boolean | undefined {
  if (was === true || (change.text !== undefined && change.outside === true)) {
    return true;
  }
  return was;
}

/** A document to write: its body whole. The store gives it version 1. */
export interface NewArtifact {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly state: "writing" | "ready";
  /** A picture: `text` is the WebP's bytes in base64 and the excerpt is this size (rule 911). Never `writing`. */
  readonly picture?: { readonly width: number; readonly height: number };
  /** A web page (rules 985 and 986): `text` is its HTML source, kept and shown as a page; a revise keeps it one. */
  readonly html?: true;
  readonly now: number;
  readonly runId?: string;
  readonly thread?: string;
  /** The Hub app whose task wrote it, whose it then is in the Drive's bar; none for the person's own and your Sylo's. Kept beside the row, never in its words. */
  readonly app?: string;
  /** Whether outside words were in view of the work that writes it: required, so every writer says (`ArtifactWords.outside`). */
  readonly outside: boolean;
}

/** What may change of a document: any of its title, its body (whole) and its state. A change of none is none. */
export interface ArtifactChange {
  readonly title?: string;
  readonly text?: string;
  readonly state?: ArtifactRef["state"];
  /** Whether outside words were in view of the work that gives the new `text`; it marks the document only with a `text` (`outsideAfter`). */
  readonly outside?: boolean;
}

export type ArtifactRefusal = "invalid" | "too_large" | "full" | "stale" | "not_found";

export class ArtifactRefused extends Error {
  readonly code: ArtifactRefusal;

  constructor(code: ArtifactRefusal) {
    super(`the documents refused the write: ${code}`);
    this.name = "ArtifactRefused";
    this.code = code;
  }
}

export interface ArtifactPage {
  readonly limit: number;
  /** Start after this document: older by `changed`, then by id. */
  readonly before?: { readonly changedAt: number; readonly id: string };
}

export interface ArtifactStore {
  /** Keeps a new document. Throws `ArtifactRefused`: `invalid` for a title or body the checks refuse, `too_large`, `full` past the caps. */
  create(input: NewArtifact): Promise<ArtifactRef>;
  /**
   * Changes a document when it is at `expectedVersion`, raising its version if anything changed. Answers the reference as it stands; undefined for
   * none with the id. Throws `ArtifactRefused`: `stale` for another version, `invalid`, `too_large`, `full` (the total of bodies would pass its cap).
   */
  revise(id: string, change: ArtifactChange, expectedVersion: number, now: number): Promise<ArtifactRef | undefined>;
  /** The reference to a document and its body, or none. Needs the key. */
  get(id: string): Promise<{ readonly ref: ArtifactRef; readonly text: string } | undefined>;
  /** The references to these documents, those that exist. */
  refs(ids: readonly string[]): Promise<readonly ArtifactRef[]>;
  /** Newest change first, none in Trash. A document that can't be read is passed over. */
  list(page: ArtifactPage): Promise<readonly ArtifactRef[]>;
  /** The documents still `writing` that no change has touched since `before` (ms), oldest first, at most `limit`. A document that can't be read is passed over. */
  writingSince(before: number, limit: number): Promise<readonly ArtifactRef[]>;
  /**
   * Whether outside words went into each of these documents that are kept (`ArtifactWords.outside`): true or false, and undefined for one with no mark,
   * which `itemOutside` reads as outside. A document not kept is left out. The one way every reader asks.
   */
  outside(ids: readonly string[]): Promise<ReadonlyMap<string, boolean | undefined>>;
  /** The documents hung under each of these messages and not in Trash, newest change first, for the messages that have any. */
  forMessages(seqs: readonly number[]): Promise<ReadonlyMap<number, readonly ArtifactRef[]>>;
  /** Hangs documents under the message `seq`, those not hung under one yet. Answers the references changed. */
  attach(ids: readonly string[], seq: number): Promise<readonly ArtifactRef[]>;
  /** Whether there is room for `items` more documents of `bytes` together, as `create` would find it. Needs the key. Nothing is kept or reserved. */
  room(bytes: number, items: number): Promise<boolean>;
  /** Marks a document kept (the person's save, which no work revises), or not; no version change, and neither way is ever released for its age. Undefined for none with the id. */
  keep(id: string, kept: boolean): Promise<ArtifactRef | undefined>;
  /** Removes a document and its body; false for none with the id. */
  remove(id: string): Promise<boolean>;
  /** How many documents, and how many bytes of body together, those in Trash with the rest. */
  usage(): Promise<{ readonly count: number; readonly bytes: number }>;
  /**
   * Moves a document to Trash at `at` (ms), or back out of it with undefined: its words change and its version and `changed` don't, so it comes back to its place. Answers
   * the reference as it stands; undefined for none with the id. Needs the key.
   */
  trash(id: string, at: number | undefined): Promise<ArtifactRef | undefined>;
  /** The documents in Trash, newest trashed first, at most `limit`. Needs the key. A document that can't be read is passed over. */
  inTrash(limit: number): Promise<readonly ArtifactRef[]>;
  /** What is in Trash by the clear mark alone, with no key: the ids moved there at `before` (ms) or earlier, oldest first, at most `limit`. */
  trashedBy(before: number, limit: number): Promise<readonly string[]>;
  /** What Trash holds by the clear mark alone, with no key: how many documents, their bytes, and when the first went in (ms). */
  trashHeld(): Promise<{ readonly count: number; readonly bytes: number; readonly first: number | undefined }>;
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** The reference a document's columns and words make. */
export function refOf(row: ArtifactRow, words: ArtifactWords): ArtifactRef {
  return {
    id: row.id,
    kind: words.picture === true ? "picture" : "document",
    format: formatOf(words),
    title: words.title,
    version: row.version,
    state: row.state,
    excerpt: words.excerpt,
    bytes: row.bytes,
    at: iso(row.at),
    changedAt: iso(row.changed),
    kept: row.kept,
    ...(row.runId === undefined ? {} : { runId: row.runId }),
    ...(row.thread === undefined ? {} : { thread: row.thread }),
    ...(row.seq === undefined ? {} : { seq: row.seq }),
    ...(words.trashed === undefined ? {} : { trashed: words.trashed }),
  };
}

/** The Trash mark a record says, or none for one that is not in Trash: `ArtifactWords.trashed`. */
export function trashedMark(words: { readonly trashed?: unknown }): { readonly trashed?: number } {
  return typeof words.trashed === "number" && Number.isSafeInteger(words.trashed) && words.trashed >= 0 ? { trashed: words.trashed } : {};
}

/** A reference as the schema reads it, or undefined. */
export function readRef(value: unknown): ArtifactRef | undefined {
  const read = artifactRefSchema.safeParse(value);
  return read.success ? read.data : undefined;
}

/** The checked title and body of a write: what to keep, or the refusal. */
export function checkedWrite(
  title: string | undefined,
  text: string | undefined,
  picture?: NewArtifact["picture"],
): { title?: string; text?: string; bytes?: number; excerpt?: string } {
  const checked: { title?: string; text?: string; bytes?: number; excerpt?: string } = {};
  if (title !== undefined) {
    const kept = artifactTitle(title);
    if (kept === undefined) {
      throw new ArtifactRefused("invalid");
    }
    checked.title = kept;
  }
  if (text !== undefined) {
    const body = checkArtifactBody(text);
    if (!body.ok) {
      throw new ArtifactRefused(body.code === "too_large" ? "too_large" : "invalid");
    }
    checked.text = body.text;
    checked.bytes = body.bytes;
    checked.excerpt = picture === undefined ? excerptOf(body.text) : pictureExcerpt(picture.width, picture.height);
  }
  return checked;
}

/** The most a Library holds in all (rules 430 and 913): its documents and pictures, and their bytes of body together. */
export interface LibraryTotals {
  readonly items: number;
  readonly bytes: number;
}

/** The Library's totals as the client protocol states them. */
export const LIBRARY_TOTALS: LibraryTotals = Object.freeze({ items: MAX_ARTIFACTS, bytes: MAX_ARTIFACTS_TOTAL_BYTES });

/**
 * Whether a store holding `held` has room for `items` more documents of `adding` bytes together: how a Library is found full before anything is made and
 * paid for. Without `totals`, as where the disk that holds the store is its only limit, there is always room.
 */
export function hasRoomFor(
  held: { readonly count: number; readonly bytes: number },
  adding: number,
  items: number,
  totals: LibraryTotals | undefined,
): boolean {
  return totals === undefined || (held.count + items <= totals.items && held.bytes + adding <= totals.bytes);
}

/** Whether a store holding `count` documents and `bytes` of body has room for a new one of `adding` bytes, or for `adding` more bytes in an old one. */
export function hasRoom(held: { readonly count: number; readonly bytes: number }, adding: number, isNew: boolean, totals: LibraryTotals | undefined): boolean {
  return totals === undefined || ((!isNew || held.count < totals.items) && held.bytes + adding <= totals.bytes);
}
