// The Mepedia links' rules (./page-link.ts): which pages can be linked, what a contact record keeps for one, and the one-time offer's matching:
// the first word of the contact's name against the first word of each person page's title, case and accents set aside, at most three, the
// most recent first, never a page another contact has.
import { describe, expect, it } from "vitest";
import type { PeopleContact } from "@/core/people/contact-store";
import {
  contactOfPage,
  firstWord,
  folded,
  joinOffer,
  linkedPage,
  nextOffer,
  offerCandidates,
  offerOpen,
  type PageLike,
  pageRef,
  personPages,
} from "./page-link";

const page = (id: string, name: string, at: number, kind = "person", own?: string): PageLike => ({ id, kind, name, at, ...(own === undefined ? {} : { own }) });

function contact(fields: Partial<PeopleContact> & { id: string }): PeopleContact {
  return { account: `acct-${fields.id}`, creature: "fox", label: "friends", asked: { accepted: true, family: true, page: false }, made: 1, ...fields };
}

const PAGES = personPages(
  [
    page("you", "Hamed", 9),
    page("s-own", "Sylo", 9, "person", "sylo"),
    page("s-1", "Jack Smith", 10),
    page("s-2", "jack", 30),
    page("s-3", "Jäck Brown", 20),
    page("s-4", "Jack's Garage", 50, "org"),
    page("s-5", "JACK Lee", 5),
    page("s-6", "Jackie Chen", 40),
    page("s-7", "José Ortiz", 1),
  ],
  "you",
);

describe("person pages", () => {
  it("are the person pages alone, by title, without the person's own or their Sylo's", () => {
    expect(PAGES.map((each) => each.name)).toEqual(
      ["jack", "JACK Lee", "Jack Smith", "Jackie Chen", "Jäck Brown", "José Ortiz"].sort((a, b) => a.localeCompare(b)),
    );
    expect(PAGES.some((each) => each.id === "you" || each.id === "s-own" || each.id === "s-4")).toBe(false);
  });

  it("are named in a contact record by their subject, the same for the same subject however it's written, and never for another kind", () => {
    expect(pageRef({ kind: "person", name: "Jack Smith" })).toBe(pageRef({ kind: "person", name: "jack  smith" }));
    expect(pageRef({ kind: "person", name: "Jack Smith" })).not.toBe(pageRef({ kind: "person", name: "Jack Smyth" }));
    expect(pageRef({ kind: "org", name: "Jack Smith" })).toBeUndefined();
    expect(pageRef({ kind: "person", name: "   " })).toBeUndefined();
    const smith = PAGES.find((each) => each.name === "Jack Smith");
    expect(linkedPage(PAGES, smith?.ref)?.id).toBe("s-1");
    expect(linkedPage(PAGES, "person:nobody")).toBeUndefined();
    expect(linkedPage(PAGES, undefined)).toBeUndefined();
  });

  it("find the contact linked to them: of two, the one linked to the person most recently", () => {
    const ref = pageRef({ kind: "person", name: "Jack Smith" });
    const old = contact({ id: "a", page: ref, made: 1 });
    const newer = contact({ id: "b", page: ref, made: 2 });
    expect(contactOfPage([old, newer, contact({ id: "c" })], ref)?.id).toBe("b");
    expect(contactOfPage([contact({ id: "c" })], ref)).toBeUndefined();
  });
});

