import { describe, expect, it } from "vitest";

import { buildIndex, pagesAsOf } from "../growth/aggregate";
import { periodAt } from "../growth/periods";
import { GUIDE_SUBJECTS } from "../guides";
import type { PageEntry } from "../pages/source";
import { YOU } from "../types";
import { demoFixture, tabDataOf } from "./fixture";
import type { TabFact } from "./pipeline";
import { cutAt, FIRST, FIRST_WINDOW, factRows, MORE, rowsOf, searchFacts, searchPages, WAITING_FIRST, waitingByPage, widened } from "./row-list";
import { scopeOf } from "./scope";

const fx = demoFixture();
const data = tabDataOf(fx);
const index = buildIndex(fx.facts, fx.pages, fx.now);
const week = periodAt("week", fx.now, fx.now);
const scope = scopeOf(index, week.start, week.end);
const waitingPages = waitingByPage(fx.facts);

describe("the Facts list groups what waits for the update under one header", () => {
  const rows = factRows(scope.facts);
  const waiting = scope.facts.filter((f) => f.state === "waiting");

  it("the week has facts waiting, and some that are not", () => {
    expect(waiting.length).toBeGreaterThan(10);
    expect(scope.facts.length).toBeGreaterThan(waiting.length);
  });
  it("has exactly one header, first, counting every waiting fact of the period", () => {
    const heads = rows.filter((r) => r.k === "group");
    expect(heads).toHaveLength(1);
    expect(rows[0]).toEqual({ k: "group", id: "waiting", count: waiting.length });
  });
  it("puts every waiting fact right under it, in the box, and no other fact in it", () => {
    const boxed = rows.filter((r) => r.k === "fact" && r.box !== undefined);
    expect(boxed).toHaveLength(waiting.length);
    expect(boxed.every((r) => r.k === "fact" && r.f.state === "waiting")).toBe(true);
    expect(rows.slice(1, 1 + waiting.length).every((r) => r.k === "fact" && r.box !== undefined)).toBe(true);
    expect(rows[waiting.length]).toMatchObject({ k: "fact", box: "last" });
  });
  it("keeps the rest in the order they came: newest first, on a page or kept", () => {
    const rest = rows.slice(1 + waiting.length);
    expect(rest.every((r) => r.k === "fact" && r.box === undefined && r.f.state !== "waiting")).toBe(true);
    const times = rest.map((r) => (r.k === "fact" ? r.f.at : 0));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
  it("has no header when nothing waits", () => {
    const settled = scope.facts.filter((f) => f.state !== "waiting");
    expect(settled.length).toBeGreaterThan(0);
    expect(factRows(settled).some((r) => r.k === "group" || (r.k === "fact" && r.box !== undefined))).toBe(false);
  });
  it("draws a plain list of facts with no per-row waiting tag: the state is on the header", () => {
    for (const r of rows) if (r.k === "fact" && r.box !== undefined) expect(r.f.state).toBe("waiting");
  });
});

describe("the three lists", () => {
  it("Facts says so when the period holds none", () => {
    const none = scopeOf(index, week.end + 1, week.end + 2);
    expect(rowsOf({ list: "facts", scope: none, data, group: null, barred: false, waitingPages })).toEqual([
      { k: "empty", id: "facts", text: "No new facts in this period." },
    ]);
    expect(rowsOf({ list: "facts", scope: none, data, group: null, barred: true, waitingPages })[0]).toMatchObject({ text: "No new facts in this bar." });
  });
  it("Pages says which period or bar it found none in, not 'here', so it agrees with a count of all the pages", () => {
    const none = scopeOf(index, week.end + 1, week.end + 2);
    expect(rowsOf({ list: "pages", scope: none, data, group: null, barred: false, waitingPages })).toEqual([
      { k: "empty", id: "pages", text: "No pages started or changed in this period." },
    ]);
    expect(rowsOf({ list: "pages", scope: none, data, group: null, barred: true, waitingPages })[0]).toMatchObject({
      text: "No pages started or changed in this bar.",
    });
  });
  it("Pages under a count of only your own pages (yours, your Sylo's, the guide) says there are none beside them, not that none started", () => {
    const own: PageEntry[] = [
      { id: YOU, kind: "person", name: "You", ring: 1, lines: [{ id: "l1" } as PageEntry["lines"][number]], links: [], at: fx.now, second: "", preview: "" },
      { id: "sylo", kind: "concept", name: "Pip", own: "sylo", ring: 1, lines: [], links: [], at: fx.now, second: "", preview: "" },
      { id: "guide", kind: "concept", name: [...GUIDE_SUBJECTS][0] ?? "", ring: 1, lines: [], links: [], at: fx.now, second: "", preview: "" },
    ];
    const locker = { key: "f1", lineId: "l1", text: "Locker is A4", at: fx.now - 1000, sensitive: false, state: "kept", page: own[0] } as unknown as TabFact;
    const fresh = buildIndex([locker], own, fx.now);
    const thisWeek = scopeOf(fresh, week.start, week.end);
    // the caption counts all three, the fact is on your own page, and no list names that one
    expect(pagesAsOf(fresh, fx.now)).toHaveLength(3);
    expect(thisWeek.facts).toHaveLength(1);
    expect(thisWeek.touched).toEqual([]);
    const input = { list: "pages" as const, scope: thisWeek, data, group: null, barred: false, waitingPages };
    expect(rowsOf({ ...input, counted: fresh.pages })).toEqual([{ k: "empty", id: "pages", text: "No pages beside your own yet." }]);
    expect(rowsOf({ ...input, barred: true, counted: fresh.pages })[0]).toMatchObject({ text: "No pages beside your own yet." });
    // a Mepedia with other pages, in a period that touched none, says which period it found none in
    const none = scopeOf(index, week.end + 1, week.end + 2);
    expect(rowsOf({ ...input, scope: none, counted: index.pages })[0]).toMatchObject({ text: "No pages started or changed in this period." });
  });
  it("Pages lists the pages the period touched, new ones first, with each page's waiting facts for its badge", () => {
    const rows = rowsOf({ list: "pages", scope, data, group: null, barred: false, waitingPages });
    expect(rows.length).toBe(scope.touched.length);
    const pages = rows.flatMap((r) => (r.k === "page" ? [r] : []));
    expect(pages.some((r) => r.waiting.length > 0)).toBe(true);
    const firstOld = pages.findIndex((r) => !r.fresh);
    if (firstOld >= 0) expect(pages.slice(firstOld).every((r) => !r.fresh)).toBe(true);
    for (const r of pages) expect(r.waiting.every((f) => f.state === "waiting" && f.page?.id === r.id)).toBe(true);
  });
  it("a page with facts waiting has them newest first, across all time", () => {
    for (const list of waitingPages.values()) expect(list.map((f) => f.at)).toEqual([...list.map((f) => f.at)].sort((a, b) => b - a));
  });
  it("Sources lists those the facts rest on, newest first, with the facts each gave", () => {
    const rows = rowsOf({ list: "sources", scope, data, group: null, barred: false, waitingPages });
    expect(rows.length).toBe(scope.sources.length);
    expect(rows.every((r) => r.k === "source")).toBe(true);
  });
});

describe("a sensitive fact never shows its words on a page's badge", () => {
  const secret = fx.facts.find((f) => f.state === "waiting" && f.page !== undefined);
  it("is left out of the page's waiting facts, whatever its state", () => {
    expect(secret).toBeDefined();
    if (secret === undefined || secret.page === undefined) return;
    const hidden = { ...secret, key: "secret-1", text: "Dr. Lee found a lump", sensitive: true };
    const by = waitingByPage([hidden, ...fx.facts]);
    const own = by.get(secret.page.id) ?? [];
    expect(own.some((f) => f.key === "secret-1")).toBe(false);
    expect(own.some((f) => f.text.includes("lump"))).toBe(false);
    expect(own.length).toBe((waitingByPage(fx.facts).get(secret.page.id) ?? []).length);
  });
  it("and the Pages list's rows carry none of it", () => {
    const row = rowsOf({ list: "pages", scope, data, group: null, barred: false, waitingPages }).find((r) => r.k === "page" && r.waiting.length > 0);
    expect(row?.k).toBe("page");
    if (row?.k !== "page") return;
    const first = row.waiting[0] as (typeof fx.facts)[number];
    const hidden = { ...first, key: "secret-2", text: "Dr. Lee found a lump", sensitive: true, at: fx.now };
    const rows = rowsOf({ list: "pages", scope, data, group: null, barred: false, waitingPages: waitingByPage([hidden, ...fx.facts]) });
    const all = rows.flatMap((r) => (r.k === "page" ? r.waiting : []));
    expect(all.some((f) => f.sensitive || f.text.includes("lump"))).toBe(false);
  });
});

describe("a long list is never drawn whole unasked", () => {
  const waiting = scope.facts.filter((f) => f.state === "waiting");
  const rest = scope.facts.filter((f) => f.state !== "waiting");

  it("the waiting box shows its first facts and a foot that counts them all, and ends on the foot", () => {
    const rows = factRows(scope.facts, FIRST_WINDOW);
    expect(rows[0]).toEqual({ k: "group", id: "waiting", count: waiting.length });
    const boxed = rows.filter((r) => r.k === "fact" && r.box !== undefined);
    expect(boxed).toHaveLength(WAITING_FIRST);
    // the foot closes the box, so no fact in it is drawn as its last
    expect(boxed.every((r) => r.k === "fact" && r.box === "middle")).toBe(true);
    expect(rows[1 + WAITING_FIRST]).toEqual({ k: "fold", id: "waiting", count: waiting.length, open: false });
  });
  it("opened, the box holds every waiting fact and its foot folds it again", () => {
    const rows = factRows(scope.facts, { ...FIRST_WINDOW, waitingOpen: true });
    expect(rows.filter((r) => r.k === "fact" && r.box !== undefined)).toHaveLength(waiting.length);
    expect(rows[1 + waiting.length]).toEqual({ k: "fold", id: "waiting", count: waiting.length, open: true });
  });
  it("a box of a few facts has no foot: the last fact ends it", () => {
    const few = [...waiting.slice(0, WAITING_FIRST + 1), ...rest.slice(0, 2)];
    const rows = factRows(few, FIRST_WINDOW);
    expect(rows.some((r) => r.k === "fold")).toBe(false);
    expect(rows[WAITING_FIRST + 1]).toMatchObject({ k: "fact", box: "last" });
  });
  it("the facts under the box stop at the window, and the foot says how many of how many", () => {
    expect(rest.length).toBeGreaterThan(FIRST + 5);
    const rows = factRows(scope.facts, FIRST_WINDOW);
    const plain = rows.filter((r) => r.k === "fact" && r.box === undefined);
    expect(plain).toHaveLength(FIRST);
    expect(plain[0]).toMatchObject({ first: true });
    expect(plain.slice(1).some((r) => r.k === "fact" && r.first === true)).toBe(false);
    expect(rows[rows.length - 1]).toEqual({ k: "more", id: "facts", shown: FIRST, total: rest.length });
  });
  it("Show more adds a step, Show all draws the rest, and then there is no foot", () => {
    const more = factRows(scope.facts, widened(FIRST_WINDOW, false));
    expect(more.filter((r) => r.k === "fact" && r.box === undefined)).toHaveLength(Math.min(rest.length, FIRST + MORE));
    const all = factRows(scope.facts, widened(FIRST_WINDOW, true));
    expect(all.filter((r) => r.k === "fact" && r.box === undefined)).toHaveLength(rest.length);
    expect(all.some((r) => r.k === "more")).toBe(false);
  });
  it("a list only a few rows past its cut is drawn whole", () => {
    expect(cutAt(FIRST + 5, FIRST)).toBe(FIRST + 5);
    expect(cutAt(FIRST + 6, FIRST)).toBe(FIRST);
    expect(cutAt(3, FIRST)).toBe(3);
  });
  it("Pages and Sources are cut the same way", () => {
    const pages = rowsOf({ list: "pages", scope, data, group: null, barred: false, waitingPages, win: FIRST_WINDOW });
    expect(scope.touched.length).toBeGreaterThan(FIRST + 5);
    expect(pages.filter((r) => r.k === "page")).toHaveLength(FIRST);
    expect(pages[pages.length - 1]).toEqual({ k: "more", id: "pages", shown: FIRST, total: scope.touched.length });
  });
});

describe("a question searches everything Mepedia holds, whatever period is picked", () => {
  const all = scopeOf(index, 0, index.now + 1);
  const everything = { scope: all, pages: index.pages };
  const old = all.facts.find((f) => f.at < week.start && !f.sensitive && f.page !== undefined) as (typeof fx.facts)[number];
  const word = (old.text.split(" ").find((w) => w.length > 5) ?? old.text).toLowerCase();
  const ask = (list: "facts" | "pages" | "sources", query: string) =>
    rowsOf({ list, scope, data, group: null, barred: false, waitingPages, win: FIRST_WINDOW, query, everything });

  it("finds a fact from before the period by its words, and says where it looked", () => {
    const rows = ask("facts", `  ${word.toUpperCase()} `);
    expect(rows[0]).toMatchObject({ k: "found" });
    expect(rows[0]).toMatchObject({ text: expect.stringContaining("all time") });
    const found = searchFacts(all.facts, word);
    expect(found.some((f) => f.key === old.key)).toBe(true);
    expect(found.every((f) => f.text.toLowerCase().includes(word) || f.page?.name.toLowerCase().includes(word))).toBe(true);
  });
  it("finds a fact by the name of its page", () => {
    const name = (old.page?.name ?? "").toLowerCase();
    expect(searchFacts(all.facts, name).some((f) => f.key === old.key)).toBe(true);
  });
  it("never finds a sensitive fact by its words", () => {
    const hidden = { ...old, key: "secret-3", text: "Dr. Lee found a lump", sensitive: true };
    expect(searchFacts([hidden, ...all.facts], "lump")).toHaveLength(0);
  });
  it("finds pages by name, with the facts each has in all, and never your own page", () => {
    const page = fx.pages.find((p) => p.id === old.page?.id) as (typeof fx.pages)[number];
    const rows = ask("pages", page.name.slice(0, 4));
    expect(rows[0]).toMatchObject({ k: "found" });
    const mine = rows.find((r) => r.k === "page" && r.id === page.id);
    expect(mine).toMatchObject({ found: true, n: all.touched.find((t) => t.page.id === page.id)?.n ?? 0 });
    expect(searchPages(fx.pages, "").length).toBeLessThan(fx.pages.length);
  });
  it("never names a page whose every line is sensitive: it searches the pages that count, not every page held", () => {
    const shown = fx.pages.find((p) => p.id === old.page?.id) as (typeof fx.pages)[number];
    const lee = { ...shown, id: "dr-lee", name: "Dr. Lee Zzqq", lines: [{ id: "lee-1", text: "found a lump", sensitive: true }] } as unknown as typeof shown;
    const held = [...fx.pages, lee];
    const counted = buildIndex(fx.facts, held, fx.now);
    // the page is held, and a search of every page held would name it
    expect(searchPages(held, "zzqq")).toHaveLength(1);
    expect(searchPages(counted.pages, "zzqq")).toHaveLength(0);
    const rows = rowsOf({
      list: "pages",
      scope,
      data: { ...data, pages: held },
      group: null,
      barred: false,
      waitingPages,
      win: FIRST_WINDOW,
      query: "zzqq",
      everything: { scope: scopeOf(counted, 0, counted.now + 1), pages: counted.pages },
    });
    expect(rows).toEqual([{ k: "empty", id: "pages", text: "No pages match “zzqq”." }]);
  });
  it("says so when nothing matches, in the question's own words", () => {
    expect(ask("facts", "zzqq")).toEqual([{ k: "empty", id: "facts", text: "No facts match “zzqq”." }]);
    expect(ask("pages", "zzqq")).toEqual([{ k: "empty", id: "pages", text: "No pages match “zzqq”." }]);
    expect(ask("sources", "zzqq")).toEqual([{ k: "empty", id: "sources", text: "No sources match “zzqq”." }]);
  });
  it("is the period's own list while the field is empty", () => {
    expect(ask("facts", "   ")).toEqual(rowsOf({ list: "facts", scope, data, group: null, barred: false, waitingPages, win: FIRST_WINDOW }));
  });
});
