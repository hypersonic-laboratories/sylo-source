// The sample-data build's lines: the sample pages' facts as the list of lines draws them, a page at a time. The source only reads: it
// has nothing to do to a line, so the list offers nothing to press. (A build with a backend's source is ./live, tested in ./live.test.)
import { describe, expect, it, vi } from "vitest";

import { IMPORTED } from "../refs";
import type { Fact, Page, Source } from "../types";

import { SAMPLE_PAGE, SampleNoted, sampleLines } from "./sample";
import type { NotedSource } from "./source";
import { notedView } from "./view";

const NOW = new Date(2026, 9, 12, 9, 41, 0).getTime();
const HOUR = 3_600_000;

function fact(id: string, text: string, source: Source, more: Partial<Fact> = {}): Fact {
  return { id, text, source, confidence: 1, ...more };
}

function page(id: string, facts: Fact[]): Page {
  return { id, kind: "person", name: id, role: "", lead: [], ring: 1, facts, links: [], createdAt: NOW, updatedAt: NOW, relevance: 1, draft: "" };
}

const chat = (at: number): Source => ({ kind: "chat", at, quote: "what you said", mark: "said", reply: "what it answered" });

const PAGES: Page[] = [
  page("you", [
    fact("coffee", "Takes coffee black", chat(NOW - 5 * HOUR)),
    fact("penicillin", "Allergic to penicillin", { kind: "you", at: NOW - 2 * HOUR }),
    fact("address", "Lives at 14 Mill Road", chat(NOW - HOUR), { sensitive: true }),
    fact("fridays", "Works from home on Fridays", { kind: "app", at: NOW - 3 * HOUR, app: "another app", item: IMPORTED }),
  ]),
  page("maya", [
    fact("cello", "Cello lessons on Wednesdays at 4:30 PM", { kind: "you", at: NOW - 4 * HOUR, was: "Cello lessons on Tuesdays" }),
    fact("school", "School finishes at 3:15 PM", { kind: "app", at: NOW - 6 * HOUR, app: "Calendar", item: "School day" }),
    fact("passport", "Passport renewal takes 20 working days", { kind: "errand", at: NOW - 7 * HOUR, task: "Checked the renewal times", site: "canada.ca" }),
  ]),
];

/** The sample store, stood in for: pages that can be swapped, and whoever is listening. */
function store(pages: readonly Page[]) {
  let held = pages;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getPages: () => held,
    set: (next: readonly Page[]) => {
      held = next;
      for (const listener of listeners) listener();
    },
    listeners,
  };
}

/** The sample page "maya" as the one subject its lines name (a person's page, named as its id here). */
const MAYA = { name: "maya", kind: "person" } as const;

