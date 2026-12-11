/**
 * Opening a file a session's reply names (client protocol, rule 1045): the path made whole, the file fetched part by part from the Mac that holds it, and the
 * words for each way it can fail. The viewers are the chat's own (../../features/chat/attachments); this only brings them the bytes. The Mac's host reads the
 * file and decides whether it may (only the session's folders, never a key or a secret): nothing here confines anything, it only refuses what is no path.
 */
import { t } from "@lingui/core/macro";
import { decodeBase64url } from "@sylo/protocol/base64url";
import {
  isRemoteFilePath,
  MAX_REMOTE_FILE_BYTES,
  MAX_REMOTE_FILE_PARTS,
  MAX_REMOTE_FOLDER_ENTRIES,
  REMOTE_FILE_PART_BYTES,
  remoteFilePartBytes,
} from "@sylo/protocol/client/remote-files";

import type { Row } from "./data/rows";
import type { FilePart, ListedEntry, Listing } from "./source";

/** How many parts are asked for at once. */
export const PARTS_IN_FLIGHT = 4;

/**
 * The path a link names, made whole: `~/` or absolute, as the host takes it. A path with no start is the session's folder's (`folder` is in `~/` form), and
 * `.` and `..` are settled here because the host takes neither. A path that climbs out of the home folder or the root names nothing, and neither does one the
 * wire would not carry.
 */
export function resolveCodePath(raw: string, folder: string): string | undefined {
  const rooted = raw.startsWith("~/") || raw.startsWith("/");
  // a session whose folder is not known (a row made before the list named it) has no place a relative link starts from: never read it from the root
  if (!rooted && !(folder.startsWith("~") || folder.startsWith("/"))) return undefined;
  const base = rooted ? raw : `${folder.replace(/\/+$/, "")}/${raw}`;
  const tilde = base.startsWith("~/");
  if (!tilde && !base.startsWith("/")) return undefined;
  const parts: string[] = [];
  for (const segment of base.slice(tilde ? 2 : 1).split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.pop() === undefined) return undefined;
      continue;
    }
    parts.push(segment);
  }
  if (parts.length === 0) return undefined;
  const path = `${tilde ? "~/" : "/"}${parts.join("/")}`;
  return isRemoteFilePath(path) && new TextEncoder().encode(path).length <= 1024 ? path : undefined;
}

const MAX_HINTS = 8;
const WORD_EDGES = /^[^\w~/.]+|[^\w/]+$/g;

/**
 * Where else a link's file may be: the paths this session's own rows hold that end in what the link names, newest first (the whole path of a call that wrote or
 * read it, then the paths its result and the program's words give). A link in a reply often names a file by its bare name, written in another folder than the
 * one the session runs in (by a helper, or in a worktree). Only rows of this session are read, and the host judges each path as any other.
 */
