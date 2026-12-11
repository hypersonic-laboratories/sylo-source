// The one table of storage words (`storage-words.ts`): every code has words or says plainly it shows nothing, and no copy holds a dash or a word the product never says to a person.
// That no screen keeps words of its own for a full Drive is the grep guard in tools/src/storage-words-only-table.test.ts (N4 of the D7 spec).
import { describe, expect, it } from "vitest";
import {
  driveFullBody,
  driveFullTitle,
  driveNearlyFullBody,
  driveNearlyFullTitle,
  RATE_SHOWN_AFTER_S,
  type StorageCode,
  storageShort,
  storageWords,
} from "./storage-words.ts";

const CODES: readonly StorageCode[] = ["drive_full", "too_large", "not_found", "rate_limited", "unavailable"];

describe("storageWords", () => {
  it("words.table: every code has the words of the D7 spec, or shows nothing where the screen already says it", () => {
    expect(storageWords("drive_full")).toBe("Your Drive is full. Free up space or add storage.");
    expect(storageWords("drive_full", { app: "Price Watch" })).toBe("Price Watch has used all the room it may.");
    expect(storageWords("too_large", { limit: "10 MB" })).toBe("That file is too big to keep (10 MB at most).");
    expect(storageWords("too_large")).toBe("That file is too big to keep.");
    expect(storageWords("not_found")).toBeUndefined();
    expect(storageWords("unavailable", { away: true, place: "Wasabi" })).toBe("On Wasabi. Connect it to open.");
    expect(storageWords("unavailable")).toBe("Can’t reach your Drive right now.");
  });

  it("shows a wait only when it lasts past 30 seconds", () => {
    expect(storageWords("rate_limited")).toBeUndefined();
    expect(storageWords("rate_limited", { waitS: RATE_SHOWN_AFTER_S })).toBeUndefined();
    expect(storageWords("rate_limited", { waitS: RATE_SHOWN_AFTER_S + 1 })).toBe("Too many at once. Trying again shortly.");
  });

  it("says what to do about a full Drive by where its room comes from", () => {
    expect(driveFullBody()).toBe("Free up space or add storage.");
    expect(driveFullBody({ pod: true })).toBe("Free up space or give it more room.");
    expect(driveFullBody({ past: true })).toBe("Free up space or add Sparks.");
    expect(driveFullTitle()).toBe("Your Drive is full.");
    expect(`${driveNearlyFullTitle()} ${driveNearlyFullBody()}`).toBe("Your Drive is nearly full. Free up space so new files can be saved.");
  });

  it("holds no dash and none of the words the product never says to a person", () => {
    const all = [
      ...CODES.flatMap((code) => [
        storageWords(code, { app: "Price Watch", limit: "10 MB", place: "Wasabi", away: true, waitS: 60 }),
        storageWords(code),
        storageShort(code),
      ]),
      driveFullTitle(),
      driveNearlyFullTitle(),
      driveNearlyFullBody(),
      driveFullBody(),
      driveFullBody({ pod: true }),
      driveFullBody({ past: true }),
    ].filter((text): text is string => text !== undefined);
    expect(all.length).toBeGreaterThan(10);
    for (const text of all) {
      expect(text, text).not.toMatch(/[–—]/u);
      expect(text, text).not.toMatch(/\b(agent|assistant|bot|worker)s?\b/iu);
    }
  });
});
