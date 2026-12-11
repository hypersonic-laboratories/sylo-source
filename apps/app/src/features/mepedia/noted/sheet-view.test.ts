// What the notes sheet shows (All notes, over the globe): one flat list, a search only where the list offers one, and one short line
// where there is nothing to list. Read from the list's own view, so the rows and their receipts stay the list's.
import { describe, expect, it } from "vitest";

import { newSheetMemo, notesSheetView, sheetTitle } from "./sheet-view";
import type { NotedLine, NotedState, NotedStatus } from "./source";
import { notedView, SEARCH_FROM } from "./view";

const NOW = new Date(2026, 9, 13, 9, 41, 0).getTime();
const DAY = 86_400_000;
const NAME = "Sylo";

const line = (id: string, ago: number, text = `Fact ${id}`): NotedLine => ({ id, text, at: NOW - ago * DAY, by: "sylo" });
const LINES: readonly NotedLine[] = [line("3", 0, "Prefers the aisle seat"), line("2", 40, "Ana’s birthday is 12 May"), line("1", 400)];

const sheet = (status: NotedStatus, lines: readonly NotedLine[] = LINES, query = "", more: Partial<NotedState> = {}) => {
  const state: NotedState = { status, lines, more: false, ...more };
  return notesSheetView(notedView(state, { name: NAME, now: NOW, query, can: true }), status, NAME, query);
};

describe("the facts sheet", () => {
  it("is titled in a word", () => {
    expect(sheetTitle()).toBe("Facts");
  });

  it("lists every fact as one flat list, newest first, with no section titles, counts, lede or filters", () => {
    const shown = sheet("ready");
    expect(shown.rows.map((row) => row.id)).toEqual(["3", "2", "1"]);
    expect(Object.keys(shown).sort()).toEqual(["canChange", "loading", "loadingLabel", "rows"]);
  });

  it("leaves faded facts out, says how many there are, and shows them (with the way back) when asked", () => {
    const faded = [{ ...line("9", 1, "Likes jazz"), faded: true as const }, ...LINES];
    const shown = sheet("ready", faded);
    expect(shown.rows.map((row) => row.id)).toEqual(["3", "2", "1"]);
    expect(shown.faded).toEqual({ label: "Faded (1)", showing: false, hint: expect.stringContaining("faded") });
    const state: NotedState = { status: "ready", lines: faded, more: false };
    const only = notesSheetView(notedView(state, { name: NAME, now: NOW, can: true, filter: { by: null, topic: null, faded: true } }), "ready", NAME, "");
    expect(only.rows.map((row) => row.id)).toEqual(["9"]);
    expect(only.faded?.label).toBe("Back to your facts");
    expect(sheet("ready").faded).toBeUndefined();
  });

  it("offers a search only where there are facts enough to search", () => {
    expect(sheet("ready").search).toBeUndefined();
    const many = Array.from({ length: SEARCH_FROM }, (_, i) => line(String(i + 1), i));
    expect(sheet("ready", many).search?.placeholder).toBe("Search");
    expect(sheet("ready", []).search).toBeUndefined();
  });

  it("says in three words when a search finds nothing", () => {
    const many = Array.from({ length: SEARCH_FROM }, (_, i) => line(String(i + 1), i));
    expect(sheet("ready", many, "zebra").nothing).toBe("No facts match.");
    expect(sheet("ready", many, "Fact 1").nothing).toBeUndefined();
  });

  it("says one short line where there is nothing to list, with Try again only where it can help", () => {
    expect(sheet("ready", [])).toMatchObject({ line: "No facts yet.", rows: [] });
    expect(sheet("ready", []).again).toBeUndefined();
    expect(sheet("offline", []).line).toBe("You’re offline. Your facts show here once you’re back.");
    expect(sheet("locked", []).line).toBe("Sylo is sealed. Your facts show here once it opens.");
    expect(sheet("unavailable", []).line).toBe("Facts aren’t available here yet.");
    expect(sheet("unreachable", [])).toMatchObject({ line: "Couldn’t load your facts.", again: { label: "Try again", busy: false } });
    expect(sheet("busy", [])).toMatchObject({ line: "Sylo is busy. Try again in a moment.", again: { label: "Try again" } });
  });

  it("shows bones while the first read is on its way, never an empty list", () => {
    expect(sheet("loading", [])).toMatchObject({ loading: true, rows: [] });
    expect(sheet("loading", []).line).toBeUndefined();
  });

  it("says in a few words where the facts shown may be out of date", () => {
    expect(sheet("offline").behind).toBe("You’re offline. These are your facts from before.");
    expect(sheet("unreachable")).toMatchObject({ behind: "Couldn’t refresh. These are your facts from before.", again: { label: "Try again" } });
    expect(sheet("checking").behind).toBeUndefined();
    expect(sheet("checking").again).toBeUndefined();
  });

  it("keeps the way to older facts", () => {
    expect(sheet("ready", LINES, "", { more: true }).more).toEqual({ label: "Show older facts", loading: false, busy: false });
  });

  it("says what can't be changed just now, as the list does", () => {
    expect(sheet("offline")).toMatchObject({ canChange: false, cant: "Not connected" });
  });
});

describe("the sheet worked out again only when what it reads changes", () => {
  const options = { name: NAME, now: NOW, query: "", can: true, faded: false };

  it("gives the same rows for a new state that holds the same lines and says the same of them", () => {
    const memo = newSheetMemo();
    const first = memo({ status: "ready", lines: LINES, more: false }, options);
    // the notes' store published again for something the sheet doesn't read: an op's progress, a put-back, an export
    const again = memo({ status: "ready", lines: LINES, more: false, doing: new Map(), putBack: { count: 1, until: NOW, putting: false } }, options);
    expect(again).toBe(first);
    expect(again.sheet.rows).toBe(first.sheet.rows);
  });

  it("works them out again when the lines, what is said of them, the search or the clock change", () => {
    const memo = newSheetMemo();
    const first = memo({ status: "ready", lines: LINES, more: false }, options);
    const fewer = memo({ status: "ready", lines: LINES.slice(1), more: false }, options);
    expect(fewer).not.toBe(first);
    expect(fewer.sheet.rows.map((row) => row.id)).toEqual(["2", "1"]);
    expect(memo({ status: "unreachable", lines: LINES.slice(1), more: false }, options)).not.toBe(fewer);
    const searched = memo({ status: "unreachable", lines: LINES.slice(1), more: false }, { ...options, query: "Ana" });
    expect(searched.sheet.rows.map((row) => row.id)).toEqual(["2"]);
    expect(memo({ status: "unreachable", lines: LINES.slice(1), more: false }, { ...options, query: "Ana", now: NOW + DAY })).not.toBe(searched);
  });

  it("reads what the list's own view and the sheet's words read", () => {
    const memo = newSheetMemo();
    const state: NotedState = { status: "ready", lines: LINES, more: true, total: 9 };
    expect(memo(state, options).sheet).toEqual(sheet("ready", LINES, "", { more: true, total: 9 }));
  });
});
