// The system pages: the reference article about Sylo says what Sylo is, and nothing a person imports and no pass of the article writer may
// rewrite it. It is held to its canonical text, everything above its "You and Sylo" heading; the section below is the person's own, which the
// seed fills from their notes about Sylo and which they may edit. Only the seed's own write (`PageWriter.system`) changes the canonical text.

import { isLockedAddress, PERSONAL_HEADING } from "@sylo/mepedia/seed-guide";

import { PageRefused, type PageWriter } from "./store.ts";

const HEADING = new RegExp(`^## ${PERSONAL_HEADING}[ \\t]*$`, "mu");

/** The canonical part of a locked page's article: what comes before its personal section, without the white space around it. */
export function canonicalPart(article: string): string {
  const at = article.search(HEADING);
  return (at < 0 ? article : article.slice(0, at)).trim();
}

/**
 * Refuses (`locked`) a write that is not the seed's to a locked page unless the canonical text stays exactly as it is. Nobody but the seed makes the
 * page, so a write for a locked address that has no page yet is refused too.
 */
export function checkLocked(address: string, current: { readonly article: string } | undefined, article: string, writer: PageWriter): void {
  if (!isLockedAddress(address) || writer.system === true) {
    return;
  }
  if (current === undefined || canonicalPart(article) !== canonicalPart(current.article)) {
    throw new PageRefused("locked");
  }
}
