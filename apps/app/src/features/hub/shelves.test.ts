// What the Hub's home lists and how a page words itself, over entries made here (the reader's own tests, with a real seed, are catalogue.test.ts and signed.test.ts).
import { describe, expect, test } from "vitest";

import type { AppPageEntry, Catalogue, SkillEntry, SoulEntry } from "./catalogue";
import { dateOf, linesOf } from "./page-text";
import { STORY_MAX, search, shelvesOf } from "./shelves";
import { type NeedWords, needRows } from "./skills";

const OFFER = { calendar: true, remote: true };
const base = {
  version: 1,
  subtitle: "A line",
  description: "Text",
  reviewed: "2026-10-21",
  rank: 1,
  picture: "data:image/webp;base64,AA",
  pictureHash: "p",
  source: "https://example.com/x",
  listed: true,
};
const story = { kicker: "New", title: "A headline", picture: "data:image/webp;base64,AA" };
const app = (id: string, more: Partial<AppPageEntry> = {}): AppPageEntry => ({
  ...base,
  id,
  kind: "app",
  title: id,
  app: id,
  pod: false,
  abilities: ["Do a thing"],
  reaches: [],
  never: [],
  works: [],
  pictures: [],
  icons: [],
  ...more,
});
const skill = (id: string, more: Partial<SkillEntry> = {}): SkillEntry => ({
  ...base,
  id,
  kind: "skill",
  title: id,
  asks: ["Do it"],
  uses: [],
  sites: [],
  needs: [],
  hash: "h",
  body: "Do it.",
  files: [],
  ...more,
});
const soul = (id: string, more: Partial<SoulEntry> = {}): SoulEntry => ({
  ...base,
  id,
  kind: "soul",
  title: id,
  tone: "Warm",
  sample: [],
  body: "Be kind.",
  hash: "h",
  ...more,
});
const catalogue = (parts: Partial<Pick<Catalogue, "apps" | "skills" | "souls">>): Catalogue => ({
  apps: [],
  skills: [],
  souls: [],
  stale: false,
  head: { generation: 1, seq: 1, issued: 0, expires: 1 },
  withdrawn: [],
  skipped: [],
  ...parts,
});

describe("the shelves", () => {
  test("list the apps this build ships, the skills it can send a person to try, and every soul", () => {
    const shelves = shelvesOf(
      catalogue({ apps: [app("remote"), app("recorder")], skills: [skill("a"), skill("b", { needs: ["calendar"] })], souls: [soul("s")] }),
      (id) => id === "remote",
      {
        calendar: false,
        remote: true,
      },
    );
    expect(shelves.apps.map((each) => each.id)).toEqual(["remote"]);
    expect(shelves.skills.map((each) => each.id)).toEqual(["a"]);
    expect(shelves.souls.map((each) => each.id)).toEqual(["s"]);
  });

  test("tell only the stories the catalogue gives, apps first, and no more than the carousel holds", () => {
    const some = catalogue({
      apps: [app("remote", { story })],
      skills: [skill("a", { story }), skill("b"), ...Array.from({ length: 6 }, (_, at) => skill(`c${at}`, { story }))],
      souls: [soul("s", { story })],
    });
    const stories = shelvesOf(some, () => true, OFFER).stories;
    expect(stories.map((each) => each.id)).toEqual(["remote", "a", "c0", "c1", "c2"]);
    expect(stories.length).toBe(STORY_MAX);
    expect(shelvesOf(catalogue({ souls: [soul("s")] }), () => true, OFFER).stories).toEqual([]);
  });
});

describe("an unlisted entry (the hub spec, rule 29)", () => {
  const hidden = { listed: false, story };
  const some = catalogue({
    apps: [app("remote"), app("secret-app", { ...hidden, isolate: {} as never })],
    skills: [skill("a"), skill("secret-skill", hidden)],
    souls: [soul("s"), soul("secret-soul", hidden)],
  });

  test("is on no shelf and in no story, whatever it is", () => {
    const shelves = shelvesOf(some, () => true, OFFER);
    expect(shelves.apps.map((each) => each.id)).toEqual(["remote"]);
    expect(shelves.skills.map((each) => each.id)).toEqual(["a"]);
    expect(shelves.souls.map((each) => each.id)).toEqual(["s"]);
    expect(shelves.stories).toEqual([]);
  });

  test("is in no search, and the catalogue still holds it for a lookup by its id", () => {
    const shelves = shelvesOf(some, () => true, OFFER);
    expect(search(shelves, "secret")).toEqual([]);
    expect(some.apps.find((each) => each.id === "secret-app")).toBeDefined();
  });
});

