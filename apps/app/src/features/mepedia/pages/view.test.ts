// What the pages screens may draw (./view), from the sample pages' source (./sample) with every part, and from pages worked out from
// notes (./derived) with none: the sample pages say what they always said, and a page of notes says nothing a source of notes can't
// stand behind, in any world the sample-data build's dev states show.
import { describe, expect, it } from "vitest";

import type { Thing } from "../../things/types";
import type { NotedDoes, NotedSource, NotedState } from "../noted/source";
import { rowDoingWords, rowsOf, saidWords } from "../noted/view";
import type { Fact, Page, Source } from "../types";
import { previewNote } from "../words";
import type { AboutNote } from "./derive";
import { DerivedPages, derivedEntries } from "./derived";
import { devNotes, PAGES_DEV_WORLDS } from "./dev-worlds";
import { NotedPages } from "./noted";
import { SAMPLE_HAS, SamplePages, type SampleStore, sampleEntry } from "./sample";
import { NO_PARTS, PAGES_PARTS, type PageEntry, type PagesHas, type PagesPart, type PagesSource } from "./source";
import {
  behindWords,
  cardView,
  drawnPages,
  forgetNotesView,
  frontShape,
  frontUnread,
  frontView,
  held,
  heldPage,
  indexFocus,
  indexSections,
  linesStartOpen,
  notesUnread,
  pageShows,
  pageThings,
  pageView,
  panelView,
  rowSecond,
} from "./view";
import { writtenOf } from "./written";
import { writtenView } from "./written-view";

const NOW = new Date(2026, 9, 12, 9, 41, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NAME = "Sylo";
/** A written article, for the part only an article draws (references): one row and one sentence, each citing a note. */
const WRITTEN = writtenOf(
  {
    store: "store-a",
    page: "AAECAwQFBgcICQoLDA0ODw",
    address: "person/maya",
    title: "Maya",
    article: "[fact age]: <11 [^n1]>\n\nMaya plays the cello.[^n2]",
    version: 1,
    by: "sylo",
    at: NOW,
    pins: 0,
    conflicts: 0,
  },
  () => undefined,
);
const WRITTEN_CONTEXT = { note: () => undefined, messageAt: () => undefined, notesWhole: true };

const chat = (at: number): Source => ({ kind: "chat", at, quote: "Maya turns 12 on November 3rd", mark: "turns 12", reply: "I’ll remind you." });
const fact = (id: string, text: string, source: Source, more: Partial<Fact> = {}): Fact => ({ id, text, source, confidence: 0.95, ...more });

/** Three sample pages with every part a page can have: lead, picture, infobox rows, a sensitive line, uses, loops, labels. */
const PAGES: Page[] = [
  {
    id: "you",
    kind: "person",
    name: "You",
    role: "What I keep in mind for you",
    lead: [{ text: "You live in the Annex.", cites: ["annex"] }],
    ring: 1,
    facts: [
      fact("annex", "Lives in the Annex", chat(NOW - 5 * HOUR), { box: { label: "Home", value: "The Annex" } }),
      fact("visa", "Pays with the Visa ending 4242", chat(NOW - 2 * HOUR), { sensitive: true }),
      fact(
        "aisle",
        "Aisle, no red-eyes",
        { kind: "you", at: NOW - HOUR, was: "Window" },
        { used: [{ label: "Lisbon flight", at: NOW - HOUR / 2, thingId: "lisbon" }] },
      ),
    ],
    links: [{ to: "maya", label: "Your daughter" }],
    things: ["lisbon"],
    createdAt: NOW - 30 * DAY,
    updatedAt: NOW - 3 * HOUR,
    relevance: 0.84,
    draft: "About me: ",
  },
  {
    id: "maya",
    kind: "person",
    name: "Maya",
    role: "Your daughter",
    lead: [
      { text: "Maya is your daughter.", cites: ["birthday"] },
      { text: "She turns 12 on November 3.", cites: ["birthday"] },
    ],
    leadBy: { at: NOW - DAY, was: "Maya is your kid." },
    photo: { file: 7, caption: "Maya at the lake", source: chat(NOW - 2 * DAY) },
    ring: 1,
    facts: [
      fact("birthday", "Turns 12 on November 3", chat(NOW - 4 * DAY), { box: { label: "Birthday", value: "November 3" } }),
      fact("passport", "Passport renewal takes 20 working days", { kind: "errand", at: NOW - 6 * HOUR, task: "Checked the renewal times", site: "canada.ca" }),
    ],
    links: [
      { to: "you", label: "Her parent" },
      { to: "sam", label: "Her other parent" },
    ],
    createdAt: NOW - 20 * DAY,
    updatedAt: NOW - 2 * DAY,
    relevance: 0.62,
    draft: "About Maya: ",
  },
  {
    id: "sam",
    kind: "person",
    name: "Sam",
    role: "Your partner",
    lead: [{ text: "Sam is your partner." }],
    ring: 2,
    facts: [fact("shellfish", "Doesn’t eat shellfish", chat(NOW - 9 * DAY))],
    links: [],
    createdAt: NOW - 40 * DAY,
    updatedAt: NOW - 9 * DAY,
    relevance: 0.4,
    draft: "About Sam: ",
  },
];

const THINGS = [{ id: "lisbon", title: "Lisbon, Oct 12–15", state: "on", steps: [], at: NOW - DAY }] as unknown as Thing[];

/** The sample store, stood in for, and what was asked of it. */
function sampleSource(pages: readonly Page[] = PAGES) {
  const asked: string[] = [];
  let state = { pages, loading: false, undoable: null as { id: number; pageId: string; message: string } | null };
  const listeners = new Set<() => void>();
  const store: SampleStore = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => state,
    forget: (...args) => asked.push(`forget ${args.join(" ")}`),
    forgetPage: (id) => asked.push(`forgetPage ${id}`),
    undo: () => asked.push("undo"),
    dismissUndo: () => asked.push("dismissUndo"),
    load: (set) => asked.push(`load ${set}`),
  };
  const source = new SamplePages(store, { subscribe: () => () => undefined, getThings: () => THINGS });
  const set = (next: Partial<typeof state>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };
  return { source, asked, set };
}

/** A source with the parts `has` says, over `pages`, whatever fields those pages carry. */
function sourceOver(pages: readonly PageEntry[], has: PagesHas, samples = false): PagesSource {
  const state = { pages, loading: false };
  return { subscribe: () => () => undefined, getState: () => state, has, noun: samples ? "line" : "fact", samples };
}

/** Every string anywhere in `value`, functions called for no value. */
function sentences(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const each of value) sentences(each, out);
  else if (value !== null && typeof value === "object") for (const each of Object.values(value)) sentences(each, out);
  return out;
}

