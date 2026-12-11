// The gates that keep a number nobody read and a Clear that deletes nothing out of a signed-in build, and the rules that decide what the storage line does.
// Pure functions and the live source itself, with the sample flag off: a reverted gate fails here.
import { describe, expect, it } from "vitest";

import { readFileSync } from "../../../ui/headlessChrome";
import type { LibraryItem } from "../types";
import { canClear, lineOpens, noticeOf, offersClear, readingView, unreadable, viewOf } from "./model";

const reading = {
  used: 1000,
  limit: 5000,
  parts: [
    { class: "files" as const, bytes: 200 },
    { class: "photos" as const, bytes: 200 },
    { class: "apps" as const, bytes: 200 },
    { class: "memory" as const, bytes: 200 },
    { class: "other" as const, bytes: 200 },
  ],
};

describe("a number nobody read", () => {
  it("never comes from the plan's sample in a signed-in build", () => {
    expect(readingView({ usage: undefined, sample: { used: 5, limit: 10 }, mock: false })).toBeUndefined();
  });

  it("comes from the sample only in the sample-data build, and from the reading whenever there is one", () => {
    expect(readingView({ usage: undefined, sample: { used: 5, limit: 10 }, mock: true })?.used).toBe(5);
    expect(readingView({ usage: reading, sample: { used: 5, limit: 10 }, mock: false })?.used).toBe(1000);
  });
});

describe("Clear", () => {
  // the sources reach the platform (react-native), which the test runner cannot load: their text is what is held to the rule
  const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

  it("is in a signed-in build only through the connection that takes app folders: no other clear and no other folder listing", () => {
    const live = source("live-source.ts");
    expect(live).toMatch(/clearApp: async/u);
    expect(live).toMatch(/takesAppFolders/u);
    expect(live).toMatch(/appClear\(chat, app\)/u);
    expect(source("storage/use.ts")).toMatch(/takesAppFolders/u);
    expect(source("source.ts")).toMatch(/clearApp\?:/u);
    expect(canClear({})).toBe(false);
    expect(offersClear({ total: 100 }, {})).toBe(false);
  });

  it("is offered for an app that holds something, where the source can", () => {
    const can = { clearApp: async () => ({ freed: 1 }) };
    expect(canClear(can)).toBe(true);
    expect(offersClear({ total: 100 }, can)).toBe(true);
    expect(offersClear({ total: 0 }, can)).toBe(false);
    expect(offersClear(undefined, can)).toBe(false);
  });

  it("tells the bytes your Sylo freed, never a count made on the screen", () => {
    expect(source("source.ts")).toMatch(/Promise<\{ freed: number \} \| undefined>/u);
    expect(source("storage/ClearSheet.tsx")).toMatch(/onCleared\(done\.freed\)/u);
  });
});

describe("the storage line", () => {
  it("opens Plan and Sparks until the reading carries a breakdown, then the breakdown", () => {
    expect(lineOpens(undefined)).toBe("plan");
    expect(lineOpens(viewOf({ used: 1, limit: 2 }))).toBe("plan");
    expect(lineOpens(viewOf(reading))).toBe("breakdown");
  });
});

describe("a reading that keeps missing", () => {
  it("is unreadable from the Library list's own count, and only while there is nothing to draw", () => {
    expect(unreadable(undefined, 2, 3)).toBe(false);
    expect(unreadable(undefined, 3, 3)).toBe(true);
    expect(unreadable(viewOf(reading), 9, 3)).toBe(false);
  });
});

describe("the notice", () => {
  const doc = (n: number, bytes = 1000) =>
    Array.from({ length: n }, (_, i) => ({ id: `d${i}`, kind: "document", file: { bytes }, remote: { kind: "document" } }) as unknown as LibraryItem);
  const near = viewOf({ ...reading, used: 4800 });

  it("says the space's words when the bar's own limit is near, whatever the items count", () => {
    expect(noticeOf(near, [])).toMatchObject({ kind: "space", room: "near", title: "Your Drive is nearly full." });
  });

  it("says nothing over a bar with room and a few items", () => {
    expect(noticeOf(viewOf(reading), doc(3))).toBeUndefined();
  });

  it("names the saved items when their own count is the tight one, and not a nearly empty bar", () => {
    const got = noticeOf(viewOf(reading), doc(600));
    expect(got?.kind).toBe("items");
    expect(got?.title).not.toMatch(/Drive is/u);
  });

  it("never names the saved items for a Sylo whose documents are held in the Drive (docs_in_drive, rule 430), at 600 or past, and the bar still speaks", () => {
    const held = viewOf({ ...reading, docsInDrive: true });
    expect(noticeOf(held, doc(600))).toBeUndefined();
    expect(noticeOf(held, doc(601))).toBeUndefined();
    expect(noticeOf(viewOf({ ...reading, used: 4800, docsInDrive: true }), doc(601))).toMatchObject({ kind: "space", room: "near" });
  });
});

describe("the screens use the gates", () => {
  const src = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

  it("draws the sample only under the sample flag, and offers Clear only through the one rule", () => {
    expect(src("use.ts")).toMatch(/mock: MOCK\b/u);
    expect(src("use.ts")).toMatch(/offersClear\(row, librarySource\)/u);
    expect(src("pages.tsx")).toMatch(/clearOffered\(row\)/u);
    expect(src("Inspector.tsx")).toMatch(/clearOffered\(row\)/u);
    // the dev link that opens the confirm respects the same gate
    expect(src("pages.tsx")).toMatch(/params\.clear === "1" && canClearApps\(\)/u);
    expect(src("Inspector.tsx")).toMatch(/askingFirst && canClearApps\(\)/u);
  });
});