describe("search", () => {
  const shelves = shelvesOf(
    catalogue({
      apps: [app("remote", { subtitle: "Your coding sessions" })],
      skills: [skill("Book a table", { subtitle: "Finds a table that fits" })],
      souls: [soul("Butler")],
    }),
    () => true,
    OFFER,
  );

  test("finds an entry by every word of the query, in any order, in its name or its line", () => {
    expect(search(shelves, "table book").map((each) => each.id)).toEqual(["Book a table"]);
    expect(search(shelves, "CODING").map((each) => each.id)).toEqual(["remote"]);
    expect(search(shelves, "butler").map((each) => each.id)).toEqual(["Butler"]);
  });

  test("reads a plural as its singular and looks in the description too", () => {
    const withText = shelvesOf(
      catalogue({ skills: [skill("Book a flight", { subtitle: "Compares the fares", description: "Searches the airlines and flight sites." })] }),
      () => true,
      OFFER,
    );
    expect(search(withText, "flights").map((each) => each.id)).toEqual(["Book a flight"]);
    expect(search(withText, "airline").map((each) => each.id)).toEqual(["Book a flight"]);
    expect(search(withText, "hotels")).toEqual([]);
  });

  test("reads -ing as its root, begins words rather than sitting inside them, and puts the name before the description", () => {
    const rows = shelvesOf(
      catalogue({
        skills: [
          skill("Check in", { subtitle: "Finds your booking", description: "Checks you in." }),
          skill("Book a flight", { subtitle: "Compares the fares", description: "Searches the flight sites." }),
          skill("Plan", { subtitle: "A day plan", description: "Starts from an email and said things." }),
        ],
      }),
      () => true,
      OFFER,
    );
    expect(search(rows, "flight booking").map((each) => each.id)).toEqual(["Book a flight"]);
    expect(search(rows, "booking").map((each) => each.id)).toEqual(["Check in", "Book a flight"]);
    expect(search(rows, "ai")).toEqual([]);
    expect(search(rows, "mail").map((each) => each.id)).toEqual([]);
  });

  test("finds nothing for an empty query or words that no entry has together", () => {
    expect(search(shelves, "   ")).toEqual([]);
    expect(search(shelves, "table butler")).toEqual([]);
  });
});

describe("a skill page's needs", () => {
  const words: NeedWords = { knowsTitle: "Knows", knowsNote: "Reads notes", sitesFallback: "Sites", browserFallback: "Opens pages", needBrowser: "A browser" };

  test("are your Sylo's notes when it reads them, its sites under their own heading with its note on the browser, and each thing to connect", () => {
    const rows = needRows(
      skill("t", {
        uses: ["note search", "web read"],
        sites: ["a.com", "b.com"],
        needs: ["browser", "mail"],
        sitesTitle: "Booking sites",
        browserNote: "It opens them.",
      }),
      words,
    );
    expect(rows).toEqual([
      { icon: "context", title: "Knows", note: "Reads notes" },
      { icon: "browser", title: "Booking sites", note: "It opens them.", chips: ["a.com", "b.com"] },
      { icon: "connectors", title: "Your email connected" },
    ]);
  });

  test("say a browser when there are no sites, and say nothing when it needs nothing", () => {
    expect(needRows(skill("t", { needs: ["browser"] }), words)).toEqual([{ icon: "browser", title: "A browser", note: "Opens pages" }]);
    expect(needRows(skill("t"), words)).toEqual([]);
  });

  test("give sites that need no browser a plain globe, and no note of one", () => {
    expect(needRows(skill("t", { sites: ["a.com"] }), words)).toEqual([{ icon: "context", title: "Sites", note: undefined, chips: ["a.com"] }]);
  });
});

describe("a page's words", () => {
  test("a day is written as the store writes it", () => {
    expect(dateOf("2026-10-21")).toBe("Oct 21, 2026");
    expect(dateOf("2026-01-05")).toBe("Jan 5, 2026");
    expect(dateOf("garbage")).toBe("garbage");
  });

  test("a soul's text is read in its sentences", () => {
    expect(linesOf("Speak calmly. Lead with the news! Is that clear?  Yes.")).toEqual(["Speak calmly.", "Lead with the news!", "Is that clear?", "Yes."]);
    expect(linesOf("")).toEqual([]);
  });
});
