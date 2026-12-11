/**
 * What the Edit sheet puts in Chat's composer: a request that names the page, for the person to finish and send. Nothing is sent from
 * here, and nothing of the article but its name and one box row's own words goes into a draft.
 *
 *   changeDraft(page)                  // "On Ana’s page: change "
 *   addDraft(page)                     // "On Ana’s page: add "
 *   valueDraft(page, row)              // "On Ana’s page: change “Lives in” (now Porto) to "
 */

import { t } from "@lingui/core/macro";
import { YOU } from "../types";
import { runsSaid, type WrittenBoxRow } from "./written-view";

type Named = { id: string; name: string };

/** Whose page: "your page", or "Ana’s page". */
export function whose(page: Named): string {
  return page.id === YOU ? t`your page` : t`${{ name: page.name }}’s page`;
}

export const changeDraft = (page: Named): string => {
  const whom = whose(page);
  return t`On ${whom}: change `;
};
export const addDraft = (page: Named): string => {
  const whom = whose(page);
  return t`On ${whom}: add `;
};

export type EditChoice = { readonly key: "change" | "add"; readonly label: string; readonly caption: string; readonly draft: string };

/**
 * What the Edit sheet offers, in order: each says what it does and what lands in Chat's box. The page's picture is not one of them: it
 * is changed in place, on the picture in the box (PictureControl), and a second way in that did something else would only contradict it.
 */
export function editChoices(page: Named): readonly EditChoice[] {
  return [
    { key: "change", label: t`Change a detail`, caption: t`Tell Sylo what to change`, draft: changeDraft(page) },
    { key: "add", label: t`Add something`, caption: t`Tell Sylo what to add`, draft: addDraft(page) },
  ];
}

/** A request to change one box row, with what it says now so the person only types the new words. */
export function valueDraft(page: Named, row: Pick<WrittenBoxRow, "label" | "runs">): string {
  const now = runsSaid(row.runs.filter((run) => run.cite === undefined));
  const whom = whose(page);
  const label = row.label;
  return t`On ${whom}: change “${label}” (now ${now}) to `;
}
