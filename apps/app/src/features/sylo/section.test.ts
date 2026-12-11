// Your Sylo opens on a section the build has: the store cut has no Journal, and the web's panel starts on it.
import { expect, test } from "vitest";

import { sectionAlias, sectionShown, TABS } from "./section";

type Id = "journal" | "achievements" | "routines";

test("a section the build has is shown as asked", () => {
  expect(sectionShown<Id>("achievements", ["journal", "achievements"])).toBe("achievements");
  expect(sectionShown<Id>("journal", ["journal", "achievements"])).toBe("journal");
});

test("one it doesn't have gives way to the first it does: Achievements in the store cut, where the panel would open on the Journal", () => {
  expect(sectionShown<Id>("journal", ["achievements"])).toBe("achievements");
  expect(sectionShown<Id>("journal", ["achievements", "routines"])).toBe("achievements");
});

test("a build with no sections keeps what was asked: nothing is drawn for it", () => {
  expect(sectionShown<Id>("journal", [])).toBe("journal");
});

test("the old ids land on the section that took their place", () => {
  expect(sectionAlias("stickers")).toBe("achievements");
  expect(sectionAlias("browser")).toBe("computer");
  expect(sectionAlias("approvals")).toBe("journal");
  expect(sectionAlias("ways")).toBe("journal");
});

test("the four ids stand for themselves, and anything else names no section, Routines now in Tasks among it", () => {
  for (const id of ["journal", "achievements", "computer", "customize"]) expect(sectionAlias(id)).toBe(id);
  expect(sectionAlias("routines")).toBeUndefined();
  expect(sectionAlias("nope")).toBeUndefined();
  expect(sectionAlias(undefined)).toBeUndefined();
  expect(sectionAlias("")).toBeUndefined();
  // a prototype key is not a section
  expect(sectionAlias("constructor")).toBeUndefined();
});

test("the pill has the four tabs in order, each spoken by its name", () => {
  expect(TABS.map((t) => t.id)).toEqual(["journal", "achievements", "computer", "customize"]);
  expect(TABS.map((t) => t.label)).toEqual(["Journal", "Achievements", "Computers", "Customize"]);
});
