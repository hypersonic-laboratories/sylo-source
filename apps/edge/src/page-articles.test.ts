// First articles and their upkeep, in workerd, with a scripted model: a page with three notes gets an article written through the store's
// gate as your Sylo's, told as any page change is; a made-up citation or an uncited sentence is dropped and the rest written, a block the
// gate refuses is dropped before another call, an answer with nothing valid is tried once more with its problems named, then the page is
// passed over until its notes change (or the checks do); a page the person wrote is never written over, even when they edit
// it while the call goes; no day of its own, the account's day ending a pass; a pass due a quiet time after the last change, never while a turn
// works, waiting for keys and for a model; the daily upkeep; and nothing of a note or a page in a log line.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import { GROUNDING_INSTRUCTION, SUPPORT_INSTRUCTION } from "@sylo/loop/article-grounding";
import { LEAD_RULES } from "@sylo/loop/lead-rules";
import { ARTICLE_CHECKS_VERSION, ARTICLE_MAX_TOKENS, ARTICLE_PAGE_RESERVE, ARTICLE_PAGES_A_PASS, ARTICLE_STUB_TOKENS, basisOf } from "@sylo/loop/page-articles";
import { CONSISTENCY_INSTRUCTION } from "@sylo/loop/page-consistency";
import { IDENTIFY_FROM_INSTRUCTION, IDENTIFY_INSTRUCTION } from "@sylo/loop/page-identity";
import { DESCRIBE_INSTRUCTION } from "@sylo/loop/page-lead";
import type { OwnPageTrace, PageTraceRecord } from "@sylo/loop/page-own-trace";
import { REFILE_CHECK_INSTRUCTION, REFILE_INSTRUCTION, REFILE_RULES } from "@sylo/loop/page-refile";
import { SUBJECT_RULING_INSTRUCTION } from "@sylo/loop/page-subjects";
import { BOX_INSTRUCTION, DRAFT_INSTRUCTION, EDITOR_INSTRUCTION, REVISE_INSTRUCTION, SECTION_INSTRUCTION } from "@sylo/loop/page-writer";
import { type KeepingRead, MAX_PAGES, type NoteOrigin, type NoteStore, type NoteSubject, PageRefused, type PageStore, type PageWriter } from "@sylo/loop/store";
import { composeArticle, parseArticle, rowsOf } from "@sylo/mepedia/article";
import { expandNames } from "@sylo/mepedia/names";
import { describe, expect, it, vi } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { nextNight } from "./mepedia-desk.ts";
import type { PersonGuard } from "./model/spend.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import {
  ARTICLE_QUIET_MS,
  ARTICLE_UPKEEP_MS,
  ARTICLE_WAIT_MAX_MS,
  ArticlesDesk,
  type ArticlesHost,
  mergeOn,
  outdatedFirst,
  pagesCitingOutdated,
  type RebuildLimits,
  type StoresRead,
  withinReserve,
  withStartDate,
} from "./page-articles.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { WikipediaRest } from "./wikipedia-rest.ts";

// The object's own desks get no model here: only the desk a test makes writes.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

/** The object this rig runs in has woken and marked the person's page migrated, as it does on every wake: these tests are of the migration itself, so it starts unmarked. */
function forgetMigration(rig: { readonly storage: DurableObjectStorage }): void {
  rig.storage.kv.delete("articles.you.tokens");
  rig.storage.kv.delete("articles.you.lead_rules");
}

const AT = Date.UTC(2026, 9, 15, 9, 0, 0);
const ANA: NoteSubject = { name: "Ana", kind: "person" };
const REX: NoteSubject = { name: "Rex", kind: "pet" };

interface Asked {
  readonly subject: unknown;
  readonly notes: { readonly ref: string; readonly text: string }[];
  readonly problems?: string[];
  readonly pages?: { readonly address: string }[];
}

/** A request's data blocks, read back from their fences. */
function askedOf(user: string): Asked {
  const block = (tag: string): unknown => {
    const match = user.match(new RegExp(`<${tag}>\\n(.*?)\\n</${tag}>`, "su"));
    return match === null ? undefined : JSON.parse(match[1] ?? "");
  };
  const problems = block("problems") as string[] | undefined;
  const pages = block("pages") as Asked["pages"];
  return {
    subject: block("subject"),
    notes: block("notes") as Asked["notes"],
    ...(problems === undefined ? {} : { problems }),
    ...(pages === undefined ? {} : { pages }),
  };
}

/** The answer for an instruction, also where the person's own page added its one line after it. */
function pick(texts: ReadonlyMap<string, string>, system: string, user?: string): string | undefined {
  const found = texts.get(system) ?? [...texts].find(([instruction]) => system.startsWith(`${instruction}\n\n`))?.[1];
  // a section of the person's own page is asked for its notes only: the scripted answer tells each, citing it
  return (
    found ??
    (user !== undefined && system.startsWith(SECTION_INSTRUCTION)
      ? (askedOf(user).notes as unknown as { ref: string; fact: string }[]).map((each) => `${each.fact}[^${each.ref}]`).join(" ")
      : undefined)
  );
}

/** The name of the subject a writer call was asked about, from its fenced `<subject>` block ("Ana" when it holds none). */
function subjectNameOf(user: string): string {
  const raw = user.match(/<subject>\n(.*?)\n<\/subject>/su)?.[1];
  const subject = raw === undefined ? undefined : (JSON.parse(raw) as unknown);
  if (subject === "you") {
    const names = user.match(/<names>\n(.*?)\n<\/names>/su)?.[1];
    return names === undefined ? "You" : String((JSON.parse(names) as { person?: string }).person ?? "You");
  }
  return typeof subject === "object" && subject !== null && "name" in subject ? String((subject as { name: unknown }).name) : "Ana";
}

/** A good article from what a call was asked: a lead naming the subject, and each note's words as a sentence citing it. */
function goodArticle(asked: Asked): string {
  const name = asked.subject === "you" ? "You" : (asked.subject as { name: string }).name;
  const [first] = asked.notes;
  const lead = asked.subject === "you" ? `The person keeps notes here.[^${first?.ref}]` : `${name} is someone in the person's life.[^${first?.ref}]`;
  const body = asked.notes
    .slice(0, 5)
    .map((note) => `${note.text.replace(/\.$/, "").replace(/\byour\b/giu, "the person's")}.[^${note.ref}]`)
    .join(" ");
  return `${lead}\n\n## Notes\n\n${body}`;
}

/** A model answering each call by `reply`, keeping what each was asked. */
function scripted(
  reply: (asked: Asked, call: number) => string | undefined,
  costUsd = 0.001,
  ground: ((user: string) => string) | undefined = undefined,
  groundCostUsd = costUsd,
): { readonly model: LabelModel; readonly asked: Asked[]; readonly tokens: number[]; readonly grounded: string[] } {
  const asked: Asked[] = [];
  const tokens: number[] = [];
  const grounded: string[] = [];
  return {
    asked,
    tokens,
    grounded,
    model: async ({ system, user, maxTokens }): Promise<LabelAnswer> => {
      // The grounding pass's call is told apart by its instruction; it is not an article call, so `asked` holds the writer's alone.
      if (system === GROUNDING_INSTRUCTION) {
        grounded.push(user);
        return { text: ground === undefined ? '{"flagged":[]}' : ground(user), costUsd: groundCostUsd };
      }
      const each = askedOf(user);
      asked.push(each);
      tokens.push(maxTokens ?? 0);
      const text = reply(each, asked.length);
      return text === undefined ? { costUsd } : { text, costUsd };
    },
  };
}

interface Rig {
  readonly desk: ArticlesDesk;
  readonly notes: NoteStore;
  readonly pages: PageStore;
  readonly clock: { at: number };
  readonly logs: string[];
  readonly failed: unknown[];
  readonly wakes: number[];
  readonly told: { count: number };
  readonly lock: { on: boolean };
  readonly busy: { on: boolean };
  readonly setting: { read: KeepingRead };
  readonly storage: DurableObjectStorage;
  /** A desk anew over the same storage: the object after a restart. */
  readonly restarted: () => ArticlesDesk;
}

/** A store's part whose every call throws as one without keys does while `lock.on`. */
function lockable<T extends object>(part: T, lock: { on: boolean }): T {
  return new Proxy(part, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") {
        return value;
      }
      // the record of changes is read in memory, whether or not the keys are there
      if (key === "changes") {
        return () => Reflect.apply(value, target, []);
      }
      return async (...args: unknown[]) => {
        if (lock.on) {
          throw new SealedStoreLocked();
        }
        return Reflect.apply(value, target, args);
      };
    },
  });
}

async function withRig<T>(name: string, model: LabelModel | undefined, run: (rig: Rig) => Promise<T>, extra: Partial<ArticlesHost> = {}): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const lock = { on: false };
    const notes = lockable(store.notes, lock);
    const pages = lockable(store.pages, lock);
    const rig = {
      notes,
      pages,
      clock: { at: AT },
      logs: [] as string[],
      failed: [] as unknown[],
      wakes: [] as number[],
      told: { count: 0 },
      lock,
      busy: { on: false },
      setting: { read: { state: "default" } as KeepingRead },
      storage: state.storage,
    };
    const host: ArticlesHost = {
      log: (event: LogEvent, fields: LogFields) => rig.logs.push(JSON.stringify({ event, ...fields })),
      storage: state.storage,
      notes,
      pages,
      keeping: async () => rig.setting.read,
      names: () => ({}),
      marker: () => "store-1",
      serialize: (task) => task(),
      tell: async () => {
        rig.told.count += 1;
      },
      model: () => model,
      ready: () => !lock.on,
      busy: () => rig.busy.on,
      wakeAt: (at) => rig.wakes.push(at),
      failed: (error) => rig.failed.push(error),
      now: () => rig.clock.at,
      ...extra,
    };
    return run({ ...rig, desk: new ArticlesDesk(host), restarted: () => new ArticlesDesk(host) });
  });
}

async function keep(notes: NoteStore, text: string, about?: readonly NoteSubject[], extra: Partial<NoteOrigin> = {}): Promise<number> {
  return (await notes.add(text, AT, { outside: false, by: "sylo", ...(about === undefined ? {} : { about }), ...extra })).id;
}

async function anaWithThree(notes: NoteStore): Promise<number[]> {
  return [await keep(notes, "Ana is your sister.", [ANA]), await keep(notes, "Ana works at Lumen.", [ANA]), await keep(notes, "Ana moved to Porto.", [ANA])];
}

async function anaPage(pages: PageStore) {
  return pages.get({ address: "person/ana" });
}

/** Runs a pass due now, as the alarm does. */
/** The starter note that says whose Sylo the person uses, which the composed first sentence of their page cites. */
async function seedRole(rig: Rig, text = "Nora is the main user of Max."): Promise<void> {
  const role = await keep(rig.notes, text);
  rig.storage.kv.put("mepedia.seed.made", { you: { role }, sylo: {}, guide: {}, pages: [] });
}

async function due(rig: Rig): Promise<void> {
  rig.desk.soon();
  rig.clock.at += ARTICLE_WAIT_MAX_MS;
  await rig.desk.alarm(rig.clock.at + 13 * 60_000);
}

function articlesLogs(rig: Rig): Record<string, unknown>[] {
  return rig.logs.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.event === "pages.articles");
}

/** The lines that say a pass due did not run, or stopped for want of keys. */
function heldLogs(rig: Rig): Record<string, unknown>[] {
  return rig.logs.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.event === "pages.pass_held");
}

const GUINNESS: NoteSubject = { name: "Guinness", kind: "work" };
const BISCUIT: NoteSubject = { name: "Biscuit", kind: "pet" };

describe("a fact is not a page", () => {
  it("makes no page of one favourite beer, and a page of a pet from one note", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-taste", model, async (rig) => {
      await keep(rig.notes, "Guinness is a favorite beer of yours.", [GUINNESS], { claim: "preference", importance: 0.3 });
      await due(rig);
      expect(asked).toEqual([]);
      expect(await rig.pages.count()).toBe(0);
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "done", elected: 0, retired: 0, made: 0, calls: 0 });
      await keep(rig.notes, "Biscuit is your cat.", [BISCUIT]);
      await due(rig);
      expect(asked).toHaveLength(1);
      expect(await rig.pages.get({ address: "pet/biscuit" })).toMatchObject({ title: "Biscuit", by: "sylo" });
      expect(await rig.pages.get({ address: "work/guinness" })).toBeUndefined();
    });
  });

  it("retires a page your Sylo made of a taste, with its About from the web and its sources, keeps the notes, and does it once", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-retire", model, async (rig) => {
      const taste = await keep(rig.notes, "Guinness is a favorite beer of yours.", [GUINNESS], { claim: "preference", importance: 0.3 });
      const url = "https://www.guinness-storehouse.com/en";
      const legacy = `[web w1]: <${url}> "About | guinness-storehouse.com | 2026-10-15"\n\nGuinness is the person's favorite beer.[^n${taste}]\n\n## About\n\nThe Guinness Storehouse is a tourist attraction in Dublin.[^w1]`;
      // a page as the rule before this one made it, with the web About the pass of #543 wrote beside the person's own sentence
      const made = await rig.pages.write({ subject: GUINNESS }, legacy, 0, { outside: false, by: "sylo", aboutAsked: "work/guinness", web: [url] }, AT);
      expect(made.outcome).toBe("done");
      expect((await rig.pages.get({ address: "work/guinness" }))?.article).toContain("[web w1]");
      const told = rig.told.count;
      await due(rig);
      expect(await rig.pages.get({ address: "work/guinness" })).toBeUndefined();
      expect(articlesLogs(rig).at(-1)).toMatchObject({ retired: 1, elected: 0, made: 0, calls: 0 });
      expect(rig.told.count).toBeGreaterThan(told);
      expect((await rig.notes.list({ limit: 10, offset: 0 })).map((each) => each.text)).toEqual(["Guinness is a favorite beer of yours."]);
      // the next pass finds nothing to retire and makes nothing again
      await due(rig);
      expect(articlesLogs(rig).at(-1)).toMatchObject({ retired: 0, made: 0 });
      expect(asked).toEqual([]);
    });
  });

  it("retires only a page your Sylo wrote last with no pin and no picture, and none the person wrote or holds", async () => {
    const { model } = scripted(goodArticle);
    const pictured = new Set<string>();
    await withRig(
      "articles-retire-kept",
      model,
      async (rig) => {
        const taste = (name: string) => keep(rig.notes, `${name} is nice.`, [{ name, kind: "org" }], { claim: "preference" });
        const lines = (name: string, id: number) => `${name} is nice.[^n${id}]`;
        const make = async (name: string, writer: { readonly by: "sylo" | "you" }) => {
          const id = await taste(name);
          await rig.pages.write({ subject: { name, kind: "org" } }, lines(name, id), 0, { ...writer, outside: false }, AT);
          return rig.pages.get({ address: `org/${name.toLowerCase()}` });
        };
        const theirs = await make("Theirs", { by: "you" });
        const pinned = await make("Pinned", { by: "sylo" });
        await rig.pages.write(
          { id: pinned?.id ?? "" },
          `Pinned is very nice.[^n2]`,
          pinned?.version ?? 0,
          { outside: false, by: "sylo", ownersTurn: true },
          AT,
        );
        const withPicture = await make("Pictured", { by: "sylo" });
        pictured.add(withPicture?.id ?? "");
        const plain = await make("Plain", { by: "sylo" });
        await due(rig);
        expect(await rig.pages.get({ address: "org/theirs" })).toMatchObject({ id: theirs?.id });
        expect(await rig.pages.get({ address: "org/pinned" })).toBeDefined();
        expect(await rig.pages.get({ address: "org/pictured" })).toMatchObject({ id: withPicture?.id });
        expect(await rig.pages.get({ address: "org/plain" })).toBeUndefined();
        expect(plain?.by).toBe("sylo");
        expect(articlesLogs(rig).at(-1)).toMatchObject({ retired: 1 });
      },
      { picked: async (page) => pictured.has(page) },
    );
  });

  it("removes nothing, and reports nothing, where the picture of a page to retire can't be opened for want of keys", async () => {
    const { model } = scripted(goodArticle);
    await withRig(
      "articles-retire-locked",
      model,
      async (rig) => {
        const id = await keep(rig.notes, "Plain is nice.", [{ name: "Plain", kind: "org" }], { claim: "preference" });
        await rig.pages.write({ subject: { name: "Plain", kind: "org" } }, `Plain is nice.[^n${id}]`, 0, { outside: false, by: "sylo" }, AT);
        await due(rig);
        expect(await rig.pages.get({ address: "org/plain" })).toBeDefined();
        expect(rig.failed).toEqual([]);
      },
      {
        picked: async () => {
          throw new SealedStoreLocked();
        },
      },
    );
  });

  it("does not take a person's page because a stray note files the name as an organisation", async () => {
    const { model } = scripted(goodArticle);
    await withRig("articles-retire-kind", model, async (rig) => {
      await keep(rig.notes, "Ana is your sister.", [ANA]);
      await due(rig);
      const page = await rig.pages.get({ address: "person/ana" });
      expect(page).toBeDefined();
      await keep(rig.notes, "Ana likes Lumen.", [{ name: "Ana", kind: "org" }]);
      await due(rig);
      expect(await rig.pages.get({ address: "person/ana" })).toMatchObject({ id: page?.id });
      expect(articlesLogs(rig).at(-1)).toMatchObject({ retired: 0 });
    });
  });
});

/** A judge flagging each unit of the article under judgement whose text holds one of `words`, with `fix` (and `softened` for a sentence). */
function flagging(words: readonly string[], why = "wrong_person", fix: "drop" | "soften" = "drop", softened?: string): (user: string) => string {
  return (user) => {
    const match = user.match(/<article>\n(.*?)\n<\/article>/su);
    const units = JSON.parse(match?.[1] ?? "[]") as { id: string; text: string }[];
    const flagged = units
      .filter((unit) => words.some((word) => unit.text.includes(word)))
      .map((unit) => ({ id: unit.id, why, fix, ...(softened === undefined ? {} : { text: softened }) }));
    return JSON.stringify({ flagged });
  };
}

describe("the grounding pass", () => {
  it("judges an article once, with the notes it cites alone, and drops what the judge flags before anything is written", async () => {
    const { model, asked, grounded } = scripted(goodArticle, 0.001, flagging(["Lumen"]));
    await withRig("grounding-drop", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect(asked).toHaveLength(1);
      expect(grounded).toHaveLength(1);
      const sent = grounded[0] ?? "";
      expect(sent).toContain("<notes>");
      expect(sent).toContain("Ana works at Lumen.");
      expect((await anaPage(rig.pages))?.article).toBe(
        "Ana is someone in the person's life.[^n1]\n\n## Notes\n\nAna is the person's sister.[^n1] Ana moved to Porto.[^n3]",
      );
      expect(articlesLogs(rig)[0]).toMatchObject({
        made: 1,
        calls: 1,
        grounded: 1,
        ground_calls: 1,
        ground_failed: 0,
        ground_dropped: 1,
        ground_softened: 0,
        ground_wrong_person: 1,
      });
      // counts only
      for (const line of rig.logs) {
        expect(line).not.toContain("Lumen");
      }
    });
  });

  it("narrows a sentence the judge softens to what the notes say, citing the same notes, and checks it again", async () => {
    const { model } = scripted(goodArticle, 0.001, flagging(["Lumen"], "unconfirmed", "soften", "Ana is said to work at Lumen"));
    await withRig("grounding-soften", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect((await anaPage(rig.pages))?.article).toContain("Ana is said to work at Lumen.[^n2]");
    });
  });

  it("never writes a softened sentence that names what no cited note holds", async () => {
    const { model } = scripted(goodArticle, 0.001, flagging(["Lumen"], "unconfirmed", "soften", "Ana works at Acme"));
    await withRig("grounding-soften-bad", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      const article = (await anaPage(rig.pages))?.article ?? "";
      expect(article).not.toContain("Acme");
      expect(article).toContain("Ana moved to Porto.[^n3]");
    });
  });

  it("writes no page whose every sentence is flagged, and tries it again only when its notes change", async () => {
    const { model, asked } = scripted(goodArticle, 0.001, flagging(["Ana"]));
    await withRig("grounding-all", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect(await anaPage(rig.pages)).toBeUndefined();
      expect(articlesLogs(rig)[0]).toMatchObject({ made: 0, skipped: 1, ground_dropped: 4 });
      await due(rig);
      expect(asked).toHaveLength(1);
    });
  });

  it("writes no page the judge finds to be about nothing in the person's life, but never withholds the person's own", async () => {
    const { model, asked } = scripted(goodArticle, 0.001, () => '{"relevant":false,"flagged":[]}');
    await withRig("grounding-irrelevant", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect(await anaPage(rig.pages)).toBeUndefined();
      expect(articlesLogs(rig)[0]).toMatchObject({ made: 0, skipped: 1, ground_irrelevant: 1 });
      // tried again only when its notes change
      await due(rig);
      expect(asked).toHaveLength(1);
    });
  });

  it("writes nothing the judge could not be asked or understood, and tries the page at the next pass", async () => {
    let answer: string | undefined = "not json";
    const { model, grounded } = scripted(goodArticle, 0.001, () => answer ?? "");
    await withRig("grounding-failed", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect(await anaPage(rig.pages)).toBeUndefined();
      expect(articlesLogs(rig)[0]).toMatchObject({ made: 0, ground_calls: 1, ground_failed: 1, grounded: 0 });
      answer = '{"flagged":[]}';
      await due(rig);
      expect(grounded).toHaveLength(2);
      expect(await anaPage(rig.pages)).toBeDefined();
    });
  });

  it("has no day count of its own: a day that once held 150 grounding calls and 200 in all does not stop the next", async () => {
    const { model, asked, grounded } = scripted(goodArticle, 0);
    await withRig("grounding-whole", model, async (rig) => {
      // the ledger an earlier Sylo kept, at its old ceilings: nothing reads it now
      rig.storage.kv.put("articles.day", { since: rig.clock.at, calls: 200, costUsd: 2.5, grounds: 150 });
      await anaWithThree(rig.notes);
      await due(rig);
      expect(asked).toHaveLength(1);
      expect(grounded).toHaveLength(1);
      expect(await anaPage(rig.pages)).toBeDefined();
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "done", made: 1, calls: 1, ground_calls: 1 });
    });
  });

  it("deletes the day and rebuild ledgers an earlier Sylo kept at the next pass", async () => {
    const { model } = scripted(goodArticle);
    await withRig("articles-retired-keys", model, async (rig) => {
      rig.storage.kv.put("articles.day", { since: rig.clock.at, calls: 200, costUsd: 2.5, grounds: 150 });
      rig.storage.kv.put("articles.rebuild.day", { since: rig.clock.at, calls: 1050, costUsd: 1 });
      rig.storage.kv.put("articles.rebuilt", rig.clock.at);
      await anaWithThree(rig.notes);
      await due(rig);
      expect(rig.storage.kv.get("articles.day")).toBeUndefined();
      expect(rig.storage.kv.get("articles.rebuild.day")).toBeUndefined();
      expect(rig.storage.kv.get("articles.rebuilt")).toBeUndefined();
      expect(await anaPage(rig.pages)).toBeDefined();
    });
  });

  it("ends the pass when the account's day refuses the grounding call, and the page waits for the next pass", async () => {
    let open = false;
    const { model: plain, asked } = scripted(goodArticle, 0.001);
    const model: LabelModel = async (request) =>
      request.system === GROUNDING_INSTRUCTION && !open ? { costUsd: 0, failure: { code: "day_limit" } } : plain(request);
    await withRig("grounding-account-day", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect(await anaPage(rig.pages)).toBeUndefined();
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "spent", made: 0, ground_calls: 1, ground_failed: 1 });
      open = true;
      await due(rig);
      expect(asked).toHaveLength(2);
      expect(await anaPage(rig.pages)).toBeDefined();
    });
  });
});

