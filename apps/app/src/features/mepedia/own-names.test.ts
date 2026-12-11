// The two pages that are yours are drawn under the names the profile holds now, and a rename changes them at once: the pages hold no name.
import { SYLO_SUBJECT } from "@sylo/mepedia/seed";
import { LEGACY_PRODUCT_GUIDE, SYLO_GUIDE } from "@sylo/mepedia/seed-guide";
import { describe, expect, it } from "vitest";

import { boxOf, isSyloPage, namedPages, ownedView, withOwnNames } from "./own-names";
import type { PageEntry } from "./pages/source";
import type { WrittenView } from "./pages/written-view";
import { YOU } from "./types";
import { syloKindWord } from "./words";

const page = (over: Partial<PageEntry>): PageEntry => ({
  id: "p",
  kind: "person",
  name: "Someone",
  ring: 1,
  lines: [],
  links: [],
  at: 0,
  second: "",
  preview: "",
  ...over,
});

const you = page({ id: YOU, name: "You" });
const sylo = page({ id: "s1", kind: SYLO_SUBJECT.kind, name: SYLO_SUBJECT.name });
const sister = page({ id: "p2", name: "Maria" });

const run = (text: string) => ({ text });
const view = (): WrittenView => ({
  lead: [{ kind: "para", runs: [run("Your Sylo is the one you text.")] }],
  sections: [],
  box: {
    title: "At a glance",
    rows: [{ key: "since", label: "Since", runs: [run("Your Sylo hatched 20 Oct")], cites: [1], callout: false, said: "Since. Your Sylo hatched 20 Oct" }],
    hidden: [],
  },
  meta: "",
});

describe("namedPages", () => {
  it("draws the person's page under their name and your Sylo's under its name", () => {
    const out = namedPages([you, sylo, sister], { person: "Jack", sylo: "Max" });
    expect(out.map((p) => p.name)).toEqual(["Jack", "Max", "Maria"]);
    expect(out[1]?.own).toBe("sylo");
    // the same page as before, unchanged
    expect(out[2]).toBe(sister);
  });

  it("lists your Sylo among the people, and says what it is (Sylo) on its row, not its name", () => {
    const withSecond = page({ id: "s1", kind: SYLO_SUBJECT.kind, name: SYLO_SUBJECT.name, second: "Your Sylo · 3 facts" });
    const out = namedPages([withSecond], { person: "Jack", sylo: "Max" });
    expect(out[0]).toMatchObject({ kind: "person", name: "Max", second: "Sylo · 3 facts", own: "sylo" });
    // a name with a dollar sign is shown as it is written, as the title
    expect(namedPages([withSecond], { person: "", sylo: "$& $$" })[0]).toMatchObject({ name: "$& $$", second: "Sylo · 3 facts" });
    // a Sylo whose name is the word itself keeps its page's own title: the title Sylo is the page that says what Sylo is
    expect(namedPages([withSecond], { person: "", sylo: "Sylo" })[0]).toMatchObject({ name: "Your Sylo", second: "Sylo · 3 facts" });
    // and before it has a name, its title is the label and its row still says Sylo
    expect(namedPages([withSecond], { person: "", sylo: "" })[0]).toMatchObject({ kind: "person", name: "Your Sylo", second: "Sylo · 3 facts" });
  });

  it("names the kind under its title Main Sylo only where the title is Sylo, a derived row's included", () => {
    const derived = page({ id: "s1", kind: SYLO_SUBJECT.kind, name: SYLO_SUBJECT.name, second: "Sylo · 3 facts" });
    expect(namedPages([derived], { person: "", sylo: "Sylo" })[0]?.second).toBe("Sylo · 3 facts");
    expect(namedPages([derived], { person: "", sylo: "Max" })[0]?.second).toBe("Sylo · 3 facts");
    expect(syloKindWord("Sylo")).toBe("Main Sylo");
    expect(syloKindWord(" sylo ")).toBe("Main Sylo");
    expect(syloKindWord("Max")).toBe("Sylo");
    expect(syloKindWord("Your Sylo")).toBe("Sylo");
  });

  it("falls back to You until the person is named, and keeps the Sylo's label until it is", () => {
    const out = namedPages([you, sylo], { person: "", sylo: "" });
    expect(out.map((p) => p.name)).toEqual(["You", "Your Sylo"]);
  });

  it("follows a rename, and gives the same list for the same list and names", () => {
    const pages = [you, sylo];
    const first = namedPages(pages, { person: "Jack", sylo: "Max" });
    expect(namedPages(pages, { person: "Jack", sylo: "Max" })).toBe(first);
    const renamed = namedPages(pages, { person: "Jackie", sylo: "Auto" });
    expect(renamed.map((p) => p.name)).toEqual(["Jackie", "Auto"]);
    expect(pages.map((p) => p.name)).toEqual(["You", "Your Sylo"]);
  });

  it("never draws two pages under one title: a person's Sylo called Sylo, and the page about the product", () => {
    // an earlier Mepedia titled the page about what a Sylo is `Sylo (Product)`; it is drawn under the title the page has now
    const legacy = page({ id: "g1", kind: "concept", name: LEGACY_PRODUCT_GUIDE.name, second: "Guide · 6 facts" });
    const current = page({ id: "g2", kind: "concept", name: SYLO_GUIDE.subject.name });
    const out = namedPages([you, sylo, legacy, current], { person: "Jack", sylo: "Sylo" });
    // a Sylo that goes by the word "Sylo" keeps its page's own title, so the title Sylo is the product's alone
    expect(out.map((p) => p.name)).toEqual(["Jack", "Your Sylo", SYLO_GUIDE.subject.name, SYLO_GUIDE.subject.name]);
    expect(out[1]?.name).not.toBe(out[2]?.name);
    // a Sylo with a name of its own is drawn under it, and the person's own pages are not renamed by either
    expect(namedPages([you, sylo, current], { person: "Jack", sylo: "Juno" }).map((p) => p.name)).toEqual(["Jack", "Juno", SYLO_GUIDE.subject.name]);
    expect(namedPages([sister, sylo], { person: "", sylo: "Sylo" }).map((p) => p.name)).toEqual(["Maria", "Your Sylo"]);
  });

  it("returns the list itself where there is nothing to name", () => {
    const pages = [sister];
    expect(namedPages(pages, { person: "Jack", sylo: "Max" })).toBe(pages);
  });
});

