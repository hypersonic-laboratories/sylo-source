import { describe, expect, it } from "vitest";
import type { ArticleInput } from "./page-articles.ts";
import {
  birthNameOf,
  composeOwnLead,
  descriptionFault,
  isFragment,
  isPersonalDetail,
  LEAD_IMPORTANCE,
  leadFault,
  mattersToLead,
  nameFromNotes,
  ownPageFault,
  ownSectionTitles,
  ownTitle,
  ownVentures,
  usesGenericSubject,
} from "./page-lead.ts";

const SYLO = "[[concept/your-sylo|Maxi]]";
const person = (name = "Jack"): ArticleInput => ({ subject: "you", title: name, notes: [], related: [], names: { person: name, sylo: "Maxi" } });
const thing = (name: string, kind: string): ArticleInput => ({ subject: { name, kind } as ArticleInput["subject"], title: name, notes: [], related: [] });

describe("the lead contract", () => {
  it("refuses a first sentence that says only what kind of thing the subject is", () => {
    expect(leadFault("Sam is a person.[^n1]", { ...person("Sam"), subject: { name: "Sam", kind: "person" } as ArticleInput["subject"] })).toBe("bare-kind");
    expect(leadFault("Oakland is a place.", thing("Oakland", "place"))).toBe("bare-kind");
    expect(leadFault("Quoll is a project.", thing("Quoll", "project"))).toBe("bare-kind");
  });

  it("does not count the Sylo clause as a description of the person", () => {
    expect(leadFault(`Jack is a person, and the main user of ${SYLO}.`, person())).toBe("bare-kind");
    expect(leadFault(`Jack is the main user of ${SYLO}.`, person())).toBeUndefined();
  });

  it("refuses a sentence with no subject, as the support judge's rewrite left it", () => {
    expect(leadFault("develops the Sylo application and related software.", person())).toBe("fragment");
    expect(isFragment("develops the Sylo application.", ["Jack"])).toBe(true);
    expect(isFragment("{user} is the main user of {sylo}.", [])).toBe(false);
    expect(isFragment("[[person/you|Jack]] is a founder.", [])).toBe(false);
  });

  it("asks the person's own page for the link to their Sylo in the first sentence", () => {
    expect(leadFault("Jack is a software developer who builds the Sylo application.", person())).toBe("no-sylo");
    expect(leadFault(`Jack is a software developer who builds the Sylo application, and the main user of ${SYLO}.`, person())).toBeUndefined();
  });

  it("passes the goldens", () => {
    expect(
      leadFault(`Jack Kim (legal name Jeong Hoon Kim) is a Canadian founder, game developer and creative, and the main user of ${SYLO}.`, person("Jack Kim")),
    ).toBeUndefined();
    expect(
      leadFault(
        "Hollowmere Laboratories is a Canadian puzzle game and education software company founded and led by [[person/you|Jack Kim]].",
        thing("Hollowmere Laboratories", "org"),
      ),
    ).toBeUndefined();
    expect(leadFault("Quoll is a tile-matching puzzle game developed by [[person/you|Jack Kim]].", thing("Quoll", "project"))).toBeUndefined();
    expect(leadFault("Oakland is the city where Jack lives and where Lumen is based.", thing("Oakland", "place"))).toBeUndefined();
    expect(leadFault(composeOwnLead(undefined, person()), person())).toBeUndefined();
  });

  it("says the person's own seed sentence whole, by name or by its token", () => {
    expect(composeOwnLead(undefined, person())).toBe("Jack is the main user of [[concept/your-sylo|Maxi]].");
    expect(composeOwnLead(undefined, { ...person(), names: { person: "{user}", sylo: "Maxi" } })).toBe(
      "{user} is the main user of [[concept/your-sylo|{sylo}]].",
    );
  });

  it("with no name held, the lead is the description and the Sylo's link, never 'the person'", () => {
    const unnamed = { ...person("Maxi's main user"), names: { person: "Maxi's main user", sylo: "Maxi" } };
    const lead = composeOwnLead({ description: "a Nigerian-born architect in Berlin", refs: [2] }, unnamed);
    expect(lead).toBe("The main user of [[concept/your-sylo|Maxi]] is a Nigerian-born architect in Berlin.");
    expect(ownPageFault(lead, unnamed)).toBeUndefined();
    const bare = composeOwnLead(undefined, unnamed);
    expect(bare).toBe("The main user of [[concept/your-sylo|Maxi]].");
    expect(ownPageFault(bare, unnamed)).toBeUndefined();
  });

  it("lets a note that matters stand in the lead and keeps trivia out", () => {
    const importance = new Map<number, number | undefined>([
      [1, 0.9],
      [2, 0.3],
      [3, undefined],
    ]);
    expect(mattersToLead([1], importance)).toBe(true);
    expect(mattersToLead([2], importance)).toBe(false);
    expect(mattersToLead([2, 1], importance)).toBe(true);
    expect(mattersToLead([3], importance)).toBe(true);
    expect(LEAD_IMPORTANCE).toBe(0.65);
  });
});

