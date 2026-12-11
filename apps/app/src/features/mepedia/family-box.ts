/**
 * A person's family in their page's box, from the pages themselves: on your page, your partner, your children, your parents, your siblings and the
 * rest of your family, each a link to their own page; on a person's page, the same of them, so your wife's page names you as her partner and your
 * son's names you as his parent. Who lives with them comes after. Read from the page's connections (./connections `relatedGroups`), which already
 * say who is family and who shares a home; which relation each is comes from the relation the pages state for it (`relationBetween`), never from
 * the words of a note, a role or a label: a family member with none stated is listed under Family. A row the page's article states (its `partner`, `children` or `family`) is the article's, and none is added beside it.
 *
 *   Partner      Lena Hart
 *   Children     Theo Hart, Ivy Hart
 *   Family       Rosa Hart
 *   Lives with   Pepper
 */
import { t } from "@lingui/core/macro";
import { relationBetween } from "./connections";
import type { PageEntry } from "./pages/source";
import type { WrittenBoxRow, WrittenRun } from "./pages/written-view";
import type { Relation } from "./relationship";
import { YOU } from "./types";

/** A page's connections as the box reads them: each group's id and its pages. */
export type RelatedGroups = readonly { readonly id: string; readonly pages: readonly { readonly page: PageEntry; readonly relation?: Relation }[] }[];

export type FamilyRole = "partner" | "child" | "parent" | "sibling";

const isRole = (relation: Relation): relation is FamilyRole =>
  relation === "partner" || relation === "child" || relation === "parent" || relation === "sibling";

/** The relation seen from the other end: your son's parent is you; a partner and a sibling are each other's. */
const TURNED: Readonly<Record<FamilyRole, FamilyRole>> = { partner: "partner", child: "parent", parent: "child", sibling: "sibling" };

type Member = { page: PageEntry };

/**
 * The box rows of a person's family and household (`page` yours or a person's), in the order a biography's box has them: partner, children,
 * parents, siblings, the rest of the family, who they live with. `name` is what a page is called in the box (your page by your name). Rows whose
 * key `stated` holds are the article's own and are left to it.
 */
export function familyRows(
  page: PageEntry,
  groups: RelatedGroups,
  name: (page: PageEntry) => string,
  stated: (key: string) => boolean = () => false,
): WrittenBoxRow[] {
  if (page.id !== YOU && page.kind !== "person") return [];
  const by: Record<FamilyRole | "other", Member[]> = { partner: [], child: [], parent: [], sibling: [], other: [] };
  for (const { page: other, relation } of groups.find((group) => group.id === "family")?.pages ?? []) {
    const said = relationBetween(page, other, relation);
    if (said !== undefined && isRole(said.relation)) by[said.ofOther ? said.relation : TURNED[said.relation]].push({ page: other });
    else by.other.push({ page: other });
  }
  const home = (groups.find((group) => group.id === "lives-with")?.pages ?? []).map(({ page: other }) => ({ page: other }));
  const row = (key: string, label: string, members: readonly Member[]): WrittenBoxRow[] => {
    if (members.length === 0 || stated(key)) return [];
    const runs: WrittenRun[] = members.flatMap((member, i) => [...(i === 0 ? [] : [{ text: ", " }]), { text: name(member.page), page: member.page.id }]);
    const value = runs.map((run) => run.text).join("");
    return [{ key, label, runs, cites: [], callout: false, said: `${label}. ${value}` }];
  };
  // an article that states the family states the parents and siblings in it too
  const family = stated("family");
  return [
    ...row("partner", t`Partner`, by.partner),
    ...row("children", t`Children`, by.child),
    ...(family ? [] : row("parents", t`Parents`, by.parent)),
    ...(family ? [] : row("siblings", t`Siblings`, by.sibling)),
    ...row("family", t`Family`, by.other),
    ...row("lives_with", t`Lives with`, home),
  ];
}