describe("isSyloPage", () => {
  it("knows it by its subject or by what the pages were drawn with", () => {
    expect(isSyloPage(sylo)).toBe(true);
    expect(isSyloPage({ kind: "person", name: "Max", own: "sylo" })).toBe(true);
    expect(isSyloPage(sister)).toBe(false);
  });
});

describe("ownedView", () => {
  it("reads your Sylo's label as its name through the lead and the box, and leaves other pages alone", () => {
    const out = ownedView(view(), sylo, { person: "Jack", sylo: "Max" });
    expect(out?.lead[0]).toMatchObject({ runs: [{ text: "Max is the one you text." }] });
    expect(out?.box?.rows[0]?.runs[0]?.text).toBe("Max hatched 20 Oct");
    expect(out?.box?.rows[0]?.said).toContain("Max hatched");
    const same = view();
    expect(ownedView(same, sister, { person: "Jack", sylo: "Max" })).toBe(same);
    expect(withOwnNames("Your Sylo is here", sylo, { person: "Jack", sylo: "Max" })).toBe("Max is here");
    expect(withOwnNames("Your Sylo is here", sister, { person: "Jack", sylo: "Max" })).toBe("Your Sylo is here");
  });
});

describe("a rename reaches every place the old label was quoted", () => {
  const ref = {
    n: 1,
    ref: "n1",
    words: "Your Sylo hatched today",
    emoji: "📎",
    pieces: ["Note from Your Sylo"],
    label: "Note",
    detail: "Note from Your Sylo",
    hint: "Your Sylo",
  };
  it("reads your Sylo's label as its name in the references and their groups", () => {
    const withRefs: WrittenView = { ...view(), refs: { title: "References", rows: [ref], groups: [{ rows: [ref] }] } };
    const out = ownedView(withRefs, sylo, { person: "Jack", sylo: "Max" });
    expect(out?.refs?.rows[0]).toMatchObject({ words: "Max hatched today", pieces: ["Note from Max"], detail: "Note from Max", hint: "Max" });
    expect(out?.refs?.groups[0]?.rows[0]?.words).toBe("Max hatched today");
    // another page's references are its own
    expect(ownedView(withRefs, sister, { person: "Jack", sylo: "Max" })?.refs?.rows[0]?.words).toBe("Your Sylo hatched today");
  });

  it("reads it in the lead the desktop overview quotes, and follows the next rename", () => {
    const lead = [{ text: "Your Sylo is the one you text.", refs: [] }];
    const withLead = page({ id: "s1", kind: SYLO_SUBJECT.kind, name: SYLO_SUBJECT.name, lead });
    expect(namedPages([withLead], { person: "", sylo: "Max" })[0]?.lead?.[0]?.text).toBe("Max is the one you text.");
    expect(namedPages([withLead], { person: "", sylo: "Rex" })[0]?.lead?.[0]?.text).toBe("Rex is the one you text.");
  });
});

