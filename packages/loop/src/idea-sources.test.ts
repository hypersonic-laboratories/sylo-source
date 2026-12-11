// What the Ideas' daily call may read of the person's life.
import { describe, expect, it } from "vitest";
import { ago, chatSources, factSources, listSources, taskRef, todoRef } from "./idea-sources.ts";

const NOW = Date.UTC(2026, 9, 1, 7, 0);
const DAY = 86_400_000;
const note = (id: number, text: string, over: Record<string, unknown> = {}) => ({ id, at: NOW - DAY, by: "you" as const, text, ...over });

describe("factSources", () => {
  it("shows only non-sensitive, unarchived facts the person wrote, most important first", () => {
    const out = factSources(
      [
        note(1, "Kunwar is waiting on the offsite budget figures", { importance: 0.4 }),
        note(2, "Blood test came back normal", { sensitive: true }),
        note(3, "Saving for a deposit in 2027", { importance: 0.9 }),
        note(4, "Old and archived plan for a trip", { faded: true }),
        note(5, "Written by the Sylo from the web", { by: "sylo" as const }),
      ],
      [],
    );
    expect(out.map((each) => each.id)).toEqual(["n3", "n1"]);
  });

  it("leaves out a left-out topic", () => {
    expect(factSources([note(1, "Saving for a house deposit in 2027")], ["house"])).toEqual([]);
  });
});

describe("chatSources", () => {
  it("keeps the person's lines of the last week, newest first, named by the message's seq", () => {
    const out = chatSources(
      [
        { text: "I keep forgetting to call the dentist about my crown", at: NOW - 1000, seq: 7 },
        { text: "I wanted to look into a standing desk for the spare room", at: NOW - 2000, seq: 6 },
        { text: "I booked a trip to the coast for two weeks back then", at: NOW - 10 * DAY, seq: 2 },
        { text: "ok", at: NOW - 500, seq: 8 },
      ],
      [],
      NOW,
    );
    expect(out.map((each) => each.id)).toEqual(["c7", "c6"]);
  });
});

describe("listSources", () => {
  it("names a to-do by a hash of its title and a task by its run, each stable", () => {
    const out = listSources({ todos: ["Order the party cake"], tasks: [{ id: "run-1", title: "Compare laptop prices" }] }, []);
    expect(out.map((each) => each.id)).toEqual([todoRef("Order the party cake"), taskRef("run-1")]);
    expect(todoRef("Order the party cake")).toBe(todoRef(" Order the party cake "));
  });
});

describe("ago", () => {
  it("says how long ago in the words a person uses", () => {
    expect([0, 1, 3, 21].map((days) => ago(NOW - days * DAY, NOW))).toEqual(["today", "yesterday", "3 days ago", "3 weeks ago"]);
  });
});