describe("first articles", () => {
  it("writes a subject's first article from one note, a stub, then the full article once it has three, as your Sylo's, told, and only once for the same notes", async () => {
    const { model, asked, tokens } = scripted(goodArticle);
    await withRig("articles-first", model, async (rig) => {
      await keep(rig.notes, "Ana is your sister.", [ANA]);
      await due(rig);
      expect(asked).toHaveLength(1);
      expect(tokens).toEqual([ARTICLE_STUB_TOKENS]);
      expect((await anaPage(rig.pages))?.article).toBe("Ana is someone in the person's life.[^n1]");
      // The same note: no call.
      await due(rig);
      expect(asked).toHaveLength(1);

      await keep(rig.notes, "Ana works at Lumen.", [ANA]);
      await keep(rig.notes, "Ana moved to Porto.", [ANA]);
      await due(rig);
      expect(asked).toHaveLength(2);
      expect(tokens).toEqual([ARTICLE_STUB_TOKENS, ARTICLE_MAX_TOKENS]);
      expect(asked[1]?.subject).toEqual({ name: "Ana", kind: "person" });
      expect(asked[1]?.notes.map((note) => note.ref)).toEqual(["n1", "n2", "n3"]);
      const page = await anaPage(rig.pages);
      expect(page).toMatchObject({ title: "Ana", by: "sylo", version: 2, pins: [] });
      expect(page?.article).toBe(
        "Ana is someone in the person's life.[^n1]\n\n## Notes\n\nAna is the person's sister.[^n1] Ana works at Lumen.[^n2] Ana moved to Porto.[^n3]",
      );
      expect(rig.told.count).toBeGreaterThan(0);

      // The same notes: nothing to write, no call.
      await due(rig);
      expect(asked).toHaveLength(2);
      // Counts only: no word of a note, a page or a subject.
      for (const line of rig.logs) {
        for (const word of ["Ana", "Lumen", "Porto", "sister"]) {
          expect(line).not.toContain(word);
        }
      }
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "done", elected: 1, dirty: 1, made: 1, calls: 1, failed_checks: 0 });
      expect(articlesLogs(rig)[2]).toMatchObject({ outcome: "done", elected: 1, dirty: 1, written: 1, calls: 1, failed_checks: 0 });
    });
  });

  it("writes the person's own page once three notes name no one", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-you", model, async (rig) => {
      for (const text of ["Prefers short answers.", "Allergic to peanuts.", "Skates on weekends."]) {
        await keep(rig.notes, text);
      }
      await due(rig);
      expect(asked[0]?.subject).toBe("you");
      const page = await rig.pages.get({ address: "person/you" });
      expect(page).toMatchObject({ title: "You", by: "sylo" });
    });
  });

  it("writes the person's own page again once the page of a subject its facts name is made, linking it, and then stops", async () => {
    const { model, asked } = scripted(goodArticle);
    const hyper: NoteSubject = { name: "Hollowmere Laboratories", kind: "org" };
    await withRig("articles-you-links", model, async (rig) => {
      for (const text of ["Prefers short answers.", "Allergic to peanuts.", "Skates on weekends."]) {
        await keep(rig.notes, text);
      }
      await keep(rig.notes, "Hollowmere Laboratories is your company.", [hyper]);
      await keep(rig.notes, "Hollowmere Laboratories builds QUOLL and you run it.", [hyper]);
      await keep(rig.notes, "Hollowmere Laboratories raised 14 million dollars while you led it.", [hyper]);
      await due(rig);
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "more", made: 2 });
      await due(rig);
      // the person's page, and the company's, which links the person's now that it is there
      expect(articlesLogs(rig)[1]).toMatchObject({ outcome: "done", made: 0, written: 2 });
      const youAsked = asked.filter((each) => each.subject === "you");
      expect(youAsked[0]?.pages?.map((each) => each.address)).not.toContain("org/hollowmere-laboratories");
      expect(youAsked[1]?.pages?.map((each) => each.address)).toContain("org/hollowmere-laboratories");
      const calls = asked.length;
      await due(rig);
      expect(articlesLogs(rig)[2]).toMatchObject({ outcome: "done", made: 0, written: 0 });
      expect(asked).toHaveLength(calls);
    });
  });

  it("does not come due again for a page made that the person's own page has no use for", async () => {
    const { model } = scripted(goodArticle);
    await withRig("articles-you-unrelated", model, async (rig) => {
      for (const text of ["Prefers short answers.", "Allergic to peanuts.", "Skates on weekends."]) {
        await keep(rig.notes, text);
      }
      await due(rig);
      await anaWithThree(rig.notes);
      await due(rig);
      expect(articlesLogs(rig)[1]).toMatchObject({ outcome: "done", made: 1 });
    });
  });

  it("writes the person's own page by their name, with a taste of theirs the gate holds to be theirs", async () => {
    const { model } = scripted((asked) => {
      const beer = asked.notes.find((note) => /beer/i.test(note.text));
      const role = asked.notes.find((note) => /works for/i.test(note.text));
      return `Jack is the main user of Max, a Sylo, and the main subject of this Mepedia.[^${role?.ref}]\n\n## Beer\n\nJack's favourite beer is Guinness.[^${beer?.ref}]`;
    });
    await withRig(
      "articles-you-named",
      model,
      async (rig) => {
        await keep(rig.notes, "Your favourite beer is Guinness.");
        await keep(rig.notes, "You are the person your Sylo works for, and the subject of this Mepedia.");
        await keep(rig.notes, "You started your Sylo on Oct 20, 2026.");
        await due(rig);
        const page = await rig.pages.get({ address: "person/you" });
        expect(page?.article).toContain("Jack's favourite beer is Guinness.");
        expect(articlesLogs(rig).map((log) => log.dropped_gate)).toEqual([0]);
      },
      { names: () => ({ person: "Jack", sylo: "Max" }) },
    );
  });

  it("writes again when the notes change, from the upkeep pass a day later", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-upkeep", model, async (rig) => {
      const [, second] = await anaWithThree(rig.notes);
      await due(rig);
      expect(asked).toHaveLength(1);
      const upkeep = rig.storage.kv.get("articles.upkeep");
      expect(upkeep).toBe(rig.clock.at + ARTICLE_UPKEEP_MS);

      await rig.notes.edit(second ?? 0, 1, { text: "Ana works at Lumen as a designer." }, rig.clock.at, "you");
      // Not due before the day is out.
      rig.clock.at += ARTICLE_UPKEEP_MS - 60_000;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toHaveLength(1);
      rig.clock.at += 60_000;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toHaveLength(2);
      const page = await anaPage(rig.pages);
      // The correction cut the sentence citing the note (version 2); the upkeep wrote it again from the note as it is now.
      expect(page).toMatchObject({ by: "sylo", version: 3 });
      expect(page?.article).toContain("Ana works at Lumen as a designer.[^n2]");
    });
  });

  it("runs the host's daily upkeep with the first pass and then a day after it last ran, whatever passes came between, and a failure of it neither stops the pass nor goes unreported", async () => {
    const { model, asked } = scripted(goodArticle);
    let ran = 0;
    let fails = false;
    await withRig(
      "articles-host-upkeep",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(asked).toHaveLength(1);
        expect(ran).toBe(1);
        // A person who talks every day: a pass for a change comes before each day is out, and moves the articles' own upkeep on each time. The
        // host's upkeep is its own: it still comes a day after it ran.
        const firstRun = rig.clock.at;
        for (let turn = 0; turn < 4; turn++) {
          rig.clock.at += 5 * 60 * 60_000;
          await rig.notes.add(`Ana likes tea number ${turn}`, rig.clock.at, { outside: false, by: "sylo", about: [ANA] });
          await due(rig);
        }
        expect(ran).toBe(1);
        rig.clock.at = firstRun + ARTICLE_UPKEEP_MS + 60_000;
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        expect(ran).toBe(2);
        // The next day it throws: reported, the pass still runs, and the day after is still set.
        fails = true;
        rig.clock.at += ARTICLE_UPKEEP_MS;
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        expect(ran).toBe(3);
        expect(rig.failed).toEqual([new Error("fade broke")]);
        expect(rig.storage.kv.get("articles.host_upkeep")).toBe(rig.clock.at + ARTICLE_UPKEEP_MS);
      },
      {
        upkeep: async () => {
          ran += 1;
          if (fails) {
            throw new Error("fade broke");
          }
        },
      },
    );
  });

  it("does not report the upkeep that finds no keys: the pass is due still for the session that brings them", async () => {
    const { model } = scripted(goodArticle);
    await withRig(
      "articles-host-upkeep-locked",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        rig.clock.at += ARTICLE_UPKEEP_MS;
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        expect(rig.failed).toEqual([]);
      },
      {
        upkeep: async () => {
          throw new SealedStoreLocked();
        },
      },
    );
  });

  it("drops a sentence with a made-up citation and writes the rest, in one call, counting why", async () => {
    const { model, asked } = scripted(() => "Ana is someone in the person's life.[^n1]\n\n## Notes\n\nAna moved to Porto.[^n3][^n99] She is lovely.");
    await withRig("articles-made-up", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect(asked).toHaveLength(1);
      expect((await anaPage(rig.pages))?.article).toBe("Ana is someone in the person's life.[^n1]");
      expect(articlesLogs(rig)[0]).toMatchObject({
        made: 1,
        calls: 1,
        failed_checks: 0,
        dropped_citations: 1,
        dropped_uncited: 1,
        dropped_names: 0,
        dropped_numbers: 0,
        dropped_links: 0,
        dropped_quotes: 0,
        dropped_gate: 0,
        rejected_empty: 0,
      });
    });
  });

  it("tries once more with the problems named when nothing valid is left, and writes the second", async () => {
    const { model, asked } = scripted((each, call) => (call === 1 ? "She is lovely.[^n99]" : goodArticle(each)));
    await withRig("articles-nothing-left", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect(asked).toHaveLength(2);
      expect(asked[0]?.problems).toBeUndefined();
      expect(asked[1]?.problems?.[0]).toBe("line 1, [^n99]: this citation is not a ref given in <notes>");
      expect(asked[1]?.problems).toHaveLength(2);
      expect((await anaPage(rig.pages))?.article).not.toContain("n99");
      expect(articlesLogs(rig)[0]).toMatchObject({ made: 1, calls: 2, failed_checks: 1, rejected_empty: 1, dropped_citations: 1 });
    });
  });

  it("passes a page over after two answers with nothing valid, tries it at two later passes, then not until its notes change", async () => {
    const { model, asked } = scripted(() => "She is lovely. Everyone likes her.");
    await withRig("articles-uncited", model, async (rig) => {
      const [first] = await anaWithThree(rig.notes);
      await due(rig);
      expect(asked).toHaveLength(2);
      expect(asked[1]?.problems?.[0]).toBe("line 1: this row or sentence cites no note");
      expect(await anaPage(rig.pages)).toBeUndefined();
      expect(articlesLogs(rig)[0]).toMatchObject({ skipped: 1, calls: 2, failed_checks: 2, rejected_empty: 2, dropped_uncited: 4 });

      // Asked again at the next two passes (a bad draw is no reason for no page), then not again for the same notes.
      await due(rig);
      expect(asked).toHaveLength(4);
      await due(rig);
      expect(asked).toHaveLength(6);
      await due(rig);
      expect(asked).toHaveLength(6);
      // A changed note asks again.
      await rig.notes.edit(first ?? 0, 1, { text: "Ana is your big sister." }, rig.clock.at, "you");
      await due(rig);
      expect(asked).toHaveLength(8);
    });
  });

  it("tries a page passed over under older checks once more", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-checks-version", model, async (rig) => {
      const ids = await anaWithThree(rig.notes);
      // Ana's page passed over from these very notes, under the checks before these.
      const basis = basisOf(
        undefined,
        ids.map((id) => ({ id })),
      );
      rig.storage.sql.exec(
        "INSERT INTO page_article_bases (page, basis, store, outcome, checks, tries) VALUES (?, ?, 'store-1', 'skipped', ?, 3)",
        `new:${basis}`,
        basis,
        ARTICLE_CHECKS_VERSION - 1,
      );
      const desk = rig.restarted();
      desk.soon();
      rig.clock.at += ARTICLE_WAIT_MAX_MS;
      await desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toHaveLength(1);
      expect(await anaPage(rig.pages)).toMatchObject({ by: "sylo", version: 1 });
      // What is kept now carries the version, in the made page's one row, and the page isn't asked for again.
      const rows = rig.storage.sql.exec("SELECT page, outcome, checks FROM page_article_bases").toArray();
      expect(rows).toEqual([{ page: (await anaPage(rig.pages))?.id, outcome: "written", checks: ARTICLE_CHECKS_VERSION }]);
      desk.soon();
      rig.clock.at += ARTICLE_WAIT_MAX_MS;
      await desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toHaveLength(1);
    });
  });

  it("lets go of what was kept by fingerprint alone, before one row a page, and keeps the pages whose About waits", async () => {
    await withRig("articles-old-rows", undefined, async (rig) => {
      rig.storage.sql.exec("INSERT INTO page_articles (basis, store, outcome, at, checks) VALUES ('old-basis', 'store-1', 'written', ?, 5)", AT);
      rig.storage.sql.exec("INSERT INTO page_articles (basis, store, outcome, at, checks) VALUES ('about:page1', '', 'skipped', ?, 0)", AT);
      rig.restarted();
      expect(rig.storage.sql.exec("SELECT basis FROM page_articles").toArray()).toEqual([{ basis: "about:page1" }]);
    });
  });

  it("drops a block the gate refuses (something personal of somebody else) and writes the rest without another call", async () => {
    const { model, asked } = scripted(() =>
      ["Ana is someone in the person's life.[^n1]", "", "## Notes", "", "Ana works at Lumen.[^n2]", "", "Tom lives in Lisbon.[^n4]"].join("\n"),
    );
    await withRig("articles-gate-repair", model, async (rig) => {
      await anaWithThree(rig.notes);
      await keep(rig.notes, "Ana's friend Tom lives in Lisbon.", [ANA]);
      await due(rig);
      expect(asked).toHaveLength(1);
      const article = (await anaPage(rig.pages))?.article;
      expect(article).toBe("Ana is someone in the person's life.[^n1]\n\n## Notes\n\nAna works at Lumen.[^n2]");
      expect(articlesLogs(rig)[0]).toMatchObject({ made: 1, calls: 1, failed_checks: 0, dropped_gate: 1 });
    });
  });

  it("never writes over a page the person wrote, nor one they edit while the call goes", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-theirs", model, async (rig) => {
      await anaWithThree(rig.notes);
      await rig.pages.write({ subject: ANA }, "Ana is my sister, and my best friend.[^n1]", 0, { outside: false, by: "you" }, AT);
      await due(rig);
      expect(asked).toEqual([]);
      expect(articlesLogs(rig)[0]).toMatchObject({ elected: 0, theirs: 1 });
      expect((await anaPage(rig.pages))?.article).toBe("Ana is my sister, and my best friend.[^n1]");
    });

    // The person edits the page Sylo wrote while the next call goes: the write finds it changed, and leaves it as they wrote it.
    const first = scripted(goodArticle);
    await withRig("articles-race", first.model, async (rig) => {
      const [, second] = await anaWithThree(rig.notes);
      await due(rig);
      expect(await anaPage(rig.pages)).toMatchObject({ by: "sylo", version: 1 });
      await rig.notes.edit(second ?? 0, 1, { text: "Ana works at Lumen still." }, rig.clock.at, "you");
      // The correction's cut leaves the page your Sylo's, at the next version.
      const written = await anaPage(rig.pages);
      expect(written).toMatchObject({ by: "sylo", version: 2 });
      const desk = new ArticlesDesk({ ...hostOf(rig), model: () => racingModel(rig, written?.id ?? "", written?.version ?? 0) });
      desk.soon();
      rig.clock.at += ARTICLE_WAIT_MAX_MS;
      await desk.alarm(rig.clock.at + 13 * 60_000);
      expect(await anaPage(rig.pages)).toMatchObject({ by: "you", version: 3, article: "Ana is my sister, as I write it.[^n1]" });
      // And from then on it is theirs: no call is made for it.
      await rig.notes.edit(second ?? 0, 2, { text: "Ana left Lumen." }, AT, "you");
      expect((await anaPage(rig.pages))?.by).toBe("you");
      await due(rig);
      expect(first.asked).toHaveLength(1);
    });
  });

  it("has no day of its own: a pass goes on past what the old allowance held, every call through the model the account's guard is on", async () => {
    // 1.5 USD a call: the old allowance (2.50 USD a day) stopped this pass after two calls, and the next day's after two more
    const { model: plain, asked } = scripted(goodArticle, 1.5, undefined, 0);
    const account = { calls: 0, usd: 0 };
    const model: LabelModel = async (request) => {
      const answer = await plain(request);
      account.calls += 1;
      account.usd += answer.costUsd;
      return answer;
    };
    await withRig("articles-spend", model, async (rig) => {
      for (const subject of [ANA, REX, { name: "Lumen", kind: "org" } as const]) {
        for (const n of [1, 2, 3]) {
          await keep(rig.notes, `${subject.name} note ${n} is known to you.`, [subject]);
        }
      }
      await due(rig);
      expect(asked).toHaveLength(3);
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "done", made: 3, calls: 3, ground_calls: 3 });
      expect(account).toEqual({ calls: 6, usd: 4.5 });
      expect(rig.storage.kv.get("articles.day")).toBeUndefined();
    });
  });

  it("ends the pass when the account's day refuses a call, and writes the rest at the next pass once it has room", async () => {
    let open = 2;
    const { model: plain, asked } = scripted(goodArticle, 0.001);
    // the account's guard lets two calls through (one page and its grounding call), then refuses before anything leaves
    const model: LabelModel = async (request) => {
      if (open <= 0) {
        return { costUsd: 0, failure: { code: "day_limit" } };
      }
      open -= 1;
      return plain(request);
    };
    await withRig("articles-account-day", model, async (rig) => {
      for (const subject of [ANA, REX, { name: "Lumen", kind: "org" } as const]) {
        for (const n of [1, 2, 3]) {
          await keep(rig.notes, `${subject.name} note ${n} is known to you.`, [subject]);
        }
      }
      await due(rig);
      expect(asked).toHaveLength(1);
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "spent", made: 1, calls: 2, failed_calls: 1 });
      open = Number.POSITIVE_INFINITY;
      await due(rig);
      expect(asked).toHaveLength(3);
      expect(articlesLogs(rig)[1]).toMatchObject({ outcome: "done", made: 2 });
    });
  });

  it("writes a pass's pages, and the rest a quiet time later", async () => {
    const { model, asked } = scripted(goodArticle, 0);
    await withRig("articles-calls", model, async (rig) => {
      for (const n of Array.from({ length: ARTICLE_PAGES_A_PASS + 2 }, (_, index) => index + 1)) {
        const subject: NoteSubject = { name: `Friend${String.fromCharCode(64 + n)}`, kind: "person" };
        for (const k of [1, 2, 3]) {
          await keep(rig.notes, `${subject.name} is your friend and likes tea ${k}.`, [subject]);
        }
      }
      await due(rig);
      expect(asked).toHaveLength(ARTICLE_PAGES_A_PASS);
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "more", made: ARTICLE_PAGES_A_PASS });
      // The rest come due a quiet time later.
      expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBe(rig.clock.at + ARTICLE_QUIET_MS);
      rig.clock.at += ARTICLE_QUIET_MS;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toHaveLength(ARTICLE_PAGES_A_PASS + 2);
    });
  });

  it("makes no new page once only the reserve is left in the store, and still writes one that exists", () => {
    const made = {
      subject: ANA,
      title: "Ana",
      page: { id: "p", version: 1 },
      count: 1,
      notes: [],
      related: [],
      names: {},
      basis: "a",
      rest: "a",
      group: [],
      linked: [],
    };
    const fresh = (basis: string) => ({ subject: ANA, title: basis, count: 1, notes: [], related: [], names: {}, basis, rest: basis, group: [], linked: [] });
    const dirty = [fresh("b"), made, fresh("c"), fresh("d")];
    expect(withinReserve(dirty, 0)).toEqual({ dirty, reserved: 0 });
    const room = MAX_PAGES - ARTICLE_PAGE_RESERVE;
    expect(withinReserve(dirty, room - 2)).toEqual({ dirty: [dirty[0], made, dirty[2]], reserved: 1 });
    expect(withinReserve(dirty, room)).toEqual({ dirty: [made], reserved: 3 });
  });

  it("never keeps a forgotten note's words: forgetting cuts them at once, and the upkeep writes without it", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-forget", model, async (rig) => {
      const [, second] = await anaWithThree(rig.notes);
      await keep(rig.notes, "Ana plays the cello.", [ANA]);
      await due(rig);
      expect((await anaPage(rig.pages))?.article).toContain("Lumen");

      rig.clock.at += 60_000;
      await rig.notes.remove({ ids: [second ?? 0] }, rig.clock.at);
      const cut = await anaPage(rig.pages);
      expect(cut?.article).not.toContain("Lumen");
      expect(cut?.article).not.toContain("[^n2]");

      rig.clock.at += ARTICLE_UPKEEP_MS;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toHaveLength(2);
      expect(asked[1]?.notes.map((note) => note.ref)).toEqual(["n1", "n3", "n4"]);
      const page = await anaPage(rig.pages);
      expect(page?.article).not.toContain("Lumen");
      expect(page?.article).not.toContain("[^n2]");
    });
  });

  it("sets its alarm again when the object's alarm comes before a pass is due", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-early-alarm", model, async (rig) => {
      await anaWithThree(rig.notes);
      rig.desk.soon();
      // Another desk's alarm (a routine's) fires first: the object's alarm is spent, and the pass must still come due.
      rig.clock.at += 30_000;
      rig.wakes.length = 0;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toEqual([]);
      expect(rig.wakes).toEqual([AT + ARTICLE_QUIET_MS]);
    });
  });

  it("comes due a quiet time after the last change, never later than the longest wait, and never while a turn works", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-debounce", model, async (rig) => {
      await anaWithThree(rig.notes);
      rig.desk.soon();
      expect(rig.wakes.at(-1)).toBe(AT + ARTICLE_QUIET_MS);
      rig.clock.at += 60_000;
      rig.desk.soon();
      expect(rig.wakes.at(-1)).toBe(AT + 60_000 + ARTICLE_QUIET_MS);
      // An alarm before it's due does nothing.
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toEqual([]);
      // Pushed back again and again, it is due at the longest wait from the first.
      for (let step = 0; step < 12; step++) {
        rig.clock.at += 60_000;
        rig.desk.soon();
      }
      expect(rig.wakes.at(-1)).toBe(AT + ARTICLE_WAIT_MAX_MS);

      rig.clock.at = AT + ARTICLE_WAIT_MAX_MS;
      rig.busy.on = true;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toEqual([]);
      expect(rig.wakes.at(-1)).toBe(rig.clock.at + ARTICLE_QUIET_MS);

      rig.busy.on = false;
      rig.clock.at += ARTICLE_QUIET_MS;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toHaveLength(1);
    });
  });

  it("waits for keys, then runs once they come", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-keys", model, async (rig) => {
      await anaWithThree(rig.notes);
      rig.desk.soon();
      rig.lock.on = true;
      rig.clock.at += ARTICLE_WAIT_MAX_MS;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toEqual([]);
      // Said once in the log, with how long it has been due, and again only a while later: a pass that never gets keys shows without a watcher.
      rig.clock.at += 60_000;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(heldLogs(rig)).toEqual([{ event: "pages.pass_held", why: "locked", late_ms: ARTICLE_WAIT_MAX_MS - ARTICLE_QUIET_MS, full_owed: false }]);
      rig.clock.at += 15 * 60_000;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(heldLogs(rig)).toHaveLength(2);
      // Still due: the session that brings keys wakes it.
      rig.lock.on = false;
      rig.wakes.length = 0;
      rig.desk.wake();
      expect(rig.wakes).toHaveLength(1);
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(asked).toHaveLength(1);
    });
  });

  it("reads nothing without a model, and writes no page with remembering off", async () => {
    await withRig("articles-no-model", undefined, async (rig) => {
      await anaWithThree(rig.notes);
      rig.desk.soon();
      rig.desk.wake();
      expect(rig.wakes).toEqual([]);
      expect(rig.storage.kv.get("articles.due")).toBeUndefined();
    });
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-remember-off", model, async (rig) => {
      await anaWithThree(rig.notes);
      rig.setting.read = { state: "set", keeping: { remember: false, say: true, leaveOut: [], at: AT, version: 1 } };
      await due(rig);
      expect(asked).toEqual([]);
      expect(articlesLogs(rig)[0]).toMatchObject({ outcome: "off" });
    });
  });

  it("sends no note matching a left-out topic", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-left-out", model, async (rig) => {
      await anaWithThree(rig.notes);
      await keep(rig.notes, "Ana's divorce was hard.", [ANA]);
      rig.setting.read = { state: "set", keeping: { remember: true, say: true, leaveOut: ["divorce"], at: AT, version: 1 } };
      await due(rig);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.notes.map((note) => note.text)).not.toContain("Ana's divorce was hard.");
    });
  });

  it("sends no sensitive note, marked by the person or by the floor, and counts none of them toward a page", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-sensitive", model, async (rig) => {
      await anaWithThree(rig.notes);
      const marked = (await rig.notes.add("Ana keeps a spare key at Rui's.", AT, { outside: false, by: "you", about: [ANA], sensitive: true })).id;
      await keep(rig.notes, "Ana was diagnosed with diabetes.", [ANA]);
      await due(rig);
      expect(asked).toHaveLength(1);
      const sent = asked[0]?.notes ?? [];
      expect(sent.map((note) => note.text)).toEqual(["Ana is your sister.", "Ana works at Lumen.", "Ana moved to Porto."]);
      expect(sent.map((note) => note.ref)).not.toContain(`n${marked}`);
      expect(JSON.stringify(asked)).not.toContain("diabetes");
    });
  });
});

