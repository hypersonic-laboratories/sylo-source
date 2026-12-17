// What the People pages draw from the People object's read: who is still to be answered (Not them / OK), the empty list, the problems, a
// contact gone, how their keys stand, and a birthday carried from Personal info to the card.
import { describe, expect, it } from "vitest";
import type { PeopleContact } from "@/core/people/contact-store";
import type { PeopleView } from "@/core/people/people";
import { cardBirthday, codeShown, contactOf, detailBirthday, inReview, keysNotice, peoplePage } from "./people-model";

const NOW = 1_000_000_000_000;
const DAY = 86_400_000;
const person = (id: string, fields: Partial<PeopleContact> = {}): PeopleContact => ({
  id,
  account: `a-${id}`,
  name: id,
  creature: "fox",
  label: "friends",
  asked: { accepted: false, family: false, page: false },
  made: NOW,
  ...fields,
});
const ready = (fields: Partial<PeopleView & { state: "ready" }> = {}): PeopleView =>
  ({ state: "ready", place: "phone", canLink: true, canChange: true, contacts: [], invites: [], stopping: false, notices: [], ...fields }) as PeopleView;

describe("the People page", () => {
  it("is loading before the first read, and reads a problem as offline or unavailable", () => {
    expect(peoplePage(undefined, NOW)).toEqual({ kind: "loading" });
    expect(peoplePage({ state: "problem", code: "network" }, NOW)).toEqual({ kind: "problem", problem: "offline" });
    expect(peoplePage({ state: "problem", code: "no_device" }, NOW)).toEqual({ kind: "problem", problem: "unavailable" });
  });

  it("puts the inviter's new contacts up for review until answered or past Not them's window, on a phone alone", () => {
    const fresh = person("sam", { notThemUntil: NOW + DAY });
    const answered = person("kim", { notThemUntil: NOW + DAY, asked: { accepted: true, family: false, page: false } });
    const late = person("lee", { notThemUntil: NOW - 1 });
    const joined = person("jo");
    const page = peoplePage(ready({ contacts: [fresh, answered, late, joined] }), NOW);
    expect(page.kind === "ready" ? [page.review.map((c) => c.id), page.contacts.map((c) => c.id), page.empty] : []).toEqual([
      ["sam"],
      ["kim", "lee", "jo"],
      false,
    ]);
    expect(inReview(fresh, false, NOW)).toBe(false);
    expect(inReview(fresh, true, NOW + DAY)).toBe(true);
  });

  it("is empty with nobody linked and no invite open", () => {
    const page = peoplePage(ready(), NOW);
    expect(page.kind === "ready" && page.empty).toBe(true);
    const inviting = peoplePage(ready({ invites: [{ id: "i", made: NOW, expires: NOW + DAY }] }), NOW);
    expect(inviting.kind === "ready" && inviting.empty).toBe(false);
  });
});

describe("a contact", () => {
  it("is found by id, gone once the list no longer holds it, or loading", () => {
    expect(contactOf(undefined, "x")).toBe("loading");
    expect(contactOf(ready({ contacts: [person("sam")] }), "sam")).toMatchObject({ id: "sam" });
    expect(contactOf(ready({ contacts: [person("sam")] }), "kim")).toBe("gone");
    expect(contactOf({ state: "problem", code: "network" }, "sam")).toEqual({ problem: "offline" });
  });

  it("says moved or changed from the Sylo's list alone, and shows the code's digits from the code's read alone", () => {
    expect([keysNotice(undefined), keysNotice("ok"), keysNotice("ahead"), keysNotice("moved"), keysNotice("changed")]).toEqual([
      undefined,
      undefined,
      undefined,
      "moved",
      "changed",
    ]);
    expect(codeShown(undefined, "ok")).toEqual({ why: "loading" });
    expect(codeShown({ ok: true, text: "1 2" }, "ok")).toEqual({ text: "1 2" });
    // the person's own pin gone stale after their own lock-out: the contact is fine, the code just isn't ready (the pin keeper signs again)
    expect(codeShown({ ok: false, code: "no_pin" }, "ok")).toEqual({ why: "not_ready" });
    expect(codeShown({ ok: false, code: "no_pin" }, undefined)).toEqual({ why: "not_ready" });
    expect(codeShown({ ok: false, code: "no_pin" }, "moved")).toEqual({ why: "moved" });
    expect(codeShown({ ok: true, text: "1 2" }, "changed")).toEqual({ why: "changed" });
    expect(codeShown({ ok: false, code: "use_phone" }, undefined)).toEqual({ why: "none" });
  });
});

describe("a birthday", () => {
  it("goes from Personal info's form to a card's and back", () => {
    expect(cardBirthday("1990-03-14")).toBe("1990-03-14");
    expect(cardBirthday("--09-21")).toBe("09-21");
    expect(cardBirthday("March 14")).toBeUndefined();
    expect(cardBirthday(undefined)).toBeUndefined();
    expect(detailBirthday("09-21")).toBe("--09-21");
    expect(detailBirthday("1990-03-14")).toBe("1990-03-14");
  });
});
