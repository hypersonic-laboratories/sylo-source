// Who or what a receipt's note is about (./subjects): what a change of subjects alone did, whether a subject's page stands, and the route
// a subject's chip opens, which must be the page the pages source draws for that subject, whatever its spelling.
import { describe, expect, it } from "vitest";

import type { NotedSubject } from "../../mepedia/noted/source";
import { keyedPageIds } from "../../mepedia/pages/derive";
import { derivedEntries } from "../../mepedia/pages/derived";
import { filingOf, isFilingOnly, isOwnName, pageStands, sameSubjects, subjectHref, subjectOpens, YOU_HREF } from "./subjects";

const ANA: NotedSubject = { name: "Ana", kind: "person" };
const MAYA: NotedSubject = { name: "Maya", kind: "person" };
const LISBON: NotedSubject = { name: "Lisbon", kind: "place" };

describe("a change of subjects alone", () => {
  it("is what it named and didn't, and what it was taken off, told apart by name as names are compared", () => {
    expect(filingOf(undefined, [ANA])).toEqual({ added: [ANA], taken: [] });
    expect(filingOf([ANA], [MAYA])).toEqual({ added: [MAYA], taken: [ANA] });
    expect(filingOf([ANA, LISBON], [LISBON])).toEqual({ added: [], taken: [ANA] });
    expect(filingOf([ANA, LISBON], [LISBON, ANA])).toEqual({ added: [], taken: [] });
    // "ANA" is Ana: kept under another spelling, not a new subject
    expect(filingOf([ANA], [{ name: "ANA", kind: "person" }])).toEqual({ added: [], taken: [] });
  });

  it("is one that left the words and topic as they were and changed the subjects or their order", () => {
    expect(isFilingOnly({ text: "x" }, { text: "x", about: [ANA] })).toBe(true);
    expect(isFilingOnly({ text: "x", about: [ANA, LISBON] }, { text: "x", about: [LISBON, ANA] })).toBe(true);
    expect(isFilingOnly({ text: "x", topic: "Home", about: [ANA] }, { text: "x", topic: "Home", about: [] })).toBe(true);
    expect(isFilingOnly({ text: "x", about: [ANA] }, { text: "x", about: [ANA] })).toBe(false);
    expect(isFilingOnly({ text: "x", about: [ANA] }, { text: "y", about: [MAYA] })).toBe(false);
    expect(isFilingOnly({ text: "x", topic: "Home", about: [ANA] }, { text: "x", about: [MAYA] })).toBe(false);
  });

  it("is not one where the main subject stayed and nothing was added or taken off: the others' order, a spelling or a kind (review)", () => {
    const alfama: NotedSubject = { name: "Alfama", kind: "place" };
    // a title "Now mainly about Ana" would be untrue: it already was
    expect(isFilingOnly({ text: "x", about: [ANA, LISBON, alfama] }, { text: "x", about: [ANA, alfama, LISBON] })).toBe(false);
    expect(isFilingOnly({ text: "x", about: [ANA] }, { text: "x", about: [{ name: "Ana", kind: "pet" }] })).toBe(false);
    expect(isFilingOnly({ text: "x", about: [ANA] }, { text: "x", about: [{ name: "ANA", kind: "person" }] })).toBe(false);
    // another made the main one is still a filing
    expect(isFilingOnly({ text: "x", about: [ANA, LISBON, alfama] }, { text: "x", about: [LISBON, ANA, alfama] })).toBe(true);
  });

  it("compares lists in order, spelling and kind: the first is the main one", () => {
    expect(sameSubjects(undefined, [])).toBe(true);
    expect(sameSubjects([ANA, LISBON], [ANA, LISBON])).toBe(true);
    expect(sameSubjects([ANA, LISBON], [LISBON, ANA])).toBe(false);
    expect(sameSubjects([ANA], [{ name: "Ana", kind: "pet" }])).toBe(false);
  });
});