/** Everything every screen is handed about every page of `source`, with no line shown and with every line shown. */
function everything(source: PagesSource): { strings: string[]; views: ReturnType<typeof pageView>[]; panels: ReturnType<typeof panelView>[] } {
  const pages = held(source.getState().pages, source.has);
  const front = frontView(pages, false, source, NOW, NAME);
  const out: unknown[] = [front, indexSections(pages)];
  const views: ReturnType<typeof pageView>[] = [];
  const panels: ReturnType<typeof panelView>[] = [];
  for (const page of pages) {
    const all = new Set(page.lines.map((line) => line.id));
    const panel = panelView(page, pages, source, THINGS, NOW);
    const shut = pageView(page, pages, source, THINGS, new Set(), NOW, NAME);
    const open = pageView(page, pages, source, THINGS, all, NOW, NAME);
    views.push(shut, open);
    panels.push(panel);
    out.push(cardView(page, source), rowSecond(page, source), panel, shut, open, page.second, page.preview);
  }
  // what is drawn only from what came with a page's lines: the heading over them, the words under each
  return { strings: sentences(out), views, panels };
}

/** The words the design keeps out of every page a source of notes draws: each waits for the memory core. */
const CUT =
  /overview|\bsources?\b|histor|relevan|confiden|sensitive|used for|open loops?|where (?:i|each line|each) (?:learned|came)|learned|refreshed|last interaction|last changed|sample|preview|citation|reference|\btalk\b|export|markdown|in things|at a glance|about this page/i;

