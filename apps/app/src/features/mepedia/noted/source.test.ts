// Which routes under Mepedia's tab lead back to its own page, the globe (./source `leadsBackToList`), from the route segments the tab's
// layout reads.
// The layout stays mounted while another tab, or a route opened over the app, is in front, and is drawn again with their segments.
import { describe, expect, it } from "vitest";

import type { KeepingSource } from "../keeping/source";
import { SAMPLE_HAS } from "../pages/sample";
import { NO_PARTS, type PagesHas, type PagesSource } from "../pages/source";
import { type BringsSource, leadsBackToList, type MepediaSource, type NotedDoes, type NotedSource } from "./source";

const reads: NotedSource = {
  subscribe: () => () => undefined,
  getState: () => ({ status: "ready", lines: [], more: false }),
  loadMore: () => undefined,
  refresh: () => Promise.resolve(),
};
/** Pages with the parts `has` says. */
const pagesWith = (has: PagesHas, samples = false): PagesSource => ({
  subscribe: () => () => undefined,
  getState: () => ({ pages: [], loading: false }),
  has,
  noun: samples ? "line" : "fact",
  samples,
});
/** A build with a backend: the pages its notes make (no part beyond them), and it can forget. */
const live: MepediaSource = { noted: { ...reads, does: {} as NotedDoes }, hasPages: false, pages: pagesWith(NO_PARTS) };
/** A source that only reads its notes, with the pages they make. */
const readsOnly: MepediaSource = { noted: reads, hasPages: false, pages: pagesWith(NO_PARTS) };
/** The sample pages: the encyclopedia, every part, read only. */
const sample: MepediaSource = { noted: reads, hasPages: true, pages: pagesWith(SAMPLE_HAS, true) };
/** Pages worked out from notes: pages, and no part of one. */
const derived: MepediaSource = { noted: reads, hasPages: false, pages: pagesWith(NO_PARTS) };
/** A way to bring lines in, which a build with a backend and the sample pages each have one of. */
const brings = { ...reads, does: {} } as unknown as BringsSource;
/** The person's setting for what is kept, which a build with a backend and the sample pages each have one of. */
const keeping = { subscribe: () => () => undefined, getState: () => ({ status: "ready" }), does: {} } as unknown as KeepingSource;