/** The host a rig's desk was made with, to make another over the same storage. */
function hostOf(rig: Rig): ArticlesHost {
  return {
    storage: rig.storage,
    notes: rig.notes,
    pages: rig.pages,
    keeping: async () => rig.setting.read,
    names: () => ({}),
    marker: () => "store-1",
    serialize: (task) => task(),
    tell: async () => undefined,
    model: () => undefined,
    ready: () => true,
    busy: () => false,
    wakeAt: () => undefined,
    failed: (error) => rig.failed.push(error),
    now: () => rig.clock.at,
  };
}

/** A model that, while it is called, has the person write the page `id` at `version` themselves, then answers a good article. */
function racingModel(rig: Rig, id: string, version: number): LabelModel {
  return async ({ user }) => {
    await rig.pages.write({ id }, "Ana is my sister, as I write it.[^n1]", version, { outside: false, by: "you" }, rig.clock.at);
    return { text: goodArticle(askedOf(user)), costUsd: 0.001 };
  };
}

// ── An old About from the web ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const SICKKIDS: NoteSubject = { name: "SickKids Hospital", kind: "place" };
const MAYA: NoteSubject = { name: "Maya", kind: "person" };

async function sickKidsWithNotes(notes: NoteStore): Promise<number[]> {
  return [
    await keep(notes, "You took Maya to her check-up at SickKids Hospital.", [SICKKIDS, MAYA]),
    await keep(notes, "SickKids Hospital parking is on Elizabeth Street and you use it.", [SICKKIDS]),
  ];
}

async function sickKidsPage(pages: PageStore) {
  return pages.get({ address: "place/sickkids-hospital" });
}

/** The page as it stands with an About from the web written over it, as an earlier pass wrote one: its section after the lead, its source a web row. */
async function withOldAbout(pages: PageStore): Promise<void> {
  const current = await sickKidsPage(pages);
  const url = "https://www.sickkids.ca/en/about/";
  const parsed = parseArticle(current?.article ?? "");
  const [lead = "", ...rest] = parsed.prose.split("\n\n");
  const prose = [lead, "## About\n\nSickKids is a paediatric hospital in Toronto, Ontario.[^w1]", ...rest].join("\n\n");
  const rows = rowsOf({
    facts: parsed.facts,
    links: parsed.links,
    sources: [{ ref: "w1", url, title: "About SickKids", site: "sickkids.ca", fetchedAt: "2026-10-15" }],
  });
  const made = await pages.write(
    { id: current?.id ?? "" },
    composeArticle(rows, prose),
    current?.version ?? 0,
    { outside: false, by: "sylo", aboutAsked: "place/sickkids-hospital", web: [url] },
    AT,
  );
  expect(made.outcome).toBe("done");
}

describe("an old About from the web on a page your Sylo wrote", () => {
  it("is dirty on its own, however the notes did, and the page is written again from the notes without any words from the web", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("about-old-dirty", model, async (rig) => {
      await sickKidsWithNotes(rig.notes);
      await due(rig);
      const first = await sickKidsPage(rig.pages);
      expect(first?.article).not.toContain("[web ");
      // nothing changed: the daily pass finds the page clean
      rig.storage.kv.put("articles.upkeep", rig.clock.at);
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(articlesLogs(rig).at(-1)).toMatchObject({ dirty: 0, written: 0 });
      const calls = asked.length;
      await withOldAbout(rig.pages);
      expect((await sickKidsPage(rig.pages))?.article).toContain("[web w1]");
      rig.storage.kv.put("articles.upkeep", rig.clock.at);
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(articlesLogs(rig).at(-1)).toMatchObject({ dirty: 1, written: 1 });
      expect(asked).toHaveLength(calls + 1);
      const after = await sickKidsPage(rig.pages);
      expect(after?.article).not.toContain("## About");
      expect(after?.article).not.toContain("[web ");
      expect(after?.article).not.toContain("[^w");
      expect(after?.version).toBe((first?.version ?? 0) + 2);
      // and it stays clean
      rig.storage.kv.put("articles.upkeep", rig.clock.at);
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      expect(articlesLogs(rig).at(-1)).toMatchObject({ dirty: 0, written: 0 });
    });
  });

  it("goes when the notes change and the page is written again", async () => {
    const { model } = scripted(goodArticle);
    await withRig("about-old-rewrite", model, async (rig) => {
      await sickKidsWithNotes(rig.notes);
      await due(rig);
      await withOldAbout(rig.pages);
      await keep(rig.notes, "SickKids Hospital has a garden on the roof.", [SICKKIDS]);
      await due(rig);
      const page = await sickKidsPage(rig.pages);
      expect(page?.article).toContain("[^n3]");
      expect(page?.article).not.toContain("## About");
      expect(page?.article).not.toContain("[web ");
    });
  });
});

const DAY = 24 * 60 * 60_000;

describe("what a pass spends its calls and reads on", () => {
  it("leaves the page to write and ends the pass on a call that answered nothing (an outage, a timeout, the day used up)", async () => {
    let down = true;
    const calls: string[] = [];
    const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
      if (system === GROUNDING_INSTRUCTION) {
        return { text: '{"flagged":[]}', costUsd: 0 };
      }
      calls.push(user);
      return down ? { costUsd: 0 } : { text: goodArticle(askedOf(user)), costUsd: 0.001 };
    };
    await withRig("articles-outage", model, async (rig) => {
      await anaWithThree(rig.notes);
      await keep(rig.notes, "Rex is your pet and sleeps all day.", [REX]);
      await due(rig);
      // One call, for the page with most notes: the pass ends there, Rex's page untried, and neither is passed over.
      expect(calls).toHaveLength(1);
      expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "thrown", calls: 1, failed_calls: 1, skipped: 0 });
      expect(await anaPage(rig.pages)).toBeUndefined();
      // The model is back the next day, and nothing about Ana changed.
      down = false;
      rig.clock.at += DAY;
      await due(rig);
      expect(calls).toHaveLength(3);
      expect(await anaPage(rig.pages)).toBeDefined();
      expect(await rig.pages.get({ address: "pet/rex" })).toBeDefined();
    });
  });

  it("tries an answer the model cut off once more, with the problem named, as any answer with nothing valid", async () => {
    const asked: Asked[] = [];
    const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
      if (system === GROUNDING_INSTRUCTION) {
        return { text: '{"flagged":[]}', costUsd: 0 };
      }
      asked.push(askedOf(user));
      return asked.length === 1 ? { costUsd: 0.001, answered: true } : { text: goodArticle(askedOf(user)), costUsd: 0.001 };
    };
    await withRig("articles-cut-off", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect(asked).toHaveLength(2);
      expect(asked[1]?.problems).toHaveLength(1);
      expect(await anaPage(rig.pages)).toBeDefined();
    });
  });

  it("costs no call for a repeat of a fact, a weight the person sets or a fact faded, and one for new words", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-same-words", model, async (rig) => {
      const [first, second, third] = await anaWithThree(rig.notes);
      await due(rig);
      expect(asked).toHaveLength(1);
      await rig.notes.edit(first ?? 0, 1, { reinforce: true }, rig.clock.at, "sylo");
      await rig.notes.edit(second ?? 0, 1, { importance: 0.9 }, rig.clock.at, "you");
      await rig.notes.edit(third ?? 0, 1, { faded: true }, rig.clock.at, "you");
      await due(rig);
      expect(asked).toHaveLength(1);
      expect((await rig.notes.edit(second ?? 0, 2, { text: "Ana works at Acme." }, rig.clock.at, "you")).outcome).toBe("done");
      await due(rig);
      expect(asked).toHaveLength(2);
      expect((await anaPage(rig.pages))?.article).toContain("Acme");
    });
  });

  it("costs a call for a fact faded when the merge is on: an archived fact is no longer stated", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig(
      "articles-faded-merging",
      model,
      async (rig) => {
        const [, , third] = await anaWithThree(rig.notes);
        await due(rig);
        expect(asked).toHaveLength(1);
        await rig.notes.edit(third ?? 0, 1, { faded: true }, rig.clock.at, "you");
        await due(rig);
        expect(asked).toHaveLength(2);
      },
      { held: async () => ({ merging: true as const }) },
    );
  });

  it("keeps one row a page, which never ages: a page rewritten often holds one, and one left alone for months isn't written again", async () => {
    const { model, asked } = scripted(goodArticle);
    await withRig("articles-one-row", model, async (rig) => {
      const [first] = await anaWithThree(rig.notes);
      await due(rig);
      for (let version = 1; version <= 3; version++) {
        await rig.notes.edit(first ?? 0, version, { text: `Ana is my sister, said ${version + 1} times.` }, rig.clock.at, "you");
        await due(rig);
      }
      expect(asked).toHaveLength(4);
      expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM page_article_bases").one().n).toBe(1);
      rig.clock.at += 91 * DAY;
      await keep(rig.notes, "Rex is your pet and sleeps all day.", [REX]);
      await due(rig);
      await due(rig);
      expect(asked.map((each) => (each.subject as { name: string }).name)).toEqual(["Ana", "Ana", "Ana", "Ana", "Rex"]);
      expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM page_article_bases").one().n).toBe(2);
    });
  });

  it("keeps a pass asked for while one runs, and runs it: a note filed meanwhile gets its page a quiet time later", async () => {
    const inner = scripted(goodArticle);
    let rig: Rig | undefined;
    const model: LabelModel = async (request) => {
      if (inner.asked.length === 0 && rig !== undefined) {
        // While the model writes Ana's page, a turn ends having filed a note about Rex, and asks for a pass.
        expect(rig.desk.running).toBe(true);
        await keep(rig.notes, "Rex is your pet and sleeps all day.", [REX]);
        rig.desk.soon();
      }
      return inner.model(request);
    };
    await withRig("articles-asked-during", model, async (r) => {
      rig = r;
      await anaWithThree(r.notes);
      await due(r);
      expect(inner.asked).toHaveLength(1);
      expect(r.desk.running).toBe(false);
      expect(r.storage.kv.get("articles.due")).toMatchObject({ at: r.clock.at + ARTICLE_QUIET_MS });
      r.clock.at += ARTICLE_QUIET_MS;
      await r.desk.alarm(r.clock.at + 13 * 60_000);
      expect(inner.asked).toHaveLength(2);
      expect(await r.pages.get({ address: "pet/rex" })).toBeDefined();
      // and a pass nothing asked for meanwhile leaves none due
      expect(r.storage.kv.get("articles.due")).toBeUndefined();
    });
  });

  it("never undoes a correction made while the model writes: the old words aren't written, and the next pass writes the new", async () => {
    const inner = scripted(goodArticle);
    let rig: Rig | undefined;
    const model: LabelModel = async (request) => {
      if (inner.asked.length === 0 && rig !== undefined) {
        expect((await rig.notes.edit(2, 1, { text: "Ana works at Acme." }, rig.clock.at, "you")).outcome).toBe("done");
      }
      return inner.model(request);
    };
    await withRig("articles-correction-race", model, async (r) => {
      rig = r;
      await anaWithThree(r.notes);
      await due(r);
      expect(inner.asked).toHaveLength(1);
      expect(await anaPage(r.pages)).toBeUndefined();
      // drafted and not kept: the pass's line says so, by the store's word for why, where it used to read as a pass with nothing to do
      expect(articlesLogs(r).at(-1)).toMatchObject({ outcome: "done", made: 0, skipped: 0, unkept: 1, unkept_citation_unknown: 1 });
      await due(r);
      expect(articlesLogs(r).at(-1)).toMatchObject({ outcome: "done", made: 1, unkept: 0 });
      expect(inner.asked).toHaveLength(2);
      const article = (await anaPage(r.pages))?.article ?? "";
      expect(article).toMatch(/Ana works at Acme\.\[\^n2\]/);
      expect(article).not.toContain("Lumen");
    });
  });

  it("judges the pages to retire in the pass's own read: one with a picture the person gave it costs no read, and a second pass reads the notes once", async () => {
    const pictured = new Set<string>();
    const { model } = scripted(goodArticle);
    await withRig(
      "articles-retire-read",
      model,
      async (rig) => {
        for (const each of ["Alpha", "Beta", "Gamma", "Delta"]) {
          const id = await keep(rig.notes, `${each} is nice.`, [{ name: each, kind: "org" }], { claim: "preference" });
          await rig.pages.write({ subject: { name: each, kind: "org" } }, `${each} is nice.[^n${id}]`, 0, { outside: false, by: "sylo" }, AT);
          pictured.add((await rig.pages.get({ address: `org/${each.toLowerCase()}` }))?.id ?? "");
        }
        await due(rig);
        const lists = vi.spyOn(rig.notes, "list");
        await due(rig);
        expect(lists).toHaveBeenCalledTimes(1);
        expect(await rig.pages.list({ limit: 10 })).toHaveLength(4);
      },
      { picked: async (page) => pictured.has(page) },
    );
  });

  it("stops retiring when a turn starts, and retires the rest with the next pass", async () => {
    const { model } = scripted(goodArticle);
    let turnStarts: (() => void) | undefined;
    await withRig(
      "articles-retire-busy",
      model,
      async (rig) => {
        for (const each of ["Alpha", "Beta"]) {
          const id = await keep(rig.notes, `${each} is nice.`, [{ name: each, kind: "org" }], { claim: "preference" });
          await rig.pages.write({ subject: { name: each, kind: "org" } }, `${each} is nice.[^n${id}]`, 0, { outside: false, by: "sylo" }, AT);
        }
        // the turn starts while the first page is retired: the second waits
        turnStarts = () => {
          rig.busy.on = true;
        };
        await due(rig);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "busy", retired: 1 });
        expect(await rig.pages.list({ limit: 10 })).toHaveLength(1);
        turnStarts = undefined;
        rig.busy.on = false;
        rig.clock.at += ARTICLE_QUIET_MS;
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "done", retired: 1 });
        expect(await rig.pages.list({ limit: 10 })).toHaveLength(0);
      },
      {
        picked: async () => {
          turnStarts?.();
          return false;
        },
      },
    );
  });

  it("reads nothing for a pass a change asked for when nothing changed since the last clean pass, hands that read to the pictures, and always reads for the upkeep", async () => {
    let stamp = 0;
    const handed: (StoresRead | undefined)[] = [];
    const { model, asked } = scripted(goodArticle);
    await withRig(
      "articles-unchanged",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        stamp += 1;
        // Writes Ana's page: the write moves the stamp, so this pass isn't clean, and the pictures read for themselves.
        await due(rig);
        expect(asked).toHaveLength(1);
        expect(handed).toEqual([undefined]);
        const lists = vi.spyOn(rig.notes, "list");
        // Reads and finds nothing to write: clean, and its read is the pictures' too.
        await due(rig);
        expect(lists).toHaveBeenCalledTimes(1);
        expect(handed.at(-1)?.pages).toHaveLength(1);
        // Nothing changed: nothing read.
        await due(rig);
        expect(lists).toHaveBeenCalledTimes(1);
        expect(handed).toHaveLength(2);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "unchanged", calls: 0 });
        // A note kept moves the stamp: read again, and written.
        await keep(rig.notes, "Rex is your pet and sleeps all day.", [REX]);
        stamp += 1;
        await due(rig);
        expect(lists).toHaveBeenCalledTimes(2);
        expect(asked).toHaveLength(2);
        await due(rig);
        await due(rig);
        expect(lists).toHaveBeenCalledTimes(3);
        // The daily upkeep reads whatever the stamp says.
        rig.clock.at += ARTICLE_UPKEEP_MS;
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        expect(lists).toHaveBeenCalledTimes(4);
        expect(asked).toHaveLength(2);
      },
      {
        stamp: () => String(stamp),
        tell: async () => {
          stamp += 1;
        },
        afterArticles: async (_endsAt, read) => {
          handed.push(read);
          return "done";
        },
      },
    );
  });
});

