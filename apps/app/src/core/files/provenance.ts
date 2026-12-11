// What a person recognises a stored file by, beside its name: where it is kept, where it came from and when. An email approval card says it of each file
// the email carries, found in this device's own list of Files by the file's SHA-256 and size, so a name that was changed afterwards cannot stand for another
// file (the commands spec, rule 130). Written on this device from its own list, never from your Sylo's words.
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { FileRef } from "@sylo/protocol/client/files";

import type { ApprovalRow, ApprovalWords } from "../chat/approval.ts";
import type { FilesEvent } from "../chat/store.ts";

/** The host of a page's address ("example.com"), without a leading "www.", or undefined when it has none. */
export function hostOf(origin: string | undefined): string | undefined {
  if (!origin) {
    return undefined;
  }
  try {
    return new URL(origin).host.replace(/^www\./, "") || undefined;
  } catch {
    return undefined;
  }
}

/** Where a file came from: "From a browser task on example.com", "From you". */
export function sourcePhrase(source: FileRef["source"]): string {
  switch (source.kind) {
    case "download": {
      const host = hostOf(source.origin);
      return host ? t`From a browser task on ${host}` : t`From a browser task`;
    }
    case "output":
      return t`Made by a task`;
    case "document":
      return t`Saved from a document`;
    case "attachment":
    case "device":
      return t`From you`;
    default:
      // a kind a later minor adds: not claimed to be the person's own
      return t`Kept in your Drive`;
  }
}

const SHORT = { month: "short", day: "numeric" } as const;
/** The day a file was kept, in the device's language, with the year when it is not this year's. */
export function keptDay(at: string, now: number): string {
  const kept = new Date(at);
  const year = kept.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const };
  const day = i18n.date(kept, { ...SHORT, ...year });
  return t`Kept ${day}`;
}

/** The one quiet line under an attached file: its folder, where it came from, the day it was kept, and the name it is kept by when that is another. */
export function fileNote(file: FileRef, attachedAs: string, now: number): string {
  // a file still waiting for a key is lost with your Sylo's storage until it is sealed (rule 773): the card does not call it kept
  const parts = [file.path, sourcePhrase(file.source), file.waiting ? t`Not saved yet` : keptDay(file.at, now)];
  if (file.name !== attachedAs) {
    const name = file.name;
    parts.unshift(t`Kept as ${name}`);
  }
  return parts.filter((part): part is string => part !== undefined && part !== "").join(" · ");
}

/** What a card says of a file that is not in the person's Files: the warning. */
export const notInLibrary = (): string => t`Not in your Drive`;

/**
 * The person's Files as this device knows them: what it has been told by `files_page`, `file` and `file_gone`, and whether it has read the whole list.
 * An attachment is looked up here by its hash and size; "unread" says the list has not been read yet, so nothing is claimed either way.
 */
export class KnownFiles {
  readonly #files = new Map<string, FileRef>();
  /** What was heard since the read in flight began: a file kept (its record) or gone (null), the last word of each. */
  readonly #since = new Map<string, FileRef | null>();
  #read: boolean = false;
  #reading: boolean = false;
  /** Counts the reads begun and the times the list was forgotten: a read that began before the last of either is stale. */
  #epoch: number = 0;

  /** Whether the whole list has been read (`complete`). */
  get read(): boolean {
    return this.#read;
  }

  /** One event heard: a page or a file adds, a file gone takes away. Whether a change is news to a card that shows notes is for the caller. */
  see(event: FilesEvent): void {
    if (event.kind === "files_page") {
      for (const file of event.files ?? []) {
        this.#files.set(file.id, file);
      }
    } else if (event.kind === "file") {
      this.#files.set(event.file.id, event.file);
      if (this.#reading) {
        this.#since.set(event.file.id, event.file);
      }
    } else if (event.kind === "file_gone") {
      this.#files.delete(event.id);
      if (this.#reading) {
        this.#since.set(event.id, null);
      }
    }
  }

  /** A read of the whole list is about to be asked: what is heard until `complete` is kept, to be laid over what the read finds. Returns the read's token. */
  begin(): number {
    this.#epoch += 1;
    this.#reading = true;
    this.#since.clear();
    return this.#epoch;
  }

  /**
   * The whole list, read, with a file gone since the read began taken out and a file kept since put in (the read cannot tell of either). False, and nothing
   * taken, when the read is stale: the list was forgotten, or another read began, since `token` was given.
   */
  complete(files: readonly FileRef[], token: number = this.#epoch): boolean {
    if (token !== this.#epoch) {
      return false;
    }
    this.#files.clear();
    for (const file of files) {
      this.#files.set(file.id, file);
    }
    for (const [id, news] of this.#since) {
      if (news === null) {
        this.#files.delete(id);
      } else if (!this.#files.has(id)) {
        this.#files.set(id, news);
      }
    }
    this.#since.clear();
    this.#reading = false;
    this.#read = true;
    return true;
  }

  /** The list is no longer known to be whole (the connection was lost): a lookup says "unread" until it is read again, and a read on its way is stale. */
  forget(): void {
    this.#epoch += 1;
    this.#reading = false;
    this.#since.clear();
    this.#files.clear();
    this.#read = false;
  }

  /** The file with this SHA-256 (base64url) and size, the newest when several share them; undefined when none, "unread" before the list is read. */
  find(sha256: string, size: number): FileRef | "unread" | undefined {
    if (!this.#read) {
      return "unread";
    }
    let found: FileRef | undefined;
    for (const file of this.#files.values()) {
      if (file.sha256 === sha256 && file.size === size && (found === undefined || file.at > found.at)) {
        found = file;
      }
    }
    return found;
  }
}

/** A card's words with a quiet line under each attached file: what the file is in the person's Library, or that it is not there. Unchanged while the list is unread. */
export function withFileNotes(words: ApprovalWords, known: Pick<KnownFiles, "find">, now: number): ApprovalWords {
  if (!words.rows.some((row) => row.of !== undefined)) {
    return words;
  }
  const rows = words.rows.map((row): ApprovalRow => {
    if (row.of === undefined) {
      return row;
    }
    const file = known.find(row.of.sha256, row.of.size);
    // what this device found wrong with the name stays beside the Library's word, and is said before the list is read
    const problem = row.problem === undefined ? [] : [row.problem];
    if (file === "unread") {
      return problem.length === 0 ? row : { ...row, note: problem.join(" ") };
    }
    return { ...row, note: [...problem, file === undefined ? notInLibrary() : fileNote(file, row.of.name, now)].join(" ") };
  });
  return { ...words, rows };
}
