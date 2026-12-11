// The pages a person starts Mepedia with, in workerd on a person's own Durable Object: their own, their Sylo's, and the one reference page (what Sylo is,
// the pod no longer a section of it). Written once when the person names their Sylo, as an encyclopedia writes (by name, in the third person, a lead that says what the
// subject is), the notes under them naming no one; the reference pages cited to one built-in source; the top of Mepedia in importance; written again,
// never doubled, when a name changes or an account seeded before comes up to date; never made over a page that is there, a page the person edited, or one
// they forgot; kept to the account's real start; carried on after a try a lock cut off; and counted apart from the person's own for as long as they are kept.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { GUIDE_PAGES, GUIDE_REVISION, SYLO_GUIDE } from "@sylo/mepedia/seed-guide";
import { voiceProblems } from "@sylo/mepedia/voice";

import { describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import { seededKept } from "./mepedia-seed.ts";
import { PlainStore } from "./plain-store.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const WAIT_MS = 20_000;
const GUIDE_NOTES = GUIDE_PAGES.reduce((sum, page) => sum + Object.keys(page.notes).length, 0);
/** The two pages of the person's own and the reference page. */
const ADDRESSES = ["concept/your-sylo", "concept/sylo", "person/you"].sort();

async function snapshot(user: string) {
  return runInDurableObject(syloStub(env, user), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const pages = await store.pages.list({ limit: 50 });
    const notes = await store.notes.list({ limit: 100 });
    return { pages, notes };
  });
}

async function kept(user: string) {
  return runInDurableObject(syloStub(env, user), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    return seededKept(state.storage.kv, { notes: store.notes, pages: store.pages });
  });
}

async function named(device: Device, name = "Auto", personName: string | null = "Jack"): Promise<void> {
  device.send({ type: "profile", name, character: "hedgehog", ...(personName === null ? {} : { personName }) });
  await device.until((frame) => frame.type === "profile" && frame.name === name);
}

/** A person with a Sylo named and the seed made: three pages. */
async function seeded(user: string, name = "Auto", personName: string | null = "Jack"): Promise<Device> {
  const device = await connect(user);
  await device.open(0, SERVER_MINOR);
  await named(device, name, personName);
  await vi.waitFor(async () => expect((await snapshot(user)).pages.length).toBe(3), { timeout: WAIT_MS });
  return device;
}

const byAddress = <T extends { readonly address: string }>(pages: readonly T[], address: string): T | undefined =>
  pages.find((page) => page.address === address);

/** The fingerprints the article pass has taken as written (`page_article_bases`), sorted: the seed settles one only for a page it wrote. */
const settledBases = (userId: string): Promise<string[]> =>
  runInDurableObject(syloStub(env, userId), (_instance, state) =>
    state.storage.sql
      .exec("SELECT basis FROM page_article_bases ORDER BY basis")
      .toArray()
      .map((row) => String(row.basis)),
  );

