// Importing another password manager's export on this phone or computer (crypto objects spec, rule 194): the person picks the file in the
// system's own chooser; the vault's core is given only a path the crypto core reads itself, so no password passes through JavaScript; and on a
// phone, where the chooser copied the file into the app's cache, the copy is deleted once the core has read it, whatever came of the import.
// On a computer the file is the person's own, where they keep it: the page never holds its path, only the pick, and the file is deleted only
// if they ask. Nothing is uploaded.
import type { ImportOptions, ImportReport, VaultCore, VaultOutcome } from "./vault-core.ts";

/** A file the person picked: where the system put the app's copy of it, or on a computer the name the app's native side gave the pick. */
export interface PickedFile {
  readonly uri: string;
  /** On a computer: the pick, in place of a path the page never holds. The core asks the app to read the file it stands for. */
  readonly handle?: string;
}

/** A chooser this system doesn't have. */
export interface NoChooser {
  readonly unavailable: true;
}

/** What an import needs of the phone or computer: the system's chooser, and deleting the app's copy of what it picked. */
export interface ImportPlatform {
  /** The file the person picked, undefined when they closed the chooser, or that there is no chooser here. */
  pick(): Promise<PickedFile | NoChooser | undefined>;
  discard(uri: string): Promise<void>;
  /** Where the file is the person's own, not an app copy: deletes it, when they ask. Whether it was deleted. */
  erase?(picked: PickedFile): Promise<boolean>;
}

/**
 * Whether every row and field of the file is in the Vault now: each was kept, or the Vault held it already, by value: a `duplicate` row is one
 * whose every password and note a login in the Vault or kept from the file has, and a row with another password is kept as a login of its own
 * (`secondPassword`), so neither loses anything. A row or field left out (a note, a
 * card, a site never filled, a row that couldn't be read, a key not added, text with no place in a login) or a record that wasn't saved means
 * the file may hold the only copy of something.
 */
export function nothingLeftOut({ counts, unsaved, unsavedCodes }: ImportReport): boolean {
  const left = [
    unsaved,
    unsavedCodes,
    counts.other,
    counts.notWebsite,
    counts.unreadable,
    counts.neverFill,
    counts.codesUnreadable,
    counts.codesSkipped,
    counts.fields,
  ];
  return left.every((count) => count === 0);
}

/**
 * What an import came to: the report (and where the file stays, a way to delete it when everything is in the Vault, or `keepFile` when something
 * was left out and the file is the only copy), or why not, `cancelled` when the person closed the chooser.
 */
export type ImportOutcome =
  | VaultOutcome<{ readonly report: ImportReport; readonly erase?: () => Promise<boolean>; readonly keepFile?: true }>
  | { readonly ok: false; readonly code: "cancelled" | "unsupported" };

/** The path of a `file://` URI, as the crypto core opens it; undefined for any other URI (a web build's blob, Android's `content://`). */
export function pathOf(uri: string): string | undefined {
  if (!uri.startsWith("file://")) {
    return undefined;
  }
  try {
    const path = decodeURIComponent(uri.slice("file://".length));
    // A Windows drive's path comes as `/C:/...`.
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
  } catch {
    return undefined;
  }
}

/** Picks an export file, imports it into `vault` by its path alone, then deletes the app's copy of it. */
export async function importPicked(vault: VaultCore, platform: ImportPlatform, options?: ImportOptions): Promise<ImportOutcome> {
  const picked = await platform.pick();
  if (picked === undefined) {
    return { ok: false, code: "cancelled" };
  }
  if ("unavailable" in picked) {
    return { ok: false, code: "unsupported" };
  }
  try {
    const path = picked.handle ?? pathOf(picked.uri);
    if (path === undefined) {
      return { ok: false, code: "file" };
    }
    const done = await vault.importFile({ path }, options);
    const erase = platform.erase;
    if (!done.ok || erase === undefined) {
      return done;
    }
    // The file is offered for deletion only when every row and field of it is in the Vault: whatever was left out is still only in the file.
    return nothingLeftOut(done.report) ? { ...done, erase: () => erase.call(platform, picked) } : { ...done, keepFile: true };
  } finally {
    await platform.discard(picked.uri).catch(() => undefined);
  }
}
