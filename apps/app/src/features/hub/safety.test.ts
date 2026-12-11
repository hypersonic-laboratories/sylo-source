// What an item's page says of its safety and its facts, over entries made here: each kind says its own lines, what it needs is dropped where empty, and the cloud
// browser is not something a person must set up.
import { describe, expect, test } from "vitest";

import type { AppPageEntry, SkillEntry, SoulEntry } from "./catalogue";
import { exchangesOf, infoOf, listOf, lower, paragraphsOf, safetyOf, sectionsOf, sideOf, sourceHost, worksOn } from "./safety";

const base = {
  version: 2,
  subtitle: "A line",
  description: "Text",
  reviewed: "2026-10-21",
  rank: 1,
  picture: "data:image/webp;base64,AA",
  pictureHash: "p",
  source: "https://example.com/x",
};
const skill = (more: Partial<SkillEntry> = {}): SkillEntry => ({
  ...base,
  id: "s",
  kind: "skill",
  title: "S",
  asks: ["Do it"],
  uses: [],
  sites: [],
  needs: [],
  hash: "h",
  body: "Do it.",
  files: [],
  ...more,
});
const app = (more: Partial<AppPageEntry> = {}): AppPageEntry => ({
  ...base,
  id: "a",
  kind: "app",
  title: "A",
  app: "a",
  abilities: ["See every session", "Give a session your words"],
  reaches: [{ what: "Your sessions and folders", why: "To show them" }],
  never: ["Reads your keys", "Runs without your tap"],
  works: ["phone", "desktop", "web"],
  pictures: [],
  icons: ["memory"],
  ...more,
});
const soul = (more: Partial<SoulEntry> = {}): SoulEntry => ({
  ...base,
  id: "c",
  kind: "soul",
  title: "C",
  tone: "warm",
  sample: [],
  body: "Be kind.",
  hash: "h",
  ...more,
});

describe("a list of words", () => {
  test("reads as a sentence, and counts what it leaves out", () => {
    expect(listOf(["Read your email", "Open pages", "Look at a page", "Fill in forms"], 3)).toBe("Read your email, open pages, look at a page and 1 more");
    expect(listOf(["Make pictures"], 3)).toBe("Make pictures");
    expect(listOf(["Alpha", "Beta", "Gamma"], 3)).toBe("Alpha, beta and gamma");
  });
});

