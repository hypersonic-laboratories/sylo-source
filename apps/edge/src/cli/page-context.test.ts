// The person's pages as your Sylo's commands write them (the commands spec, rules 64 to 71), in workerd: the store a host hands commands,
// which says who writes, and passes the gate's refusals on as codes; and the command line
// over the object's own store and its gate.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import { PageWriteRefused } from "@sylo/cli/context";
import { PROBE_NOW } from "@sylo/cli/context-probe";
import { ManualsRead } from "@sylo/cli/run";
import { fixedClock, memoryNotes, recordingCards } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { type KeepingRead, type Page, PageRefused, type PageStore, type PageWrite } from "@sylo/loop/store";
import { describe, expect, test } from "vitest";
import { PlainStore } from "../plain-store.ts";
import { syloStub } from "../sylo.ts";
import { commandLineFor } from "./catalog.ts";
import { commandNotesOf, doContext } from "./context.ts";

const neverSet = async (): Promise<KeepingRead> => ({ state: "default" });

const PAGE: Page = {
  id: "AAAAAAAAAAAAAAAAAAAAAA",
  address: "person/ana",
  title: "Ana",
  article: "Ana lives in Lisbon.[^n1]",
  version: 3,
  by: "sylo",
  at: 1,
  pins: [],
  conflicts: 0,
};

/** A page store that records what it was asked, and answers `answer`. */
function recordedPages(log: unknown[], answer: () => Promise<PageWrite>): PageStore {
  return {
    get: async () => PAGE,
    list: async () => [PAGE],
    count: async () => 1,
    setImportance: async () => ({ outcome: "gone" }),
    write: (...args) => {
      log.push(["write", ...args]);
      return answer();
    },
    remove: (...args) => {
      log.push(["remove", ...args]);
      return Promise.resolve({ outcome: "done", id: PAGE.id, version: 4 });
    },
  };
}

