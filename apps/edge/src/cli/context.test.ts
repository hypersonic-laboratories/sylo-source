// The probe cases packages/cli runs on Node with its fake context, run here in workerd with the Durable Object's context: the Worker's own fetch,
// Response streams, URL parser and timers, with the network replaced by a scripted web, and the object's own store.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import { AlreadyNoted, type ContextStore, type NoteStore, type Sandbox, type SearchResult, SUBJECT_REFUSALS, type SubjectRefusal } from "@sylo/cli/context";
import { PROBE_CASES, PROBE_NOW, runProbe } from "@sylo/cli/context-probe";
import { FetchError, guardedFetch, USER_AGENT } from "@sylo/cli/guarded-fetch";
import { ManualsRead } from "@sylo/cli/run";
import { fixedClock, type KeptNote, memoryNotes, pageAt, recordingCards, scriptedSearch, type Web } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { sameNote } from "@sylo/loop/routine-raised";
import type { KeepingRead } from "@sylo/loop/store";
import { type NoteRefusal, NoteRefused, NotesFull, noteRefusals, type Store } from "@sylo/loop/store";
import { afterEach, describe, expect, expectTypeOf, test, vi } from "vitest";
import { SameNoteRefused } from "../notes.ts";
import { PlainStore } from "../plain-store.ts";
import { syloStub } from "../sylo.ts";
import { commandLineFor } from "./catalog.ts";
import { type CommandNotes, commandNotesOf, doContext, reactionContext } from "./context.ts";

/** The setting for what Sylo keeps while the person has set none: remembering, and nothing left out. */
const neverSet = async (): Promise<KeepingRead> => ({ state: "default" });

const RUN = new AbortController().signal;

afterEach(() => {
  vi.restoreAllMocks();
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

/** Answers the Worker's fetch from `web` with real Responses, and records each address asked for. */
function scriptWeb(web: Web): string[] {
  const fetched: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(init?.redirect).toBe("manual");
    expect(new Headers(init?.headers).get("user-agent")).toBe(USER_AGENT);
    const url = requestUrl(input);
    fetched.push(url);
    const page = pageAt(web, url);
    const headers = new Headers();
    if (page.location !== undefined) {
      headers.set("location", page.location);
    }
    if (page.contentType !== undefined) {
      headers.set("content-type", page.contentType);
    }
    return new Response(page.body ?? null, { status: page.status ?? 200, headers });
  });
  return fetched;
}

function probeContext(results: readonly SearchResult[] = [], store: ContextStore = { notes: memoryNotes() }) {
  const cards = recordingCards();
  const search = scriptedSearch(results);
  return { cards, search, ctx: doContext({ notesPages: undefined, keeping: neverSet, store, cards, search, clock: fixedClock(PROBE_NOW) }) };
}

describe("lab's look at a picture file", () => {
  test("reaches the context from the part the edge sets where the mode carries files-look, and is absent without it", () => {
    const parts = { notesPages: undefined, keeping: neverSet, store: { notes: memoryNotes() }, cards: recordingCards() };
    const fileLooks = { take: () => true, room: () => "ok" as const, picture: async () => ({ ok: false, why: "unavailable" }) as const };
    expect(doContext({ ...parts, fileLooks }).fileLooks).toBe(fileLooks);
    expect("fileLooks" in doContext(parts)).toBe(false);
  });
});

describe("handlers in workerd with the Durable Object's context", () => {
  test.for(PROBE_CASES)("$name", async (probe) => {
    const fetched = scriptWeb(probe.web ?? []);
    const { cards, search, ctx } = probeContext(probe.results);
    expect(await runProbe(probe, ctx, RUN)).toEqual(probe.steps.map((step) => step.answer));
    expect(fetched).toEqual(probe.fetched ?? []);
    expect(cards.asked.map((card) => card.title)).toEqual(probe.asked ?? []);
    expect(search.searched.map((request) => request.query)).toEqual(probe.searched ?? []);
  });

  test("takes the loop's store as it is, but for its notes, which it must be told the outside of (store provenance)", () => {
    // The loop's store reaches a handler through its notes, which must be told whether outside words were in view of each new note.
    const notesOf = (store: Store): ContextStore["notes"] => commandNotesOf(store.notes, false);
    expect(typeof notesOf).toBe("function");
  });

  test("has its own words for every refusal of a subject the store makes, and for nothing else", () => {
    expectTypeOf<Extract<NoteRefusal, `about_${string}`>>().toEqualTypeOf<SubjectRefusal>();
    expect(Object.keys(SUBJECT_REFUSALS).toSorted()).toEqual(noteRefusals.filter((code) => code.startsWith("about_")).toSorted());
  });

  test("says a full store's refusal, and a note the store won't take, to the model in fixed words", async () => {
    const refusing = (error: Error): ContextStore => ({ notes: { ...memoryNotes(), add: () => Promise.reject(error) } });
    const refusals = [
      [new NotesFull(), { code: "limit_reached", message: "The person's notes are full: a store keeps 2000 at first and more with each day." }],
      [new NoteRefused("text_too_long"), { code: "invalid_flag_value", message: "A note holds 1 to 2000 characters." }],
    ] as const;
    for (const [refusal, said] of refusals) {
      const error = await probeContext([], refusing(refusal))
        .ctx.store.notes.add("A note cn-ctx-5b1e", PROBE_NOW)
        .catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(CommandError);
      expect(error).toMatchObject({ error: said });
      expect(JSON.stringify((error as CommandError).error)).not.toContain("cn-ctx-5b1e");
    }
    // Anything else it throws stays what it was.
    const other = new Error("something else");
    await expect(probeContext([], refusing(other)).ctx.store.notes.add("A note", PROBE_NOW)).rejects.toBe(other);
  });

  test.for(PROBE_CASES)("$name, inside your Sylo's Durable Object on its own store", async (probe) => {
    const fetched = scriptWeb(probe.web ?? []);
    const result = await runInDurableObject(syloStub(env, `probe ${probe.name}`), async (_sylo, state) => {
      const { cards, ctx } = probeContext(probe.results, { notes: commandNotesOf(new PlainStore(state.storage, "local").notes, false) });
      // A signal is an I/O object: one made outside the Durable Object can't be used inside it, so the run's signal is made here.
      const seen = await runProbe(probe, ctx, new AbortController().signal);
      return { seen, asked: cards.asked.map((card) => card.title) };
    });
    expect(result).toEqual({ seen: probe.steps.map((step) => step.answer), asked: probe.asked ?? [] });
    expect(fetched).toEqual(probe.fetched ?? []);
  });

  test("reads the Worker's clock unless given one", () => {
    const before = Date.now();
    const now = doContext({ notesPages: undefined, keeping: neverSet, store: { notes: memoryNotes() }, cards: recordingCards() }).clock.now();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  test("cuts a streamed body at the caller's cap and cancels the rest", async () => {
    let cancelled = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent++;
          controller.enqueue(new Uint8Array(4).fill(0x60 + sent));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body);
    });
    const result = await probeContext().ctx.fetch("https://example.com/", { signal: RUN, maxBytes: 10 });
    expect([new TextDecoder().decode(result.body), result.truncated, cancelled]).toEqual(["aaaabbbbcc", true, true]);
  });

  test("times out with workerd's own timer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<never>(() => undefined));
    const get = guardedFetch({
      fetch: (url, init) => fetch(url, init),
      timeout: (ms) => AbortSignal.timeout(ms),
      limits: { maxBytes: 1024, timeoutMs: 20, maxRedirects: 5 },
    });
    const error = await get("https://example.com/", { signal: RUN }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(FetchError);
    expect(error).toMatchObject({ code: "timeout", hop: 0 });
  });
});