describe("the sample pages' source", () => {
  it("hands every sample page over with every part, dated lines, and the card's lines the sample screens drew", () => {
    const { source } = sampleSource();
    expect(source.has).toEqual(SAMPLE_HAS);
    expect(PAGES_PARTS.every((part) => source.has[part])).toBe(true);
    expect(source.samples).toBe(true);
    expect(source.noun).toBe("line");
    const [you, maya] = source.getState().pages;
    expect(maya).toMatchObject({ id: "maya", role: "Your daughter", photo: PAGES[1]?.photo, leadBy: PAGES[1]?.leadBy, relevance: 0.62, draft: "About Maya: " });
    expect(maya?.lines.map((line) => [line.id, line.at, line.source])).toEqual(PAGES[1]?.facts.map((each) => [each.id, each.source.at, each.source]));
    expect(maya?.links).toBe(PAGES[1]?.links);
    // when anything last happened: the newest of its lines, their uses, its picture and its own last change
    expect(maya?.at).toBe(NOW - 6 * HOUR);
    expect(you?.at).toBe(NOW - HOUR / 2);
    // "Your daughter · 2 lines", and the lead's news: its second sentence when the first only says who it is
    expect(maya?.second).toBe("Your daughter · 2 lines");
    expect(maya?.preview).toBe("She turns 12 on November 3.");
    expect(sampleEntry(PAGES[2] as Page).preview).toBe("Sam is your partner.");
  });

  it("keeps a page's entry while the page is the same, and the list while only the Undo changes", () => {
    const { source, set } = sampleSource();
    const first = source.getState();
    expect(source.getState()).toBe(first);
    set({ undoable: { id: 1, pageId: "maya", message: "Corrected" } });
    const second = source.getState();
    expect(second.undoable).toEqual({ id: 1, pageId: "maya", message: "Corrected" });
    expect(second.pages).toBe(first.pages);
    // one page changed: that page's entry is new, the others' are kept
    set({ pages: [PAGES[0] as Page, { ...(PAGES[1] as Page), name: "Maya R." }, PAGES[2] as Page] });
    const third = source.getState().pages;
    expect(third[0]).toBe(first.pages[0]);
    expect(third[1]).not.toBe(first.pages[1]);
    expect(third[2]).toBe(first.pages[2]);
  });

  it("does to the sample store what the screens ask, and nothing else", () => {
    const { source, asked } = sampleSource();
    source.does.forget("you", "aisle");
    source.does.forgetPage("sam");
    source.does.undo();
    source.does.dismissUndo();
    source.devLoad("imported");
    expect(asked).toEqual(["forget you aisle", "forgetPage sam", "undo", "dismissUndo", "load imported"]);
    expect(source.things.getThings()).toBe(THINGS);
  });

  it("is held to nothing: every sample page comes back as it was handed over", () => {
    const { source } = sampleSource();
    const pages = source.getState().pages;
    expect(held(pages, source.has)).toBe(pages);
  });

  it("says on the front what the sample screens said: the lede, the counts, Recently learned, Export and the footnote", () => {
    const { source } = sampleSource();
    const pages = source.getState().pages;
    const front = frontView(pages, false, source, NOW, NAME);
    expect(front.lede).toBe("I keep 2 pages about your life, each line with where I learned it. One changed this week.");
    expect(front.counts).toBe("3 pages");
    expect(front.globeLabel).toBe("Graph of your life: you at the front, 2 pages round you");
    expect(front.recent?.title).toBe("Recently learned");
    // the newest line of each page that isn't hidden, newest first: your Visa line stays out
    expect(front.recent?.lines.map(({ page, line }) => `${page.id}/${line.id}`)).toEqual(["you/aisle", "maya/passport", "sam/shellfish"]);
    expect(front.exportAll).toEqual({
      title: "Export all pages",
      hint: "Shares every page as Markdown. Sensitive lines stay out.",
      saves: "Saves every page as Markdown. Sensitive lines stay out.",
    });
    expect(front.footnote).toBe(`These pages are samples, so you can see how Mepedia works. ${previewNote(NAME)}`);
    expect(rowSecond(pages[0] as PageEntry, source)).toBe("What I keep in mind for you · 3 lines");
    expect(rowSecond(pages[1] as PageEntry, source)).toBe("Your daughter · 2 lines");
    expect(cardView(pages[1] as PageEntry, source)).toEqual({
      title: "Maya",
      second: "Your daughter · 2 lines",
      preview: "She turns 12 on November 3.",
      label: "Maya. Your daughter. 2 lines. She turns 12 on November 3.",
    });
    // and the sample empty state: the globe of you alone, with nothing said over it but that the pages are samples, under it
    const empty = frontView([], false, source, NOW, NAME);
    expect(empty.none).toBe(true);
    expect(empty.lede).toBeUndefined();
    expect(empty.globeLabel).toBe("Graph of your life: you, at its centre");
    expect(empty.footnote).toBe(previewNote(NAME));
  });

  it("says in the panel what the sample panel said", () => {
    const { source } = sampleSource();
    const pages = source.getState().pages;
    const panel = panelView(pages[1] as PageEntry, pages, source, THINGS, NOW);
    expect(panel.last).toBe("Last interaction 6h ago");
    expect(panel.role).toBe("Your daughter");
    expect(panel.overview).toEqual({ title: "Overview", refreshed: "Refreshed 2 days ago" });
    expect(panel.relevance).toEqual({ value: 0.62, about: "From how new and how sure my 2 lines about Maya are." });
    expect(panel.connections?.groups.map((group) => group.pages.map((each) => each.said))).toEqual([["You. Her parent", "Sam. Her other parent"]]);
    expect(panel.read).toEqual({ label: "Read article", hint: "Opens Maya’s page" });
    // the page has always said it with a plain space
    expect(pageView(pages[1] as PageEntry, pages, source, THINGS, new Set(), NOW, NAME).relevance?.about).toBe(
      "From how new and how sure my 2 lines about Maya are.",
    );
    const yours = panelView(pages[0] as PageEntry, pages, source, THINGS, NOW);
    expect(yours.loops?.items.map((loop) => loop.thing.id)).toEqual(["lisbon"]);
    expect(yours.relevance?.about).toBe("From how new and how sure my 3 lines about you are.");
  });

  it("labels your Sylo's page Sylo, not Your Sylo, in its panel and on its page", () => {
    const { source } = sampleSource();
    const pages = source.getState().pages;
    const sylo: PageEntry = { ...(pages[1] as PageEntry), name: "Max", own: "sylo" };
    expect(panelView(sylo, pages, source, THINGS, NOW).kind).toBe("Sylo");
    expect(pageView(sylo, pages, source, THINGS, new Set(), NOW, NAME).kind).toBe("Sylo");
  });

  it("labels the person's page Person, as any person's, and the built-in reference articles Guide, not Idea", () => {
    const { source } = sampleSource();
    const pages = source.getState().pages;
    const you = pages[0] as PageEntry;
    expect(panelView(you, pages, source, THINGS, NOW).kind).toBe("Person");
    expect(pageView(you, pages, source, THINGS, new Set(), NOW, NAME).kind).toBe("Person");
    const pod: PageEntry = { ...(pages[1] as PageEntry), kind: "concept", name: "Pod" };
    expect(panelView(pod, pages, source, THINGS, NOW).kind).toBe("Guide");
    expect(pageView(pod, pages, source, THINGS, new Set(), NOW, NAME).kind).toBe("Guide");
    // a concept of the person's own is still an Idea
    expect(panelView({ ...pod, name: "Slow mornings" }, pages, source, THINGS, NOW).kind).toBe("Idea");
  });

  it("says on a page what the sample page said: its kind line, Talk, Export, the lead, its box, Sources, history and relevance", () => {
    const { source } = sampleSource();
    const pages = source.getState().pages;
    const you = pageView(pages[0] as PageEntry, pages, source, THINGS, new Set(), NOW, NAME);
    expect(you.kindLine).toBe("What I keep in mind for you");
    expect(you.linesTitle).toBe("What I keep in mind");
    expect(you.hiddenNote).toBe("One line is sensitive, so it stays hidden until you show it.");
    expect(you.rows.map((row) => [row.line.id, row.sensitive, row.cite])).toEqual([
      ["annex", false, 1],
      ["visa", true, undefined],
      ["aisle", false, 2],
    ]);
    expect(you.sources?.refs.map((ref) => ref.label.replace(/\u00A0/g, " "))).toEqual([
      "Source 1. You, in Chat, Mon, Oct 12: “Maya turns 12 on Nov 3”",
      "Source 2. You corrected this, Mon, Oct 12",
    ]);
    expect(you.history?.latest?.label).toBe("Last changed 8:41 AM by you");
    expect(you.infobox?.loops.map((thing) => thing.id)).toEqual(["lisbon"]);
    expect(you.edits?.forgetPage).toBeUndefined();
    // shown, the sensitive line takes its number and its row in the history
    const shown = pageView(pages[0] as PageEntry, pages, source, THINGS, new Set(["visa"]), NOW, NAME);
    expect(shown.rows.map((row) => row.cite)).toEqual([1, 2, 3]);
    expect(shown.hiddenNote).toBeUndefined();
    const maya = pageView(pages[1] as PageEntry, pages, source, THINGS, new Set(), NOW, NAME);
    expect(maya.kindLine).toBe("Person · Your daughter");
    expect(maya.kindLabel).toBe("Person. Your daughter");
    expect(maya.talk).toMatchObject({ word: "Talk", label: "Talk to Sylo about this page", draft: "About Maya: " });
    expect(maya.exports?.hint).toBe("Shares this page as Markdown. Hidden sensitive lines stay out.");
    expect(maya.lead).toBe(true);
    expect(maya.leadBy).toBe("In your words, yesterday. Sylo’s overview is in its history.");
    // its two lines and its picture each came from somewhere
    expect(maya.meta).toBe("Updated 2 days ago · 3 sources");
    expect(maya.sections.map((section) => [section.title, section.rows.map((row) => row.line.id)])).toEqual([
      ["Everyday context", ["birthday"]],
      ["Current facts", ["passport"]],
    ]);
    expect(maya.about?.rows.map((row) => row.label)).toEqual(["Created", "Updated", "Sources", "Relevance"]);
    expect(maya.connections.flatMap((group) => group.pages).map((each) => each.said)).toEqual(["You. Her parent", "Sam. Her other parent"]);
    expect(maya.edits?.forgetPage).toMatchObject({ label: "Hold to forget Maya", ask: "Forget Maya?" });
    expect(maya.edits?.forgetPage?.body).toBe("Sylo forgets this page and its 2 lines, and every link to it. You can undo it on the map right after.");
    expect(maya.footnote).toBe(`A sample page, so you can see how Mepedia works. ${previewNote(NAME)}`);
  });
});