describe("the routes under Mepedia's tab", () => {
  it("leads nowhere while another tab or a route over the app is in front: the tab keeps what it was showing", () => {
    for (const segments of [
      ["(app)", "chat"],
      ["(app)", "things"],
      ["(app)", "things", "[id]"],
      ["settings"],
      ["settings", "data"],
      ["sylo"],
      ["arrival"],
      [],
    ]) {
      expect(leadsBackToList(segments, live), segments.join("/")).toBe(false);
      expect(leadsBackToList(segments, sample), segments.join("/")).toBe(false);
    }
  });

  it("the tab's own page is drawn for every source", () => {
    expect(leadsBackToList(["(app)", "mepedia"], live)).toBe(false);
    expect(leadsBackToList(["(app)", "mepedia"], sample)).toBe(false);
  });

  it("a page is drawn for every source: every source has pages, the globe being the tab's front", () => {
    for (const source of [live, sample, readsOnly]) {
      expect(leadsBackToList(["(app)", "mepedia", "[id]"], source)).toBe(false);
      // and a route the tab doesn't know leads nowhere of its own: the router answers it
      expect(leadsBackToList(["(app)", "mepedia", "anything-else"], source)).toBe(false);
    }
  });

  it("a page is drawn wherever there are pages; its history only where they keep one", () => {
    expect(leadsBackToList(["(app)", "mepedia", "[id]"], derived)).toBe(false);
    expect(leadsBackToList(["(app)", "mepedia", "[id]", "history"], derived)).toBe(true);
    const historyOnly = { ...derived, pages: pagesWith({ ...NO_PARTS, history: true }) };
    expect(leadsBackToList(["(app)", "mepedia", "[id]", "history"], historyOnly)).toBe(false);
    // and with another tab in front, nothing leads anywhere
    expect(leadsBackToList(["(app)", "things", "[id]"], derived)).toBe(false);
    // the list's own pages go by what the source can do
    expect(leadsBackToList(["(app)", "mepedia", "forget"], derived)).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "import"], derived)).toBe(true);
  });

  it("Forget everything is drawn only where the source can forget", () => {
    expect(leadsBackToList(["(app)", "mepedia", "forget"], live)).toBe(false);
    expect(leadsBackToList(["(app)", "mepedia", "forget"], sample)).toBe(true);
    // a source that only reads has no such page either
    expect(leadsBackToList(["(app)", "mepedia", "forget"], readsOnly)).toBe(true);
  });

  it("Remove an import is drawn only where the source can forget, as Forget everything is", () => {
    expect(leadsBackToList(["(app)", "mepedia", "remove"], live)).toBe(false);
    expect(leadsBackToList(["(app)", "mepedia", "remove"], sample)).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "remove"], readsOnly)).toBe(true);
    // the sample pages bring lines in and can't take an import out again: having Import opens no way to it
    expect(leadsBackToList(["(app)", "mepedia", "remove"], { ...sample, brings })).toBe(true);
  });

  it("Import is drawn only where the source can bring lines in", () => {
    // a build with a backend, and the sample pages: each brings lines in
    expect(leadsBackToList(["(app)", "mepedia", "import"], { ...live, brings })).toBe(false);
    expect(leadsBackToList(["(app)", "mepedia", "import"], { ...sample, brings })).toBe(false);
    // a source that can't (one that only reads) has no such page
    expect(leadsBackToList(["(app)", "mepedia", "import"], live)).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "import"], sample)).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "import"], readsOnly)).toBe(true);
    // and with another tab in front it leads nowhere, as every page of the tab does
    expect(leadsBackToList(["(app)", "chat"], { ...live, brings })).toBe(false);
  });

  it("What Sylo keeps is drawn only where the source has the setting", () => {
    // a build with a backend, and the sample pages: each has one
    expect(leadsBackToList(["(app)", "mepedia", "keeping"], { ...live, keeping })).toBe(false);
    expect(leadsBackToList(["(app)", "mepedia", "keeping"], { ...sample, keeping })).toBe(false);
    // a source with none has no such page: pages don't open it, and neither does being able to forget or to bring lines in
    expect(leadsBackToList(["(app)", "mepedia", "keeping"], live)).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "keeping"], sample)).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "keeping"], { ...live, brings })).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "keeping"], readsOnly)).toBe(true);
    // having the setting opens no other page
    expect(leadsBackToList(["(app)", "mepedia", "import"], { ...live, keeping })).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "forget"], { ...readsOnly, keeping })).toBe(true);
    // and with another tab in front it leads nowhere
    expect(leadsBackToList(["settings", "data"], { ...live, keeping })).toBe(false);
  });

  it("Memory is drawn wherever it has something to hold: What Sylo keeps, the facts' export, or pages that export", () => {
    expect(leadsBackToList(["(app)", "mepedia", "memory"], live)).toBe(false);
    expect(leadsBackToList(["(app)", "mepedia", "memory"], { ...readsOnly, keeping })).toBe(false);
    // bringing memories in is the + beside its button, never the page's: a source that can only import has no Memory
    expect(leadsBackToList(["(app)", "mepedia", "memory"], { ...readsOnly, brings })).toBe(true);
    // the sample pages export, read only as they are
    expect(leadsBackToList(["(app)", "mepedia", "memory"], sample)).toBe(false);
    // a source with none of them has nothing to show there
    expect(leadsBackToList(["(app)", "mepedia", "memory"], readsOnly)).toBe(true);
  });

  it("All facts is drawn only where the pages are the list's facts", () => {
    const withNotes = { ...live, pages: { ...pagesWith(NO_PARTS), notes: reads } };
    expect(leadsBackToList(["(app)", "mepedia", "notes"], withNotes)).toBe(false);
    // the sample pages (and pages with no list behind them) have no notes to list there
    expect(leadsBackToList(["(app)", "mepedia", "notes"], sample)).toBe(true);
    expect(leadsBackToList(["(app)", "mepedia", "notes"], live)).toBe(true);
  });
});
