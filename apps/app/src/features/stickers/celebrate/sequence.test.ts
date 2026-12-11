import { describe, expect, it } from "vitest";

import { pretendBook } from "../pretend";
import { cardProgress, cardWords, firstTitle, SEQUENCE, spokenWith } from "./sequence";

const at = 1;

describe("the celebration's words", () => {
  it("titles a sticker with its name, and says how it was earned in one line", () => {
    expect(cardWords({ kind: "one", sticker: { id: "hello-connected", at }, first: false, kept: [] })).toEqual({
      title: "Plugged in",
      line: "You connected your first account.",
      about: null,
      more: null,
      announcement: "New sticker: Plugged in. You connected your first account.",
    });
  });

  it("says the very first is the first, with the sticker's name in the line, then what stickers are and where the rest are", () => {
    const words = cardWords({ kind: "one", sticker: { id: "hello-connected", at }, first: true, kept: [] });
    expect(words.title).toBe(firstTitle());
    expect(firstTitle()).toBe("Your first sticker!");
    expect(words.line).toBe("Plugged in. You connected your first account.");
    // a keepsake: a sticker unlocks nothing, and the book is in Your Sylo
    expect(words.about).toBe("Stickers are keepsakes of what we do together. See them all in Your Sylo.");
    expect(words.announcement).toBe(
      "Your first sticker! New sticker: Plugged in. You connected your first account. Stickers are keepsakes of what we do together. See them all in Your Sylo.",
    );
  });

  it("says what stickers are on the first card alone", () => {
    expect(cardWords({ kind: "one", sticker: { id: "hello-connected", at }, first: false, kept: [] }).about).toBeNull();
    expect(cardWords({ kind: "fan", sticker: { id: "mem-page-one", at }, rest: [{ id: "b", at }], first: true }).about).not.toBeNull();
    expect(cardWords({ kind: "summary", stickers: [{ id: "a", at }] }).about).toBeNull();
  });

  it("counts the rest on a fan", () => {
    const rest = ["b", "c", "d", "e"].map((id) => ({ id, at }));
    const words = cardWords({ kind: "fan", sticker: { id: "mem-page-one", at }, rest, first: false });
    expect(words).toMatchObject({ title: "Page one", more: "+4 more" });
    expect(words.announcement).toBe("New sticker: Page one. Your Mepedia got its first page. And 4 more.");
  });

  it("sums up quiet stickers in the title alone", () => {
    const stickers = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id, at, quiet: true }));
    expect(cardWords({ kind: "summary", stickers })).toEqual({
      title: "You've already earned 7 stickers.",
      line: "",
      about: null,
      more: null,
      announcement: "You've already earned 7 stickers.",
    });
    expect(cardWords({ kind: "summary", stickers: stickers.slice(0, 1) }).title).toBe("You've already earned a sticker.");
  });

  it("names a sticker this build doesn't know, and says to update", () => {
    expect(cardWords({ kind: "one", sticker: { id: "from-a-newer", at }, first: false, kept: [] })).toMatchObject({
      title: "A newer sticker",
      line: "Update the app to see this one.",
    });
    expect(cardWords({ kind: "one", sticker: { id: "from-a-newer", at }, first: true, kept: [] }).line).toBe(
      "A newer sticker. Update the app to see this one.",
    );
  });

  it("never doubles a name's own stop", () => {
    expect(cardWords({ kind: "one", sticker: { id: "day-sent", at }, first: false, kept: [] }).announcement).toBe(
      "New sticker: Sent! I sent your first email.",
    );
  });
});

describe("the celebration's timeline", () => {
  it("keeps the design's beats in order, in about two seconds", () => {
    expect(SEQUENCE.peelAt).toBeLessThan(SEQUENCE.peakAt);
    expect(SEQUENCE.settleAt).toBe(SEQUENCE.peakAt);
    expect(SEQUENCE.wordsAt).toBeGreaterThan(SEQUENCE.peakAt);
    expect(SEQUENCE.endAt).toBe(SEQUENCE.peakAt + SEQUENCE.confettiMs);
    expect(SEQUENCE.endAt).toBeLessThanOrEqual(2000);
  });
});

describe("the progress under the words", () => {
  const book = pretendBook("some", new Date(2026, 9, 14, 12).getTime(), () => true).book;
  const has = { connectors: true, autonomy: true, wallet: true, computerUse: true };

  it("fills as the words land, before the card has finished playing", () => {
    expect(SEQUENCE.progressAt).toBeGreaterThanOrEqual(SEQUENCE.wordsAt);
    expect(SEQUENCE.progressAt).toBeLessThan(SEQUENCE.endAt);
  });

  it("one sticker: its pack and the total, said after the card's words", () => {
    const show = { kind: "one", sticker: { id: "day-routine", at }, first: false, kept: [] } as const;
    const progress = cardProgress(show, book, has);
    expect(progress?.pack?.pack).toBe("everyday");
    const words = cardWords(show);
    expect(spokenWith(words, progress)).toBe(`${words.announcement} ${progress?.pack?.line}. ${progress?.total.line}.`);
  });

  it("the fan and the summary: the total alone, counting every sticker the card keeps", () => {
    const fan = cardProgress({ kind: "fan", sticker: { id: "day-routine", at }, rest: [{ id: "day-done", at }], first: false }, book, has);
    expect(fan?.pack).toBeUndefined();
    expect(fan && fan.total.to - fan.total.from).toBe(2);
    const summary = cardProgress({ kind: "summary", stickers: [{ id: "hello-imported", at, quiet: true }] }, book, has);
    expect(summary?.pack).toBeUndefined();
  });

  it("no book yet: the card's words alone", () => {
    const words = cardWords({ kind: "one", sticker: { id: "link-mac", at }, first: false, kept: [] });
    expect(spokenWith(words, undefined)).toBe(words.announcement);
  });
});
