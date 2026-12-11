/**
 * What the Import screen says of a paste your Sylo turned away (client protocol, rule 466): why, in plain words, and the ways on. Counts and fixed
 * words; nothing of the paste. A paste that went through is not here: it is the Importing view from the moment it starts (./routes, ./ImportLiveScreen).
 *
 *   progressView(entry)   // { kind: "refused", title, body, buttons }, or undefined when the paste was not turned away
 *   refusedOf(imports)    // the newest paste from the Import screen, when it was turned away
 */

import { t } from "@lingui/core/macro";
import type { LocalImport } from "../../chat/paste/import-desk";
import { refusalWords } from "../../chat/paste/import-words";

export type ProgressButton = {
  id: "again" | "more";
  label: string;
  primary: boolean;
};

export type ProgressView = {
  kind: "refused";
  title: string;
  body: string[];
  buttons: ProgressButton[];
};

export function progressView(entry: LocalImport): ProgressView | undefined {
  if (entry.status !== "refused") return undefined;
  const buttons: ProgressButton[] = entry.again ? [{ id: "again", label: t`Try again`, primary: true }] : [];
  return {
    kind: "refused",
    title: t`Couldn’t bring it in`,
    body: [refusalWords(entry.code ?? "refused", entry.holding)],
    buttons: [...buttons, { id: "more", label: t`Start over`, primary: false }],
  };
}

/**
 * The paste the Importing view must say was turned away: the newest one started from the Import screen, when it is refused. The Import screen hands a
 * paste over as soon as it is on its way, and a refusal (offline, your Sylo's, a part's) comes after that, so the view that has the person is the one that says it.
 *
 * A refusal stays on the desk until Start over, so it is only said ahead of the import the view would otherwise show when that import is older than
 * it (one made earlier and not let go of). An import made after it, or one this desk did not start (a chat paste, another device's), is what the
 * person came for: `live` is that import's `key`.
 */
export function refusedOf(imports: readonly LocalImport[], live?: { readonly key: string }): LocalImport | undefined {
  const at = imports.findLastIndex((each) => each.surface === "screen");
  const entry = imports[at];
  if (entry?.status !== "refused") return undefined;
  if (live === undefined) return entry;
  const own = imports.findIndex((each) => each.importId === live.key || each.source === live.key);
  return own >= 0 && own < at ? entry : undefined;
}
