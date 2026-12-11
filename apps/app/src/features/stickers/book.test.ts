// The sticker book as Your Sylo's Stickers section and a sticker's sheet show it: the order on each shelf, the counts, locked stickers
// only from what your Sylo offers (a dormant one never shows), the secret slots, the dots, the sheet and its one action, and the dot on
// Sylo's bust. Drawn from the pretend pod's book as well as hand-made ones; nothing here draws.
import { isRetired, RETIRED_STICKERS, STICKERS, stickerFor } from "@sylo/protocol/client/stickers";
import { describe, expect, test } from "vitest";

import { wordsFor } from "../../core/stickers/words";
import { artIdFor, type BuildHas, bookView, buildShows, dateOf, detailView, type GoHas, openedWith, SECRET_SLOT, shelfCount, slotLabel } from "./book";
import { PRETEND_OFFERED, pretendBook, pretendOffers } from "./pretend";
import type { EarnedSticker, StickersBook } from "./source";

/** The v1 store build: connectors and Mepedia, no autonomy control, no wallet, no computer use. */
const BUILD: BuildHas & GoHas = { connectors: true, autonomy: false, wallet: false, computerUse: false, mepedia: true, recoveryWords: true, feed: true };
const EVERYTHING: BuildHas & GoHas = { connectors: true, autonomy: true, wallet: true, computerUse: true, mepedia: true, recoveryWords: true, feed: true };

/** Local noon on October 14, 2026: a date in any zone the tests run in. */
const OCT_14 = new Date(2026, 9, 14, 12, 0, 0).getTime();
const HOUR = 3_600_000;

const earned = (id: string, hoursAfter: number, seen = true, species: EarnedSticker["species"] = "hedgehog"): EarnedSticker => ({
  id,
  at: OCT_14 + hoursAfter * HOUR,
  seen,
  species,
});
const book = (entries: EarnedSticker[], offered: readonly string[] = PRETEND_OFFERED, introduced = true): StickersBook => ({
  ready: true,
  earned: entries,
  offered,
  introduced,
});
const shownBuild = (id: string) => buildShows(stickerFor(id)!.source, BUILD);

/** The ids earned in the pretend `some` book that are no longer awarded. */
const RETIRED_IN_SOME = ["hello-named", "hello-first-words", "day-looked-up", "beat-three", "sec-night-owl"];

describe("the count", () => {
  test("the pretend pod offers what today's pod has: 12 of the 14 still awarded (no purchase or calendar), and nothing retired", () => {
    expect(PRETEND_OFFERED).toHaveLength(12);
    for (const dormant of ["day-bagged", "day-penciled"]) expect(PRETEND_OFFERED).not.toContain(dormant);
    for (const retired of RETIRED_STICKERS) expect(PRETEND_OFFERED).not.toContain(retired.id);
    expect(pretendOffers("providers:1")).toBe(true);
    expect(pretendOffers("providers:3")).toBe(false);
  });

  // 11 offered shown (link-mac needs computer use, which v1 hasn't): the 6 earned among them, the 5 locked ones left, plus the 5 retired
  // earned ones, which stay in the book
  test("in the v1 build: 11 of 16 (the Mac's hands aren't in it; five of the eleven collected are retired ones kept in place)", () => {
    const { book: some } = pretendBook("some", OCT_14, shownBuild);
    const view = bookView(some, new Set(), BUILD);
    expect(view.line).toBe("11 of 16");
    expect(view.collected).toBe(11);
    expect(view.empty).toBe(false);
  });

  test("everything earned is everything shown", () => {
    const { book: all } = pretendBook("all", OCT_14, shownBuild);
    expect(bookView(all, new Set(), BUILD).line).toBe("11 of 11");
  });

  test("an earned sticker is always counted and shown, even one no longer offered (it can't make the count read 15 of 14)", () => {
    const view = bookView(book([earned("day-bagged", 0)], ["hello-kept-words"]), new Set(), BUILD);
    expect(view.line).toBe("1 of 2");
    expect(view.shelves.find((shelf) => shelf.pack === "everyday")!.slots.map((slot) => slot.id)).toEqual(["day-bagged"]);
  });

  test("a book that hasn't arrived shows nothing at all: not even the empty line, which would say nothing was done together", () => {
    const view = bookView({ ready: false, earned: [], offered: [], introduced: false }, new Set(), BUILD);
    expect(view).toMatchObject({ collected: 0, total: 0, line: "0 of 0", shelves: [], empty: false });
  });

  test("an arrived book with nothing earned is the empty one (its silhouettes and the line)", () => {
    const view = bookView(book([]), new Set(), BUILD);
    expect(view.empty).toBe(true);
    expect(view.shelves.length).toBeGreaterThan(0);
  });
});

