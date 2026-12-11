// A person's connections, grouped by what each is to them: the group comes from the article's own rows first, then from what the other page
// says of itself, then from its kind. Pages that aren't a person's group by kind, as before.
import { describe, expect, it } from "vitest";

import { relatedGroups } from "./connections";
import type { PageEntry } from "./pages/source";
import { writtenOf } from "./pages/written";
import type { Relation } from "./relationship";
import type { Kind } from "./types";

const IDS: Record<string, string> = {
  "person/rachel-brooks": "rachel",
  "org/asterfold": "asterfold",
  "place/inner-sunset": "sunset",
  "pet/milo": "milo",
  "person/ray-delgado": "ray",
  "project/zine": "zine",
  "person/lucy-miller": "lucy",
  "person/you": "you",
};

function page(id: string, name: string, kind: Kind, article?: string, role?: string, relation?: Relation): PageEntry {
  return {
    id,
    kind,
    name,
    ring: 1,
    lines: [],
    links: [],
    at: 0,
    second: "",
    preview: "",
    ...(role === undefined ? {} : { role }),
    ...(relation === undefined ? {} : { relation }),
    ...(article === undefined
      ? {}
      : {
          article: writtenOf(
            { store: "s", page: id, address: `${kind}/${id}`, title: name, article, version: 1, by: "sylo", at: 0, pins: 0, conflicts: 0 },
            (address) => IDS[address],
          ),
        }),
  } as PageEntry;
}

const link = (to: string) => ({ to });
const addLinks = (target: PageEntry, ...added: { to: string }[]) => (target.links as { to: string }[]).push(...added);

