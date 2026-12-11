// Size and manifest limits of a submission: measured on the raw files before the bundle checker drops what the layout
// does not name, so a file the checker would ignore still counts against the archive the Hub would store forever. Pure.

import { LIMITS } from "@sylo/bundle/check";
import { MANIFEST_MAX } from "@sylo/bundle/manifest";
import { MAX_ENTRIES, MAX_INFLATED } from "@sylo/bundle/zip";
import type { CheckFinding } from "./types.ts";

/** The archive itself (the compressed `.sylo`), at most this many bytes: a stored zip of the largest inflated bundle plus its headers. */
export const MAX_ARCHIVE_BYTES = MAX_INFLATED + 64 * 1024;

const finding = (rule: string, path: string, says: string): CheckFinding => ({ check: "limits", rule, path, line: 0, excerpt: says });

const sum = (files: readonly Uint8Array[]): number => files.reduce((total, each) => total + each.length, 0);

/** Every limit the submission breaks, none when it holds them all. `archiveBytes` is the `.sylo`'s own size when the submission was a zip. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one limit per line, listed one per line
export function limitFindings(files: Readonly<Record<string, Uint8Array>>, archiveBytes?: number): CheckFinding[] {
  const out: CheckFinding[] = [];
  const paths = Object.keys(files);
  if (archiveBytes !== undefined && archiveBytes > MAX_ARCHIVE_BYTES) {
    out.push(finding("archive", "", `the archive is ${archiveBytes} bytes, at most ${MAX_ARCHIVE_BYTES}`));
  }
  if (paths.length > MAX_ENTRIES) {
    out.push(finding("files", "", `${paths.length} files, at most ${MAX_ENTRIES}`));
  }
  const total = sum(Object.values(files));
  if (total > MAX_INFLATED) {
    out.push(finding("inflated", "", `${total} bytes of files, at most ${MAX_INFLATED}`));
  }
  const manifest = files["sylo.json"];
  if (manifest !== undefined && manifest.length > MANIFEST_MAX) {
    out.push(finding("manifest", "sylo.json", `${manifest.length} bytes, at most ${MANIFEST_MAX}`));
  }
  const icon = files["icon.webp"] ?? files["icon.png"];
  if (icon !== undefined && icon.length > LIMITS.icon) {
    out.push(finding("icon", "icon", `${icon.length} bytes, at most ${LIMITS.icon}`));
  }
  const view = paths.filter((path) => path.startsWith("view/"));
  const server = paths.filter((path) => path.startsWith("server/"));
  if (view.length > LIMITS.viewFiles) {
    out.push(finding("view-files", "view/", `${view.length} files, at most ${LIMITS.viewFiles}`));
  }
  if (sum(view.map((path) => files[path] as Uint8Array)) > LIMITS.viewTotal) {
    out.push(finding("view-total", "view/", `more than ${LIMITS.viewTotal} bytes together`));
  }
  for (const path of view) {
    if ((files[path] as Uint8Array).length > LIMITS.view) {
      out.push(finding("view-file", path, `more than ${LIMITS.view} bytes`));
    }
  }
  if (server.length > LIMITS.serverFiles) {
    out.push(finding("server-files", "server/", `${server.length} files, at most ${LIMITS.serverFiles}`));
  }
  for (const path of server) {
    if ((files[path] as Uint8Array).length > LIMITS.server) {
      out.push(finding("server-file", path, `more than ${LIMITS.server} bytes`));
    }
  }
  return out;
}
