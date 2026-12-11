// A paste's pages, in workerd, with a scripted second writer: once a paste's reading kept facts, the pages it touched are written again as articles,
// the person's own first, on what the import's allowance has left and never on the day's article money; the person's own page stops being the seed's
// two sentences and reads as an article (a lead, sections by topic, a box) with their wife and children in its box, linked both ways, and a Family
// section where the writer left them out; a page the person wrote stays as they wrote it. Where the pages can't be written so (too little left of
// the allowance among them), and after a rebuild for what it did not reach, they come due for the article pass as before. The reading hands the
// pages what it left of the import's ceiling. And a new person's seed pages do not count as pages: their first facts are written within minutes.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SUPPORT_INSTRUCTION } from "@sylo/loop/article-grounding";
import { IMPORT_CEILING, importChunks } from "@sylo/loop/extract";
import { FAMILY_SECTION_TITLE } from "@sylo/loop/page-family";
import { BOX_INSTRUCTION, DRAFT_INSTRUCTION, EDITOR_INSTRUCTION, REVISE_INSTRUCTION, SECTION_INSTRUCTION } from "@sylo/loop/page-writer";
import type { ExternalRuns } from "@sylo/loop/runs";
import type { KeepingRead, NoteStore, NoteSubject, PageStore } from "@sylo/loop/store";
import { deriveArticle } from "@sylo/mepedia/article";
import { splitSentences } from "@sylo/mepedia/sentences";
import { describe, expect, it, vi } from "vitest";
import type { ImportAccess, ImportGuard } from "./account-spend.ts";
import { IMPORT_PAGES_FLOOR_CALLS, IMPORT_PAGES_FLOOR_USD, IMPORT_PAGES_LIFE_MS, ImportPages, type ImportPagesHost } from "./import-pages.ts";
import { ImportReading } from "./import-read.ts";
import type { LogEvent, LogFields } from "./log.ts";
import { nextNight } from "./mepedia-desk.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import type { AnnouncingNotes } from "./notes.ts";
import { ARTICLE_QUIET_MS, ArticlesDesk, type ArticlesHost, type RebuildAnswer, type RebuildLimits } from "./page-articles.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const AT = Date.UTC(2026, 10, 17, 18, 52, 0);
const SOURCE = "srcPasteAAAAAAAAAAAAAA";
const LENA: NoteSubject = { name: "Lena", kind: "person" };
const ADA: NoteSubject = { name: "Ada Brandt", kind: "person" };
const THEO: NoteSubject = { name: "Theo", kind: "person" };
const FELIX: NoteSubject = { name: "Felix", kind: "person" };
const SEED_LEAD = "Mira is the main user of Maxi.";

/** A block of a request, read back from its fence. */
function block(user: string, tag: string): unknown {
  const match = user.match(new RegExp(`<${tag}>\\n(.*?)\\n</${tag}>`, "su"));
  return match === null ? undefined : JSON.parse(match[1] ?? "null");
}

/** A note as an article's sentence: said of the person by name (on the person's own page, by the token the store reads with the name held), ending in its full stop, citing it. */
function sentence(note: { readonly ref: string; readonly text: string }, own = false): string {
  const said = note.text
    .replace(/\byour\b/gu, own ? "{user}'s" : "Mira's")
    .replace(/\bYou\b/gu, own ? "{user}" : "Mira")
    .replace(/\bMira\b/gu, own ? "{user}" : "Mira")
    .replace(/\.$/u, "");
  return `${said}.[^${note.ref}]`;
}

/** The titles a fake editor gives a note: by what it says, as an editor groups by topic. */
function titleOf(text: string): string {
  if (/\b(?:works|job|company|product)\b/u.test(text)) {
    return "Career";
  }
  if (/\b(?:wants|plans|saves|goal)\b/u.test(text)) {
    return "Plans and goals";
  }
  if (/\b(?:reads|loves|enjoys|plays)\b/u.test(text)) {
    return "Interests";
  }
  return "Life";
}

/**
 * A second writer that plans by topic, leaves the family out of the person's own page (as the owner's page came out), and writes each sentence from its
 * note; the filing step and the checks find nothing. Counts its calls.
 */
