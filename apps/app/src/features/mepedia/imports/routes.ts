/**
 * Where an import is, in one place: the Importing view (/mepedia/importing). Every import enters it the moment it is started, whatever it is (a quick
 * paste, a file, a full history, from ChatGPT, Claude, Gemini, Muse or any other app), and the source an import made opens it again afterwards, so
 * one import is one view, going and done. Nothing a person said is ever in a route: only the source's opaque id.
 *
 *   importingHref()            // the import going now (the bar's address, and where Import hands a paste it has just started)
 *   importingHref(id)          // that source's own record
 *   afterStart(entry)          // where Import goes once it has handed a paste to your Sylo: here, or nowhere when it was turned away
 *   sourceHome(source)         // where a tap on a source goes: an import to its view, anything else to the source's own screen
 */
import type { Href } from "expo-router";

import type { LocalImport } from "../../chat/paste/import-desk";

export const IMPORTING_PATH = "/mepedia/importing";

export const importingHref = (source?: string): Href =>
  (source === undefined ? IMPORTING_PATH : `${IMPORTING_PATH}?source=${encodeURIComponent(source)}`) as Href;

/**
 * Where Import goes with a paste it has handed to your Sylo: straight into the Importing view, whichever way it was brought in. A paste your Sylo
 * turned away stays on Import, where it can be tried again.
 */
export function afterStart(entry: Pick<LocalImport, "status"> | undefined): Href | undefined {
  return entry === undefined || entry.status === "refused" ? undefined : importingHref();
}

/** Where a tap on a source goes: an import is always its Importing view; any other source has its own screen. */
export function sourceHome(source: { readonly kind: string; readonly source: string }): Href {
  return source.kind === "import" ? importingHref(source.source) : (`/mepedia/sources/${source.source}` as Href);
}
