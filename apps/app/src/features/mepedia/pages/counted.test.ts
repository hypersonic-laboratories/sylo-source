// Which pages count: a page whose every line is a sensitive fact names nothing, anywhere pages are counted or drawn.
import { describe, expect, it } from "vitest";

import { YOU } from "../types";
import { countedPages, hiddenLines, isHiddenPage } from "./counted";
import type { PageEntry, PageLine } from "./source";

const line = (id: string, sensitive?: true): PageLine => ({ id, text: id, at: 1, ...(sensitive ? { sensitive } : {}) });
const page = (id: string, lines: PageLine[]): PageEntry => ({ id, kind: "pet", name: id, ring: 2, lines, links: [], at: 1, second: "", preview: "" });

describe("a page of hidden facts only", () => {
  it("is hidden when it has lines and all are sensitive, by the page's own mark or the notes' word", () => {
    expect(isHiddenPage(page("pepper", [line("a", true)]))).toBe(true);
    expect(isHiddenPage(page("pepper", [line("a", true), line("b", true)]))).toBe(true);
    // a live source's pages carry no mark: the notes say which lines are hidden
    expect(isHiddenPage(page("pepper", [line("a")]), hiddenLines([{ id: "a", sensitive: true }]))).toBe(true);
    expect(isHiddenPage(page("pepper", [line("a"), line("b", true)]), hiddenLines([{ id: "a", sensitive: true }]))).toBe(true);
  });
  it("is not hidden with one visible line, or with no lines, or when it is yours", () => {
    expect(isHiddenPage(page("pepper", [line("a", true), line("b")]))).toBe(false);
    expect(isHiddenPage(page("pepper", [line("a"), line("b")]), hiddenLines([{ id: "a", sensitive: true }]))).toBe(false);
    expect(isHiddenPage(page("article-only", []))).toBe(false);
    expect(isHiddenPage(page(YOU, [line("a", true)]))).toBe(false);
  });
  it("reads the sensitive ids off a list of lines, and nothing off no list", () => {
    expect([...hiddenLines([{ id: "a", sensitive: true }, { id: "b" }, { id: "c", sensitive: false }])]).toEqual(["a"]);
    expect(hiddenLines(undefined).size).toBe(0);
  });
  it("counts the rest in order, keeps the page asked for, and hands the same list back when none is hidden", () => {
    const all = [page(YOU, []), page("pepper", [line("a")]), page("ana", [line("b")])];
    const hidden = hiddenLines([{ id: "a", sensitive: true }]);
    expect(countedPages(all, hidden).map((p) => p.id)).toEqual([YOU, "ana"]);
    expect(countedPages(all, hidden, "pepper").map((p) => p.id)).toEqual([YOU, "pepper", "ana"]);
    expect(countedPages(all)).toBe(all);
  });
});