describe("pages worked out from facts", () => {
  it.each(PAGES_DEV_WORLDS)("%s: say none of the words the design cuts, on any page, card, panel or article, hidden lines shown or not", (world) => {
    const source = new DerivedPages({ subscribe: () => () => undefined, getNotes: () => devNotes(world, NOW) }, () => NOW);
    expect(source.has).toEqual(NO_PARTS);
    const { strings } = everything(source);
    expect(strings.length).toBeGreaterThan(5);
    expect(strings.filter((each) => CUT.test(each))).toEqual([]);
  });

  it.each(PAGES_DEV_WORLDS)("%s: hand no screen a part, a heading over nothing, or a way in to a screen that would be empty", (world) => {
    const source = new DerivedPages({ subscribe: () => () => undefined, getNotes: () => devNotes(world, NOW) }, () => NOW);
    const pages = source.getState().pages;
    const front = frontView(pages, false, source, NOW, NAME);
    expect(front.recent).toBeUndefined();
    expect(front.exportAll).toBeUndefined();
    expect(front.lede).toBeUndefined();
    expect(front.footnote).toBeUndefined();
    const { views, panels } = everything(source);
    for (const view of views) {
      expect(view.lead).toBe(false);
      for (const absent of [
        "talk",
        "exports",
        "leadBy",
        "infobox",
        "about",
        "hidden",
        "hiddenNote",
        "sources",
        "history",
        "relevance",
        "edits",
        "footnote",
      ] as const) {
        expect(view[absent], `${view.title} ${absent}`).toBeUndefined();
      }
      expect(view.rows.every((row) => row.source === undefined && !row.sensitive && row.cite === undefined)).toBe(true);
      expect(view.connections.flatMap((group) => group.pages).every((each) => each.label === undefined)).toBe(true);
      // one section of lines, called what they are
      expect(view.sections.map((section) => section.title)).toEqual(view.rows.length ? ["Facts"] : []);
    }
    for (const panel of panels) {
      for (const absent of ["role", "overview", "loops", "relevance"] as const) expect(panel[absent], `${panel.title} ${absent}`).toBeUndefined();
    }
  });

  it("say what a page of facts is: its kind and how many, its newest fact, when it was last noted, and the facts themselves", () => {
    const source = new DerivedPages({ subscribe: () => () => undefined, getNotes: () => devNotes("three", NOW) }, () => NOW);
    const pages = source.getState().pages;
    // Ana has two notes; Casa Lume's one is newer than Lisbon's
    expect(pages.map((page) => page.name)).toEqual(["You", "Ana", "Casa Lume", "Lisbon in May"]);
    const ana = pages[1] as PageEntry;
    expect(cardView(ana, source)).toEqual({
      title: "Ana",
      second: "Person · 2 facts",
      preview: "Ana likes the back room at Casa Lume",
      label: "Ana. Person · 2 facts. Ana likes the back room at Casa Lume",
    });
    expect(rowSecond(ana, source)).toBe("Person · 2 facts");
    const panel = panelView(ana, pages, source, [], NOW);
    expect(panel.last).toBe("Last noted 5h ago");
    expect(panel.kind).toBe("Person");
    expect(panel.connections?.groups.map((group) => [group.label, group.pages.map((each) => each.said)])).toEqual([["Connected place", ["Casa Lume"]]]);
    const view = pageView(ana, pages, source, [], new Set(), NOW, NAME);
    expect(view.kindLine).toBe("Person");
    expect(view.linesTitle).toBe("Facts");
    expect(view.rows.map((row) => row.line.text)).toEqual(["Ana likes the back room at Casa Lume", "Ana is vegetarian"]);
    expect(view.meta).toBe("Last noted 5h ago");
    expect(view.connections.flatMap((group) => group.pages).map((each) => [each.title, each.page.second])).toEqual([["Casa Lume", "Place · 1 fact"]]);
    // you: the notes that name no one, and nothing said of you that isn't so
    const you = pages[0] as PageEntry;
    expect(rowSecond(you, source)).toBe("2 facts");
    expect(pageView(you, pages, source, [], new Set(), NOW, NAME).rows.map((row) => row.line.text)).toEqual([
      "Takes coffee black",
      "Would rather fly in the morning",
    ]);
    const front = frontView(pages, false, source, NOW, NAME);
    // nothing explained over the globe: the pages say nothing a lede could stand behind
    expect(front.lede).toBeUndefined();
    expect(front.counts).toBe("4 pages");
  });

  it("count a single page and a single link as one, and the pages the globe leaves out as left out", () => {
    const one = new DerivedPages({ subscribe: () => () => undefined, getNotes: () => devNotes("one", NOW) }, () => NOW);
    expect(frontView(one.getState().pages, false, one, NOW, NAME).counts).toBe("2 pages");
    expect(frontView(one.getState().pages, false, one, NOW, NAME).globeLabel).toBe("Graph of your life: you at the front, 1 page round you");
    const over = new DerivedPages({ subscribe: () => () => undefined, getNotes: () => devNotes("over", NOW) }, () => NOW);
    const pages = over.getState().pages;
    expect(drawnPages(pages)).toHaveLength(61);
    expect(frontView(pages, false, over, NOW, NAME).counts).toBe("61 of 73 pages");
    // every page is in the index, drawn or not
    expect(indexSections(pages).reduce((sum, section) => sum + section.pages.filter((page) => page.id !== "you").length, 0)).toBe(72);
  });

  it("work the pages out again when the facts change, and not before", () => {
    let notes = devNotes("two", NOW);
    const listeners = new Set<() => void>();
    const source = new DerivedPages(
      {
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        getNotes: () => notes,
      },
      () => NOW,
    );
    const first = source.getState();
    expect(source.getState()).toBe(first);
    notes = devNotes("three", NOW);
    for (const listener of [...listeners]) listener();
    expect(source.getState()).not.toBe(first);
    expect(source.getState().pages).toHaveLength(4);
    expect(derivedEntries([], NOW).map((page) => page.id)).toEqual(["you"]);
  });
});