function failure(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

function pagesOf(parts: { pages: PageStore; answering?: () => number | undefined }) {
  const mepedia = doContext({
    notesPages: undefined,
    keeping: neverSet,
    store: { notes: memoryNotes() },
    cards: recordingCards(),
    pages: parts.pages,
    ...(parts.answering === undefined ? {} : { answering: parts.answering }),
  }).store.mepedia;
  if (mepedia === undefined) {
    throw new Error("no pages");
  }
  return mepedia;
}

describe("the person's pages as commands write them", () => {
  test("reads go on, and without pages a host offers none", async () => {
    const log: unknown[] = [];
    const pages = pagesOf({ pages: recordedPages(log, async () => ({ outcome: "done", page: PAGE, held: [], long: false })) });
    expect(await pages.get({ address: "person/ana" })).toBe(PAGE);
    expect(await pages.list({ limit: 5 })).toEqual([PAGE]);
    expect(log).toEqual([]);
    // Without pages a host offers none: the command says so.
    expect(doContext({ notesPages: undefined, keeping: neverSet, store: { notes: memoryNotes() }, cards: recordingCards() }).store.mepedia).toBeUndefined();
  });

  test("says what the gate refused as its code, line and citation, and nothing else", async () => {
    const log: unknown[] = [];
    const pages = pagesOf({ pages: recordedPages(log, () => Promise.reject(new PageRefused("citation_foreign", { line: 2, ref: "t7" }))) });
    const error = await failure(pages.write({ id: PAGE.id }, "x[^t7]", 3, PROBE_NOW));
    expect(error).toBeInstanceOf(PageWriteRefused);
    expect(error).toMatchObject({ code: "citation_foreign", line: 2, ref: "t7" });
    expect(String((error as Error).message)).not.toContain("x[^t7]");
  });

  test("writes as your Sylo, in the person's own word, whatever a caller hands it, one page by its target", async () => {
    const log: unknown[] = [];
    const pages = pagesOf({ pages: recordedPages(log, async () => ({ outcome: "gone" })) });
    const sneaky = { id: PAGE.id, by: "you", ownersTurn: false, subject: "you" };
    await pages.write(sneaky as never, "x[^n1]", 3, PROBE_NOW);
    await pages.write({ subject: { kind: "person", name: "Ana", extra: 1 } as never }, "x[^n1]", 0, PROBE_NOW);
    expect(log.filter(Array.isArray)).toEqual([
      ["write", { id: PAGE.id }, "x[^n1]", 3, { by: "sylo", ownersTurn: true, outside: false }, PROBE_NOW],
      ["write", { subject: { kind: "person", name: "Ana" } }, "x[^n1]", 0, { by: "sylo", ownersTurn: true, outside: false }, PROBE_NOW],
    ]);
    const refused: unknown[] = [];
    const other = pagesOf({ pages: recordedPages(refused, async () => ({ outcome: "gone" })) });
    for (const [target, version] of [
      [{ subject: { kind: "robot", name: "Ana" } }, 0],
      [{}, 0],
      [{ id: PAGE.id }, -1],
      [{ id: PAGE.id }, 1.5],
    ] as const) {
      expect(await failure(other.write(target as never, "x[^n1]", version, PROBE_NOW)), JSON.stringify(target)).toBeInstanceOf(CommandError);
    }
    expect(await failure(other.remove(PAGE.id, 0, PROBE_NOW))).toBeInstanceOf(CommandError);
    expect(refused).toEqual([]);
  });

  test("names the person's message for [^said]", () => {
    expect(pagesOf({ pages: recordedPages([], async () => ({ outcome: "gone" })), answering: () => 12 }).said()).toBe(12);
    expect(pagesOf({ pages: recordedPages([], async () => ({ outcome: "gone" })) }).said()).toBeUndefined();
  });
});

describe("pages through the command line, on your Sylo's own store and its gate", () => {
  /** Runs commands as a turn of the conversation, on a store already holding notes about Ana and Bruno. */
  async function inObject<T>(name: string, work: (parts: { store: PlainStore; turn: (command: string) => Promise<string> }) => Promise<T>) {
    return runInDurableObject(syloStub(env, name), async (_sylo, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.transcript.admit({ from: "person", text: "Ana moved to Lisbon", clientMessageId: "c1" }, 0);
      await store.notes.add("Ana moved to Lisbon", PROBE_NOW, { outside: false, about: [{ kind: "person", name: "Ana" }] });
      await store.notes.add("Bruno is a chef", PROBE_NOW, { outside: false, about: [{ kind: "person", name: "Bruno" }] });
      const turn = (() => {
        const ctx = doContext({
          notesPages: undefined,
          keeping: neverSet,
          store: { notes: commandNotesOf(store.notes, false) },
          cards: recordingCards(),
          clock: fixedClock(PROBE_NOW),
          pages: store.pages,
          answering: () => 1,
        });
        const context = { manuals: new ManualsRead(), ctx, signal: new AbortController().signal };
        return async (command: string): Promise<string> => (await executeTool(commandLineFor("local"), { command }, context)).text;
      })();
      return work({ store, turn });
    });
  }

  test("makes a subject's page in the person's turn as their word", async () => {
    const seen = await inObject("pages written by commands", async ({ store, turn }) => {
      const made = await turn('sylo page write --page "person/ana" --text "Ana lives in Lisbon.[^n1] She said so herself.[^said]"');
      const page = await store.pages.get({ address: "person/ana" });
      return { made, page };
    });
    expect(seen.made).toMatch(/^Made page person\/ana for "Ana"\. Its check is [0-9a-f]{4}\.$/);
    expect(seen.page).toMatchObject({ by: "sylo", article: "Ana lives in Lisbon.[^n1] She said so herself.[^t1]", pins: ["lead"] });
  });

  test("a message of theirs named outright is refused by the command line before the store is asked", async () => {
    const seen = await inObject("pages that cite a message", async ({ store, turn }) => {
      const cited = await turn('sylo page write --page "person/ana" --text "Ana lives in Lisbon.[^t2]"');
      return { cited, count: await store.pages.count() };
    });
    expect(seen.cited).toBe(
      "error invalid_flag_value: Line 1 of --text cites a message of theirs other than the one this turn answers: [^said] is what they said now, and an earlier message stays only where the page says it already, word for word.\nhint: Cite the note you kept of it: [^n<id>].",
    );
    expect(seen.count).toBe(0);
  });

  test("says each refusal of the gate in its words: another subject's note, an unknown one, an uncited line, a subject no note names", async () => {
    const seen = await inObject("pages the gate refuses", async ({ turn }) => {
      const run = turn;
      return [
        await run('sylo page write --page "person/ana" --text "Ana cooks.[^n2]"'),
        await run('sylo page write --page "person/ana" --text "Ana cooks.[^n9]"'),
        await run('sylo page write --page "person/ana" --text "Ana lives in Lisbon.[^n1]\n\nShe cooks."'),
        await run('sylo page write --page "person/Zoe" --text "Zoe.[^n1]"'),
        await run('sylo page write --page "person/ana" --text "Ana lives in Lisbon.[^N1]"'),
      ];
    });
    expect(seen).toEqual([
      "error invalid_flag_value: [^n2] is a note about someone or something else: a page cites notes about its own subject, and theirs notes about no one else.\nhint: Write it on that subject's page, or keep a note about this one.",
      "error invalid_flag_value: [^n9] names no note kept now.\nhint: sylo note list and sylo note search show the notes and their ids.",
      "error invalid_flag_value: Line 3 of --text adds something with no citation.\nhint: Cite each row and sentence right after it with the note it comes from: [^n12].",
      "error not_found: No kept note names that subject, so it has no page to make.\nhint: Keep a note about it first, with sylo note add --about kind:Name.",
      expect.stringMatching(/^error invalid_flag_value: Line 1 of --text has a citation spelt another way\./),
    ]);
  });

  test("with remembering off no page is written, also when asked, and the model is told to say so", async () => {
    const seen = await inObject("pages with remembering off", async ({ store, turn }) => {
      await store.keeping.set({ remember: false, say: true, leaveOut: [] }, 0, PROBE_NOW);
      const off = await turn('sylo page write --page "person/ana" --text "Ana lives in Lisbon.[^n1]"');
      await store.keeping.set({ remember: true, say: true, leaveOut: ["Lisbon"] }, 1, PROBE_NOW);
      const left = await turn('sylo page write --page "person/ana" --text "Ana lives in Lisbon.[^n1]"');
      return { off, left, count: await store.pages.count() };
    });
    expect(seen.off).toBe(
      'error not_allowed: The person has turned off "Remember new things", so no page was written, also when they ask you to remember something.\nhint: Tell them it\'s off, and that nothing was written. Only they can turn it on again.',
    );
    expect(seen.left).toMatch(/^error not_allowed: The person's setting leaves this subject out of what you keep, so nothing was written\./);
    expect(seen.left).not.toContain("Lisbon");
    expect(seen.count).toBe(0);
  });

  test("forgets a page, and leaves its notes", async () => {
    const seen = await inObject("pages forgotten by commands", async ({ store, turn }) => {
      await turn('sylo page write --page "person/ana" --text "Ana lives in Lisbon.[^n1]"');
      const read = await turn("sylo page read --page person/ana");
      const check = read.replace(/^[\s\S]*?check ([0-9a-f]{4})[\s\S]*$/, "$1");
      const forgotten = await turn(`sylo page forget --page person/ana --check ${check}`);
      return { forgotten, pages: await store.pages.count(), notes: (await store.notes.list({ limit: 5 })).length };
    });
    expect(seen.forgotten).toMatch(/^Removed the article of page person\/ana: /);
    expect(seen).toMatchObject({ pages: 0, notes: 2 });
  });
});
