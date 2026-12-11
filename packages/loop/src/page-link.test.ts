// The page of what the person's life touches may link the person's own page, and is written again once theirs is there.
import { describe, expect, it } from "vitest";
import { checkArticle, electPages } from "./page-articles.ts";
import type { Note, NoteSubject, Page } from "./store.ts";

const HYPER: NoteSubject = { name: "Hollowmere Laboratories", kind: "org" };
const FUND: NoteSubject = { name: "Fallowby Fund", kind: "org" };

function note(id: number, text: string, about: readonly NoteSubject[], extra: Partial<Note> = {}): Note {
  return { id, at: 1000 + id, by: "sylo", text, version: 1, about, ...extra };
}

function page(address: string, title: string): Page {
  return {
    id: `${"p".repeat(20)}${address.length.toString().padStart(2, "0")}`,
    address,
    title,
    article: "",
    version: 3,
    by: "sylo",
    at: 1,
    pins: [],
    conflicts: 0,
  };
}

const notes = [
  note(1, "Hollowmere Laboratories is your company.", [HYPER], { importance: 0.9 }),
  note(2, "Hollowmere Laboratories raised $2.5M in 2021 led by Fallowby Fund.", [HYPER, FUND]),
  note(3, "Hollowmere Laboratories raised a $9M Series A in 2023 led by Fallowby Fund.", [HYPER, FUND]),
];

describe("the company's page and the person's", () => {
  it("links the person's page, when there is one, and is written again once there is", () => {
    const without = electPages(notes, [], [], { person: "Jack" }).elected.find((each) => each.title === "Hollowmere Laboratories");
    const you = page("person/you", "You");
    const withYou = electPages(notes, [you], [], { person: "Jack" }).elected.find((each) => each.title === "Hollowmere Laboratories");
    expect(without?.related.map((each) => each.address)).not.toContain("person/you");
    expect(withYou?.related).toContainEqual({ address: "person/you", name: "Jack" });
    expect(withYou?.basis).not.toBe(without?.basis);
  });

  it("makes a page of the company they run and none of the investor its notes name", () => {
    const titles = electPages(notes, [], [], {}).elected.map((each) => each.title);
    expect(titles).toContain("Hollowmere Laboratories");
    expect(titles).not.toContain("Fallowby Fund");
  });
});

describe("the lead links the person's page", () => {
  const input = (related: readonly { address: string; name: string }[]) => ({
    subject: HYPER,
    title: "Hollowmere Laboratories",
    notes: [{ id: 1, version: 1, text: "Hollowmere Laboratories is your company, founded in 2018." }],
    related,
  });

  it("when the model wrote the person's name and no link", () => {
    const checked = checkArticle("Hollowmere Laboratories is Jack's company, founded in 2018.[^n1]", input([{ address: "person/you", name: "Jack" }]));
    expect(checked.ok && checked.article).toContain("[[person/you|Jack]]'s company");
    // and the check holds the result again: nothing more to change
    expect(checked.ok && checkArticle(checked.article, input([{ address: "person/you", name: "Jack" }])).ok).toBe(true);
  });

  it("with 'the person' when no name was given, once, and leaves an article that links already, or has no page to link", () => {
    const related = [{ address: "person/you", name: "the person" }];
    const one = checkArticle("Hollowmere Laboratories is the person's company, and the person founded it in 2018.[^n1]", input(related));
    expect(one.ok && one.article.match(/\[\[person\/you\|/gu)).toHaveLength(1);
    const own = checkArticle(
      "Hollowmere Laboratories is [[person/you|Jack]]'s company, founded in 2018.[^n1]",
      input([{ address: "person/you", name: "Jack" }]),
    );
    expect(own.ok && own.article.match(/\[\[person\/you\|/gu)).toHaveLength(1);
    const none = checkArticle("Hollowmere Laboratories is Jack's company, founded in 2018.[^n1]", input([]));
    expect(none.ok && none.article).not.toContain("[[");
  });

  it("does not read the name inside another link as the person", () => {
    const checked = checkArticle(
      "Hollowmere Laboratories is Sam's company, built with [[person/sam-lee|Sam Lee]] in 2018.[^n1]",
      input([
        { address: "person/you", name: "Sam" },
        { address: "person/sam-lee", name: "Sam Lee" },
      ]),
    );
    expect(checked.ok && checked.article).toContain("[[person/you|Sam]]'s company");
    expect(checked.ok && checked.article).toContain("[[person/sam-lee|Sam Lee]]");
    const only = checkArticle(
      "Hollowmere Laboratories was built with [[person/sam-lee|Sam Lee]] in 2018.[^n1]",
      input([
        { address: "person/you", name: "Sam" },
        { address: "person/sam-lee", name: "Sam Lee" },
      ]),
    );
    expect(only.ok).toBe(true);
    expect(only.ok && only.article).not.toContain("[[person/you|");
  });
});
