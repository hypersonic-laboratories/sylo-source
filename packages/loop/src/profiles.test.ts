import { describe, expect, test } from "vitest";
import type { GeneralNote } from "./general-memory.ts";
import { PRELOAD_CLOSING, PROFILE_LINES, renderPreload, renderProfile } from "./profiles.ts";

const TODAY = "2026-11-13";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
let nextId = 1;
const note = (text: string, extra: Partial<GeneralNote> = {}): GeneralNote => ({ id: nextId++, at: NOW - 86_400_000, by: "you", text, ...extra });
const input = (notes: readonly GeneralNote[]) => ({ notes, leaveOut: [] as string[] });

describe("a domain's profile", () => {
  const notes = [
    note("Always an aisle seat.", { topic: "Flights", claim: "preference" }),
    note("Window seat for the May trip only.", { topic: "Travel", claim: "preference" }),
    note("Dislikes cilantro.", { topic: "Food", claim: "preference", by: "sylo", source: { app: "chat", by: "person" } }),
    note("Old airline: Delta.", { topic: "Travel", claim: "preference", replacedBy: 99, faded: true }),
    note("Takes a pill at nine.", { topic: "Health" }),
  ];

  test("lists durable lines first, then each occasion under Only for, and marks an observed line", () => {
    const travel = renderProfile(input(notes), "travel", false, TODAY);
    expect(travel.split("\n")[1]).toContain("Always an aisle seat.");
    expect(travel).toContain("Only for: the May trip");
    expect(travel.indexOf("Only for:")).toBeGreaterThan(travel.indexOf("aisle"));
    expect(travel).not.toContain("Delta");
    expect(renderProfile(input(notes), "food", false, TODAY)).toContain("(observed,");
  });

  test("shows what a newer note replaced only with the history flag", () => {
    const withHistory = renderProfile(
      input([
        note("Old airline: Delta.", { topic: "Travel", claim: "preference", replacedBy: 99, faded: true }),
        note("Now Lufthansa.", { topic: "Travel", claim: "preference" }),
      ]),
      "travel",
      true,
      TODAY,
    );
    expect(withHistory).toContain("no longer current since");
    expect(withHistory).toContain("Delta");
  });

  test("never shows a sensitive domain", () => {
    expect(renderProfile(input(notes), "health", false, TODAY)).toBe("Health notes are never shown here.");
  });

  test("caps its lines", () => {
    const many = Array.from({ length: PROFILE_LINES + 20 }, (_, at) => note(`Likes thing number ${at}.`, { topic: "Home", claim: "preference" }));
    const text = renderProfile(input(many), "home", false, TODAY);
    expect(text.split("\n")).toHaveLength(PROFILE_LINES + 1);
    expect(text).toContain("more lines");
  });
});

describe("a person's or group's page", () => {
  const mia = { name: "Mia", kind: "person" as const };
  const rui = { name: "Rui", kind: "person" as const };
  const family = { name: "Family", kind: "org" as const };
  const notes = [
    note("Mia lives in Porto.", { about: [mia] }),
    note("Mia and Rui have a daughter, Ana.", { about: [mia, rui] }),
    note("Rui is allergic to nothing but dislikes olives.", { about: [rui] }),
    note("The family has a Sunday lunch.", { about: [family] }),
    note("Mia keeps a private diary.", { about: [family, mia] }),
  ];

  test("holds every live note about a person, attributing a shared one by name", () => {
    const page = renderProfile(input(notes), "Mia", false, TODAY);
    expect(page).toContain("Mia (person)");
    expect(page).toContain("Mia lives in Porto.");
    expect(page).toMatch(/daughter, Ana\. \(with Rui\)/u);
    expect(page).not.toContain("olives");
  });

  test("never copies one member's private notes into the group's page", () => {
    const page = renderProfile(input(notes), "Family", false, TODAY);
    expect(page).toContain("Sunday lunch");
    expect(page).not.toContain("diary");
  });

  test("reads a first name alone when one subject has it, and says what exists for a name it does not know", () => {
    expect(renderProfile(input(notes), "rui", false, TODAY)).toContain("Rui (person)");
    expect(renderProfile(input(notes), "Zed", false, TODAY)).toMatch(/^Nothing kept as "Zed"\. Domains:/u);
  });
});

describe("a guide's pre-load", () => {
  const notes = [note("Always an aisle seat.", { topic: "Travel", claim: "preference" }), note("Vegetarian.", { topic: "Food", claim: "preference" })];

  test("attaches each declared domain, ends with the naming line, and names what does not fit", () => {
    const loaded = renderPreload(input(notes), ["Travel", "Food"], TODAY, 1600);
    expect(loaded?.shown).toEqual(["Travel", "Food"]);
    expect(loaded?.text.endsWith(PRELOAD_CLOSING)).toBe(true);
    const tight = renderPreload(input(notes), ["Travel", "Food"], TODAY, 60);
    expect(tight === undefined || tight.text.includes("sylo note profile")).toBe(true);
  });

  test("says nothing when the domains hold nothing", () => {
    expect(renderPreload(input([]), ["Travel"], TODAY, 1600)).toBeUndefined();
  });
});

describe("history under --history", () => {
  const mia = { name: "Mia", kind: "person" as const };
  const replaced = { replacedBy: 99 };

  test("a person's history leaves out a replaced note that is sensitive, left out, outside-sourced, or an event", () => {
    const notes = [
      note("Mia lives in Porto.", { about: [mia] }),
      note("Mia lives in Lisbon.", { about: [mia], ...replaced }),
      note("Mia is on a blood pressure pill.", { about: [mia], sensitive: true, ...replaced }),
      note("Mia loves her yoga retreat.", { about: [mia], ...replaced }),
      note("Mia booked a flight to Rome.", { about: [mia], by: "sylo", outside: true, source: { app: "tasks", by: "sylo", run: "r1" }, ...replaced }),
      note("Mia had dinner in Faro.", { about: [mia], claim: "event", ...replaced }),
    ];
    const page = renderProfile({ notes, leaveOut: ["yoga"] }, "mia", true, TODAY);
    expect(page).toContain("no longer current since");
    expect(page).toContain("Lisbon");
    for (const hidden of ["blood pressure", "yoga", "Rome", "Faro"]) {
      expect(page).not.toContain(hidden);
    }
  });

  test("a domain's history applies the same gate", () => {
    const notes = [
      note("Old airline: Delta.", { topic: "Travel", claim: "preference", ...replaced }),
      note("Old seat: yoga mat row.", { topic: "Travel", claim: "preference", ...replaced }),
      note("Had a layover in Faro.", { topic: "Travel", claim: "event", ...replaced }),
    ];
    const page = renderProfile({ notes, leaveOut: ["yoga"] }, "travel", true, TODAY);
    expect(page).toContain("Delta");
    expect(page).not.toContain("yoga");
    expect(page).not.toContain("Faro");
  });
});
