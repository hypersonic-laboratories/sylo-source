// biome-ignore-all lint/security/noSecrets: sentences of a page
import { describe, expect, it } from "vitest";
import { checkOwnPage } from "./own-page-check.ts";

const record = (extra: Record<string, unknown> = {}) => ({
  kind: "run",
  work: "page-you",
  id: "page-you-1",
  endedAt: 2000,
  writer: 2,
  outcome: "written",
  version: 9,
  cause: "early",
  notes: [
    { id: 1, text: "Sam Okafor is the main user of Maxi." },
    { id: 2, text: "The person's partner is Jonas." },
    { id: 3, text: "The person keeps bees." },
  ],
  starters: [],
  role: 1,
  plan: { units: [{ title: "Personal life", refs: [2, 3] }], left: [], leadNotes: [] },
  untold: [],
  gate: [],
  ...extra,
});
const read = (text: string) => ({ kind: "run", endedAt: 3000, messages: [{ role: "toolResult", details: { action: "page read" }, content: [{ text }] }] });
const PAGE = "Sam Okafor is an architect.[^n1]\n\n## Personal life\n\nSam Okafor's partner is Jonas.[^n2] Sam Okafor keeps bees.[^n3]";

describe("the own-page acceptance check", () => {
  it("passes a written page whose traced read tells every fact, and names the new note", () => {
    expect(checkOwnPage([record(), read(PAGE)], { note: "bees", told: 1000 }).ok).toBe(true);
  });

  it("fails when the stored page lacks a fact the page was handed", () => {
    expect(checkOwnPage([record(), read(PAGE.replace(" Sam Okafor keeps bees.[^n3]", ""))], { note: "bees", told: 1000 }).ok).toBe(false);
  });

  it("fails and says why on a not_due record", () => {
    const verdict = checkOwnPage([{ kind: "run", work: "page-you", endedAt: 2000, outcome: "not_due", why: "no_session" } as never], {
      note: undefined,
      told: 1000,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.lines.join(" ")).toContain("no_session");
  });

  it("fails when the new note was not handed to the page, or a fact is neither placed nor left out for a code", () => {
    expect(checkOwnPage([record(), read(PAGE)], { note: "marathon", told: 1000 }).ok).toBe(false);
    expect(
      checkOwnPage([record({ plan: { units: [{ title: "Personal life", refs: [2] }], left: [{ id: 3, why: "omit" }], leadNotes: [] } }), read(PAGE)], {
        note: undefined,
        told: 1000,
      }).ok,
    ).toBe(false);
  });
});