describe("the second writer, behind MEPEDIA_WRITER=2", () => {
  const outline = JSON.stringify({
    pronouns: Object.fromEntries([["Ana", "she"]]),
    definition: "Ana is the person's sister.",
    lead_points: ["family"],
    sections: [{ title: "Life", story: "work and moves", refs: ["n1", "n2", "n3"] }],
    omit: [],
  });
  const article = "Ana is the person's sister who works at Lumen.[^n1][^n2]\n\n## Life\n\nAna works at Lumen.[^n2] Ana moved to Porto.[^n3]";

  /** Which call of the second writer asked, from its instruction; the support call and the first writer's one call are told by what is left. */
  function stageOf(system: string): string {
    const stages = new Map([
      [EDITOR_INSTRUCTION, "outline"],
      [BOX_INSTRUCTION, "box"],
      [DRAFT_INSTRUCTION, "draft"],
      [REVISE_INSTRUCTION, "revise"],
      [CONSISTENCY_INSTRUCTION, "consistency"],
    ]);
    // the person's own page carries one more line after the instruction (the owner's lead)
    return stages.get(system) ?? [...stages].find(([instruction]) => system.startsWith(`${instruction}\n\n`))?.[1] ?? "other";
  }

  /** A model that tells the second writer's calls apart by their instructions. */
  function staged(): { model: LabelModel; stages: string[] } {
    const stages: string[] = [];
    const model: LabelModel = async ({ system }): Promise<LabelAnswer> => {
      const stage = stageOf(system);
      stages.push(stage);
      // the support call answers its own shape (a verdict for no sentence: one it gives no verdict for stays), as an unreadable answer is asked for again
      const texts: Record<string, string> = {
        outline,
        box: "",
        revise: `FAULTS\n- none\nARTICLE\n${article}`,
        support: '{"verdicts":[]}',
        consistency: '{"clashes":[]}',
      };
      return { text: texts[system === SUPPORT_INSTRUCTION ? "support" : stage] ?? article, costUsd: 0.001 };
    };
    return { model, stages };
  }

  it("writes a page with an outline, a draft and a revise pass when held says so", async () => {
    const { model, stages } = staged();
    await withRig(
      "articles-writer-two",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        // the support call reads every sentence against its notes, and keeps one it gives no verdict for
        // then the consistency call reads the finished page against itself
        expect(stages).toEqual(["outline", "box", "draft", "revise", "other", "consistency"]);
        expect((await anaPage(rig.pages))?.article).toContain("She moved to Porto.");
        expect(articlesLogs(rig).at(-1)).toMatchObject({ calls: 6, made: 1 });
      },
      { held: async () => ({ writer: 2 as const, pronoun: "she" }) },
    );
  });

  it("gives the writer of the person's own page the note that says whose Sylo it is and no other starter note, and sets the start date by code", async () => {
    const asked: string[] = [];
    const base = staged().model;
    const model: LabelModel = async (request) => {
      asked.push(`${request.system}\n${request.user}`);
      return base(request);
    };
    await withRig(
      "articles-writer-two-starter",
      model,
      async (rig) => {
        const started = await keep(rig.notes, "Jack started using Max on Oct 20, 2026.");
        await keep(rig.notes, "Jack is the main user of Max.");
        await keep(rig.notes, "Jack likes tea.");
        await keep(rig.notes, "Jack lives in Porto.");
        rig.storage.kv.put("mepedia.seed.made", { you: { started, role: started + 1 }, sylo: {}, guide: {}, pages: [] });
        await due(rig);
        expect(asked.length).toBeGreaterThan(0);
        // the note that says whose Sylo it is is read, for the lead; the start date is code's alone
        expect(asked.join("\n")).not.toMatch(/started using/u);
        expect(asked.join("\n")).toMatch(/main user of Max/u);
        expect(asked.join("\n")).toMatch(/likes tea/u);
      },
      { held: async () => ({ writer: 2 as const }), names: () => ({ person: "Jack", sylo: "Max" }) },
    );
  });

  describe("the person's own page, written with the person as a token", () => {
    const lead = "{user} is a tea drinker who lives in Porto, and the main user of [[concept/your-sylo|{sylo}]].[^n1][^n2]";
    // the first sentence is composed by code from the starter note that says whose Sylo the person uses (the model proposed no description)
    const tokens = "{user} is the main user of [[concept/your-sylo|{sylo}]].[^n1]";
    const words = "Nora is the main user of [[concept/your-sylo|Max]].[^n1]";
    const plan = JSON.stringify({ pronouns: {}, definition: "{user} likes tea.", lead_points: ["life"], sections: [], omit: [] });
    // a section of a page with no name held: the gate refuses another subject's name ("Max's main user") as the sentence's subject
    const They = "They like tea.[^n2] They live in Porto.[^n3] They have a sister.[^n4]";

    /** A model that writes the person's page with `text`, and keeps what the outline was asked. */
    function writing(text: string, section?: string): { model: LabelModel; asked: string[] } {
      const asked: string[] = [];
      const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
        asked.push(`${system}\n${user}`);
        const texts = new Map<string, string>([
          [EDITOR_INSTRUCTION, plan],
          [BOX_INSTRUCTION, ""],
          [REVISE_INSTRUCTION, `FAULTS\n- none\nARTICLE\n${text}`],
          [SUPPORT_INSTRUCTION, '{"verdicts":[]}'],
          [CONSISTENCY_INSTRUCTION, '{"clashes":[]}'],
          ...(section === undefined ? [] : ([[SECTION_INSTRUCTION, section]] as const)),
        ]);
        return { text: pick(texts, system, user) ?? text, costUsd: 0.001 };
      };
      return { model, asked };
    }

    /** What the store was handed for the person's own page. */
    function spyOnWrites(rig: Rig): { writers: PageWriter[]; articles: string[] } {
      const seen = { writers: [] as PageWriter[], articles: [] as string[] };
      const pages = rig.pages as unknown as { write: PageStore["write"] };
      const write = pages.write.bind(pages);
      pages.write = async (target, text, version, writer, at) => {
        seen.articles.push(text);
        seen.writers.push(writer);
        return write(target, text, version, writer, at);
      };
      return seen;
    }

    const keepFacts = async (rig: Rig) => {
      await seedRole(rig);
      await keep(rig.notes, "Nora likes tea.");
      await keep(rig.notes, "Nora lives in Porto.");
      await keep(rig.notes, "Nora has a sister.");
    };

    it("puts the start date in the person's box from the day the account began, the starter note carrying no day", async () => {
      const { model } = writing("Jack likes tea and lives in Porto.[^n3][^n4]");
      await withRig(
        "articles-writer-two-start-day",
        model,
        async (rig) => {
          const started = await keep(rig.notes, "Jack started using Max on Oct 20, 2026.");
          await keep(rig.notes, "Jack is the main user of Max.");
          await keep(rig.notes, "Jack likes tea.");
          await keep(rig.notes, "Jack lives in Porto.");
          rig.storage.kv.put("mepedia.seed.made", { you: { started, role: started + 1 }, sylo: {}, guide: {}, pages: [] });
          await due(rig);
          const written = (await rig.pages.get({ address: "person/you" }))?.article ?? "";
          expect(written).toContain(`[fact member_since]: <2026-10-20 [^n${started}]>`);
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ person: "Jack", sylo: "Max" }), startDay: async () => "2026-10-20" },
      );
    });

    it("in lab: the writer is told the person is {user}, the page is read with the name held, and the template is handed to the store", async () => {
      const { model, asked } = writing(lead);
      await withRig(
        "articles-you-token-lab",
        model,
        async (rig) => {
          const seen = spyOnWrites(rig);
          await keepFacts(rig);
          await due(rig);
          expect(asked.join("\n")).toContain('"person":"{user}"');
          expect(asked.join("\n")).not.toContain('"person":"Nora"');
          expect(seen.articles).toEqual([
            `${words}\n\n## Career\n\nNora lives in Porto.[^n3]\n\n## Personal life\n\nNora likes tea.[^n2] Nora has a sister.[^n4]`,
          ]);
          expect(seen.writers[0]?.template).toBe(
            `${tokens}\n\n## Career\n\n{user} lives in Porto.[^n3]\n\n## Personal life\n\n{user} likes tea.[^n2] {user} has a sister.[^n4]`,
          );
          expect((await rig.pages.get({ address: "person/you" }))?.article).toBe(
            `${words}\n\n## Career\n\nNora lives in Porto.[^n3]\n\n## Personal life\n\nNora likes tea.[^n2] Nora has a sister.[^n4]`,
          );
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ person: "Nora", sylo: "Max" }) },
      );
    });

    it("a traced account's own-page write hands one page-you record: the handed notes, the plan's units and left-out notes, the outcome and the version", async () => {
      const { model } = writing(lead, They);
      const records: PageTraceRecord[] = [];
      await withRig(
        "articles-you-trace",
        model,
        async (rig) => {
          await keepFacts(rig);
          await due(rig);
          expect(records).toHaveLength(1);
          const [record] = records;
          expect(record).toMatchObject({ work: "page-you", writer: 2, outcome: "written", named: true });
          const kept = record as OwnPageTrace;
          expect(kept.notes.map((note) => note.text)).toEqual(expect.arrayContaining(["{user} likes tea.", "{user} lives in Porto.", "{user} has a sister."]));
          const placed = (kept.plan?.units ?? []).flatMap((unit) => unit.refs);
          const left = (kept.plan?.left ?? []).map((each) => each.id);
          // every note the page was handed is either in a unit or left out with a reason, and the version is the stored page's
          for (const note of kept.notes.filter((each) => !kept.starters.includes(each.id))) {
            expect([...placed, ...left]).toContain(note.id);
          }
          expect(kept.calls?.length ?? 0).toBeGreaterThan(0);
          expect(kept.version).toBe((await rig.pages.get({ address: "person/you" }))?.version);
        },
        {
          held: async () => ({ writer: 2 as const }),
          names: () => ({ person: "Nora", sylo: "Max" }),
          pageTrace: (record: PageTraceRecord) => void records.push(record),
        },
      );
    });

    it("a pass that elects the page and does not write it hands one not_due record with its reason", async () => {
      const { model } = writing(lead, They);
      const records: PageTraceRecord[] = [];
      await withRig(
        "articles-you-trace-not-due",
        model,
        async (rig) => {
          await keepFacts(rig);
          await due(rig);
          expect(records.map((each) => each.outcome)).toEqual(["written"]);
          await keep(rig.notes, "Ana has a cat named Fig.", [ANA]);
          await due(rig);
          expect(records.map((each) => each.outcome)).toEqual(["written", "not_due"]);
          expect(records[1]).toMatchObject({ outcome: "not_due", why: expect.stringMatching(/^(quiet|settled)$/u) });
        },
        {
          held: async () => ({ writer: 2 as const }),
          names: () => ({ person: "Nora", sylo: "Max" }),
          pageTrace: (record: PageTraceRecord) => void records.push(record),
        },
      );
    });

    it("C4: the gate refusing the line that holds a fact stores no page that lacks it: the old version stands and the trace says own_untold", async () => {
      const { model } = writing(lead);
      const records: PageTraceRecord[] = [];
      await withRig(
        "articles-you-door",
        model,
        async (rig) => {
          await keepFacts(rig);
          await due(rig);
          const before = await rig.pages.get({ address: "person/you" });
          expect(before?.article).toContain("Porto");
          const pages = rig.pages as unknown as { write: PageStore["write"] };
          const write = pages.write.bind(pages);
          pages.write = async (target, text, version, writer, at) => {
            const line = text.split("\n").findIndex((each) => each.includes("Porto"));
            if (line >= 0) {
              throw new PageRefused("foreign_subject", { line: line + 1 });
            }
            return write(target, text, version, writer, at);
          };
          await keep(rig.notes, "Nora has a dog named Pip.");
          await due(rig);
          const after = await rig.pages.get({ address: "person/you" });
          expect(after?.version).toBe(before?.version);
          expect(after?.article).toBe(before?.article);
          expect(records.at(-1)).toMatchObject({ outcome: "own_untold" });
          expect(articlesLogs(rig).at(-1)).toMatchObject({ own_untold_refused: 1 });
        },
        {
          held: async () => ({ writer: 2 as const }),
          names: () => ({ person: "Nora", sylo: "Max" }),
          pageTrace: (record: PageTraceRecord) => void records.push(record),
        },
      );
    });

    it("in lab: the writer reads the notes in the token form, and a rename after the write leaves no old name", async () => {
      const asked: string[] = [];
      // a writer that copies what it reads: the lead is the first fact's words as it was given them
      const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
        asked.push(user);
        const copied = ["{user} likes tea.", "Nora likes tea."].find((fact) => user.includes(fact)) ?? "none";
        const texts = new Map<string, string>([
          [EDITOR_INSTRUCTION, plan],
          [BOX_INSTRUCTION, ""],
          [REVISE_INSTRUCTION, `FAULTS\n- none\nARTICLE\n{user} is a nurse.[^n1]\n\n## Career\n\n${copied}[^n2]`],
          [SUPPORT_INSTRUCTION, '{"verdicts":[]}'],
          [CONSISTENCY_INSTRUCTION, '{"clashes":[]}'],
        ]);
        return { text: pick(texts, system, user) ?? `{user} is a nurse.[^n1]\n\n## Career\n\n${copied}[^n2]`, costUsd: 0.001 };
      };
      await withRig(
        "articles-you-token-notes",
        model,
        async (rig) => {
          const seen = spyOnWrites(rig);
          await keepFacts(rig);
          await due(rig);
          const input = asked.join("\n");
          expect(input).toContain("{user} likes tea.");
          expect(input).not.toContain("Nora likes tea");
          // the store is handed the template, which a copying writer made without the name: read after a rename it holds none of the old one
          expect(seen.articles[0]).toContain("Nora likes tea");
          const template = seen.writers[0]?.template ?? "";
          const renamed = expandNames(template, { person: "Rowan", sylo: "Max" });
          expect(renamed).toContain("Rowan likes tea");
          expect(renamed).not.toContain("Nora");
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ person: "Nora", sylo: "Max" }) },
      );
    });

    it("with no name held, rewrites the person's page once as well: the base goes, the mark is 3, and a second call does nothing", async () => {
      const { model } = writing(lead, They);
      await withRig(
        "articles-you-once-unnamed",
        model,
        async (rig) => {
          await seedRole(rig, "The person is the main user of Max.");
          await keep(rig.notes, "The person likes tea.");
          await keep(rig.notes, "The person lives in Porto.");
          await keep(rig.notes, "The person has a sister.");
          await due(rig);
          const you = await rig.pages.get({ address: "person/you" });
          const settled = () => rig.storage.sql.exec("SELECT page FROM page_article_bases WHERE page = ?", you?.id ?? "").toArray().length;
          expect(settled()).toBe(1);
          forgetMigration(rig);
          await rig.desk.rewriteYouOnce();
          expect(settled()).toBe(0);
          expect(rig.storage.kv.get("articles.you.tokens")).toBe(3);
          await due(rig);
          expect(settled()).toBe(1);
          await rig.desk.rewriteYouOnce();
          expect(settled()).toBe(1);
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ sylo: "Max" }) },
      );
    });

    it("a locked store leaves the rewrite unmarked and logged, and the next wake does it", async () => {
      const { model } = writing(lead, They);
      await withRig(
        "articles-you-locked",
        model,
        async (rig) => {
          await seedRole(rig, "The person is the main user of Max.");
          await keep(rig.notes, "The person likes tea.");
          await keep(rig.notes, "The person lives in Porto.");
          await keep(rig.notes, "The person has a sister.");
          await due(rig);
          const you = await rig.pages.get({ address: "person/you" });
          const settled = () => rig.storage.sql.exec("SELECT page FROM page_article_bases WHERE page = ?", you?.id ?? "").toArray().length;
          const outcomes = () =>
            rig.logs
              .map((line) => JSON.parse(line) as Record<string, unknown>)
              .filter((line) => line.event === "pages.you_rewrite")
              .map((line) => line.outcome);
          forgetMigration(rig);
          rig.lock.on = true;
          await rig.desk.rewriteYouOnce();
          expect(rig.storage.kv.get("articles.you.tokens")).toBeUndefined();
          expect(settled()).toBe(1);
          expect(outcomes()).toEqual(["locked"]);
          rig.lock.on = false;
          await rig.desk.rewriteYouOnce();
          expect(settled()).toBe(0);
          expect(rig.storage.kv.get("articles.you.tokens")).toBe(3);
          await rig.desk.rewriteYouOnce();
          expect(outcomes()).toEqual(["locked", "rewritten", "marked"]);
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ sylo: "Max" }) },
      );
    });

    it("with no name held, the page is written as the Sylo's main user, never as 'the person' or with a token that reads so", async () => {
      const { model, asked } = writing(lead);
      await withRig(
        "articles-you-unnamed-template",
        model,
        async (rig) => {
          await keep(rig.notes, "The person likes tea.");
          await keep(rig.notes, "The person lives in Porto.");
          await keep(rig.notes, "The person has a sister.");
          await due(rig);
          const seen = asked.join("\n");
          expect(seen).toContain('"person":"Max\'s main user"');
          expect(seen).not.toContain('"person":"{user}"');
          expect(seen).not.toContain("The person likes tea");
          expect(seen).toContain("Max's main user likes tea");
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ person: undefined, sylo: "Max" }) },
      );
    });

    it("keeps a name the model wrote in words as written, guessing nothing: only the token it wrote is one", async () => {
      const { model } = writing(
        "Nora is a nurse.[^n1]\n\n## Career\n\nNora likes tea.[^n2]",
        "Nora likes tea.[^n2] Nora lives in Porto.[^n3] Nora has a sister.[^n4]",
      );
      await withRig(
        "articles-you-literal",
        model,
        async (rig) => {
          const seen = spyOnWrites(rig);
          await keepFacts(rig);
          await due(rig);
          expect(seen.articles).toEqual([
            `${words}\n\n## Career\n\nNora lives in Porto.[^n3]\n\n## Personal life\n\nNora likes tea.[^n2] Nora has a sister.[^n4]`,
          ]);
          // the first sentence is composed with the token; the name the model wrote in words is no token, so the template keeps it as written
          expect(seen.writers[0]?.template).toBe(
            `${tokens}\n\n## Career\n\nNora lives in Porto.[^n3]\n\n## Personal life\n\nNora likes tea.[^n2] Nora has a sister.[^n4]`,
          );
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ person: "Nora", sylo: "Max" }) },
      );
    });

    it("marks the person's page to be written again once", async () => {
      const { model } = writing(lead);
      await withRig(
        "articles-you-once",
        model,
        async (rig) => {
          await keepFacts(rig);
          await due(rig);
          const you = await rig.pages.get({ address: "person/you" });
          const settled = () => rig.storage.sql.exec("SELECT page FROM page_article_bases WHERE page = ?", you?.id ?? "").toArray().length;
          expect(settled()).toBe(1);
          forgetMigration(rig);
          await rig.desk.rewriteYouOnce();
          expect(settled()).toBe(0);
          // written again, the mark is not asked for again
          await due(rig);
          expect(settled()).toBe(1);
          await rig.desk.rewriteYouOnce();
          expect(settled()).toBe(1);
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ person: "Nora", sylo: "Max" }) },
      );
    });
  });

  describe("the person's own page while only the seed has written it", () => {
    const lead = "{user} is a tea drinker who lives in Porto, and the main user of [[concept/your-sylo|{sylo}]].[^n1][^n2]";
    const plan = JSON.stringify({ pronouns: {}, definition: "{user} likes tea.", lead_points: ["life"], sections: [], omit: [] });
    const writing = (asked: string[]): LabelModel => {
      return async ({ system, user }): Promise<LabelAnswer> => {
        asked.push(`${system}\n${user}`);
        const texts = new Map<string, string>([
          [EDITOR_INSTRUCTION, plan],
          [BOX_INSTRUCTION, ""],
          [REVISE_INSTRUCTION, `FAULTS\n- none\nARTICLE\n${lead}`],
          [SUPPORT_INSTRUCTION, '{"verdicts":[]}'],
          [CONSISTENCY_INSTRUCTION, '{"clashes":[]}'],
        ]);
        return { text: pick(texts, system, user) ?? lead, costUsd: 0.001 };
      };
    };
    const batch = {
      held: async () => ({ writer: 2 as const }),
      names: () => ({ person: "Nora", sylo: "Max" }),
      nightly: () => true,
      zone: () => "UTC",
    };

    it("rewrites the page within minutes, not at the night, and marks it 3 so a page marked 1 or 2 is written once more", async () => {
      await withRig(
        "articles-you-prompt",
        writing([]),
        async (rig) => {
          await seedRole(rig);
          await keep(rig.notes, "Nora likes tea.");
          await keep(rig.notes, "Nora lives in Porto.");
          await due(rig);
          rig.storage.kv.put("articles.hadPages", true);
          // marked once by an earlier version: written once more, and marked 3
          rig.storage.kv.put("articles.you.tokens", 2);
          rig.storage.kv.delete("articles.due");
          await rig.desk.rewriteYouOnce();
          const at = (rig.storage.kv.get("articles.due") as { at: number }).at;
          expect(at).toBeLessThanOrEqual(rig.clock.at + ARTICLE_QUIET_MS);
          expect(at).toBeLessThan(nextNight(rig.clock.at, "UTC"));
          expect(rig.storage.kv.get("articles.you.tokens")).toBe(3);
          // a second call does nothing
          rig.storage.kv.delete("articles.due");
          await rig.desk.rewriteYouOnce();
          expect(rig.storage.kv.get("articles.due")).toBeUndefined();
        },
        batch,
      );
    });

    it("marks the page again when the lead rules move on, once for each version of them, and asks for a pass within minutes", async () => {
      await withRig(
        "articles-you-lead-rules",
        writing([]),
        async (rig) => {
          await seedRole(rig);
          await keep(rig.notes, "Nora likes tea.");
          await keep(rig.notes, "Nora lives in Porto.");
          await due(rig);
          rig.storage.kv.put("articles.hadPages", true);
          const you = await rig.pages.get({ address: "person/you" });
          const settled = () => rig.storage.sql.exec("SELECT page FROM page_article_bases WHERE page = ?", you?.id ?? "").toArray().length;
          // written under the old rules: the token migration is done, the rules mark is the one before
          rig.storage.kv.put("articles.you.tokens", 3);
          rig.storage.kv.put("articles.you.lead_rules", LEAD_RULES - 1);
          rig.storage.kv.delete("articles.due");
          await rig.desk.rewriteYouOnce();
          expect(settled()).toBe(0);
          expect(rig.storage.kv.get("articles.you.lead_rules")).toBe(LEAD_RULES);
          expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBeLessThan(nextNight(rig.clock.at, "UTC"));
          // a second call does nothing
          rig.storage.kv.delete("articles.due");
          await rig.desk.rewriteYouOnce();
          expect(rig.storage.kv.get("articles.due")).toBeUndefined();
        },
        batch,
      );
    });

    it("keeps the composed first sentence and the placed sections through the edge's links and the gate", async () => {
      const written =
        "Alex Rivera is the main user of Max, a Canadian-born nurse.[^n1][^n2]\n\n## Career\n\nAlex Rivera studied nursing in Montreal.[^n4] Alex Rivera lives with a partner, Sam.[^n3]";
      const texts = new Map<string, string>([
        [EDITOR_INSTRUCTION, plan],
        [BOX_INSTRUCTION, ""],
        [REVISE_INSTRUCTION, `FAULTS\n- none\nARTICLE\n${written}`],
        [DRAFT_INSTRUCTION, written],
        [SUPPORT_INSTRUCTION, '{"verdicts":[]}'],
        [CONSISTENCY_INSTRUCTION, '{"clashes":[]}'],
        [DESCRIBE_INSTRUCTION, JSON.stringify({ description: "a Canadian-born pediatric nurse at a children's hospital in Toronto", refs: ["n2"] })],
      ]);
      const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => ({ text: pick(texts, system, user) ?? written, costUsd: 0.001 });
      await withRig(
        "articles-you-composed-lead",
        model,
        async (rig) => {
          await seedRole(rig, "Alex Rivera is the main user of Max.");
          await keep(rig.notes, "Alex Rivera is a Canadian-born pediatric nurse at a children's hospital in Toronto.");
          await keep(rig.notes, "Alex Rivera lives with a partner, Sam.");
          await keep(rig.notes, "Alex Rivera studied nursing in Montreal.");
          await due(rig);
          const stored = (await rig.pages.get({ address: "person/you" }))?.article ?? "";
          expect(stored.split("\n\n")[0]).toBe(
            "Alex Rivera is a Canadian-born pediatric nurse at a children's hospital in Toronto, and the main user of [[concept/your-sylo|Max]].[^n1][^n2]",
          );
          expect(stored).toMatch(/## Personal life\n\nAlex Rivera lives with a partner, Sam\.\[\^n3\]/u);
          expect(stored).toMatch(/## Career\n\nAlex Rivera studied nursing in Montreal\.\[\^n4\]/u);
          expect(stored).not.toMatch(/the person/iu);
        },
        { held: async () => ({ writer: 2 as const }), names: () => ({ person: "Alex Rivera", sylo: "Max" }) },
      );
    });

    it("calls no writer for a person whose only notes are the starters: the seed's article stands", async () => {
      const asked: string[] = [];
      await withRig(
        "articles-you-zero-data",
        writing(asked),
        async (rig) => {
          const started = await keep(rig.notes, "Nora started using Max on Oct 20, 2026.");
          await keep(rig.notes, "Nora is the main user of Max.");
          rig.storage.kv.put("mepedia.seed.made", { you: { started, role: started + 1 }, sylo: {}, guide: {}, pages: [] });
          await due(rig);
          expect(asked.filter((each) => each.includes("<notes>"))).toEqual([]);
        },
        batch,
      );
    });

    it("writes a seed-only page from three new facts in the next quiet pass, with only the starter note that says whose Sylo it is in what the writer reads", async () => {
      const asked: string[] = [];
      await withRig(
        "articles-you-seed-only",
        writing(asked),
        async (rig) => {
          const started = await keep(rig.notes, "Nora started using Max on Oct 20, 2026.");
          await keep(rig.notes, "Nora is the main user of Max.");
          rig.storage.kv.put("mepedia.seed.made", { you: { started, role: started + 1 }, sylo: {}, guide: {}, pages: [] });
          await keep(rig.notes, "Nora likes tea.");
          await keep(rig.notes, "Nora lives in Porto.");
          await due(rig);
          const you = await rig.pages.get({ address: "person/you" });
          rig.storage.kv.put("articles.hadPages", true);
          rig.storage.kv.put("articles.seeded", [you?.id]);
          rig.storage.kv.put("articles.you.id", you?.id);
          asked.length = 0;
          await keep(rig.notes, "Nora has a dog named Pip.");
          await keep(rig.notes, "Nora has a cat named Fig.");
          await keep(rig.notes, "Nora plays the cello.");
          rig.wakes.length = 0;
          rig.desk.soon();
          expect(rig.wakes.at(-1)).toBe(rig.clock.at + ARTICLE_QUIET_MS);
          // once a pass has written it the page is the person's, and a later change waits for the night
          rig.clock.at += ARTICLE_QUIET_MS;
          await rig.desk.alarm(rig.clock.at + 13 * 60_000);
          const input = asked.join("\n");
          expect(input).toMatch(/cello/u);
          expect(input).not.toMatch(/started using/u);
          expect(input).toMatch(/main user of Max/u);
          rig.wakes.length = 0;
          await keep(rig.notes, "Nora has a bike.");
          rig.desk.soon();
          expect(rig.wakes.at(-1)).toBe(nextNight(rig.clock.at, "UTC"));
        },
        batch,
      );
    });

    describe("a new fact about the person brings their page back within minutes", () => {
      const early = { ...batch, connected: () => true };

      /** A rig whose person page and Ana's were written by a pass, with the night's batch on. */
      async function written(rig: Rig, asked: string[]): Promise<void> {
        await seedRole(rig);
        await keep(rig.notes, "Nora likes tea.");
        await keep(rig.notes, "Nora lives in Porto.");
        await anaWithThree(rig.notes);
        await due(rig);
        rig.storage.kv.put("articles.hadPages", true);
        asked.length = 0;
      }

      it("queues a pass within the quiet window that elects only the person's page; another dirty page keeps its night", async () => {
        const asked: string[] = [];
        await withRig(
          "articles-you-early",
          writing(asked),
          async (rig) => {
            await written(rig, asked);
            await keep(rig.notes, "Nora has a dog named Pip.");
            await keep(rig.notes, "Ana has a cat named Fig.", [ANA]);
            rig.desk.soon("you");
            expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBe(rig.clock.at + ARTICLE_QUIET_MS);
            rig.clock.at += ARTICLE_QUIET_MS;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            const input = asked.join("\n");
            expect(input).toContain("Pip");
            expect(input).not.toContain("Fig");
            expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBe(nextNight(rig.clock.at, "UTC"));
          },
          early,
        );
      });

      it("a night's pass a turn cut short goes on as a full pass, though a fact about the person came meanwhile", async () => {
        const asked: string[] = [];
        const turn: { on: boolean; asks: number } = { on: false, asks: 0 };
        await withRig(
          "articles-you-early-cut-short",
          writing(asked),
          async (rig) => {
            await written(rig, asked);
            await keep(rig.notes, "Ana has a cat named Fig.", [ANA]);
            rig.desk.soon();
            rig.clock.at = nextNight(rig.clock.at, "UTC");
            // the person writes as the pass starts: it reaches no page, and a fact about them is kept in that turn
            turn.on = true;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "busy", early: false, written: 0 });
            expect(asked.join("\n")).not.toContain("Fig");
            await keep(rig.notes, "Nora has a dog named Pip.");
            rig.desk.soon("you");
            expect(rig.storage.kv.get("articles.you.early")).toBe(true);
            // still working when the pass comes due again: said in the log, as the rest of a full pass
            rig.clock.at += ARTICLE_QUIET_MS;
            turn.asks = -1;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(heldLogs(rig).at(-1)).toMatchObject({ why: "busy", full_owed: true });
            turn.on = false;
            rig.clock.at += ARTICLE_QUIET_MS;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            // the rest of the night is written now, the person's page with it, and not sent to the next night
            expect(asked.join("\n")).toContain("Fig");
            expect(asked.join("\n")).toContain("Pip");
            expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "done", early: false, dirty: 2 });
            expect(rig.storage.kv.get("articles.full")).toBeUndefined();
            // and with nothing owed, the next fact about them brings the early pass as before
            asked.length = 0;
            await keep(rig.notes, "Nora has a bike.");
            await keep(rig.notes, "Ana has a boat.", [ANA]);
            rig.desk.soon("you");
            rig.clock.at += ARTICLE_QUIET_MS;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(articlesLogs(rig).at(-1)).toMatchObject({ early: true });
            expect(asked.join("\n")).not.toContain("boat");
          },
          // not busy when the alarm asks, busy from the pass's first look on (or at once, when `asks` starts below zero)
          { ...early, busy: () => turn.on && (turn.asks < 0 || turn.asks++ > 0) },
        );
      });

      it("the rest of a full pass runs though the session that marked the early pass has gone", async () => {
        const asked: string[] = [];
        const turn: { on: boolean; asks: number } = { on: false, asks: 0 };
        let session = true;
        await withRig(
          "articles-you-early-cut-short-away",
          writing(asked),
          async (rig) => {
            await written(rig, asked);
            await keep(rig.notes, "Ana has a cat named Fig.", [ANA]);
            rig.desk.soon();
            rig.clock.at = nextNight(rig.clock.at, "UTC");
            turn.on = true;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "busy" });
            await keep(rig.notes, "Nora has a dog named Pip.");
            rig.desk.soon("you");
            turn.on = false;
            session = false;
            rig.clock.at += ARTICLE_QUIET_MS;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(asked.join("\n")).toContain("Fig");
            expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "done", early: false });
          },
          { ...batch, connected: () => session, busy: () => turn.on && turn.asks++ > 0 },
        );
      });

      it("C5: one new fact about the person makes the page due though it is 1 of 12 cited, and a second pass with nothing new leaves it", async () => {
        const asked: string[] = [];
        await withRig(
          "articles-you-due",
          writing(asked),
          async (rig) => {
            await seedRole(rig);
            for (const fact of [
              "Nora plays the oboe.",
              "Nora lives in Porto.",
              "Nora has a sister.",
              "Nora bakes rye bread.",
              "Nora swims at dawn.",
              "Nora collects stamps.",
              "Nora speaks Galician.",
              "Nora repairs bicycles.",
              "Nora grows tomatoes.",
              "Nora reads poetry.",
              "Nora drinks green tea.",
              "Nora walks a greyhound.",
            ]) {
              await keep(rig.notes, fact);
            }
            await due(rig);
            rig.storage.kv.put("articles.hadPages", true);
            asked.length = 0;
            await keep(rig.notes, "Nora rides a unicycle.");
            rig.desk.soon("you");
            rig.clock.at += ARTICLE_QUIET_MS;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(asked.join("\n")).toContain("unicycle");
            expect((await rig.pages.get({ address: "person/you" }))?.article).toContain("unicycle");
            asked.length = 0;
            rig.desk.soon("you");
            rig.clock.at += ARTICLE_QUIET_MS;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(asked).toHaveLength(0);
          },
          early,
        );
      });

      it("an early pass refused for want of a session leaves the page pending, the next connection asks again, and no pass runs with no session", async () => {
        const asked: string[] = [];
        let session = false;
        await withRig(
          "articles-you-pending",
          writing(asked),
          async (rig) => {
            await written(rig, asked);
            await keep(rig.notes, "Nora has a dog named Pip.");
            rig.desk.soon("you");
            expect(rig.storage.kv.get("articles.you.pending")).toBe(true);
            rig.storage.kv.delete("articles.due");
            rig.desk.sessionCame();
            expect(rig.storage.kv.get("articles.due")).toBeUndefined();
            expect(asked).toHaveLength(0);
            session = true;
            rig.desk.sessionCame();
            expect(rig.storage.kv.get("articles.you.pending")).toBeUndefined();
            expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBe(rig.clock.at + ARTICLE_QUIET_MS);
            rig.clock.at += ARTICLE_QUIET_MS;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(asked.join("\n")).toContain("Pip");
          },
          { ...batch, connected: () => session },
        );
      });

      it("has no count of its own: the ninth and later in a day come within minutes too, and no day of calls is kept beside the account's", async () => {
        const asked: string[] = [];
        await withRig(
          "articles-you-early-open",
          writing(asked),
          async (rig) => {
            await written(rig, asked);
            for (let n = 1; n <= 12; n++) {
              await keep(rig.notes, `Nora has a pet number ${n}.`);
              rig.desk.soon("you");
              expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBe(rig.clock.at + ARTICLE_QUIET_MS);
              asked.length = 0;
              rig.clock.at += ARTICLE_QUIET_MS;
              await rig.desk.alarm(rig.clock.at + 13 * 60_000);
              expect(asked.join("\n")).toContain(`pet number ${n}.`);
            }
            expect((await rig.pages.get({ address: "person/you" }))?.article).toContain("pet number 12");
            expect(rig.storage.kv.get("articles.you.early.day")).toBeUndefined();
            expect(rig.storage.kv.get("articles.day")).toBeUndefined();
          },
          early,
        );
      });

      it("with no session connected the first waits for the night, and a window opened with one that closes before the pass runs no pass", async () => {
        const asked: string[] = [];
        let session = false;
        await withRig(
          "articles-you-early-session",
          writing(asked),
          async (rig) => {
            await written(rig, asked);
            await keep(rig.notes, "Nora has a dog named Pip.");
            rig.desk.soon("you");
            expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBe(nextNight(rig.clock.at, "UTC"));
            rig.storage.kv.delete("articles.due");
            session = true;
            rig.desk.soon("you");
            expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBe(rig.clock.at + ARTICLE_QUIET_MS);
            session = false;
            rig.clock.at += ARTICLE_QUIET_MS;
            await rig.desk.alarm(rig.clock.at + 13 * 60_000);
            expect(asked).toHaveLength(0);
            expect((rig.storage.kv.get("articles.due") as { at: number }).at).toBe(nextNight(rig.clock.at, "UTC"));
          },
          { ...batch, connected: () => session },
        );
      });
    });
  });

  describe("the person's own words around the facts", () => {
    /** A model that writes each page as a lead citing every note it was given, and keeps what each draft was asked. */
    function citing(): { model: LabelModel; drafts: string[] } {
      const drafts: string[] = [];
      const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
        const refs = [...new Set([...user.matchAll(/"ref":"(n\d+)"/gu)].map((each) => each[1] ?? ""))];
        const lead = `${subjectNameOf(user)} is a subject that the person knows well.${refs.map((ref) => `[^${ref}]`).join("")}`;
        const plan = {
          pronouns: {},
          definition: "The subject is known to the person.",
          lead_points: ["life"],
          sections: [{ title: "Life", story: "life", refs }],
          omit: [],
        };
        const texts = new Map<string, string>([
          [EDITOR_INSTRUCTION, JSON.stringify(plan)],
          [BOX_INSTRUCTION, ""],
          [REVISE_INSTRUCTION, `FAULTS\n- none\nARTICLE\n${lead}`],
          [SUPPORT_INSTRUCTION, '{"verdicts":[]}'],
        ]);
        if (system === DRAFT_INSTRUCTION) {
          drafts.push(user);
        }
        return { text: pick(texts, system, user) ?? lead, costUsd: 0.001 };
      };
      return { model, drafts };
    }

    it("reads them for the pages a pass writes and for no other, and hands them to the writer beside the facts", async () => {
      const { model, drafts } = citing();
      const reads: { readonly notes: number[]; readonly all: number }[] = [];
      await withRig(
        "articles-passages-desk",
        model,
        async (rig) => {
          const said = (text: string, about: NoteSubject) => keep(rig.notes, text, [about], { quote: text.slice(0, 12) });
          const ana = [await said("Ana is your sister.", ANA), await said("Ana works at Lumen.", ANA), await said("Ana moved to Porto.", ANA)];
          const rex = [await said("Rex is your dog.", REX), await said("Rex likes the beach.", REX), await said("Rex is nine years old.", REX)];
          await due(rig);
          // both pages are written: one read for each, of its own notes, with every note kept to say what still stands
          expect(reads.map((read) => [...read.notes].sort((one, other) => one - other))).toEqual(expect.arrayContaining([ana, rex]));
          expect(reads).toHaveLength(2);
          expect(reads.every((read) => read.all === 6)).toBe(true);
          expect(drafts).toHaveLength(2);
          for (const draft of drafts) {
            expect(draft).toContain('"passage":"Words around fact ');
          }
          // a change to Ana's alone writes her page alone, and reads the words around her facts alone
          reads.length = 0;
          drafts.length = 0;
          await rig.notes.edit(ana[1] as number, 1, { text: "Ana works at Lumen in Porto." }, rig.clock.at, "you");
          await due(rig);
          expect(reads).toHaveLength(1);
          expect([...(reads[0]?.notes ?? [])].sort((one, other) => one - other)).toEqual(ana);
          expect(drafts).toHaveLength(1);
          // and a pass with nothing to write reads nothing
          reads.length = 0;
          await due(rig);
          expect(reads).toEqual([]);
        },
        {
          held: async () => ({ writer: 2 as const }),
          passages: async (notes, all) => {
            reads.push({ notes: notes.map((each) => each.id), all: all.length });
            return new Map(notes.map((each) => [each.id, `Words around fact ${each.id}.`]));
          },
        },
      );
    });
  });

  it("writes the page on the writer's model when one is configured, the turn's model making no call, the support call still the checker's", async () => {
    const turn = staged();
    const writer = staged();
    const checker = staged();
    await withRig(
      "articles-writer-model",
      turn.model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(turn.stages).toEqual([]);
        expect(writer.stages).toEqual(["outline", "box", "draft", "revise"]);
        expect(checker.stages).toEqual(["other", "consistency"]);
        expect((await anaPage(rig.pages))?.article).toContain("She moved to Porto.");
      },
      { held: async () => ({ writer: 2 as const, pronoun: "she" }), writerModel: () => writer.model, checkModel: () => checker.model },
    );
  });

  it("writes the rest of the page on the turn's model when the writer's own model fails, from that call on", async () => {
    const turn = staged();
    let asked = 0;
    const failing: LabelModel = async (): Promise<LabelAnswer> => {
      asked += 1;
      throw new Error("no endpoint with zero data retention");
    };
    await withRig(
      "articles-writer-model-fails",
      turn.model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(asked).toBe(1);
        expect(turn.stages).toEqual(["outline", "box", "draft", "revise", "other", "consistency"]);
        expect((await anaPage(rig.pages))?.article).toContain("She moved to Porto.");
      },
      { held: async () => ({ writer: 2 as const, pronoun: "she" }), writerModel: () => failing },
    );
  });

  it("sends the support call to the checker's model when one is configured, and the other calls to the writer's", async () => {
    const writer = staged();
    const checker = staged();
    await withRig(
      "articles-writer-checker",
      writer.model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(writer.stages).toEqual(["outline", "box", "draft", "revise"]);
        expect(checker.stages).toEqual(["other", "consistency"]);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ calls: 6, made: 1 });
      },
      { held: async () => ({ writer: 2 as const, pronoun: "she" }), checkModel: () => checker.model },
    );
  });

  it("answers the support call on the writer's model when the checker's call fails, keeping the writer's calls and the page", async () => {
    const writer = staged();
    const failing: LabelModel = async (): Promise<LabelAnswer> => {
      throw new Error("no endpoint with zero data retention");
    };
    await withRig(
      "articles-writer-checker-fails",
      writer.model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        // the outline, draft and revise calls stand, and the support and consistency calls are asked of the writer's model
        expect(writer.stages).toEqual(["outline", "box", "draft", "revise", "other", "consistency"]);
        expect((await anaPage(rig.pages))?.article).toContain("She moved to Porto.");
        expect(articlesLogs(rig).at(-1)).toMatchObject({ calls: 7, made: 1, failed_calls: 1 });
      },
      { held: async () => ({ writer: 2 as const, pronoun: "she" }), checkModel: () => failing },
    );
  });

  it("does not send the support call to a checker that has failed again for the rest of the page", async () => {
    const writer = staged();
    let asked = 0;
    const failing: LabelModel = async (): Promise<LabelAnswer> => {
      asked += 1;
      return { costUsd: 0 };
    };
    await withRig(
      "articles-writer-checker-fails-once",
      writer.model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(asked).toBe(1);
        expect((await anaPage(rig.pages))?.article).toBeDefined();
      },
      { held: async () => ({ writer: 2 as const, pronoun: "she" }), checkModel: () => failing },
    );
  });

  it("finds a page it wrote with the second writer clean: it is not written again at the next passes while its notes stand", async () => {
    const { model, stages } = staged();
    await withRig(
      "articles-writer-two-clean",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        const calls = stages.length;
        await due(rig);
        await due(rig);
        expect(stages).toHaveLength(calls);
        expect(articlesLogs(rig).slice(-2)).toMatchObject([{ dirty: 0 }, { dirty: 0 }]);
      },
      { held: async () => ({ writer: 2 as const, pronoun: "she" }) },
    );
  });

  it("writes it with the one call when held does not say so", async () => {
    const { model, stages } = staged();
    await withRig("articles-writer-one", model, async (rig) => {
      await anaWithThree(rig.notes);
      await due(rig);
      expect([...new Set(stages)]).toEqual(["other"]);
    });
  });
});

