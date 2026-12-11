// The dry run of Dana's pack: what it says comes over, what is found and not moved yet, and what was left out, in counts and fixed words.
import { describe, expect, it } from "vitest";

import { GOALS, NOTES } from "./dana";
import { NOW } from "./dana.key";
import { readingLines } from "./dry-run";
import { source } from "./export.fixtures";
import { museDownload, musePack } from "./muse.fixtures";
import { readExport } from "./read-export";
import { estimateWords } from "./words";

const goalLines = GOALS.reduce((n, goal) => n + goal.progress.length, 0);

describe("the dry run", () => {
  it("lists what comes over, what is found but not moved, and what was left out, with the numbers the pack holds", async () => {
    const result = await readExport([source(musePack({ hostile: true }))], undefined, "muse", NOW);
    if (result.kind !== "ok" || result.dry === undefined) throw new Error("no dry run");
    const days = new Set([...NOTES.map((note) => note.day), ...GOALS.flatMap((goal) => goal.progress.map(([day]) => day))]).size;
    const lines = NOTES.reduce((n, note) => n + note.lines.length, 0) + goalLines + 1;
    expect(result.dry.comes).toEqual([
      { kind: "memory", title: "Memory", line: "44 lines about you, from 7 files" },
      { kind: "people", title: "People", line: "7 pages about the people and groups in your life" },
      { kind: "journal", title: "Daily notes", line: `${days} days, Aug 2026 to Oct 2026, ${lines} lines` },
    ]);
    expect(result.dry.later).toEqual([
      { kind: "schedules", title: "Scheduled tasks and reminders", line: "9 found" },
      { kind: "settings", title: "Muse’s personality, name and morning wishes", line: "Found" },
      { kind: "files", title: "Files", line: "7 files, under 1 MB" },
      { kind: "skills", title: "Skills", line: "3 skills found" },
      { kind: "hooks", title: "Event triggers", line: "2 triggers found. Sylo has no event triggers" },
      { kind: "connectors", title: "Connected apps", line: "5 apps. You connect them again in Sylo" },
      { kind: "logins", title: "Saved logins", line: "3 sites. Passwords never leave Muse: add them in Vault on your phone" },
    ]);
    expect(result.dry.notes).toEqual([
      "Muse couldn’t pack your feed instructions.",
      "Muse left behind 1 file over 10 MB.",
      "Muse left behind 1 file that looked like secrets.",
      "5 files were left out because they looked like secrets or weren’t safe to open.",
      "2 lines left out because they looked like passwords, keys or card numbers.",
    ]);
    expect(result.dry.reading).toEqual(["Sylo reads all of it, oldest first, and dates every fact by the day it was said."]);
    // the estimate is the protocol's, from the count of messages the body holds, and in time and the plan's cover, never Sparks (G4)
    expect(result.dry.messages).toBe(result.history.messages);
    expect(readingLines(result.dry)).toEqual([...result.dry.reading, estimateWords(result.history.messages)]);
    expect(estimateWords(result.history.messages)).toMatch(/^About \d+( h)?( \d+ min| min)?\.$/u);
    for (const cover of [undefined, { left: 1e15, limit: 2e15, renews: 0 }, { left: 1, limit: 2e15, renews: 0 }, { left: 0, limit: 2e15, renews: 0 }]) {
      expect(JSON.stringify([result.dry, readingLines(result.dry, cover)])).not.toMatch(/spark/iu);
    }
    expect(result.dry.canBring).toBe(true);
  });

  it("counts the chats of the data download beside the pack", async () => {
    const result = await readExport([source(musePack()), source(museDownload())], undefined, "muse", NOW);
    if (result.kind !== "ok" || result.dry === undefined) throw new Error("no dry run");
    expect(result.dry.comes.map((row) => row.title)).toEqual(["Memory", "People", "Daily notes", "Chats"]);
  });

  it("shows no word the person wrote, and none of the words the copy rules keep out", async () => {
    const result = await readExport([source(musePack({ hostile: true })), source(museDownload())], undefined, "muse", NOW);
    if (result.kind !== "ok" || result.dry === undefined) throw new Error("no dry run");
    const shown = JSON.stringify(result.dry);
    for (const written of ["Dana", "Marisol", "Chicago", "Brightline", "Biscuit", "hunter2", CANARY_WORD, "evil"])
      expect(shown, written).not.toContain(written);
    expect(shown).not.toMatch(/\b(agent|assistant|bot)s?\b|\u2014|\u2013/iu);
  });
});

const CANARY_WORD = "CANARY";