function writer(): { readonly model: LabelModel; readonly calls: { count: number } } {
  const calls = { count: 0 };
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one scripted answer for each instruction a pass sends
  const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
    calls.count += 1;
    const notes = ((block(user, "notes") as { ref: string; fact: string }[] | undefined) ?? []).map((note) => ({ ref: note.ref, text: note.fact }));
    const subject = block(user, "subject") as { owner?: boolean; name?: string } | undefined;
    const own = subject?.owner === true;
    if (system.startsWith(EDITOR_INSTRUCTION)) {
      const family = notes.filter((note) => own && /\b(?:wife|kids|child)\b/u.test(note.text));
      const rest = notes.filter((note) => !family.includes(note));
      const titles = [...new Set(rest.map((note) => titleOf(note.text)))];
      const sections =
        rest.length < 5
          ? []
          : titles.map((title) => ({ title, story: title, refs: rest.filter((note) => titleOf(note.text) === title).map((note) => note.ref) }));
      const plan = {
        pronouns: {},
        definition: own ? "{user} is a product manager." : `${subject?.name ?? "Mira"} is a person in Mira's life.`,
        lead_points: titles,
        sections,
        omit: family.map((note) => note.ref),
      };
      return { text: JSON.stringify(plan), costUsd: 0.001 };
    }
    if (system.startsWith(DRAFT_INSTRUCTION)) {
      const outline = block(user, "outline") as { sections: { title: string; refs: string[] }[]; omit?: string[] };
      const omitted = new Set(outline.omit ?? []);
      const byRef = new Map(notes.map((note) => [note.ref, note]));
      // the lead summarises each section of a topic by its first fact, as a lead summarises the body; a short page's by its first facts
      const topics = outline.sections.filter((section) => section.title !== "Life").flatMap((section) => byRef.get(section.refs[0] ?? "") ?? []);
      const lead = (topics.length > 0 ? topics : notes.filter((note) => !omitted.has(note.ref)).slice(0, 3)).map((note) => sentence(note, own)).join(" ");
      const sections = outline.sections.map(
        (section) =>
          `## ${section.title}\n\n${section.refs
            .flatMap((ref) => byRef.get(ref) ?? [])
            .map((note) => sentence(note, own))
            .join(" ")}`,
      );
      return { text: [lead, ...sections].join("\n\n"), costUsd: 0.001 };
    }
    if (system.startsWith(SECTION_INSTRUCTION)) {
      // the person's own page asks one call for each section, only its notes: each is told in a sentence of its own
      return { text: notes.map((note) => sentence(note, own)).join(" "), costUsd: 0.001 };
    }
    if (system.startsWith(REVISE_INSTRUCTION)) {
      return { text: `FAULTS\n- none\nARTICLE\n${String(block(user, "draft"))}`, costUsd: 0.001 };
    }
    if (system === BOX_INSTRUCTION) {
      return { text: "", costUsd: 0.001 };
    }
    if (system === SUPPORT_INSTRUCTION) {
      return { text: '{"verdicts":[]}', costUsd: 0.001 };
    }
    // the filing step, its second look, the rulings and the consistency read: nothing to change
    return { text: '{"filed":[],"new":[],"r":[],"clashes":[],"rulings":[]}', costUsd: 0.001 };
  };
  return { model, calls };
}

interface Rig {
  readonly host: ArticlesHost;
  readonly desk: ArticlesDesk;
  readonly notes: NoteStore;
  readonly pages: PageStore;
  readonly storage: DurableObjectStorage;
  readonly clock: { at: number };
  readonly logs: Record<string, unknown>[];
  readonly filed: { count: number };
}