describe("the nightly update and the rebuild, behind MEPEDIA_WRITER=2", () => {
  const outline = JSON.stringify({
    pronouns: Object.fromEntries([["Ana", "she"]]),
    definition: "Ana is the person's sister.",
    lead_points: ["family"],
    sections: [],
    omit: [],
  });
  /** A model for the second writer, the filing step and its second look; `filed` is the refs the first look files on Ana. */
  function nightly(
    filed: readonly string[] = [],
    // a page is about 8 calls here (the consistency call among them): at 0.0008 a call, 120 pages stay within a rebuild's dollar
    cost = 0.0008,
    also: readonly string[] = [],
  ): { model: LabelModel; calls: { writer: number; filing: number; looked: number; spent: number } } {
    const calls = { writer: 0, filing: 0, looked: 0, spent: 0 };
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one scripted answer for each instruction the nightly pass sends
    const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
      calls.spent += cost;
      if (system === REFILE_INSTRUCTION) {
        calls.filing += 1;
        return { text: JSON.stringify({ filed: filed.map((ref) => ({ ref, subjects: ["Ana"] })), also, new: [] }), costUsd: cost };
      }
      if (system === REFILE_CHECK_INSTRUCTION) {
        calls.looked += 1;
        const items = (user.match(/"i":(\d+)/gu) ?? []).map((each) => Number(each.slice(4)));
        return { text: JSON.stringify({ r: items.map((i) => ({ i, label: "right" })) }), costUsd: cost };
      }
      calls.writer += 1;
      if (system === CONSISTENCY_INSTRUCTION) {
        return { text: '{"clashes":[]}', costUsd: cost };
      }
      const ids = [...user.matchAll(/"ref":"(n\d+)"/gu)].map((each) => each[1] ?? "");
      const cited = ids.map((id) => `[^${id}]`).join("");
      const article = `${subjectNameOf(user)} is the person's sister.${cited}`;
      if (system === EDITOR_INSTRUCTION) {
        return { text: outline, costUsd: cost };
      }
      if (system === REVISE_INSTRUCTION) {
        return { text: `FAULTS\n- none\nARTICLE\n${article}`, costUsd: cost };
      }
      return { text: article, costUsd: cost };
    };
    return { model, calls };
  }
  const batch = { nightly: () => true, zone: () => "UTC", held: async () => ({ writer: 2 as const }) };
  const named = { ...batch, names: () => ({ person: "Mira" }) };

  /** Runs the pass that comes due at the next night, as the alarm does. */
  async function night(rig: Rig): Promise<void> {
    rig.clock.at = nextNight(rig.clock.at, "UTC");
    await rig.desk.alarm(rig.clock.at + 13 * 60_000);
  }

  it("keeps a page that is not the person's own where the account's start day is known: the start-date row is their own page's alone", async () => {
    const { model } = nightly();
    await withRig(
      "night-start-day-other-page",
      model,
      async (rig) => {
        const started = await keep(rig.notes, "Mira started using Max on Dec 3, 2026.");
        const role = await keep(rig.notes, "Mira is the main user of Max.");
        rig.storage.kv.put("mepedia.seed.made", { you: { started, role }, sylo: {}, guide: {}, pages: [] });
        await anaWithThree(rig.notes);
        rig.desk.soon();
        rig.clock.at += ARTICLE_QUIET_MS;
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        // the row cites the person's starter note, which the gate lets no other page cite: with it, Ana's article was drafted and never kept
        const ana = await anaPage(rig.pages);
        expect(ana).toBeDefined();
        expect(ana?.article).not.toContain("member_since");
        expect(ana?.article).not.toContain(`[^n${started}]`);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ outcome: "done", made: 1, unkept: 0 });
      },
      { ...named, startDay: async () => "2026-12-03" },
    );
  });

  it("waits for the night to write a change once the person has pages, and writes the first pages and an import's within minutes", async () => {
    const { model } = nightly();
    await withRig(
      "night-waits",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        // the person has no page yet: the first come within minutes
        rig.desk.soon();
        expect(rig.wakes.at(-1)).toBe(AT + ARTICLE_QUIET_MS);
        await due(rig);
        expect(await anaPage(rig.pages)).toBeDefined();
        // a page is there now: a fact that follows waits for 04:00
        await keep(rig.notes, "Ana likes the sea.", [ANA]);
        rig.wakes.length = 0;
        rig.desk.soon();
        expect(rig.wakes.at(-1)).toBe(nextNight(rig.clock.at, "UTC"));
        // an import settling, or the person's own change, does not wait
        rig.wakes.length = 0;
        rig.desk.soon("now");
        expect(rig.wakes.at(-1)).toBe(rig.clock.at + ARTICLE_QUIET_MS);
      },
      batch,
    );
  });

  it("files the facts that sit on the person's page alone before it writes, once, and writes the page from them", async () => {
    const { model, calls } = nightly(["n4"]);
    await withRig(
      "night-files",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        const loose = await keep(rig.notes, "Ana lives by the sea.");
        const aboutOf = async (id: number) => (await rig.notes.list({ limit: 50, offset: 0 })).find((note) => note.id === id)?.about ?? [];
        expect(await aboutOf(loose)).toEqual([]);
        await due(rig);
        expect(await aboutOf(loose)).toEqual([ANA]);
        expect(calls.filing).toBe(1);
        expect(calls.looked).toBe(1);
        expect((await anaPage(rig.pages))?.article).toContain(`[^n${loose}]`);
        const filing = rig.logs.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.event === "pages.filing");
        expect(filing).toMatchObject({ outcome: "done", asked: 1, filed: 1 });
        // nothing new came after: the next night asks nothing of the filing step
        await keep(rig.notes, "Ana moved to Faro.", [ANA]);
        await night(rig);
        expect(calls.filing).toBe(1);
      },
      named,
    );
  });

  it("keeps the ids of filed facts the filing said are also about the person, and only those", async () => {
    const { model } = nightly(["n4", "n5"], 0.0008, ["n4"]);
    await withRig(
      "night-files-also",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        const first = await keep(rig.notes, "Ana lives by the sea.");
        await keep(rig.notes, "Ana likes the sea.");
        await due(rig);
        expect(rig.storage.kv.get("articles.also")).toEqual([first]);
      },
      named,
    );
  });

  it("files a loose fact of the person while no name is held, so it reaches their page", async () => {
    const { model, calls } = nightly(["n4"]);
    await withRig(
      "night-files-unnamed",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await keep(rig.notes, "Ana lives by the sea.");
        await due(rig);
        expect(calls.filing).toBe(1);
      },
      { ...batch, names: () => ({ person: undefined }) },
    );
  });

  it("looks once more at the facts it had looked at under other filing rules, and keeps the mark with the rules of now", async () => {
    const { model, calls } = nightly(["n4"]);
    await withRig(
      "night-refiles-new-rules",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        const loose = await keep(rig.notes, "Ana lives by the sea.");
        const aboutOf = async (id: number) => (await rig.notes.list({ limit: 50, offset: 0 })).find((note) => note.id === id)?.about ?? [];
        // an earlier Sylo looked at it and kept the bare id: those rules are not these, so it is looked at again and filed as a new fact would be
        rig.storage.kv.put("articles.filed", loose);
        await due(rig);
        expect(calls.filing).toBe(1);
        expect(await aboutOf(loose)).toEqual([ANA]);
        expect(rig.storage.kv.get("articles.filed")).toEqual({ after: loose, rules: REFILE_RULES });
      },
      named,
    );
  });

  it("asks nothing of a fact looked at under the rules of now, and asks again under any other rules", async () => {
    const { model, calls } = nightly([]);
    await withRig(
      "night-refiles-same-rules",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        const loose = await keep(rig.notes, "Ana lives by the sea.");
        rig.storage.kv.put("articles.filed", { after: loose, rules: REFILE_RULES });
        await due(rig);
        expect(calls.filing).toBe(0);
        rig.storage.kv.put("articles.filed", { after: loose, rules: "00000000" });
        await keep(rig.notes, "Ana moved to Faro.", [ANA]);
        await night(rig);
        expect(calls.filing).toBe(1);
      },
      named,
    );
  });

  it("ends the filing round quietly when the account's day refuses its call, and reports no failure", async () => {
    let writer = 0;
    const model: LabelModel = async ({ system }): Promise<LabelAnswer> => {
      if (system === REFILE_INSTRUCTION) {
        return { costUsd: 0, failure: { code: "day_limit" } };
      }
      writer += 1;
      return { text: system === EDITOR_INSTRUCTION ? outline : "Ana is the person's sister.[^n1]", costUsd: 0.001 };
    };
    await withRig(
      "night-files-day-limit",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await keep(rig.notes, "Ana lives by the sea.");
        await due(rig);
        const filing = rig.logs.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.event === "pages.filing");
        expect(filing).toMatchObject({ outcome: "spent" });
        expect(rig.failed).toHaveLength(0);
        expect(writer).toBeGreaterThan(0);
      },
      named,
    );
  });

  it("files nothing and still writes the pages where the filing step's model fails", async () => {
    let writer = 0;
    const model: LabelModel = async ({ system }): Promise<LabelAnswer> => {
      if (system === REFILE_INSTRUCTION) {
        throw new Error("down");
      }
      writer += 1;
      return { text: system === EDITOR_INSTRUCTION ? outline : "Ana is the person's sister.[^n1]", costUsd: 0.001 };
    };
    await withRig(
      "night-files-fails",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await keep(rig.notes, "Ana lives by the sea.");
        await due(rig);
        expect(writer).toBeGreaterThan(0);
        expect(await anaPage(rig.pages)).toBeDefined();
        expect(rig.failed).toHaveLength(1);
      },
      named,
    );
  });

  it("rebuilds every page from its facts when the person asks, once while it runs, and again as soon as it is asked after: no allowance or cooldown of its own", async () => {
    const { model, calls } = nightly();
    await withRig(
      "night-rebuild",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        await night(rig);
        await night(rig);
        const written = calls.writer;
        // nothing is dirty: a night writes nothing, a rebuild writes the page again
        await night(rig);
        expect(calls.writer).toBe(written);
        // the rebuild ledger and cooldown an earlier Sylo kept, spent and set: nothing reads them now
        rig.storage.kv.put("articles.rebuild.day", { since: rig.clock.at, calls: 10_000, costUsd: 100 });
        rig.storage.kv.put("articles.rebuilt", rig.clock.at);
        expect(await rig.desk.rebuild()).toEqual({ started: true, pages: 1 });
        expect(await rig.desk.rebuild()).toMatchObject({ started: false, why: "running" });
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        const rebuilt = calls.writer;
        expect(rebuilt).toBeGreaterThan(written);
        // done: asking again at once starts another
        expect(await rig.desk.rebuild()).toEqual({ started: true, pages: 1 });
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        expect(calls.writer).toBeGreaterThan(rebuilt);
      },
      batch,
    );
  });

  it("runs the dreaming pass in a night's pass, after the filing step and before a page is written, and in no other mode", async () => {
    const order: string[] = [];
    const { model } = nightly(["n1"]);
    const watched: LabelModel = async (request) => {
      const answer = await model(request);
      order.push(
        new Map([
          [REFILE_INSTRUCTION, "filing"],
          [REFILE_CHECK_INSTRUCTION, "look"],
        ]).get(request.system) ?? "writing",
      );
      return answer;
    };
    await withRig(
      "night-dream",
      watched,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        const first = order.indexOf("writing");
        expect(first).toBeGreaterThan(-1);
        expect(order.indexOf("dream")).toBeGreaterThan(-1);
        expect(order.indexOf("dream")).toBeLessThan(first);
        expect(order.filter((each) => each === "dream")).toHaveLength(articlesLogs(rig).length);
      },
      { ...batch, dream: async () => void order.push("dream") },
    );
    const quiet: string[] = [];
    await withRig(
      "day-dream",
      nightly().model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(quiet).toEqual([]);
      },
      { dream: async () => void quiet.push("dream") },
    );
  });

  it("books the filing, merging, dreaming and writing steps through the Mepedia desk, in that order", async () => {
    const booked: string[] = [];
    const { model } = nightly();
    await withRig(
      "night-steps",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(booked.slice(0, 4)).toEqual(["filing", "merging", "dreaming", "writing"]);
      },
      {
        ...batch,
        names: () => ({ person: "Mira" }),
        dream: async () => undefined,
        merge: async () => undefined,
        step: async (step, run) => {
          booked.push(step);
          return run();
        },
      },
    );
  });

  it("has no merging step at all, and makes no merge call, when the host has no merge (MEPEDIA_MERGE unset or 0)", async () => {
    const booked: string[] = [];
    const { model } = nightly();
    await withRig(
      "night-merge-off",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(booked.slice(0, 3)).toEqual(["filing", "dreaming", "writing"]);
        expect(booked).not.toContain("merging");
      },
      {
        ...batch,
        names: () => ({ person: "Mira" }),
        dream: async () => undefined,
        step: async (step, run) => {
          booked.push(step);
          return run();
        },
      },
    );
  });

  it("turns the merge on only for MEPEDIA_MERGE set to 1", () => {
    expect(mergeOn({})).toBe(false);
    expect(mergeOn({ MEPEDIA_MERGE: "0" })).toBe(false);
    expect(mergeOn({ MEPEDIA_MERGE: "true" })).toBe(false);
    expect(mergeOn({ MEPEDIA_MERGE: "1" })).toBe(true);
  });

  it("writes the page that cites a fact a merge archived as outdated first, ahead of a page that only gained facts, and its rewrite cites only current facts (G8)", async () => {
    const order: string[] = [];
    const { model: inner } = nightly();
    const model: LabelModel = async (request) => {
      if (request.system === DRAFT_INSTRUCTION) {
        order.push(request.user.includes('"name":"Ana"') ? "ana" : "biscuit");
      }
      return inner(request);
    };
    await withRig(
      "night-outdated-first",
      model,
      async (rig) => {
        const [sister, , porto] = await anaWithThree(rig.notes);
        await keep(rig.notes, "Biscuit is your cat.", [BISCUIT]);
        await due(rig);
        const before = await anaPage(rig.pages);
        expect(before?.article).toContain(`[^n${porto}]`);
        // A later fact says the move is over: the merge archives the old one behind it, as history.
        rig.clock.at += 60_000;
        const lisbon = await rig.notes.add("Ana moved on to Lisbon.", rig.clock.at, { outside: false, by: "sylo", about: [ANA] });
        const all = await rig.notes.list({ limit: 50 });
        const shown = all.filter((note) => note.id === porto || note.id === lisbon.id).map(({ id, version }) => ({ id, version }));
        expect(await rig.notes.merge({ shown, same: [], newer: [[lisbon.id, porto as number]] }, rig.clock.at)).toMatchObject({ outcome: "done" });
        // The page still cites the archived fact, and the footnote still resolves to it.
        expect((await anaPage(rig.pages))?.article).toContain(`[^n${porto}]`);
        expect((await rig.notes.list({ limit: 50 })).find((note) => note.id === porto)).toMatchObject({ faded: true, merged: "newer" });
        // Biscuit gains more facts than Ana's page does, which would put it first on count alone.
        for (const text of ["Biscuit likes naps.", "Biscuit eats fish.", "Biscuit hates the vet."]) {
          await keep(rig.notes, text, [BISCUIT]);
        }
        order.length = 0;
        await night(rig);
        expect(order[0]).toBe("ana");
        const after = await anaPage(rig.pages);
        expect(after?.article).not.toContain(`[^n${porto}]`);
        expect(after?.article).toContain(`[^n${sister}]`);
      },
      { ...batch, held: async () => ({ writer: 2 as const, merging: true as const }), dream: async () => undefined },
    );
  });

  it("knows which pages cite an outdated fact: only a fact archived newer counts, not a copy folded away", () => {
    const base = { by: "sylo" as const, at: 1, version: 1, text: "x" };
    const notes = [
      { ...base, id: 1, faded: true as const, merged: "newer" as const, replacedBy: 3 },
      { ...base, id: 2, faded: true as const, merged: "same" as const, replacedBy: 3 },
      { ...base, id: 3 },
    ];
    const pageOf = (id: string, article: string) => ({ id, article }) as never;
    const pages = [pageOf("a", "Ana moved.[^n1]"), pageOf("b", "Ana likes tea.[^n2]"), pageOf("c", "Ana is kind.[^n3]"), pageOf("d", "Nothing cited.")];
    expect([...pagesCitingOutdated(notes, pages)]).toEqual(["a"]);
    const elected = (id: string | undefined) => ({ page: id === undefined ? undefined : { id, version: 1 }, title: id ?? "new" }) as never;
    const order = outdatedFirst([elected("b"), elected(undefined), elected("a"), elected("c")], new Set(["a"])) as unknown as { title: string }[];
    expect(order.map((page) => page.title)).toEqual(["a", "b", "new", "c"]);
  });

  it("does not let a dreaming pass that throws stop the pages", async () => {
    const { model, calls } = nightly();
    await withRig(
      "night-dream-throws",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(calls.writer).toBeGreaterThan(0);
        expect(rig.failed).toHaveLength(1);
      },
      {
        ...batch,
        dream: async () => {
          throw new Error("boom");
        },
      },
    );
  });

  it("answers a rebuild with why it did not start", async () => {
    const { model } = nightly();
    await withRig("night-rebuild-off", model, async (rig) => expect(await rig.desk.rebuild()).toEqual({ started: false, why: "unavailable" }));
    await withRig("night-rebuild-nothing", model, async (rig) => expect(await rig.desk.rebuild()).toEqual({ started: false, why: "nothing" }), batch);
    await withRig(
      "night-rebuild-remember",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        rig.setting.read = { state: "set", keeping: { remember: false, leaveOut: [] }, version: 1 } as unknown as KeepingRead;
        expect(await rig.desk.rebuild()).toEqual({ started: false, why: "off" });
      },
      batch,
    );
  });

  it("leaves the rebuild alone when keys are gone: unavailable, and nothing is cleared", async () => {
    const { model } = nightly();
    await withRig(
      "night-rebuild-locked",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        rig.lock.on = true;
        expect(await rig.desk.rebuild()).toEqual({ started: false, why: "unavailable" });
        rig.lock.on = false;
        expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM page_article_bases").one().n).toBe(1);
      },
      batch,
    );
  });

  /** The letters of a number, so that every person has a name of their own. */
  const nameOf = (at: number): string => `Pat${String.fromCharCode(97 + (Math.floor(at / 26) % 26))}${String.fromCharCode(97 + (at % 26))}`;
  async function crowd(notes: NoteStore, count: number): Promise<void> {
    for (let at = 0; at < count; at++) {
      const subject: NoteSubject = { name: nameOf(at), kind: "person" };
      await keep(notes, `${subject.name} is your friend.`, [subject]);
      await keep(notes, `${subject.name} works at Lumen.`, [subject]);
      await keep(notes, `${subject.name} moved to Porto.`, [subject]);
    }
  }
  /** Runs passes as the alarm does until the rebuild in hand is over. */
  async function untilRebuilt(rig: Rig): Promise<void> {
    for (let pass = 0; pass < 60 && (await rig.storage.kv.get("articles.rebuild")) !== undefined; pass++) {
      rig.clock.at += ARTICLE_QUIET_MS + 1;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
    }
  }

  /** More pages than the 120 a rebuild once stopped at. */
  const PastOldCap = 130;

  it("writes every page a rebuild elects, past the 120 it once stopped at, with the lanes side by side", async () => {
    const { model } = nightly();
    await withRig(
      "night-rebuild-pages",
      model,
      async (rig) => {
        await crowd(rig.notes, PastOldCap);
        // the pages the person already has are written first, as the nights would have
        await due(rig);
        for (let pass = 0; pass < 30; pass++) {
          await night(rig);
        }
        const marked = () => rig.storage.sql.exec("SELECT COUNT(*) AS n FROM page_article_bases").one().n as number;
        const before = marked();
        expect(before).toBeGreaterThanOrEqual(PastOldCap);
        const began = await rig.desk.rebuild();
        expect(began).toMatchObject({ started: true });
        const pages = began.started ? began.pages : 0;
        expect(pages).toBeGreaterThanOrEqual(PastOldCap);
        expect(marked()).toBe(before - pages);
        await untilRebuilt(rig);
        const log = rig.logs.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.event === "pages.rebuild");
        expect(log).toMatchObject({ written: pages });
        expect(rig.desk.progress()).toEqual({ done: pages, total: pages, finished: true });
        expect(marked()).toBe(before);
      },
      batch,
    );
  }, 120_000);

  it("goes on past the dollar a rebuild once had, every call made on the model the account's guard is on", async () => {
    // a call at 0.01 USD makes a page about 0.08: the old dollar stopped this rebuild after some 12 of its 40 pages
    const { model, calls } = nightly([], 0.01);
    await withRig(
      "night-rebuild-money",
      model,
      async (rig) => {
        await crowd(rig.notes, 40);
        for (let pass = 0; pass < 10; pass++) {
          await night(rig);
        }
        calls.spent = 0;
        const began = await rig.desk.rebuild();
        expect(began).toMatchObject({ started: true });
        await untilRebuilt(rig);
        expect(rig.desk.progress()).toEqual({ done: 40, total: 40, finished: true });
        expect(calls.spent).toBeGreaterThan(1);
        expect(rig.storage.kv.get("articles.rebuild.day")).toBeUndefined();
      },
      batch,
    );
  }, 120_000);

  it("keeps the pages the account's day left in a queue, the nights write them first once it has room, and a second ask while it waits is told so", async () => {
    const { model: plain } = nightly();
    // the account's guard: open until `left` calls are used, then it refuses before anything leaves
    const account = { left: Number.POSITIVE_INFINITY };
    const model: LabelModel = async (request) => {
      if (account.left <= 0) {
        return { costUsd: 0, failure: { code: "day_limit" } };
      }
      account.left -= 1;
      return plain(request);
    };
    const booked: string[] = [];
    await withRig(
      "night-rebuild-queue",
      model,
      async (rig) => {
        await crowd(rig.notes, 40);
        for (let pass = 0; pass < 10; pass++) {
          await night(rig);
        }
        const began = await rig.desk.rebuild();
        expect(began).toMatchObject({ started: true });
        expect(rig.desk.progress()).toEqual({ done: 0, total: 40, finished: false });
        account.left = 120;
        await untilRebuilt(rig);
        const reached = rig.desk.progress();
        expect(reached?.total).toBe(40);
        expect(reached?.done).toBeGreaterThan(5);
        expect(reached?.done).toBeLessThan(40);
        expect(reached?.finished).toBe(false);
        const log = rig.logs.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.event === "pages.rebuild");
        expect(log).toMatchObject({ outcome: "spent", counted: true });
        // a rebuild waiting for the nights is a rebuild under way: asking again does nothing twice
        expect(rig.desk.rebuildStatus()).toEqual({ started: false, why: "running", progress: reached });
        expect(await rig.desk.rebuild()).toEqual({ started: false, why: "running", progress: rig.desk.progress() });
        account.left = Number.POSITIVE_INFINITY;
        let previous = reached?.done ?? 0;
        for (let nights = 0; nights < 10 && rig.desk.progress()?.finished === false; nights++) {
          await night(rig);
          const now = rig.desk.progress()?.done ?? 0;
          expect(now).toBeGreaterThan(previous);
          previous = now;
        }
        expect(rig.desk.progress()).toEqual({ done: 40, total: 40, finished: true });
        expect(rig.desk.rebuildStatus()).toEqual({ started: false, why: "idle", progress: { done: 40, total: 40, finished: true } });
        // the nights that wrote from the queue were booked as the rebuild queue's step
        expect(booked).toContain("rebuild");
        // over: the person may ask again at once
        expect(await rig.desk.rebuild()).toMatchObject({ started: true });
      },
      { ...batch, booked: (step) => void booked.push(step) },
    );
  }, 120_000);

  /** A deep import's guard and limits over `model`: `allows` is the guard's room, `used` counts the calls the import's models made. */
  function importer(model: LabelModel, over: { id?: string; usd?: number; calls?: number; allows?: () => boolean } = {}) {
    const seen = { calls: 0 };
    const counted: LabelModel = async (request) => {
      seen.calls += 1;
      return model(request);
    };
    const guard = { category: "imports", allows: over.allows ?? (() => true), record: () => undefined } as unknown as PersonGuard;
    const limits: RebuildLimits = { id: over.id ?? "src-1", guard, usd: over.usd ?? 50, calls: over.calls ?? 5000, model: counted };
    return { limits, seen };
  }
  /** A model that fails the test if the host's own guard is asked: a deep import's pages are never written on it. */
  const hostNever: LabelModel = async () => {
    throw new Error("the host's model was called");
  };

  it("writes every page a deep import's rebuild elects on the import's models alone", async () => {
    const { model } = nightly();
    const { limits, seen } = importer(model);
    await withRig(
      "night-import-all",
      hostNever,
      async (rig) => {
        await crowd(rig.notes, PastOldCap);
        expect(await rig.desk.rebuild(limits)).toEqual({ started: true, pages: PastOldCap });
        await untilRebuilt(rig);
        const pages = await rig.pages.list({ limit: MAX_PAGES });
        expect(pages.filter((page) => /^Pat/u.test(page.title))).toHaveLength(PastOldCap);
        expect(rig.desk.progress()).toEqual({ done: PastOldCap, total: PastOldCap, finished: true });
        const log = rig.logs.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.event === "pages.rebuild");
        expect(log).toMatchObject({ written: PastOldCap, import: true });
        expect(seen.calls).toBeGreaterThan(PastOldCap);
        // asked again after it ended: told where it stands, and nothing starts over it
        expect(await rig.desk.rebuild(limits)).toEqual({
          started: false,
          why: "idle",
          progress: { done: PastOldCap, total: PastOldCap, finished: true },
        });
      },
      batch,
    );
  }, 120_000);

  it("holds a deep import's rebuild to its own guard and money, leaves the rest to the nights, and answers another rebuild running", async () => {
    const { model } = nightly();
    await withRig(
      "night-import-allowance",
      model,
      async (rig) => {
        await crowd(rig.notes, 40);
        const room: { on: boolean } = { on: true };
        const { limits, seen } = importer(model, { allows: () => room.on && seen.calls < 60 });
        expect(await rig.desk.rebuild(limits)).toEqual({ started: true, pages: 40 });
        // another import, and the person, are told one is running
        expect(await rig.desk.rebuild({ ...limits, id: "src-2" })).toMatchObject({ started: false, why: "running" });
        expect(await rig.desk.rebuild()).toMatchObject({ started: false, why: "running" });
        // the same import asking again is told where it stands
        expect(await rig.desk.rebuild(limits)).toMatchObject({ started: false, why: "running" });
        await untilRebuilt(rig);
        const reached = rig.desk.progress();
        expect(reached?.total).toBe(40);
        expect(reached?.done).toBeGreaterThan(0);
        expect(reached?.done).toBeLessThan(40);
        expect(reached?.finished).toBe(false);
        expect(seen.calls).toBeLessThan(80);
        // the pages its allowance did not reach stay in the queue, and the nights write them on the host's own model
        room.on = false;
        expect(await rig.desk.rebuild(limits)).toMatchObject({ started: false, why: "idle" });
        for (let nights = 0; nights < 4 && rig.desk.progress()?.finished !== true; nights++) {
          await night(rig);
        }
        expect(rig.desk.progress()).toEqual({ done: 40, total: 40, finished: true });
      },
      batch,
    );
  }, 120_000);

  it("waits for the import's next ask when the object restarted, never writing a deep import's pages on the host's model", async () => {
    const { model } = nightly();
    const { limits } = importer(model);
    await withRig(
      "night-import-restart",
      hostNever,
      async (rig) => {
        await crowd(rig.notes, 6);
        expect(await rig.desk.rebuild(limits)).toEqual({ started: true, pages: 6 });
        const restarted = rig.restarted();
        // the models went with the object: the pass waits, and calls nothing
        rig.clock.at += ARTICLE_QUIET_MS + 1;
        await restarted.alarm(rig.clock.at + 13 * 60_000);
        expect(rig.failed).toHaveLength(0);
        expect(restarted.progress()).toEqual({ done: 0, total: 6, finished: false });
        // the import hands them again and the pass goes on
        expect(await restarted.rebuild(limits)).toMatchObject({ started: false, why: "running" });
        for (let pass = 0; pass < 10 && rig.storage.kv.get("articles.rebuild") !== undefined; pass++) {
          rig.clock.at += ARTICLE_QUIET_MS + 1;
          await restarted.alarm(rig.clock.at + 13 * 60_000);
        }
        expect(restarted.progress()).toEqual({ done: 6, total: 6, finished: true });
      },
      batch,
    );
  }, 120_000);

  it("does not let a pass start between the wait for the one in hand and the clearing of the marks, and a rebuild that wrote next to nothing may be asked for again at once", async () => {
    let failing = false;
    const good = nightly();
    const model: LabelModel = async (request) => {
      if (failing && request.system !== REFILE_INSTRUCTION && request.system !== REFILE_CHECK_INSTRUCTION) {
        throw new Error("down");
      }
      return good.model(request);
    };
    await withRig(
      "night-rebuild-race",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        const written = good.calls.writer;
        // asked while a pass is due with a page to write: the alarm that comes in the wait writes nothing of its own, and the rebuild does the writing
        await keep(rig.notes, "Ana likes the sea.", [ANA]);
        rig.desk.soon("now");
        rig.clock.at += ARTICLE_WAIT_MAX_MS;
        const asked = rig.desk.rebuild();
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
        expect(good.calls.writer).toBe(written);
        expect(await asked).toEqual({ started: true, pages: 1 });
        // the model is down: the rebuild ends with no page written, and the person may ask again at once
        failing = true;
        await untilRebuilt(rig);
        failing = false;
        expect(await rig.desk.rebuild()).toEqual({ started: true, pages: 1 });
      },
      batch,
    );
  });

  it("writes a correction made during a pass within minutes, and a change that only trickles in during it at night", async () => {
    for (const reason of ["now", undefined] as const) {
      const good = nightly();
      let during: (() => Promise<void>) | undefined;
      const model: LabelModel = async (request) => {
        const run = during;
        during = undefined;
        await run?.();
        return good.model(request);
      };
      await withRig(
        `night-correction-during-${reason ?? "later"}`,
        model,
        async (rig) => {
          await anaWithThree(rig.notes);
          await due(rig);
          // a page is there: the pass an import's settling asks for runs, and while it writes, a correction (or a trickling fact) is made
          await keep(rig.notes, "Ana likes the sea.", [ANA]);
          rig.desk.soon("now");
          during = async () => {
            await keep(rig.notes, "Ana moved to Faro.", [ANA]);
            if (reason === "now") {
              rig.desk.soon("now");
            } else {
              rig.desk.soon();
            }
          };
          rig.clock.at += ARTICLE_QUIET_MS;
          await rig.desk.alarm(rig.clock.at + 13 * 60_000);
          const next = (rig.storage.kv.get("articles.due") as { at: number }).at;
          if (reason === "now") {
            expect(next).toBeLessThanOrEqual(rig.clock.at + ARTICLE_WAIT_MAX_MS);
          } else {
            expect(next).toBe(nextNight(rig.clock.at, "UTC"));
          }
        },
        batch,
      );
    }
  });

  it("does not bring a second pass for the notes its own filing step changed", async () => {
    const { model, calls } = nightly(["n4"]);
    const held: { desk?: ArticlesDesk } = {};
    await withRig(
      "night-filing-no-second-pass",
      model,
      async (rig) => {
        held.desk = rig.desk;
        await anaWithThree(rig.notes);
        // a page is there, so only the person's own change would bring a pass within minutes
        await due(rig);
        await keep(rig.notes, "Ana lives by the sea.");
        await night(rig);
        expect(calls.filing).toBe(1);
        expect(rig.storage.kv.get("articles.due")).toBeUndefined();
      },
      { ...named, notesChanged: async () => held.desk?.soon("now") },
    );
  });

  it("answers a rebuild's refusals at once, not after the pass in hand", async () => {
    const good = nightly();
    let holding = false;
    let release: () => void = () => undefined;
    const model: LabelModel = async (request) => {
      if (holding) {
        holding = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return good.model(request);
    };
    /** The answer, or "waited" where it was not there within a moment: a refusal that needs no read must not wait for a pass. */
    const instantly = async (answer: Promise<unknown>): Promise<unknown> =>
      Promise.race([answer, new Promise<string>((resolve) => setTimeout(() => resolve("waited"), 300))]);
    await withRig(
      "night-rebuild-at-once",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        // a pass is held open: a rebuild asked meanwhile waits for it, and a second ask is told `running` without waiting
        await keep(rig.notes, "Ana likes the sea.", [ANA]);
        rig.desk.soon("now");
        rig.clock.at += ARTICLE_QUIET_MS;
        holding = true;
        const pass = rig.desk.alarm(rig.clock.at + 13 * 60_000);
        await vi.waitFor(() => expect(holding).toBe(false));
        expect(rig.desk.running).toBe(true);
        const first = rig.desk.rebuild();
        expect(await instantly(rig.desk.rebuild())).toEqual({ started: false, why: "running" });
        release();
        await pass;
        expect(await instantly(first)).toEqual({ started: true, pages: 1 });
      },
      batch,
    );
  }, 30_000);

  it("keeps the night's mode after a rebuild that ended before it wrote a page", async () => {
    const { model } = nightly();
    await withRig(
      "night-rebuild-mode",
      model,
      async (rig) => {
        await anaWithThree(rig.notes);
        await due(rig);
        expect(await rig.desk.rebuild()).toEqual({ started: true, pages: 1 });
        // the marks are gone and no page is written yet: a change still waits for the night
        rig.wakes.length = 0;
        rig.storage.kv.delete("articles.rebuild");
        rig.storage.kv.delete("articles.due");
        rig.desk.soon();
        expect(rig.wakes.at(-1)).toBe(nextNight(rig.clock.at, "UTC"));
      },
      batch,
    );
  });

  it("puts the night off by the person's own stable spread, with a zone and without", async () => {
    const { model } = nightly();
    for (const zone of ["UTC", undefined]) {
      await withRig(
        `night-spread-${zone ?? "none"}`,
        model,
        async (rig) => {
          await anaWithThree(rig.notes);
          await due(rig);
          await keep(rig.notes, "Ana likes the sea.", [ANA]);
          rig.wakes.length = 0;
          rig.desk.soon();
          expect(rig.wakes.at(-1)).toBe(nextNight(rig.clock.at, zone, 23 * 60_000));
        },
        { ...batch, zone: () => zone, jitter: () => 23 * 60_000 },
      );
    }
  });
});

