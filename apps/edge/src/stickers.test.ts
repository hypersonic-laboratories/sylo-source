// Stickers as your Sylo awards them: what each fact earns and what it never does, what is offered, the book's own rules (padding, a retired
// sticker kept as earned), and the desk that awards in the object's one order of changes, on the plaintext store, in workerd. A sticker is
// never awarded twice and never taken back, a retired one is never awarded again, a failure never reaches the op that caused it, and no id
// ever reaches a log line.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CLAIMABLE_STICKERS, RETIRED_STICKERS, STICKERS, STICKERS_CATALOG_VERSION } from "@sylo/protocol/client/stickers";
import { describe, expect, it, vi } from "vitest";
import { InOrder } from "./in-order.ts";
import type { LogEvent, LogFields } from "./log.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import {
  type EarnedSticker,
  emptyBook,
  grown,
  MAX_EARNED,
  paddedPayload,
  readBook,
  STICKERS_PAD_STEP,
  type StickerBook,
  type StickerStore,
  stickersPayload,
  unitedBook,
  withBooks,
} from "./sticker-book.ts";
import {
  type AlreadyTrue,
  alreadyEarned,
  awardIn,
  didItsJob,
  earnedBy,
  earnsTaskDone,
  MAX_HELD_SIGHTINGS,
  offeredStickers,
  type StickerFact,
  Stickers,
  type StickersHost,
  stickerSources,
} from "./stickers.ts";
import syloSource from "./sylo.ts?raw";

/** Where the tests' desks keep their word that an award may be owed, as your Sylo keeps it in its storage. */
const OWED_KEY = "stickers.owed";
/** Where the tests' desks keep what they saw without keys, as your Sylo keeps it in its storage. */
const HELD_KEY = "stickers.held";
const NOTHING: AlreadyTrue = { connections: 0, notes: 0, imported: 0, pages: 0, keeping: false, routines: 0, computers: 0 };
/** A Durable Object storage of the tests' own Worker that no Sylo runs in, so nothing but the test writes to it. */
const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const RETIRED_IDS: readonly string[] = RETIRED_STICKERS.map((sticker) => sticker.id);
const ACTIVE_IDS: readonly string[] = STICKERS.map((sticker) => sticker.id);

function bookWith(ids: readonly string[], extra: Partial<StickerBook> = {}): StickerBook {
  return { ...emptyBook(), earned: new Map(ids.map((id) => [id, { at: 1000, seen: false }])), ...extra };
}

/** Facts a commit point still tells the desk that earn nothing now: their stickers were retired. */
const EARNS_NOTHING: readonly StickerFact[] = [
  { fact: "profile_named" },
  { fact: "approved" },
  { fact: "declined" },
  { fact: "routine_ran", now: true },
  { fact: "reacted" },
  { fact: "sylo_reacted" },
  { fact: "thread_pinned" },
  { fact: "note_corrected" },
  { fact: "page_written" },
  { fact: "pages", count: 1 },
  { fact: "pages", count: 10 },
  { fact: "person_named" },
  { fact: "autonomy_set" },
  { fact: "autonomy_set", level: "proactive" },
  { fact: "autonomy_set", level: "transcendence" },
  { fact: "stopped" },
  { fact: "card_added" },
  { fact: "subjects", inUse: 0 },
  { fact: "subjects", inUse: 1 },
  { fact: "subjects", inUse: 10 },
  { fact: "subjects", inUse: 50 },
  { fact: "command_ran", namespace: "web", action: "search" },
  { fact: "command_ran", namespace: "web", action: "read" },
  { fact: "command_ran", namespace: "mail", action: "search" },
  { fact: "note_restored" },
  { fact: "claimed", id: "beat-three" },
  { fact: "claimed", id: "hello-named" },
];