async function withRig<T>(name: string, hostModel: LabelModel, run: (rig: Rig) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    // the person's name, which the gate reads a fact said of them by
    await store.profile.set({ name: "Qxwren", character: "hedgehog", at: AT, personName: "Mira" });
    const clock = { at: AT };
    const logs: Record<string, unknown>[] = [];
    const host: ArticlesHost = {
      log: (event: LogEvent, fields: LogFields) => logs.push({ event, ...fields }),
      storage: state.storage,
      notes: store.notes,
      pages: store.pages,
      keeping: async () => ({ state: "default" }) as KeepingRead,
      names: () => ({ person: "Mira" }),
      marker: () => "store-1",
      serialize: (task) => task(),
      tell: async () => undefined,
      model: () => hostModel,
      ready: () => true,
      busy: () => false,
      wakeAt: () => undefined,
      failed: (error) => {
        throw error;
      },
      now: () => clock.at,
      nightly: () => true,
      zone: () => "UTC",
      held: async () => ({ writer: 2 as const }),
    };
    return run({ host, desk: new ArticlesDesk(host), notes: store.notes, pages: store.pages, storage: state.storage, clock, logs, filed: { count: 0 } });
  });
}

/** The guard a deep import's calls are made on, reduced to its ledger: every call booked onto it, refused once it is spent. */
function guardOn(access: ImportAccess): ImportGuard {
  const limit = () => {
    const held = access.ledger();
    return held !== undefined && held.usd < held.capUsd && held.calls < held.capCalls ? undefined : ("allowance" as const);
  };
  return {
    category: "imports",
    limit,
    allows: () => limit() === undefined,
    allowsOwn: () => limit() === undefined,
    record: (usd: number, calls = 1) => access.book(usd, calls),
  } as unknown as ImportGuard;
}

/** A paste's pages over a desk: the import's models are `model` on the import's guard. */
function pagesOf(rig: Rig, model: LabelModel, over: Partial<ImportPagesHost> = {}): ImportPages {
  return new ImportPages({
    log: (event, fields) => rig.logs.push({ event, ...fields }),
    storage: rig.storage,
    now: () => rig.clock.at,
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
    money: {
      guard: guardOn,
      models: (guard) => {
        const booked: LabelModel = async (request) => {
          const answer = await model(request);
          guard.record(answer.costUsd);
          return answer;
        };
        return { read: booked, background: booked, turn: booked };
      },
      rebuild: (limits: RebuildLimits) => rig.desk.rebuild(limits),
    },
    rebuilding: (source) => rig.desk.importRebuilding(source),
    written: (source) => rig.desk.importWritten(source),
    filed: () => {
      rig.filed.count += 1;
      // as the object's own does: the article pass comes due within minutes
      rig.desk.soon("now");
    },
    ...over,
  });
}

/** What a paste brought in about the person, their family and others (made-up people): fifty-odd facts, each citing the source. */
async function pasted(notes: NoteStore): Promise<void> {
  const keep = (text: string, about: readonly NoteSubject[] = [], extra: Record<string, unknown> = {}) =>
    notes.add(text, AT, {
      outside: false,
      by: "import",
      sources: [{ source: SOURCE, quote: text.slice(0, 40) }],
      importance: 0.6,
      ...(about.length === 0 ? {} : { about }),
      ...extra,
    });
  await keep("Lena is Mira's wife.", [LENA], { importance: 0.9, claim: "person" });
  await keep("Mira has two kids, Ada Brandt and Theo.", [ADA, THEO], { importance: 0.9, claim: "person", key: "child", value: "Ada Brandt" });
  for (const text of ["Lena keeps bees.", "Lena collects old maps.", "Lena bakes bread on Fridays.", "Lena runs on Sundays."]) {
    await keep(text, [LENA]);
  }
  for (const text of ["Ada Brandt started school in 2024.", "Ada Brandt learns the violin.", "Ada Brandt loves horses.", "Ada Brandt reads every night."]) {
    await keep(text, [ADA]);
  }
  for (const text of ["Theo is in kindergarten.", "Theo loves drawing dinosaurs.", "Theo sleeps with a blue rabbit."]) {
    await keep(text, [THEO]);
  }
  for (const text of ["Felix is a colleague of Mira's.", "Felix lives in Montreal.", "Felix plays chess."]) {
    await keep(text, [FELIX]);
  }
  const own = [
    "Mira works as a product manager.",
    "Mira works on payments products.",
    "Mira runs a company that builds tools for clinics.",
    "Mira works remotely three days a week.",
    "Mira wants products that earn recurring revenue.",
    "Mira plans to run a marathon in 2027.",
    "Mira saves for a house in Toronto.",
    "Mira wants to learn Spanish.",
    "Mira plans a trip to Lisbon in 2027.",
    "Mira reads about urban design.",
    "Mira loves jazz.",
    "Mira enjoys long walks.",
    "Mira plays tennis on weekends.",
    "Mira reads science fiction.",
    "Mira lives in Toronto.",
    "Mira was born in 1990.",
    "Mira speaks French and English.",
    "Mira cycles to the office.",
  ];
  // their work, then plans, then tastes, then the rest, typed so
  const claims = [...Array(4).fill("project"), ...Array(5).fill("plan"), ...Array(5).fill("preference"), ...Array(4).fill("state")];
  for (const [at, text] of own.entries()) {
    await keep(text, [], { claim: claims[at] });
  }
  // and again in other words, as a long paste says things twice: fifty-odd lines in all
  for (const text of own.slice(0, 16)) {
    await keep(text.replace(/^Mira /u, "Mira also says she "), [], { importance: 0.4 });
  }
}

