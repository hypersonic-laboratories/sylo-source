// The file "Export notes" hands over: exactly the lines given, as Markdown to read and as JSON a program can read back.
import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "@/i18n";

import { EXPORT_FORMAT, EXPORT_VERSION, exportFile, exportJson, exportMarkdown } from "./export";
import type { NotedLine } from "./source";

const NOW = new Date(2026, 9, 13, 9, 41, 0).getTime();
const at = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour, 0, 0).getTime();

const LINES: readonly NotedLine[] = [
  { id: "5", text: "Prefers the aisle seat on long flights", at: at(10, 13, 9), by: "sylo", topic: "Travel" },
  { id: "4", text: "Allergic to penicillin", at: at(10, 12), by: "you", topic: "Health", changed: at(10, 13, 8) },
  { id: "3", text: "For the Lisbon trip:\n  flights are booked\n- and the flat", at: at(10, 10), by: "sylo", topic: "Travel" },
  { id: "2", text: "Works from home on Fridays", at: at(10, 7), by: "import", from: "a file", batch: "b1" },
  { id: "1", text: "The car’s inspection is due in March", at: at(9, 23), by: "sylo" },
];

describe("the Markdown file in another language", () => {
  afterEach(() => setLocale("en"));

  it("writes its days the way the app's language does, and keeps the words an import reads back", () => {
    setLocale("ko");
    const text = exportMarkdown(LINES, NOW);
    expect(text).toContain("2026년 10월 13일");
    expect(text).not.toContain("Oct 13");
    expect(text).toContain("# Mepedia notes");
  });
});

describe("the Markdown file", () => {
  it("lists every line given under its topic, the ones with no topic first, each with who wrote it and when", () => {
    expect(exportMarkdown(LINES, NOW)).toBe(
      [
        "# Mepedia notes",
        "",
        "5 notes, exported Oct 13, 2026.",
        "",
        "- Works from home on Fridays",
        "  _Brought in from a file, Oct 7, 2026_",
        "- The car’s inspection is due in March",
        "  _Noted by your Sylo, Sep 23, 2026_",
        "",
        "## Health",
        "",
        "- Allergic to penicillin",
        "  _You wrote this, Oct 12, 2026, changed Oct 13, 2026_",
        "",
        "## Travel",
        "",
        "- Prefers the aisle seat on long flights",
        "  _Noted by your Sylo, Oct 13, 2026_",
        "- For the Lisbon trip:",
        "    flights are booked",
        "  - and the flat",
        "  _Noted by your Sylo, Oct 10, 2026_",
        "",
      ].join("\n"),
    );
  });

  it("writes each day as the rest of Mepedia does (Oct 13, 2026), never as 13 October 2026", () => {
    const file = exportMarkdown(LINES, NOW);
    expect(file).toContain("Oct 13, 2026");
    expect(file).not.toMatch(/\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}\b/);
  });

  it("says one fact as one, and none as none", () => {
    expect(exportMarkdown(LINES.slice(0, 1), NOW)).toContain("1 note, exported Oct 13, 2026.");
    expect(exportMarkdown([], NOW)).toBe("# Mepedia notes\n\n0 notes, exported Oct 13, 2026.\n");
  });

  it("holds nothing but the lines given: a line left out is in no part of the file", () => {
    const without = LINES.filter((line) => line.id !== "4");
    const file = exportMarkdown(without, NOW);
    expect(file).not.toContain("penicillin");
    expect(file).not.toContain("## Health");
  });
});

