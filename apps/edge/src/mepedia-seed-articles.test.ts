// The background article pass after the seed, with a scripted model: the two pages every person starts with are left as the seed wrote them (no call,
// no Sparks, no rewrite, no sticker for a page the person made nothing of) until something new is noted; and then the pass extends them from all the
// notes, the seed's among them, and never leaves one deleted or empty.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { GROUNDING_INSTRUCTION } from "@sylo/loop/article-grounding";
import type { KeepingRead } from "@sylo/loop/store";
import { describe, expect, it, vi } from "vitest";
import { MepediaSeed } from "./mepedia-seed.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { ARTICLE_WAIT_MAX_MS, ArticlesDesk } from "./page-articles.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const STARTED = Date.UTC(2026, 9, 15, 9, 0, 0);
const NAMES = { person: "Jo", sylo: "Max" };

interface Asked {
  readonly subject: unknown;
  readonly names: unknown;
  readonly notes: { readonly ref: string; readonly text: string }[];
}

function askedOf(user: string): Asked {
  const block = (tag: string): unknown => {
    const match = user.match(new RegExp(`<${tag}>\\n(.*?)\\n</${tag}>`, "su"));
    return match === null ? undefined : JSON.parse(match[1] ?? "");
  };
  return { subject: block("subject"), names: block("names"), notes: block("notes") as Asked["notes"] };
}

/** A model that writes the page again from every note it is given, each as a sentence citing it. */
function extending(answer: (asked: Asked) => string | undefined) {
  const asked: Asked[] = [];
  const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
    // The grounding pass's call finds nothing to flag; it is not a call of the writer.
    if (system === GROUNDING_INSTRUCTION) {
      return { text: '{"flagged":[]}', costUsd: 0.001 };
    }
    const each = askedOf(user);
    asked.push(each);
    const text = answer(each);
    return text === undefined ? { costUsd: 0.001 } : { text, costUsd: 0.001 };
  };
  return { asked, model };
}