describe("a paste's pages", () => {
  it("writes the person's own page as an article after an import, with their family in its box and a section, linked both ways", async () => {
    const { model } = writer();
    const hostNever: LabelModel = async () => {
      throw new Error("the day's article model was called");
    };
    await withRig("paste-pages-article", hostNever, async (rig) => {
      // the person's own page as the seed wrote it, settled as the seed settles it
      const role = await rig.notes.add("Mira is the main user of Maxi.", AT - 3_600_000, { outside: false, by: "sylo", importance: 0.9 });
      const started = await rig.notes.add("Mira started using Sylo on Nov 17.", AT - 3_600_000, { outside: false, by: "sylo", importance: 0.9 });
      const seeded = await rig.pages.write(
        { subject: "you" },
        `${SEED_LEAD}[^n${role.id}] Mira started using Sylo on Nov 17.[^n${started.id}]`,
        0,
        { outside: false, by: "sylo" },
        AT,
      );
      expect(seeded.outcome).toBe("done");
      // the starter note that says whose Sylo it is, which the person's composed first sentence cites
      rig.storage.kv.put("mepedia.seed.made", { you: { role: role.id, started: started.id }, sylo: {}, guide: {}, pages: [] });
      await pasted(rig.notes);
      // a page the person wrote themselves, which the import's facts touch
      const felixFact = (await rig.notes.list({ limit: 200 })).find((note) => note.text === "Felix lives in Montreal.");
      const theirs = `Felix is my colleague from the Montreal office.[^n${felixFact?.id}]`;
      await rig.pages.write({ subject: FELIX }, theirs, 0, { outside: false, by: "you" }, AT);

      const pages = pagesOf(rig, model);
      await pages.owe(SOURCE, { usd: 0.9, calls: 180 });
      expect(rig.logs.find((line) => line.event === "import.pages")).toMatchObject({ outcome: "started" });
      for (let alarm = 0; alarm < 40 && pages.pending(); alarm++) {
        rig.clock.at += ARTICLE_QUIET_MS + 1;
        await pages.alarm();
        await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      }
      expect(pages.pending()).toBe(false);
      expect(rig.logs.filter((line) => line.event === "import.pages").at(-1)).toMatchObject({ outcome: "written", started: true });
      expect(Number(rig.logs.filter((line) => line.event === "import.pages").at(-1)?.pages)).toBeGreaterThan(0);
      // and the article pass comes due after it, for any page its money did not reach
      expect(rig.filed.count).toBe(1);

      const own = await rig.pages.get({ address: "person/you" });
      const derived = deriveArticle(own?.article ?? "");
      expect(derived.ok).toBe(true);
      // a lead that says who they are (the scripted writer's first sentence is no definition, so the person's own one stands: the first sentence is composed from the starter
      // note that says whose Sylo it is), and sections by topic
      expect(derived.lead).toContain("main user of");
      expect(splitSentences(derived.lead).length).toBeGreaterThanOrEqual(1);
      // the person's own page has a closed set of sections: what the editor titled by topic is placed under Career, and what is about their life under Personal life
      expect(derived.sections.map((section) => section.title)).toEqual(expect.arrayContaining(["Career", "Personal life"]));
      expect(derived.citations.length).toBeGreaterThan(20);
      // the family, though the writer left it out: the box, the links and a section
      const fact = (key: string) => derived.facts.find((each) => each.predicate === key)?.value;
      expect(fact("partner")).toBe("[[person/lena|Lena]]");
      expect(fact("children")).toContain("[[person/ada-brandt|Ada Brandt]]");
      expect(fact("children")).toContain("Theo");
      const linked = derived.links.filter((link) => link.origin === "row").map((link) => `${link.relation} ${link.target.type}/${link.target.slug}`);
      expect(linked).toEqual(expect.arrayContaining(["partner-of person/lena", "parent-of person/ada-brandt"]));
      expect(derived.sections.find((section) => section.title === FAMILY_SECTION_TITLE)?.text).toContain("is Mira's wife.");

      // her page says who she is to the person and links back
      const lena = deriveArticle((await rig.pages.get({ address: "person/lena" }))?.article ?? "");
      expect(lena.facts.find((each) => each.predicate === "subject_connection")?.value).toBe("Mira's wife");
      expect(lena.links.find((link) => link.origin === "row")).toMatchObject({ relation: "partner-of", target: { type: "person", slug: "you" } });
      const ada = deriveArticle((await rig.pages.get({ address: "person/ada-brandt" }))?.article ?? "");
      expect(ada.links.find((link) => link.origin === "row")?.relation).toBe("child-of");

      // the page the person wrote is as they wrote it
      expect(await rig.pages.get({ address: "person/felix" })).toMatchObject({ by: "you", article: theirs });
      // and all of it on the import's own allowance: the day's article money is untouched
      expect(rig.storage.kv.get("articles.day")).toBeUndefined();
    });
  }, 120_000);

  it("writes the person's own page within minutes on the day's money when the import left too little of its own", async () => {
    const { model } = writer();
    await withRig("paste-pages-little-left", model, async (rig) => {
      const role = await rig.notes.add("Mira is the main user of Maxi.", AT - 3_600_000, { outside: false, by: "sylo", importance: 0.9 });
      const seed = `${SEED_LEAD}[^n${role.id}]`;
      await rig.pages.write({ subject: "you" }, seed, 0, { outside: false, by: "sylo" }, AT);
      rig.storage.kv.put("mepedia.seed.made", { you: { role: role.id }, sylo: {}, guide: {}, pages: [] });
      await pasted(rig.notes);
      // a big paste that spent almost all of its allowance (or was cut at its calls)
      const pages = pagesOf(rig, model);
      await pages.owe(SOURCE, { usd: 0.02, calls: 5 });
      expect(pages.pending()).toBe(false);
      expect(rig.filed.count).toBe(1);
      expect(rig.storage.kv.get("articles.rebuild")).toBeUndefined();
      rig.clock.at += ARTICLE_QUIET_MS;
      await rig.desk.alarm(rig.clock.at + 13 * 60_000);
      const own = await rig.pages.get({ address: "person/you" });
      expect(own?.article).not.toBe(seed);
      expect(deriveArticle(own?.article ?? "").facts.find((each) => each.predicate === "partner")?.value).toContain("Lena");
    });
  }, 120_000);

  it("leaves the pages to the article pass where they can't be written on the import's allowance", async () => {
    const { model } = writer();
    await withRig("paste-pages-fallback", model, async (rig) => {
      // no models: the article pass, as before
      const none = pagesOf(rig, model, { money: { guard: guardOn, models: () => undefined, rebuild: (limits) => rig.desk.rebuild(limits) } });
      await none.owe(SOURCE, { usd: 0.5, calls: 100 });
      expect(none.pending()).toBe(false);
      expect(rig.filed.count).toBe(1);
      // nothing left of the allowance, or too little for the person's own page
      await pagesOf(rig, model).owe(SOURCE, { usd: 0, calls: 100 });
      expect(rig.filed.count).toBe(2);
      await pagesOf(rig, model).owe(SOURCE, { usd: IMPORT_PAGES_FLOOR_USD - 0.01, calls: 100 });
      await pagesOf(rig, model).owe(SOURCE, { usd: 0.5, calls: IMPORT_PAGES_FLOOR_CALLS - 1 });
      expect(rig.filed.count).toBe(4);
      // nothing to write
      const nothing = pagesOf(rig, model, {
        money: {
          guard: guardOn,
          models: () => ({ read: model, background: model, turn: model }),
          rebuild: async (): Promise<RebuildAnswer> => ({ started: false, why: "nothing" }),
        },
      });
      await nothing.owe(SOURCE, { usd: 0.5, calls: 100 });
      expect(rig.filed.count).toBe(5);
      // another rebuild going: waited for, then left to the article pass when the pages' life is out
      const busy = pagesOf(rig, model, {
        money: {
          guard: guardOn,
          models: () => ({ read: model, background: model, turn: model }),
          rebuild: async (): Promise<RebuildAnswer> => ({ started: false, why: "running" }),
        },
      });
      await busy.owe(SOURCE, { usd: 0.5, calls: 100 });
      expect(busy.pending()).toBe(true);
      expect(rig.filed.count).toBe(5);
      rig.clock.at += IMPORT_PAGES_LIFE_MS;
      await busy.alarm();
      expect(busy.pending()).toBe(false);
      expect(rig.filed.count).toBe(6);
      // a rebuild that started and wrote nothing is logged so, and its pages come due all the same
      const empty = pagesOf(rig, model, {
        money: {
          guard: guardOn,
          models: () => ({ read: model, background: model, turn: model }),
          rebuild: async (): Promise<RebuildAnswer> => ({ started: true, pages: 3 }),
        },
        rebuilding: () => false,
        written: () => 0,
      });
      await empty.owe(SOURCE, { usd: 0.5, calls: 100 });
      expect(empty.pending()).toBe(true);
      await empty.alarm();
      expect(empty.pending()).toBe(false);
      expect(rig.filed.count).toBe(7);
      expect(rig.logs.filter((line) => line.event === "import.pages").map((line) => line.outcome)).toEqual([
        "unavailable",
        "too_little",
        "too_little",
        "too_little",
        "nothing",
        "expired",
        "started",
        "none_written",
      ]);
    });
  });
});