describe("the JSON file", () => {
  it("gives every line with its words, who wrote it and when, exactly, and its topic and source where it has them", () => {
    const file = JSON.parse(exportJson(LINES, NOW));
    expect(file).toEqual({
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exported: new Date(NOW).toISOString(),
      notes: [
        { text: "Prefers the aisle seat on long flights", by: "sylo", at: new Date(at(10, 13, 9)).toISOString(), topic: "Travel" },
        { text: "Allergic to penicillin", by: "you", at: new Date(at(10, 12)).toISOString(), changed: new Date(at(10, 13, 8)).toISOString(), topic: "Health" },
        { text: "For the Lisbon trip:\n  flights are booked\n- and the flat", by: "sylo", at: new Date(at(10, 10)).toISOString(), topic: "Travel" },
        { text: "Works from home on Fridays", by: "import", at: new Date(at(10, 7)).toISOString(), from: "a file" },
        { text: "The car’s inspection is due in March", by: "sylo", at: new Date(at(9, 23)).toISOString() },
      ],
    });
    expect(EXPORT_FORMAT).toBe("sylo-notes");
  });

  it("leaves out what names nothing outside this app: a line's id and its batch", () => {
    const file = exportJson(LINES, NOW);
    expect(file).not.toMatch(/"id"|"batch"|b1/);
  });
});

describe("the file handed over", () => {
  it("is named for the day, so two days' exports don't share a name, and typed for what it is", () => {
    expect(exportFile(LINES, "markdown", NOW)).toEqual({ name: "Mepedia notes 2026-10-13.md", mime: "text/markdown", text: exportMarkdown(LINES, NOW) });
    expect(exportFile(LINES, "json", NOW)).toEqual({ name: "Mepedia notes 2026-10-13.json", mime: "application/json", text: exportJson(LINES, NOW) });
    expect(exportFile(LINES, "json", at(1, 5)).name).toBe("Mepedia notes 2026-01-05.json");
  });
});

describe("the file's name", () => {
  it("carries the day by this device's calendar, the day the list itself shows, at either end of it", () => {
    // half past midnight and half past eleven at night, here: the same day here, and not both that day in UTC unless here is UTC
    const early = new Date(2026, 9, 13, 0, 30, 0).getTime();
    const late = new Date(2026, 9, 13, 23, 30, 0).getTime();
    expect(exportFile(LINES, "markdown", early).name).toBe("Mepedia notes 2026-10-13.md");
    expect(exportFile(LINES, "json", late).name).toBe("Mepedia notes 2026-10-13.json");
    // and the Markdown's own day is the same one
    expect(exportMarkdown(LINES, early)).toContain("exported Oct 13, 2026.");
    expect(exportMarkdown(LINES, late)).toContain("exported Oct 13, 2026.");
  });
});

describe("who or what each fact is about", () => {
  const filed: readonly NotedLine[] = [
    {
      id: "2",
      text: "Ana moved to Lisbon",
      at: at(10, 13, 9),
      by: "sylo",
      about: [
        { name: "Ana", kind: "person" },
        { name: "Acme", kind: "org" },
      ],
    },
    { id: "1", text: "Takes coffee black", at: at(10, 12), by: "you" },
  ];

  it("is said under each fact in the Markdown, the main one first, with each kind as a word", () => {
    expect(exportMarkdown(filed, NOW)).toBe(
      [
        "# Mepedia notes",
        "",
        "2 notes, exported Oct 13, 2026.",
        "",
        "- Ana moved to Lisbon",
        "  _About Ana (person) · Acme (organization)_",
        "  _Noted by your Sylo, Oct 13, 2026_",
        "- Takes coffee black",
        "  _You wrote this, Oct 12, 2026_",
        "",
      ].join("\n"),
    );
  });

  it("is each fact's `about` in the JSON, a name and a kind each, and absent for none", () => {
    const notes = (JSON.parse(exportJson(filed, NOW)) as { notes: { about?: unknown }[] }).notes;
    expect(notes[0]?.about).toEqual([
      { name: "Ana", kind: "person" },
      { name: "Acme", kind: "org" },
    ]);
    expect(notes[1]).not.toHaveProperty("about");
    expect(exportJson([{ ...filed[1], about: [] } as NotedLine], NOW)).not.toContain("about");
  });
});
