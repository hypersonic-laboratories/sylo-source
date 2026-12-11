import { noteSubjectKinds } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { formatAddress, isPageType, isSlug, PAGE_TYPES, parseAddress, sameAddress, slugify } from "./address.ts";
import { SLUG_MAX_LENGTH } from "./limits.ts";

describe("page types", () => {
  test("are the ten kinds a note's subject can be, in the same order", () => {
    expect(PAGE_TYPES).toEqual(["person", "pet", "place", "event", "project", "decision", "work", "org", "interest", "concept"]);
  });

  test("admit nothing else", () => {
    expect(PAGE_TYPES.every(isPageType)).toBe(true);
    // One list: a note's subject kinds on the wire are the page types, so a subject always has a page to be.
    expect(PAGE_TYPES).toBe(noteSubjectKinds);
    for (const other of ["organization", "animal", "sylo", "Person", "", "person "]) {
      expect(isPageType(other)).toBe(false);
    }
  });
});

describe("slugs", () => {
  test("are lower-case groups joined by single hyphens", () => {
    for (const valid of ["mira", "mira-2", "a1-b2-c3", "9"]) {
      expect(isSlug(valid)).toBe(true);
    }
    for (const invalid of ["", "-mira", "mira-", "mira--2", "Mira", "mira_2", "mira 2", "mira/2"]) {
      expect(isSlug(invalid)).toBe(false);
    }
  });

  test("are at most 80 characters", () => {
    expect(isSlug("a".repeat(SLUG_MAX_LENGTH))).toBe(true);
    expect(isSlug("a".repeat(SLUG_MAX_LENGTH + 1))).toBe(false);
  });
});

describe("addresses", () => {
  test("read and write as type/slug", () => {
    expect(parseAddress("pet/biscuit")).toEqual({ type: "pet", slug: "biscuit" });
    expect(formatAddress({ type: "org", slug: "lumen-works" })).toBe("org/lumen-works");
    expect(sameAddress({ type: "pet", slug: "biscuit" }, { type: "pet", slug: "biscuit" })).toBe(true);
    expect(sameAddress({ type: "pet", slug: "biscuit" }, { type: "person", slug: "biscuit" })).toBe(false);
  });

  test("refuse a type outside the ten, a bad slug, or a third part", () => {
    for (const text of ["robot/r2", "person/Mira Ostrova", "person/", "/mira", "person/mira/2", "person", ""]) {
      expect(parseAddress(text)).toBeUndefined();
    }
  });
});

describe("slugify", () => {
  test.for([
    ["Mira Ostrova", "mira-ostrova"],
    ["  Mira  Ostrova  ", "mira-ostrova"],
    ["Lumen Works, Inc.", "lumen-works-inc"],
    ["Plan B-12", "plan-b-12"],
    ["a/b/c", "a-b-c"],
    ["The Lighthouse (book)", "the-lighthouse-book"],
  ])("%s is %s", ([name = "", slug]) => {
    expect(slugify(name)).toBe(slug);
  });

  test.for([
    ["José", "jose"],
    ["Zoë", "zoe"],
    ["Björn", "bjorn"],
    ["Müller & Söhne", "muller-sohne"],
    ["Ångström", "angstrom"],
    ["Dvořák", "dvorak"],
    ["Renée François", "renee-francois"],
    ["İstanbul", "istanbul"],
  ])("folds the Latin marks a name is written with: %s is %s", ([name = "", slug]) => {
    expect(slugify(name)).toBe(slug);
  });

  // Letters with a stroke or a ligature have no mark to drop, so a plain fold would make each a hyphen ("Łukasz" as "ukasz").
  test.for([
    ["Łukasz Ćwik", "lukasz-cwik"],
    ["Straße", "strasse"],
    ["Þórir", "thorir"],
    ["Søren Ærø", "soren-aero"],
    ["Œuvre", "oeuvre"],
    ["Đorđe", "dorde"],
  ])("spells out letters that are not a letter and a mark: %s is %s", ([name = "", slug]) => {
    expect(slugify(name)).toBe(slug);
  });

  // Each lost a letter before (the letter became a hyphen or vanished), so "Șerban" was "erban", "Nguyễn" was "nguy-n" and "Guðrún" was
  // "gu-run": wrong addresses, and two different names landing on one ("Ǆemal" and "Emal").
  test.for([
    ["Șerban Țurcan", "serban-turcan"],
    ["Nguyễn Thị Ánh", "nguyen-thi-anh"],
    ["Trần Hưng Đạo", "tran-hung-dao"],
    ["Guðrún", "gudrun"],
    ["ÐURA", "dura"],
    ["Ǆemal", "dzemal"],
    ["Ǉubljana", "ljubljana"],
    ["Ĳsselmeer", "ijsselmeer"],
    ["Əliyev", "eliyev"],
    ["Ǧorǧ", "gorg"],
    ["Ǿre", "ore"],
    ["GROẞ", "gross"],
    ["Ｊｏｓｅ ２", "jose-2"],
  ])("folds Latin letters beyond Latin-1 and Extended-A: %s is %s", ([name = "", slug]) => {
    expect(slugify(name)).toBe(slug);
  });

  test("folds a decomposed name as its precomposed twin", () => {
    expect(slugify("Renée")).toBe(slugify("Renée"));
    expect(slugify("Renée")).toBe("renee");
  });

  test("cuts at 80 and never ends on the hyphen the cut exposed", () => {
    const name = `${"a".repeat(79)} bcd`;
    expect(slugify(name)).toBe("a".repeat(79));
    expect(slugify("b".repeat(200))).toBe("b".repeat(80));
  });

  test("gives a name with nothing to fold a stable address of its own", () => {
    const hangul = slugify("김민지");
    expect(hangul).toMatch(/^page-[0-9a-f]{8}$/);
    expect(slugify("  김민지 ")).toBe(hangul);
    expect(slugify("박서준")).not.toBe(hangul);
    expect(isSlug(hangul)).toBe(true);
    expect(isSlug(slugify("---"))).toBe(true);
  });
});