describe("locked stickers come only from what your Sylo offers", () => {
  test("a dormant sticker (not offered) is never a silhouette, though the catalog has it", () => {
    const view = bookView(book([]), new Set(), EVERYTHING);
    const ids = view.shelves.flatMap((shelf) => shelf.slots.map((slot) => slot.id));
    for (const dormant of ["day-bagged", "day-card", "day-penciled", "link-outlook", "link-three"]) expect(ids).not.toContain(dormant);
  });

  test("a retired sticker is never a silhouette, even when an older Sylo still offers it", () => {
    const offeredByOlder = [...PRETEND_OFFERED, ...RETIRED_STICKERS.map((each) => each.id)];
    const view = bookView(book([], offeredByOlder), new Set(), EVERYTHING);
    const ids = view.shelves.flatMap((shelf) => shelf.slots.map((slot) => slot.id));
    for (const retired of RETIRED_STICKERS) expect(ids).not.toContain(retired.id);
    expect(view.shelves.map((shelf) => shelf.pack)).toEqual(["hello", "everyday", "memory", "connections"]);
    expect(view.total).toBe(PRETEND_OFFERED.length);
  });

  test("nothing offered, nothing earned: no shelves (never the catalog in its place)", () => {
    expect(bookView(book([], []), new Set(), EVERYTHING).shelves).toEqual([]);
  });

  test("this build hides a locked sticker whose feature it hides, and shows it once earned", () => {
    const locked = bookView(book([]), new Set(), BUILD).shelves.flatMap((shelf) => shelf.slots.map((slot) => slot.id));
    expect(locked).not.toContain("link-mac");
    const mine = bookView(book([earned("link-mac", 0)]), new Set(), BUILD).shelves.flatMap((shelf) => shelf.slots.map((slot) => slot.id));
    expect(mine).toContain("link-mac");
  });

  test("the build's gates: connectors for providers, the control for autonomy, the wallet, computer use for hosts; actions are the pod's call", () => {
    const none: BuildHas = { connectors: false, autonomy: false, wallet: false, computerUse: false };
    expect(["always", "action:send", "action:purchase"].map((s) => buildShows(s as never, none))).toEqual([true, true, true]);
    expect(["provider:gmail", "providers:3", "autonomy", "wallet", "hosts"].map((s) => buildShows(s as never, none))).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(["provider:gmail", "providers:3", "autonomy", "wallet", "hosts"].map((s) => buildShows(s as never, EVERYTHING))).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });
});