describe("the context of a turn the person's reaction started", () => {
  test("reaches the conversation and nothing else: every other service refuses, and the network is never asked", async () => {
    const fetched = scriptWeb([["https://example.com/", { contentType: "text/plain", body: "A page." }]]);
    const reacted: (string | undefined)[] = [];
    const ctx = reactionContext({
      react: async (emoji) => void reacted.push(emoji),
      handOn: async () => undefined,
      reply: async () => "theirs",
      skipOnboarding: async () => "settled",
    });
    const tries: (() => Promise<unknown>)[] = [
      () => ctx.fetch("https://example.com/", { signal: RUN }),
      () => ctx.search.search({ query: "hedgehogs", limit: 5, sites: [] }, RUN),
      () => ctx.store.notes.add("A note", PROBE_NOW),
      () => ctx.store.notes.list({ limit: 5, offset: 0 }),
      () => ctx.store.notes.search("note", 5),
      () => ctx.store.notes.subjects(),
      () => ctx.store.notes.edit(1, 1, { text: "Another" }, PROBE_NOW, "sylo"),
      () => ctx.store.notes.removeSeen([{ id: 1, version: 1 }], PROBE_NOW),
      () => ctx.runs.start({ title: "A task", brief: "Something slow." }, RUN, undefined),
      () => ctx.runs.peek(undefined, RUN),
      () => ctx.cards.ask({ title: "Which day?", options: [{ id: "a", label: "Friday" }], multiple: false }, RUN),
      () => ctx.approvals.propose({ namespace: "mail", action: "send", kind: "send", members: { to: ["ana@example.com"], text: "Hi" }, connection: "c" }, RUN),
      () => ctx.routines.list(RUN),
      () => ctx.connectors.connection({ namespace: "mail", level: "read" }, RUN),
      () => ctx.browser.call({ op: "observe", args: {} }, { signal: RUN }),
      () => ctx.hands.macs(),
      () => ctx.hands.call({ op: "notes_search", args: { query: "milk" } }, { signal: RUN }),
    ];
    for (const [index, use] of tries.entries()) {
      const error = await use().catch((reason: unknown) => reason);
      expect(error, `${index}`).toBeInstanceOf(CommandError);
    }
    expect(fetched).toEqual([]);
    await ctx.chat.react("👍", RUN);
    expect(reacted).toEqual(["👍"]);
  });

  test("any other turn or run gets the network and the store as ever, and reacts only when handed the conversation", async () => {
    scriptWeb([["https://example.com/", { contentType: "text/plain", body: "A page." }]]);
    const { ctx } = probeContext();
    expect(new TextDecoder().decode((await ctx.fetch("https://example.com/", { signal: RUN })).body)).toBe("A page.");
    const error = await ctx.chat.react("👍", RUN).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ error: { code: "not_allowed", message: "Only a turn of the conversation does this, never a task." } });
  });
});

/** A record of each change the store was asked for, as `recordedNotes` writes it. */
function logged(): { readonly log: unknown[] } {
  return { log: [] };
}

/** Notes that record, into `log`, each change the store was asked for. */
function recordedNotes(log: unknown[], kept: readonly KeptNote[] = KEPT): NoteStore {
  const notes = memoryNotes(kept);
  return {
    ...notes,
    add: (...args) => {
      log.push(["add", ...args]);
      return notes.add(...args);
    },
    edit: (...args) => {
      log.push(["edit", ...args]);
      return notes.edit(...args);
    },
    removeSeen: (...args) => {
      log.push(["remove", ...args]);
      return notes.removeSeen(...args);
    },
  };
}

const KEPT: readonly KeptNote[] = [
  { at: 1, text: "Gate code cn-ctx-4521", by: "you", topic: "Home" },
  { at: 2, text: "Call the plumber cn-ctx-0142", by: "import" },
];

