import { t } from "@lingui/core/macro";

/**
 * Where importing runs, in words. The crypto core reads a picked export file by its path, so the page never holds a password file's bytes; a
 * browser tab has no native chooser and no way to give the core a path, so importing there is not offered: the tab says where it runs.
 */

/** In a browser tab: the note under the button, and what pressing it answers. */
export const importInApp = (): string =>
  t`Importing runs in the Sylo app on your phone or computer, not in a browser tab. Open the Vault there and choose “Import from another password manager”.`;

/** Which Vault screen this is: a browser tab, the desktop app's window (both are the web build), or a phone. */
export type ImportPlace = "tab" | "desktop" | "phone";

/** The note under "Import from another password manager" for where the Vault is open. */
export function importNote(place: ImportPlace): string {
  if (place === "tab") return importInApp();
  return place === "desktop"
    ? t`Pick the export file on this computer. It’s read here and never uploaded. The file stays where it is until you delete it.`
    : t`Pick the export file on this phone. It’s read here, never uploaded, and deleted from the app afterwards.`;
}

/** Whether an import's answer says what the note under its button already does: in a browser tab, pressing the button answers with the note, and
 * showing both is the same sentence twice. */
export function answerRepeatsNote(answer: { readonly ok: boolean; readonly message?: string }, place: ImportPlace): boolean {
  return !answer.ok && answer.message !== undefined && answer.message === importNote(place);
}
