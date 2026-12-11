// The groups the chips and the index use: the built-in reference articles are the product's, filed apart from the person's interests.
import { LEGACY_POD_GUIDE, LEGACY_PRODUCT_GUIDE, LEGACY_SYLO_GUIDE_TITLE, SYLO_GUIDE } from "@sylo/mepedia/seed-guide";
import { describe, expect, it } from "vitest";

import { GROUPS, groupOf } from "./groups";
import type { PageEntry } from "./pages/source";
import { indexSections } from "./pages/view";

const entry = (id: string, kind: PageEntry["kind"], name: string): PageEntry => ({
  id,
  kind,
  name,
  ring: 2,
  lines: [],
  links: [],
  at: 0,
  second: "",
  preview: "",
});

describe("groupOf", () => {
  it("files the reference articles under Guides, including the one an earlier Mepedia made under the bare name", () => {
    for (const name of [SYLO_GUIDE.subject.name, LEGACY_SYLO_GUIDE_TITLE, LEGACY_POD_GUIDE.name, LEGACY_PRODUCT_GUIDE.name]) {
      expect(groupOf({ kind: "concept", name })).toBe("guides");
    }
  });

  it("leaves a person's own ideas under Interests, whatever they are called", () => {
    expect(groupOf({ kind: "concept", name: "Minimalism" })).toBe("interests");
    expect(groupOf({ kind: "interest", name: "Pod" })).toBe("interests");
    expect(groupOf({ kind: "person", name: "Max" })).toBe("people");
  });

  it("names the group, and keeps it last in the chips' order", () => {
    expect(GROUPS.at(-1)).toMatchObject({ id: "guides", label: "Guides" });
  });
});

describe("indexSections", () => {
  it("lists the reference articles in their own section, and nothing of the product among the person's interests", () => {
    const pages = [
      entry("a", "person", "Ana"),
      entry("b", "concept", "Minimalism"),
      entry("c", "concept", SYLO_GUIDE.subject.name),
      entry("d", "concept", "Pod"),
    ];
    const sections = indexSections(pages);
    expect(sections.map((section) => section.id)).toEqual(["people", "interests", "guides"]);
    expect(sections.find((section) => section.id === "interests")?.pages.map((page) => page.name)).toEqual(["Minimalism"]);
    expect(sections.find((section) => section.id === "guides")?.pages.map((page) => page.name)).toEqual(["Pod", SYLO_GUIDE.subject.name]);
  });
});