describe("Safety", () => {
  test("a skill that needs nothing says what it can use and nothing about setting up", () => {
    const safe = safetyOf(skill({ uses: ["image make"] }));
    expect(safe.lines.map((line) => line.key)).toEqual(["use", "never"]);
    expect(safe.lines[0]?.text).toBe("Make pictures");
    expect(safe.details.map((detail) => detail.title)).toEqual(["It can use"]);
  });

  test("a skill says what it never does, the same for every skill, in plain words", () => {
    const never = safetyOf(skill({ uses: ["browser fill", "browser pay"] })).lines.find((line) => line.key === "never");
    expect(never?.label).toBe("It never");
    expect(never?.never).toEqual([
      "Reads your sign-in details",
      "Pays without your approval of the shop and the amount",
      "Approves anything for you",
      "Changes without Sylo reviewing it",
    ]);
    expect(safetyOf(skill({ uses: ["image make"] })).lines.find((line) => line.key === "never")?.never).toEqual(never?.never);
  });

  test("a sensitive skill row keeps its note and carries no colour of its own", () => {
    const row = safetyOf(skill({ uses: ["browser fill", "browser pay"] })).details[0]?.items?.[0];
    expect(row?.note).toBe("Sign-in details are filled by your device, never read by your Sylo.");
  });

  test("a soul's rows are plain: no clay picture on any row", () => {
    const soulRows = safetyOf(soul()).details.flatMap((detail) => detail.items ?? []);
    expect(soulRows.length).toBe(4);
    for (const row of soulRows) expect(Object.keys(row)).toEqual(["title"]);
  });

  test("the card puts what it can do on the left and what holds back on the right, for every kind", () => {
    const sides = (entry: Parameters<typeof safetyOf>[0]) => sectionsOf(safetyOf(entry)).map((section) => `${section.line.key}:${sideOf(section.line.key)}`);
    expect(sides(app())).toEqual(["reach:left", "never:right"]);
    expect(sides(skill({ uses: ["mail read"], needs: ["mail"] }))).toEqual(["use:left", "need:left", "never:right"]);
    expect(sides(soul())).toEqual(["change:left", "stays:right"]);
  });

  test("a skill that needs your email says so, and the sites it looks at are chips under See details", () => {
    const safe = safetyOf(skill({ uses: ["mail read", "browser open"], needs: ["mail", "browser"], sites: ["netflix.com", "spotify.com"] }));
    expect(safe.lines.map((line) => line.key)).toEqual(["use", "works", "need", "never"]);
    expect(safe.lines.find((line) => line.key === "need")?.text).toBe("Your email connected");
    expect(safe.details.find((detail) => detail.chips !== undefined)?.chips).toEqual(["netflix.com", "spotify.com"]);
    expect(safe.details.find((detail) => detail.title === "You'll need")?.items?.map((item) => item.title)).toEqual(["Your email connected"]);
  });

  test("the cloud browser is not something a person sets up", () => {
    const safe = safetyOf(skill({ uses: ["browser open"], needs: ["browser"] }));
    expect(safe.lines.map((line) => line.key)).toEqual(["use", "never"]);
  });

  test("a row that asks for care is marked", () => {
    const safe = safetyOf(skill({ uses: ["mail read"] }));
    expect(safe.details[0]?.items?.[0]?.care).toBe(true);
  });

  test("an app says what it can reach, and lists what it never does one by one", () => {
    const safe = safetyOf(app());
    expect(safe.lines.map((line) => line.key)).toEqual(["reach", "never"]);
    expect(safe.lines[1]?.never).toEqual(["Reads your keys", "Runs without your tap"]);
    expect(safe.details[0]?.items?.[0]).toMatchObject({ title: "Your sessions and folders", note: "To show them" });
  });

  test("an app that names nothing it never does has no such line", () => {
    expect(safetyOf(app({ never: [] })).lines.map((line) => line.key)).toEqual(["reach"]);
  });

  test("an app that reaches nothing says so in words, and has no empty list beside it", () => {
    const safe = safetyOf(app({ reaches: [], never: [] }));
    expect(safe.lines).toEqual([{ key: "reach", label: "It can reach", text: "Nothing. It works only on what you give it." }]);
    expect(safe.details).toEqual([]);
  });

  test("no line, group or hash row is ever blank, whatever an entry leaves empty", () => {
    const empties = [
      skill(),
      skill({ uses: [], sites: [], needs: ["browser"] }),
      app({ reaches: [], never: [], abilities: [], icons: [] }),
      soul({ sample: [] }),
    ];
    for (const entry of empties) {
      const safe = safetyOf(entry);
      for (const line of safe.lines) expect(line.text.trim() !== "" || (line.never?.length ?? 0) > 0).toBe(true);
      for (const detail of safe.details) expect((detail.items?.length ?? 0) + (detail.chips?.length ?? 0)).toBeGreaterThan(0);
      for (const row of safe.hashes) expect(row.value).not.toBe("");
    }
    // a skill with nothing to use has no left column; what it never does is said of every skill
    expect(safetyOf(skill()).lines.map((line) => line.key)).toEqual(["never"]);
    expect(safetyOf(skill()).details).toEqual([]);
  });

  test("the hashes are the instructions, each reference file and the picture, in that order", () => {
    const file = { name: "pricing.md", about: "Prices", hash: "f1", text: "x" };
    expect(safetyOf(skill({ files: [file] })).hashes).toEqual([
      { label: "Instructions", value: "h" },
      { label: "pricing.md", value: "f1" },
      { label: "Picture", value: "p" },
    ]);
    expect(safetyOf(soul()).hashes.map((row) => row.label)).toEqual(["Instructions", "Picture"]);
    expect(safetyOf(app()).hashes.map((row) => row.label)).toEqual(["Picture"]);
  });

  test("a soul says what it changes and what stays yours", () => {
    const safe = safetyOf(soul());
    expect(safe.lines.map((line) => line.label)).toEqual(["It changes", "Stays yours"]);
    expect(safe.details.map((detail) => detail.title)).toEqual(["It changes", "Stays yours"]);
  });

  test("each line comes with its own full list, so the page shows everything at once and opens nothing", () => {
    const reach = sectionsOf(safetyOf(app()));
    expect(reach.map((section) => section.line.key)).toEqual(["reach", "never"]);
    expect(reach[0]?.detail?.items?.[0]).toMatchObject({ title: "Your sessions and folders", note: "To show them" });
    expect(reach[1]?.detail).toBeUndefined();
    expect(sectionsOf(safetyOf(app({ reaches: [], never: [] })))).toEqual([
      { line: { key: "reach", label: "It can reach", text: "Nothing. It works only on what you give it." } },
    ]);
    const uses = sectionsOf(safetyOf(skill({ uses: ["mail read"], sites: ["netflix.com"], needs: ["mail"] })));
    expect(uses.map((section) => section.line.key)).toEqual(["use", "works", "need", "never"]);
    expect(uses.filter((section) => section.line.key !== "never").every((section) => section.detail !== undefined)).toBe(true);
    expect(uses[1]?.detail?.chips).toEqual(["netflix.com"]);
    expect(sectionsOf(safetyOf(soul())).map((section) => section.detail?.title)).toEqual(["It changes", "Stays yours"]);
  });

  test("the words are plain: no agent, assistant or bot, no em dash", () => {
    for (const entry of [skill({ uses: ["mail read", "browser open"], needs: ["mail"], sites: ["a.com"] }), app(), app({ reaches: [] }), soul()]) {
      const text = JSON.stringify(safetyOf(entry));
      expect(text).not.toMatch(/\b(agent|assistant|bot)\b/i);
      expect(text).not.toContain("\u2014");
    }
  });
});

