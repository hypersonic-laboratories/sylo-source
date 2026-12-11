import { MAX_SAVED_SKILLS } from "@sylo/protocol/client/apps";
import { describe, expect, test } from "vitest";
import type { SkillEntry } from "./catalogue";
import { keptByRoutines, save, toggled, unsave, yourSkillIds } from "./saved";
import { needsLines, offered } from "./skills";
import { HUB_LINES } from "./words";

const skill = (id: string, needs: string[]): SkillEntry => ({
  id,
  kind: "skill",
  version: 1,
  title: id,
  subtitle: "s",
  description: "d",
  reviewed: "2026-10-23",
  rank: 1,
  picture: "data:image/webp;base64,",
  pictureHash: "p".repeat(64),
  source: "https://example.com",
  asks: ["a"],
  uses: [],
  sites: [],
  needs,
  hash: "a".repeat(64),
  body: "Do it.",
  files: [],
});

describe("saved skills (rule 839)", () => {
  test("a saved skill goes first and is there once", () => {
    expect(save(["b", "a"], "c")).toEqual(["c", "b", "a"]);
    expect(save(["b", "a"], "a")).toEqual(["a", "b"]);
  });

  test("a full list takes no new one and drops none, but moves a saved one to the front", () => {
    const many = Array.from({ length: MAX_SAVED_SKILLS }, (_, i) => `s${i}`);
    expect(save(many, "new")).toEqual(many);
    expect(save(many, "s5")[0]).toBe("s5");
    expect(save(many, "s5")).toHaveLength(MAX_SAVED_SKILLS);
  });

  test("nothing is sent before the sync has brought the record, or where the Sylo keeps none", () => {
    expect(toggled([], "a", { takesApps: true, ready: false })).toBeUndefined();
    expect(toggled(["x"], "a", { takesApps: false, ready: true })).toBeUndefined();
    expect(toggled(["x"], "a", { takesApps: true, ready: true })).toEqual(["a", "x"]);
    expect(toggled(["a", "x"], "a", { takesApps: true, ready: true })).toEqual(["x"]);
  });

  test("a toggle that changes nothing is not sent", () => {
    const many = Array.from({ length: MAX_SAVED_SKILLS }, (_, i) => `s${i}`);
    expect(toggled(many, "new", { takesApps: true, ready: true })).toBeUndefined();
  });

  test("unsave takes one out and leaves the order", () => {
    expect(unsave(["c", "b", "a"], "b")).toEqual(["c", "a"]);
    expect(unsave(["c"], "x")).toEqual(["c"]);
  });
});

describe("what a skill needs", () => {
  test("a skill that needs the calendar or Remote waits until the build can connect it", () => {
    const all = [skill("inbox", ["mail"]), skill("trip", ["calendar"]), skill("stand", ["remote"]), skill("price", [])];
    expect(offered(all, { calendar: false, remote: false }).map((s) => s.id)).toEqual(["inbox", "price"]);
    expect(offered(all, { calendar: true, remote: true }).map((s) => s.id)).toEqual(["inbox", "trip", "stand", "price"]);
  });

  test("each need is a plain line, and a connector is named by its id", () => {
    expect(needsLines(skill("x", ["mail", "app:notion"]))).toEqual(["Your email connected", "Notion connected"]);
  });
});

describe("the skills your routines keep (rule 841)", () => {
  const hash = (name: string) => ({ name, hash: "b".repeat(64) });
  const routines = [
    { title: "Friday dinner with Nora", skills: [hash("book-a-table")] },
    { title: undefined, skills: [hash("book-a-table"), hash("watch-a-price")] },
    { title: "Inbox", skills: undefined },
  ];

  test("each skill names the routines that keep it, and a routine your Sylo has not named is a routine", () => {
    const kept = keptByRoutines(routines, HUB_LINES.yourSkillsUnnamed);
    expect(kept.get("book-a-table")).toEqual(["Friday dinner with Nora", "a routine"]);
    expect(kept.get("watch-a-price")).toEqual(["a routine"]);
    expect([...kept.keys()]).toEqual(["book-a-table", "watch-a-price"]);
  });

  test("two routines your Sylo has not named count as one", () => {
    const kept = keptByRoutines([{ skills: [{ name: "watch-a-price" }] }, { skills: [{ name: "watch-a-price" }] }], "a routine");
    expect(kept.get("watch-a-price")).toEqual(["a routine"]);
  });

  test("Your skills lists what was saved, then what only a routine keeps, none twice", () => {
    const kept = keptByRoutines(routines, "a routine");
    expect(yourSkillIds(["watch-a-price", "find-events"], kept)).toEqual(["watch-a-price", "find-events", "book-a-table"]);
    expect(yourSkillIds([], new Map())).toEqual([]);
  });

  test("its lines say how many are installed and how many routines use, and by whom", () => {
    expect(HUB_LINES.yourSkillsCount(2, 3)).toBe("2 installed, 3 used by routines");
    expect(HUB_LINES.yourSkillsCount(0, 3)).toBe("3 used by routines");
    expect(HUB_LINES.yourSkillsCount(2)).toBe("2 installed");
    expect(HUB_LINES.yourSkillsUsedBy(["Friday dinner"])).toBe("Used by Friday dinner");
    expect(HUB_LINES.yourSkillsUsedBy(["A", "B"])).toBe("Used by A and B");
    expect(HUB_LINES.yourSkillsUsedBy(["A", "B", "C"])).toBe("Used by A and 2 more");
  });
});
