// The articles your Sylo keeps, on the pages the notes make (./articles over ./live, under ./noted), driven through src/core's real chat
// store and the pretend Sylo's notes and pages (../noted/pretend, ./pretend-pages): which pages carry an article and which stay their notes,
// an article read when a page is shown and read again when it changes, the store's own parser on what is drawn, the person's edit and each
// answer it can get (done, changed with the draft kept, gone, every refusal with its line), a removal that leaves the notes, and drafts
// that go with the store they were written against.

import { slugify } from "@sylo/mepedia/address";
import { deriveArticle } from "@sylo/mepedia/article";
import { type NoteSubject, PAGE_RECEIPTS_MINOR, SOURCES_MINOR } from "@sylo/protocol/client/frames";
import { subjectKey } from "@sylo/protocol/client/keeping";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { LiveNoted } from "../noted/live";
import { type PretendNote, PretendSylo } from "../noted/pretend";
import { YOU } from "../types";
import { ArticlePages, READS_AHEAD_AT_ONCE } from "./articles";
import { DRAWN, keyedPageIds, pageId } from "./derive";
import { LivePages } from "./live";
import { ARTICLE_PARTS, NotedPages } from "./noted";
import { type PretendPage, PretendPages } from "./pretend-pages";
import { keyOfPage } from "./written";
import { editOver, refusalOf } from "./written-view";

const AT = Date.UTC(2026, 9, 14, 9, 41, 0);
const MINUTE = 60_000;
const ANA: NoteSubject = { name: "Ana", kind: "person" };
const CASA: NoteSubject = { name: "Casa Lume", kind: "place" };
const LISBON: NoteSubject = { name: "Lisbon in May", kind: "event" };

const KEPT: readonly PretendNote[] = [
  { text: "Ana likes the back room at Casa Lume", ago: 5 * MINUTE, about: [ANA, CASA], by: "you" },
  { text: "Ana is vegetarian", ago: 60 * MINUTE, about: [ANA] },
  { text: "Lisbon in May needs booking a month ahead", ago: 120 * MINUTE, about: [LISBON], by: "you" },
  { text: "Takes coffee black", ago: 180 * MINUTE },
];

/** Ana's page: a row citing her oldest note, a link to Casa Lume, a lead and a section. Notes are numbered oldest first: 3 and 4 are hers. */
const ANA_PAGE: PretendPage = {
  subject: ANA,
  article: (notes) => {
    const [newest, oldest] = notes.about("Ana");
    return `[fact diet]: <Vegetarian [^n${oldest}]>\n[link knows]: <place/casa-lume [^n${newest}]>\n\nAna is a friend.[^n${oldest}] She likes [[place/casa-lume|Casa Lume]].[^n${newest}]\n\n## Food\n\nNo meat.[^n${oldest}]`;
  },
  by: "sylo",
  ago: 30 * MINUTE,
};