describe("the sample pages' lines", () => {
  it("are every line that isn't sensitive, newest first, each with who wrote it", () => {
    expect(sampleLines(PAGES)).toEqual([
      { id: "you/penicillin", text: "Allergic to penicillin", at: NOW - 2 * HOUR, by: "you" },
      { id: "you/fridays", text: "Works from home on Fridays", at: NOW - 3 * HOUR, by: "import", from: "another app", batch: `another app-${NOW - 3 * HOUR}` },
      { id: "maya/cello", text: "Cello lessons on Wednesdays at 4:30 PM", at: NOW - 4 * HOUR, by: "you", changed: NOW - 4 * HOUR, about: [MAYA] },
      { id: "you/coffee", text: "Takes coffee black", at: NOW - 5 * HOUR, by: "sylo" },
      { id: "maya/school", text: "School finishes at 3:15 PM", at: NOW - 6 * HOUR, by: "sylo", about: [MAYA] },
      { id: "maya/passport", text: "Passport renewal takes 20 working days", at: NOW - 7 * HOUR, by: "sylo", about: [MAYA] },
    ]);
  });

  it("say who or what each is about: its page, by name and kind, and nothing for a line on your own page", () => {
    const lines = sampleLines(PAGES);
    expect(lines.filter((line) => line.id.startsWith("you/")).every((line) => line.about === undefined)).toBe(true);
    // your own page names nothing whatever it is called
    const yours = { ...page("you", [fact("tea", "Takes tea", chat(NOW))]), name: "Sam Rivera" };
    expect(sampleLines([yours])[0]?.about).toBeUndefined();
    expect(lines.filter((line) => line.id.startsWith("maya/")).map((line) => line.about)).toEqual([[MAYA], [MAYA], [MAYA]]);
    // a page whose name no subject can have (a line break in it) names nothing
    const odd = { ...page("odd", [fact("x", "One", chat(NOW))]), name: "Two\nlines", kind: "place" as const };
    expect(sampleLines([odd])[0]?.about).toBeUndefined();
  });

  it("leave a sensitive line out, as its page keeps it hidden", () => {
    expect(JSON.stringify(sampleLines(PAGES))).not.toContain("Mill Road");
  });

  it("give every line an id of its own, and the same order however the pages come", () => {
    const lines = sampleLines(PAGES);
    expect(new Set(lines.map((line) => line.id)).size).toBe(lines.length);
    expect(sampleLines([...PAGES].reverse())).toEqual(lines);
    const twins = [page("a", [fact("x", "One", chat(NOW)), fact("y", "Two", chat(NOW))]), page("b", [fact("x", "Three", chat(NOW))])];
    expect(sampleLines(twins).map((line) => line.id)).toEqual(["a/x", "a/y", "b/x"]);
    expect(sampleLines([...twins].reverse()).map((line) => line.id)).toEqual(["a/x", "a/y", "b/x"]);
  });

  it("draw as the list: read, in their sections, with the words a line by you or brought in carries", () => {
    const source: NotedSource = new SampleNoted(store(PAGES));
    const view = notedView(source.getState(), { name: "Sylo", now: NOW });
    expect(view.notice).toBeUndefined();
    expect(view.count).toBe("6 facts");
    expect(view.sections.map((section) => section.title)).toEqual(["Recently learned"]);
    expect(view.sections[0]?.rows.map((row) => row.meta.replaceAll("\u00A0", " "))).toEqual([
      "You wrote this · Today, 7:41 AM",
      "Brought in from another app · Today, 6:41 AM",
      "You wrote this · Today, 5:41 AM",
      "Today, 4:41 AM",
      "Today, 3:41 AM",
      "Today, 2:41 AM",
    ]);
    // a source that only reads: nothing can be changed, and no reason is given for a control that isn't there
    expect(source.does).toBeUndefined();
    expect(view.canChange).toBe(false);
    expect(view.cant).toBeUndefined();
  });
});

describe("the sample source", () => {
  const many = (count: number) => [
    page(
      "you",
      Array.from({ length: count }, (_, index) => fact(`f${index}`, `Line ${index}`, chat(NOW - index * HOUR))),
    ),
  ];

  it("is always read, and hands its lines over a page at a time", () => {
    const source = new SampleNoted(store(many(SAMPLE_PAGE * 2 + 5)));
    const heard = vi.fn();
    source.subscribe(heard);
    expect(source.getState()).toMatchObject({ status: "ready", more: true });
    expect(source.getState().lines).toHaveLength(SAMPLE_PAGE);
    source.loadMore();
    expect(source.getState().lines).toHaveLength(SAMPLE_PAGE * 2);
    expect(source.getState().more).toBe(true);
    source.loadMore();
    expect(source.getState().lines).toHaveLength(SAMPLE_PAGE * 2 + 5);
    expect(source.getState().more).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
    // nothing older is left: asking again changes nothing and tells nobody
    source.loadMore();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(source.getState().lines.map((line) => line.text)).toEqual(Array.from({ length: SAMPLE_PAGE * 2 + 5 }, (_, index) => `Line ${index}`));
  });

  it("hands back the same state until something changes, so a screen has nothing to draw again", () => {
    const source = new SampleNoted(store(PAGES));
    expect(source.getState()).toBe(source.getState());
  });

  it("follows the sample pages as they change, and stops hearing when the screen leaves", () => {
    const pages = store(PAGES);
    const source = new SampleNoted(pages);
    const heard = vi.fn();
    const leave = source.subscribe(heard);
    const before = source.getState();
    pages.set([page("you", [fact("new", "Noted since", chat(NOW))]), ...PAGES]);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(source.getState()).not.toBe(before);
    expect(source.getState().lines[0]).toMatchObject({ id: "you/new", text: "Noted since" });
    leave();
    expect(pages.listeners.size).toBe(0);
    pages.set(PAGES);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("has nothing to read again", async () => {
    const source = new SampleNoted(store(PAGES));
    const before = source.getState();
    await source.refresh();
    expect(source.getState()).toBe(before);
  });
});
