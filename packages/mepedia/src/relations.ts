// The relations a `[link <relation>]` row may name: each with the relation read back from the far end, how it reads as a label, and the group
// it belongs to. Closed and listed in both directions, so nothing reads back from the other page as "Related to" unless it was.

export interface Relation {
  readonly name: string;
  readonly inverse: string;
  readonly label: string;
  /** How the app groups a page's connections; empty for `relates-to` alone. */
  readonly group: RelationGroup | "";
}

export const RELATION_GROUPS = ["family", "social", "work", "ownership", "creation", "part-whole", "place", "event", "influence", "preference"] as const;
export type RelationGroup = (typeof RELATION_GROUPS)[number];

/** The untyped relation. Every prose wikilink derives one; a row may state it when nothing more specific fits. */
export const RELATES_TO = "relates-to";

export const RELATIONS: readonly Relation[] = [
  { name: "knows", inverse: "knows", label: "Knows", group: "social" },
  { name: "parent-of", inverse: "child-of", label: "Parent of", group: "family" },
  { name: "child-of", inverse: "parent-of", label: "Child of", group: "family" },
  { name: "sibling-of", inverse: "sibling-of", label: "Sibling of", group: "family" },
  { name: "partner-of", inverse: "partner-of", label: "Partner of", group: "family" },
  { name: "works-at", inverse: "employs", label: "Works at", group: "work" },
  { name: "employs", inverse: "works-at", label: "Employs", group: "work" },
  { name: "founder-of", inverse: "founded-by", label: "Founder of", group: "creation" },
  { name: "founded-by", inverse: "founder-of", label: "Founded by", group: "creation" },
  { name: "part-of", inverse: "has-part", label: "Part of", group: "part-whole" },
  { name: "has-part", inverse: "part-of", label: "Includes", group: "part-whole" },
  { name: "created", inverse: "created-by", label: "Created", group: "creation" },
  { name: "created-by", inverse: "created", label: "Created by", group: "creation" },
  { name: "owns", inverse: "owned-by", label: "Has", group: "ownership" },
  { name: "owned-by", inverse: "owns", label: "Belongs to", group: "ownership" },
  { name: "located-in", inverse: "location-of", label: "Located in", group: "place" },
  { name: "location-of", inverse: "located-in", label: "Location of", group: "place" },
  { name: "participated-in", inverse: "has-participant", label: "Took part in", group: "event" },
  { name: "has-participant", inverse: "participated-in", label: "Participants", group: "event" },
  { name: "decided", inverse: "decided-by", label: "Decided", group: "event" },
  { name: "decided-by", inverse: "decided", label: "Decided by", group: "event" },
  { name: "decision-of", inverse: "has-decision", label: "Decision of", group: "event" },
  { name: "has-decision", inverse: "decision-of", label: "Decisions", group: "event" },
  { name: "interested-in", inverse: "interest-of", label: "Interested in", group: "preference" },
  { name: "interest-of", inverse: "interested-in", label: "Interest of", group: "preference" },
  { name: RELATES_TO, inverse: RELATES_TO, label: "Related to", group: "" },
];

const BY_NAME: ReadonlyMap<string, Relation> = new Map(RELATIONS.map((entry) => [entry.name, entry]));

export function relation(name: string): Relation | undefined {
  return BY_NAME.get(name);
}

export function isRelation(name: string): boolean {
  return BY_NAME.has(name);
}

/**
 * Whether a fact's predicate names a relation, in either spelling. Relations are hyphenated and predicates snake_case, so `owned_by` and
 * `owned-by` are the same mistake: a link written as a fact, which stores a phrase and connects nothing.
 */
export function isRelationPredicate(predicate: string): boolean {
  return BY_NAME.has(predicate.replaceAll("_", "-"));
}