describe("the lead of the second round", () => {
  const alex = (): ArticleInput => person("Alex Rivera");
  it("refuses a kind word with a filler in front of it, and wants the specific role", () => {
    expect(leadFault(`Alex Rivera is a Canadian-born person who works at a children's hospital, and the main user of ${SYLO}.`, alex())).toBe("bare-kind");
    expect(leadFault(`Alex Rivera is a person who works at a children's hospital, and the main user of ${SYLO}.`, alex())).toBe("bare-kind");
    expect(leadFault(`Alex Rivera is a Canadian-born pediatric nurse at a children's hospital, and the main user of ${SYLO}.`, alex())).toBeUndefined();
    expect(leadFault(`Jack Kim is a Canadian founder, game developer and creative, and the main user of ${SYLO}.`, person("Jack Kim"))).toBeUndefined();
  });

  it("bans calling the person 'the person' or 'the subject'", () => {
    expect(usesGenericSubject("The person works at a hospital.")).toBe(true);
    expect(usesGenericSubject("The subject moved to Toronto in 2019.")).toBe(true);
    expect(usesGenericSubject("Rivera moved to Toronto.")).toBe(false);
    expect(leadFault(`The person is a pediatric nurse, and the main user of ${SYLO}.`, alex())).toBe("generic");
  });

  it("finds a detail of life that is not an identity", () => {
    expect(isPersonalDetail("Rivera lives with a partner, Sam.")).toBe(true);
    expect(isPersonalDetail("Rivera is training for a marathon.")).toBe(true);
    expect(isPersonalDetail("Rivera founded Harbour Works.")).toBe(false);
    expect(isPersonalDetail("Rivera volunteers at an animal shelter and plays the cello.")).toBe(true);
    expect(isPersonalDetail("Rivera goes running every morning.")).toBe(true);
    expect(isPersonalDetail("Rivera is running a hospital.")).toBe(false);
    expect(isPersonalDetail("Rivera is running a company with two partners.".replace("partners", "founders"))).toBe(false);
  });

  it("names the person from the notes only when a note says so, and uses the Sylo's own name", () => {
    expect(nameFromNotes(["My name is Alex Rivera and I live in Toronto."])).toBe("Alex Rivera");
    expect(nameFromNotes(["Sam is their partner.", "Alex moved to Toronto."])).toBeUndefined();
    expect(composeOwnLead(undefined, alex())).toBe("Alex Rivera is the main user of [[concept/your-sylo|Maxi]].");
  });
});

const note = (id: number, text: string, importance = 0.9): ArticleInput["notes"][number] => ({ id, version: 1, text, importance });
const alexNotes = [
  note(1, "Alex Rivera is the main user of Maxi."),
  note(2, "Alex Rivera is a Canadian-born pediatric nurse at a children's hospital in Toronto."),
  note(3, "Alex Rivera needs to be in NYC for dinner on Friday.", 0.3),
];
const jackNotes = [
  note(1, "Jack Kim is the main user of Maxi."),
  note(2, "Jack Kim, born Junghoon Kim, is a Canadian entrepreneur."),
  note(3, "Jack Kim is the founder and chief executive officer of Hollowmere Laboratories."),
];
const withNotes = (name: string, notes: ArticleInput["notes"]): ArticleInput => ({ ...person(name), notes, roleNote: 1 });

