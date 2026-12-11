/**
 * The built-in reference article every Mepedia starts with (what Sylo is, the pod a section of it): it explains the product, so they are filed apart
 * from the person's own pages, never among their interests. Plain data and one question, so what groups pages (./groups) can ask it.
 */
import { t } from "@lingui/core/macro";
import { GUIDE_PAGES, LEGACY_POD_GUIDE, LEGACY_PRODUCT_GUIDE, LEGACY_SYLO_GUIDE_TITLE } from "@sylo/mepedia/seed-guide";

import type { Kind } from "./types";

/** The word for a page of the built-in reference articles: they explain the product, not an idea of the person's. */
export const guideWord = () => t`Guide`;

/**
 * The subjects of the reference article, as `@sylo/mepedia/seed-guide` names it, and of the pages earlier Mepedias made: the pod's page, the Sylo page
 * under its first title (a small p) and the one made before it was titled apart. Compared without regard to case, as a subject is everywhere.
 */
export const GUIDE_SUBJECTS: ReadonlySet<string> = new Set(
  [...GUIDE_PAGES.map((guide) => guide.subject.name), LEGACY_SYLO_GUIDE_TITLE, LEGACY_POD_GUIDE.name, LEGACY_PRODUCT_GUIDE.name].map((name) =>
    name.toLowerCase(),
  ),
);

/** Whether a page is one of the reference articles every Mepedia starts with. */
export function isGuide(page: { readonly kind: Kind; readonly name: string }): boolean {
  return page.kind === "concept" && GUIDE_SUBJECTS.has(page.name.toLowerCase());
}
