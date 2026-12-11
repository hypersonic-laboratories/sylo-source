/**
 * What a page is to another, as a structured field and never as words. A connection between people is stated by a field the note writer fills (a
 * `relation` on a note, on a page's link or on a page), not read out of the wording of a note, a role or a label: a note that names two people and
 * carries no relation shows them as mentioned, in any language.
 *
 *   tieOf("partner")     "family"
 *   tieOf(undefined)     undefined
 */

/** The relations a note, a link or a page may carry: what the other page is to this one (or the page to you). */
export const RELATIONS = ["partner", "child", "parent", "sibling", "family", "lives-with", "knows", "works-at"] as const;
export type Relation = (typeof RELATIONS)[number];

/** The group of tie a relation makes between people: close family, a shared home, or knowing each other. */
export type Tie = "family" | "lives-with" | "knows";

export function isRelation(value: unknown): value is Relation {
  return typeof value === "string" && (RELATIONS as readonly string[]).includes(value);
}

/** The tie a relation states between people; none for one that is about work and no person's tie. */
export function tieOf(relation: Relation | undefined): Tie | undefined {
  switch (relation) {
    case "partner":
    case "child":
    case "parent":
    case "sibling":
    case "family":
      return "family";
    case "lives-with":
      return "lives-with";
    case "knows":
      return "knows";
    default:
      return undefined;
  }
}