describe("the person's own lead is composed from slots", () => {
  const jack = withNotes("Jack Kim", jackNotes);
  const alex = withNotes("Alex Rivera", alexNotes);

  it("is one sentence with the role before the Sylo clause, which is last", () => {
    expect(
      composeOwnLead(
        {
          description: "a Canadian entrepreneur and the founder and chief executive officer of Hollowmere Laboratories",
          born: "Junghoon Kim",
          refs: [2, 3],
        },
        jack,
      ),
    ).toBe(
      "Jack Kim (born Junghoon Kim) is a Canadian entrepreneur and the founder and chief executive officer of Hollowmere Laboratories, and the main user of [[concept/your-sylo|Maxi]].",
    );
    expect(composeOwnLead({ description: "a Canadian-born pediatric nurse at a children's hospital", refs: [2] }, alex)).toBe(
      "Alex Rivera is a Canadian-born pediatric nurse at a children's hospital, and the main user of [[concept/your-sylo|Maxi]].",
    );
    expect(composeOwnLead({ refs: [] }, alex)).toBe("Alex Rivera is the main user of [[concept/your-sylo|Maxi]].");
    expect(composeOwnLead({ description: "A Canadian-born nurse", refs: [2] }, alex)).toBe(
      "Alex Rivera is a Canadian-born nurse, and the main user of [[concept/your-sylo|Maxi]].",
    );
  });

  it("passes the lead rules of the page check for any slot values", () => {
    const pieces = ["a", "nurse", "Maxi", ".", ";", ":", "(", ")", "[[x|y]]", "and the main user of", "{sylo}", "Alex Rivera", "\n", "[^n3]", "!", "a baker"];
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let draw = 0; draw < 200; draw += 1) {
      const description = Array.from({ length: 1 + (next() % 8) }, () => pieces[next() % pieces.length]).join(" ");
      const born = next() % 2 === 0 ? undefined : (pieces[next() % pieces.length] as string);
      const lead = composeOwnLead({ description, ...(born === undefined ? {} : { born }), refs: [] }, alex);
      expect(ownPageFault(`${lead}[^n1]\n\n## Career\n\nAlex Rivera works.[^n2]`, alex)).toBeUndefined();
    }
  });

  it("is refused by the page check when it is not the template", () => {
    const body = "\n\n## Career\n\nAlex Rivera works.[^n2]";
    expect(ownPageFault(`Alex Rivera is a nurse. Alex Rivera works.[^n2]${body}`, alex)).toBe("lead");
    expect(ownPageFault(`Alex Rivera is the main user of [[concept/your-sylo|Maxi]], a nurse.${body}`, alex)).toBe("lead");
    expect(ownPageFault("Alex Rivera is the main user of [[concept/your-sylo|Maxi]].\n\n## Hobbies\n\nAlex Rivera bakes.[^n2]", alex)).toBe("heading");
    expect(ownPageFault("Alex Rivera is the main user of [[concept/your-sylo|Maxi]].\n\n## Career\n\nThe person bakes.[^n2]", alex)).toBe("generic");
    expect(ownPageFault("Alex Rivera is the main user of [[concept/your-sylo|Maxi]].\n\n## Career\n\nAlex Rivera needs dinner.[^n3]", alex)).toBe("personal");
  });

  it("takes up to four written sentences after the composed one, none of them private", () => {
    const first = "Alex Rivera is the main user of [[concept/your-sylo|Maxi]].[^n1]";
    const body = "\n\n## Career\n\nAlex Rivera works.[^n2]";
    expect(ownPageFault(`${first} Rivera works as a charge nurse.[^n2] The work is at a city hospital.[^n2]${body}`, alex)).toBeUndefined();
    const five = Array.from({ length: 5 }, (_, at) => `Rivera worked shift ${at + 1}.[^n2]`).join(" ");
    expect(ownPageFault(`${first} ${five}${body}`, alex)).toBe("lead");
    expect(ownPageFault(`${first} Rivera has a partner, Jordan.[^n3]${body}`, alex)).toBe("lead");
    expect(ownPageFault(`${first} The person works as a nurse.[^n2]${body}`, alex)).toBe("lead");
  });
});