describe("a source held to what it says it has", () => {
  const rich = PAGES.map(sampleEntry);

  it("draws nothing of a part it says it hasn't, even from pages that carry every field", () => {
    const liar = sourceOver(rich, NO_PARTS);
    const pages = held(rich, liar.has);
    for (const page of pages) {
      for (const field of ["role", "lead", "leadBy", "photo", "things", "createdAt", "updatedAt", "relevance", "draft"] as const)
        expect(page[field], field).toBeUndefined();
      expect(page.lines.every((line) => Object.keys(line).sort().join() === "at,id,text")).toBe(true);
      expect(page.links.every((link) => link.label === undefined)).toBe(true);
    }
    const { strings } = everything(liar);
    expect(strings.filter((each) => CUT.test(each))).toEqual([]);
    // held once, the same page each time after
    expect(held(rich, liar.has)).toBe(pages);
    expect(heldPage(rich[1] as PageEntry, liar.has)).toBe(pages[1]);
  });

  it.each(["role", "lead", "leadBy", "photo", "things", "createdAt", "updatedAt", "relevance", "draft"] as const)(
    "takes %s off a page that carries nothing else it shouldn't",
    (field) => {
      const maya = rich[1] as PageEntry;
      const bare: PageEntry = {
        id: maya.id,
        kind: maya.kind,
        name: maya.name,
        ring: maya.ring,
        lines: [],
        links: [],
        at: maya.at,
        second: "",
        preview: "",
        [field]: maya[field],
      };
      expect(heldPage(bare, NO_PARTS)[field]).toBeUndefined();
      expect(heldPage(bare, SAMPLE_HAS)).toBe(bare);
    },
  );

  it.each(["source", "used", "confidence", "sensitive", "box"] as const)("takes a line's %s off a page that carries nothing else it shouldn't", (field) => {
    const line = (rich[0] as PageEntry).lines.find((each) => each[field] !== undefined) as PageEntry["lines"][number];
    const bare: PageEntry = {
      id: "you",
      kind: "person",
      name: "You",
      ring: 1,
      lines: [{ id: line.id, text: line.text, at: line.at, [field]: line[field] }],
      links: [],
      at: 0,
      second: "",
      preview: "",
    };
    expect(heldPage(bare, NO_PARTS).lines[0]?.[field]).toBeUndefined();
    expect(heldPage(bare, SAMPLE_HAS)).toBe(bare);
  });

  it("keeps the id your Sylo gave a page and how much it matters when a part it lacks is cut from the page, so its picture is still found", () => {
    const sensitive: PageEntry = {
      id: "ana",
      kind: "person",
      name: "Ana",
      ring: 1,
      lines: [{ id: "n1", text: "Ana is ill", at: 0, sensitive: true }],
      links: [],
      at: 0,
      second: "",
      preview: "",
      serverId: "AAAAAAAAAAAAAAAAAAAAAA",
      importance: 70,
      importanceBy: "you",
    };
    const cut = heldPage(sensitive, NO_PARTS);
    expect(cut).not.toBe(sensitive);
    expect(cut.lines[0]?.sensitive).toBeUndefined();
    expect(cut).toMatchObject({ serverId: "AAAAAAAAAAAAAAAAAAAAAA", importance: 70, importanceBy: "you" });
  });

  it("says nothing of a part the source hasn't even from a page handed to it unheld: Recently learned, the Overview, open loops", () => {
    const none = sourceOver(rich, NO_PARTS);
    expect(frontView(rich, false, none, NOW, NAME).recent).toBeUndefined();
    const panel = panelView(rich[0] as PageEntry, rich, none, THINGS, NOW);
    expect(panel.overview).toBeUndefined();
    expect(panel.loops).toBeUndefined();
    expect(panel.relevance).toBeUndefined();
    expect(panel.connections?.groups.flatMap((group) => group.pages).every((each) => each.label === undefined)).toBe(true);
  });

  /** What a view shows of each part, where it shows it. */
  const shows: Record<PagesPart, (page: PageEntry, source: PagesSource) => boolean> = {
    lead: (page, source) => {
      const view = pageView(page, held(rich, source.has), source, THINGS, new Set(), NOW, NAME);
      return view.lead && panelView(page, held(rich, source.has), source, THINGS, NOW).overview !== undefined;
    },
    infobox: (page, source) => {
      const view = pageView(page, held(rich, source.has), source, THINGS, new Set(), NOW, NAME);
      return view.infobox !== undefined && view.about !== undefined;
    },
    photos: (page) => page.photo !== undefined,
    roles: (page, source) => panelView(page, held(rich, source.has), source, THINGS, NOW).role !== undefined,
    relationLabels: (page, source) =>
      pageView(page, held(rich, source.has), source, THINGS, new Set(), NOW, NAME).connections.some((group) =>
        group.pages.some((each) => each.label !== undefined),
      ),
    sources: (page, source) => {
      const view = pageView(page, held(rich, source.has), source, THINGS, new Set(), NOW, NAME);
      return (
        view.sources !== undefined &&
        view.rows.some((row) => row.source !== undefined) &&
        frontView(held(rich, source.has), false, source, NOW, NAME).recent !== undefined
      );
    },
    // a written article's references: the sample pages have none of their own, so one is handed over with the page
    citations: (page, source) =>
      writtenView({ ...page, article: page.article ?? WRITTEN }, held(rich, source.has), source, WRITTEN_CONTEXT, NOW, NAME)?.refs !== undefined,
    history: (page, source) => pageView(page, held(rich, source.has), source, THINGS, new Set(), NOW, NAME).history !== undefined,
    sensitive: (_page, source) => {
      const you = held(rich, source.has)[0] as PageEntry;
      return pageView(you, held(rich, source.has), source, THINGS, new Set(), NOW, NAME).hiddenNote !== undefined;
    },
    relevance: (page, source) => panelView(page, held(rich, source.has), source, THINGS, NOW).relevance !== undefined,
    loops: (_page, source) => {
      const you = held(rich, source.has)[0] as PageEntry;
      return panelView(you, held(rich, source.has), source, THINGS, NOW).loops !== undefined;
    },
    talk: (page, source) => pageView(page, held(rich, source.has), source, THINGS, new Set(), NOW, NAME).talk !== undefined,
    export: (page, source) =>
      pageView(page, held(rich, source.has), source, THINGS, new Set(), NOW, NAME).exports !== undefined &&
      frontView(held(rich, source.has), false, source, NOW, NAME).exportAll !== undefined,
  };

  it.each(PAGES_PARTS)("draws %s only where the source has it, and nothing else with it", (part) => {
    const only = sourceOver(rich, { ...NO_PARTS, [part]: true });
    const maya = held(rich, only.has)[1] as PageEntry;
    for (const other of PAGES_PARTS) expect(shows[other](maya, only), `${other} with only ${part}`).toBe(other === part);
    // and every part with all of them
    const all = sourceOver(rich, SAMPLE_HAS, true);
    expect(shows[part](held(rich, all.has)[1] as PageEntry, all)).toBe(true);
  });
});

describe("a written article, held to the parts that draw it", () => {
  const page: PageEntry = { ...(PAGES.map(sampleEntry)[1] as PageEntry), article: WRITTEN };
  it("is dropped for a source with none of lead, infobox or citations, and kept for any one of them", () => {
    expect(heldPage(page, NO_PARTS).article).toBeUndefined();
    expect(heldPage(page, { ...NO_PARTS, roles: true, relationLabels: true }).article).toBeUndefined();
    for (const part of ["lead", "infobox", "citations"] as const) expect(heldPage(page, { ...NO_PARTS, [part]: true }).article, part).toBe(WRITTEN);
    // a page with nothing but its article, handed to a source that draws none of it
    const bare: PageEntry = { id: "s-x", kind: "person", name: "X", ring: 1, lines: [], links: [], at: 0, second: "", preview: "", article: WRITTEN };
    expect(heldPage(bare, NO_PARTS).article).toBeUndefined();
    expect(heldPage(bare, { ...NO_PARTS, lead: true })).toBe(bare);
  });
});