describe("subject rulings and the material rule, behind MEPEDIA_WRITER=2", () => {
  const Day = 24 * 60 * 60_000;
  const Sylo: NoteSubject = { name: "Sylo", kind: "project" };
  const Silo: NoteSubject = { name: "Silo", kind: "project" };
  const Uhaul: NoteSubject = { name: "U-Haul", kind: "org" };
  const Words = [
    "harbour",
    "lighthouse",
    "market",
    "bakery",
    "station",
    "orchard",
    "library",
    "canal",
    "cathedral",
    "gallery",
    "stadium",
    "bridge",
    "garden",
    "museum",
    "theatre",
    "vineyard",
    "airfield",
    "quarry",
    "ferry",
    "tavern",
    "mill",
    "cellar",
    "tower",
    "pier",
    "dock",
    "forest",
    "meadow",
    "glacier",
    "fjord",
    "valley",
  ];
  const outline = JSON.stringify({ pronouns: {}, definition: "A subject of the person's life.", lead_points: ["life"], sections: [], omit: [] });

  /** The ruling call's answer from the items it was asked about: every pair `same` or not, every new subject an errand. */
  function ruled(user: string, same: boolean): string {
    const items = (block: string): number[] => {
      const text = user.match(new RegExp(`<${block}>(.*)</${block}>`, "u"))?.[1] ?? "[]";
      return (JSON.parse(text) as { i: number }[]).map((each) => each.i);
    };
    return JSON.stringify({ pairs: items("pairs").map((i) => ({ i, same })), subjects: items("subjects").map((i) => ({ i, page: false })) });
  }

  /** The second writer's answer to a writing call: the outline, or each note's own words cited (what the checks hold a sentence to). */
  function written(system: string, user: string): string {
    if (system === EDITOR_INSTRUCTION) {
      return outline;
    }
    const article = [...user.matchAll(/"ref":"(n\d+)"[^{}]*?"fact":"([^"]*)"/gu)].map((each) => `${each[2] ?? ""}[^${each[1] ?? ""}]`).join(" ");
    return system === REVISE_INSTRUCTION ? `FAULTS\n- none\nARTICLE\n${article}` : article;
  }

  /** A model for the second writer and the filing step, and the ruling call: `rule` answers it from the items it is asked about, or throws. */
  function ruling(rule: "same" | "apart" | "throws" = "same"): { model: LabelModel; calls: { writer: number; rulings: number } } {
    const calls = { writer: 0, rulings: 0 };
    const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
      if (system === SUBJECT_RULING_INSTRUCTION) {
        calls.rulings += 1;
        if (rule === "throws") {
          throw new Error("down");
        }
        return { text: ruled(user, rule === "same"), costUsd: 0.001 };
      }
      if (system === REFILE_INSTRUCTION) {
        return { text: JSON.stringify({ filed: [], new: [] }), costUsd: 0.001 };
      }
      if (system === REFILE_CHECK_INSTRUCTION) {
        return { text: JSON.stringify({ r: [] }), costUsd: 0.001 };
      }
      calls.writer += 1;
      return { text: written(system, user), costUsd: 0.001 };
    };
    return { model, calls };
  }
  const batch = { nightly: () => true, zone: () => "UTC", held: async () => ({ writer: 2 as const }), names: () => ({ person: "Mira" }) };
  async function night(rig: Rig): Promise<void> {
    rig.clock.at = nextNight(rig.clock.at, "UTC");
    await rig.desk.alarm(rig.clock.at + 13 * 60_000);
  }
  async function typed(rig: Rig): Promise<void> {
    for (const text of ["Sylo is the personal notes app.", "Sylo has a hub.", "Sylo runs on a phone.", "Sylo keeps notes."]) {
      await keep(rig.notes, text, [Sylo], { quote: "I work on Sylo every day" });
    }
    for (const text of ["Silo is a project that needs a logo.", "Silo is the old name."]) {
      await keep(rig.notes, text, [Silo], { quote: "Silo again" });
    }
  }
  /** Twelve notes of the project, each in words of its own: a page that cites a dozen facts needs three new ones to be written again. */
  async function twelve(notes: NoteStore): Promise<number[]> {
    const ids: number[] = [];
    for (let at = 0; at < 12; at++) {
      const text =
        at === 0
          ? "Sylo is the personal notes app."
          : `Sylo touches the ${Words[at * 2]} and the ${Words[at * 2 + 1]} of ${Words[(at * 5 + 3) % 30]} ${Words[(at * 7 + 11) % 30]}.`;
      ids.push(await keep(notes, text, [Sylo], { importance: 0.7, quote: "I work on Sylo every day" }));
    }
    return ids;
  }
  const basesOf = (rig: Rig): unknown[] => rig.storage.sql.exec("SELECT page, basis, rest, links, seen, wrote FROM page_article_bases ORDER BY page").toArray();

  it("writes a page again without a fact once the person leaves its topic out", async () => {
    const { model } = ruling();
    await withRig(
      "material-leftout-probe",
      model,
      async (rig) => {
        await twelve(rig.notes);
        await due(rig);
        expect((await rig.pages.get({ address: "project/sylo" }))?.article).toContain("bakery");
        rig.clock.at += 60_000;
        rig.setting.read = { state: "set", keeping: { remember: true, say: true, leaveOut: ["bakery"], at: rig.clock.at, version: 1 } };
        await night(rig);
        await night(rig);
        expect((await rig.pages.get({ address: "project/sylo" }))?.article).not.toContain("bakery");
      },
      batch,
    );
  });

  it("writes a page again without a fact once the person keeps its value apart as a detail", async () => {
    const { model } = ruling();
    let details: string[] = [];
    await withRig(
      "material-detail",
      model,
      async (rig) => {
        await twelve(rig.notes);
        await keep(rig.notes, "Sylo billing code is ZX-4417.", [Sylo], { importance: 0.7, quote: "I work on Sylo every day" });
        await due(rig);
        expect((await rig.pages.get({ address: "project/sylo" }))?.article).toContain("ZX-4417");
        rig.clock.at += 60_000;
        details = ["ZX-4417"];
        await night(rig);
        await night(rig);
        expect((await rig.pages.get({ address: "project/sylo" }))?.article).not.toContain("ZX-4417");
      },
      { ...batch, held: async () => ({ writer: 2 as const, details }) },
    );
  });

  it("leaves a written page alone for one new fact among twelve, keeps its mark, and writes it again a week on", async () => {
    const { model, calls } = ruling();
    await withRig(
      "material-week",
      model,
      async (rig) => {
        await twelve(rig.notes);
        await due(rig);
        const first = calls.writer;
        expect(((await rig.pages.get({ address: "project/sylo" }))?.article.match(/\[\^n\d+\]/gu) ?? []).length).toBeGreaterThan(8);
        const marks = basesOf(rig);

        await keep(rig.notes, "Sylo likes the sea.", [Sylo]);
        await night(rig);
        expect(calls.writer).toBe(first);
        expect(basesOf(rig)).toEqual(marks);

        rig.clock.at += 8 * Day;
        await night(rig);
        expect(calls.writer).toBeGreaterThan(first);
        expect((await rig.pages.get({ address: "project/sylo" }))?.article).toContain("[^n13]");
      },
      batch,
    );
  });

  it("writes a written page again the same night a fact it cites is outdated", async () => {
    const { model, calls } = ruling();
    await withRig(
      "material-outdated",
      model,
      async (rig) => {
        const ids = await twelve(rig.notes);
        await due(rig);
        const first = calls.writer;
        rig.clock.at += 60_000;
        const note = (await rig.notes.list({ limit: 50, offset: 0 })).find((each) => each.id === ids[4]);
        await rig.notes.edit(ids[4] ?? 0, note?.version ?? 1, { text: "Sylo forgot the pier." }, rig.clock.at, "you");
        await night(rig);
        expect(calls.writer).toBeGreaterThan(first);
      },
      batch,
    );
  });

  it("asks the ruling call once a night, makes one page of Silo and Sylo under the spelling typed more, and keeps no name", async () => {
    const { model, calls } = ruling();
    await withRig(
      "rulings-fold",
      model,
      async (rig) => {
        await typed(rig);
        await due(rig);
        expect(calls.rulings).toBe(1);
        expect(await rig.pages.get({ address: "project/sylo" })).toBeDefined();
        expect(await rig.pages.get({ address: "project/silo" })).toBeUndefined();
        const kept = JSON.stringify(rig.storage.kv.get("articles.rulings")).toLowerCase();
        expect(kept).not.toMatch(/sylo|silo|haul/u);
        expect(kept).toContain("same");

        // two new errands the same day wait for the night: never more than one call a night
        for (const text of ["You rented a U-Haul van.", "The U-Haul van went back to Oakland."]) {
          await keep(rig.notes, text, [Uhaul], { importance: 0.7 });
        }
        await due(rig);
        expect(calls.rulings).toBe(1);
        await night(rig);
        expect(calls.rulings).toBe(2);
        // ruled an errand: no page is made for it
        expect(await rig.pages.get({ address: "org/u-haul" })).toBeUndefined();
        expect(JSON.stringify(rig.storage.kv.get("articles.rulings")).toLowerCase()).not.toMatch(/haul/u);
        await night(rig);
        expect(calls.rulings).toBe(2);
      },
      batch,
    );
  });

  it("leaves election as it was where the ruling call fails, and does not try again that night", async () => {
    const { model, calls } = ruling("throws");
    await withRig(
      "rulings-throw",
      model,
      async (rig) => {
        await typed(rig);
        await due(rig);
        expect(calls.rulings).toBe(1);
        expect(await rig.pages.get({ address: "project/sylo" })).toBeDefined();
        expect(await rig.pages.get({ address: "project/silo" })).toBeDefined();
        await due(rig);
        expect(calls.rulings).toBe(1);
        await night(rig);
        expect(calls.rulings).toBe(2);
        expect(await rig.pages.get({ address: "project/silo" })).toBeDefined();
      },
      batch,
    );
  });

  it("writes the standing page once when a spelling is newly folded into it, and removes the folded spelling's page", async () => {
    let rule: "same" | "throws" = "throws";
    const { model, calls } = ruling();
    const switching: LabelModel = async (request) => {
      if (request.system === SUBJECT_RULING_INSTRUCTION && rule === "throws") {
        calls.rulings += 1;
        throw new Error("down");
      }
      return model(request);
    };
    await withRig(
      "rulings-newly-folded",
      switching,
      async (rig) => {
        await typed(rig);
        await due(rig);
        expect(await rig.pages.get({ address: "project/silo" })).toBeDefined();
        await night(rig);
        rule = "same";
        const before = calls.writer;
        await night(rig);
        expect(calls.writer).toBeGreaterThan(before);
        expect(await rig.pages.get({ address: "project/silo" })).toBeUndefined();
        expect((await rig.pages.get({ address: "project/sylo" }))?.article).toContain("[^n5]");
        const after = calls.writer;
        await night(rig);
        expect(calls.writer).toBe(after);
      },
      batch,
    );
  });
});