describe("the order on a shelf", () => {
  test("earned first in the order earned, then locked in catalog order", () => {
    const view = bookView(book([earned("hello-imported", 0), earned("hello-kept-words", 2)]), new Set(), BUILD);
    const hello = view.shelves.find((shelf) => shelf.pack === "hello")!;
    expect(hello.slots.map((slot) => `${slot.id}:${slot.state}`)).toEqual(["hello-imported:earned", "hello-kept-words:earned", "hello-connected:locked"]);
    expect(hello.count).toBe("2 of 3");
  });

  test("the order earned is by time, whatever order the pod sent them in; a duplicate shows once", () => {
    const view = bookView(book([earned("mem-page-one", 5), earned("mem-noted", 1), earned("mem-noted", 9)]), new Set(), BUILD);
    expect(
      view.shelves
        .find((shelf) => shelf.pack === "memory")!
        .slots.slice(0, 2)
        .map((slot) => slot.id),
    ).toEqual(["mem-noted", "mem-page-one"]);
    expect(view.collected).toBe(2);
  });

  test("shelves in the packs' order; a pack with nothing to show has no shelf", () => {
    const view = bookView(book([earned("day-sent", 0)], ["day-sent", "hello-kept-words"]), new Set(), BUILD);
    expect(view.shelves.map((shelf) => shelf.pack)).toEqual(["hello", "everyday"]);
  });

  test("an earned sticker sits at its seeded lean, whatever look it was earned in; locked ones sit straight", () => {
    const view = bookView(book([earned("mem-page-one", 0, true, "fox")]), new Set(), BUILD);
    const [page, next] = view.shelves.find((shelf) => shelf.pack === "memory")!.slots;
    expect(page).toMatchObject({ state: "earned" });
    expect(page).not.toHaveProperty("species");
    expect(Math.abs(page!.tilt)).toBeLessThanOrEqual(4);
    expect(next).toMatchObject({ state: "locked", tilt: 0 });
  });

  test("an id this app doesn't know is kept, on a shelf of its own at the end", () => {
    const view = bookView(book([earned("zz-from-the-future", 0)]), new Set(), BUILD);
    const last = view.shelves.at(-1)!;
    expect(last).toMatchObject({ pack: "newer", name: "Newer", count: "1" });
    expect(last.slots[0]).toMatchObject({ id: "zz-from-the-future", state: "earned", label: "A newer sticker, sticker, earned October 14, new" });
    expect(view.collected).toBe(1);
  });
});

describe("secret stickers", () => {
  test('no secret is awarded now, so the shelf is there only for one earned, with no "?" slots after it', () => {
    expect(bookView(book([]), new Set(), BUILD).shelves.map((shelf) => shelf.pack)).not.toContain("secret");
    const view = bookView(book([earned("sec-night-owl", 0)]), new Set(), BUILD);
    const secret = view.shelves.find((shelf) => shelf.pack === "secret")!;
    expect(secret.slots.map((slot) => `${slot.id}:${slot.state}`)).toEqual(["sec-night-owl:earned"]);
    expect(secret.count).toBe("1 of 1");
    expect(view.line).toBe(`1 of ${1 + bookView(book([]), new Set(), BUILD).total}`);
  });

  test("the secret shelf's count: how many are left, then how many more, then n of n", () => {
    expect(shelfCount("secret", 0, 6)).toBe("6 secret");
    expect(shelfCount("secret", 2, 4)).toBe("2 · 4 more");
    expect(shelfCount("secret", 6, 0)).toBe("6 of 6");
    expect(shelfCount("hello", 0, 5)).toBe("0 of 5");
  });
});