describe("each part's own check, behind the holding", () => {
  // the hook holds every page to its source's parts first (`held`), so a view's own check of a part was never tried alone: these try it
  const rich = PAGES.map(sampleEntry);
  const none = sourceOver(rich, NO_PARTS);
  const maya = rich[1] as PageEntry;

  it("offers Talk only where the source has it, even for a page handed over with a draft", () => {
    expect(maya.draft).toBe("About Maya: ");
    expect(pageView(maya, rich, none, THINGS, new Set(), NOW, NAME).talk).toBeUndefined();
  });

  it("says what a related page is only where the source has relation labels, even from links that carry one", () => {
    const related = pageView(maya, rich, none, THINGS, new Set(), NOW, NAME).connections.flatMap((group) => group.pages);
    expect(related.map((each) => each.title)).toEqual(["You", "Sam"]);
    expect(related.map((each) => each.label)).toEqual([undefined, undefined]);
  });

  it("numbers no citation where lines say nothing of where they came from, not even a picture's", () => {
    const pictures = sourceOver(rich, { ...NO_PARTS, photos: true, infobox: true });
    const pages = held(rich, pictures.has);
    const view = pageView(pages[1] as PageEntry, pages, pictures, THINGS, new Set(), NOW, NAME);
    expect(view.infobox?.photo).toBeDefined();
    expect(view.numberOf("photo")).toBeUndefined();
    expect(view.sources).toBeUndefined();
  });

  it("counts a page's lines in its source's own word where it also says what a page is to you", () => {
    const roles = sourceOver(rich, { ...NO_PARTS, roles: true });
    const pages = held(rich, roles.has);
    expect(rowSecond(pages[0] as PageEntry, roles)).toBe("What I keep in mind for you · 3\u00A0facts");
    expect(cardView(pages[1] as PageEntry, roles).label).toBe("Maya. Your daughter. 2\u00A0facts. She turns 12 on November 3.");
  });

  it("reads the things of open loops only where the source has loops", () => {
    const things = { subscribe: () => () => undefined, getThings: () => THINGS };
    expect(pageThings({ has: NO_PARTS, things })).toBeUndefined();
    expect(pageThings({ has: { ...NO_PARTS, loops: true }, things })).toBe(things);
  });

  it("opens a page's lines at first where asked, and always where they are all the page has", () => {
    expect(linesStartOpen(SAMPLE_HAS, false)).toBe(false);
    expect(linesStartOpen(SAMPLE_HAS, true)).toBe(true);
    expect(linesStartOpen(NO_PARTS, false)).toBe(true);
    expect(linesStartOpen({ ...SAMPLE_HAS, sources: false }, false)).toBe(true);
  });
});

describe("parts a later source turns on alone", () => {
  // the seam an article source will use: a source with a lead, or an export, and not every other part, says only what it has
  const rich = PAGES.map(sampleEntry);

  it("says when a lead was refreshed where the source has leads, whether or not it has an infobox", () => {
    const leads = sourceOver(rich, { ...NO_PARTS, lead: true });
    const pages = held(rich, leads.has);
    expect(panelView(pages[1] as PageEntry, pages, leads, THINGS, NOW).overview).toEqual({ title: "Overview", refreshed: "Refreshed 2 days ago" });
  });

  it("says what an export holds from the parts the source has: no overview and no sources it hasn't, and its own word for a line", () => {
    const exports = sourceOver(rich, { ...NO_PARTS, export: true });
    const pages = held(rich, exports.has);
    const view = pageView(pages[1] as PageEntry, pages, exports, THINGS, new Set(), NOW, NAME);
    expect(view.exports?.save).toBe(
      "The page as you see it: 2 facts, as Markdown any notes app reads. Nothing leaves this browser until you save or paste it.",
    );
    // the sample pages' words stay as they were
    const all = sourceOver(rich, SAMPLE_HAS, true);
    expect(pageView(rich[1] as PageEntry, rich, all, THINGS, new Set(), NOW, NAME).exports?.save).toBe(
      "The article as you see it: the overview, 2 lines and where each came from, as Markdown any notes app reads. Nothing leaves this browser until you save or paste it.",
    );
  });

  it("says forgetting a page removes its lines in the source's own word", () => {
    const notes: PagesSource = { ...sourceOver(rich, NO_PARTS), does: { forget() {}, forgetPage() {}, undo() {}, dismissUndo() {} } };
    const pages = held(rich, notes.has);
    expect(pageView(pages[1] as PageEntry, pages, notes, THINGS, new Set(), NOW, NAME).edits?.forgetPage?.hint).toBe(
      "Removes this page and its facts. You can undo it on the map.",
    );
  });
});

/** A list of `notes` as a source that can change them (nothing here is sent): what a build with a backend's pages stand on. */
function listOf(notes: readonly AboutNote[]): NotedSource {
  const state: NotedState = { status: "ready", lines: notes.map((note) => ({ ...note, by: note.by ?? ("sylo" as const) })), more: false };
  const does = { forgetMany() {} } as unknown as NotedDoes;
  return { subscribe: () => () => undefined, getState: () => state, loadMore: () => undefined, refresh: () => Promise.resolve(), does };
}

describe("the pages of a build with a backend: over the list itself", () => {
  const live = (world: (typeof PAGES_DEV_WORLDS)[number]) => new NotedPages(listOf(devNotes(world, NOW)), { now: () => NOW });

  it.each(PAGES_DEV_WORLDS)("%s: say none of the words the design cuts, on any page, card, panel, article, fact row or forget", (world) => {
    const source = live(world);
    expect(source.has).toEqual(NO_PARTS);
    const { strings } = everything(source);
    const pages = source.getState().pages;
    const lines = source.notes.getState().lines;
    const more = [
      ...rowsOf(lines, NOW, NAME).flatMap((row) => [row.text, row.meta, row.label, row.origin]),
      ...pages.flatMap((page) => sentences(forgetNotesView(page, pages, source) ?? {})),
      behindWords(source, { read: 50, total: 120 }, NAME),
      ...(["forgotten", "forgotten_late", "put_back"] as const).flatMap((kind) => [
        saidWords({ seq: 1, kind, count: 1 }).words,
        saidWords({ seq: 1, kind, count: 3 }).words,
      ]),
      rowDoingWords({ kind: "forgetting" }, NAME).words,
      rowDoingWords({ kind: "failed", what: "forget", why: "changed" }, NAME).words,
    ];
    expect(strings.length).toBeGreaterThan(5);
    expect([...strings, ...more].filter((each) => CUT.test(each))).toEqual([]);
  });

  it("draws a page's lines from the list's facts, by the same ids, and offers nothing a sample page does", () => {
    const source = live("three");
    const pages = source.getState().pages;
    const ana = pages.find((page) => page.name === "Ana") as PageEntry;
    const ids = new Set(source.notes.getState().lines.map((line) => line.id));
    expect(ana.lines.every((line) => ids.has(line.id))).toBe(true);
    const view = pageView(ana, pages, source, THINGS, new Set(), NOW, NAME);
    // the list's own row does what is done to a note: no sample edits, no Undo on the map
    expect(view.edits).toBeUndefined();
    expect(view.linesTitle).toBe("Facts");
    expect(view.forgetNotes?.lines).toEqual(ana.lines.map((line) => line.id));
  });
});

