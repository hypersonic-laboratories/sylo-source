// The `owner` dev world draws every page type a check needs: a person with a long Connections group, and a company, place and event whose
// connections read from the page's own side. Worked out from its notes as a build with a backend works pages out.
import { describe, expect, it } from "vitest";

import { relatedGroups } from "../connections";
import { derivedEntries } from "../pages/derived";
import { ownerNotes, ownerPages } from "./dev-owner";

const NOW = Date.UTC(2026, 9, 13, 9, 41);
const notes = ownerNotes().map((note, i) => ({
  id: `n${i}`,
  text: note.text,
  at: NOW - (note.ago ?? 0),
  ...(note.about === undefined ? {} : { about: note.about }),
  // two people named in one note are linked where the writer states a relation: the world's notes state one for each friend
  ...(note.about?.filter((about) => about.kind === "person").length === 2 ? { relation: "knows" as const } : {}),
}));
const pages = derivedEntries(notes, NOW);
const named = (name: string) => {
  const found = pages.find((page) => page.name === name);
  if (found === undefined) throw new Error(`no page for ${name}`);
  return found;
};
const groups = (name: string) => relatedGroups(named(name), pages, false).map((group) => [group.label, group.pages.length] as const);

describe("the owner dev world", () => {
  it("gives a person a Connections group past five, so Show all is reachable", () => {
    const past = groups("Dora Reis").find(([, count]) => count > 5);
    // the friends are linked to Dora by the world's notes, and her page (a person of the world, not the owner's own page) states no tie with them in a field: only mentioned
    expect(past?.[0]).toBe("Mentioned");
  });

  it("reads a company, a place and an event from their own side", () => {
    expect(groups("Lumen Works").map(([label]) => label)).toEqual(["People"]);
    expect(groups("Casa Lume").map(([label]) => label)).toContain("People");
    expect(groups("Bea’s wedding").map(([label]) => label)).toContain("Attended by");
    for (const name of ["Lumen Works", "Casa Lume", "Bea’s wedding"]) {
      expect(groups(name).map(([label]) => label)).not.toEqual(expect.arrayContaining(["Works at"]));
      expect(groups(name).map(([label]) => label)).not.toContain("Knows");
    }
  });

  it("has your Sylo's own page, a pet, and an article for each page it writes", () => {
    expect(pages.some((page) => page.own === "sylo")).toBe(true);
    expect(named("Biscuit").kind).toBe("pet");
    expect(ownerPages().map((page) => (page.subject === "you" ? "you" : page.subject.name))).toEqual([
      "Dora Reis",
      "Lumen Works",
      "Casa Lume",
      "Bea’s wedding",
      "Your Sylo",
    ]);
  });
});