function failure(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

describe("the person's notes as commands change them", () => {
  test("lists every subject the store holds, whatever the work, for the command to page: none is left out on the way", async () => {
    const many: KeptNote[] = Array.from({ length: 64 }, (_unused, index) => ({
      at: 1,
      text: `Note ${index}`,
      about: [{ name: `Thing ${index}`, kind: "concept" }],
    }));
    const ctx = doContext({
      notesPages: undefined,
      keeping: neverSet,
      store: { notes: memoryNotes(many) },
      cards: recordingCards(),
      clock: fixedClock(PROBE_NOW),
    });
    expect(await ctx.store.notes.subjects()).toHaveLength(64);
    const run = async (command: string): Promise<string> =>
      (await executeTool(commandLineFor("local"), { command }, { manuals: new ManualsRead(), ctx, signal: new AbortController().signal })).text;
    expect((await run("sylo note subjects --limit 50 --page 2")).split("\n")).toHaveLength(15);
  });

  test("a note about their Sylo's own working state is refused before anything is written, judged with the person's last message, and a failed check keeps the note", async () => {
    const said = {
      answered: ["First one.", "Sign in to npmjs in my Chrome with my saved login."],
      heard: [
        { text: "First one.", origin: "typed" as const },
        { text: "Sign in to npmjs in my Chrome with my saved login.", origin: "typed" as const },
        { text: "Tapped label", origin: "tapped" as const },
      ],
      context: ["Earlier Sylo words."],
      earlier: [],
    };
    const asked: [string, string | undefined][] = [];
    const log: string[] = [];
    const judged = doContext({
      notesPages: undefined,
      keeping: neverSet,
      store: { notes: recordedNotes(log, []) },
      cards: recordingCards(),
      said: async () => said,
      ownState: async (text, last) => {
        asked.push([text, last]);
        return text.includes("login");
      },
    });
    const run = async (command: string): Promise<string> =>
      (await executeTool(commandLineFor("local"), { command }, { manuals: new ManualsRead(), ctx: judged, signal: new AbortController().signal })).text;
    const refused = await run('sylo note add --text "Has a saved npmjs.com login in the Chrome browser"');
    expect(refused).toContain("Not kept: that is about Sylo's own working state");
    expect(refused).not.toContain("npmjs");
    expect(log).toEqual([]);
    expect(asked).toEqual([["Has a saved npmjs.com login in the Chrome browser", "Sign in to npmjs in my Chrome with my saved login."]]);
    expect(await run('sylo note add --text "Maya lives in Porto"')).toContain("Saved.");
    expect(log.length).toBeGreaterThan(0);
    // A turn that is no one's own judges the words alone.
    const task = doContext({
      notesPages: undefined,
      keeping: neverSet,
      store: { notes: recordedNotes([], []) },
      cards: recordingCards(),
      ownState: async (text, last) => {
        asked.push([text, last]);
        return false;
      },
    });
    expect(await task.store.notes.add("Maya lives in Porto", PROBE_NOW)).toMatchObject({ by: "sylo" });
    expect(asked.at(-1)).toEqual(["Maya lives in Porto", undefined]);
  });

  test("removes one note a call, by its id and the version read: several notes, none, no version, an import or every note never reach the store", async () => {
    const turn = logged();
    const notes = doContext({ notesPages: undefined, keeping: neverSet, store: { notes: recordedNotes(turn.log) }, cards: recordingCards() }).store.notes;
    const one = { code: "not_allowed", message: "A command removes one note at a time, by its id and the version it read." };
    const named: unknown[] = [
      [
        { id: 1, version: 1 },
        { id: 2, version: 1 },
      ],
      [],
      // The store's other removals, by the ids alone, of an import, of everything up to an id: none is a note as it was seen.
      { ids: [1], version: 1 },
      { batch: "b1" },
      { through: 2 },
      [{ id: "1", version: 1 }],
      [[1, 1]],
      [1],
      [null],
      // Without the version, the store could not tell a note that changed since.
      [{ id: 1 }],
      [{ id: 1, version: "1" }],
      // A number that is no id or version a store gives: none reaches the store's query.
      ...[0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53].flatMap((odd) => [[{ id: odd, version: 1 }], [{ id: 1, version: odd }]]),
    ];
    for (const seen of named) {
      expect(await failure(notes.removeSeen(seen as { id: number; version: number }[], PROBE_NOW)), JSON.stringify(seen)).toMatchObject({ error: one });
    }
    expect(turn.log).toEqual([]);
    // One note with something else beside its id and version: those two alone reach the store, as a removal by id, which leaves a put-back.
    await notes.removeSeen([{ id: 2, version: 1, batch: "b1", through: 2 } as { id: number; version: number }], PROBE_NOW);
    expect(turn.log).toEqual([["remove", [{ id: 2, version: 1 }], PROBE_NOW]]);
    expect((await notes.list({ limit: 5, offset: 0 })).map((note) => note.id)).toEqual([1]);
  });

  test("counts no change or removal of a note: one work changes thirty and removes thirty, past the 5 a turn and 20 a day there once were", async () => {
    const many: KeptNote[] = Array.from({ length: 60 }, (_unused, index) => ({ at: index + 1, text: `Fact number ${index + 1}`, by: "sylo" }));
    const log: unknown[] = [];
    const notes = doContext({ notesPages: undefined, keeping: neverSet, store: { notes: recordedNotes(log, many) }, cards: recordingCards() }).store.notes;
    for (let id = 1; id <= 30; id += 1) {
      expect(await notes.edit(id, 1, { topic: "Kept" }, PROBE_NOW, "sylo"), String(id)).toMatchObject({ outcome: "done" });
    }
    for (let id = 31; id <= 60; id += 1) {
      expect(await notes.removeSeen([{ id, version: 1 }], PROBE_NOW), String(id)).toMatchObject({ outcome: "done" });
    }
    expect(log).toHaveLength(60);
  });

  test("keeps a note under the topic its command gave and nothing else a caller names: never who wrote it, an import or a message", async () => {
    const log: unknown[] = [];
    const notes = doContext({ notesPages: undefined, keeping: neverSet, store: { notes: recordedNotes(log) }, cards: recordingCards() }).store.notes;
    const origin = { topic: "Health", by: "you", from: "paste", batch: "b1", seq: 4 };
    expect(await notes.add("Dentist on Friday", PROBE_NOW, origin)).toMatchObject({ by: "sylo", topic: "Health" });
    expect(log).toEqual([["add", "Dentist on Friday", PROBE_NOW, { topic: "Health" }]]);
  });

  test("keeps a note as short with the day it lasts until when its command says so, and still no member it has no say in", async () => {
    const log: unknown[] = [];
    const notes = doContext({ notesPages: undefined, keeping: neverSet, store: { notes: recordedNotes(log) }, cards: recordingCards() }).store.notes;
    const origin = { horizon: "short", until: "2026-10-19", by: "you", from: "paste", day: "2026-01-01" };
    expect(await notes.add("They fly to Lisbon on Thursday", PROBE_NOW, origin as never)).toMatchObject({ by: "sylo", horizon: "short", until: "2026-10-19" });
    expect(log).toEqual([["add", "They fly to Lisbon on Thursday", PROBE_NOW, { horizon: "short", until: "2026-10-19" }]]);
  });

  test("keeps how much a note matters when its command says so, and never the person's pin, its confidence or how often it was said", async () => {
    const log: unknown[] = [];
    const notes = doContext({ notesPages: undefined, keeping: neverSet, store: { notes: recordedNotes(log) }, cards: recordingCards() }).store.notes;
    const origin = { importance: 0.9, importanceBy: "you", confidence: 1, seen: 9, claim: "fact" };
    await notes.add("You live in Oakland", PROBE_NOW, origin as never);
    expect(log).toEqual([["add", "You live in Oakland", PROBE_NOW, { importance: 0.9 }]]);
  });

  test("makes each change as one call of the store it was handed, which answers the note before and after: what a host puts before the store hears them all", async () => {
    // A store a host put before the person's own, as one that tells their devices of each change would be.
    const heard: unknown[] = [];
    const kept = memoryNotes(KEPT);
    const telling: NoteStore = {
      ...kept,
      add: async (...args) => {
        const note = await kept.add(...args);
        heard.push({ kept: note });
        return note;
      },
      edit: async (...args) => {
        const edit = await kept.edit(...args);
        heard.push(edit);
        return edit;
      },
      removeSeen: async (...args) => {
        const removal = await kept.removeSeen(...args);
        heard.push(removal);
        return removal;
      },
    };
    const notes = doContext({ notesPages: undefined, keeping: neverSet, store: { notes: telling }, cards: recordingCards() }).store.notes;
    await notes.add("Dentist on Friday", PROBE_NOW, { topic: "Health" });
    await notes.edit(1, 1, { text: "Gate code 9999" }, PROBE_NOW, "sylo");
    await notes.removeSeen([{ id: 2, version: 1 }], PROBE_NOW);
    const [first, second] = KEPT;
    expect(heard).toEqual([
      { kept: { id: 3, at: PROBE_NOW, by: "sylo", text: "Dentist on Friday", topic: "Health", version: 1 } },
      {
        outcome: "done",
        note: { ...first, id: 1, by: "sylo", text: "Gate code 9999", changed: PROBE_NOW, version: 2 },
        was: { ...first, id: 1, version: 1 },
      },
      { outcome: "done", removed: [{ id: 2, version: 2, was: { ...second, id: 2, version: 1 } }] },
    ]);
  });
});

describe("one thing is one note (lab, oneNote): the write refuses a note that says what a live one does", () => {
  const First = "Dentist Thu Nov 12 at 3 pm";
  const Second = "Dentist appointment on Thursday Nov 12 at 3 pm.";
  /**
   * The context of a work: `lab` puts before the commands a store that refuses as the notes desk does in the lab (`SameNoteRefused`, from the notes it holds and
   * the note a replacement names, which the commands hand it). The desk's own check is `notes-one-note.test.ts`'s.
   */
  const work = (kept: readonly KeptNote[], options: { readonly lab?: boolean; readonly labCtx?: boolean } = {}) => {
    const log: unknown[] = [];
    const base = recordedNotes(log, kept);
    const live = kept.map((note, place) => ({ id: place + 1, text: note.text }));
    const labAdd: NoteStore["add"] = async (text, at, origin) => {
      const except = origin?.replaces;
      const found = live.filter((note) => note.id !== except).map((note) => ({ id: note.id, said: sameNote(text, note.text) }));
      const twin = found.find((each) => each.said === "exact") ?? found.find((each) => each.said === "same");
      if (twin !== undefined) {
        throw new SameNoteRefused(twin.id, twin.said === "exact");
      }
      return base.add(text, at, origin);
    };
    const ctx = doContext({
      notesPages: undefined,
      keeping: neverSet,
      store: { notes: { ...base, add: options.lab === true ? labAdd : base.add } },
      cards: recordingCards(),
      ...(options.labCtx === true ? { lab: true } : {}),
      clock: fixedClock(PROBE_NOW),
    });
    const run = async (command: string): Promise<string> =>
      (await executeTool(commandLineFor("local"), { command }, { manuals: new ManualsRead(), ctx, signal: new AbortController().signal })).text;
    return { log, run, ctx };
  };
  const adds = (log: readonly unknown[]) => log.filter((entry) => Array.isArray(entry) && entry[0] === "add");

  test("a turn keeps the note and a task keeps the other wording: one live note, and the task is told the id only", async () => {
    const live: KeptNote[] = [{ at: 1, text: First, by: "sylo" }];
    const task = work(live, { lab: true });
    const result = await task.run(`sylo note add --text "${Second}"`);
    expect(result).toContain("#1");
    expect(result).not.toContain("appointment");
    expect(adds(task.log)).toEqual([]);
    // the same words again: also nothing saved
    const again = await work(live, { lab: true }).run(`sylo note add --text "${First}"`);
    expect(again).toContain("#1");
    expect(again).toContain("nothing was saved");
  });

  test("lab: the desk refusing what code decided (the same thing, or a fact its check does not know) is an answer in words, never a failed step", async () => {
    const refusing = (refusal: Error) => {
      const log: unknown[] = [];
      const base = recordedNotes(log, []);
      return doContext({
        notesPages: undefined,
        keeping: neverSet,
        store: {
          notes: {
            ...base,
            add: async () => {
              throw refusal;
            },
          },
        },
        cards: recordingCards(),
        asks: async () => false,
        clock: fixedClock(PROBE_NOW),
      });
    };
    await expect(refusing(new SameNoteRefused(1, false)).store.notes.add("Dentist Thu Nov 12 at 3 pm", 5)).rejects.toBeInstanceOf(AlreadyNoted);
    // a refusal for a note that was not kept, with a kept fact handed on, is the same
    await expect(refusing(new NoteRefused("unkept")).store.notes.add("Dentist Thu", 5, { kept: {} as never })).rejects.toBeInstanceOf(AlreadyNoted);
  });

  test("a sensitive note re-added with the same words: nothing saved, and the result holds no word of it", async () => {
    const live: KeptNote[] = [{ at: 1, text: "Dentist Nov 12 at 3 pm for the biopsy follow-up", by: "you", sensitive: true }];
    const t = work(live, { lab: true });
    const result = await t.run('sylo note add --text "Dentist Nov 12 at 3 pm for the biopsy follow-up"');
    expect(adds(t.log)).toEqual([]);
    expect(result).toContain("#1");
    expect(result).not.toMatch(/biopsy|follow-up|dentist/iu);
  });

  test("another time on the same day is the same note changed: nothing saved, and a note changed is told by its number alone", async () => {
    const live: KeptNote[] = [{ at: 1, text: "Dentist appointment Nov 12 at 3 pm", by: "sylo" }];
    const turn = work(live, { lab: true, labCtx: true });
    const result = await turn.run('sylo note add --text "Dentist appointment Nov 12 at 4:30 pm"');
    expect(adds(turn.log)).toEqual([]);
    expect(result).toContain("#1");
    expect(result).not.toContain("sylo note edit");
    // a task is not given the hint: it cannot edit
    const task = await work(live, { lab: true }).run('sylo note add --text "Dentist appointment Nov 12 at 4:30 pm"');
    expect(task).toContain("#1");
    expect(task).not.toContain("sylo note edit");
  });

  test("a different note, and a different day, are kept", async () => {
    const live: KeptNote[] = [{ at: 1, text: "Dentist appointment Nov 12 at 3 pm", by: "sylo" }];
    const t = work(live, { lab: true });
    expect(await t.run('sylo note add --text "Dentist appointment Nov 19 at 3 pm"')).toContain("Saved.");
    expect(await t.run('sylo note add --text "Plumber arrives Nov 12 at 3 pm"')).toContain("Saved.");
    expect(adds(t.log)).toHaveLength(2);
  });

  test("several texts at once: the one that repeats a live note is passed over by its place, the others are kept", async () => {
    const live: KeptNote[] = [{ at: 1, text: "Dentist Thu Nov 12 at 4:30 pm", by: "you", sensitive: true }];
    const task = work(live, { lab: true });
    const result = await task.run('sylo note add --text "Dentist Thu Nov 12 at 3 pm" --text "Factor menu by Nov 12"');
    expect(adds(task.log)).toHaveLength(1);
    expect(adds(task.log)[0]).toEqual(expect.arrayContaining(["Factor menu by Nov 12"]));
    expect(result).toContain("--text 1");
    expect(result).toContain("#1");
    expect(result).not.toMatch(/4:30|dentist/iu);
  });
});

describe("the person's setting for what Sylo keeps, where commands write", () => {
  const set = (setting: { readonly remember?: boolean; readonly leaveOut?: readonly string[] }): (() => Promise<KeepingRead>) => {
    const { remember = true, leaveOut = [] } = setting;
    return async () => ({ state: "set", keeping: { remember, say: true, leaveOut, at: 1, version: 1 } });
  };
  const unreadable = async (): Promise<KeepingRead> => ({ state: "unavailable", version: 4 });
  const RememberOff = {
    code: "not_allowed",
    message: 'The person has turned off "Remember new things", so no note was added, also when they ask you to remember something.',
    hint: "Tell them it's off, and that nothing was noted. Don't put it into a note you already have. Only they can turn it on again.",
  };
  const LeftOut = {
    code: "not_allowed",
    message: "The person's setting leaves this subject out of your notes, so nothing was written.",
    hint: "Don't try other words for it. If they asked for this note, tell them their setting leaves the subject out.",
  };
  const Unreadable = {
    code: "unavailable",
    message: "The person's setting for what you keep can't be read right now, so no note was added or changed.",
    hint: "Tell them nothing was noted, and that setting it again mends it.",
  };
  const built = (keeping: () => Promise<KeepingRead>, turn = logged()) => ({
    turn,
    notes: doContext({ notesPages: undefined, keeping, store: { notes: recordedNotes(turn.log) }, cards: recordingCards() }).store.notes,
  });

  test("with remembering off no note is added, with or without a topic, the store is never asked, and the model is told to say so", async () => {
    const { notes, turn } = built(set({ remember: false }));
    for (const add of [() => notes.add("Dentist on Friday", PROBE_NOW), () => notes.add("Dentist on Friday", PROBE_NOW, { topic: "Home" })]) {
      const error = await failure(add());
      expect(error).toBeInstanceOf(CommandError);
      expect(error).toMatchObject({ error: RememberOff });
    }
    expect(turn.log).toEqual([]);
    expect(await notes.list({ limit: 5, offset: 0 })).toHaveLength(2);
  });

  test("with remembering off a change and a removal still go: neither is a new note", async () => {
    const { notes } = built(set({ remember: false }));
    expect(await notes.edit(1, 1, { text: "Gate code 9999" }, PROBE_NOW, "sylo")).toMatchObject({ outcome: "done", note: { text: "Gate code 9999" } });
    expect(await notes.removeSeen([{ id: 2, version: 1 }], PROBE_NOW)).toMatchObject({ outcome: "done" });
  });

  test("a new note whose words or label match a left-out topic is refused in words that hold no topic and nothing of the note", async () => {
    const { notes, turn } = built(set({ leaveOut: ["health", "my ex"] }));
    for (const add of [
      () => notes.add("Her HEALTH insurance cn-kept-1 renews in May", PROBE_NOW),
      () => notes.add("Saw the doctor cn-kept-2", PROBE_NOW, { topic: "Health" }),
      () => notes.add("Dinner with My\n ex cn-kept-3", PROBE_NOW),
    ]) {
      const error = await failure(add());
      expect(error).toMatchObject({ error: LeftOut });
      for (const word of ["health", "my ex", "cn-kept", "insurance", "doctor"]) {
        expect(JSON.stringify((error as CommandError).error).toLowerCase()).not.toContain(word);
      }
    }
    expect(turn.log).toEqual([]);
    // What matches no topic is kept, as written.
    expect(await notes.add("Healthy recipes", PROBE_NOW, { topic: "Food" })).toMatchObject({ text: "Healthy recipes", topic: "Food" });
    expect(turn.log).toEqual([["add", "Healthy recipes", PROBE_NOW, { topic: "Food" }]]);
  });

  test("a change whose new words or new label match is refused; one that matches nothing goes, on a note that does too", async () => {
    const { notes } = built(set({ leaveOut: ["gate"] }));
    expect(await failure(notes.edit(2, 1, { text: "The gate is stuck" }, PROBE_NOW, "sylo"))).toMatchObject({ error: LeftOut });
    expect(await failure(notes.edit(2, 1, { topic: "Gate" }, PROBE_NOW, "sylo"))).toMatchObject({ error: LeftOut });
    // Note 1 holds "Gate code" already, kept before the topic was left out: a new label that matches nothing is no new words on the subject.
    expect(await notes.edit(1, 1, { topic: "Home 2" }, PROBE_NOW, "sylo")).toMatchObject({ outcome: "done", note: { topic: "Home 2" } });
    // Taking a label away writes no words at all.
    expect(await notes.edit(1, 2, { topic: "" }, PROBE_NOW, "sylo")).toMatchObject({ outcome: "done" });
    // And such a note is removed like any other.
    expect(await notes.removeSeen([{ id: 1, version: 3 }], PROBE_NOW)).toMatchObject({ outcome: "done", removed: [{ id: 1 }] });
  });

  test("a new note about a subject whose name matches a left-out topic is refused as its words would be, in words that hold no topic and no name", async () => {
    const { notes, turn } = built(set({ leaveOut: ["health", "my ex"] }));
    const about = (...names: string[]) => ({ about: names.map((name) => ({ name, kind: "concept" as const })) });
    for (const origin of [
      about("Health insurance cs-kept-1"),
      about("The dentist cs-kept-2", "HEALTH"),
      about("Dinner cs-kept-3", "Rex", "My\u00a0 EX"),
      { topic: "Plans", ...about("health-check cs-kept-4") },
    ]) {
      const error = await failure(notes.add("Renews in May", PROBE_NOW, origin));
      expect(error).toBeInstanceOf(CommandError);
      expect(error).toMatchObject({ error: LeftOut });
      for (const word of ["health", "my ex", "cs-kept", "insurance", "dentist", "rex", "concept"]) {
        expect(JSON.stringify((error as CommandError).error).toLowerCase()).not.toContain(word);
      }
    }
    expect(turn.log).toEqual([]);
    // A name that matches no topic is kept, and reaches the store as the command gave it, beside the label.
    const kept = { topic: "Food", ...about("Healthy eating", "Exes") };
    expect(await notes.add("Recipes to try", PROBE_NOW, kept)).toMatchObject({ text: "Recipes to try" });
    expect(await notes.add("About someone", PROBE_NOW, about("Ana"))).toMatchObject({ text: "About someone" });
    expect(turn.log).toEqual([
      ["add", "Recipes to try", PROBE_NOW, kept],
      ["add", "About someone", PROBE_NOW, about("Ana")],
    ]);
    // With remembering off a note that names a subject is no more added than any other.
    const off = built(set({ remember: false }));
    expect(await failure(off.notes.add("Renews in May", PROBE_NOW, about("Ana")))).toMatchObject({ error: RememberOff });
    expect(off.turn.log).toEqual([]);
  });

  test("a subject's name is matched as the words are, through the same tricks: width, case, what is never shown, and white space of any kind", async () => {
    const { notes, turn } = built(set({ leaveOut: ["health", "my ex"] }));
    const about = (name: string) => ({ about: [{ name, kind: "concept" as const }] });
    // Written to look like the topic, or to hide it from a plain comparison: each is the topic as rule 160 reads it.
    for (const name of ["ＨＥＡＬＴＨ", "He​alth", "HEAL­TH", "Health⁠", "my　ex", "MY  EX", "Ｍｙ ｅｘ plans"]) {
      expect(await failure(notes.add("Renews in May", PROBE_NOW, about(name))), JSON.stringify(name)).toMatchObject({ error: LeftOut });
      expect(await failure(notes.edit(2, 1, about(name), PROBE_NOW, "sylo")), JSON.stringify(name)).toMatchObject({ error: LeftOut });
    }
    expect(turn.log.filter((entry) => typeof entry !== "string")).toEqual([]);
    // Another word is another word: an accent, a word run on, a full stop inside.
    for (const name of ["Hëalth", "Healthy", "my.ex", "Myex"]) {
      expect(await notes.add("Kept", PROBE_NOW, about(name)), JSON.stringify(name)).toMatchObject({ text: "Kept" });
    }
  });

  test("a change whose new subjects match a left-out topic is refused; one that names none of them reaches the store", async () => {
    const { notes, turn } = built(set({ leaveOut: ["gate"] }));
    const gate = { about: [{ name: "The Gate cs-kept-5", kind: "place" as const }] };
    const error = await failure(notes.edit(2, 1, gate, PROBE_NOW, "sylo"));
    expect(error).toMatchObject({ error: LeftOut });
    expect(JSON.stringify((error as CommandError).error).toLowerCase()).not.toMatch(/gate|cs-kept|place/);
    expect(await failure(notes.edit(2, 1, { text: "Fine words", about: [{ name: "Ana", kind: "person" }, ...gate.about] }, PROBE_NOW, "sylo"))).toMatchObject({
      error: LeftOut,
    });
    expect(turn.log).toEqual([]);
    // Note 1 holds "Gate code" already: subjects that match nothing go to the store, and taking them away writes no name at all.
    const plumber = { about: [{ name: "The plumber", kind: "person" as const }] };
    await notes.edit(1, 1, plumber, PROBE_NOW, "sylo");
    await notes.edit(1, 1, { about: [] }, PROBE_NOW, "sylo");
    expect(turn.log.filter((entry) => typeof entry !== "string")).toEqual([
      ["edit", 1, 1, plumber, PROBE_NOW, "sylo"],
      ["edit", 1, 1, { about: [] }, PROBE_NOW, "sylo"],
    ]);
    // While the setting can't be read, a change of subjects is refused as any change is.
    const blind = built(unreadable);
    expect(await failure(blind.notes.edit(1, 1, plumber, PROBE_NOW, "sylo"))).toMatchObject({ error: Unreadable });
  });

  test("on your Sylo's own store: a left-out name writes nothing, a subject another note names is kept as that note has it, and a refusal says nothing of a name", async () => {
    const seen = await runInDurableObject(syloStub(env, "notes a command says the subjects of"), async (_sylo, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.notes.add("Ana has the spare keys", PROBE_NOW, { outside: false, by: "you", about: [{ name: "Ana Souza", kind: "person" }] });
      // The person's own note names a subject they later left out: theirs is kept, whatever it says.
      await store.notes.add("Blood test on Friday", PROBE_NOW, { outside: false, by: "you", about: [{ name: "Health", kind: "interest" }] });
      const ctx = doContext({
        notesPages: undefined,
        keeping: set({ leaveOut: ["health"] }),
        store: { notes: commandNotesOf(store.notes, false) },
        cards: recordingCards(),
        clock: fixedClock(PROBE_NOW),
      });
      const notes = ctx.store.notes;
      const leftOut = await failure(notes.add("Renews in May", PROBE_NOW, { about: [{ name: "health", kind: "concept" }] }));
      const edited = await failure(notes.edit(1, 1, { about: [{ name: "Health", kind: "interest" }] }, PROBE_NOW, "sylo"));
      const added = await notes.add("Dinner on Friday", PROBE_NOW, { about: [{ name: "ANA  souza", kind: "place" }] });
      const filed = await notes.edit(
        1,
        1,
        {
          about: [
            { name: "ana souza", kind: "org" },
            { name: "Keys cs-kept-6", kind: "concept" },
          ],
        },
        PROBE_NOW,
        "sylo",
      );
      // What the store itself refuses is said in fixed words: none of the name, none of the kind.
      const refused = [
        await failure(notes.add("Fine", PROBE_NOW, { about: [{ name: "Keys cs-kept-7", kind: "cs-kind-8" as "pet" }] })),
        await failure(notes.add("Fine", PROBE_NOW, { about: [{ name: "Keys cs-kept-7\nand more", kind: "concept" }] })),
        await failure(notes.edit(3, 1, { about: [{ name: "You", kind: "person" }] }, PROBE_NOW, "sylo")),
      ];
      return {
        leftOut,
        edited,
        added,
        filed,
        refused,
        kept: await store.notes.count(),
        subjects: await store.notes.subjects({ withSensitive: true }),
      };
    });
    expect(seen.leftOut).toMatchObject({ error: LeftOut });
    expect(seen.edited).toMatchObject({ error: LeftOut });
    expect(seen.added).toMatchObject({ id: 3, by: "sylo", about: [{ name: "Ana Souza", kind: "person" }] });
    expect(seen.filed).toMatchObject({
      outcome: "done",
      note: {
        id: 1,
        by: "you",
        about: [
          { name: "Ana Souza", kind: "person" },
          { name: "Keys cs-kept-6", kind: "concept" },
        ],
        version: 2,
      },
    });
    // One fixed sentence for each kind of refusal (the commands spec, rule 59).
    const words = [
      { code: "invalid_flag_value", message: "A subject's kind is one of: person, pet, place, event, project, decision, work, org, interest, concept." },
      { code: "invalid_flag_value", message: "A subject's name is one line of at most 48 characters." },
      {
        code: "invalid_flag_value",
        message: "A subject is never the person themselves: every note is about them already.",
        hint: "Name someone or something else, or leave --about out.",
      },
    ];
    expect(seen.refused.map((error) => (error as CommandError).error)).toEqual(words);
    for (const error of seen.refused) {
      expect(error).toBeInstanceOf(CommandError);
      expect(`${String(error)} ${(error as Error).stack}`).not.toMatch(/cs-kept|cs-kind/);
    }
    expect(seen.kept).toBe(3);
    expect(seen.subjects).toEqual([
      { name: "Ana Souza", kind: "person", notes: 2 },
      { name: "Health", kind: "interest", notes: 1 },
      { name: "Keys cs-kept-6", kind: "concept", notes: 1 },
    ]);
  });

  test("while the setting can't be read nothing is added or changed and nothing is guessed; a removal still goes, and so does reading", async () => {
    const { notes, turn } = built(unreadable);
    expect(await failure(notes.add("Dentist on Friday", PROBE_NOW))).toMatchObject({ error: Unreadable });
    expect(await failure(notes.edit(1, 1, { text: "Gate code 9999" }, PROBE_NOW, "sylo"))).toMatchObject({ error: Unreadable });
    expect(await failure(notes.edit(1, 1, { topic: "" }, PROBE_NOW, "sylo"))).toMatchObject({ error: Unreadable });
    expect(turn.log.filter((entry) => typeof entry !== "string")).toEqual([]);
    expect(await notes.removeSeen([{ id: 2, version: 1 }], PROBE_NOW)).toMatchObject({ outcome: "done" });
    expect((await notes.list({ limit: 5, offset: 0 })).map((note) => note.id)).toEqual([1]);
  });

  test("every work's store is held to the setting all the same: a task, a routine's run and an approved action's second step", async () => {
    for (const [keeping, refusal] of [
      [set({ remember: false }), RememberOff],
      [set({ leaveOut: ["dentist"] }), LeftOut],
      [unreadable, Unreadable],
    ] as const) {
      const log: unknown[] = [];
      const { notes } = doContext({ notesPages: undefined, keeping, store: { notes: recordedNotes(log) }, cards: recordingCards() }).store;
      expect(await failure(notes.add("Dentist on Friday", PROBE_NOW))).toMatchObject({ error: refusal });
      expect(log).toEqual([]);
    }
  });

  test("the setting is read anew for every call, never kept from the one before", async () => {
    let remember = true;
    const { notes } = built(async () => ({ state: "set", keeping: { remember, say: true, leaveOut: [], at: 1, version: 1 } }));
    expect(await notes.add("First", PROBE_NOW)).toMatchObject({ text: "First" });
    remember = false;
    expect(await failure(notes.add("Second", PROBE_NOW))).toMatchObject({ error: RememberOff });
    remember = true;
    expect(await notes.add("Third", PROBE_NOW)).toMatchObject({ text: "Third" });
  });

  test("a store that can't say what the setting is fails the command, and nothing is written", async () => {
    const log: unknown[] = [];
    const broken = async (): Promise<KeepingRead> => {
      throw new Error("no keys");
    };
    const { notes } = doContext({ notesPages: undefined, keeping: broken, store: { notes: recordedNotes(log) }, cards: recordingCards() }).store;
    expect(await failure(notes.add("Dentist on Friday", PROBE_NOW))).toMatchObject({ message: "no keys" });
    expect(log).toEqual([]);
  });

  test("where the host's notes take changes one at a time, the setting is read in the step that writes: nothing comes between the two", async () => {
    // Steps run in the order asked, each to its end, as the object's frames do.
    let last: Promise<unknown> = Promise.resolve();
    const inOrder = <T>(task: () => Promise<T>): Promise<T> => {
      const result = last.then(task);
      last = result.catch(() => undefined);
      return result;
    };
    let remember = true;
    const log: unknown[] = [];
    const inner = recordedNotes(log);
    const stepped: CommandNotes = { ...inner, step: (task) => inOrder(() => task(inner)) };
    const reads: boolean[] = [];
    const keeping = async (): Promise<KeepingRead> => {
      reads.push(remember);
      return { state: "set", keeping: { remember, say: true, leaveOut: [], at: 1, version: 1 } };
    };
    const { notes } = doContext({ notesPages: undefined, keeping, store: { notes: stepped }, cards: recordingCards() }).store;
    // A device's frame that turns remembering off is already waiting its turn when the command asks to add.
    const turnedOff = inOrder(async () => {
      await Promise.resolve();
      remember = false;
    });
    const added = failure(notes.add("Dentist on Friday", PROBE_NOW));
    await turnedOff;
    expect(await added).toMatchObject({ error: RememberOff });
    expect(reads).toEqual([false]);
    expect(log).toEqual([]);
    // And one asked before the frame arrived is written before it, under the setting as it then was.
    remember = true;
    const before = notes.add("Gate code", PROBE_NOW);
    const off = inOrder(async () => {
      remember = false;
    });
    expect(await before).toMatchObject({ text: "Gate code" });
    await off;
    expect(reads).toEqual([false, true]);
  });

  test("through the command line on your Sylo's own store: --about held to Leave out and to remembering off, each refusal in its own words", async () => {
    const seen = await runInDurableObject(syloStub(env, "subjects through the command line"), async (_sylo, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.notes.add("Ana has the spare keys", PROBE_NOW, { outside: false, by: "you" });
      let setting = set({ leaveOut: ["health"] });
      const ctx = doContext({
        notesPages: undefined,
        keeping: () => setting(),
        store: { notes: commandNotesOf(store.notes, false) },
        cards: recordingCards(),
        clock: fixedClock(PROBE_NOW),
      });
      const context = { manuals: new ManualsRead(), ctx, signal: new AbortController().signal };
      const run = async (command: string): Promise<string> => (await executeTool(commandLineFor("local"), { command }, context)).text;
      const said: Record<string, string> = {};
      said.leftOut = await run('sylo note add --text "Renews in May" --about concept:Health-cs-1 --about person:Ana');
      said.you = await run("sylo note add --text Fine --about person:ME");
      said.twice = await run("sylo note add --text Fine --about person:Ana-cs-2 --about 'place: ana-CS-2'");
      said.empty = await run("sylo note add --text Fine --about 'person:  '");
      said.long = await run(`sylo note add --text Fine --about person:${"n".repeat(49)}`);
      said.lines = await run("sylo note add --text Fine --about 'person:Ana-cs-3\nSouza'");
      said.kind = await run("sylo note add --text Fine --about friend:Ana-cs-4");
      // Remembering off: no new note, whatever it is about.
      setting = set({ remember: false });
      said.off = await run('sylo note add --text "Dinner on Friday" --about "person:Ana Souza"');
      return { said, notes: await store.notes.list({ limit: 5 }) };
    });
    const { said } = seen;
    const error = (message: string, hint?: string): string => `error invalid_flag_value: ${message}${hint === undefined ? "" : `\nhint: ${hint}`}`;
    expect(said.leftOut).toBe(`error not_allowed: ${LeftOut.message}\nhint: ${LeftOut.hint}`);
    expect(said.you).toBe(
      error("A subject is never the person themselves: every note is about them already.", "Name someone or something else, or leave --about out."),
    );
    expect(said.twice).toBe(error("A note names each subject once.", "Names that differ only in case or spacing are one subject."));
    expect(said.empty).toBe(error("A subject needs a name after its kind, such as person:Ana."));
    expect(said.long).toBe(error("A subject's name is one line of at most 48 characters."));
    expect(said.lines).toBe(error("A subject's name is one line of at most 48 characters."));
    expect(said.kind).toBe(
      error("--about takes kind:Name, such as person:Ana. The kinds: person, pet, place, event, project, decision, work, org, interest, concept."),
    );
    for (const words of Object.values(said)) {
      expect(words).not.toMatch(/cs-\d|health/i);
    }
    expect(said.off).toBe(`error not_allowed: ${RememberOff.message}\nhint: ${RememberOff.hint}`);
    // Every refused add left the one note as it was.
    expect(seen.notes.map((note) => [note.id, note.by, note.text, note.about, note.version])).toEqual([[1, "you", "Ana has the spare keys", undefined, 1]]);
  });
});

describe("sylo calc run in a context built by doContext", () => {
  const sandbox = (printed: string): Sandbox => ({ run: async () => ({ end: "done", output: printed, ms: 12 }) });
  const parts = { notesPages: undefined, keeping: neverSet, store: { notes: memoryNotes([]) }, cards: recordingCards(), clock: fixedClock(PROBE_NOW) };
  const run = async (ctx: ReturnType<typeof doContext>, command: string): Promise<string> =>
    (await executeTool(commandLineFor("staging"), { command }, { manuals: new ManualsRead(), ctx, signal: new AbortController().signal })).text;

  test("a sandbox the object hands in reaches the command, which runs the code and shows what it printed", async () => {
    const ctx = doContext({ ...parts, sandbox: sandbox("2870") });
    expect(ctx.sandbox).toBeDefined();
    const text = await run(ctx, 'sylo calc run --code "console.log(2870)"');
    expect(text).toContain("Ran in 0.0 s.");
    expect(text).toContain("  2870");
  });

  test("with none handed in the command answers that code is not offered, and the context says so", async () => {
    const ctx = doContext(parts);
    expect(ctx.sandbox).toBeUndefined();
    expect(await run(ctx, 'sylo calc run --code "console.log(1)"')).toContain("Code that runs offline is not offered here.");
  });
});

describe("the mark comes off only on the person's own words", () => {
  const Marked: readonly KeptNote[] = [{ at: 1, text: "Dentist checkup tomorrow at 3 pm", by: "sylo", sensitive: true }];
  const unmark = (asks: ((kind: "note" | "ordinary") => Promise<boolean>) | undefined) => {
    const log: unknown[] = [];
    const ctx = doContext({
      notesPages: undefined,
      keeping: neverSet,
      store: { notes: { ...recordedNotes(log, Marked), readsSensitive: true } },
      cards: recordingCards(),
      clock: fixedClock(PROBE_NOW),
      ...(asks === undefined ? {} : { asks }),
    });
    return { log, notes: ctx.store.notes };
  };
  const edits = (log: readonly unknown[]) => log.filter((entry) => Array.isArray(entry) && entry[0] === "edit");

  test("P2-f: asked, the desk is handed the person's authority for the mark alone: { sensitive: false } by you, nothing else", async () => {
    const { log, notes } = unmark(async (kind) => kind === "ordinary");
    expect(await notes.edit(1, 1, { sensitive: false }, PROBE_NOW, "sylo")).toMatchObject({ outcome: "done" });
    expect(edits(log)).toEqual([["edit", 1, 1, { sensitive: false }, expect.any(Number), "you"]]);
  });

  test("P2-f: a work whose words do not ask (no asks, or asks says no) is refused sensitive_not_yours and the store is never asked", async () => {
    for (const asks of [undefined, async () => false]) {
      const { log, notes } = unmark(asks);
      expect(await failure(notes.edit(1, 1, { sensitive: false }, PROBE_NOW, "sylo")), String(asks)).toMatchObject({
        error: {
          code: "sensitive_not_yours",
          message: "Not changed: the sensitive mark comes off only when asked in this chat.",
          hint: "The mark comes off only when asked in this chat, or with Unmark sensitive on the fact in Facts.",
        },
      });
      expect(edits(log)).toEqual([]);
    }
  });

  test("P2-h: the context itself refuses a change that carries more than the mark", async () => {
    const { log, notes } = unmark(async () => true);
    await expect(notes.edit(1, 1, { sensitive: false, text: "Other words" }, 5, "sylo")).rejects.toMatchObject({
      error: { code: "invalid_flag_value" },
    });
    expect(edits(log)).toEqual([]);
  });
});

describe("the sources a lab reply names reach the context", () => {
  const parts = { keeping: neverSet, store: { notes: memoryNotes([]) }, cards: recordingCards() };

  test("a notesPages part is on the context the commands get, so a search or a read puts its pages on its result", () => {
    const context = doContext({ ...parts, notesPages: true });
    expect(context.notesPages).toBe(true);
  });

  test("none where the mode does not shape replies: the key is there and the part is not", () => {
    expect("notesPages" in doContext({ ...parts, notesPages: undefined })).toBe(false);
  });

  test("a caller that leaves the key out is a type error, which a spread could not be", () => {
    // @ts-expect-error notesPages is a required key of DoContextParts
    expect(doContext({ ...parts }).notesPages).toBeUndefined();
  });
});

describe("the custom connectors' port in the commands' context", () => {
  test("is handed to the commands when the host has one, and absent when it has none", () => {
    const port = { servers: () => [] } as unknown as NonNullable<Parameters<typeof doContext>[0]["custom"]>;
    const parts = { notesPages: undefined, keeping: neverSet, store: { notes: memoryNotes() }, cards: recordingCards() };
    expect(doContext({ ...parts, custom: port }).custom).toBe(port);
    expect(doContext(parts).custom).toBeUndefined();
  });
});