describe("the tab's front over a list's facts: the globe, always", () => {
  const source = (world: (typeof PAGES_DEV_WORLDS)[number]) => new NotedPages(listOf(devNotes(world, NOW)), { now: () => NOW }).getState().pages;

  it("draws you at the centre with nothing else where no fact names a subject, and says nothing over it", () => {
    const none = new NotedPages(listOf(devNotes("none", NOW)), { now: () => NOW });
    const pages = none.getState().pages;
    // the notes that name no one are yours: your page holds them, and it is the globe's one pin
    expect(drawnPages(pages).map((page) => page.id)).toEqual(["you"]);
    expect((pages[0] as PageEntry).lines.length).toBeGreaterThan(0);
    const front = frontView(pages, false, none, NOW, NAME);
    expect(front.none).toBe(true);
    expect(front.lede).toBeUndefined();
    expect(front.globeLabel).toBe("Graph of your life: you, at its centre");
    // and the index has nothing to list: no section of you alone
    expect(indexSections(pages)).toEqual([]);
  });

  it("lists your page once it has an article of its own (the seed's), and still never for notes alone", () => {
    const entry = (over: Partial<PageEntry>): PageEntry => ({
      id: "you",
      kind: "person",
      name: "Maya",
      ring: 1,
      lines: [],
      links: [],
      at: 0,
      second: "",
      preview: "",
      ...over,
    });
    const lead = [{ text: "You started your Sylo.", cites: [] }] as unknown as PageEntry["lead"];
    expect(indexSections([entry({})])).toEqual([]);
    const sections = indexSections([entry({ lead }), entry({ id: "ana", name: "Ana", ring: 2 })]);
    expect(sections.map((section) => section.pages.map((page) => page.name))).toEqual([["Maya", "Ana"]]);
    expect(indexSections([entry({ lead })]).map((section) => section.id)).toEqual(["people"]);
  });

  it("lets go of a group chip once that group has no page left, so the index never reads empty with pages in it and no chip to clear", () => {
    const entry = (id: string, kind: PageEntry["kind"]): PageEntry => ({ id, kind, name: id, ring: 2, lines: [], links: [], at: 0, second: "", preview: "" });
    const pages = [entry("you", "person"), entry("ana", "person"), entry("lisbon", "place")];
    expect(indexFocus(pages, "places")).toBe("places");
    expect(indexFocus(pages, null)).toBeNull();
    // the only place was forgotten: the Places chip is gone, so the index goes back to every page
    const left = pages.filter((page) => page.id !== "lisbon");
    expect(indexSections(left, "places")).toEqual([]);
    expect(indexFocus(left, "places")).toBeNull();
    expect(indexSections(left, indexFocus(left, "places")).map((section) => section.id)).toEqual(["people"]);
  });

  it("draws you alone over no facts at all, and over pages that have no page of yours", () => {
    const empty = new NotedPages(listOf([]), { now: () => NOW });
    expect(drawnPages(empty.getState().pages).map((page) => page.id)).toEqual(["you"]);
    // the sample pages' empty set has no page of yours: the globe draws you all the same, with nothing on your page, the same each time
    const drawn = drawnPages([]);
    expect(drawn.map((page) => [page.id, page.lines.length])).toEqual([["you", 0]]);
    const same: readonly PageEntry[] = [];
    expect(drawnPages(same)).toBe(drawnPages(same));
  });

  it("grows as subjects come: you, then each page a fact names", () => {
    expect(drawnPages(source("one")).map((page) => page.id === "you")).toEqual([true, false]);
    expect(drawnPages(source("three")).length).toBeGreaterThan(2);
    // the same list back where nothing is left out or added
    const pages = source("three");
    expect(drawnPages(pages)).toBe(pages);
  });
});

