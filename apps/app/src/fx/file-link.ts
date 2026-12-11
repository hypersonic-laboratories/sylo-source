/**
 * A link a reply makes to a file: `[notes.md](docs/notes.md)`, `[queue.ts](src/queue.ts:42)`, `[chart](/Users/me/proj/chart.png)` or `file:///Users/me/proj/a.pdf`
 * (what a coding session writes when it names a file it made or read). Tapping it opens the file in the app's own viewers, when the screen the reply is on can
 * fetch it (Remote's thread, where the file lies on the person's Mac); anywhere else it opens nothing, as any link that is not a web address.
 *
 * This reads only the address: the path it names, as the reply wrote it (relative, `~/` or absolute), with a line number or `#L` anchor taken off and the
 * percent signs decoded. What it is relative to, and whether it may be read, is the opener's to say; the Mac's own host decides the last (it reads only the
 * session's folders). Web addresses, mail, phone numbers and this app's own scheme are never files.
 */

import { createContext } from "react";

/** What a link names: the path, and whether the reply wrote it as a folder (a trailing `/`, which the path itself does not keep). */
export interface LinkTarget {
  readonly path: string;
  readonly folder: boolean;
}

/**
 * What a link names, or undefined when the address is not a file's or folder's: it has a scheme other than `file:`, names no path, or holds a control character.
 * A path that ends in `/` is a folder (`[src](src/)`): the `/` is taken off and `folder` says so. A path with no `/` at its end may still be a folder; the opener finds out.
 */
export function linkTargetOf(href: string): LinkTarget | undefined {
  let rest = href.trim();
  if (rest === "" || rest.startsWith("#") || rest.startsWith("//") || rest.startsWith("?")) return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(rest);
  if (scheme !== null) {
    if (scheme[1]?.toLowerCase() !== "file") return undefined;
    // `file:///path` and `file://localhost/path`; a file on another machine is not one of these
    const local = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(rest);
    if (local?.[1] === undefined) return undefined;
    rest = local[1];
  }
  // a query or an anchor is not part of a path (`#L10-L20` points at lines)
  const cut = rest.search(/[?#]/);
  if (cut >= 0) rest = rest.slice(0, cut);
  // `:42` and `:42:7` after the name are a line and a column
  rest = rest.replace(/:\d+(?::\d+)?$/, "");
  let path: string;
  try {
    path = decodeURIComponent(rest);
  } catch {
    return undefined;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a path with a control character is refused, not shown
  if (path === "" || /[\u0000-\u001f\u007f]/.test(path) || !path.isWellFormed()) return undefined;
  const folder = path.endsWith("/");
  if (folder) path = path.replace(/\/+$/, "");
  return path === "" ? undefined : { path, folder };
}

/** The path a link names to a file, or undefined when the address is not a file's, or is a folder's (it ends in `/`). */
export function filePathOf(href: string): string | undefined {
  const target = linkTargetOf(href);
  return target === undefined || target.folder ? undefined : target.path;
}

/**
 * What opens a file a reply names: `path` as the link wrote it, and `from`, the folder a relative path is read from when the link is in a file that is
 * itself open (a Markdown file linking to its neighbour), and none for a link in the reply, which is read from the session's folder.
 */
export type FileLinkOpener = (path: string, from?: string, options?: { readonly folder?: boolean; readonly hints?: readonly string[] }) => void;

/**
 * The opener of the thread a link is in, and of the file that thread has open: handed down with the thread (../features/chat/thread-scope `openFile`) and
 * to the file it shows (Remote's FileHost), never kept anywhere a link outside them could reach. So a link in the main chat, or in a thread that is not on
 * screen, has no opener and opens no file from a coding session's computer.
 */
export const FileLinks = createContext<FileLinkOpener | undefined>(undefined);

/**
 * Opens the file or folder `href` names with `opener` and says so; false for any other address, or when there is no opener. `from` is the folder of the file the link is
 * in. A link that ends in `/` says it is a folder; the opener is told so and otherwise finds out what a path is.
 */
export function openFileLink(opener: FileLinkOpener | undefined, href: string, from?: string): boolean {
  if (opener === undefined) return false;
  const target = linkTargetOf(href);
  if (target === undefined) return false;
  if (target.folder) opener(target.path, from, { folder: true });
  else opener(target.path, from);
  return true;
}