/** A note as the third person says it, which is how the writer is asked to say it: the person and their Sylo by name. */
const thirdPerson = (text: string): string =>
  text
    .replace(/^You are /, "Jo is ")
    .replace(/^You /, "Jo ")
    .replace(/\b(?:your|their|Jo's) Sylo\b/gi, "Max")
    .replace(/\byour\b/g, "Jo's")
    .replace(/\byou\b/g, "Jo");

const fromNotes = (asked: Asked): string => {
  const [first] = asked.notes;
  const body = asked.notes.map((note) => `${thirdPerson(note.text).replace(/\.$/, "")}.[^${note.ref}]`).join(" ");
  return `${asked.subject === "you" ? "Jo is here." : "Max is a Sylo."}[^${first?.ref}]\n\n## Notes\n\n${body}`;
};

async function rig<T>(name: string, model: LabelModel, run: (rig: Awaited<ReturnType<typeof build>>) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => run(await build(state, model)));
}

async function build(state: DurableObjectState, model: LabelModel) {
  const store = new PlainStore(state.storage, "local");
  // the profile holds the names the host reads, the person's among them: the store reads a fact said of them by it as theirs
  await store.profile.set({ name: NAMES.sylo, character: "hedgehog", at: STARTED, personName: NAMES.person });
  const clock = { at: STARTED };
  const names = { ...NAMES };
  const sighted: unknown[] = [];
  const told = { count: 0 };
  const setting = { read: { state: "default" } as KeepingRead };
  const desk = new ArticlesDesk({
    storage: state.storage,
    notes: store.notes,
    pages: store.pages,
    keeping: async () => setting.read,
    names: () => names,
    marker: () => "store-1",
    serialize: (task) => task(),
    tell: async () => {
      told.count += 1;
    },
    model: () => model,
    ready: () => true,
    busy: () => false,
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
    now: () => clock.at,
    saw: (seen) => sighted.push(seen),
  });
  const seed = new MepediaSeed({
    kept: state.storage.kv,
    ready: () => true,
    named: () => true,
    names: () => names,
    startedAt: () => STARTED,
    now: () => clock.at,
    dayOf: async () => "2026-10-15",
    keeping: async () => setting.read,
    pages: store.pages,
    notes: store.notes,
    addNote: (text, at, origin) => store.notes.add(text, at, origin),
    notesChanged: async () => undefined,
    serialize: (task) => task(),
    tell: async () => {
      told.count += 1;
    },
    settle: (ids) => desk.settled(ids),
    failed: (error) => {
      throw error;
    },
  });
  const pass = async () => {
    desk.soon();
    clock.at += ARTICLE_WAIT_MAX_MS;
    await desk.alarm(clock.at + 13 * 60_000);
  };
  const pages = async () =>
    (await store.pages.list({ limit: 50 })).map((page) => ({ address: page.address, version: page.version, article: page.article, by: page.by }));
  return { store, seed, desk, pass, pages, sighted, told, clock, names };
}

describe("the article pass after the seed", () => {
  it("leaves both seeded pages as the seed wrote them: no call, no rewrite, no sticker sighting", { timeout: 40_000 }, async () => {
    const { model, asked } = extending(fromNotes);
    await rig("seed-articles-a", model, async (r) => {
      r.seed.sweep();
      await r.seed.settled();
      const written = await r.pages();
      expect(written.map((page) => page.address).sort()).toEqual(["concept/sylo", "concept/your-sylo", "person/you"]);
      const told = r.told.count;
      await r.pass();
      await r.pass();
      expect(asked).toHaveLength(0);
      expect(await r.pages()).toEqual(written);
      expect(r.sighted).toEqual([]);
      expect(r.told.count).toBe(told);
    });
  });

  it("extends the person's page once something new is noted, from every note, the seed's included, and leaves your Sylo's alone", {
    timeout: 40_000,
  }, async () => {
    const { model, asked } = extending(fromNotes);
    await rig("seed-articles-b", model, async (r) => {
      r.seed.sweep();
      await r.seed.settled();
      const before = await r.pages();
      await r.store.notes.add("You like a pint of Guinness.", r.clock.at, { outside: false, by: "sylo" });
      await r.pass();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.subject).toBe("you");
      expect(asked[0]?.names).toEqual({ person: "Jo", sylo: "Max" });
      expect(asked[0]?.notes.map((note) => note.text)).toEqual([
        // the seed's notes say the person by name, as they are kept; one kept before that, said to them, reads as it was kept
        "Jo started using Max on Oct 15, 2026.",
        "Jo is the main user of Max.",
        // a fact of the person that names a subject (their Sylo) stands on the person's page as well as the Sylo's
        "Jo named their Sylo and chose how it looks.",
        "You like a pint of Guinness.",
      ]);
      const after = await r.pages();
      const you = after.find((page) => page.address === "person/you");
      expect(you?.version).toBe((before.find((page) => page.address === "person/you")?.version ?? 0) + 1);
      expect(you?.article).toContain("Jo started using Max on October 15, 2026");
      expect(you?.article).toContain("Guinness");
      for (const address of ["concept/your-sylo", "concept/sylo"]) {
        expect(after.find((page) => page.address === address)).toEqual(before.find((page) => page.address === address));
      }
    });
  });

  it("writes the person's page again after a rename, once the pass has written it, from the new name: the name is part of what it was written from", {
    timeout: 40_000,
  }, async () => {
    const { model, asked } = extending((each) => fromNotes(each).replace("Jo is here.", `${(each.names as { person: string }).person} is here.`));
    await rig("seed-articles-d", model, async (r) => {
      r.seed.sweep();
      await r.seed.settled();
      await r.store.notes.add("You like a pint of Guinness.", r.clock.at, { outside: false, by: "sylo" });
      await r.pass();
      expect(asked).toHaveLength(1);
      // nothing new: no call
      await r.pass();
      expect(asked).toHaveLength(1);
      r.names.person = "Jackie";
      await r.pass();
      // the two pages that carry the person's name and their Sylo's are written again, and no other
      expect(asked).toHaveLength(3);
      expect(asked.slice(1).map((each) => each.names)).toEqual([
        { person: "Jackie", sylo: "Max" },
        { person: "Jackie", sylo: "Max" },
      ]);
      expect((await r.pages()).find((page) => page.address === "person/you")?.article).toContain("Jackie is here.");
    });
  });

  it("never leaves a seeded page empty or gone when the model gives nothing or nothing valid", { timeout: 40_000 }, async () => {
    const { model, asked } = extending(() => undefined);
    await rig("seed-articles-c", model, async (r) => {
      r.seed.sweep();
      await r.seed.settled();
      const before = await r.pages();
      await r.store.notes.add("You like a pint of Guinness.", r.clock.at, { outside: false, by: "sylo" });
      await r.pass();
      expect(asked.length).toBeGreaterThan(0);
      expect(await r.pages()).toEqual(before);
      const [first] = (await r.store.notes.list({ limit: 10 })).filter((note) => note.about === undefined);
      expect(first).toBeDefined();
    });
  });
});