export function pathsNamed(rows: readonly Row[], raw: string): string[] {
  if (raw.startsWith("/") || raw.startsWith("~/")) return [];
  const want = raw.replace(/^(?:\.\/)+/, "");
  if (want === "" || want.startsWith("../")) return [];
  const found: string[] = [];
  const take = (candidate: string): void => {
    const path = candidate.replace(WORD_EDGES, "");
    if (path.endsWith(`/${want}`) && !found.includes(path) && found.length < MAX_HINTS) found.push(path);
  };
  const words = (text: string): void => {
    for (const word of text.split(/[\s"'`()<>[\],;]+/)) if (word.includes(want)) take(word);
  };
  for (let i = rows.length - 1; i >= 0 && found.length < MAX_HINTS; i -= 1) {
    const row = rows[i];
    if (row === undefined) continue;
    if (row.kind === "steps") {
      for (const step of [...row.steps].reverse()) {
        if (step.path !== undefined) take(step.path);
        if (step.out !== undefined) words(step.out);
      }
    } else if (row.kind === "assistant") words(row.text);
  }
  return found;
}

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const OTHER_TYPES: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  aac: "audio/aac",
  m4a: "audio/mp4",
  m4b: "audio/mp4",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  pdf: "application/pdf",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  txt: "text/plain",
  json: "application/json",
  html: "text/html",
  xml: "application/xml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const extOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

/** The type a file's name says it is (the host sends bytes and a name, not a type). */
export function mimeOf(name: string): string {
  const ext = extOf(name);
  return IMAGE_TYPES[ext] ?? OTHER_TYPES[ext] ?? "application/octet-stream";
}

/** Whether a name ends in an extension (`notes.md`, not `docs`, `.env` or `Makefile`): a path with none is probably a folder. */
export function hasExtension(name: string): boolean {
  return extOf(name) !== "";
}

/** A picture the lightbox draws. */
export function isPicture(name: string): boolean {
  return IMAGE_TYPES[extOf(name)] !== undefined;
}

/** The words for a file that would not open: the wire's `code` and `detail`, in sentences. */
export function fileWords(code: string, detail: string | undefined, host: string, tried?: readonly string[]): string {
  if (code === "not_found" && detail !== "not_a_file" && tried !== undefined && tried.length > 0) {
    const where = tried.join(", ");
    return t`That file isn’t there anymore. Looked in ${where}.`;
  }
  if (code === "not_found") return detail === "not_a_file" ? t`That isn’t a file.` : t`That file isn’t there anymore.`;
  if (code === "outside_folders") return t`That file is outside the folders this session works in.`;
  if (code === "not_allowed" && detail === "secret_store") return t`Keys and secret files never open here.`;
  if (code === "not_allowed" && detail === "not_previewable")
    return t`This file can’t be shown here. It isn’t a kind that opens, or it is locked or too complicated to read.`;
  if (code === "rate_limited") return t`You’ve opened a lot of files just now. Wait a minute and try again.`;
  if (code === "not_allowed") return t`This session’s files can’t be opened from here.`;
  if (code === "too_large") return t`That file is too big to open here. Open it on your computer to see it.`;
  if (code === "busy") return t`${host} is opening another big file. Try again in a moment.`;
  if (code === "offline") return t`${host} is idle. Try again when it’s back.`;
  if (code === "unsupported") return t`Sylo on ${host} needs an update to open files. Open Sylo on that Mac and update it.`;
  if (code === "needs_permission") return t`${host} needs your say-so first. Open Sylo there and allow it.`;
  if (code === "no_keys") return t`Your Sylo is locked right now. Try again in a moment.`;
  if (code === "unavailable" || code === "no_answer") return t`Your Sylo couldn’t be reached. Try again in a moment.`;
  if (code === "device_required") return t`Open this in the Sylo app on your Mac or phone to see files.`;
  return t`Couldn’t open that file. Try again.`;
}

/** The words for a folder that would not open: the wire's `code` and `detail`, in sentences. */
export function folderWords(code: string, detail: string | undefined, host: string): string {
  if (code === "not_found") return detail === "not_a_folder" ? t`That isn’t a folder.` : t`That folder isn’t there anymore.`;
  if (code === "outside_folders") return t`That folder is outside the folders this session works in.`;
  if (code === "not_allowed" && detail === "secret_store") return t`Hidden and secret folders never open here.`;
  if (code === "not_allowed") return t`This session’s folders can’t be opened from here.`;
  if (code === "needs_permission" && detail === "full_disk_access") return t`${host} needs Full Disk Access to show that folder. Open Sylo there and allow it.`;
  if (code === "unsupported") return t`Sylo on ${host} needs an update to show folders. Open Sylo on that Mac and update it.`;
  if (code === "rate_limited") return t`You’ve opened a lot of folders just now. Wait a minute and try again.`;
  if (code === "device_required") return t`Open this in the Sylo app on your Mac or phone to see folders.`;
  // the rest read as a file's do: the Mac away, Sylo locked, no answer, needing say-so
  if (code === "offline") return t`${host} is idle. Try again when it’s back.`;
  if (code === "needs_permission") return t`${host} needs your say-so first. Open Sylo there and allow it.`;
  if (code === "no_keys") return t`Your Sylo is locked right now. Try again in a moment.`;
  if (code === "unavailable" || code === "no_answer") return t`Your Sylo couldn’t be reached. Try again in a moment.`;
  return t`Couldn’t open that folder. Try again.`;
}

/**
 * The failures that can pass on their own, so the sheet offers Try again for them: the Mac was away or the line was down, Sylo was locked a moment, the
 * file was not whole when it came, or the person opened a lot of files just now. The others (a file outside the session's folders, gone, too big, of a
 * kind that does not open, a secret, or a browser that may not read files) are the same on the next try, and the sheet offers Close alone.
 */
const PASSES = new Set(["offline", "unavailable", "no_answer", "no_keys", "failed", "rate_limited", "busy"]);
export const canTryAgain = (code: string): boolean => PASSES.has(code);

/** What came of fetching a file: its bytes whole, or why not. `aborted` when the person closed it first. */
export type Fetched =
  | { readonly ok: true; readonly name: string; readonly size: number; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly code: string; readonly detail?: string }
  | { readonly ok: false; readonly code: "aborted" };

export interface FetchOptions {
  readonly aborted: () => boolean;
  /** Called after each part comes: how many of how many. */
  readonly progress?: (got: number, parts: number) => void;
}

const BAD: Fetched = { ok: false, code: "failed" };

/** One part, checked against what the first part said the file is. */
function checkPart(part: FilePart, want: number, head: { name: string; size: number; parts: number } | undefined): Uint8Array | undefined {
  if (!part.ok || part.part !== want) return undefined;
  if (head !== undefined && (part.name !== head.name || part.size !== head.size || part.parts !== head.parts)) return undefined;
  if (
    part.size < 1 ||
    part.size > MAX_REMOTE_FILE_BYTES ||
    part.parts !== Math.ceil(part.size / REMOTE_FILE_PART_BYTES) ||
    part.parts > MAX_REMOTE_FILE_PARTS
  ) {
    return undefined;
  }
  const bytes = decodeBase64url(part.data);
  return bytes !== undefined && bytes.length === remoteFilePartBytes(part.size, part.part) ? bytes : undefined;
}

/**
 * Fetches the file part by part: the first alone (it says how long the file is), then the middle parts a few at a time, then the last alone (the host lets
 * the file go when it gives the last part, so no other may be on its way). A part that disagrees with the first, or is
 * the wrong length, ends the fetch: a file that is not whole is never handed to a viewer.
 */
export async function fetchFile(file: (part: number) => Promise<FilePart>, options: FetchOptions): Promise<Fetched> {
  const first = await file(1);
  if (options.aborted()) return { ok: false, code: "aborted" };
  if (!first.ok) return first.detail === undefined ? { ok: false, code: first.code } : { ok: false, code: first.code, detail: first.detail };
  const firstBytes = checkPart(first, 1, undefined);
  if (firstBytes === undefined) return BAD;
  const head = { name: first.name, size: first.size, parts: first.parts };
  const chunks: (Uint8Array | undefined)[] = new Array(head.parts).fill(undefined);
  chunks[0] = firstBytes;
  let got = 1;
  options.progress?.(got, head.parts);
  let failure: Fetched | undefined;
  const take = async (part: number): Promise<void> => {
    const answer = await file(part);
    if (failure !== undefined || options.aborted()) return;
    if (!answer.ok) {
      failure = answer.detail === undefined ? { ok: false, code: answer.code } : { ok: false, code: answer.code, detail: answer.detail };
      return;
    }
    const bytes = checkPart(answer, part, head);
    if (bytes === undefined) {
      failure = BAD;
      return;
    }
    chunks[part - 1] = bytes;
    got += 1;
    options.progress?.(got, head.parts);
  };
  // the middle parts come a few at a time; the last comes after them all, because the host lets the file go when it gives the last part
  let next = 2;
  const worker = async () => {
    while (failure === undefined && !options.aborted() && next < head.parts) {
      const part = next;
      next += 1;
      await take(part);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARTS_IN_FLIGHT, Math.max(0, head.parts - 2)) }, worker));
  if (head.parts > 1 && failure === undefined && !options.aborted()) await take(head.parts);
  if (options.aborted()) return { ok: false, code: "aborted" };
  if (failure !== undefined) return failure;
  const bytes = new Uint8Array(head.size);
  let at = 0;
  for (const chunk of chunks) {
    if (chunk === undefined) return BAD;
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { ok: true, name: head.name, size: head.size, bytes };
}

/** What came of listing a folder: its entries, or why not. `aborted` when the person closed it first. */
export type FetchedFolder =
  | { readonly ok: true; readonly name: string; readonly entries: readonly ListedEntry[]; readonly more: number; readonly truncated: boolean }
  | { readonly ok: false; readonly code: string; readonly detail?: string }
  | { readonly ok: false; readonly code: "aborted" };

/**
 * Asks for a folder's entries and keeps only what a row can show: a name with a `/` is no entry of this folder, and a list longer than the wire's cap is cut (the
 * rest is counted in `more`). A listing that is not whole is never drawn.
 */
export async function fetchFolder(listing: () => Promise<Listing>, options: { readonly aborted: () => boolean }): Promise<FetchedFolder> {
  const got = await listing();
  if (options.aborted()) return { ok: false, code: "aborted" };
  if (!got.ok) return got.detail === undefined ? { ok: false, code: got.code } : { ok: false, code: got.code, detail: got.detail };
  const kept = got.entries.filter((entry) => entry.name !== "" && !entry.name.includes("/")).slice(0, MAX_REMOTE_FOLDER_ENTRIES);
  return { ok: true, name: got.name, entries: kept, more: got.more + (got.entries.length - kept.length), truncated: got.truncated };
}