/** 20 Oct 2026, local noon: the day the box is read on. */
const TODAY = new Date(2026, 9, 20, 12).getTime();

describe("boxOf", () => {
  it("does not say the name again where the heading above the box is already it", () => {
    const names = { person: "Jack", sylo: "Max" };
    expect(boxOf(you, undefined, names, TODAY, "Jack").rows.map((r) => r.label)).not.toContain("Name");
    expect(boxOf(sylo, view(), names, TODAY, "Max").rows.map((r) => r.label)).toEqual(["Since"]);
  });

  it("keeps the Name row of the person's page and your Sylo's where the heading is something else", () => {
    const names = { person: "Jack", sylo: "Max" };
    expect(boxOf(you, undefined, names, TODAY, "You").rows[0]).toMatchObject({ label: "Name", runs: [{ text: "Jack" }] });
    expect(boxOf(sylo, view(), names, TODAY, "Your Sylo").rows.map((r) => r.label)).toEqual(["Name", "Since"]);
  });

  it("draws the person's birthday from their Personal Info, with the age it makes, on their own page alone and not twice", () => {
    const names = { person: "Jack", sylo: "Max" };
    const row = boxOf(you, undefined, names, TODAY, "Jack", { birthday: "1990-05-03" }).rows.find((r) => r.key === "birthday");
    expect(row).toMatchObject({ label: "Birthday", runs: [{ text: "May 3, 1990 (36)" }] });
    expect(boxOf(you, undefined, names, TODAY, "Jack").rows.some((r) => r.key === "birthday")).toBe(false);
    expect(boxOf(sister, undefined, names, TODAY, "Maria", { birthday: "1990-05-03" }).rows.some((r) => r.key === "birthday")).toBe(false);
    const stated: WrittenView = {
      ...view(),
      box: {
        title: "At a glance",
        hidden: [],
        rows: [{ key: "birthday", label: "Birthday", runs: [run("May 3")], cites: [], callout: false, said: "Birthday. May 3" }],
      },
    };
    expect(boxOf(you, stated, names, TODAY, "Jack", { birthday: "1990-05-03" }).rows.filter((r) => r.key === "birthday")).toHaveLength(1);
  });

  it("says the person's since line of them by name, in third person like the article", () => {
    const since: WrittenView = {
      ...view(),
      box: {
        title: "At a glance",
        hidden: [],
        rows: [
          {
            key: "member_since",
            label: "With your Sylo since",
            runs: [{ text: "Oct 3, 2026" }],
            cites: [],
            callout: false,
            said: "With your Sylo since. Oct 3, 2026",
          },
        ],
      },
    };
    const row = boxOf(you, since, { person: "Jack", sylo: "Max" }, TODAY, "You").rows[1];
    expect(row).toMatchObject({ label: "Jack’s Sylo since", said: "Jack’s Sylo since. Oct 3, 2026" });
    // before they have a name, and on any other page, it is as the article wrote it
    expect(boxOf(you, since, { person: "", sylo: "" }, TODAY, "You").rows[0]?.label).toBe("With your Sylo since");
  });

  it("is never empty: a page with no rows shows what is known of it", () => {
    const line = { id: "n", text: "t" } as unknown as PageEntry["lines"][number];
    const box = boxOf(page({ lines: [line, line], at: new Date(2026, 9, 20).getTime() }), undefined, { person: "", sylo: "" }, TODAY, "You");
    expect(box.rows.map((r) => r.label)).toEqual(["Facts", "Last noted"]);
    expect(boxOf(sister, undefined, { person: "", sylo: "" }, TODAY, "You").rows).toEqual([]);
  });
});