describe("the offer's matching", () => {
  it("folds case and accents, and reads the first word whole", () => {
    expect(folded("JÄCK")).toBe("jack");
    expect(firstWord("  José María")).toBe("jose");
    expect(firstWord("O’Brien Kelly")).toBe("o’brien");
    expect(firstWord("Anne-Marie Roy")).toBe("anne-marie");
    expect(firstWord("!!!")).toBeUndefined();
    expect(firstWord("민준 김")).toBe("민준");
  });

  it("matches the first word of the name against the first word of each title: at most three, the most recent first", () => {
    const jack = contact({ id: "j", name: "Jack" });
    // jack (30), Jäck Brown (20), Jack Smith (10); not JACK Lee (5, the fourth), not Jackie Chen (another word)
    expect(offerCandidates(jack, PAGES, [jack]).map((each) => each.id)).toEqual(["s-2", "s-3", "s-1"]);
    expect(offerCandidates(contact({ id: "x", name: "jose garcía" }), PAGES, []).map((each) => each.id)).toEqual(["s-7"]);
    expect(offerCandidates(contact({ id: "x", name: "Jackie" }), PAGES, []).map((each) => each.id)).toEqual(["s-6"]);
    expect(offerCandidates(contact({ id: "x", name: "Sam" }), PAGES, [])).toEqual([]);
    expect(offerCandidates(contact({ id: "x" }), PAGES, [])).toEqual([]);
  });

  it("never offers a page another contact has", () => {
    const taken = PAGES.find((each) => each.id === "s-2")?.ref;
    const kim = contact({ id: "k", name: "Kim", page: taken });
    const jack = contact({ id: "j", name: "Jack" });
    expect(offerCandidates(jack, PAGES, [jack, kim]).map((each) => each.id)).toEqual(["s-3", "s-1", "s-5"]);
  });

  it("is open once: not asked, nothing linked, a name to ask about; the newest contact first", () => {
    expect(offerOpen(contact({ id: "a", name: "Jack" }))).toBe(true);
    expect(offerOpen(contact({ id: "a", name: "Jack", asked: { accepted: true, family: true, page: true } }))).toBe(false);
    expect(offerOpen(contact({ id: "a", name: "Jack", page: "person:x" }))).toBe(false);
    expect(offerOpen(contact({ id: "a" }))).toBe(false);
    const older = contact({ id: "o", name: "Jack", made: 1 });
    const newer = contact({ id: "n", name: "José", made: 2 });
    const asked = contact({ id: "q", name: "Jackie", made: 3, asked: { accepted: true, family: true, page: true } });
    expect(nextOffer([older, newer, asked], PAGES)?.contact.id).toBe("n");
    expect(nextOffer([contact({ id: "s", name: "Sam" })], PAGES)).toBeUndefined();
  });

  it("never offers a page a contact under review has, on People", () => {
    const taken = PAGES.find((each) => each.id === "s-2")?.ref;
    const jack = contact({ id: "j", name: "Jack", made: 5 });
    const reviewed = contact({ id: "r", name: "Rae", page: taken, made: 9 });
    expect(nextOffer([jack], PAGES, [jack, reviewed])?.candidates.map((each) => each.id)).toEqual(["s-3", "s-1", "s-5"]);
  });

  it("after joining: nothing until every contact is read, then never a page another contact has", () => {
    const joined = contact({ id: "j", name: "Jack" });
    const taken = PAGES.find((each) => each.id === "s-2")?.ref;
    const kim = contact({ id: "k", name: "Kim", page: taken });
    expect(joinOffer(joined, PAGES, undefined)).toEqual([]);
    expect(joinOffer(joined, PAGES, { state: "problem", code: "network" })).toEqual([]);
    expect(joinOffer(joined, PAGES, { state: "ready", canChange: false, contacts: [joined, kim] })).toEqual([]);
    const offered = joinOffer(joined, PAGES, { state: "ready", canChange: true, contacts: [joined, kim] }).map((each) => each.id);
    expect(offered).toEqual(["s-3", "s-1", "s-5"]);
    expect(offered).not.toContain("s-2");
    // the read's own record of the contact wins: asked on another device meanwhile, nothing is offered
    const asked = { ...joined, asked: { accepted: true, family: true, page: true } };
    expect(joinOffer(joined, PAGES, { state: "ready", canChange: true, contacts: [asked, kim] })).toEqual([]);
  });
});