describe("the dots", () => {
  test("the book's dot: earned and not opened here; opened, it goes", () => {
    const entries = [earned("hello-kept-words", 0), earned("hello-connected", 1)];
    const view = bookView(book(entries), new Set(["hello-kept-words"]), BUILD);
    const hello = view.shelves[0]!.slots;
    expect(hello.map((slot) => slot.dot)).toEqual([false, true, false]);
    expect(hello[1]!.label).toBe("Plugged in, sticker, earned October 14, new");
  });

  test("the pretend `new` state: two earned today, unopened, and not celebrated", () => {
    const { book: fresh, opened } = pretendBook("new", OCT_14, shownBuild);
    const view = bookView(fresh, new Set(opened), BUILD);
    const dotted = view.shelves.flatMap((shelf) => shelf.slots.filter((slot) => slot.dot).map((slot) => slot.id));
    expect(dotted.sort()).toEqual(["day-done", "day-routine"]);
  });

  test("the sample-data build's book on a fresh device: the stickers it says were looked through carry no dot", () => {
    // the sample-data build opens on `some` (./build.ts startPretendOnce); a device that never opened the book had every sticker dotted
    const { book: some, opened } = pretendBook("some", OCT_14, shownBuild);
    const dots = (device: readonly string[]) =>
      bookView(some, new Set(device), BUILD).shelves.flatMap((shelf) => shelf.slots.filter((slot) => slot.dot).map((slot) => slot.id));
    expect(dots([]).length).toBe(some.earned.length);
    expect(dots(openedWith([], opened))).toEqual([]);
  });

  test("what the device opened stays, and a sticker earned since (not in the book's list) keeps its dot", () => {
    expect(openedWith(["hello-named", "x-newer"], ["hello-connected", "hello-named"])).toEqual(["hello-named", "x-newer", "hello-connected"]);
    const fresh = book([earned("hello-connected", 0), earned("day-routine", 1, false)]);
    const view = bookView(fresh, new Set(openedWith([], ["hello-connected"])), BUILD);
    expect(view.shelves.flatMap((shelf) => shelf.slots.filter((slot) => slot.dot).map((slot) => slot.id))).toEqual(["day-routine"]);
  });

  test("a retired sticker still unseen in a live book keeps the book's own dot", () => {
    const unseenRetired = book([earned("hello-named", 0, false), earned("beat-three", 1, false)]);
    const view = bookView(unseenRetired, new Set(), BUILD);
    expect(view.shelves.flatMap((shelf) => shelf.slots.filter((slot) => slot.dot).map((slot) => slot.id)).sort()).toEqual(["beat-three", "hello-named"]);
  });
});

describe("what a screen reader says", () => {
  test("earned, locked and secret, as the design words them", () => {
    expect(slotLabel("hello-connected", "earned", OCT_14)).toBe("Plugged in, sticker, earned October 14");
    expect(slotLabel("day-sent", "locked")).toBe("Sent!, locked: Ask me to send an email for you");
    // a sticker with no guide says its present-tense line
    expect(slotLabel("tog-pinned", "locked")).toBe("Pinned, locked: You pin a side chat");
    expect(slotLabel("sec-night-owl", "secret")).toBe("Secret sticker");
  });
});

