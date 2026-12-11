import { describe, expect, test } from "vitest";

import type { SoulEntry } from "./catalogue";
import { sha256Hex } from "./hash";
import { type EditHere, isSoulText, soulEndedByEditHere, soulFits, soulFor, soulWasEdited, textAfterGoingBack } from "./soul-use";

const entry = (id: string, body: string): SoulEntry => ({
  id,
  kind: "soul",
  version: 1,
  title: id,
  subtitle: "s",
  description: "d",
  reviewed: "2026-10-23",
  rank: 1,
  picture: "data:image/webp;base64,",
  pictureHash: "p".repeat(64),
  source: "https://example.com",
  tone: "Warm",
  sample: [],
  body,
  hash: sha256Hex(new TextEncoder().encode(body)),
});
const coach = entry("coach", "Be warm.");
const friend = entry("old-friend", "Be easy.");

describe("Use on a soul (rule 840)", () => {
  test("a person on the default has no before", () => {
    expect(soulFor(coach, { text: "default text", edited: false, soul: undefined })).toEqual({ entry: "coach", hash: coach.hash });
  });

  test("a text changed after the soul was recorded is the person's own, and is the one kept", () => {
    const soul = { entry: "coach", hash: coach.hash, before: "older mine" };
    expect(soulFor(friend, { text: "mine, changed", edited: true, soul })).toEqual({ entry: "old-friend", hash: friend.hash, before: "mine, changed" });
  });

  test("a person's own text is kept as before", () => {
    expect(soulFor(coach, { text: "mine", edited: true, soul: undefined })).toEqual({ entry: "coach", hash: coach.hash, before: "mine" });
  });

  test("going from one soul to another keeps the first before, never the soul being left", () => {
    const first = soulFor(coach, { text: "mine", edited: true, soul: undefined });
    expect(soulFor(friend, { text: coach.body, edited: true, soul: first })).toEqual({ entry: "old-friend", hash: friend.hash, before: "mine" });
    const fromDefault = soulFor(coach, { text: "default text", edited: false, soul: undefined });
    expect(soulFor(friend, { text: coach.body, edited: true, soul: fromDefault })).toEqual({ entry: "old-friend", hash: friend.hash });
  });

  test("going back returns the before text, or the default", () => {
    expect(textAfterGoingBack({ entry: "coach", hash: coach.hash, before: "mine" })).toBe("mine");
    expect(textAfterGoingBack({ entry: "coach", hash: coach.hash })).toBeNull();
  });

  test("an edited personality ends the soul, and one still the soul's body does not", () => {
    const soul = { entry: "coach", hash: coach.hash };
    expect(soulWasEdited(soul, [coach, friend], coach.body)).toBe(false);
    expect(soulWasEdited(soul, [coach, friend], `${coach.body} Also be brief.`)).toBe(true);
    expect(soulWasEdited(soul, [friend], "anything")).toBe(true);
  });

  test("an edit is known from the record's own hash, even when the Hub no longer lists that soul", () => {
    const soul = { entry: "coach", hash: coach.hash };
    expect(isSoulText(soul, coach.body)).toBe(true);
    expect(soulWasEdited(soul, [], coach.body)).toBe(false);
    expect(soulWasEdited(soul, [], "mine")).toBe(true);
  });

  test("another soul's body is not an edit: a second device's Use arrives as the text first and the soul after", () => {
    expect(soulWasEdited({ entry: "coach", hash: coach.hash }, [coach, friend], friend.body)).toBe(false);
  });

  test("a before longer than a personality is not sent", () => {
    expect(soulFits({ entry: "coach", hash: coach.hash, before: "x".repeat(800) })).toBe(true);
    expect(soulFits({ entry: "coach", hash: coach.hash, before: "x".repeat(801) })).toBe(false);
    expect(soulFits({ entry: "coach", hash: coach.hash })).toBe(true);
  });

  test("a before the frame's schema refuses is not sent either, whatever its length", () => {
    expect(soulFits({ entry: "coach", hash: coach.hash, before: "  padded  " })).toBe(false);
    expect(soulFits({ entry: "coach", hash: coach.hash, before: "bell\u0007" })).toBe(false);
    expect(soulFits({ entry: "coach", hash: coach.hash, before: "" })).toBe(false);
  });
});

describe("the automatic end of a soul after an edit here", () => {
  const soul = { entry: "coach", hash: coach.hash };
  const edit: EditHere = {
    soul,
    souls: [coach, friend],
    text: "Be warm, and brief.",
    defaultText: "default text",
    savedHere: "Be warm, and brief.",
    isCompanion: false,
  };

  test("the person's own edit of a soul this device lists ends it", () => {
    expect(soulEndedByEditHere(edit)).toBe(true);
    expect(soulEndedByEditHere({ ...edit, text: "default text", savedHere: null })).toBe(true);
  });

  test("never in a browser, whose change the record would refuse", () => {
    expect(soulEndedByEditHere({ ...edit, isCompanion: true })).toBe(false);
  });

  test("not for a soul this device's Hub does not list, as a newer build's soul arrives with its text first", () => {
    expect(soulEndedByEditHere({ ...edit, souls: [friend] })).toBe(false);
    expect(
      soulEndedByEditHere({ ...edit, soul: { entry: "newer", hash: sha256Hex(new TextEncoder().encode("Newer.")) }, text: "Newer.", savedHere: undefined }),
    ).toBe(false);
  });

  test("not for a text this device did not save, however slow the record is", () => {
    expect(soulEndedByEditHere({ ...edit, savedHere: undefined })).toBe(false);
    expect(soulEndedByEditHere({ ...edit, savedHere: "something earlier" })).toBe(false);
    expect(soulEndedByEditHere({ ...edit, savedHere: null })).toBe(false);
  });

  test("not when what was saved here is the soul's own body, as Use saves it", () => {
    expect(soulEndedByEditHere({ ...edit, text: coach.body, savedHere: coach.body })).toBe(false);
  });
});