describe("a subject's page", () => {
  const listed = [{ note: 1, about: [ANA, LISBON] }, { note: 2, about: [{ name: "ana ", kind: "person" as const }] }, { note: 3 }];

  it("stands where another fact held names the subject, under any spelling", () => {
    expect(pageStands(listed, 1, "Ana")).toBe(true);
    expect(pageStands(listed, 2, "ANA")).toBe(true);
  });

  it("is not known to stand where only the fact itself named it, or nothing held does", () => {
    expect(pageStands(listed, 1, "Lisbon")).toBe(false);
    expect(pageStands(listed, 9, "Maya")).toBe(false);
    expect(pageStands([], 1, "Ana")).toBe(false);
  });
});

describe("a subject's chip", () => {
  const idOf = keyedPageIds("a device's own key");
  const pages = derivedEntries(
    [
      { id: "1", text: "Lives in Porto", at: 1, about: [ANA, LISBON], by: "you" },
      { id: "2", text: "Prefers the aisle", at: 2, about: [{ name: "ana", kind: "person" }] },
      // a place is a page from two notes the person wrote
      { id: "3", text: "Goes there in May", at: 3, about: [LISBON], by: "you" },
    ],
    10,
    idOf,
  );

  it("opens the page the pages source draws for that subject, by its id alone", () => {
    const ana = pages.find((page) => page.name.toLowerCase() === "ana");
    expect(ana).toBeDefined();
    expect(subjectHref("Ana", idOf)).toBe(`/mepedia/${ana?.id}`);
    // the same page, however the receipt spells it
    expect(subjectHref("ＡＮＡ", idOf)).toBe(`/mepedia/${ana?.id}`);
    expect(subjectHref("Lisbon", idOf)).toBe(`/mepedia/${pages.find((page) => page.name === "Lisbon")?.id}`);
    // and the route carries no name
    expect(subjectHref("Ana", idOf)).not.toMatch(/ana/i);
  });

  it("opens a route that leads to no page for a subject no fact names now: the page says it isn't here anymore", () => {
    const route = subjectHref("Maya", idOf);
    expect(pages.some((page) => `/mepedia/${page.id}` === route)).toBe(false);
  });
});

describe("a chip with the person's own name", () => {
  const idOf = (key: string) => `id-${key}`;

  it("opens the person's own page, which no page of their name stands for", () => {
    expect(subjectHref("Jack Kim", idOf, "Jack Kim")).toBe(YOU_HREF);
    expect(subjectHref("jack", idOf, "Jack Kim")).toBe(YOU_HREF);
    expect(subjectHref("Ana", idOf, "Jack Kim")).toBe("/mepedia/id-ana");
    expect(subjectHref("Jack", idOf)).toBe("/mepedia/id-jack");
  });

  it("is told by the name held now, so a rename moves it", () => {
    expect(isOwnName("Jack", "Jack Kim")).toBe(true);
    expect(isOwnName("Jack", "Sam")).toBe(false);
    expect(isOwnName("Jack", undefined)).toBe(false);
  });
});

describe("whether a chip opens", () => {
  const idOf = keyedPageIds("a device's own key");
  const pages = derivedEntries(
    [
      {
        id: "1",
        text: "Nora's employees are visiting SF",
        at: 1,
        about: [
          { name: "Nora", kind: "person" },
          { name: "SF", kind: "place" },
        ],
        by: "you",
      },
      { id: "2", text: "Maya likes tea", at: 2, about: [MAYA], by: "you" },
      { id: "3", text: "Maya likes jazz", at: 3, about: [MAYA], by: "you" },
    ],
    10,
    idOf,
  );
  const ids = new Set(pages.map((page) => page.id));

  it("is only for a subject whose page is in the pages list", () => {
    const made = pages.map((page) => page.name);
    for (const subject of ["Maya", "SF"]) {
      expect(subjectOpens(subject, ids, idOf)).toBe(made.includes(subject));
    }
    // a subject the list holds no page for is not tappable
    expect(subjectOpens("SF", new Set(), idOf)).toBe(false);
    expect(subjectOpens("Maya", new Set([idOf("maya")]), idOf)).toBe(true);
  });

  it("is never while the list is unread, and always for the person's own name", () => {
    expect(subjectOpens("Maya", undefined, idOf)).toBe(false);
    expect(subjectOpens("Rowan", new Set(), idOf, "Rowan Lee")).toBe(true);
  });
});