describe("a new person's seed pages", () => {
  it("are no pages yet: their first facts are written within minutes, and a page a pass wrote makes the next change wait for the night", async () => {
    const { model } = writer();
    await withRig("paste-pages-seeded", model, async (rig) => {
      const role = await rig.notes.add("Mira is the main user of Maxi.", AT, { outside: false, by: "sylo", importance: 0.9 });
      const made = await rig.pages.write({ subject: "you" }, `${SEED_LEAD}[^n${role.id}]`, 0, { outside: false, by: "sylo" }, AT);
      if (made.outcome !== "done") {
        throw new Error("the seed page was not made");
      }
      await rig.desk.settled([made.page.id]);
      const wakes: number[] = [];
      const desk = new ArticlesDesk({ ...rig.host, wakeAt: (at) => wakes.push(at) });
      await rig.notes.add("Lena is Mira's wife.", AT, { outside: false, by: "sylo", about: [LENA], importance: 0.9 });
      desk.soon();
      expect(wakes.at(-1)).toBe(AT + ARTICLE_QUIET_MS);
      // a pass writes the person's page: from then on a change waits for 04:00
      rig.clock.at += ARTICLE_QUIET_MS;
      await desk.alarm(rig.clock.at + 13 * 60_000);
      expect((await rig.pages.get({ address: "person/you" }))?.article).not.toBe(`${SEED_LEAD}[^n${role.id}]`);
      // the pass made her page too, which the person's page names: one pass more links it, and then nothing is due
      expect(rig.logs.filter((line) => line.event === "pages.articles").at(-1)).toMatchObject({ outcome: "more" });
      rig.clock.at += ARTICLE_QUIET_MS;
      await desk.alarm(rig.clock.at + 13 * 60_000);
      expect(rig.logs.filter((line) => line.event === "pages.articles").at(-1)).toMatchObject({ outcome: "done", written: 1 });
      expect(deriveArticle((await rig.pages.get({ address: "person/you" }))?.article ?? "").facts.find((each) => each.predicate === "partner")?.value).toBe(
        "[[person/lena|Lena]]",
      );
      await rig.notes.add("Mira lives in Toronto.", rig.clock.at, { outside: false, by: "sylo", importance: 0.9 });
      desk.soon();
      expect(wakes.at(-1)).toBe(nextNight(rig.clock.at, "UTC"));
    });
  });
});

