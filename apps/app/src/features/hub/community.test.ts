// What a page of the Hub says of an entry that came from the community (hub spec, rule 10, from 1.10): who made it, how it was reviewed and where its public report is.
// Sylo's own entries say what they always said. Pure parts only; the live reading is in ./live.test.ts.
import { describe, expect, test, vi } from "vitest";

import type { HubEntry } from "./catalogue";
import { infoOf, reviewWords } from "./safety";
import { reportLink } from "./source";
import { HUB_LINES } from "./words";

vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const readFileSync = fs.readFileSync;

const REPORT = "https://github.com/hypersonic-laboratories/sylo-hub-source/blob/main/community/apps/notes/v1/report.md";
const base = { kind: "skill", version: 1, reviewed: "2026-11-20", works: [] } as unknown as HubEntry;
const community = (extra: object): HubEntry => ({ ...base, author: "octocat", review: "checked", report: REPORT, ...extra }) as HubEntry;
const rows = (entry: HubEntry) => Object.fromEntries(infoOf(entry));

describe("the facts of an entry from the community", () => {
  test("its author is who made it, and its review says it was checked automatically", () => {
    const got = rows(community({}));
    expect(got[HUB_LINES.madeBy]).toBe("octocat");
    expect(got[HUB_LINES.reviewRow]).toBe(HUB_LINES.checkedAutomatically);
    expect(got[HUB_LINES.checkedRow]).toBeDefined();
    expect(got[HUB_LINES.reviewedOn]).toBeUndefined();
  });

  test("a maintainer's review is told as a person's", () => {
    expect(rows(community({ review: "maintainer" }))[HUB_LINES.reviewRow]).toBe(HUB_LINES.reviewedByMaintainer);
    expect(reviewWords("sylo")).toBe(HUB_LINES.reviewedBySylo);
  });

  test("an entry of Sylo's own is made by Sylo, audited, and has no review row", () => {
    const got = rows(base);
    expect(got[HUB_LINES.madeBy]).toBe(HUB_LINES.nameSylo);
    expect(got[HUB_LINES.reviewedOn]).toBeDefined();
    expect(got[HUB_LINES.reviewRow]).toBeUndefined();
  });
});

describe("the report link", () => {
  test("opens only an address in the community folder of the public repository", () => {
    expect(reportLink(REPORT)).toBe(REPORT);
    expect(reportLink("https://example.com/report.md")).toBeUndefined();
    expect(reportLink("https://github.com/hypersonic-laboratories/sylo-hub-source/blob/main/apps/x/report.md")).toBeUndefined();
    expect(reportLink("https://github.com/hypersonic-laboratories/sylo-hub-source.evil.example/blob/main/community/x")).toBeUndefined();
    expect(reportLink(undefined)).toBeUndefined();
  });

  test("the page's card, its info rows and its wide grid all open it through that one check", () => {
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
    expect(read("./report.ts")).toMatch(/reportLink\(entry\.report\)[\s\S]*openSystem\(href\)/u);
    for (const file of ["./parts.tsx", "./detail-sections.tsx", "./store.tsx"]) {
      expect(read(file)).toMatch(/reportLink\(entry\.report\)/u);
      expect(read(file)).toMatch(/seeReport\(entry\)/u);
    }
  });
});

describe("the words of a withdrawn entry", () => {
  test("say it was withdrawn, and for an app that it stopped and was removed", () => {
    expect(HUB_LINES.withdrawnPage).toMatch(/withdrawn/u);
    expect(HUB_LINES.withdrawnApp).toMatch(/stopped/u);
    expect(HUB_LINES.withdrawnTitle).toMatch(/Withdrawn/u);
    expect(readFileSync(new URL("./HubPage.tsx", import.meta.url), "utf8")).toMatch(/catalogue\?\.withdrawn\.find/u);
  });
});