describe("relatedGroups", () => {
  const evan = page(
    "you",
    "Evan",
    "person",
    "[fact partner]: <[[person/rachel-brooks|Rachel Brooks]] [^n1]>\n[fact workplace]: <[[org/asterfold|Asterfold]] [^n2]>\n[fact based_in]: <[[place/inner-sunset|Inner Sunset]] [^n3]>\n\nEvan is a designer.[^n1]",
  );
  addLinks(evan, link("rachel"), link("asterfold"), link("sunset"), link("milo"), link("ray"), link("zine"), link("lucy"), link("kanye"));
  const pages = [
    evan,
    page("rachel", "Rachel Brooks", "person"),
    page("asterfold", "Asterfold", "org"),
    page("sunset", "Inner Sunset", "place"),
    page("milo", "Milo", "pet"),
    page(
      "ray",
      "Ray Delgado",
      "person",
      "[fact subject_connection]: <Evan's colleague [^n4]>\n\nRay Delgado is Evan's colleague.[^n4]",
      "Your colleague",
      "knows",
    ),
    page("zine", "Neighborhood photo zine", "project"),
    page(
      "kanye",
      "Kanye West",
      "person",
      "[fact subject_connection]: <Evan's favourite artist [^n5]>\n\nKanye West is a rapper Evan listens to.[^n5]",
      "Your favourite artist",
    ),
    page("lucy", "Lucy Miller", "person", "[fact subject_connection]: <Your sister [^n9]>\n\nLucy is Evan's sister.[^n9]", "Your sister", "sibling"),
  ];

  it("groups a person's connections the way the mockup does, in its order", () => {
    const groups = relatedGroups(evan, pages, true);
    expect(groups.map((g) => [g.label, g.pages.map((c) => c.page.name)])).toEqual([
      ["Family", ["Lucy Miller", "Rachel Brooks"]],
      ["Lives with", ["Milo"]],
      ["Works at", ["Asterfold"]],
      ["Connected place", ["Inner Sunset"]],
      ["Knows", ["Ray Delgado"]],
      ["Takes part in", ["Neighborhood photo zine"]],
      ["Mentioned", ["Kanye West"]],
    ]);
  });

  it("puts every connection in one group, once", () => {
    const names = relatedGroups(evan, pages, true).flatMap((g) => g.pages.map((c) => c.page.id));
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(8);
  });

  it("reads a page that is not a person's from its own side, never in a person's words", () => {
    const company = page("asterfold", "Asterfold", "org");
    addLinks(company, link("you"), link("ray"), link("sunset"));
    const groups = relatedGroups(company, [company, evan, pages[5] as PageEntry, pages[3] as PageEntry], true);
    expect(groups.map((g) => [g.label, g.pages.map((c) => c.page.name)])).toEqual([
      ["People", ["Evan", "Ray Delgado"]],
      ["Connected place", ["Inner Sunset"]],
    ]);
    const zine = page("zine", "Neighborhood photo zine", "project");
    addLinks(zine, link("ray"));
    expect(relatedGroups(zine, [zine, pages[5] as PageEntry], true).map((g) => g.label)).toEqual(["People involved"]);
    const milo = page("milo", "Milo", "pet");
    addLinks(milo, link("rachel"), link("sunset"));
    expect(relatedGroups(milo, [milo, pages[1] as PageEntry, pages[3] as PageEntry], true).map((g) => g.label)).toEqual(["Lives with", "Connected place"]);
  });

  it("calls the people on a place or an event by what they are to it", () => {
    const casa = page("casa", "Casa Lume", "place");
    addLinks(casa, link("ray"));
    expect(relatedGroups(casa, [casa, pages[5] as PageEntry], true).map((g) => g.label)).toEqual(["People"]);
    const wedding = page("wedding", "Bea's wedding", "event");
    addLinks(wedding, link("ray"), link("zine"));
    const groups = relatedGroups(wedding, [wedding, pages[5] as PageEntry, pages[6] as PageEntry], true);
    expect(groups.map((g) => [g.label, g.pages.map((c) => c.page.name)])).toEqual([
      ["Attended by", ["Ray Delgado"]],
      ["Related plans", ["Neighborhood photo zine"]],
    ]);
  });

  it("keeps a person's own page in the mockup's words", () => {
    const labels = relatedGroups(evan, pages, true).flatMap((g) => g.label);
    expect(labels).not.toContain("People");
    expect(labels).toContain("Knows");
  });

  it("shows no Knows for a person who is only named beside you: a link is a mention, not a relationship", () => {
    const kanye = page(
      "kanye",
      "Kanye West",
      "person",
      "[fact subject_connection]: <Evan's favourite artist [^n5]>\n\nKanye West is a rapper Evan listens to.[^n5]",
      "Your favourite artist",
    );
    addLinks(kanye, link("you"));
    const fromHim = relatedGroups(kanye, [kanye, evan], true);
    expect(fromHim.map((g) => [g.label, g.pages.map((c) => c.page.name)])).toEqual([["Mentioned", ["Evan"]]]);
    const fromYou = relatedGroups(evan, [evan, kanye], true).filter((g) => g.pages.some((c) => c.page.id === "kanye"));
    expect(fromYou.map((g) => g.label)).toEqual(["Mentioned"]);
  });

  // a page seen on staging: its one fact is "Jack's favorite rapper", in the box's Relation row, and the page linked back to him
  const TASTES = [
    "[[person/you|Jack]]'s favorite rapper",
    "Jack's favourite band",
    "Jack's favorite author",
    "Someone Jack admires",
    "Jack follows him closely",
    "Jack is a big fan",
    "Jack listens to him",
    "Jack's favorite coach",
  ];
  it.each(TASTES)("shows no Knows for a person tied to you only by a taste: %s", (said) => {
    const idol = page(
      "idol",
      "Kanye West",
      "person",
      `[fact relation]: <${said} [^n1]>\n\nKanye West is a rapper.[^n1]`,
      said.replace(/\[\[[^|]*\|([^\]]*)\]\]/, "$1"),
    );
    addLinks(idol, link("you"));
    const fromHim = relatedGroups(idol, [idol, evan], true);
    expect(fromHim.map((g) => g.label)).not.toContain("Knows");
    expect(fromHim.flatMap((g) => g.pages)).toHaveLength(1);
    const fromYou = relatedGroups(evan, [evan, idol], true).filter((g) => g.pages.some((c) => c.page.id === "idol"));
    expect(fromYou.map((g) => g.label)).not.toContain("Knows");
    // and with no callout at all, the label of the row alone
    const bare = page("idol", "Kanye West", "person", `[fact relation]: <${said} [^n1]>\n\nKanye West is a rapper.[^n1]`);
    addLinks(bare, link("you"));
    expect(relatedGroups(bare, [bare, evan], true).map((g) => g.label)).not.toContain("Knows");
  });

  it("reads a page by the relation its source states, from either end, and by no word of its facts", () => {
    const told = (id: string, name: string, texts: string[], relation?: Relation) => {
      const entry = page(id, name, "person", undefined, undefined, relation);
      addLinks(entry, link("you"));
      return { ...entry, lines: texts.map((text, i) => ({ id: `${id}${i}`, text, at: 0 })) } as PageEntry;
    };
    const tom = told("tom", "Tom Reyes", ["Tom Reyes plays the cello.", "Tom Reyes is your brother."], "sibling");
    const dana = told("dana", "Dana Park", ["Dana Park is your friend and lives in Busan."], "knows");
    const kendrick = told("kendrick", "Kendrick Lamar", ["Evan's favorite rapper."]);
    const kanye = told("kanye2", "Kanye West", ["Kanye West is your favorite rapper.", "You like Kanye West's early albums."]);
    const everyone = [evan, tom, dana, kendrick, kanye];
    const groups = relatedGroups(evan, everyone, true);
    const where = (name: string) => groups.find((g) => g.pages.some((c) => c.page.name === name))?.label;
    expect(where("Tom Reyes")).toBe("Family");
    expect(where("Dana Park")).toBe("Knows");
    expect(where("Kendrick Lamar")).toBe("Mentioned");
    expect(where("Kanye West")).toBe("Mentioned");
    expect(relatedGroups(tom, [tom, evan], true).map((g) => g.label)).toEqual(["Family"]);
    expect(relatedGroups(dana, [dana, evan], true).map((g) => g.label)).toEqual(["Knows"]);
    expect(relatedGroups(kendrick, [kendrick, evan], true).map((g) => g.label)).toEqual(["Mentioned"]);
  });

  it("takes a relation carried by a note's line when the page states none, and a Korean note says it like any other", () => {
    const entry = page("mira", "미라", "person");
    addLinks(entry, link("you"));
    const stated = { ...entry, lines: [{ id: "m0", text: "미라는 나의 아내예요.", at: 0, relation: "partner" as const }] } as PageEntry;
    expect(relatedGroups(evan, [evan, stated], true).map((g) => [g.label, g.pages.map((c) => c.page.name)])).toEqual([["Family", ["미라"]]]);
  });

  it("shows two people as mentioned when their facts name each other in any words and no relation is stated, and ties them where a link states one", () => {
    const of = (id: string, name: string, texts: string[]) =>
      ({ ...page(id, name, "person"), lines: texts.map((text, i) => ({ id: `${id}${i}`, text, at: 0 })) }) as PageEntry;
    for (const text of [
      "Ana's sister is Bea.",
      "Ana works with Bea at Lumen.",
      "Ana is married to Bea.",
      "Ana lives with Bea.",
      "Ana and Bea are roommates.",
      "Ana의 여동생은 Bea예요.",
    ]) {
      const ana = of("ana", "Ana", [text]);
      const bea = of("bea", "Bea", []);
      addLinks(ana, link("bea"));
      expect(
        relatedGroups(ana, [ana, bea], true).map((g) => g.label),
        text,
      ).toEqual(["Mentioned"]);
      expect(
        relatedGroups(bea, [ana, bea], true).map((g) => g.label),
        text,
      ).toEqual(["Mentioned"]);
    }
    for (const [relation, label] of [
      ["sibling", "Family"],
      ["lives-with", "Lives with"],
      ["knows", "Knows"],
    ] as const) {
      const ana = of("ana", "Ana", ["Ana's text says nothing of it."]);
      const bea = of("bea", "Bea", []);
      addLinks(ana, { to: "bea", relation } as { to: string });
      expect(relatedGroups(ana, [ana, bea], true).map((g) => g.label)).toEqual([label]);
    }
  });

  it("shows no tie of someone only named beside you: 'my wife's lawyer' with no relation stated is mentioned", () => {
    const lawyer = { ...page("lawyer", "Dov Alon", "person"), lines: [{ id: "l0", text: "Dov Alon is my wife's lawyer.", at: 0 }] } as PageEntry;
    addLinks(lawyer, link("you"));
    expect(
      relatedGroups(evan, [evan, lawyer], true)
        .filter((g) => g.pages.some((c) => c.page.id === "lawyer"))
        .map((g) => g.label),
    ).toEqual(["Mentioned"]);
    expect(relatedGroups(lawyer, [lawyer, evan], true).map((g) => g.label)).toEqual(["Mentioned"]);
  });

  it("shows Knows where a relation says so, from either end or a typed row", () => {
    const friend = page(
      "sam",
      "Sam Ortiz",
      "person",
      "[fact subject_connection]: <Evan's friend [^n6]>\n\nSam Ortiz is Evan's friend.[^n6]",
      "Your friend",
      "knows",
    );
    addLinks(friend, link("you"));
    expect(relatedGroups(friend, [friend, evan], true).map((g) => g.label)).toEqual(["Knows"]);
    expect(relatedGroups(evan, [evan, friend], true).map((g) => g.label)).toEqual(["Knows"]);
    const words = page("sam", "Sam Ortiz", "person", "[fact subject_connection]: <Evan's friend [^n6]>\n\nSam Ortiz is Evan's friend.[^n6]", "Your friend");
    addLinks(words, link("you"));
    expect(relatedGroups(words, [words, evan], true).map((g) => g.label)).toEqual(["Mentioned"]);
    const typed = page("val", "Val Cruz", "person", "[link knows]: <person/sam-ortiz [^n7]>\n\nVal Cruz met Sam Ortiz.[^n7]");
    addLinks(typed, link("sam"));
    expect(relatedGroups(typed, [typed, friend], true).map((g) => g.label)).toEqual(["Knows"]);
  });

  it("follows a typed link row over the kind", () => {
    const you = page("you", "Evan", "person", "[link works-at]: <org/asterfold [^n1]>\n\nEvan works at Asterfold.[^n1]");
    addLinks(you, link("asterfold"));
    const groups = relatedGroups(you, [you, page("asterfold", "Asterfold", "org")], false);
    expect(groups.map((g) => g.label)).toEqual(["Works at"]);
  });

  it("uses what the other page says of itself where this page says nothing", () => {
    const ray = page("ray", "Ray Delgado", "person");
    addLinks(ray, link("rachel"));
    const rachel = page("rachel", "Rachel Brooks", "person", "[fact partner]: <[[person/ray-delgado|Ray Delgado]] [^n1]>\n\nRachel Brooks is a person.[^n1]");
    addLinks(rachel, link("ray"));
    expect(relatedGroups(ray, [ray, rachel], false).map((g) => g.label)).toEqual(["Family"]);
  });

  it("reads a row that names a page in plain words as a link to it", () => {
    const rachel = page(
      "rachel",
      "Rachel Brooks",
      "person",
      "[fact workplace]: <Asterfold [^n1]>\n[fact based_in]: <Inner Sunset, San Francisco [^n2]>\n\nRachel Brooks is a nurse.[^n1]",
    );
    addLinks(rachel, link("asterfold"), link("sunset"));
    const groups = relatedGroups(rachel, [rachel, page("asterfold", "Asterfold", "org"), page("sunset", "Inner Sunset", "place")], false);
    expect(groups.map((g) => [g.label, g.pages.map((c) => c.page.name)])).toEqual([
      ["Works at", ["Asterfold"]],
      ["Connected place", ["Inner Sunset"]],
    ]);
  });
});

describe("from either end", () => {
  const link = (to: string) => ({ to });
  const jamie = {
    ...page(
      "jamie",
      "Jamie",
      "person",
      "[fact subject_connection]: <Sister [^n1]>\n[fact partner]: <Tom [^n2]>\n\nJamie is a sister.[^n1]",
      undefined,
      "sibling",
    ),
    links: [link("you"), link("tom")],
  };
  const tom = { ...page("tom", "Tom", "person", "[fact subject_connection]: <Jamie's partner [^n1]>\n\nTom is Jamie's partner.[^n1]"), links: [link("jamie")] };
  const you = { ...page("you", "You", "person"), links: [link("jamie")] };
  const group = (of: PageEntry, other: string) => relatedGroups(of, [jamie, tom, you], true).find((g) => g.pages.some((c) => c.page.id === other))?.id;

  it("puts you in Family on the page that says it is your sister", () => {
    expect(group(jamie, "you")).toBe("family");
  });

  it("puts the partner in Family on the page that names them in plain words, and that page in Family on theirs", () => {
    expect(group(jamie, "tom")).toBe("family");
    expect(group(tom, "jamie")).toBe("family");
  });
});