describe("the pages every person starts with", () => {
  it("makes the person's page, your Sylo's and the reference page when the Sylo is named, once", { timeout: 40_000 }, async () => {
    const user = "mepedia-seed-a";
    await seeded(user);
    const first = await snapshot(user);
    expect(first.pages.map((page) => page.address).sort()).toEqual(ADDRESSES);
    for (const page of first.pages) {
      expect(page.by).toBe("sylo");
      expect(page.pins).toEqual([]);
    }
    expect(byAddress(first.pages, "person/you")?.title).toBe("You");
    expect(byAddress(first.pages, "concept/sylo")?.title).toBe("Sylo");
    expect(byAddress(first.pages, "concept/pod")).toBeUndefined();
    // five notes of their own, naming no one or your Sylo; the rest the guide's, about Sylo
    expect(first.notes.filter((note) => note.about === undefined)).toHaveLength(2);
    expect(first.notes.filter((note) => note.about?.[0]?.name === "Your Sylo")).toHaveLength(3);
    expect(first.notes.filter((note) => note.about?.[0]?.name === SYLO_GUIDE.subject.name)).toHaveLength(GUIDE_NOTES);
    expect(first.notes).toHaveLength(5 + GUIDE_NOTES);
    // one way to say a day across Mepedia: never "20 October 2026"
    expect(first.notes.map((note) => note.text).join(" ")).toMatch(/[A-Z][a-z]{2} \d{1,2}, \d{4}/);
    expect(first.notes.map((note) => note.text).join(" ")).not.toMatch(/\b\d{1,2} [A-Z][a-z]+ \d{4}\b/);
    // the seed's own notes say the person by their name, as their articles do, and their Sylo by the name they gave it, never the person as "you"
    expect(first.notes.filter((note) => note.about === undefined || note.about[0]?.name === "Your Sylo")).toSatisfy((own: typeof first.notes) =>
      own.every((note) => /\bJack\b/.test(note.text) && !/\b[Yy]ou(?:r)?\b/.test(note.text)),
    );

    // What it made is counted apart, so the greeting and the stickers still see a person with no notes and no page of their own.
    expect(await kept(user)).toEqual({ notes: 5 + GUIDE_NOTES, pages: 3 });

    // Another wake with nothing changed writes nothing.
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    await named(device);
    await device.drain();
    const second = await snapshot(user);
    expect(second.pages.map((page) => [page.id, page.version])).toEqual(first.pages.map((page) => [page.id, page.version]));
    expect(second.notes).toHaveLength(first.notes.length);
  });

  it("writes both of the person's pages as an encyclopedia does: their names, the third person, and a lead that says what the subject is", {
    timeout: 40_000,
  }, async () => {
    const user = "mepedia-seed-wiki";
    await seeded(user, "Max", "Jack");
    const { pages } = await snapshot(user);
    const you = byAddress(pages, "person/you")?.article ?? "";
    const sylo = byAddress(pages, "concept/your-sylo")?.article ?? "";
    expect(voiceProblems(you, "Jack")).toEqual([]);
    expect(voiceProblems(sylo, "Max")).toEqual([]);
    expect(you).toContain("Jack is the main user of [[concept/your-sylo|Max]], a [[concept/sylo|Sylo]], and the main subject of this Mepedia.");
    expect(sylo).toContain("Max is [[person/you|Jack]]'s primary [[concept/sylo|Sylo]].");
    // every note the person's page rests on is cited by it: nothing of the seed is left under "Also noted"
    expect(you).toContain("Jack named Max and chose how Max looks.");
    // the person's page links the Sylo's and the page that says what Sylo is; the Sylo's links that one and the person's
    expect(sylo).toContain("[[concept/sylo|Sylo]]");
    expect(sylo).toContain("[[person/you|Jack]]");
  });

  it("writes the reference page as an encyclopedia does, each sentence cited to a note, every note to one source: About Sylo", {
    timeout: 40_000,
  }, async () => {
    const user = "mepedia-seed-guide";
    await seeded(user);
    const { pages, notes } = await snapshot(user);
    const sylo = byAddress(pages, "concept/sylo")?.article ?? "";
    expect(voiceProblems(sylo, "Sylo")).toEqual([]);
    // the lead says what the product is; the rest is in short sections a person reads in order
    expect(sylo).toMatch(/^Sylo is a privacy-focused personal AI that a person texts/);
    for (const heading of ["Core features", "Privacy", "How it differs from other AI apps"]) {
      expect(sylo).toContain(`## ${heading}`);
    }
    expect(sylo).not.toContain("[[concept/pod");
    // simple: no word of where chats go, and no promise that nothing leaves the device
    expect(sylo).not.toMatch(/model providers|never leaves|on your device/i);
    // each cites only notes that exist, every one of which cites the one built-in source
    const guideNotes = notes.filter((note) => note.about?.[0]?.name === SYLO_GUIDE.subject.name);
    const cited = [...sylo.matchAll(/\[\^n(\d+)\]/g)].map((match) => Number(match[1]));
    expect(new Set(cited)).toEqual(new Set(guideNotes.map((note) => note.id)));
    const sources = await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      return Promise.all(
        guideNotes.map(async (note) => {
          const refs = (await store.notes.list({ limit: 100 })).find((each) => each.id === note.id)?.sources ?? [];
          return Promise.all(refs.map((ref) => store.sources.get(ref.source)));
        }),
      );
    });
    const flat = sources.flat();
    expect(flat.length).toBeGreaterThan(0);
    expect(flat.every((source) => source?.kind === "document" && source.title === "About Sylo" && source.key === "sylo-guide")).toBe(true);
    expect(new Set(flat.map((source) => source?.source)).size).toBe(1);
  });

  it("puts the person's page and your Sylo's at the top of what matters, and the reference page in the middle", { timeout: 40_000 }, async () => {
    const user = "mepedia-seed-importance";
    await seeded(user);
    const { pages, notes } = await snapshot(user);
    expect(byAddress(pages, "person/you")?.importance).toBe(100);
    expect(byAddress(pages, "concept/your-sylo")?.importance).toBe(100);
    // a reference page is what its notes say (a half), a little more for citing several: well under the person's own
    expect(byAddress(pages, "concept/sylo")?.importance).toBeGreaterThanOrEqual(50);
    expect(byAddress(pages, "concept/sylo")?.importance).toBeLessThanOrEqual(60);
    // and the notes they rest on say so too, so a page the article pass writes from them is as important
    for (const note of notes.filter((each) => each.about === undefined || each.about[0]?.name === "Your Sylo")) {
      expect(note.importance).toBe(1);
    }
  });

  it("writes both of the person's pages again when a name changes, and the notes and the other pages are as they were", { timeout: 60_000 }, async () => {
    const user = "mepedia-seed-rename";
    const device = await seeded(user, "Max", "Jack");
    const before = await snapshot(user);
    await named(device, "Maple", "Jackie");
    await vi.waitFor(async () => expect(byAddress((await snapshot(user)).pages, "person/you")?.article).toContain("Jackie is the main user of"), {
      timeout: WAIT_MS,
    });
    const after = await snapshot(user);
    const you = byAddress(after.pages, "person/you");
    const sylo = byAddress(after.pages, "concept/your-sylo");
    expect(you?.version).toBe((byAddress(before.pages, "person/you")?.version ?? 0) + 1);
    expect(sylo?.article).toContain("Maple is [[person/you|Jackie]]'s primary [[concept/sylo|Sylo]].");
    expect(sylo?.article).not.toMatch(/Max|Jack\b/);
    expect(you?.article).not.toMatch(/Max|Jack\b/);
    expect(voiceProblems(you?.article ?? "", "Jackie")).toEqual([]);
    expect(after.notes).toHaveLength(before.notes.length);
    expect(byAddress(after.pages, "concept/sylo")).toEqual(byAddress(before.pages, "concept/sylo"));
    // the same names again: nothing is written
    await named(device, "Maple", "Jackie");
    await device.drain();
    expect((await snapshot(user)).pages.map((page) => [page.id, page.version])).toEqual(after.pages.map((page) => [page.id, page.version]));
    expect(await kept(user)).toEqual({ notes: 5 + GUIDE_NOTES, pages: 3 });
  });

  it("gives an account with no profile at all the three pages too, and writes the two of their own again once the Sylo has a name", {
    timeout: 60_000,
  }, async () => {
    const user = "mepedia-seed-no-profile";
    // As deployed: no wait for a name. Unset before the object first wakes, restored when this account has its pages.
    const seed = env as unknown as { MEPEDIA_SEED?: string | undefined };
    const waiting = seed.MEPEDIA_SEED;
    seed.MEPEDIA_SEED = undefined;
    try {
      const device = await connect(user);
      await device.open(0, SERVER_MINOR);
      await vi.waitFor(async () => expect((await snapshot(user)).pages.map((page) => page.address).sort()).toEqual(ADDRESSES), { timeout: WAIT_MS });
      const first = await snapshot(user);
      expect(await kept(user)).toEqual({ notes: first.notes.length, pages: 3 });
      expect(byAddress(first.pages, "person/you")?.article).not.toContain("Max");
      await named(device, "Max", "Jack");
      await vi.waitFor(async () => expect(byAddress((await snapshot(user)).pages, "concept/your-sylo")?.article).toContain("Max"), { timeout: WAIT_MS });
      expect((await snapshot(user)).pages).toHaveLength(3);
    } finally {
      seed.MEPEDIA_SEED = waiting;
    }
  });

  it("never says the person until they have a name, and writes the page again once they give one", { timeout: 60_000 }, async () => {
    const user = "mepedia-seed-unnamed";
    const device = await seeded(user, "Max", null);
    const first = byAddress((await snapshot(user)).pages, "person/you")?.article ?? "";
    expect(first).toContain("The owner is the main user of [[concept/your-sylo|Max]]");
    expect(first).not.toMatch(/\bthe person\b/iu);
    await named(device, "Max", "Jack");
    await vi.waitFor(async () => expect(byAddress((await snapshot(user)).pages, "person/you")?.article).toContain("Jack is the main user of"), {
      timeout: WAIT_MS,
    });
  });

  it("leaves a page the person edited, or the article pass wrote since, as it is when a name changes", { timeout: 60_000 }, async () => {
    const user = "mepedia-seed-theirs";
    const device = await seeded(user, "Max", "Jack");
    await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const pages = await store.pages.list({ limit: 50 });
      // the person writes their own page; the article pass writes your Sylo's again from another note
      const you = byAddress(pages, "person/you");
      const sylo = byAddress(pages, "concept/your-sylo");
      if (you === undefined || sylo === undefined) {
        throw new Error("no page");
      }
      const note = await store.notes.add("You like long walks.", Date.now(), { outside: false, by: "you" });
      await store.pages.write({ id: you.id }, `Jack likes long walks.[^n${note.id}]`, you.version, { outside: false, by: "you" }, Date.now());
      const [first] = (await store.notes.list({ limit: 100 })).filter((each) => each.about?.[0]?.name === "Your Sylo");
      await store.pages.write({ id: sylo.id }, `Max is a Sylo.[^n${first?.id}]`, sylo.version, { outside: false, by: "sylo" }, Date.now());
    });
    const before = await snapshot(user);
    const settledBefore = await settledBases(user);
    await named(device, "Maple", "Jackie");
    await device.drain();
    const after = await snapshot(user);
    expect(byAddress(after.pages, "person/you")).toEqual(byAddress(before.pages, "person/you"));
    expect(byAddress(after.pages, "concept/your-sylo")).toEqual(byAddress(before.pages, "concept/your-sylo"));
    // the seed settles only the pages it wrote: those it left alone are still due to the article pass under the new names
    expect(await settledBases(user)).toEqual(settledBefore);
  });

  it("makes no page of their own for a person who kept things here before the seed existed, and never brings back what they forgot", {
    timeout: 40_000,
  }, async () => {
    const user = "mepedia-seed-b";
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const note = await store.notes.add("You like long walks.", Date.now(), { outside: false, by: "you" });
      await store.pages.write({ subject: "you" }, `You like long walks.[^n${note.id}]`, 0, { outside: false, by: "you" }, Date.now());
    });
    await named(device);
    await device.drain();
    await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      await vi.waitFor(() => expect(state.storage.kv.get("mepedia.seeded")).toBe(1), { timeout: WAIT_MS });
    });
    const after = await snapshot(user);
    // theirs stays theirs; the reference pages come to everyone, and your Sylo's page is not made
    expect(after.pages.map((page) => page.address).sort()).toEqual(["concept/sylo", "person/you"]);
    expect(byAddress(after.pages, "person/you")?.by).toBe("you");
    expect(byAddress(after.pages, "person/you")?.article).toBe(`You like long walks.[^n1]`);
    expect(after.notes).toHaveLength(1 + GUIDE_NOTES);

    // They forget their page and its note: no sweep makes either again.
    await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const page = byAddress(await store.pages.list({ limit: 5 }), "person/you");
      if (page !== undefined) {
        await store.pages.remove(page.id, page.version, { outside: false, by: "you" }, Date.now());
      }
      await store.notes.remove({ ids: [1] }, Date.now());
    });
    await named(device, "Maple");
    await device.drain();
    const gone = await snapshot(user);
    expect(gone.pages.map((page) => page.address).sort()).toEqual(["concept/sylo"]);
    expect(gone.notes).toHaveLength(GUIDE_NOTES);
  });

  it("does not make a page they forgot again, the reference page included, and stops taking its notes out of the person's own count", {
    timeout: 60_000,
  }, async () => {
    const user = "mepedia-seed-c";
    const device = await seeded(user);
    expect(await kept(user)).toEqual({ notes: 5 + GUIDE_NOTES, pages: 3 });

    // They forget your Sylo's page, with its three notes: it stays forgotten.
    await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const pages = await store.pages.list({ limit: 50 });
      const notes = await store.notes.list({ limit: 100 });
      const page = byAddress(pages, "concept/your-sylo");
      if (page !== undefined) {
        await store.pages.remove(page.id, page.version, { outside: false, by: "you" }, Date.now());
      }
      await store.notes.remove({ ids: notes.filter((note) => note.about?.[0]?.name === "Your Sylo").map((note) => note.id) }, Date.now());
    });
    await named(device, "Maple");
    await device.drain();
    expect((await snapshot(user)).pages.map((page) => page.address).sort()).toEqual(["concept/sylo", "person/you"]);
    expect(await kept(user)).toEqual({ notes: 2 + GUIDE_NOTES, pages: 2 });

    // Their first real note then counts as the first: the person's own, apart from what the seed kept.
    await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.notes.add("You like long walks.", Date.now(), { outside: false, by: "you" });
      expect((await store.notes.count()) - (await seededKept(state.storage.kv, { notes: store.notes, pages: store.pages })).notes).toBe(1);
    });
  });

  it("brings an account seeded before up to date, once: the reference page added and the two pages written as an encyclopedia writes", {
    timeout: 60_000,
  }, async () => {
    const user = "mepedia-seed-migrate";
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    // The seed as it stood: two pages and their notes, no name, second person, a made record without a guide, and no marker of what it last wrote.
    await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const now = Date.now();
      const role = await store.notes.add("You are the person your Sylo works for, and the subject of this Mepedia.", now, { outside: false, by: "sylo" });
      const sylo = await store.notes.add("Your Sylo is the one you text to take care of life admin for you.", now, {
        outside: false,
        by: "sylo",
        about: [{ name: "Your Sylo", kind: "concept" }],
      });
      const chosen = await store.notes.add("You named your Sylo and chose how it looks.", now, {
        outside: false,
        by: "sylo",
        about: [{ name: "Your Sylo", kind: "concept" }],
      });
      const you = await store.pages.write(
        { subject: "you" },
        `You are the person your Sylo works for, and the subject of this Mepedia.[^n${role.id}]`,
        0,
        { outside: false, by: "sylo" },
        now,
      );
      const mine = await store.pages.write(
        { subject: { name: "Your Sylo", kind: "concept" } },
        `Your Sylo is the one you text to take care of life admin for you.[^n${sylo.id}] You named it and chose how it looks.[^n${chosen.id}]`,
        0,
        { outside: false, by: "sylo" },
        now,
      );
      state.storage.kv.put("mepedia.seeded", 1);
      state.storage.kv.put("mepedia.seed.made", {
        you: { role: role.id },
        sylo: { role: sylo.id, named: chosen.id },
        pages: [you.outcome === "done" ? you.page.id : "", mine.outcome === "done" ? mine.page.id : ""],
      });
    });
    await named(device, "Max", "Jack");
    await vi.waitFor(async () => expect((await snapshot(user)).pages.length).toBe(3), { timeout: WAIT_MS });
    await vi.waitFor(async () => expect(byAddress((await snapshot(user)).pages, "concept/your-sylo")?.article).toContain("Max is [[person/you|Jack]]"), {
      timeout: WAIT_MS,
    });
    const migrated = await snapshot(user);
    expect(voiceProblems(byAddress(migrated.pages, "person/you")?.article ?? "", "Jack")).toEqual([]);
    expect(voiceProblems(byAddress(migrated.pages, "concept/your-sylo")?.article ?? "", "Max")).toEqual([]);
    expect(byAddress(migrated.pages, "person/you")?.version).toBe(2);
    expect(await kept(user)).toEqual({ notes: 3 + GUIDE_NOTES, pages: 3 });

    // Again, and on another wake: the same, nothing doubled.
    await named(device, "Max", "Jack");
    await device.drain();
    const again = await snapshot(user);
    expect(again.pages.map((page) => [page.id, page.version])).toEqual(migrated.pages.map((page) => [page.id, page.version]));
    expect(again.notes).toHaveLength(migrated.notes.length);
  });

  it("writes only what it knows: an account whose start is not known gets no dated note, and one that is gets its own day", { timeout: 60_000 }, async () => {
    const unknown = "mepedia-seed-d";
    const known = "mepedia-seed-e";
    for (const [user, started] of [
      [unknown, 0],
      [known, Date.UTC(2026, 5, 3, 12)],
    ] as const) {
      const device = await connect(user);
      await device.open(0, SERVER_MINOR);
      await runInDurableObject(syloStub(env, user), (_instance, state) => state.storage.kv.put(STORAGE_START_KEY, started));
      await named(device);
      await vi.waitFor(async () => expect((await snapshot(user)).pages.length).toBe(3), { timeout: WAIT_MS });
    }
    const own = (snap: Awaited<ReturnType<typeof snapshot>>) => snap.notes.filter((note) => note.about === undefined || note.about[0]?.name === "Your Sylo");
    const withoutDay = await snapshot(unknown);
    expect(own(withoutDay)).toHaveLength(3);
    expect(
      own(withoutDay)
        .map((note) => note.text)
        .join(" "),
    ).not.toMatch(/\d{4}/);
    const own2 = ["person/you", "concept/your-sylo"].map((address) => byAddress(withoutDay.pages, address)?.article ?? "");
    expect(own2.join(" ")).not.toMatch(/\d{4}/);
    const dated = await snapshot(known);
    expect(own(dated)).toHaveLength(5);
    expect(
      own(dated)
        .map((note) => note.text)
        .join(" "),
    ).toContain("Jun 3, 2026");
    expect(["person/you", "concept/your-sylo"].map((address) => byAddress(dated.pages, address)?.article ?? "").join(" ")).toContain("2026-06-03");
  });

  it("makes nothing with remembering off, and its pages when remembering comes back", { timeout: 40_000 }, async () => {
    const user = "mepedia-seed-f";
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    const store = (await device.until((frame) => frame.type === "keeping")).frame;
    if (store.type !== "keeping") {
      throw new Error("no keeping");
    }
    device.send({
      type: "keeping_set",
      opId: "off-1",
      keeping: { remember: false, say: true, leaveOut: [] },
      version: store.version,
      store: String(store.store),
    });
    await device.until((frame) => frame.type === "keeping_result" && frame.opId === "off-1");
    await named(device);
    await device.drain();
    expect((await snapshot(user)).pages).toEqual([]);
    expect((await snapshot(user)).notes).toEqual([]);
    expect(await runInDurableObject(syloStub(env, user), (_instance, state) => state.storage.kv.get("mepedia.seeded"))).toBeUndefined();

    device.send({
      type: "keeping_set",
      opId: "on-1",
      keeping: { remember: true, say: true, leaveOut: [] },
      version: store.version + 1,
      store: String(store.store),
    });
    await device.until((frame) => frame.type === "keeping_result" && frame.opId === "on-1");
    await named(device, "Maple");
    await vi.waitFor(async () => expect((await snapshot(user)).pages.length).toBe(3), { timeout: WAIT_MS });
  });

  it("carries on from the notes a cut-off try kept, and never keeps one twice", { timeout: 40_000 }, async () => {
    const user = "mepedia-seed-g";
    const device = await connect(user);
    await device.open(0, SERVER_MINOR);
    // The first try kept the person's first note, wrote its id down, and was cut off before anything else.
    await runInDurableObject(syloStub(env, user), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const note = await store.notes.add("You started your Sylo on Jun 3, 2026.", Date.now(), { outside: false, by: "sylo" });
      state.storage.kv.put("mepedia.seed.made", { you: { started: note.id }, sylo: {}, guide: {}, pages: [] });
    });
    await named(device);
    await vi.waitFor(async () => expect((await snapshot(user)).pages.length).toBe(3), { timeout: WAIT_MS });
    const after = await snapshot(user);
    expect(after.notes).toHaveLength(5 + GUIDE_NOTES);
    expect(after.notes.filter((note) => note.text.startsWith("You started your Sylo"))).toHaveLength(1);
    expect(await kept(user)).toEqual({ notes: 5 + GUIDE_NOTES, pages: 3 });
  });

  describe("an account whose guide is of the first revision (two pages, the pod's apart)", () => {
    /** The operator's setting, as the Worker would read it; restored when the account is done. */
    const migrating = async <T>(mode: string | undefined, run: () => Promise<T>): Promise<T> => {
      const operator = env as unknown as { GUIDE_MIGRATE?: string | undefined };
      const before = operator.GUIDE_MIGRATE;
      operator.GUIDE_MIGRATE = mode;
      try {
        return await run();
      } finally {
        operator.GUIDE_MIGRATE = before;
      }
    };

    /** The seed as it stood at the first revision: the person's page, a Sylo page that says "first Sylo", "Sylo (product)" and "Pod", nothing the person touched. */
    async function firstRevision(
      user: string,
      then?: (store: PlainStore, pages: Awaited<ReturnType<PlainStore["pages"]["list"]>>, kv: DurableObjectStorage["kv"]) => Promise<void>,
    ): Promise<Device> {
      const device = await connect(user);
      await device.open(0, SERVER_MINOR);
      await runInDurableObject(syloStub(env, user), async (_instance, state) => {
        const store = new PlainStore(state.storage, "local");
        const now = Date.now();
        const own = { by: "sylo", outside: false } as const;
        const guideOf = { by: "sylo", importance: 0.5, sourceOrigin: { kind: "document", key: "sylo-guide", title: "About Sylo" } } as const;
        const sylo = { name: "Your Sylo", kind: "concept" } as const;
        const product = { name: "Sylo (product)", kind: "concept" } as const;
        const pod = { name: "Pod", kind: "concept" } as const;
        const role = await store.notes.add("Jack is the person their Sylo works for, and the subject of this Mepedia.", now, { ...own });
        const first = await store.notes.add("Your Sylo is the first Sylo that Jack created.", now, { ...own, about: [sylo] });
        const chosen = await store.notes.add("Jack named their Sylo and chose how it looks.", now, { ...own, about: [sylo] });
        const what = await store.notes.add("A Sylo is a personal being that a person texts to take care of their life admin.", now, {
          outside: false,
          ...guideOf,
          about: [product],
        });
        const one = await store.notes.add("A Sylo is a single, continuous conversation.", now, { outside: false, ...guideOf, about: [product] });
        const podWhat = await store.notes.add("A pod is a person's own private space in Sylo.", now, { outside: false, ...guideOf, about: [pod] });
        const wrote = async (subject: Parameters<PlainStore["pages"]["write"]>[0], article: string) => {
          const written = await store.pages.write(subject, article, 0, own, now);
          if (written.outcome !== "done") {
            throw new Error("not written");
          }
          return written.page.id;
        };
        const you = await wrote({ subject: "you" }, `Jack is the person their Sylo works for.[^n${role.id}]`);
        const mine = await wrote({ subject: sylo }, `Max is the first Sylo Jack created.[^n${first.id}] Jack named it and chose how it looks.[^n${chosen.id}]`);
        const guide = await wrote(
          { subject: product },
          `A Sylo is a personal being that a person texts to take care of their life admin.[^n${what.id}] A Sylo is a single, continuous conversation.[^n${one.id}]`,
        );
        const pods = await wrote({ subject: pod }, `A pod is a person's own private space in Sylo.[^n${podWhat.id}]`);
        state.storage.kv.put("mepedia.seeded", 1);
        state.storage.kv.put("mepedia.seed.guide", 1);
        state.storage.kv.put("mepedia.seed.made", {
          you: { role: role.id },
          sylo: { role: first.id, named: chosen.id },
          guide: { "sylo.what": what.id, "sylo.one": one.id, "pod.what": podWhat.id },
          pages: [you, mine, guide, pods],
        });
        state.storage.kv.put("mepedia.seed.drawn", Object.fromEntries([you, mine, guide, pods].map((id) => [id, 1])));
        await then?.(store, await store.pages.list({ limit: 50 }), state.storage.kv);
      });
      return device;
    }

    const wake = async (device: Device): Promise<Device> => {
      await named(device, "Max", "Jack");
      await device.drain();
      return device;
    };
    const revision = (user: string) => runInDurableObject(syloStub(env, user), (_instance, state) => state.storage.kv.get("mepedia.seed.guide"));
    const dryMark = (user: string) => runInDurableObject(syloStub(env, user), (_instance, state) => state.storage.kv.get("mepedia.seed.guide_dry"));
    const titles = (snap: Awaited<ReturnType<typeof snapshot>>) => snap.pages.map((page) => `${page.address}|${page.title}`).sort();

    it("is left as it is with the setting off, and again with it on `dry`, which writes nothing", { timeout: 60_000 }, async () => {
      const off = "mepedia-seed-guide-off";
      const offDevice = await migrating(undefined, async () => wake(await firstRevision(off)));
      const before = await snapshot(off);
      expect(titles(before)).toEqual(["concept/pod|Pod", "concept/sylo-product|Sylo (product)", "concept/your-sylo|Your Sylo", "person/you|You"].sort());
      const dry = "mepedia-seed-guide-dry";
      const dryDevice = await migrating("dry", async () => wake(await firstRevision(dry)));
      for (const [user, device, mode] of [
        [off, offDevice, undefined],
        [dry, dryDevice, "dry"],
      ] as const) {
        const after = await snapshot(user);
        expect(titles(after)).toEqual(titles(before));
        expect(await revision(user)).toBe(1);
        // no note is made or taken, and the guide pages are not written
        expect(after.notes.map((note) => note.text).sort()).toEqual(before.notes.map((note) => note.text).sort());
        expect(byAddress(after.pages, "concept/sylo-product")?.version).toBe(1);
        // the Sylo page keeps its words ("first Sylo", over a note that says it) and the page it links, and the person's page says nothing new
        const sylo = byAddress(after.pages, "concept/your-sylo")?.article ?? "";
        expect(sylo).toContain("Max is the first [[concept/sylo-product|Sylo]] Jack created.");
        expect(sylo).not.toContain("primary");
        expect(byAddress(after.pages, "person/you")?.article).not.toContain("named");
        // and it still follows a new name, with the setting off or on `dry`: nothing waits for the operator
        await migrating(mode, async () => {
          await named(device, "Rex", "Jack");
          await device.drain();
        });
        await vi.waitFor(
          async () => expect(byAddress((await snapshot(user)).pages, "concept/your-sylo")?.article).toContain("Rex is the first [[concept/sylo-product|Sylo]]"),
          {
            timeout: WAIT_MS,
          },
        );
        expect(await revision(user)).toBe(1);
      }
      expect(await dryMark(dry)).toBe(GUIDE_REVISION);
      expect(await dryMark(off)).toBeUndefined();
      // Counted once a store: a later wake on `dry` doesn't page through every note again.
      const lines = vi.spyOn(console, "log");
      try {
        await migrating("dry", async () => {
          await named(dryDevice, "Ada", "Jack");
          await dryDevice.drain();
        });
        await vi.waitFor(async () => expect(byAddress((await snapshot(dry)).pages, "concept/your-sylo")?.article).toContain("Ada is the first"), {
          timeout: WAIT_MS,
        });
        expect(lines.mock.calls.filter(([line]) => String(line).includes("mepedia.guide_migrate"))).toEqual([]);
      } finally {
        lines.mockRestore();
      }
    });

    it("is taken to the one guide page and the primary Sylo's role when the setting is `apply`, once, with nothing doubled", { timeout: 60_000 }, async () => {
      const user = "mepedia-seed-guide-apply";
      const device = await migrating("apply", async () => {
        const on = await wake(await firstRevision(user));
        await vi.waitFor(async () => expect(await revision(user)).toBe(GUIDE_REVISION), { timeout: WAIT_MS });
        return on;
      });
      const done = await snapshot(user);
      expect(titles(done)).toEqual(["concept/sylo|Sylo", "concept/your-sylo|Your Sylo", "person/you|You"].sort());
      // the old guide notes and the pod's are gone; the new page cites its own notes only, all of them to the one source
      const guide = done.notes.filter((note) => note.about?.[0]?.name === SYLO_GUIDE.subject.name);
      expect(guide).toHaveLength(GUIDE_NOTES);
      expect(done.notes.some((note) => note.about?.[0]?.name === "Pod" || note.about?.[0]?.name === "Sylo (product)")).toBe(false);
      const page = byAddress(done.pages, "concept/sylo");
      expect(voiceProblems(page?.article ?? "", "Sylo")).toEqual([]);
      expect(new Set([...(page?.article ?? "").matchAll(/\[\^n(\d+)\]/g)].map((match) => Number(match[1])))).toEqual(new Set(guide.map((note) => note.id)));
      // the Sylo page says "primary Sylo" over a note that says it, and the note that said "first Sylo" is gone
      await vi.waitFor(async () => expect(byAddress((await snapshot(user)).pages, "concept/your-sylo")?.article).toContain("primary [[concept/sylo|Sylo]]"), {
        timeout: WAIT_MS,
      });
      const after = await snapshot(user);
      expect(after.notes.some((note) => /\bfirst Sylo\b/.test(note.text))).toBe(false);
      expect(byAddress(after.pages, "concept/your-sylo")?.article).not.toContain("first Sylo");
      expect(await kept(user)).toEqual({ notes: after.notes.length, pages: 3 });

      // Another wake, with the setting still on: nothing is written, nothing doubled.
      await migrating("apply", async () => {
        await named(device, "Max", "Jack");
        await device.drain();
      });
      const again = await snapshot(user);
      expect(again.pages.map((each) => [each.id, each.version])).toEqual(after.pages.map((each) => [each.id, each.version]));
      expect(again.notes).toHaveLength(after.notes.length);
    });

    it("moves what the person's own notes say about Sylo to the You and Sylo section, and replaces a page an import rewrote", { timeout: 60_000 }, async () => {
      const user = "mepedia-seed-guide-personal";
      await migrating("apply", async () => {
        const device = await firstRevision(user, async (store, pages) => {
          const product = { name: "Sylo (Product)", kind: "concept" } as const;
          const mine = await store.notes.add("Jack builds Sylo and tests it every week.", Date.now(), { outside: false, by: "you", about: [product] });
          const guide = pages.find((page) => page.address === "concept/sylo-product");
          if (guide === undefined) {
            throw new Error("no guide page");
          }
          // an import rewrote the page: it cites the person's note and says what it likes
          await store.pages.write(
            { id: guide.id },
            `Sylo is a project Jack builds.[^n${mine.id}]`,
            guide.version,
            { outside: false, by: "import" },
            Date.now(),
          );
        });
        await named(device, "Max", "Jack");
        await vi.waitFor(async () => expect(await revision(user)).toBe(GUIDE_REVISION), { timeout: WAIT_MS });
      });
      const after = await snapshot(user);
      expect(titles(after)).toEqual(["concept/sylo|Sylo", "concept/your-sylo|Your Sylo", "person/you|You"].sort());
      const article = byAddress(after.pages, "concept/sylo")?.article ?? "";
      expect(article).toContain("## You and Sylo");
      expect(article.slice(article.indexOf("## You and Sylo"))).toMatch(/Jack builds Sylo and tests it every week\.\[\^n\d+\]/);
      // the note is about the subject Sylo now, and is still the person's
      const note = after.notes.find((each) => each.text.startsWith("Jack builds Sylo"));
      expect(note?.about?.[0]?.name).toBe("Sylo");
      expect(note?.by).toBe("you");
    });

    it("carries on a try cut off while it made the new guide's notes, using the ones kept and never keeping a note twice", { timeout: 60_000 }, async () => {
      const user = "mepedia-seed-guide-remake";
      const device = await firstRevision(user, async (store, pages, kv) => {
        const guide = pages.find((page) => page.address === "concept/sylo-product");
        const pod = pages.find((page) => page.address === "concept/pod");
        if (guide === undefined || pod === undefined) {
          throw new Error("no guide page");
        }
        // the old guide is taken away already; three of the new notes are kept and written down
        const oldIds = (await store.notes.list({ limit: 100 }))
          .filter((note) => note.about?.[0]?.name === "Sylo (product)" || note.about?.[0]?.name === "Pod")
          .map((note) => note.id);
        await store.pages.remove(guide.id, guide.version, { outside: false, by: "sylo" }, Date.now());
        await store.pages.remove(pod.id, pod.version, { outside: false, by: "sylo" }, Date.now());
        await store.notes.remove({ ids: oldIds }, Date.now());
        const newGuide: Record<string, number> = {};
        for (const [key, text] of Object.entries(SYLO_GUIDE.notes).slice(0, 3)) {
          const note = await store.notes.add(text, Date.now(), {
            outside: false,
            by: "sylo",
            about: [SYLO_GUIDE.subject],
            importance: 0.5,
            sourceOrigin: { kind: "document", key: "sylo-guide", title: "About Sylo" },
          });
          newGuide[`sylo.${key}`] = note.id;
        }
        const made = kv.get("mepedia.seed.made") as { you: object; sylo: object; pages: string[] };
        kv.put("mepedia.seed.made", { ...made, guide: newGuide, pages: made.pages.filter((id) => id !== guide.id && id !== pod.id) });
      });
      await migrating("apply", async () => {
        await named(device, "Max", "Jack");
        await vi.waitFor(async () => expect(await revision(user)).toBe(GUIDE_REVISION), { timeout: WAIT_MS });
      });
      const after = await snapshot(user);
      expect(titles(after)).toEqual(["concept/sylo|Sylo", "concept/your-sylo|Your Sylo", "person/you|You"].sort());
      expect(after.notes.filter((note) => note.about?.[0]?.name === SYLO_GUIDE.subject.name)).toHaveLength(GUIDE_NOTES);
      expect(await kept(user)).toEqual({ notes: after.notes.length, pages: 3 });
    });

    it("still writes the person's page again for a new name when they forgot the note that they named their Sylo", { timeout: 60_000 }, async () => {
      const user = "mepedia-seed-guide-forgot-named";
      const device = await firstRevision(user, async (store) => {
        const chosen = (await store.notes.list({ limit: 100 })).filter((note) => /named their Sylo/.test(note.text)).map((note) => note.id);
        await store.notes.remove({ ids: chosen }, Date.now());
      });
      await migrating(undefined, async () => {
        await named(device, "Max", "Jackie");
        await vi.waitFor(async () => expect(byAddress((await snapshot(user)).pages, "person/you")?.article).toContain("Jackie is the main user of"), {
          timeout: WAIT_MS,
        });
      });
    });

    it("leaves a guide page the person wrote, with the notes it cites, and still makes the Sylo page", { timeout: 60_000 }, async () => {
      const user = "mepedia-seed-guide-edited";
      await migrating("apply", async () => {
        const device = await firstRevision(user, async (store, pages) => {
          const guide = pages.find((page) => page.address === "concept/sylo-product");
          if (guide === undefined) {
            throw new Error("no guide page");
          }
          await store.pages.write({ id: guide.id }, `${guide.article} The person added this.`, guide.version, { outside: false, by: "you" }, Date.now());
        });
        await named(device, "Max", "Jack");
        await vi.waitFor(async () => expect(await revision(user)).toBe(GUIDE_REVISION), { timeout: WAIT_MS });
      });
      const after = await snapshot(user);
      // the person's page stays as it is, with the notes it cites; the pod's, which they never touched, goes; the Sylo page is made
      expect(titles(after)).toEqual(["concept/sylo-product|Sylo (product)", "concept/sylo|Sylo", "concept/your-sylo|Your Sylo", "person/you|You"].sort());
      const theirs = byAddress(after.pages, "concept/sylo-product");
      expect(theirs?.article).toContain("The person added this.");
      for (const cited of [...(theirs?.article ?? "").matchAll(/\[\^n(\d+)\]/g)].map((match) => Number(match[1]))) {
        expect(after.notes.some((note) => note.id === cited)).toBe(true);
      }
      expect(byAddress(after.pages, "concept/pod")).toBeUndefined();
    });
  });
});
