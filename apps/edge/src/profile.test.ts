// A device's profile on the one held: what the person would like to be called set, taken away, or left as it was (client protocol, rules
// 234 to 237), and what the prompt carries of it.

import { defaultPersonality } from "@sylo/loop/personality";
import { pageTitleFor, SYLO_PAGE_ADDRESS } from "@sylo/mepedia/seed";
import { describe, expect, it } from "vitest";
import { changedParts, changeOf, personSettings, profileAfter, syloLookOf, syloNameOf } from "./profile.ts";

const held = { name: "Pip", character: "hedgehog", personName: "Hamed", at: 1 };

describe("a device's profile", () => {
  it("sets what the person would like to be called, or takes it away with null", () => {
    expect(profileAfter(undefined, changeOf({ type: "profile", name: "Pip", character: "hedgehog", personName: "Hamed" }, 2))).toEqual({ ...held, at: 2 });
    expect(profileAfter(held, changeOf({ type: "profile", name: "Pip", character: "hedgehog", personName: "Ham" }, 3))).toEqual({
      ...held,
      personName: "Ham",
      at: 3,
    });
    expect(profileAfter(held, changeOf({ type: "profile", name: "Pip", character: "hedgehog", personName: null }, 4))).toEqual({
      name: "Pip",
      character: "hedgehog",
      at: 4,
    });
  });

  it("keeps the details and the people they book for, which a profile from a device never carries", () => {
    const people = [{ id: "p-miaaaaaaaa", name: "Mia", at: 1 }];
    const details = [{ id: "d-aaaaaaaaaa", type: "email" as const, value: "mia@example.com", for: "p-miaaaaaaaa", at: 1 }];
    expect(profileAfter({ ...held, details, people }, changeOf({ type: "profile", name: "Wren", character: "fox" }, 6))).toEqual({
      name: "Wren",
      character: "fox",
      personName: "Hamed",
      details,
      people,
      at: 6,
    });
  });

  it("leaves it as held when the device says nothing of it, as an older one can't", () => {
    expect(profileAfter(held, changeOf({ type: "profile", name: "Wren", character: "fox" }, 5))).toEqual({
      name: "Wren",
      character: "fox",
      personName: "Hamed",
      at: 5,
    });
    expect(profileAfter(undefined, changeOf({ type: "profile", name: "Wren", character: "fox" }, 5))).toEqual({ name: "Wren", character: "fox", at: 5 });
  });

  it("gives the prompt the name to call them by, and nothing before they said", () => {
    expect(personSettings(held)).toEqual({ name: "Hamed" });
    expect(personSettings({ name: "Pip", character: "hedgehog", at: 1 })).toBeUndefined();
    expect(personSettings(undefined)).toBeUndefined();
  });

  it("gives the prompt the zone a device reported, with or without a name", () => {
    expect(personSettings(held, "Europe/Lisbon")).toEqual({ name: "Hamed", timeZone: "Europe/Lisbon" });
    expect(personSettings(undefined, "Europe/Lisbon")).toEqual({ timeZone: "Europe/Lisbon" });
    expect(personSettings({ name: "Pip", character: "hedgehog", at: 1 }, "Asia/Tokyo")).toEqual({ timeZone: "Asia/Tokyo" });
  });

  it("sets the person's custom words whole, leaves them when the device says nothing, and drops them for an empty list", () => {
    const words = [{ word: "Sylo", heard: ["silo"] }];
    const set = profileAfter(held, changeOf({ type: "profile", name: "Pip", character: "hedgehog", words }, 6));
    expect(set).toEqual({ ...held, words, at: 6 });
    expect(profileAfter(set, changeOf({ type: "profile", name: "Pip", character: "hedgehog" }, 7))).toEqual({ ...held, words, at: 7 });
    expect(profileAfter(set, changeOf({ type: "profile", name: "Pip", character: "hedgehog", words: [{ word: "Chunky" }] }, 8)).words).toEqual([
      { word: "Chunky" },
    ]);
    expect(profileAfter(set, changeOf({ type: "profile", name: "Pip", character: "hedgehog", words: [] }, 9))).toEqual({ ...held, at: 9 });
  });

  it("sets the personality, leaves it when the device says nothing of it, and returns it to the default with null (rule 615)", () => {
    const set = profileAfter(held, changeOf({ type: "profile", name: "Pip", character: "hedgehog", personality: "Very terse." }, 10));
    expect(set).toEqual({ ...held, personality: "Very terse.", at: 10 });
    expect(profileAfter(set, changeOf({ type: "profile", name: "Wren", character: "fox" }, 11))).toEqual({
      ...held,
      name: "Wren",
      character: "fox",
      personality: "Very terse.",
      at: 11,
    });
    expect(profileAfter(set, changeOf({ type: "profile", name: "Pip", character: "hedgehog", personality: "Playful." }, 12)).personality).toBe("Playful.");
    expect(profileAfter(set, changeOf({ type: "profile", name: "Pip", character: "hedgehog", personality: null }, 13))).toEqual({ ...held, at: 13 });
  });

  it("takes the default said again as no personality of the person's own", () => {
    const set = profileAfter(held, changeOf({ type: "profile", name: "Pip", character: "hedgehog", personality: "Very terse." }, 14));
    expect(profileAfter(set, changeOf({ type: "profile", name: "Pip", character: "hedgehog", personality: defaultPersonality() }, 15))).toEqual({
      ...held,
      at: 15,
    });
  });
});

describe("which parts of the profile a change moved, as the log says them", () => {
  it("names the part that moved and no name", () => {
    expect(changedParts(held, { ...held, at: 2 })).toEqual({ named: false, person: false, look: false });
    expect(changedParts(held, { ...held, personName: "Dana", at: 2 })).toEqual({ named: false, person: true, look: false });
    expect(changedParts(held, { name: "Wren", character: "fox", at: 2 })).toEqual({ named: true, person: true, look: true });
    expect(changedParts(undefined, held)).toEqual({ named: true, person: true, look: true });
    expect(JSON.stringify(changedParts(held, { ...held, personName: "Dana", at: 2 }))).not.toMatch(/Dana|Hamed|Pip/u);
  });
});

describe("your Sylo's name as readers take it", () => {
  it("is absent for the profile a name said in chat makes, so Mepedia's Sylo page keeps its own title and no reader sees an empty name", () => {
    const fromChat = profileAfter(undefined, { name: "", character: "", personName: "Mira", at: 1 });
    expect(fromChat.personName).toBe("Mira");
    expect(syloNameOf(fromChat)).toBeUndefined();
    expect(pageTitleFor({ address: SYLO_PAGE_ADDRESS, title: "Sylo" }, { person: "Mira" })).toBe("Sylo");
    expect(syloNameOf({ ...fromChat, name: "Juno" })).toBe("Juno");
  });
});

describe("the creature your Sylo is", () => {
  it("is the one the person chose, in words, and none for a bot or a look this edge doesn't know", () => {
    expect(syloLookOf({ character: "fox" })).toBe("a fox");
    expect(syloLookOf({ character: "owl" })).toBe("an owl");
    expect(syloLookOf({ character: "hedgehog" })).toBe("a hedgehog");
    expect(syloLookOf({ character: "orb" })).toBeUndefined();
    expect(syloLookOf({ character: "toString" })).toBeUndefined();
    expect(syloLookOf(undefined)).toBeUndefined();
  });
});