describe("a paste's reading and its pages", () => {
  it("owes the pages what the reading left of the import's allowance, and they are asked for on it", async () => {
    const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
    await runInDurableObject(persons.get(persons.idFromName(`paste-pages-reading-${crypto.randomUUID()}`)), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const clock = { at: AT };
      const lines = Array.from({ length: 3 }, (_, at) => `I keep favourite thing number ${at + 1} on my shelf.`).join("\n");
      const read = { calls: 0, usd: 0 };
      const ask: LabelModel = async (request): Promise<LabelAnswer> => {
        read.calls += 1;
        read.usd += 0.004;
        const chunk = JSON.parse(request.user.match(/<text>\n(.*?)\n<\/text>/su)?.[1] ?? '""') as string;
        const facts = [...chunk.matchAll(/I keep favourite thing number \d+ on my shelf\./gu)].map((match) => ({
          text: match[0],
          about: [],
          sensitive: false,
          importance: 0.5,
          confidence: 0.9,
          quote: match[0],
        }));
        return { text: JSON.stringify({ facts, skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }), costUsd: 0.004 };
      };
      const asked: RebuildLimits[] = [];
      const filed = { count: 0 };
      const pages = new ImportPages({
        log: () => undefined,
        storage: state.storage,
        now: () => clock.at,
        wakeAt: () => undefined,
        failed: (error) => {
          throw error;
        },
        money: {
          guard: guardOn,
          models: () => ({ read: ask, background: ask, turn: ask }),
          rebuild: async (limits: RebuildLimits): Promise<RebuildAnswer> => {
            asked.push(limits);
            return { started: false, why: "nothing" };
          },
        },
        rebuilding: () => false,
        filed: () => {
          filed.count += 1;
        },
      });
      const runs: ExternalRuns = {
        open: async () => true,
        step: async () => undefined,
        hold: async () => undefined,
        end: async () => undefined,
        stop: async () => undefined,
        has: () => true,
      };
      const failures: unknown[] = [];
      const reading = new ImportReading({
        log: () => undefined,
        storage: state.storage,
        sources: store.sources,
        notes: store.notes,
        announcing: () => ({ step: (task: (notes: Pick<NoteStore, "add" | "edit">) => Promise<unknown>) => task(store.notes) }) as unknown as AnnouncingNotes,
        keeping: async () => ({ state: "default" }),
        now: () => clock.at,
        ready: () => true,
        serialize: (task) => task(),
        failed: (error) => failures.push(error),
        runs: () => runs,
        model: () => ask,
        accountDay: () => true,
        wakeAt: () => undefined,
        changed: () => undefined,
        filed: () => {
          filed.count += 1;
        },
        pages: (paste, left) => pages.owe(paste, left),
      });
      const source = (await store.sources.sourceFor({ kind: "import", batch: "paste-pages-reading", from: "chatgpt" }, AT)).source;
      store.sources.bodies.keep(source, lines, AT);
      const chunked = importChunks(lines);
      if (chunked.outcome !== "chunks") {
        throw new Error("the body didn't cut");
      }
      reading.begin({ source, runId: "import-paste-pages", from: "chatgpt", chunks: chunked.chunks.length, at: AT });
      for (let alarm = 0; alarm < 10 && reading.pending(); alarm++) {
        await reading.alarm(clock.at + 15 * 60_000);
        clock.at += 60_000;
      }
      expect(failures).toEqual([]);
      expect(reading.pending()).toBe(false);
      expect(read.calls).toBeGreaterThan(0);
      // the rebuild was asked for on what the reading left of the import's ceiling, and nothing more
      expect(asked).toHaveLength(1);
      expect(asked[0]?.id).toBe(source);
      expect(asked[0]?.touched).toBe(true);
      expect(asked[0]?.calls).toBe(IMPORT_CEILING.calls - read.calls);
      expect(asked[0]?.usd).toBeCloseTo(IMPORT_CEILING.usd - read.usd, 9);
      // nothing to write there: the article pass, once
      expect(filed.count).toBe(1);
    });
  });
});
