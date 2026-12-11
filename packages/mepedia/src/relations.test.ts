import { describe, expect, test } from "vitest";
import { isRelation, isRelationPredicate, RELATES_TO, RELATION_GROUPS, RELATIONS, relation } from "./relations.ts";

describe("relations", () => {
  test("each has an inverse that is a relation and reads back to it, a label and a group", () => {
    for (const entry of RELATIONS) {
      const inverse = relation(entry.inverse);
      expect(inverse, entry.name).toBeDefined();
      expect(inverse?.inverse).toBe(entry.name);
      expect(entry.label).not.toBe("");
      if (entry.name !== RELATES_TO) {
        expect(entry.inverse).not.toBe(RELATES_TO);
        expect(RELATION_GROUPS).toContain(entry.group);
      }
    }
  });

  test("are listed once each", () => {
    expect(new Set(RELATIONS.map((entry) => entry.name)).size).toBe(RELATIONS.length);
  });

  test("are a closed list", () => {
    expect(isRelation("owns")).toBe(true);
    expect(isRelation(RELATES_TO)).toBe(true);
    expect(isRelation("befriends")).toBe(false);
    expect(relation("befriends")).toBeUndefined();
  });

  test("are caught written as a predicate, in either spelling", () => {
    for (const key of ["owns", "owned_by", "owned-by", "works_at", "relates_to", "parent_of"]) {
      expect(isRelationPredicate(key), key).toBe(true);
    }
    for (const key of ["role", "based_in", "prefers", "own"]) {
      expect(isRelationPredicate(key), key).toBe(false);
    }
  });
});