describe("a public page's identity, behind MEPEDIA_WRITER=2", () => {
  const searchBase = "https://en.wikipedia.org/w/rest.php/v1/search/title";
  const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };
  /** The writer's lead. Given an identity (its prompt carries the <identity> block and the reserved note n0) it writes the first sentence from it, as the real writer is asked to. */
  const lead = (refs: string[], identified = false, name = "Lisbon") => {
    const real = refs.filter((ref) => ref !== "n0");
    const body = `${identified ? "The subject is known to the person." : `${name} is a subject that the person knows well.`}${real.map((ref) => `[^${ref}]`).join("")}`;
    return identified
      ? `${name} is ${phrase}, which the person knows.[^n0]${real
          .slice(0, 1)
          .map((ref) => `[^${ref}]`)
          .join("")} ${body}`
      : body;
  };
  const phrase = "the capital of Portugal";

  /** A model that answers each step from its instruction: whether it knows what the subject is, and the rest as a short page. */
  function knowing(knows: boolean, options: { why?: string; whileAsked?: () => void } = {}): { model: LabelModel; identity: string[]; drafts: string[] } {
    const identity: string[] = [];
    const drafts: string[] = [];
    const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
      const refs = [...new Set([...user.matchAll(/"ref":"(n\d+)"/gu)].map((each) => each[1] ?? ""))];
      if (system === IDENTIFY_INSTRUCTION) {
        identity.push(user);
        options.whileAsked?.();
        return { text: JSON.stringify(knows ? { identity: phrase } : { identity: null, why: options.why ?? "unknown" }), costUsd: 0.001 };
      }
      if (system === IDENTIFY_FROM_INSTRUCTION) {
        identity.push(user);
        return { text: JSON.stringify({ identity: phrase }), costUsd: 0.001 };
      }
      const plan = { pronouns: {}, definition: "The subject is known to the person.", lead_points: ["life"], sections: [], omit: [] };
      if (system.startsWith(DRAFT_INSTRUCTION)) {
        drafts.push(user);
      }
      const texts: [string, string][] = [
        [EDITOR_INSTRUCTION, JSON.stringify(plan)],
        [BOX_INSTRUCTION, ""],
        [REVISE_INSTRUCTION, `FAULTS\n- none\nARTICLE\n${lead(refs, user.includes("<identity>"), subjectNameOf(user))}`],
        [SUPPORT_INSTRUCTION, '{"verdicts":[]}'],
      ];
      const stage = texts.find(([instruction]) => system.startsWith(instruction));
      return { text: stage?.[1] ?? lead(refs, user.includes("<identity>"), subjectNameOf(user)), costUsd: 0.001 };
    };
    return { model, identity, drafts };
  }

  /** The fetch a lookup is made with: it answers Wikipedia's search with one page for the title, and keeps what it was asked. */
  function wikipedia(answer: { status?: number; body?: unknown; throws?: boolean } = {}): { identityFetch: () => never; asked: string[] } {
    const asked: string[] = [];
    const get = async (url: string) => {
      asked.push(url);
      if (answer.throws === true) {
        throw new Error("network");
      }
      const body = answer.body ?? { pages: [{ id: 1, key: "Lisbon", title: "Lisbon", description: "Capital of Portugal" }] };
      return {
        url,
        status: answer.status ?? 200,
        contentType: "application/json",
        body: new TextEncoder().encode(JSON.stringify(body)),
        truncated: false,
      };
    };
    return { identityFetch: (() => get) as never, asked };
  }

  const about = (rig: { notes: NoteStore }, subject: NoteSubject, quote = "I moved there") =>
    Promise.all([1, 2, 3].map((at) => keep(rig.notes, `${subject.name} came up ${at}.`, [subject], { importance: 0.9, quote })));
  const held = { held: async () => ({ writer: 2 as const }) };
  const articleOf = async (rig: { pages: PageStore }, address: string) => (await rig.pages.get({ address }))?.article ?? "";

  it("opens a place's page with what the model knows it is, and makes no search", async () => {
    const { model, drafts } = knowing(true);
    const web = wikipedia();
    await withRig(
      "articles-identity-known",
      model,
      async (rig) => {
        await about(rig, lisbon);
        await due(rig);
        // the writer wrote the first sentence from the identity, and the reserved note is in no stored article
        const article = await articleOf(rig, "place/lisbon");
        expect(article).toContain(`Lisbon is ${phrase}, which the person knows.[^n1] The subject is known to the person.`);
        expect(article).not.toContain("n0");
        expect(web.asked).toEqual([]);
        expect(drafts.every((draft) => draft.includes(`<identity>\n"${phrase}"\n</identity>`))).toBe(true);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ identity_known: 1, identity_web: 0, identity_none: 0, identity_lookups: 0 });
      },
      { ...held, identityFetch: web.identityFetch },
    );
  });

  it("looks a subject the model does not know up by its name alone, once, and keeps no count of the day", async () => {
    const { model, identity } = knowing(false);
    const web = wikipedia();
    await withRig(
      "articles-identity-web",
      model,
      async (rig) => {
        await about(rig, lisbon, "I moved to Lisbon in 2024 for a job at a bakery");
        await due(rig);
        // the writer wrote the first sentence from the identity, and the reserved note is in no stored article
        const article = await articleOf(rig, "place/lisbon");
        expect(article).toContain(`Lisbon is ${phrase}, which the person knows.[^n1] The subject is known to the person.`);
        expect(article).not.toContain("n0");
        // the one request holds the name and nothing else of the person's
        expect(web.asked).toEqual([`${searchBase}?q=Lisbon&limit=5`]);
        expect(identity).toHaveLength(2);
        expect(identity[1]).toContain("Capital of Portugal");
        expect(articlesLogs(rig).at(-1)).toMatchObject({ identity_known: 0, identity_web: 1, identity_lookups: 1 });
        // no count of the day is kept
        expect(rig.storage.kv.get("articles.identity.day")).toBeUndefined();
        // and no word of the page or the search is in a log line
        expect(rig.logs.join("\n")).not.toMatch(/Portugal|bakery|Lisbon/u);
      },
      { ...held, identityFetch: web.identityFetch },
    );
  });

  it("writes the page without an identity, and fails nothing, when the search fails, answers badly or the model answers nothing useful", async () => {
    const cases: [string, ReturnType<typeof wikipedia>][] = [
      ["throws", wikipedia({ throws: true })],
      ["status", wikipedia({ status: 500 })],
      ["empty", wikipedia({ body: { pages: [] } })],
      ["nodescription", wikipedia({ body: { pages: [{ title: "Lisbon", description: null }] } })],
    ];
    for (const [name, web] of cases) {
      const { model } = knowing(false);
      await withRig(
        `articles-identity-fail-${name}`,
        model,
        async (rig) => {
          await about(rig, lisbon);
          await due(rig);
          const article = await articleOf(rig, "place/lisbon");
          expect(article, name).toContain("Lisbon is a subject that the person knows well.");
          expect(article, name).not.toContain(phrase);
          expect(articlesLogs(rig).at(-1), name).toMatchObject({ made: 1, identity_none: 1, identity_web: 0 });
        },
        { ...held, identityFetch: web.identityFetch },
      );
    }
  });

  it("looks up every page of a pass whose subject the model does not know: no count of a pass holds one back", async () => {
    const { model } = knowing(false);
    const web = wikipedia({ body: { pages: [{ title: "Place", description: "Capital of Portugal" }] } });
    await withRig(
      "articles-identity-pass-all",
      model,
      async (rig) => {
        const names = Array.from({ length: 10 }, (_, at) => `Placename${String.fromCharCode(97 + at)}`);
        for (const name of names) {
          await about(rig, { name, kind: "place" });
        }
        await due(rig);
        expect(web.asked).toHaveLength(names.length);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ identity_lookups: names.length, made: names.length });
        expect(articlesLogs(rig).at(-1)).not.toHaveProperty("identity_capped");
      },
      { ...held, identityFetch: web.identityFetch },
    );
  });

  it("makes the 1000th lookup of a day as the first: no count of a day holds it back, and an earlier Sylo's day count is deleted", async () => {
    const { model } = knowing(false);
    const web = wikipedia();
    await withRig(
      "articles-identity-no-day",
      model,
      async (rig) => {
        rig.storage.kv.put("articles.identity.day", { day: new Date(AT).toISOString().slice(0, 10), lookups: 999 });
        await about(rig, lisbon);
        await due(rig);
        expect(web.asked).toEqual([`${searchBase}?q=Lisbon&limit=5`]);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ made: 1, identity_lookups: 1, identity_web: 1 });
        expect(await articleOf(rig, "place/lisbon")).toContain(phrase);
        expect(rig.storage.kv.get("articles.identity.day")).toBeUndefined();
      },
      { ...held, identityFetch: web.identityFetch },
    );
  });

  it("makes no lookup while Wikipedia asked for a pause, and the page is written without an identity", async () => {
    const { model } = knowing(false);
    const clock = { at: AT };
    const rest = new WikipediaRest(() => clock.at);
    const asked: string[] = [];
    const busy: GuardedFetch = async (url) => {
      asked.push(url);
      return { url, status: 429, contentType: "application/json", body: new Uint8Array(), truncated: false };
    };
    await withRig(
      "articles-identity-rest",
      model,
      async (rig) => {
        await about(rig, lisbon);
        await about(rig, { name: "Porto", kind: "place" });
        await due(rig);
        // the first search answered 429: the second page asked nothing, and both are written without an identity
        expect(asked).toHaveLength(1);
        expect(rest.resting()).toBe(true);
        expect(await articleOf(rig, "place/lisbon")).not.toContain(phrase);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ made: 2, identity_web: 0 });
      },
      { ...held, identityFetch: () => rest.held(busy) },
    );
  });

  it("looks up nothing, and asks nothing, for a page that is not a public one: a person, a pet, a possessive, a being's name", async () => {
    const { model, identity } = knowing(false);
    const web = wikipedia();
    await withRig(
      "articles-identity-private",
      model,
      async (rig) => {
        await about(rig, ANA);
        await about(rig, REX);
        await about(rig, { name: "Mum's place", kind: "place" });
        await about(rig, { name: "Rex Park", kind: "place" });
        await due(rig);
        expect(await rig.pages.get({ address: "person/ana" })).toBeDefined();
        expect(await rig.pages.get({ address: "pet/rex" })).toBeDefined();
        expect(identity).toEqual([]);
        expect(web.asked).toEqual([]);
        expect(articlesLogs(rig).at(-1)).toMatchObject({ identity_known: 0, identity_web: 0, identity_none: 0, identity_lookups: 0 });
      },
      { ...held, identityFetch: web.identityFetch },
    );
  });

  it("looks up nothing when the person turns keeping off while the page is being written: the check at the search stops it", async () => {
    const off: { turn?: () => void } = {};
    const { model, identity } = knowing(false, { whileAsked: () => off.turn?.() });
    const web = wikipedia();
    await withRig(
      "articles-identity-keeping-off",
      model,
      async (rig) => {
        await about(rig, lisbon);
        off.turn = () => {
          rig.setting.read = { state: "set", keeping: { remember: false, say: true, leaveOut: [], at: AT, version: 1 } };
        };
        await due(rig);
        // the model was asked (keeping was on when the pass began) and said it did not know; the search then found keeping off
        expect(identity).toHaveLength(1);
        expect(web.asked).toEqual([]);
        expect(await articleOf(rig, "place/lisbon")).not.toContain(phrase);
      },
      { ...held, identityFetch: web.identityFetch },
    );
  });

  it("looks up nothing when the model says the page is the person's own or it is unsure, or for a project or an event", async () => {
    const web = wikipedia();
    for (const why of ["own", "unsure"]) {
      const { model } = knowing(false, { why });
      await withRig(
        `articles-identity-why-${why}`,
        model,
        async (rig) => {
          await about(rig, lisbon);
          await due(rig);
          expect(web.asked).toEqual([]);
          expect(articlesLogs(rig).at(-1)).toMatchObject({ made: 1, identity_none: 1, identity_lookups: 0 });
        },
        { ...held, identityFetch: web.identityFetch },
      );
    }
    for (const kind of ["project", "event"] as const) {
      const { model } = knowing(false);
      await withRig(
        `articles-identity-kind-${kind}`,
        model,
        async (rig) => {
          await about(rig, { name: "Nightjar", kind });
          await due(rig);
          expect(web.asked).toEqual([]);
        },
        { ...held, identityFetch: web.identityFetch },
      );
    }
  });
});

describe("the person's start date", () => {
  const row = (note: number, day = "2026-11-13") => `[fact member_since]: <${day} [^n${note}]>`;

  it("is one row of the box, cited to the starter note, set by code and only once", () => {
    const written = "Nora is a person.[^n3]";
    expect(withStartDate(written, "2026-11-13", 1)).toBe(`${row(1)}\n\n${written}`);
    const boxed = ["[fact job]: <Nurse [^n3]>", "", "Nora."].join("\n");
    expect(withStartDate(boxed, "2026-11-13", 1)).toBe(`${row(1)}\n${boxed}`);
    expect(withStartDate(withStartDate(written, "2026-11-13", 1), "2026-11-14", 1)).toContain("2026-11-13");
    expect(withStartDate(written, undefined, 1)).toBe(written);
  });
});
