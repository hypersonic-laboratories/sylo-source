/** The Drive folders a grant sheet offers for `drive.read` and `drive.write`, and the `folders` an Allow sends for the ones picked (client protocol, rule 1089). */
import type { AppGrantFrame } from "@sylo/protocol/client/frames";

import type { LibraryItem } from "@/features/library/types";

export const DRIVE_CAPABILITIES = ["drive.read", "drive.write"] as const;

/** The top-level folders the person's Drive files sit in, once each, in alphabetical order, at most `MAX_GRANT_FOLDERS`. */
export function driveFolders(items: readonly LibraryItem[]): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    const folder = item.kind === "document" ? item.document.folder : undefined;
    const top = folder?.split("/").find((part) => part !== "");
    if (top !== undefined) seen.add(top);
  }
  return [...seen].sort((a, b) => a.localeCompare(b)).slice(0, 16);
}

/** `folders` for an `app_grant`: each Drive capability the app asks for, limited to the picked folders; undefined when the whole Drive is chosen or the app asks for no Drive. */
export function grantFolders(declared: readonly string[], whole: boolean, picked: readonly string[]): AppGrantFrame["folders"] {
  if (whole || picked.length === 0) return undefined;
  const entries = DRIVE_CAPABILITIES.filter((each) => declared.includes(each)).map((capability) => ({ capability, folders: [...picked] }));
  return entries.length === 0 ? undefined : entries;
}

export const asksDrive = (declared: readonly string[]): boolean => DRIVE_CAPABILITIES.some((each) => declared.includes(each));