describe("forgetting a page of facts", () => {
  const shared = new NotedPages(listOf(devNotes("three", NOW)), { now: () => NOW });
  const pages = shared.getState().pages;
  const named = (name: string) => pages.find((page) => page.name === name) as PageEntry;

  it("says how many facts go, and which other pages lose one with them, before anything goes", () => {
    expect(forgetNotesView(named("Ana"), pages, shared)).toEqual({
      label: "Hold to forget Ana",
      action: "Forget Ana",
      hint: "Forgets the 2 facts that name Ana.",
      ask: "Forget Ana?",
      body: "The 2 facts that name Ana go, and so does this page. One of them also names Casa Lume, so it leaves that page too.",
      lines: ["t0", "t1"],
    });
    expect(forgetNotesView(named("Casa Lume"), pages, shared)?.body).toBe(
      "The one fact that names Casa Lume goes, and so does this page. It also names Ana, so it leaves that page too.",
    );
    expect(forgetNotesView(named("Lisbon in May"), pages, shared)?.body).toBe("The one fact that names Lisbon in May goes, and so does this page.");
  });

  it("says a page's older facts not read yet stay, where the read stopped part-way", () => {
    expect(forgetNotesView(named("Ana"), pages, shared, { read: 150, total: 400 })?.body).toBe(
      "Of the 150\u00A0facts read so far, the 2 that name Ana go. Facts not read yet stay, so this page may stay too. One of them also names Casa Lume, so it leaves that page too.",
    );
    expect(forgetNotesView(named("Lisbon in May"), pages, shared, { read: 150 })?.body).toMatch(
      /^Of the 150\u00A0facts read so far, the one that names Lisbon in May goes\. Facts not read yet stay, so this page may stay too\./,
    );
  });

  it("hands the page view the same sentence, read part-way or not", () => {
    const ana = named("Ana");
    expect(pageView(ana, pages, shared, [], new Set(), NOW, NAME, { read: 150 }).forgetNotes?.body).toMatch(/^Of the 150\u00A0facts read so far/);
    expect(pageView(ana, pages, shared, [], new Set(), NOW, NAME).forgetNotes?.body).toMatch(/^The 2 facts that name Ana go/);
  });

  it("counts every fact shared, and names two other pages, then how many more", () => {
    const many = new NotedPages(
      listOf([
        {
          id: "a",
          text: "You know Ana and Rui and Bea",
          at: NOW,
          about: [
            { name: "Ana", kind: "person" },
            { name: "Rui", kind: "person" },
            { name: "Bea", kind: "person" },
          ],
        },
        {
          id: "b",
          text: "b",
          at: NOW - 1,
          by: "you",
          about: [
            { name: "Ana", kind: "person" },
            { name: "Porto", kind: "place" },
          ],
        },
        {
          id: "c",
          text: "You know Ana and Caio",
          at: NOW - 2,
          about: [
            { name: "Ana", kind: "person" },
            { name: "Caio", kind: "person" },
          ],
        },
        { id: "d", text: "d", at: NOW - 3, about: [{ name: "Ana", kind: "person" }] },
      ]),
      { now: () => NOW },
    );
    const all = many.getState().pages;
    expect(forgetNotesView(all.find((page) => page.name === "Ana") as PageEntry, all, many)?.body).toMatch(
      /^The 4 facts that name Ana go, and so does this page\. 3 of them also name \w+, \w+ and 2 more, so they leave those pages too\./,
    );
  });

  it("is offered nowhere a source can't forget a fact, and never for your own page", () => {
    expect(forgetNotesView(pages[0] as PageEntry, pages, shared)).toBeUndefined();
    const readOnly = new DerivedPages({ subscribe: () => () => undefined, getNotes: () => devNotes("three", NOW) }, () => NOW);
    const derived = readOnly.getState().pages;
    expect(forgetNotesView(derived.find((page) => page.name === "Ana") as PageEntry, derived, readOnly)).toBeUndefined();
    // and the sample pages keep their own forget, with Undo on the map
    expect(pageView(named("Ana"), pages, shared, THINGS, new Set(), NOW, NAME).edits?.forgetPage).toBeUndefined();
  });
});

describe("a read of the facts that stopped part-way", () => {
  it("says how many facts the globe is drawn from, of how many, and nothing once every fact is in", () => {
    const source = new NotedPages(listOf(devNotes("three", NOW)), { now: () => NOW });
    const pages = source.getState().pages;
    expect(frontView(pages, false, source, NOW, NAME, { read: 50, total: 120 }).behind).toBe(
      "Showing the 50 of 120\u00A0facts loaded so far. The rest are on their way.",
    );
    expect(frontView(pages, false, source, NOW, NAME, { read: 50 }).behind).toBe("Showing the 50\u00A0facts loaded so far. The rest are on their way.");
    expect(frontView(pages, false, source, NOW, NAME).behind).toBeUndefined();
    // and never over bones
    expect(frontView(pages, true, source, NOW, NAME, { read: 50 }).behind).toBeUndefined();
  });
});

describe("a page's route opened before every fact is read", () => {
  const pages = derivedEntries([{ id: "1", text: "Ana lives in Porto and is your friend", at: NOW, about: [{ name: "Ana", kind: "person" }] }], NOW);
  const ana = pages.find((page) => page.name === "Ana");

  it("shows the page where it is among the facts read, read on or not", () => {
    expect(pageShows(ana, true, false)).toBe("page");
    expect(pageShows(ana, false, false)).toBe("page");
    expect(pageShows(ana, false, true)).toBe("page");
  });

  it("shows its bones while the first read is on its way, and says it isn't here only once the facts are read", () => {
    expect(pageShows(undefined, true, false)).toBe("waits");
    expect(pageShows(undefined, false, false)).toBe("missing");
  });

  it("never says a page isn't here when the facts couldn't be read: offline, unanswered, sealed, or stopped part-way (review)", () => {
    expect(pageShows(undefined, false, true)).toBe("unread");
    expect(pageShows(undefined, true, true)).toBe("waits");
  });

  it("takes the facts as unread where none came, or a read stopped part-way, and as read once a list is held (review)", () => {
    for (const status of ["unreachable", "offline", "locked", "busy", "unavailable"] as const) expect(notesUnread(status, 0, undefined), status).toBe(true);
    for (const status of ["ready", "loadingMore", "checking"] as const) expect(notesUnread(status, 0, undefined), status).toBe(false);
    // a list held from before, gone offline: what it held is what was read
    expect(notesUnread("offline", 12, undefined)).toBe(false);
    expect(notesUnread("ready", 50, { read: 50, total: 120 })).toBe(true);
  });
});

describe("the front's shape while the first read is on its way (frontShape)", () => {
  it("is what the read answered once it has: you alone where no page but yours, else a world", () => {
    expect(frontShape({ loading: false, none: true, wasWorld: true })).toBe("alone");
    expect(frontShape({ loading: false, none: false, wasWorld: false })).toBe("world");
  });

  it("keeps the shape the front had last time while it reads, so the globe never moves when the read lands", () => {
    expect(frontShape({ loading: true, none: false, wasWorld: true })).toBe("world");
    expect(frontShape({ loading: true, none: false, wasWorld: false })).toBe("alone");
  });

  it("is you alone while it reads on a first open (nothing remembered): a new Mepedia is the quiet globe", () => {
    expect(frontShape({ loading: true, none: false, wasWorld: undefined })).toBe("alone");
  });
});

describe("the globe of you alone where the facts weren't read (frontUnread)", () => {
  it("says why in a word where none came, so an unread Mepedia never passes for an empty one", () => {
    expect(frontUnread("offline", 0, "Sylo")).toBe("Not connected");
    expect(frontUnread("unreachable", 0, "Sylo")).toBe("Not connected");
    expect(frontUnread("locked", 0, "Sylo")).toBe("Sylo is sealed");
    expect(frontUnread("busy", 0, "Sylo")).toBe("Sylo is busy");
    expect(frontUnread("unavailable", 0, "Sylo")).toBe("Not available yet");
  });

  it("says nothing where the list was read (empty or not), or where facts are held from before the connection went", () => {
    expect(frontUnread("ready", 0, "Sylo")).toBeUndefined();
    expect(frontUnread("checking", 0, "Sylo")).toBeUndefined();
    expect(frontUnread("loadingMore", 3, "Sylo")).toBeUndefined();
    expect(frontUnread("offline", 12, "Sylo")).toBeUndefined();
  });

  it("says nothing while the first read is on its way (the quiet globe is the whole of loading)", () => {
    expect(frontUnread("loading", 0, "Sylo")).toBeUndefined();
  });
});