async function signedIn(
  pages: readonly PretendPage[] = [ANA_PAGE],
  options: { notes?: readonly PretendNote[]; readAhead?: number; idOf?: (key: string) => string; minor?: number } = {},
) {
  const sylo = new PretendSylo({ now: () => Date.now(), notes: options.notes ?? KEPT, minor: options.minor ?? PAGE_RECEIPTS_MINOR });
  const kept = new PretendPages(sylo, { now: () => Date.now(), pages });
  let ids = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
  let ops = 0;
  const newId = () => `op-${++ops}`;
  const noted = new LiveNoted({ newId, handOver: async () => "shared" });
  const live = new LivePages({ newId });
  noted.link(chat);
  live.link(chat);
  const idOf = options.idOf ?? pageId;
  const articles = new ArticlePages(live, { idOf, ...(options.readAhead === undefined ? {} : { readAhead: options.readAhead }) });
  const notedPages = new NotedPages(noted, { idOf, articles });
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  vi.setSystemTime(AT);
  sylo.latest?.open();
  const unwatch = notedPages.subscribe(() => undefined);
  await settled();
  // a page by its subject as names are compared: its name on screen is its newest note's spelling
  const page = (name: string) => notedPages.getState().pages.find((each) => subjectKey(each.name) === subjectKey(name));
  return { sylo, kept, chat, noted, live, articles, pages: notedPages, page, unwatch };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

const settled = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

describe("which pages carry an article", () => {
  test("the parts an article makes true are on; a page is read when shown, and a page your Sylo keeps no article for stays its facts", async () => {
    const t = await signedIn();
    expect(t.pages.has).toEqual(ARTICLE_PARTS);
    expect(t.pages.articles).toBe(t.articles);
    const ana = t.page("Ana");
    const casa = t.page("Casa Lume");
    if (ana === undefined || casa === undefined) throw new Error("no pages");
    // listed, not read: nothing is drawn from it until a screen shows the page
    expect(ana.article).toBeUndefined();
    expect(t.articles.standing(ana.id)).toEqual({ kind: "unread", why: "unknown" });
    expect(t.articles.standing(casa.id)).toEqual({ kind: "none" });
    expect(t.articles.standing(YOU)).toEqual({ kind: "none" });
    const unshow = t.articles.show(ana.id);
    expect(t.articles.standing(ana.id)).toEqual({ kind: "reading" });
    await settled();
    const read = t.page("Ana")?.article;
    expect(read?.read.title).toBe("Ana");
    expect(t.articles.standing(ana.id)).toMatchObject({ kind: "read", read: read?.read });
    // the store's own parser, once: the same facts, links, sections and citations it reads
    const store = deriveArticle(read?.read.article ?? "");
    expect(read?.derived.facts).toEqual(store.facts);
    expect(read?.derived.links).toEqual(store.links);
    expect(read?.derived.sections).toEqual(store.sections);
    expect(read?.derived.citations).toEqual(store.citations);
    expect(read?.targets.get("place/casa-lume")).toBe(casa.id);
    expect(t.page("Ana")?.links).toEqual([{ to: casa.id, label: "Knows" }]);
    expect(t.page("Ana")?.lead?.[0]).toEqual({ text: "Ana is a friend." });
    // nothing of it on any other page
    expect(t.page("Casa Lume")?.article).toBeUndefined();
    expect(t.page("Lisbon in May")?.article).toBeUndefined();
    unshow();
    t.unwatch();
  });

  test("an article changed elsewhere is read again while shown, and one removed elsewhere leaves the page its facts", async () => {
    const t = await signedIn();
    const id = t.page("Ana")?.id ?? "";
    t.articles.show(id);
    await settled();
    const store = t.kept.pageOf(ANA)?.page ?? "";
    t.kept.elsewhereWrites(store, "Ana moved to Porto.[^n3]");
    await settled();
    expect(t.page("Ana")?.article?.read.article).toBe("Ana moved to Porto.[^n3]");
    expect(t.page("Ana")?.links).toEqual([{ to: t.page("Casa Lume")?.id }]);
    t.kept.elsewhereRemoves(store);
    await settled();
    expect(t.page("Ana")?.article).toBeUndefined();
    expect(t.page("Ana")?.lines.map((line) => line.text)).toEqual(["Ana likes the back room at Casa Lume", "Ana is vegetarian"]);
    expect(t.articles.standing(id)).toEqual({ kind: "none" });
  });

  test("a read your Sylo turns down is said as unread, and read again once the page is shown again", async () => {
    const t = await signedIn();
    const id = t.page("Ana")?.id ?? "";
    t.sylo.sealed = false;
    t.kept.holdReads = true;
    const unshow = t.articles.show(id);
    await settled();
    expect(t.articles.standing(id)).toEqual({ kind: "reading" });
    // the page went meanwhile: the read comes back gone
    t.kept.elsewhereRemoves(t.kept.pageOf(ANA)?.page ?? "");
    t.kept.release();
    await settled();
    expect(t.articles.standing(id)).toEqual({ kind: "none" });
    unshow();
  });
});

// The owner's own shape on staging (#343's pass made four articles; the pages opened showed only "Write this page"): subjects spelt as the
// notes spell them, a page your Sylo keeps titled and addressed as the edge makes it (`kind/slug`, the subject's spelling; the person's
// `person/you`), and ids keyed with the device's own key, as live-link's are.
const NOAH: NoteSubject = { name: "Noah", kind: "person" };
const SICKKIDS: NoteSubject = { name: "SickKids Toronto", kind: "place" };
const OREGO: NoteSubject = { name: "Orego", kind: "project" };
const OWNER: readonly PretendNote[] = [
  {
    text: "Noah is your friend and starts at SickKids in March",
    ago: 5 * MINUTE,
    about: [
      { name: "noah", kind: "person" },
      { name: "sickkids toronto", kind: "place" },
    ],
  },
  { text: "Noah likes the night shift", ago: 10 * MINUTE, about: [NOAH] },
  { text: "SickKids Toronto parking is on Elizabeth St and you park there", ago: 20 * MINUTE, about: [SICKKIDS] },
  { text: "SickKids Toronto visiting hours end at 8 and you visit", ago: 30 * MINUTE, about: [SICKKIDS] },
  { text: "Orego ships the beta in November and you run it", ago: 40 * MINUTE, about: [{ name: "OREGO", kind: "project" }] },
  { text: "Orego needs a privacy review you asked for", ago: 50 * MINUTE, about: [OREGO] },
  { text: "Orego runs on Cloudflare", ago: 60 * MINUTE, about: [OREGO] },
  { text: "Prefers short answers", ago: 70 * MINUTE },
  { text: "Lives in Toronto", ago: 80 * MINUTE },
  { text: "Runs on weekends", ago: 90 * MINUTE },
];
const written = (name: string) => (notes: { about(name: string): number[] }) =>
  `${name} is noted.[^n${notes.about(name)[0]}]\n\n## More\n\nStill noted.[^n${notes.about(name)[0]}]`;
const OWNER_PAGES: readonly PretendPage[] = [
  { subject: SICKKIDS, article: written("SickKids Toronto"), by: "sylo" },
  { subject: OREGO, article: written("Orego"), by: "sylo" },
  { subject: "you", article: (notes) => `You prefer short answers.[^n${notes.unfiled()[0]}]`, by: "sylo" },
];

describe("the join: a page your Sylo keeps is found on the page its subject's facts make", () => {
  test("by the subject's compared name, whatever the facts' spelling, case or spaces, and the person's own by its address", () => {
    for (const [subject, spelt] of [
      [SICKKIDS, "sickkids  toronto"],
      [OREGO, "OREGO"],
      [NOAH, " noah "],
    ] as const) {
      const listed = { address: `${subject.kind}/${slugify(subject.name)}`, title: subject.name };
      expect(keyOfPage(listed)).toBe(subjectKey(spelt));
    }
    expect(keyOfPage({ address: "person/you", title: "You" })).not.toBe(subjectKey("You"));
    expect(keyOfPage({ address: "person/you-2", title: "You" })).toBe(subjectKey("you"));
  });

  test("with keyed ids, each page shown carries its own article, and a subject with none (Noah, two facts) stays its facts", async () => {
    const t = await signedIn(OWNER_PAGES, { notes: OWNER, idOf: keyedPageIds("this device's own key") });
    for (const name of ["SickKids Toronto", "Orego", "You", "Noah"]) t.articles.show(t.page(name)?.id ?? "");
    await settled();
    expect(t.page("SickKids Toronto")?.article?.read.title).toBe("SickKids Toronto");
    expect(t.page("Orego")?.article?.read.title).toBe("Orego");
    expect(t.page("You")?.article?.read.address).toBe("person/you");
    expect(t.page("Noah")?.article).toBeUndefined();
    expect(t.articles.standing(t.page("Noah")?.id ?? "")).toEqual({ kind: "none" });
    expect(t.page("SickKids Toronto")?.lines).toHaveLength(3);
    t.unwatch();
  });
});

describe("read ahead (live-link reads the pages the globe draws)", () => {
  test("every page listed carries its article before a screen shows it: its lead, its sections, and its first sentence as its preview", async () => {
    const t = await signedIn(OWNER_PAGES, { notes: OWNER, readAhead: DRAWN, idOf: keyedPageIds("k") });
    await settled();
    const orego = t.page("Orego");
    expect(orego?.article?.derived.sections.map((section) => section.title)).toEqual(["More"]);
    expect(orego?.lead?.[0]).toEqual({ text: "Orego is noted." });
    expect(orego?.preview).toBe("Orego is noted.");
    expect(t.page("SickKids Toronto")?.article).toBeDefined();
    expect(t.page("You")?.preview).toBe("You prefer short answers.");
    // a page with no article keeps its newest note as its preview
    expect(t.page("Noah")?.preview).toBe("Noah is your friend and starts at SickKids in March");
    expect(t.kept.asked.filter((frame) => frame.type === "page_get")).toHaveLength(3);
    t.unwatch();
  });

  test("an article your Sylo writes in the background (no turn, no screen) shows on its page without a restart", async () => {
    const t = await signedIn(OWNER_PAGES, { notes: OWNER, readAhead: DRAWN });
    await settled();
    expect(t.page("Noah")?.article).toBeUndefined();
    t.kept.elsewhereWrites(t.kept.pageOf(OREGO)?.page ?? "", "Orego ships in November.[^n5]");
    t.kept.syloWrites(NOAH, "Noah works nights.[^n9]");
    await settled();
    expect(t.page("Noah")?.article?.read.article).toBe("Noah works nights.[^n9]");
    expect(t.page("Noah")?.preview).toBe("Noah works nights.");
    expect(t.page("Orego")?.article?.read.article).toBe("Orego ships in November.[^n5]");
    t.unwatch();
  });

  test("a few reads at a time, and one turned down is asked again only when its page changes", async () => {
    const many = ["A1", "A2", "A3", "A4", "A5", "A6"].map((name): NoteSubject => ({ name, kind: "person" }));
    const notes = many.map((subject, i): PretendNote => ({ text: `${subject.name} is your friend`, ago: (i + 1) * MINUTE, about: [subject] }));
    const t = await signedIn(
      many.map((subject) => ({
        subject,
        article: (kept: { about(name: string): number[] }) => `${subject.name}.[^n${kept.about(subject.name)[0]}]`,
        by: "sylo" as const,
      })),
      { notes, readAhead: DRAWN },
    );
    t.unwatch();
    await settled();
    const gets = () => t.kept.asked.filter((frame) => frame.type === "page_get").length;
    const before = gets();
    t.kept.holdReads = true;
    const unwatch = t.pages.subscribe(() => undefined);
    await settled();
    expect(gets() - before).toBe(READS_AHEAD_AT_ONCE);
    t.kept.holdReads = false;
    t.kept.release();
    await settled();
    expect(many.every((subject) => t.page(subject.name)?.article !== undefined)).toBe(true);
    unwatch();
  });

  test("turned down: not asked again until the page changes", async () => {
    const t = await signedIn(OWNER_PAGES, { notes: OWNER, readAhead: DRAWN });
    t.unwatch();
    await settled();
    t.kept.refuseRead = () => "gone";
    const unwatch = t.pages.subscribe(() => undefined);
    await settled();
    const gets = () => t.kept.asked.filter((frame) => frame.type === "page_get").length;
    const before = gets();
    t.kept.toldAgain();
    await settled();
    expect(gets()).toBe(before);
    t.kept.refuseRead = undefined;
    t.kept.elsewhereWrites(t.kept.pageOf(OREGO)?.page ?? "", "Orego ships in November.[^n5]");
    await settled();
    expect(gets()).toBe(before + 1);
    expect(t.page("Orego")?.article?.read.article).toBe("Orego ships in November.[^n5]");
    unwatch();
  });
});

describe("a read your Sylo doesn't answer with the page", () => {
  test.each([
    ["busy", { kind: "unread", why: "busy" }],
    ["no_keys", { kind: "unread", why: "locked" }],
    ["gone", { kind: "unread", why: "gone" }],
  ] as const)("a read answered %s says so, and the page is read once more when it is shown again", async (code, standing) => {
    const t = await signedIn();
    const id = t.page("Ana")?.id ?? "";
    t.kept.refuseRead = () => code;
    const unshow = t.articles.show(id);
    await settled();
    expect(t.articles.standing(id)).toEqual(standing);
    unshow();
    t.kept.refuseRead = undefined;
    t.articles.show(id);
    await settled();
    expect(t.articles.standing(id)).toMatchObject({ kind: "read" });
    expect(t.kept.asked.filter((frame) => frame.type === "page_get")).toHaveLength(2);
  });
});

describe("the person's edit", () => {
  async function editing(minor?: number) {
    const t = await signedIn([ANA_PAGE], minor === undefined ? {} : { minor });
    const id = t.page("Ana")?.id ?? "";
    t.articles.show(id);
    await settled();
    const target = t.page("Ana");
    const read = target?.article?.read;
    if (target === undefined || read === undefined) throw new Error("not read");
    return { ...t, id, target, read };
  }

  test("saved over the version drawn: done, and the page carries the new words, with what of it is the person's", async () => {
    const t = await editing();
    t.articles.save(t.target, t.read, `${t.read.article}\n\nShe cooks well.[^n3]`);
    await settled();
    expect(t.articles.doing(t.id)).toMatchObject({ kind: "done" });
    const now = t.page("Ana")?.article?.read;
    expect(now?.version).toBe(t.read.version + 1);
    expect(now?.by).toBe("you");
    expect(now?.article).toContain("She cooks well.[^n3]");
    expect(now?.pins).toBeGreaterThan(0);
    const sent = t.kept.asked.filter((frame) => frame.type === "page_edit");
    expect(sent).toEqual([expect.objectContaining({ page: t.read.page, version: t.read.version, store: t.read.store })]);
    t.articles.settle(t.id);
    expect(t.articles.doing(t.id)).toBeUndefined();
  });

  test("changed meanwhile: refused with the page as it is now drawn, and the draft kept for the person to save again", async () => {
    const t = await editing();
    const draft = `${t.read.article}\n\nMine.[^n3]`;
    t.articles.keepDraft(t.id, draft);
    t.kept.beforeOp = () => t.kept.elsewhereWrites(t.read.page, "Ana moved to Porto.[^n3]");
    t.articles.save(t.target, t.read, draft);
    await settled();
    t.kept.beforeOp = undefined;
    expect(t.articles.doing(t.id)).toEqual({ kind: "failed", why: "changed" });
    expect(refusalOf(t.articles.doing(t.id), draft, "Sylo")?.says).toMatch(/^This page changed since you opened it/);
    const newer = t.page("Ana")?.article?.read;
    expect(newer?.article).toBe("Ana moved to Porto.[^n3]");
    expect(t.articles.draft(t.id)).toBe(draft);
    // saved again over the newer page: done
    t.articles.save(t.target, newer, draft);
    await settled();
    expect(t.articles.doing(t.id)).toMatchObject({ kind: "done" });
  });

  test("a write of your Sylo's that lands while the person edits is never written over: the edit goes over what they read", async () => {
    const t = await editing();
    const opened = t.read;
    const draft = `${opened.article}\n\nMine.[^n3]`;
    t.articles.keepDraft(t.id, draft, opened);
    t.kept.elsewhereWrites(opened.page, "Ana moved to Porto.[^n3]");
    await settled();
    const newer = t.page("Ana")?.article?.read;
    expect(newer?.version).toBeGreaterThan(opened.version);
    // the field's words differ from what the person read: a save still goes over that, and the draft remembers it
    expect(editOver(opened, newer, draft, undefined)).toBe(opened);
    expect(t.articles.draftOver(t.id)).toBe(opened);
    t.articles.save(t.target, editOver(opened, newer, draft, undefined), draft);
    await settled();
    expect(t.articles.doing(t.id)).toEqual({ kind: "failed", why: "changed" });
    expect(t.page("Ana")?.article?.read.article).toBe("Ana moved to Porto.[^n3]");
    // once refused as changed, the person has the newer words beside theirs: saving again goes over those
    const shown = t.page("Ana")?.article?.read;
    expect(editOver(opened, shown, draft, t.articles.doing(t.id))).toBe(shown);
    // a field the person hasn't changed follows the page, and an edit not yet over any page takes the one that came
    expect(editOver(opened, newer, opened.article, undefined)).toBe(newer);
    expect(editOver(undefined, newer, "", undefined)).toBe(newer);
    expect(editOver(undefined, newer, "Mine.", undefined)).toBeUndefined();
    // removed meanwhile: the edit stays over what was read, and the store says it is gone
    expect(editOver(opened, undefined, draft, undefined)).toBe(opened);
    t.articles.keepDraft(t.id, undefined);
    expect(t.articles.draftOver(t.id)).toBeUndefined();
  });

  test("removed meanwhile: gone, and saving again writes the draft as the page's first article", async () => {
    const t = await editing();
    t.kept.beforeOp = () => t.kept.elsewhereRemoves(t.read.page);
    t.articles.save(t.target, t.read, "Ana again.[^n3]");
    await settled();
    t.kept.beforeOp = undefined;
    expect(t.articles.doing(t.id)).toEqual({ kind: "failed", why: "gone" });
    expect(t.page("Ana")?.article).toBeUndefined();
    t.articles.save(t.target, undefined, "Ana again.[^n3]");
    await settled();
    expect(t.articles.doing(t.id)).toMatchObject({ kind: "done" });
    expect(t.kept.asked.filter((frame) => frame.type === "page_edit").at(-1)).toMatchObject({ subject: { name: "Ana", kind: "person" }, version: 0 });
  });

  test.each([
    ["a fact not kept", "Ana is kind.[^n99]", { code: "citation_unknown", ref: "n99" }, 1, /a fact Sylo doesn’t keep \(\[\^n99\]\)/],
    [
      "a fact about someone else",
      "Ana is kind.\n\nLisbon fills up.[^n2]",
      { code: "citation_foreign", ref: "n2" },
      3,
      /about someone or something else \(\[\^n2\]\)/,
    ],
    ["a message not in the conversation", "Ana said so.[^t7]", { code: "citation_unknown", ref: "t7" }, 1, /a message that isn’t in your conversation/],
    ["no words", "   ", { code: "article_empty" }, undefined, /There are no words to keep/],
  ])("refused for %s: a true sentence, and the line it names", async (_name, article, refusal, line, says) => {
    const t = await editing();
    t.articles.save(t.target, t.read, article);
    await settled();
    expect(t.articles.doing(t.id)).toEqual({ kind: "failed", why: "refused", ...refusal });
    const view = refusalOf(t.articles.doing(t.id), article, "Sylo");
    expect(view?.says).toMatch(says);
    expect(view?.line?.n).toBe(line);
    if (line !== undefined) expect(view?.line?.text).toBe(article.split("\n")[line - 1]);
    // nothing changed on the page
    expect(t.page("Ana")?.article?.read.version).toBe(t.read.version);
  });

  test("a line that doesn't parse is refused with its line, as the parser on the device says first", async () => {
    const t = await editing();
    const article = "Ana is kind.[^n3]\n[fact Diet!]: <x>";
    t.articles.save(t.target, t.read, article);
    await settled();
    expect(t.articles.doing(t.id)).toMatchObject({ kind: "failed", why: "refused", code: "article_unparsed", line: 2 });
    expect(refusalOf(t.articles.doing(t.id), article, "Sylo")?.line).toEqual({ n: 2, text: "[fact Diet!]: <x>" });
  });

  test("a removal at the version drawn takes the article, and the page's facts stay", async () => {
    const t = await editing();
    t.articles.remove(t.read);
    await settled();
    expect(t.articles.doing(t.id)).toMatchObject({ kind: "done" });
    expect(t.page("Ana")?.article).toBeUndefined();
    expect(t.page("Ana")?.lines).toHaveLength(2);
    expect(t.kept.pageOf(ANA)).toBeUndefined();
  });

  test("how much a page matters: listed on the page, set at the version drawn, and the person's from then on", async () => {
    const t = await editing(SOURCES_MINOR);
    expect(t.page("Ana")?.importance).toBeUndefined();
    t.articles.setImportance(t.id, 70);
    await settled();
    expect(t.articles.doing(t.id)).toMatchObject({ kind: "done" });
    expect(t.page("Ana")).toMatchObject({ importance: 70, importanceBy: "you" });
    expect(t.kept.asked.filter((frame) => frame.type === "page_importance")).toEqual([
      expect.objectContaining({ page: t.read.page, version: t.read.version, importance: 70 }),
    ]);
    // the article is read again at the version after it, and its words stay
    expect(t.page("Ana")?.article?.read.version).toBe(t.read.version + 1);
    expect(t.page("Ana")?.article?.read.article).toBe(t.read.article);
  });

  test("a page with no article yet: the person's words make it, for the page's own subject", async () => {
    const t = await signedIn();
    const casa = t.page("Casa Lume");
    if (casa === undefined) throw new Error("no page");
    t.articles.show(casa.id);
    await settled();
    t.articles.save(casa, undefined, "Casa Lume has a back room.[^n4]");
    await settled();
    expect(t.articles.doing(casa.id)).toMatchObject({ kind: "done" });
    await settled();
    expect(t.page("Casa Lume")?.article?.read.article).toBe("Casa Lume has a back room.[^n4]");
  });

  test("drafts are held in memory until discarded, and go with the store they were written against", async () => {
    const t = await editing();
    t.articles.keepDraft(t.id, "half written");
    expect(t.articles.draft(t.id)).toBe("half written");
    t.articles.keepDraft(t.id, undefined);
    expect(t.articles.draft(t.id)).toBeUndefined();
    t.articles.keepDraft(t.id, "half written");
    t.sylo.startAgain(KEPT);
    t.kept.toldAgain();
    await settled();
    expect(t.articles.draft(t.id)).toBeUndefined();
  });
});