describe("the own page's ventures share one section", () => {
  const ana: ArticleInput = {
    ...withNotes("Ana Souza", [note(1, "Ana Souza is the main user of Maxi."), note(2, "Ana Souza founded Harbour Works in 2023.")]),
    related: [
      { address: "concept/your-sylo", name: "Maxi" },
      { address: "org/harbour-works", name: "Harbour Works" },
    ],
  };
  it("names a venture's heading Business ventures and keeps the fixed headings", () => {
    const titles = ownSectionTitles(ana, []);
    expect(titles).toContain("Business ventures");
    expect(titles).not.toContain("Harbour Works");
    expect(ownVentures(ana, ["[fact ventures]: <Kestrel Instruments [^n2]>"])).toEqual(["Harbour Works", "Kestrel Instruments"]);
    expect(ownTitle("Harbour Works", titles, ownVentures(ana, []))).toBe("Business ventures");
    expect(ownTitle("career", titles, ownVentures(ana, []))).toBe("Career");
    expect(ownTitle("Hobbies", titles, ownVentures(ana, []))).toBeUndefined();
  });

  it("lets the page check read a venture's heading as Business ventures, where finish puts it", () => {
    const lead = "Ana Souza is the main user of [[concept/your-sylo|Maxi]].[^n1]";
    expect(ownPageFault(`${lead}\n\n## Harbour Works\n\nHarbour Works was founded in 2023.[^n2]`, ana)).toBeUndefined();
    expect(ownPageFault(`${lead}\n\n## Business ventures\n\nHarbour Works was founded in 2023.[^n2]`, ana)).toBeUndefined();
  });
});

describe("the description is checked against the notes it cites", () => {
  const alex = withNotes("Alex Rivera", alexNotes);
  const jack = withNotes("Jack Kim", jackNotes);
  it("refuses trivia, kinds, clauses and what no note holds", () => {
    expect(descriptionFault("a person who needs to be in NYC for dinner", [3], alex)).toBeDefined();
    expect(descriptionFault("a Canadian-born person", [2], alex)).toBeDefined();
    expect(descriptionFault("a nurse who works at a hospital", [2], alex)).toBeDefined();
    expect(descriptionFault("the main user of Maxi", [1], alex)).toBeDefined();
    expect(descriptionFault("a Canadian American entrepreneur", [2], jack)).toBeDefined();
    expect(descriptionFault("a lover of wine bars", [2], alex)).toBeDefined();
  });

  it("accepts the person's own description over a passport, and prefers 'born' to a legal name", () => {
    const own = withNotes("Jack Kim", [
      note(1, "Jack Kim is the main user of Maxi."),
      note(2, "Jack Kim describes himself as a Canadian American entrepreneur.", 0.95),
      note(3, "Jack Kim is the founder and chief executive officer of Hollowmere Laboratories."),
      note(4, "Jack Kim has a Canadian passport.", 0.9),
      note(5, "Jack Kim's legal name is Jeong Hoon Kim.", 0.9),
      note(6, "Jack Kim was born Junghoon Kim.", 0.95),
    ]);
    expect(
      descriptionFault("a Canadian American entrepreneur and the founder and chief executive officer of Hollowmere Laboratories", [2, 3], own),
    ).toBeUndefined();
    expect(descriptionFault("a Canadian American game developer", [2, 3], own)).toBeDefined();
    expect(birthNameOf(own)).toEqual({ name: "Junghoon Kim", ref: 6 });
  });

  it("reads a title written short in a note as held in full", () => {
    const short = withNotes("Jack Kim", [
      note(1, "Jack Kim is the main user of Maxi."),
      note(2, "Jack Kim is founder and CEO of Hollowmere Laboratories, Inc."),
    ]);
    expect(descriptionFault("the founder and chief executive officer of Hollowmere Laboratories", [2], short)).toBeUndefined();
    expect(descriptionFault("the founder and chief technology officer of Hollowmere Laboratories", [2], short)).toBeDefined();
  });

  it("accepts a description every word of which the cited notes hold", () => {
    expect(descriptionFault("a Canadian-born pediatric nurse", [2], alex)).toBeUndefined();
    expect(descriptionFault("a Canadian entrepreneur and the founder and chief executive officer of Hollowmere Laboratories", [2, 3], jack)).toBeUndefined();
  });
});
