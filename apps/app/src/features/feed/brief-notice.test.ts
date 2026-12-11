import { describe, expect, it } from "vitest";

import { briefChange, NOTICE_CLIP, noticeAfter, noticeBottom, noticeWords } from "./brief-notice";

describe("the note under a change of the feed's brief", () => {
  it("tells a change the person did not type, with the words it replaced", () => {
    expect(briefChange({ seen: "Football", own: undefined }, "More Formula 1, less crypto")).toEqual({
      words: "Your feed now covers: More Formula 1, less crypto",
      before: "Football",
    });
  });

  it("says nothing for the first brief the app hears, for the same words, or for words typed on this device", () => {
    expect(briefChange({ seen: undefined, own: undefined }, "Football")).toBeNull();
    expect(briefChange({ seen: "Football", own: undefined }, undefined)).toBeNull();
    expect(briefChange({ seen: "Football", own: undefined }, "Football")).toBeNull();
    expect(briefChange({ seen: "Football", own: undefined }, " Football \n")).toBeNull();
    expect(briefChange({ seen: "Football", own: "More trains" }, "More  trains")).toBeNull();
  });

  it("tells a change to words other than the ones typed here, such as one made after them", () => {
    expect(briefChange({ seen: "More trains", own: "More trains" }, "Only crypto")).toMatchObject({ before: "More trains" });
  });

  it("clips a long brief to a line or two, never inside a picture, with no dash", () => {
    const words = noticeWords(`${"🚆".repeat(NOTICE_CLIP + 20)}`);
    expect([...words]).toHaveLength([..."Your feed now covers: "].length + NOTICE_CLIP + 1);
    expect(words.endsWith("…")).toBe(true);
    expect(noticeWords("a\n\nb")).toBe("Your feed now covers: a b");
    expect(words).not.toMatch(/[–—]/u);
  });
});

describe("the note while a change is still showing", () => {
  const own = undefined;

  it("keeps the first brief when a second change comes: A to B to C, and Undo gives A", () => {
    const first = noticeAfter(null, { seen: "A brief", own }, "B brief");
    expect(first).toMatchObject({ before: "A brief" });
    const second = noticeAfter(first, { seen: "B brief", own }, "C brief");
    expect(second).toEqual({ words: noticeWords("C brief"), before: "A brief" });
    // and a third, still showing
    expect(noticeAfter(second, { seen: "C brief", own }, "D brief")).toMatchObject({ before: "A brief", words: noticeWords("D brief") });
  });

  it("starts again from the current brief once the note has gone", () => {
    const first = noticeAfter(null, { seen: "A brief", own }, "B brief");
    expect(first?.before).toBe("A brief");
    // the note went (null), then a change: its Undo goes to what the brief was then, B
    expect(noticeAfter(null, { seen: "B brief", own }, "C brief")).toMatchObject({ before: "B brief" });
  });

  it("takes the note away when the changes end where they began, as there is nothing to undo", () => {
    const first = noticeAfter(null, { seen: "A brief", own }, "B brief");
    expect(noticeAfter(first, { seen: "B brief", own }, "A  brief")).toBeNull();
  });

  it("takes the note away when the person types their own brief here, as its Undo would undo their words", () => {
    const first = noticeAfter(null, { seen: "A brief", own }, "B brief");
    expect(noticeAfter(first, { seen: "B brief", own: "Mine" }, "Mine")).toBeNull();
  });

  it("leaves the note as it is for the same brief, a brief not yet heard, or the first one", () => {
    const first = noticeAfter(null, { seen: "A brief", own }, "B brief");
    expect(noticeAfter(first, { seen: "B brief", own }, "B brief")).toBe(first);
    expect(noticeAfter(first, { seen: "B brief", own }, undefined)).toBe(first);
    expect(noticeAfter(first, { seen: undefined, own }, "B brief")).toBe(first);
    expect(noticeAfter(null, { seen: undefined, own }, "A brief")).toBeNull();
  });
});

describe("where the note sits", () => {
  it("clears the tab bar and the composer, and the keyboard when it is up", () => {
    expect(noticeBottom(0, 0)).toBe(112);
    expect(noticeBottom(34, 0)).toBe(130);
    // the keyboard covers the bottom inset, so its height stands for it
    expect(noticeBottom(34, 300)).toBe(396);
  });
});