describe("what earns a sticker", () => {
  const earns: readonly (readonly [StickerFact, readonly string[]])[] = [
    [{ fact: "connected", provider: "gmail", live: 1 }, ["hello-connected"]],
    // Neither the provider nor how many are connected earns more than the first account.
    [{ fact: "connected", provider: "outlook", live: 3 }, ["hello-connected"]],
    [{ fact: "imported", count: 1 }, ["hello-imported"]],
    [{ fact: "carried_out", kind: "send", namespace: "mail" }, ["day-sent"]],
    [{ fact: "carried_out", kind: "purchase", namespace: "shop" }, ["day-bagged"]],
    [{ fact: "carried_out", kind: "event", namespace: "calendar" }, ["day-penciled"]],
    [{ fact: "routine_signed" }, ["day-routine"]],
    [{ fact: "routine_ran" }, ["day-while-away"]],
    [{ fact: "run_done" }, ["day-done"]],
    [{ fact: "article_updated" }, ["mem-kept-current"]],
    // However many notes there are and whoever wrote them, a note kept earns only the first note's sticker.
    [{ fact: "note_kept", by: "sylo", live: 1 }, ["mem-noted"]],
    [{ fact: "note_kept", by: "you", live: 10 }, ["mem-noted"]],
    [{ fact: "note_kept", by: "import", live: 100 }, ["mem-noted"]],
    [{ fact: "note_kept", by: "sylo", live: 1000 }, ["mem-noted"]],
    [{ fact: "page_made" }, ["mem-page-one"]],
    [{ fact: "keeping_set" }, ["mem-house-rules"]],
    [{ fact: "feed_brief_set" }, ["hello-feed"]],
    [{ fact: "host_linked", platform: "macos" }, ["link-mac"]],
    // Any computer's desktop app earns the sticker for linking one: a Windows PC's as a Mac's.
    [{ fact: "host_linked", platform: "windows" }, ["link-mac"]],
    [{ fact: "claimed", id: "hello-kept-words" }, ["hello-kept-words"]],
  ];

  it.for(earns)("%o earns %o", ([fact, ids]) => {
    expect(earnedBy(fact)).toEqual(ids);
  });

  // A task done earns its sticker only if it did its job: a browser task that never reached a page (a No to opening the site, an ask that
  // timed out) ended done in its own words but did nothing, and asked to try again.
  it.for([
    ["a task that is no browser task", {}, true],
    ["a browser task that reached a site", { browsed: true as const, sites: ["example.com"] }, true],
    ["a browser task that reached several sites", { browsed: true as const, sites: ["news.ycombinator.com", "openai.com"] }, true],
    ["a browser task whose page never reached a site", { browsed: true as const }, false],
    ["a browser task that names no sites", { browsed: true as const, sites: [] }, false],
  ] as const)("%s: did its job is %s", ([, run, did]) => {
    expect(didItsJob(run)).toBe(did);
  });

  // An opened browser the person handed back and nobody used closes `done` with the reason `unused`: nothing was done for them, so it earns no
  // sticker for a task done; one a note turned into a task of its own ends with no reason and earns it as any task does. An import earns its own.
  it.for([
    ["a task that ended done", { ended: "done" as const }, true],
    ["an opened browser a note turned into a task, ended done", { ended: "done" as const }, true],
    ["an opened browser that closed unused", { ended: "done" as const, reason: "unused" as const }, false],
    ["an import that ended done", { ended: "done" as const, external: true as const }, false],
    ["a task that failed", { ended: "failed" as const }, false],
    ["a task that was stopped", { ended: "stopped" as const }, false],
  ] as const)("%s: earns the sticker for a task done is %s", ([, report, earned]) => {
    expect(earnsTaskDone(report)).toBe(earned);
  });

  // The call site of the rule: `ended` in sylo.ts is the one place a run's end can award the sticker, and it asks `earnsTaskDone`. A run end driven to this
  // point needs a box and a model in workerd, so the wire is held by reading the source: only that predicate leads to `#taskDone`, and nothing else calls it.
  it("awards the sticker for a task done from a run's end only through earnsTaskDone", () => {
    const calls = [...syloSource.matchAll(/#taskDone\(/gu)];
    // (the definition and the one call)
    expect(calls).toHaveLength(2);
    expect(syloSource).toMatch(/if \(earnsTaskDone\(report\)\) \{\s*this\.#taskDone\(runId\);\s*\}/u);
    expect(syloSource).not.toMatch(/report\.ended === "done"\) \{\s*this\.#taskDone/u);
  });

  const never: readonly (readonly [string, StickerFact])[] = [
    ["an email sent through another namespace", { fact: "carried_out", kind: "send", namespace: "chat" }],
    ["a delete or a share carried out", { fact: "carried_out", kind: "delete", namespace: "mail" }],
    ["a command that isn't a web search or read", { fact: "command_ran", namespace: "web", action: "fetch" }],
    ["an import that brought nothing", { fact: "imported", count: 0 }],
    ["no account connected", { fact: "connected", provider: "gmail", live: 0 }],
    ["no note kept", { fact: "note_kept", by: "you", live: 0 }],
    ["a platform no device host has", { fact: "host_linked", platform: "linux" }],
    ["the person's own Chrome, which is no computer's desktop app", { fact: "host_linked", platform: "chrome" }],
    ["the box's code host", { fact: "host_linked", platform: "cloud" }],
    ["a claim of a sticker your Sylo awards itself", { fact: "claimed", id: "day-sent" }],
    ["a claim of an id no catalog has", { fact: "claimed", id: "zz-anything" }],
    ...EARNS_NOTHING.map((fact): readonly [string, StickerFact] => [`${JSON.stringify(fact)}, whose sticker was retired`, fact]),
  ];

  it.for(never)("never earns anything for %s", ([, fact]) => {
    expect(earnedBy(fact)).toEqual([]);
  });

  it("earns nothing for a fact no commit point tells any more", () => {
    for (const fact of [{ fact: "person_message", at: 1_728_043_200_000 }, { fact: "side_chat" }, { fact: "replied" }, { fact: "steered" }]) {
      expect(earnedBy(fact as unknown as StickerFact)).toEqual([]);
    }
  });

  it("earns a provider's sticker no more: no provider id names another sticker", () => {
    expect(earnedBy({ fact: "connected", provider: "dropbox", live: 1 })).toEqual(["hello-connected"]);
    expect(earnedBy({ fact: "connected", provider: "three", live: 2 })).toEqual(["hello-connected"]);
    expect(earnedBy({ fact: "connected", provider: "mac", live: 1 })).toEqual(["hello-connected"]);
  });

  it("can earn every sticker still awarded from some fact, so none is offered that nothing awards, and no retired sticker from any", () => {
    const facts: StickerFact[] = [...earns.map(([fact]) => fact), ...CLAIMABLE_STICKERS.map((id) => ({ fact: "claimed", id }) as const), ...EARNS_NOTHING];
    const reachable = new Set(facts.flatMap((fact) => earnedBy(fact)));
    expect(ACTIVE_IDS.filter((id) => !reachable.has(id))).toEqual([]);
    expect(RETIRED_IDS.filter((id) => reachable.has(id))).toEqual([]);
  });
});

describe("what is already true", () => {
  it("earns nothing for a Sylo that has done nothing yet", () => {
    expect(alreadyEarned(NOTHING)).toEqual([]);
  });

  it("earns from counts and flags alone, and only stickers still awarded", () => {
    const all: AlreadyTrue = { connections: 3, notes: 120, imported: 4, pages: 12, keeping: true, routines: 1, computers: 1 };
    expect(alreadyEarned(all)).toEqual(["hello-connected", "hello-imported", "mem-noted", "mem-page-one", "mem-house-rules", "day-routine", "link-mac"]);
    expect(alreadyEarned({ ...NOTHING, notes: 9, connections: 2, pages: 9 })).toEqual(["hello-connected", "mem-noted", "mem-page-one"]);
    // No count climbs to another sticker: a thousand notes, ten pages and three connections earn what one does.
    expect(alreadyEarned({ ...NOTHING, notes: 1000, pages: 10, connections: 3 })).toEqual(["hello-connected", "mem-noted", "mem-page-one"]);
    expect(RETIRED_IDS.filter((id) => alreadyEarned({ ...all, notes: 1000, connections: 3, pages: 50 }).includes(id))).toEqual([]);
  });
});

describe("what a server offers", () => {
  it("offers exactly the stickers still awarded whose source this server has, and leaves the dormant ones out", () => {
    const offered = offeredStickers(stickerSources("local"));
    // Neither a purchase, a calendar command nor the feed exists here yet.
    expect(offered).toEqual([
      "hello-kept-words",
      "hello-connected",
      "hello-imported",
      "day-sent",
      "day-routine",
      "day-while-away",
      "day-done",
      "mem-noted",
      "mem-page-one",
      "mem-house-rules",
      "mem-kept-current",
      "link-mac",
    ]);
    expect(ACTIVE_IDS.filter((id) => !offered.includes(id))).toEqual(["hello-feed", "day-bagged", "day-penciled"]);
    expect(offered.filter((id) => RETIRED_IDS.includes(id))).toEqual([]);
    // In the catalog's order.
    expect(offered).toEqual(ACTIVE_IDS.filter((id) => offered.includes(id)));
    // The Mac's hands only where a deployment offers them.
    expect(offeredStickers(stickerSources(undefined))).not.toContain("link-mac");
    for (const deployment of ["local", "staging", "production"] as const) {
      expect(offeredStickers(stickerSources(deployment)), deployment).toContain("link-mac");
    }
  });

  it("never offers a retired sticker, whatever the server has", () => {
    const everything = {
      providers: ["gmail", "outlook", "icloud"],
      actions: ["send", "purchase", "event", "delete", "share"] as const,
      wallet: true,
      hosts: true,
      autonomy: true,
      feed: true,
    };
    expect(offeredStickers(everything)).toEqual(ACTIVE_IDS);
    expect(offeredStickers({ providers: [], actions: [], wallet: false, hosts: false, autonomy: false, feed: false })).not.toContain("hello-connected");
    for (const sources of [stickerSources(undefined), stickerSources("local"), stickerSources("staging"), stickerSources("production"), everything]) {
      expect(offeredStickers(sources).filter((id) => RETIRED_IDS.includes(id))).toEqual([]);
    }
  });
});

describe("an award", () => {
  it("adds only what isn't earned, in the look of now, and keeps what is earned as it was", () => {
    const book = { ...emptyBook(), earned: new Map([["hello-kept-words", { at: 1000, seen: true, species: "hedgehog" }]]) };
    const made = awardIn(book, ["hello-kept-words", "mem-noted", "mem-noted"], { at: 2000, look: { species: "fox" }, quiet: false });
    expect(made?.awarded).toEqual(["mem-noted"]);
    expect([...(made?.book.earned ?? [])]).toEqual([
      ["hello-kept-words", { at: 1000, seen: true, species: "hedgehog" }],
      ["mem-noted", { at: 2000, seen: false, species: "fox" }],
    ]);
    expect(awardIn(made?.book ?? book, ["mem-noted"], { at: 3000, look: undefined, quiet: false })).toBeUndefined();
  });

  it("marks the sweep's awards quiet and unseen, with no look when your Sylo has none yet", () => {
    const made = awardIn(emptyBook(), ["mem-noted"], { at: 2000, look: undefined, quiet: true, sweptAt: 1 });
    expect(made?.book).toMatchObject({ sweptAt: 1, earned: new Map([["mem-noted", { at: 2000, seen: false, quiet: true }]]) });
  });

  it("never adds a retired sticker, even if it is asked to", () => {
    const how = { at: 2000, look: { species: "fox" }, quiet: false } as const;
    expect(awardIn(emptyBook(), ["beat-three", "hello-named"], how)).toBeUndefined();
    for (const id of RETIRED_IDS) {
      expect(awardIn(emptyBook(), [id], how)).toBeUndefined();
      expect(awardIn(emptyBook(), [id], { ...how, quiet: true })).toBeUndefined();
    }
    // Beside one that is awarded, only that one is added.
    const made = awardIn(emptyBook(), ["beat-three", "mem-noted", "hello-named", "day-done"], how);
    expect(made?.awarded).toEqual(["mem-noted", "day-done"]);
    expect([...(made?.book.earned.keys() ?? [])]).toEqual(["mem-noted", "day-done"]);
    // The sweep's mark still goes in when every id it was asked for was retired.
    const swept = awardIn(emptyBook(), ["beat-three"], { ...how, quiet: true, sweptAt: 2 });
    expect(swept?.awarded).toEqual([]);
    expect(swept?.book).toMatchObject({ sweptAt: 2, earned: new Map() });
  });

  it("keeps a retired sticker a book already holds as it was earned, whatever is awarded after it", () => {
    const book: StickerBook = {
      ...emptyBook(),
      version: 3,
      earned: new Map([
        ["beat-week", { at: 500, seen: true, species: "fox" }],
        ["sec-night-owl", { at: 700, seen: false, quiet: true }],
        ["tog-pinned", { at: 900, seen: false }],
      ]),
    };
    const made = awardIn(book, ["beat-week", "tog-pinned", "mem-noted"], { at: 2000, look: { species: "hedgehog" }, quiet: false });
    expect(made?.awarded).toEqual(["mem-noted"]);
    expect([...(made?.book.earned ?? [])]).toEqual([...book.earned, ["mem-noted", { at: 2000, seen: false, species: "hedgehog" }]]);
    expect(made === undefined ? "none" : grown(book, made.book)).toBeUndefined();
    // Asking for the ones it holds adds nothing.
    expect(awardIn(book, ["beat-week", "sec-night-owl", "tog-pinned"], { at: 3000, look: undefined, quiet: false })).toBeUndefined();
  });
});

describe("the book's record", () => {
  it("pads its plaintext to whole steps, which JSON reads as white space", () => {
    for (const ids of [[], ["hello-kept-words"], ACTIVE_IDS]) {
      const book = awardIn(emptyBook(), ids, { at: 1_800_000_000_000, look: { species: "hedgehog" }, quiet: false })?.book ?? emptyBook();
      const padded = paddedPayload(book);
      expect(padded.length).toBe(STICKERS_PAD_STEP);
      const payload = JSON.parse(new TextDecoder().decode(padded)) as Record<string, unknown>;
      expect(payload).toEqual(stickersPayload(book));
      expect(readBook(payload, book.version)).toEqual(book);
    }
  });

  it("reads back a book that holds retired stickers, every one as it was earned, and refuses to take one back", () => {
    const book: StickerBook = {
      ...emptyBook(),
      version: 4,
      introduced: true,
      zone: "Europe/Lisbon",
      days: [20_000, 20_001],
      earned: new Map([
        ["beat-week", { at: 500, seen: true, species: "fox" }],
        ["sec-night-owl", { at: 700, seen: false, quiet: true }],
        ["tog-pinned", { at: 900, seen: false, species: "hedgehog", bot: "round" }],
        ["mem-noted", { at: 1000, seen: false }],
      ]),
    };
    const payload = JSON.parse(new TextDecoder().decode(paddedPayload(book))) as Record<string, unknown>;
    expect(readBook(payload, book.version)).toEqual(book);
    expect(grown(book, { ...book, earned: new Map([...book.earned].slice(1)) })).toBe("revoked");
    expect(grown(book, { ...book, earned: new Map([...book.earned, ["beat-week", { at: 501, seen: true, species: "fox" }]]) })).toBe("rewritten");
    expect(
      grown(book, { ...book, earned: new Map([...book.earned].map(([id, entry]) => [id, id === "tog-pinned" ? { ...entry, species: "fox" } : entry])) }),
    ).toBe("rewritten");
    expect(grown(book, { ...book })).toBeUndefined();
  });
});

describe("the padding at its edges", () => {
  /** A book whose payload's JSON is exactly `size` bytes, made so by a member a newer version wrote. */
  function bookOfSize(size: number): StickerBook {
    const bare = new TextEncoder().encode(JSON.stringify(stickersPayload({ ...bookWith(["hello-kept-words"]), rest: { pad: "" } }))).length;
    return { ...bookWith(["hello-kept-words"]), rest: { pad: "x".repeat(size - bare) } };
  }

  it.for([
    [STICKERS_PAD_STEP - 1, STICKERS_PAD_STEP],
    [STICKERS_PAD_STEP, STICKERS_PAD_STEP],
    [STICKERS_PAD_STEP + 1, 2 * STICKERS_PAD_STEP],
    [3 * STICKERS_PAD_STEP, 3 * STICKERS_PAD_STEP],
    [100_000, 25 * STICKERS_PAD_STEP],
  ] as const)("pads a payload of %i bytes to %i, and reads it back as it was", ([size, padded]) => {
    const book = bookOfSize(size);
    const plaintext = paddedPayload(book);
    expect(plaintext.length).toBe(padded);
    expect(readBook(JSON.parse(new TextDecoder().decode(plaintext)) as Record<string, unknown>, book.version)).toEqual(book);
  });

  it("seals the fullest book a store can make, every id at its longest in the longest look, in a few steps", () => {
    const ids = Array.from({ length: MAX_EARNED }, (_, n) => `z${String(n).padStart(31, "0")}`);
    const look = { species: "s".repeat(64), bot: "b".repeat(64) };
    const full = awardIn(emptyBook(), ids, { at: Number.MAX_SAFE_INTEGER, look, quiet: true })?.book ?? emptyBook();
    expect(full.earned.size).toBe(MAX_EARNED);
    expect(paddedPayload(full).length).toBeLessThanOrEqual(16 * STICKERS_PAD_STEP);
  });
});

describe("books read back", () => {
  const a = bookWith(["beat-week", "sec-night-owl"], { introduced: true, days: [1, 2], zone: "Europe/Lisbon" });
  const b: StickerBook = {
    ...emptyBook(),
    earned: new Map([
      ["beat-week", { at: 500, seen: true }],
      ["mem-noted", { at: 2000, seen: false, quiet: true }],
    ]),
    days: [2, 3],
  };

  it("adds to a book this storage kept only what it lacks, rewriting nothing it holds, as a change of it must", () => {
    const merged = withBooks(a, [b]);
    expect(merged === undefined ? undefined : grown(a, merged)).toBeUndefined();
    expect(merged === undefined ? [] : [...merged.earned]).toEqual([
      ["beat-week", { at: 1000, seen: true }],
      ["sec-night-owl", { at: 1000, seen: false }],
      ["mem-noted", { at: 2000, seen: false, quiet: true }],
    ]);
    expect(merged).toMatchObject({ introduced: true, days: [1, 2, 3], zone: "Europe/Lisbon" });
    expect(merged === undefined ? undefined : withBooks(merged, [a, b])).toBeUndefined();
  });

  it("brings books together with each sticker as it was first earned, in the order earned, and no more than a book holds", () => {
    const united = unitedBook(b, [a]);
    expect([...united.earned]).toEqual([
      ["beat-week", { at: 500, seen: true }],
      ["sec-night-owl", { at: 1000, seen: false }],
      ["mem-noted", { at: 2000, seen: false, quiet: true }],
    ]);
    expect(united).toMatchObject({ introduced: true, days: [1, 2, 3], zone: "Europe/Lisbon" });
    const many = Array.from({ length: 150 }, (_, n) => `zz-${n}`);
    const big = unitedBook(bookWith(many), [bookWith(many.map((id) => `${id}-b`))]);
    expect(big.earned.size).toBe(MAX_EARNED);
    expect(paddedPayload(big).length % STICKERS_PAD_STEP).toBe(0);
  });
});

interface Desk {
  readonly storage: DurableObjectStorage;
  readonly desk: Stickers;
  readonly store: StickerStore;
  readonly order: InOrder;
  readonly logs: string[];
  readonly changed: { readonly book: StickerBook; readonly awarded: readonly string[] }[];
  readonly failed: unknown[];
  look: { species: string } | undefined;
  ready: boolean;
  now: number;
  truth: AlreadyTrue;
  readonly alreadyTrue: ReturnType<typeof vi.fn>;
  /** What the store counts now, for a count a commit point hands over: the notes kept and the subjects in use. A thrower stands for locked. */
  counts: { notes: () => Promise<number>; subjects: () => Promise<number> };
  /** The desk a new life of the object makes, over the same storage: a restart. `host` changes what it is given. */
  restart(host?: Partial<StickersHost>): Stickers;
}

const TRUE_NOW: AlreadyTrue = { connections: 1, notes: 12, imported: 0, pages: 0, keeping: false, routines: 0, computers: 0 };

/** A desk over a plaintext store in a storage of its own. */
async function withDesk(use: (desk: Desk) => Promise<void>, wrap: (store: StickerStore) => StickerStore = (store) => store): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`stickers-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = wrap(new PlainStore(state.storage, "local").stickers);
    const order = new InOrder();
    const logs: string[] = [];
    const changed: Desk["changed"] = [];
    const failed: unknown[] = [];
    const alreadyTrue = vi.fn(async () => world.truth);
    const host: StickersHost = {
      stickers: store,
      now: () => world.now,
      ready: () => world.ready,
      serialize: (task) => order.run(task),
      look: () => world.look,
      alreadyTrue,
      changed: (book, awarded) => changed.push({ book, awarded }),
      failed: (error) => failed.push(error),
      log: (event: LogEvent, fields: LogFields) => logs.push(JSON.stringify({ event, ...fields })),
      owing: {
        get: () => state.storage.kv.get(OWED_KEY) === true,
        set: (owed) => (owed ? state.storage.kv.put(OWED_KEY, true) : state.storage.kv.delete(OWED_KEY)),
      },
      held: {
        get: () => state.storage.kv.get(HELD_KEY),
        set: (held) => (held.length > 0 ? state.storage.kv.put(HELD_KEY, held) : state.storage.kv.delete(HELD_KEY)),
      },
      counts: { notes: () => world.counts.notes(), subjects: () => world.counts.subjects() },
    };
    const world: Desk = {
      storage: state.storage,
      desk: new Stickers(host),
      restart: (given = {}) => new Stickers({ ...host, serialize: (task) => new InOrder().run(task), ...given }),
      store,
      order,
      logs,
      changed,
      failed,
      look: { species: "hedgehog" },
      ready: true,
      now: 5000,
      truth: TRUE_NOW,
      alreadyTrue,
      counts: { notes: async () => 0, subjects: async () => 0 },
    };
    await use(world);
  });
}

async function earnedIds(store: StickerStore): Promise<string[]> {
  const read = await store.get();
  return read.state === "set" ? [...read.book.earned.keys()] : [];
}

describe("the desk", () => {
  it("awards after the op that saw the fact, in the object's order, and never makes that op wait for it", async () => {
    await withDesk(async ({ desk, store, order, changed }) => {
      const during = await order.run(async () => {
        desk.saw({ fact: "routine_signed" });
        // Still inside the op: the award waits its turn behind it.
        return earnedIds(store);
      });
      expect(during).toEqual([]);
      await desk.settled();
      expect(await earnedIds(store)).toEqual(["day-routine"]);
      expect(changed.map(({ awarded }) => awarded)).toEqual([["day-routine"]]);
    });
  });

  it("never awards a sticker twice: the same fact seen again, or sent twice, writes nothing and tells nothing", async () => {
    await withDesk(async ({ desk, store, changed, logs }) => {
      desk.saw({ fact: "note_kept", by: "sylo", live: 1 });
      desk.saw({ fact: "note_kept", by: "sylo", live: 1 });
      await desk.settled();
      desk.saw({ fact: "routine_signed" });
      await desk.settled();
      // More notes, by anyone, earn nothing more; nor does the routine again.
      desk.saw({ fact: "note_kept", by: "you", live: 10 });
      desk.saw({ fact: "routine_signed" });
      await desk.settled();
      expect(await earnedIds(store)).toEqual(["mem-noted", "day-routine"]);
      expect(changed.map(({ awarded }) => awarded)).toEqual([["mem-noted"], ["day-routine"]]);
      expect(logs).toEqual([
        JSON.stringify({ event: "stickers.awarded", count: 1, quiet: false }),
        JSON.stringify({ event: "stickers.awarded", count: 1, quiet: false }),
      ]);
      expect(await store.get()).toMatchObject({ book: { version: 2 } });
    });
  });

  it("draws each sticker in the look it was earned in: a later look changes none earned before it", async () => {
    await withDesk(async (world) => {
      world.desk.saw({ fact: "imported", count: 3 });
      await world.desk.settled();
      world.look = { species: "fox" };
      world.desk.saw({ fact: "keeping_set" });
      await world.desk.settled();
      const read = await world.store.get();
      expect(read.state === "set" ? Object.fromEntries(read.book.earned) : {}).toEqual({
        "hello-imported": { at: 5000, seen: false, species: "hedgehog" },
        "mem-house-rules": { at: 5000, seen: false, species: "fox" },
      });
    });
  });

  it("keeps no look a book can't hold: a species that isn't an id leaves the sticker drawn in the current look", async () => {
    await withDesk(async (world) => {
      world.look = { species: "a fox!" };
      world.desk.saw({ fact: "run_done" });
      await world.desk.settled();
      const read = await world.store.get();
      expect(read.state === "set" ? read.book.earned.get("day-done") : undefined).toEqual({ at: 5000, seen: false });
      expect(world.failed).toEqual([]);
    });
  });

  it("leaves a book that holds retired stickers as it is when it awards one that is still awarded", async () => {
    await withDesk(async (world) => {
      const before: Record<string, EarnedSticker> = {
        "beat-week": { at: 500, seen: true, species: "fox" },
        "sec-night-owl": { at: 700, seen: false, quiet: true },
        "tog-pinned": { at: 900, seen: false },
      };
      await world.store.update((book) => ({ ...book, earned: new Map(Object.entries(before)) }));
      world.desk.saw({ fact: "keeping_set" });
      // The same facts that once earned them, seen again, add nothing and take nothing.
      world.desk.saw({ fact: "stopped" });
      world.desk.saw({ fact: "thread_pinned" });
      await world.desk.settled();
      const read = await world.store.get();
      expect(read.state === "set" ? Object.fromEntries(read.book.earned) : {}).toEqual({
        ...before,
        "mem-house-rules": { at: 5000, seen: false, species: "hedgehog" },
      });
      expect(world.changed.map(({ awarded }) => awarded)).toEqual([["mem-house-rules"]]);
    });
  });

  it("drops a fact that earns nothing before any book is read: nothing is queued, read, written, held, owed or logged", async () => {
    const touched: string[] = [];
    const watched = (store: StickerStore): StickerStore => ({
      get: () => {
        touched.push("get");
        return store.get();
      },
      counts: () => store.counts(),
      update: (apply) => {
        touched.push("update");
        return store.update(apply);
      },
    });
    await withDesk(async (world) => {
      const queued = vi.fn();
      const keptAlive = vi.fn();
      const owing = vi.fn();
      const desk = world.restart({
        serialize: (task) => {
          queued();
          return world.order.run(task);
        },
        keepAlive: keptAlive,
        owing: { get: () => false, set: owing },
      });
      for (const keys of [true, false]) {
        world.ready = keys;
        for (const fact of EARNS_NOTHING) {
          desk.saw(fact);
        }
        // A count of the subjects in use earns nothing now either.
        desk.saw({ count: "subjects" });
        await desk.settled();
      }
      expect(queued).not.toHaveBeenCalled();
      expect(keptAlive).not.toHaveBeenCalled();
      expect(owing).not.toHaveBeenCalled();
      expect(touched).toEqual([]);
      expect(world.storage.kv.get(HELD_KEY)).toBeUndefined();
      expect(world.logs).toEqual([]);
      expect(world.changed).toEqual([]);
      expect(world.failed).toEqual([]);
      expect(world.storage.sql.exec("SELECT COUNT(*) AS n FROM stickers").one().n).toBe(0);
      // Beside a fact that earns, they add nothing and cost the book no write.
      world.ready = true;
      desk.saw({ fact: "profile_named" });
      desk.saw({ fact: "page_made" });
      desk.saw({ fact: "reacted" });
      await desk.settled();
      expect(queued).toHaveBeenCalledOnce();
      expect(await world.store.get()).toMatchObject({ state: "set", book: { version: 1 } });
      expect(touched).toEqual(["update", "get"]);
    }, watched);
  });

  it("serializes awards made at once: every one is kept, each change one more version, none lost to another", async () => {
    await withDesk(async ({ desk, store }) => {
      const facts: StickerFact[] = [
        { fact: "routine_signed" },
        { fact: "profile_named" },
        { fact: "run_done" },
        { fact: "approved" },
        { fact: "page_made" },
        { fact: "keeping_set" },
        { fact: "article_updated" },
        { fact: "imported", count: 2 },
        { fact: "host_linked", platform: "macos" },
        { fact: "claimed", id: "hello-kept-words" },
        { fact: "stopped" },
      ];
      for (const fact of facts) {
        desk.saw(fact);
      }
      await desk.settled();
      expect(await earnedIds(store)).toEqual([
        "day-routine",
        "day-done",
        "mem-page-one",
        "mem-house-rules",
        "mem-kept-current",
        "hello-imported",
        "link-mac",
        "hello-kept-words",
      ]);
      // Eight facts earned; the three that earn nothing wrote nothing.
      expect(await store.get()).toMatchObject({ book: { version: 8 } });
    });
  });

  it("never fails the op that saw the fact: a store that throws is reported, the op ends as it would, and the next award goes on", async () => {
    let fail = true;
    const broken = (store: StickerStore): StickerStore => ({
      get: () => store.get(),
      counts: () => store.counts(),
      update: (apply) => {
        if (fail) {
          fail = false;
          return Promise.reject(new TypeError("expected a blob column"));
        }
        return store.update(apply);
      },
    });
    await withDesk(async ({ desk, store, order, failed, logs }) => {
      const op = order.run(async () => {
        desk.saw({ fact: "routine_signed" });
        return "done";
      });
      await expect(op).resolves.toBe("done");
      await desk.settled();
      expect(failed).toHaveLength(1);
      expect(logs).toEqual([JSON.stringify({ event: "stickers.unawarded", code: "failed" })]);
      desk.saw({ fact: "routine_signed" });
      await desk.settled();
      expect(await earnedIds(store)).toEqual(["day-routine"]);
    }, broken);
  });

  it("keeps an award whose telling fails: the failure is reported, and the book holds the sticker", async () => {
    await withDesk(async ({ desk, store, failed }) => {
      expect(desk).toBeInstanceOf(Stickers);
      const telling = vi.fn(() => {
        throw new Error("a socket closed");
      });
      const other = new Stickers({
        stickers: store,
        now: () => 1,
        ready: () => true,
        serialize: (task) => task(),
        look: () => undefined,
        alreadyTrue: async () => TRUE_NOW,
        changed: telling,
        failed: (error) => failed.push(error),
        log: () => undefined,
      });
      other.saw({ fact: "run_done" });
      await other.settled();
      expect(telling).toHaveBeenCalledOnce();
      expect(failed).toHaveLength(1);
      expect(await earnedIds(store)).toEqual(["day-done"]);
    });
  });

  it("awards nothing without keys, or when the keys go before the write: nothing is written, nothing is reported", async () => {
    const locked = (store: StickerStore): StickerStore => ({
      get: () => store.get(),
      counts: () => store.counts(),
      update: () => Promise.reject(new SealedStoreLocked()),
    });
    await withDesk(async (world) => {
      world.ready = false;
      world.desk.saw({ fact: "routine_signed" });
      world.desk.sweep();
      await world.desk.settled();
      expect(world.alreadyTrue).not.toHaveBeenCalled();
      world.ready = true;
      world.desk.saw({ fact: "routine_signed" });
      await world.desk.settled();
      expect(await world.store.get()).toEqual({ state: "default" });
      expect(world.failed).toEqual([]);
      expect(world.logs).toEqual([
        JSON.stringify({ event: "stickers.unawarded", code: "no_keys", quiet: false }),
        JSON.stringify({ event: "stickers.unawarded", code: "no_keys", quiet: false }),
      ]);
      // Held for the next keys, once: the same fact seen twice waits as one.
      expect(world.storage.kv.get(HELD_KEY)).toEqual([{ fact: "routine_signed" }]);
    }, locked);
  });

  it("awards nothing into a book it can't read, and doesn't sweep it: what was earned is never written over", async () => {
    await withDesk(async (world) => {
      world.desk.saw({ fact: "routine_signed" });
      await world.desk.settled();
      world.storage.sql.exec("UPDATE stickers SET payload = '{\"v\":2}'");
      world.desk.saw({ fact: "run_done" });
      world.desk.sweep();
      await world.desk.settled();
      expect(world.alreadyTrue).not.toHaveBeenCalled();
      expect(world.storage.sql.exec("SELECT version, payload FROM stickers").toArray()).toEqual([{ version: 1, payload: '{"v":2}' }]);
      expect(world.failed).toEqual([]);
      expect(world.logs.slice(-2)).toEqual([
        JSON.stringify({ event: "stickers.unawarded", code: "unavailable", quiet: false }),
        JSON.stringify({ event: "stickers.unawarded", code: "unavailable", quiet: true }),
      ]);
    });
  });

  it("sweeps once per catalog version: what is already true is awarded quietly, and a second sweep reads nothing", async () => {
    await withDesk(async (world) => {
      world.desk.saw({ fact: "run_done" });
      world.desk.sweep();
      world.desk.sweep();
      await world.desk.settled();
      expect(world.alreadyTrue).toHaveBeenCalledOnce();
      const read = await world.store.get();
      expect(read).toMatchObject({ state: "set", book: { sweptAt: STICKERS_CATALOG_VERSION, version: 2 } });
      expect(read.state === "set" ? Object.fromEntries(read.book.earned) : {}).toEqual({
        "day-done": { at: 5000, seen: false, species: "hedgehog" },
        "hello-connected": { at: 5000, seen: false, quiet: true, species: "hedgehog" },
        "mem-noted": { at: 5000, seen: false, quiet: true, species: "hedgehog" },
      });
      expect(world.logs.at(-1)).toBe(JSON.stringify({ event: "stickers.awarded", count: 2, quiet: true }));
      // Something more is true now, but this catalog was swept: it is earned by its fact, never by another sweep.
      world.truth = { ...TRUE_NOW, keeping: true };
      world.desk.sweep();
      await world.desk.settled();
      expect(world.alreadyTrue).toHaveBeenCalledOnce();
      expect(await world.store.get()).toMatchObject({ book: { version: 2 } });
    });
  });

  it("sweeps only the stickers still awarded for a person who did a lot before the book, quietly, once per catalog version", async () => {
    await withDesk(async (world) => {
      world.truth = { connections: 3, notes: 1200, imported: 5, pages: 14, keeping: true, routines: 4, computers: 1 };
      world.desk.sweep();
      world.desk.sweep();
      await world.desk.settled();
      expect(world.alreadyTrue).toHaveBeenCalledOnce();
      const read = await world.store.get();
      const book = read.state === "set" ? read.book : emptyBook();
      expect([...book.earned.keys()]).toEqual(["hello-connected", "hello-imported", "mem-noted", "mem-page-one", "mem-house-rules", "day-routine", "link-mac"]);
      expect([...book.earned.values()].every((sticker) => sticker.quiet === true && !sticker.seen)).toBe(true);
      expect(book.sweptAt).toBe(STICKERS_CATALOG_VERSION);
      expect(world.changed.map(({ awarded }) => awarded.length)).toEqual([7]);
      expect(world.logs).toEqual([JSON.stringify({ event: "stickers.awarded", count: 7, quiet: true })]);
      // A new life at the same catalog reads nothing and writes nothing.
      const next = world.restart();
      next.sweep();
      await next.settled();
      expect(world.alreadyTrue).toHaveBeenCalledOnce();
      expect(world.changed).toHaveLength(1);
    });
  });

  it("makes no book for nothing: a person who has done nothing gets no record, and is looked over again at the next wake", async () => {
    await withDesk(async (world) => {
      world.truth = NOTHING;
      world.desk.sweep();
      await world.desk.settled();
      expect(await world.store.get()).toEqual({ state: "default" });
      expect(world.changed).toEqual([]);
      world.desk.sweep();
      await world.desk.settled();
      expect(world.alreadyTrue).toHaveBeenCalledTimes(2);
    });
  });

  it("marks a book swept that the sweep adds nothing to, so it isn't looked over again for this catalog", async () => {
    await withDesk(async (world) => {
      world.desk.saw({ fact: "keeping_set" });
      world.truth = { ...NOTHING, keeping: true };
      world.desk.sweep();
      await world.desk.settled();
      expect(await world.store.get()).toMatchObject({ state: "set", book: { version: 2, sweptAt: STICKERS_CATALOG_VERSION } });
      expect(world.changed.map(({ awarded }) => awarded)).toEqual([["mem-house-rules"], []]);
      world.desk.sweep();
      await world.desk.settled();
      expect(world.alreadyTrue).toHaveBeenCalledOnce();
    });
  });

  it("sweeps again for a newer catalog, adding only what isn't earned and leaving a retired sticker as it was", async () => {
    await withDesk(async (world) => {
      await world.store.update((book) => {
        const made = awardIn(book, ["hello-kept-words"], { at: 1000, look: undefined, quiet: false, sweptAt: STICKERS_CATALOG_VERSION - 1 });
        return made === undefined ? undefined : { ...made.book, earned: new Map([["beat-week", { at: 900, seen: true }], ...made.book.earned]) };
      });
      world.desk.sweep();
      await world.desk.settled();
      expect(world.alreadyTrue).toHaveBeenCalledOnce();
      const read = await world.store.get();
      expect(read.state === "set" ? Object.fromEntries(read.book.earned) : {}).toEqual({
        "beat-week": { at: 900, seen: true },
        "hello-kept-words": { at: 1000, seen: false },
        "hello-connected": { at: 5000, seen: false, quiet: true, species: "hedgehog" },
        "mem-noted": { at: 5000, seen: false, quiet: true, species: "hedgehog" },
      });
      expect(read).toMatchObject({ book: { sweptAt: STICKERS_CATALOG_VERSION } });
    });
  });

  it("sweeps again after a restart cut an award off before it was written, and brings back what a count shows", async () => {
    await withDesk(async (world) => {
      world.truth = { ...NOTHING, notes: 1 };
      world.desk.sweep();
      await world.desk.settled();
      expect(world.storage.kv.get(OWED_KEY)).toBeUndefined();
      // An op saw a fact and the object went before its award ran: the award was queued in memory alone.
      const cut = world.restart({ serialize: () => new Promise(() => undefined) });
      cut.saw({ fact: "keeping_set" });
      expect(world.storage.kv.get(OWED_KEY)).toBe(true);
      world.truth = { ...NOTHING, notes: 1, keeping: true };
      const next = world.restart();
      next.sweep();
      await next.settled();
      expect(world.alreadyTrue).toHaveBeenCalledTimes(2);
      const read = await world.store.get();
      expect(read.state === "set" ? read.book.earned.get("mem-house-rules") : undefined).toMatchObject({ quiet: true, seen: false });
      expect(world.storage.kv.get(OWED_KEY)).toBeUndefined();
      // Nothing is owed now: the next life's sweep reads nothing for this catalog.
      const after = world.restart();
      after.sweep();
      await after.settled();
      expect(world.alreadyTrue).toHaveBeenCalledTimes(2);
    });
  });

  it("keeps its word that an award is owed while one is missed (no keys, a failure, a book it can't read), and drops it once all are written", async () => {
    let fail = false;
    let saved = "";
    const flaky = (store: StickerStore): StickerStore => ({
      get: () => store.get(),
      counts: () => store.counts(),
      update: (apply) => (fail ? Promise.reject(new TypeError("expected a blob column")) : store.update(apply)),
    });
    await withDesk(async (world) => {
      world.desk.saw({ fact: "routine_signed" });
      await world.desk.settled();
      expect(world.storage.kv.get(OWED_KEY)).toBeUndefined();
      for (const miss of [
        () => {
          world.ready = false;
        },
        () => {
          fail = true;
        },
        () => {
          saved = String(world.storage.sql.exec("SELECT payload FROM stickers").one().payload);
          world.storage.sql.exec("UPDATE stickers SET payload = '{\"v\":2}'");
        },
      ]) {
        const desk = world.restart();
        miss();
        desk.saw({ fact: "run_done" });
        await desk.settled();
        [world.ready, fail] = [true, false];
        // Missed in this life: a later award that is written doesn't drop the word, only a sweep in the next life does.
        desk.saw({ fact: "page_made" });
        await desk.settled();
        expect(world.storage.kv.get(OWED_KEY)).toBe(true);
      }
      world.storage.sql.exec("UPDATE stickers SET payload = ?", saved);
      const next = world.restart();
      next.sweep();
      await next.settled();
      expect(world.storage.kv.get(OWED_KEY)).toBeUndefined();
      next.saw({ fact: "routine_ran" });
      await next.settled();
      expect(world.storage.kv.get(OWED_KEY)).toBeUndefined();
    }, flaky);
  });

  it("reads a count it is handed in the award's own step, after the op, and awards nothing for one that turns out to earn nothing", async () => {
    await withDesk(async (world) => {
      let reads = 0;
      world.counts.notes = async () => {
        reads += 1;
        return reads === 1 ? 0 : 3;
      };
      const during = await world.order.run(async () => {
        world.desk.saw({ count: "notes", by: "you" });
        world.desk.saw({ count: "notes", by: "you" });
        return reads;
      });
      expect(during).toBe(0);
      await world.desk.settled();
      expect(reads).toBe(2);
      expect(await earnedIds(world.store)).toEqual(["mem-noted"]);
    });
  });

  it("holds what it sees without keys, and awards it as it happened once keys come, before the sweep makes anything quiet", async () => {
    await withDesk(async (world) => {
      world.ready = false;
      world.desk.saw({ fact: "routine_ran" });
      world.desk.saw({ count: "notes", by: "you" });
      world.desk.saw({ fact: "keeping_set" });
      // What earns nothing is neither said nor held.
      world.desk.saw({ fact: "profile_named" });
      world.desk.saw({ fact: "reacted" });
      world.desk.saw({ fact: "routine_ran", now: true });
      await world.desk.settled();
      expect(await world.store.get()).toEqual({ state: "default" });
      // Said once each, as a code: never what was held.
      expect(world.logs).toEqual(Array.from({ length: 3 }, () => JSON.stringify({ event: "stickers.unawarded", code: "no_keys", quiet: false })));
      expect(world.storage.kv.get(HELD_KEY)).toHaveLength(3);
      world.ready = true;
      world.counts.notes = async () => 1;
      world.desk.sweep();
      await world.desk.settled();
      const read = await world.store.get();
      const book = read.state === "set" ? read.book : emptyBook();
      // Written once for all three, celebrated (not quiet); then the sweep adds what only it knows of, quietly.
      expect([...book.earned].filter(([, sticker]) => sticker.quiet !== true).map(([id]) => id)).toEqual(["day-while-away", "mem-noted", "mem-house-rules"]);
      expect(world.changed[0]?.awarded).toEqual(["day-while-away", "mem-noted", "mem-house-rules"]);
      expect([...book.earned].filter(([, sticker]) => sticker.quiet === true).map(([id]) => id)).toEqual(["hello-connected"]);
      // Nothing is held twice: a second wake awards nothing more.
      world.desk.sweep();
      await world.desk.settled();
      expect(world.changed).toHaveLength(2);
    });
  });

  it("never opens every note to count their subjects, which earn nothing now, and still counts the notes", async () => {
    await withDesk(async (world) => {
      const subjects = vi.fn(async () => 50);
      let reads = 0;
      world.counts.subjects = subjects;
      world.counts.notes = async () => {
        reads += 1;
        return 50;
      };
      world.desk.saw({ count: "subjects" });
      world.desk.saw({ count: "notes", by: "sylo" });
      world.desk.saw({ count: "subjects" });
      await world.desk.settled();
      expect(subjects).not.toHaveBeenCalled();
      expect(reads).toBe(1);
      // Fifty notes and fifty subjects earn the first note's sticker and no more.
      expect(await earnedIds(world.store)).toEqual(["mem-noted"]);
      expect(await world.store.get()).toMatchObject({ book: { version: 1 } });
    });
  });

  it("keeps what it holds without keys through an eviction, with no sticker id and no provider in what it keeps in the clear", async () => {
    await withDesk(async (world) => {
      world.ready = false;
      world.desk.saw({ fact: "routine_ran" });
      world.desk.saw({ fact: "connected", provider: "gmail", live: 1 });
      world.desk.saw({ fact: "carried_out", kind: "send", namespace: "mail" });
      // A fact with a count of its own, never taken for a count to read.
      world.desk.saw({ fact: "imported", count: 2 });
      world.desk.saw({ count: "notes", by: "you" });
      // Nothing it would earn: not kept at all.
      world.desk.saw({ fact: "command_ran", namespace: "notes", action: "add" });
      world.desk.saw({ fact: "carried_out", kind: "send", namespace: "test" });
      world.desk.saw({ fact: "subjects", inUse: 12 });
      world.desk.saw({ count: "subjects" });
      await world.desk.settled();
      const kept = JSON.stringify(world.storage.kv.get(HELD_KEY));
      expect(JSON.parse(kept)).toHaveLength(5);
      for (const id of [...ACTIVE_IDS, ...RETIRED_IDS]) {
        expect(kept).not.toContain(id);
      }
      expect(kept).not.toContain("gmail");

      // The object is evicted before the person's keys come: a new life finds what was held, and awards it as it happened.
      const next = world.restart();
      world.ready = true;
      world.truth = NOTHING;
      world.counts.notes = async () => 1;
      next.sweep();
      await next.settled();
      const read = await world.store.get();
      const book = read.state === "set" ? read.book : emptyBook();
      expect([...book.earned].filter(([, sticker]) => sticker.quiet !== true).map(([id]) => id)).toEqual([
        "day-while-away",
        "hello-connected",
        "day-sent",
        "hello-imported",
        "mem-noted",
      ]);
      expect(world.storage.kv.get(HELD_KEY)).toBeUndefined();
      // Awarded once: another life finds nothing held.
      const third = world.restart();
      third.sweep();
      await third.settled();
      expect(world.changed.map(({ awarded }) => awarded.length).filter((count) => count > 0)).toEqual([5]);
    });
  });

  it("ignores what it kept in the clear that isn't a fact it knows or that no longer earns, and never fails for it", async () => {
    await withDesk(async (world) => {
      world.storage.kv.put(HELD_KEY, [
        { fact: "claimed", id: "hello-kept-words" },
        { fact: "person_message", at: 1_728_043_200_000 },
        { fact: "person_message", at: "noon" },
        { fact: "side_chat" },
        { fact: "subjects", inUse: 50 },
        { fact: "subjects", inUse: "50" },
        { count: "subjects" },
        { fact: "pages", count: 10 },
        { fact: "autonomy_set", level: "transcendence" },
        { fact: "reacted" },
        { fact: "stopped" },
        "routine_ran",
        null,
        { fact: "routine_ran" },
      ]);
      const next = world.restart();
      world.truth = NOTHING;
      next.sweep();
      await next.settled();
      expect(await earnedIds(world.store)).toEqual(["day-while-away"]);
      expect(world.failed).toEqual([]);
      world.storage.kv.put(HELD_KEY, "not a list");
      const after = world.restart();
      after.sweep();
      await after.settled();
      expect(world.failed).toEqual([]);
    });
  });

  it("lets go of what an older life kept that no sticker is earned by now, so no message time stays in the clear for good", async () => {
    await withDesk(async (world) => {
      world.storage.kv.put(HELD_KEY, [{ fact: "person_message", at: 1_728_043_200_000 }, { fact: "approved" }, { fact: "reacted" }, { count: "subjects" }]);
      world.restart();
      expect(world.storage.kv.get(HELD_KEY)).toBeUndefined();
      // What still earns is kept, and the rest around it goes.
      world.storage.kv.put(HELD_KEY, [{ fact: "person_message", at: 1_728_043_200_000 }, { fact: "routine_ran" }]);
      world.restart();
      expect(world.storage.kv.get(HELD_KEY)).toEqual([{ fact: "routine_ran" }]);
    });
  });

  it("holds no more than it may: the same fact once, the newest past the most, the rest said as a count", async () => {
    await withDesk(async (world) => {
      world.ready = false;
      for (let n = 0; n < 10; n++) {
        world.desk.saw({ fact: "routine_ran" });
      }
      for (let count = 1; count <= MAX_HELD_SIGHTINGS + 4; count++) {
        world.desk.saw({ fact: "imported", count });
      }
      await world.desk.settled();
      expect(world.storage.kv.get(HELD_KEY)).toHaveLength(MAX_HELD_SIGHTINGS);
      // The oldest went: the routine's run, then the first four imports; said by how many, never which.
      const dropped = world.logs
        .filter((line) => line.includes("stickers.dropped"))
        .reduce((sum, line) => sum + (JSON.parse(line) as { count: number }).count, 0);
      expect(dropped).toBe(5);
      world.ready = true;
      world.truth = NOTHING;
      world.counts.notes = async () => {
        throw new SealedStoreLocked();
      };
      world.desk.saw({ count: "notes", by: "sylo" });
      await world.desk.settled();
      world.counts.notes = async () => 1;
      world.desk.sweep();
      await world.desk.settled();
      const read = await world.store.get();
      const book = read.state === "set" ? read.book : emptyBook();
      expect([...book.earned.keys()]).toEqual(["hello-imported", "mem-noted"]);
      expect(world.failed).toEqual([]);
    });
  });

  it("never throws into the op that saw a fact, nor makes it wait, whatever its host does", async () => {
    await withDesk(async (world) => {
      let reads = 0;
      const stalled = world.restart({
        // A book that never answers: the op's own step must not wait on it.
        stickers: { get: () => world.store.get(), counts: () => world.store.counts(), update: () => new Promise(() => (reads += 1)) },
        owing: {
          get: () => false,
          set: () => {
            throw new Error("storage is full");
          },
        },
        keepAlive: () => {
          throw new Error("no context");
        },
      });
      expect(() => stalled.saw({ fact: "routine_signed" })).not.toThrow();
      expect(() => stalled.saw({ fact: "run_done" })).not.toThrow();
      // Returned before the book was touched: the award is the order's next step, never the op's.
      expect(reads).toBe(0);
      const throwing = world.restart({
        serialize: () => {
          throw new Error("closed");
        },
        held: {
          get: () => {
            throw new Error("unreadable");
          },
          set: () => {
            throw new Error("storage is full");
          },
        },
      });
      expect(() => throwing.saw({ fact: "routine_signed" })).not.toThrow();
      world.ready = false;
      expect(() => throwing.saw({ fact: "routine_signed" })).not.toThrow();
      // A fact that earns nothing never reaches the host at all.
      expect(() => throwing.saw({ fact: "approved" })).not.toThrow();
      await throwing.settled();
      expect(world.failed.length).toBeGreaterThan(0);
    });
  });

  it("puts no sticker id in a log line, an error report or a failure's words", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    await withDesk(async (world) => {
      for (const fact of [
        { fact: "keeping_set" },
        { fact: "profile_named" },
        { fact: "imported", count: 2 },
        { fact: "connected", provider: "gmail", live: 3 },
        { fact: "claimed", id: "hello-kept-words" },
      ] satisfies StickerFact[]) {
        world.desk.saw(fact);
      }
      world.desk.sweep();
      await world.desk.settled();
      // Every refusal the store can throw, as the error tracker would take it: its words and its stack.
      const held = await world.store.get();
      const book = held.state === "set" ? held.book : emptyBook();
      const [first] = book.earned.keys();
      const many = new Map([...ACTIVE_IDS, ...RETIRED_IDS, ...Array.from({ length: 200 }, (_, n) => `zz-${n}`)].map((id) => [id, { at: 1, seen: false }]));
      for (const change of [
        { ...book, earned: new Map() },
        { ...book, earned: new Map([...book.earned].map(([id, sticker]) => [id, { ...sticker, at: sticker.at + 1 }])) },
        { ...book, earned: many },
        { ...book, earned: new Map([...book.earned, ["Not An Id", { at: 1, seen: false }]]) },
      ]) {
        const refused = await world.store.update(() => change).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(Error);
        lines.push(String(refused), (refused as Error).stack ?? "");
      }
      expect(first).toBeDefined();
      // What the desk hands the error tracker when the store fails, and when telling of a change fails.
      const failing = world.restart({
        stickers: { get: () => world.store.get(), counts: () => world.store.counts(), update: () => Promise.reject(new TypeError("expected a blob column")) },
      });
      failing.saw({ fact: "run_done" });
      await failing.settled();
      const telling = world.restart({
        changed: () => {
          throw new Error("a socket closed");
        },
      });
      telling.saw({ fact: "page_made" });
      await telling.settled();
      expect(world.failed).toHaveLength(2);
      lines.push(...world.failed.flatMap((error) => [String(error), (error as Error).stack ?? "", JSON.stringify(error)]), ...world.logs);
    });
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      for (const id of [...ACTIVE_IDS, ...RETIRED_IDS]) {
        expect(line).not.toContain(id);
      }
    }
  });
});

describe("the facts the catalog's second version added, held without keys", () => {
  it("keeps each in the clear as kinds, counts and the plain words of what was done, and awards them as they happened once keys come", async () => {
    await withDesk(async (world) => {
      world.ready = false;
      const facts: StickerFact[] = [
        { fact: "routine_signed" },
        { fact: "routine_ran" },
        { fact: "run_done" },
        { fact: "page_made" },
        { fact: "article_updated" },
        { fact: "keeping_set" },
        { fact: "host_linked", platform: "macos" },
      ];
      for (const fact of facts) {
        world.desk.saw(fact);
      }
      await world.desk.settled();
      expect(world.storage.kv.get(HELD_KEY)).toEqual(facts);
      world.ready = true;
      world.truth = NOTHING;
      const next = world.restart();
      next.sweep();
      await next.settled();
      expect(await earnedIds(world.store)).toEqual([
        "day-routine",
        "day-while-away",
        "day-done",
        "mem-page-one",
        "mem-kept-current",
        "mem-house-rules",
        "link-mac",
      ]);
    });
  });

  it("reads a routine's run kept without its member as one that ran on its own, and one kept as asked for as one that earns nothing", async () => {
    await withDesk(async (world) => {
      world.storage.kv.put(HELD_KEY, [
        { fact: "routine_ran", now: "yes" },
        { fact: "pages", count: -1 },
      ]);
      world.truth = NOTHING;
      const next = world.restart();
      next.sweep();
      await next.settled();
      expect(await earnedIds(world.store)).toEqual(["day-while-away"]);
      expect(world.failed).toEqual([]);
    });
    await withDesk(async (world) => {
      world.storage.kv.put(HELD_KEY, [{ fact: "routine_ran", now: true }]);
      world.truth = NOTHING;
      const next = world.restart();
      next.sweep();
      await next.settled();
      expect(await earnedIds(world.store)).toEqual([]);
      expect(world.failed).toEqual([]);
    });
  });
});