describe("an item's description as paragraphs", () => {
  test("a blank line starts a new one, and a single block is one", () => {
    expect(paragraphsOf("One.\n\nTwo.\n\n\nThree.")).toEqual(["One.", "Two.", "Three."]);
    expect(paragraphsOf("Only one line.")).toEqual(["Only one line."]);
  });
});

describe("lowering a line to sit inside a sentence", () => {
  test("a verb gives up its capital, a name keeps it", () => {
    expect(lower("Read pages on the web")).toBe("read pages on the web");
    expect(lower("Claude sessions on your Mac")).toBe("Claude sessions on your Mac");
    expect(lower("Sylo reads it")).toBe("Sylo reads it");
    expect(lower("iPhone photos")).toBe("iPhone photos");
  });

  test("the first words of a list, as a sentence", () => {
    expect(listOf(["Read your email", "Open pages in a browser", "Claude on your Mac"], 3)).toBe(
      "Read your email, open pages in a browser and Claude on your Mac",
    );
  });
});

describe("a soul's example exchanges", () => {
  test("a person line opens a new exchange once Sylo has answered", () => {
    const line = (from: "person" | "sylo", text: string) => ({ from, text });
    const sample = [line("person", "a"), line("sylo", "b"), line("person", "c"), line("sylo", "d"), line("sylo", "e")];
    expect(exchangesOf(sample)).toEqual([
      [line("person", "a"), line("sylo", "b")],
      [line("person", "c"), line("sylo", "d"), line("sylo", "e")],
    ]);
    expect(exchangesOf([])).toEqual([]);
  });
});

describe("Information", () => {
  test("a skill says who made it, when it was reviewed and its version", () => {
    expect(infoOf(skill())).toEqual([
      ["Created by", "Sylo"],
      ["Audited", "Oct 21, 2026"],
      ["Version", "2"],
    ]);
  });

  test("an app adds where it works", () => {
    expect(infoOf(app())).toContainEqual(["Works on", "Phone, desktop and web"]);
    expect(infoOf(app())).toContainEqual(["Version", "2.0"]);
  });

  test("the places an app runs read as a sentence", () => {
    expect(worksOn(["phone"])).toBe("Phone");
    expect(worksOn(["phone", "web"])).toBe("Phone and web");
  });

  test("the source row names the host", () => {
    expect(sourceHost("https://www.example.com/a/b")).toBe("example.com");
    expect(sourceHost("not a url")).toBe("Source");
  });
});