describe("a sticker's sheet", () => {
  test("earned: its date with the year, its line, its pack", () => {
    const sheet = detailView("hello-connected", book([earned("hello-connected", 0, true, "fox")]), BUILD);
    expect(sheet).toEqual({
      id: "hello-connected",
      state: "earned",
      name: "Plugged in",
      line: "You connected your first account.",
      when: "Earned October 14, 2026",
      pack: "Hello",
    });
    expect(dateOf(OCT_14)).toBe("October 14, 2026");
  });

  test("locked: what earns it, what it brings, and the one button where there is one", () => {
    const empty = book([]);
    expect(detailView("hello-connected", empty, BUILD)).toEqual({
      id: "hello-connected",
      state: "locked",
      name: "Plugged in",
      line: "Connect your first account.",
      value: "Then I can help with what’s in your email, like a booking, a bill or a reply, whenever you ask.",
      pack: "Hello",
      go: "connect",
    });
    expect(detailView("hello-imported", empty, BUILD)!.go).toBe("import");
    expect(detailView("day-routine", empty, BUILD)!.go).toBe("routine");
    expect(detailView("day-sent", empty, BUILD)!.go).toBe("email");
    expect(detailView("hello-kept-words", empty, BUILD)!.go).toBe("words");
    expect(detailView("mem-house-rules", empty, BUILD)!.go).toBe("keeping");
  });

  test("a sticker that comes of using Sylo has no button: the value line, and nowhere to go", () => {
    const empty = book([]);
    for (const id of ["day-while-away", "day-done", "mem-noted", "mem-page-one", "mem-kept-current"]) {
      const sheet = detailView(id, empty, BUILD)!;
      expect(sheet.value, id).toBeTruthy();
      expect(sheet.go, id).toBeUndefined();
    }
  });

  test("every sticker still awarded has a guide, so its locked sheet always says how and why", () => {
    for (const each of STICKERS.filter((sticker) => PRETEND_OFFERED.includes(sticker.id))) {
      const sheet = detailView(each.id, book([]), EVERYTHING)!;
      expect(sheet.state, each.id).toBe("locked");
      expect(sheet.value, each.id).toBeTruthy();
    }
  });

  test("a button this build has no place for isn't offered, and the rest of the sheet stays", () => {
    const sheet = detailView("hello-imported", book([]), { ...BUILD, mepedia: false })!;
    expect(sheet.go).toBeUndefined();
    expect(sheet.value).toBeTruthy();
    expect(detailView("day-sent", book([]), { ...BUILD, connectors: false })!.go).toBeUndefined();
    expect(detailView("hello-kept-words", book([]), { ...BUILD, recoveryWords: false })!.go).toBeUndefined();
    expect(detailView("link-mac", book([], [...PRETEND_OFFERED, "link-mac"]), EVERYTHING)!.go).toBe("mac");
    // the feed's sticker leads to the Feed tab, and only where the build has it
    const offered = [...PRETEND_OFFERED, "hello-feed"];
    expect(detailView("hello-feed", book([], offered), BUILD)!.go).toBe("feed");
    expect(detailView("hello-feed", book([], offered), { ...BUILD, feed: false })!.go).toBeUndefined();
  });

  test("secret: the slot says only 'Keep going'; a retired secret's id has no sheet until it is earned", () => {
    expect(detailView(SECRET_SLOT, book([]), BUILD)).toMatchObject({ state: "secret", name: "Secret sticker", line: "Keep going. It’ll find you." });
    expect(detailView("sec-night-owl", book([]), BUILD)).toBeUndefined();
    expect(detailView("sec-night-owl", book([earned("sec-night-owl", 0)]), BUILD)).toMatchObject({ state: "earned", name: "Night owl", pack: "Secret" });
  });

  test("a sticker the book wouldn't show has no sheet: dormant, hidden by this build, or unknown and not earned", () => {
    expect(detailView("day-bagged", book([]), EVERYTHING)).toBeUndefined();
    expect(detailView("link-mac", book([]), BUILD)).toBeUndefined();
    expect(detailView("zz-from-the-future", book([]), BUILD)).toBeUndefined();
    expect(detailView("hello-connected", { ready: false, earned: [], offered: [], introduced: false }, BUILD)).toBeUndefined();
  });

  test("a retired sticker earned has its sheet (the earned branch, words and pack as they were); not earned it has none", () => {
    const mine = book([earned("tog-pinned", 0), earned("hello-named", 1)]);
    expect(detailView("tog-pinned", mine, BUILD)).toEqual({
      id: "tog-pinned",
      state: "earned",
      name: "Pinned",
      line: "You pinned a side chat.",
      when: "Earned October 14, 2026",
      pack: "Together",
    });
    expect(detailView("hello-named", mine, BUILD)).toMatchObject({ state: "earned", pack: "Hello" });
    expect(detailView("mem-ten", mine, BUILD)).toBeUndefined();
  });

  test("a retired sticker not earned has no locked sheet even when an older Sylo still offers it", () => {
    const offeredByOlder = book([], [...PRETEND_OFFERED, ...RETIRED_STICKERS.map((each) => each.id)]);
    for (const retired of RETIRED_STICKERS) expect(detailView(retired.id, offeredByOlder, EVERYTHING), retired.id).toBeUndefined();
  });

  test("an earned id this app doesn't know: a newer sticker, never a blank", () => {
    expect(detailView("zz-from-the-future", book([earned("zz-from-the-future", 0)]), BUILD)).toMatchObject({
      state: "earned",
      name: "A newer sticker",
      pack: undefined,
    });
  });
});

describe("drawing a sticker", () => {
  test("an earned sticker is drawn as itself, a retired one too", () => {
    expect(artIdFor("hello-named", "earned")).toBe("hello-named");
    expect(artIdFor("mem-noted", "earned")).toBe("mem-noted");
  });
});

describe("the pretend books", () => {
  test("`some` and `new` hold the retired stickers a person once earned, in their own shelves", () => {
    for (const state of ["some", "new"] as const) {
      const { book: pretend } = pretendBook(state, OCT_14, shownBuild);
      expect(
        pretend.earned
          .filter((each) => isRetired(each.id))
          .map((each) => each.id)
          .sort(),
        state,
      ).toEqual([...RETIRED_IN_SOME].sort());
      const view = bookView(pretend, new Set(), BUILD);
      const shelved = view.shelves.flatMap((shelf) => shelf.slots.filter((slot) => slot.state === "earned").map((slot) => slot.id));
      for (const id of RETIRED_IN_SOME) expect(shelved, id).toContain(id);
      expect(
        view.shelves.map((shelf) => shelf.pack),
        state,
      ).toEqual(expect.arrayContaining(["rhythm", "secret"]));
    }
  });

  test("`new` adds the routine and the background run, unseen; `all` and `empty` hold nothing retired", () => {
    const { book: fresh } = pretendBook("new", OCT_14, shownBuild);
    expect(fresh.earned.filter((each) => !each.seen).map((each) => each.id)).toEqual(["day-routine", "day-done"]);
    expect(pretendBook("all", OCT_14, shownBuild).book.earned.some((each) => isRetired(each.id))).toBe(false);
    expect(pretendBook("empty", OCT_14, shownBuild).book.earned).toEqual([]);
  });
});

describe("a book that holds retired stickers", () => {
  const old = book(
    [earned("hello-named", 0), earned("tog-pinned", 1), earned("beat-three", 2), earned("sec-night-owl", 3), earned("mem-noted", 4)],
    [...PRETEND_OFFERED, "hello-named", "tog-pinned", "beat-three", "sec-night-owl"],
  );
  const view = bookView(old, new Set(), BUILD);

  test("shows each in place on its own pack's shelf, which is there only because it was earned there", () => {
    expect(view.shelves.map((shelf) => shelf.pack)).toEqual(["hello", "everyday", "together", "memory", "rhythm", "secret"]);
    const together = view.shelves.find((shelf) => shelf.pack === "together")!;
    expect(together.slots.map((slot) => `${slot.id}:${slot.state}`)).toEqual(["tog-pinned:earned"]);
    expect(together.count).toBe("1 of 1");
    expect(view.shelves.find((shelf) => shelf.pack === "rhythm")!.slots.map((slot) => slot.id)).toEqual(["beat-three"]);
    expect(view.shelves.find((shelf) => shelf.pack === "secret")!.slots.map((slot) => slot.id)).toEqual(["sec-night-owl"]);
    expect(view.shelves.find((shelf) => shelf.pack === "hello")!.slots[0]).toMatchObject({ id: "hello-named", state: "earned" });
  });

  test("with their old words, counted in collected and in the total, with no retired silhouette beside them", () => {
    const together = view.shelves.find((shelf) => shelf.pack === "together")!;
    expect(together.slots[0]!.label).toBe("Pinned, sticker, earned October 14, new");
    expect(wordsFor("beat-three", "earned").name).toBe("Three in a row");
    const all = view.shelves.flatMap((shelf) => shelf.slots);
    expect(all.filter((slot) => slot.state === "earned")).toHaveLength(5);
    expect(view.collected).toBe(5);
    // the five earned, and the locked ones of the 11 offered that v1 shows, without the one earned among them
    expect(view.total).toBe(5 + 10);
    for (const slot of all.filter((each) => each.state === "locked")) expect(RETIRED_STICKERS.map((each) => each.id)).not.toContain(slot.id);
  });
});
