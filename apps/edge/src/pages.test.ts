// The person's Mepedia pages over the wire, in workerd (client protocol, rules 186 to 195): a dev user's Sylo, whose store is plaintext,
// lists pages by recency without a word of their articles, reads one whole, writes the person's edit through the store's one gate from the
// version they drew it at, passes the gate's refusals on with the store's own codes, removes a page, tells every connection of the minor
// that added pages of each change (the forget cascade's and a correction's cut included) and none to an older one, and carries the largest
// article both ways. At the desk: paging, the bound on what one change tells, a Sylo without keys, and no word of a page in a log line.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type NoteSubject, type Page, PageRefused, type PageStore, pageRefusals } from "@sylo/loop/store";
import { ARTICLE_MAX_BYTES, SLUG_MAX_LENGTH } from "@sylo/mepedia/limits";
import {
  type ClientFrame,
  MAX_ARTICLE_BYTES,
  MAX_FRAME_BYTES,
  MAX_PAGE_LINES,
  MAX_PAGE_SLUG,
  MAX_PAGE_TITLE,
  PAGES_MINOR,
  type PageArticleFrame,
  type PageFrame,
  type PageResultFrame,
  type PagesFrame,
  type PagesPageFrame,
  pageResultFrameSchema,
  type ServerFrame,
  SOURCES_MINOR,
} from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { NOTE_OP_MEMORY_MS, NOTE_OPS_REMEMBERED, newAllowances } from "./notes.ts";
import { MAX_PAGES_TOLD, PAGE_ADDRESS_READS_A_MINUTE, PagesDesk, type PagesHost } from "./pages.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const NEWER = PAGES_MINOR;
const OLDER = PAGES_MINOR - 1;
const ana: NoteSubject = { name: "Ana", kind: "person" };
const rex: NoteSubject = { name: "Rex", kind: "pet" };

/** A device on a connection of `minor` whose sync is read, the marker it names, and its `pages` when it has one. */
async function open(name: string, minor: number): Promise<{ readonly device: Device; readonly store: string; readonly sync: ServerFrame[] }> {
  const device = await connect(name);
  const sync = await device.open(0, minor);
  const named = sync.find((frame) => frame.type === "notes");
  return { device, store: named?.type === "notes" ? named.store : "", sync };
}

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

/** The answer to the op `opId` among `frames`: picked by its id, never by its place. */
function resultOf(frames: readonly ServerFrame[], opId: string): PageResultFrame {
  const found = frames.find((frame) => frame.type === "page_result" && frame.opId === opId);
  if (found?.type !== "page_result") {
    throw new Error(`no answer to ${opId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

function articleOf(frames: readonly ServerFrame[], requestId: string): PageArticleFrame {
  const found = frames.find((frame) => frame.type === "page_article" && frame.requestId === requestId);
  if (found?.type !== "page_article") {
    throw new Error(`no page_article for ${requestId}`);
  }
  return found;
}

function listOf(frames: readonly ServerFrame[], requestId: string): PagesPageFrame {
  const found = frames.find((frame) => frame.type === "pages_page" && frame.requestId === requestId);
  if (found?.type !== "pages_page") {
    throw new Error(`no pages_page for ${requestId}`);
  }
  return found;
}

function pageFrames(frames: readonly ServerFrame[]): PageFrame[] {
  return frames.filter((frame) => frame.type === "page");
}

function pagesFrames(frames: readonly ServerFrame[]): PagesFrame[] {
  return frames.filter((frame) => frame.type === "pages");
}

/** Adds a note about `about` from `device`, and returns its id. */
async function note(device: Device, opId: string, text: string, about?: NoteSubject[]): Promise<number> {
  const answered = await ask(device, { type: "note_add", opId, text, ...(about === undefined ? {} : { about }) });
  const result = answered.find((frame) => frame.type === "note_result" && frame.opId === opId);
  const id = result?.type === "note_result" ? result.notes?.[0] : undefined;
  if (id === undefined) {
    throw new Error("no note");
  }
  return id;
}

/** Writes the person's article for `subject`'s page, not made yet, and returns its id. */
async function make(device: Device, store: string, opId: string, subject: NoteSubject | "you", article: string): Promise<string> {
  const target = subject === "you" ? { you: true as const } : { subject };
  const result = resultOf(await ask(device, { type: "page_edit", opId, store, version: 0, article, ...target }), opId);
  if (result.outcome !== "done" || result.page === undefined) {
    throw new Error(`not made: ${result.code}`);
  }
  return result.page;
}

describe("the person's pages over the wire", () => {
  it("are in the sync of a connection of the minor that added them, under the notes' marker, and in none of an older one", async () => {
    const { sync, store } = await open("pages-sync", NEWER);
    expect(sync.filter((frame) => frame.type === "pages")).toEqual([{ type: "pages", store, count: 0, changed: 0 }]);
    const older = await open("pages-sync", OLDER);
    expect(older.sync.some((frame) => frame.type.startsWith("page"))).toBe(false);
  });

  it("take the person's article for a subject's page, tell every newer connection of it before the answer, and read it back whole", async () => {
    const { device, store } = await open("pages-edit", NEWER);
    const other = await open("pages-edit", NEWER);
    const older = await open("pages-edit", OLDER);
    const cited = await note(device, "op-1", "Ana designs lamps", [ana]);
    await other.device.drain();
    await older.device.drain();
    const article = `Ana designs lamps.[^n${cited}]`;
    const answered = await ask(device, { type: "page_edit", opId: "op-2", store, subject: ana, version: 0, article });
    const result = resultOf(answered, "op-2");
    expect(result).toEqual({ type: "page_result", opId: "op-2", outcome: "done", page: expect.stringMatching(/^[\w-]{22}$/), version: 1 });
    const id = result.page ?? "";
    // the page and the `pages` that follows it come before the answer, and go to every connection of the minor alike
    const told = answered.slice(0, answered.indexOf(result));
    expect(told).toEqual([
      { type: "page", page: id, address: "person/ana", title: "Ana", version: 1, by: "you", at: expect.any(Number), size: article.length },
      { type: "pages", store, count: 1, changed: expect.any(Number), after: 0 },
    ]);
    expect(await other.device.drain()).toEqual(told);
    expect(JSON.stringify(told)).not.toContain("lamps");
    // an older connection hears nothing of it
    expect(await older.device.drain()).toEqual([]);
    // read whole, by id and by address: the article as the store keeps it, the person's pins counted
    const byId = articleOf(await ask(other.device, { type: "page_get", requestId: "get-1", page: id }), "get-1");
    expect(byId).toEqual({
      type: "page_article",
      requestId: "get-1",
      store,
      page: id,
      address: "person/ana",
      title: "Ana",
      article,
      version: 1,
      by: "you",
      at: expect.any(Number),
      pins: expect.any(Number),
      conflicts: 0,
    });
    expect(byId.pins).toBeGreaterThan(0);
    expect(articleOf(await ask(other.device, { type: "page_get", requestId: "get-2", address: "person/ana" }), "get-2")).toEqual({
      ...byId,
      requestId: "get-2",
    });
    expect(articleOf(await ask(other.device, { type: "page_get", requestId: "get-3", address: "person/nobody" }), "get-3")).toEqual({
      type: "page_article",
      requestId: "get-3",
      code: "gone",
    });
    // the person's next edit, from the version they drew it at
    const next = await ask(device, { type: "page_edit", opId: "op-3", store, page: id, version: 1, article: `${article}\n\nShe is kind.` });
    expect(resultOf(next, "op-3")).toMatchObject({ outcome: "done", page: id, version: 2 });
    expect(pageFrames(next)).toEqual([expect.objectContaining({ page: id, version: 2 })]);
  });

  it("show the page as it is to the device whose edit or removal came from an older version, and refuse it: nothing merged, no one else told", async () => {
    const { device, store } = await open("pages-changed", NEWER);
    const other = await open("pages-changed", NEWER);
    await note(device, "op-1", "Rex sleeps", [rex]);
    const id = await make(device, store, "op-2", rex, "Rex sleeps a lot.[^n1]");
    await ask(device, { type: "page_edit", opId: "op-3", store, page: id, version: 1, article: "Rex sleeps all day.[^n1]" });
    await other.device.drain();
    const stale = await ask(device, { type: "page_edit", opId: "op-4", store, page: id, version: 1, article: "Rex barks.[^n1]" });
    expect(stale.map((frame) => frame.type)).toEqual(["page_article", "page_result"]);
    expect(stale[0]).toMatchObject({ type: "page_article", opId: "op-4", page: id, version: 2, article: "Rex sleeps all day.[^n1]" });
    expect(resultOf(stale, "op-4")).toEqual({ type: "page_result", opId: "op-4", outcome: "refused", code: "changed" });
    const removal = await ask(device, { type: "page_remove", opId: "op-5", store, page: id, version: 1 });
    expect(removal.map((frame) => frame.type)).toEqual(["page_article", "page_result"]);
    expect(resultOf(removal, "op-5")).toMatchObject({ outcome: "refused", code: "changed" });
    expect(await other.device.drain()).toEqual([]);
    // a page made already, written as if it weren't: the page as it is, and `changed`
    const again = await ask(device, { type: "page_edit", opId: "op-6", store, subject: rex, version: 0, article: "Rex.[^n1]" });
    expect(again[0]).toMatchObject({ type: "page_article", opId: "op-6", page: id });
    expect(resultOf(again, "op-6")).toMatchObject({ code: "changed" });
  });

  it("remove a page's article at the version the person saw, the notes it cites staying, and say gone for one that went", async () => {
    const { device, store } = await open("pages-remove", NEWER);
    const other = await open("pages-remove", NEWER);
    const cited = await note(device, "op-1", "I like walks");
    const id = await make(device, store, "op-2", "you", `I like walks.[^n${cited}]`);
    await other.device.drain();
    // the person's own page can lose its article: the subject stays theirs, and a later edit makes the page again
    const removed = await ask(device, { type: "page_remove", opId: "op-3", store, page: id, version: 1 });
    expect(resultOf(removed, "op-3")).toEqual({ type: "page_result", opId: "op-3", outcome: "done", page: id, version: 2 });
    const told = removed.slice(0, -1);
    expect(told).toEqual([
      { type: "page", page: id, version: 2, gone: expect.any(Number) },
      { type: "pages", store, count: 0, changed: expect.any(Number), after: expect.any(Number) },
    ]);
    expect(await other.device.drain()).toEqual(told);
    expect(articleOf(await ask(device, { type: "page_get", requestId: "get-1", page: id }), "get-1")).toMatchObject({ code: "gone" });
    expect(resultOf(await ask(device, { type: "page_remove", opId: "op-4", store, page: id, version: 2 }), "op-4")).toMatchObject({ code: "gone" });
    expect(resultOf(await ask(device, { type: "page_edit", opId: "op-5", store, page: id, version: 2, article: "Me." }), "op-5")).toMatchObject({
      code: "gone",
    });
    const notes = await ask(device, { type: "notes_list", requestId: "list-1" });
    expect(notes.find((frame) => frame.type === "notes_page")).toMatchObject({ notes: [{ note: cited }] });
    const remade = await make(device, store, "op-6", "you", "Me again.");
    expect(remade).not.toBe(id);
  });

  it("pass the gate's refusals on with the store's own codes, and the line or the citation each is about", async () => {
    const { device, store } = await open("pages-refused", NEWER);
    await note(device, "op-1", "Ana designs lamps", [ana]);
    await note(device, "op-2", "Rex sleeps", [rex]);
    const refusal = async (opId: string, frame: Omit<Extract<ClientFrame, { type: "page_edit" }>, "type" | "opId" | "store">) =>
      resultOf(await ask(device, { type: "page_edit", opId, store, ...frame }), opId);
    expect(await refusal("op-3", { subject: ana, version: 0, article: "Ana lamps.[^n99]" })).toEqual({
      type: "page_result",
      opId: "op-3",
      outcome: "refused",
      code: "citation_unknown",
      ref: "n99",
    });
    expect(await refusal("op-4", { subject: ana, version: 0, article: "Ana [ ^n1 ] lamps." })).toMatchObject({ code: "citation_malformed", line: 1 });
    expect(await refusal("op-5", { subject: ana, version: 0, article: "Ana sleeps.[^n2]" })).toMatchObject({ code: "citation_foreign", ref: "n2" });
    expect(await refusal("op-6", { subject: { name: "Tom", kind: "person" }, version: 0, article: "Tom." })).toMatchObject({ code: "subject_unknown" });
    expect(await refusal("op-7", { subject: ana, version: 0, article: "  \n " })).toMatchObject({ code: "article_empty" });
    expect(await refusal("op-8", { subject: ana, version: 0, article: "Ana\u0001." })).toMatchObject({ code: "article_not_text" });
    expect(await refusal("op-9", { subject: ana, version: 0, article: "[fact born]: <1990\n\nAna." })).toMatchObject({ code: "article_unparsed" });
    // nothing was kept, and nothing told
    const list = listOf(await ask(device, { type: "pages_list", requestId: "list-1" }), "list-1");
    expect(list.pages).toEqual([]);
    // every code the gate has is one a result carries
    for (const code of pageRefusals) {
      expect(pageResultFrameSchema.safeParse({ type: "page_result", opId: "op-1", outcome: "refused", code, line: 1, ref: "t3" }).success).toBe(true);
    }
  });

  it("refuse an op under another store's marker as stale, changing nothing, and do an op sent again once", async () => {
    const { device, store } = await open("pages-once", NEWER);
    await note(device, "op-1", "Rex sleeps", [rex]);
    const stale = await ask(device, { type: "page_edit", opId: "op-2", store: "another-store", subject: rex, version: 0, article: "Rex.[^n1]" });
    expect(stale).toEqual([{ type: "page_result", opId: "op-2", outcome: "refused", code: "stale" }]);
    const frame: ClientFrame = { type: "page_edit", opId: "op-3", store, subject: rex, version: 0, article: "Rex.[^n1]" };
    const first = await ask(device, frame);
    expect(pageFrames(first)).toHaveLength(1);
    const second = await ask(device, frame);
    expect(second).toEqual([resultOf(first, "op-3")]);
    // the same id with other members is the op it named first, answered as it was
    expect(await ask(device, { ...frame, article: "Rex sleeps.[^n1]" })).toEqual([resultOf(first, "op-3")]);
  });

  it("tell every newer connection of the pages a note's removal and correction cut, after the notes' own frames, and none to an older one", async () => {
    const { device, store } = await open("pages-cascade", NEWER);
    const other = await open("pages-cascade", NEWER);
    const older = await open("pages-cascade", OLDER);
    const first = await note(device, "op-1", "Ana designs lamps", [ana]);
    const second = await note(device, "op-2", "Ana moved to Porto", [ana]);
    const id = await make(device, store, "op-3", ana, `Ana designs lamps.[^n${first}]\n\nAna moved to Porto.[^n${second}]`);
    await other.device.drain();
    await older.device.drain();
    // a correction cuts what the old words gave the page
    const corrected = await ask(device, { type: "note_edit", opId: "op-4", store, note: second, version: 1, text: "Ana moved to Braga" });
    const types = corrected.map((frame) => frame.type);
    expect(types).toEqual(["note", "notes", "page", "pages", "note_result"]);
    expect(pageFrames(corrected)).toEqual([expect.objectContaining({ page: id, version: 2, by: "you", size: `Ana designs lamps.[^n${first}]`.length })]);
    expect(await other.device.drain()).toEqual(corrected.slice(0, -1));
    // a removal takes the page when nothing of it is left
    const removed = await ask(device, { type: "notes_remove", opId: "op-5", store, notes: [{ note: first, version: 1 }] });
    expect(removed.map((frame) => frame.type)).toEqual(["note", "notes", "page", "pages", "note_result"]);
    expect(pageFrames(removed)).toEqual([{ type: "page", page: id, version: 3, gone: expect.any(Number) }]);
    expect(pagesFrames(removed)).toEqual([{ type: "pages", store, count: 0, changed: expect.any(Number), after: pagesFrames(corrected)[0]?.changed }]);
    expect((await older.device.drain()).filter((frame) => frame.type.startsWith("page"))).toEqual([]);
  });

  it("refuse every page frame from a connection of an older minor as one it doesn't define", async () => {
    const { device } = await open("pages-older", OLDER);
    const frames: ClientFrame[] = [
      { type: "pages_list", requestId: "list-1" },
      { type: "page_get", requestId: "get-1", address: "person/you" },
      { type: "page_edit", opId: "op-1", store: "store-a", you: true, version: 0, article: "Me." },
      { type: "page_remove", opId: "op-2", store: "store-a", page: "AAECAwQFBgcICQoLDA0ODw", version: 1 },
    ];
    for (const frame of frames) {
      expect(await ask(device, frame)).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
    }
  });

  it("carry the largest article the store keeps both ways, past rule 1's limit, at its widest for each width of character", async () => {
    const { device, store } = await open("pages-largest", NEWER);
    const other = await open("pages-largest", NEWER);
    const articles = {
      fourBytes: "\u{1F994}".repeat(ARTICLE_MAX_BYTES / 4),
      twoBytes: "é".repeat(ARTICLE_MAX_BYTES / 2),
      quotes: `"${"x\\".repeat((ARTICLE_MAX_BYTES - 2) / 2)}"`,
    };
    let version = 0;
    let id = "";
    for (const [name, article] of Object.entries(articles)) {
      expect([name, new TextEncoder().encode(article).length]).toEqual([name, ARTICLE_MAX_BYTES]);
      const target = version === 0 ? { you: true as const } : { page: id };
      const answered = await ask(device, { type: "page_edit", opId: `op-${name}`, store, version, article, ...target });
      const result = resultOf(answered, `op-${name}`);
      expect([name, result.outcome, result.code]).toEqual([name, "done", undefined]);
      id = result.page ?? "";
      version = result.version ?? 0;
      expect(result.long).toBe(true);
      await other.device.drain();
      const read = await ask(other.device, { type: "page_get", requestId: `get-${name}`, page: id });
      expect(articleOf(read, `get-${name}`).article).toBe(article);
      // the frame that carried it is past rule 1's limit
      const carried = other.device.texts.find((text) => text.includes(`"requestId":"get-${name}"`)) ?? "";
      expect(new TextEncoder().encode(carried).length).toBeGreaterThan(MAX_FRAME_BYTES);
    }
    // one byte more is no article: the frame itself refuses it, and nothing changes
    device.sendText(JSON.stringify({ v: 1, type: "page_edit", opId: "op-over", store, page: id, version, article: `${articles.quotes}x` }));
    expect(await device.drain()).toEqual([{ type: "error", code: "invalid_frame", version: SERVER_VERSION }]);
  });
});

/** What a desk test reaches beside the desk: the object's storage, and the desk's clock, which a test may move. */
interface DeskRoom {
  readonly storage: DurableObjectStorage;
  readonly clock: { now: number };
}

/**
 * The desk over a plain store of its own, what it sent and logged, and the store to put pages in directly. `pages` stands between the
 * desk and the store, for a test that needs the store to answer otherwise.
 */
describe("how much a page matters, over the wire (rules 385 and 386)", () => {
  it("is on a page and in a list from the minor that added it, derived until the person sets it, and on no older connection's", async () => {
    const { device, store } = await open("pages-importance", SOURCES_MINOR);
    const older = await open("pages-importance", NEWER);
    const cited = await note(device, "op-1", "Rex sleeps", [rex]);
    await older.device.drain();
    const id = await make(device, store, "op-2", rex, `Rex sleeps.[^n${cited}]`);
    const page = (await older.device.drain()).find((frame) => frame.type === "page");
    expect(page).not.toHaveProperty("importance");
    const listed = (await ask(device, { type: "pages_list", requestId: "list-1" })).find((frame) => frame.type === "pages_page");
    expect(listed?.type === "pages_page" ? listed.pages[0] : undefined).toMatchObject({ page: id, importance: expect.any(Number) });
    expect(listed?.type === "pages_page" ? listed.pages[0] : undefined).not.toHaveProperty("importanceBy");
    const olderList = (await ask(older.device, { type: "pages_list", requestId: "list-2" })).find((frame) => frame.type === "pages_page");
    expect(olderList?.type === "pages_page" ? olderList.pages[0] : undefined).not.toHaveProperty("importance");
  });

  it("is set by the person at the version they saw: the setting is theirs from then on, one version on, its article as it was, and every connection is told", async () => {
    const { device, store } = await open("pages-importance-set", SOURCES_MINOR);
    const other = await open("pages-importance-set", SOURCES_MINOR);
    const older = await open("pages-importance-set", NEWER);
    const cited = await note(device, "op-1", "Rex sleeps", [rex]);
    const id = await make(device, store, "op-2", rex, `Rex sleeps.[^n${cited}]`);
    await other.device.drain();
    await older.device.drain();
    const set = await ask(device, { type: "page_importance", opId: "op-3", store, page: id, version: 1, importance: 85 });
    expect(resultOf(set, "op-3")).toEqual({ type: "page_result", opId: "op-3", outcome: "done", page: id, version: 2 });
    expect(pageFrames(set)).toMatchObject([{ page: id, version: 2, importance: 85, importanceBy: "you", size: `Rex sleeps.[^n${cited}]`.length }]);
    expect(await other.device.drain()).toEqual(set.slice(0, -1));
    expect(JSON.stringify(set)).not.toContain("sleeps");
    // an article written after keeps the person's setting
    const written = await ask(device, { type: "page_edit", opId: "op-4", store, page: id, version: 2, article: `Rex naps.[^n${cited}]` });
    expect(pageFrames(written)).toMatchObject([{ importance: 85, importanceBy: "you" }]);
    // a second device holding version 1 is shown the page as it is and refused; a page that went is gone
    const stale = await ask(device, { type: "page_importance", opId: "op-5", store, page: id, version: 1, importance: 10 });
    expect(resultOf(stale, "op-5")).toMatchObject({ outcome: "refused", code: "changed" });
    expect(stale.map((frame) => frame.type)).toEqual(["page_article", "page_result"]);
    const gone = await ask(device, { type: "page_importance", opId: "op-6", store, page: "AAECAwQFBgcICQoLDA0ODw", version: 1, importance: 10 });
    expect(resultOf(gone, "op-6")).toMatchObject({ outcome: "refused", code: "gone" });
    const wrong = await ask(device, { type: "page_importance", opId: "op-7", store: "another", page: id, version: 3, importance: 10 });
    expect(resultOf(wrong, "op-7")).toMatchObject({ outcome: "refused", code: "stale" });
  });

  it("is not defined for a connection of an older minor, and is counted with the minute's sixty ops", async () => {
    const { device, store } = await open("pages-importance-older", NEWER);
    const frame: ClientFrame = { type: "page_importance", opId: "op-1", store, page: "AAECAwQFBgcICQoLDA0ODw", version: 1, importance: 5 };
    expect(await ask(device, frame)).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
    await withDesk("pages-importance-busy", async (desk, seen) => {
      for (let n = 0; n < 60; n++) {
        await desk.op(socket(), { type: "page_importance", opId: `op-${n}`, store: "store-a", page: "AAECAwQFBgcICQoLDA0ODw", version: 1, importance: 5 });
      }
      await desk.op(socket(), { type: "page_remove", opId: "op-60", store: "store-a", page: "AAECAwQFBgcICQoLDA0ODw", version: 1 });
      expect(seen.sent.at(-1)).toEqual({ type: "page_result", opId: "op-60", outcome: "refused", code: "busy" });
    });
  });
});

async function withDesk(
  name: string,
  run: (
    desk: PagesDesk,
    seen: { sent: ServerFrame[]; logs: string[]; rekeys: number; turns: number; told?: (frame: ServerFrame) => void },
    store: PlainStore,
    ready: { now: boolean },
    room: DeskRoom,
  ) => Promise<void>,
  pages?: (store: PageStore) => PageStore,
): Promise<void> {
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const seen: { sent: ServerFrame[]; logs: string[]; rekeys: number; turns: number; told?: (frame: ServerFrame) => void } = {
      sent: [],
      logs: [],
      rekeys: 0,
      turns: 0,
    };
    const store = new PlainStore(state.storage, "local");
    const ready = { now: true };
    const clock = { now: Date.now() };
    const host: PagesHost = {
      log: (event: LogEvent, fields: LogFields) => seen.logs.push(JSON.stringify({ event, ...fields })),
      storage: state.storage,
      pages: pages === undefined ? store.pages : pages(store.pages),
      marker: () => "store-a",
      now: () => clock.now,
      ready: () => ready.now,
      broadcast: (frame) => {
        seen.told?.(frame);
        seen.sent.push(frame);
      },
      sendTo: (_socket, frame) => seen.sent.push(frame),
      rekey: () => {
        seen.rekeys += 1;
      },
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
      allowances: newAllowances(),
      serialize: (task) => {
        seen.turns += 1;
        return task();
      },
    };
    const desk = new PagesDesk(host);
    store.watchPages(desk.watch);
    await run(desk, seen, store, ready, { storage: state.storage, clock });
  });
}

function socket(): WebSocket {
  const { webSocket } = new Response(null, { status: 101, webSocket: new WebSocketPair()[0] });
  if (webSocket === null) {
    throw new Error("no socket");
  }
  return webSocket;
}

/** Notes about `count` subjects, three a note, and each subject's page citing its note, written straight to the store. */
async function manyPages(store: PlainStore, count: number): Promise<string[]> {
  const subjects = Array.from({ length: count }, (_, index): NoteSubject => ({ name: `Friend ${index + 1}`, kind: "person" }));
  const noteOf: number[] = [];
  for (let index = 0; index < count; index += 3) {
    const kept = await store.notes.add(`Friends ${index}`, 1000 + index, { outside: false, about: subjects.slice(index, index + 3) });
    noteOf.push(kept.id, kept.id, kept.id);
  }
  const ids: string[] = [];
  for (const [index, subject] of subjects.entries()) {
    const write = await store.pages.write({ subject }, `${subject.name} is a friend.[^n${noteOf[index]}]`, 0, { outside: false, by: "sylo" }, 2000 + index);
    ids.push(write.outcome === "done" ? write.page.id : "");
  }
  return ids;
}

describe("the person's pages at the desk", () => {
  it("lists pages most recently changed first, fifty a page, each after the last one a device was given, without a word of an article", async () => {
    await withDesk("pages-desk-list", async (desk, seen, store) => {
      const ids = await manyPages(store, MAX_PAGE_LINES + 2);
      await desk.tell();
      seen.sent.length = 0;
      await desk.list(socket(), { type: "pages_list", requestId: "list-1" });
      const first = listOf(seen.sent, "list-1");
      expect(first.pages).toHaveLength(MAX_PAGE_LINES);
      expect(first.more).toBe(true);
      expect(first.pages[0]).toEqual({
        page: ids.at(-1),
        address: `person/friend-${MAX_PAGE_LINES + 2}`,
        title: `Friend ${MAX_PAGE_LINES + 2}`,
        version: 1,
        by: "sylo",
        at: 2000 + MAX_PAGE_LINES + 1,
        size: expect.any(Number),
        importance: 50,
      });
      expect(JSON.stringify(first)).not.toContain("is a friend");
      const last = first.pages.at(-1);
      await desk.list(socket(), { type: "pages_list", requestId: "list-2", before: { at: last?.at ?? 0, page: last?.page ?? "" } });
      const second = listOf(seen.sent, "list-2");
      expect(second.pages.map((page) => page.page)).toEqual([ids[1], ids[0]]);
      expect(second.more).toBe(false);
    });
  });

  it("tells one change of more pages than it sends frames for by a `pages` that follows nothing, so each device lists again", async () => {
    await withDesk("pages-desk-many", async (desk, seen, store) => {
      await manyPages(store, MAX_PAGES_TOLD + 2);
      await desk.tell();
      const made = pagesFrames(seen.sent).at(-1);
      expect(made).toMatchObject({ count: MAX_PAGES_TOLD + 2 });
      expect(made?.after).toBeUndefined();
      seen.sent.length = 0;
      // forgetting every note empties every page: one `pages`, no `page`
      await store.notes.remove({ through: 1000 }, 9000);
      await desk.tell();
      expect(seen.sent).toEqual([{ type: "pages", store: "store-a", count: 0, changed: expect.any(Number) }]);
      const forgot = (seen.sent[0] as PagesFrame).changed;
      expect(forgot).toBeGreaterThan(made?.changed ?? 0);
      // and a change of a hundred at most is told page by page, following the one before
      seen.sent.length = 0;
      await manyPages(store, 3);
      await desk.tell();
      expect(pageFrames(seen.sent)).toHaveLength(3);
      expect(pagesFrames(seen.sent)).toEqual([{ type: "pages", store: "store-a", count: 3, changed: expect.any(Number), after: forgot }]);
    });
  });

  it("tells a page the store said it changed as the page is now, and one never made not at all, as when a step was undone", async () => {
    await withDesk("pages-desk-undone", async (desk, seen, store) => {
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      const write = await store.pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo" }, 2000);
      const id = write.outcome === "done" ? write.page.id : "";
      await desk.tell();
      seen.sent.length = 0;
      // the store said these changed, and they didn't: a page as it is is told as it is, one never made isn't told
      desk.watch(id);
      desk.watch("AAECAwQFBgcICQoLDA0ODw");
      await desk.tell();
      expect(pageFrames(seen.sent)).toEqual([expect.objectContaining({ page: id, version: 1 })]);
    });
  });

  it("answers a Sylo without keys with no_keys for every page frame and asks for a session, reading nothing", async () => {
    await withDesk("pages-desk-locked", async (desk, seen, _store, ready) => {
      ready.now = false;
      await desk.list(socket(), { type: "pages_list", requestId: "list-1" });
      await desk.get(socket(), { type: "page_get", requestId: "get-1", address: "person/you" });
      await desk.op(socket(), { type: "page_edit", opId: "op-1", store: "store-a", you: true, version: 0, article: "Me." });
      await desk.op(socket(), { type: "page_remove", opId: "op-2", store: "store-a", page: "AAECAwQFBgcICQoLDA0ODw", version: 1 });
      expect(seen.sent).toEqual([
        { type: "pages_page", requestId: "list-1", pages: [], more: false, code: "no_keys" },
        { type: "page_article", requestId: "get-1", code: "no_keys" },
        { type: "page_result", opId: "op-1", outcome: "refused", code: "no_keys" },
        { type: "page_result", opId: "op-2", outcome: "refused", code: "no_keys" },
      ]);
      expect(seen.rekeys).toBe(4);
    });
  });

  it("refuses past the minute's ops and lists, counted with the notes'", async () => {
    await withDesk("pages-desk-busy", async (desk, seen) => {
      for (let n = 0; n < 300; n++) {
        await desk.list(socket(), { type: "pages_list", requestId: `list-${n}` });
      }
      await desk.get(socket(), { type: "page_get", requestId: "get-1", address: "person/you" });
      expect(seen.sent.at(-1)).toEqual({ type: "page_article", requestId: "get-1", code: "busy" });
      for (let n = 0; n < 60; n++) {
        await desk.op(socket(), { type: "page_remove", opId: `op-${n}`, store: "store-a", page: "AAECAwQFBgcICQoLDA0ODw", version: 1 });
      }
      await desk.op(socket(), { type: "page_remove", opId: "op-60", store: "store-a", page: "AAECAwQFBgcICQoLDA0ODw", version: 1 });
      expect(seen.sent.at(-1)).toEqual({ type: "page_result", opId: "op-60", outcome: "refused", code: "busy" });
    });
  });

  it("refuses a removal under another store's marker as stale, and keeps the page", async () => {
    await withDesk("pages-desk-stale-removal", async (desk, seen, store) => {
      const [id = ""] = await manyPages(store, 1);
      await desk.tell();
      seen.sent.length = 0;
      await desk.op(socket(), { type: "page_remove", opId: "op-1", store: "store-b", page: id, version: 1 });
      expect(seen.sent).toEqual([{ type: "page_result", opId: "op-1", outcome: "refused", code: "stale" }]);
      expect(await store.pages.get({ id })).toMatchObject({ version: 1 });
    });
  });

  it("gives a page's size as its article's length in bytes of UTF-8, in a list and in a `page`", async () => {
    await withDesk("pages-desk-size", async (desk, seen, store) => {
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      const article = "Ana \u00e9 designer \u{1F994}.[^n1]";
      await desk.op(socket(), { type: "page_edit", opId: "op-1", store: "store-a", subject: ana, version: 0, article });
      const bytes = new TextEncoder().encode(article).length;
      expect(bytes).toBeGreaterThan(article.length);
      expect(pageFrames(seen.sent)).toEqual([expect.objectContaining({ size: bytes })]);
      await desk.list(socket(), { type: "pages_list", requestId: "list-1" });
      expect(listOf(seen.sent, "list-1").pages).toEqual([expect.objectContaining({ size: bytes })]);
    });
  });

  it("answers a write that changes nothing done at the version the page is at, and tells nothing", async () => {
    await withDesk("pages-desk-same", async (desk, seen, store) => {
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      const article = "Ana designs lamps.[^n1]";
      await desk.op(socket(), { type: "page_edit", opId: "op-1", store: "store-a", subject: ana, version: 0, article });
      const id = resultOf(seen.sent, "op-1").page ?? "";
      seen.sent.length = 0;
      await desk.op(socket(), { type: "page_edit", opId: "op-2", store: "store-a", page: id, version: 1, article });
      expect(seen.sent).toEqual([{ type: "page_result", opId: "op-2", outcome: "done", page: id, version: 1 }]);
    });
  });

  it("remembers a done op before it tells any device of the change, so no device hears of a change its op could do again", async () => {
    await withDesk("pages-desk-remembered-first", async (desk, seen, store, _ready, room) => {
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      const remembered: unknown[][] = [];
      seen.told = (frame) => {
        if (frame.type === "page" || frame.type === "pages") {
          remembered.push(
            room.storage.sql
              .exec("SELECT op FROM page_ops")
              .toArray()
              .map((row) => row.op),
          );
        }
      };
      await desk.op(socket(), { type: "page_edit", opId: "op-1", store: "store-a", subject: ana, version: 0, article: "Ana.[^n1]" });
      const id = resultOf(seen.sent, "op-1").page ?? "";
      await desk.op(socket(), { type: "page_remove", opId: "op-2", store: "store-a", page: id, version: 1 });
      expect(remembered).toEqual([["op-1"], ["op-1"], ["op-1", "op-2"], ["op-1", "op-2"]]);
    });
  });

  it("forgets a refused op: sent again once the store would take it, it is done", async () => {
    await withDesk("pages-desk-refused", async (desk, seen, store) => {
      const frame = { type: "page_edit", opId: "op-1", store: "store-a", subject: ana, version: 0, article: "Ana.[^n1]" } as const;
      await desk.op(socket(), frame);
      expect(resultOf(seen.sent, "op-1")).toMatchObject({ outcome: "refused", code: "subject_unknown" });
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      seen.sent.length = 0;
      await desk.op(socket(), frame);
      const made = resultOf(seen.sent, "op-1");
      expect(made).toMatchObject({ outcome: "done", version: 1 });
      // refused `changed`, as the page is made already: once it is gone, the same op makes it again
      const again = { ...frame, opId: "op-2" } as const;
      await desk.op(socket(), again);
      expect(resultOf(seen.sent, "op-2")).toMatchObject({ outcome: "refused", code: "changed" });
      await store.pages.remove(made.page ?? "", 1, { outside: false, by: "you" }, 3000);
      seen.sent.length = 0;
      await desk.op(socket(), again);
      expect(resultOf(seen.sent, "op-2")).toMatchObject({ outcome: "done", version: 1 });
    });
  });

  it("remembers a done op for a day and no longer, and the newest ops alone", async () => {
    await withDesk("pages-desk-memory", async (desk, seen, store, _ready, room) => {
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      const frame = { type: "page_edit", opId: "op-1", store: "store-a", subject: ana, version: 0, article: "Ana.[^n1]" } as const;
      await desk.op(socket(), frame);
      const done = resultOf(seen.sent, "op-1");
      expect(done).toMatchObject({ outcome: "done", version: 1 });
      room.clock.now += NOTE_OP_MEMORY_MS - 1;
      seen.sent.length = 0;
      await desk.op(socket(), frame);
      expect(seen.sent).toEqual([done]);
      // a day after it was done, it is an op never seen: the page it made is there now
      room.clock.now += 1;
      seen.sent.length = 0;
      await desk.op(socket(), frame);
      expect(resultOf(seen.sent, "op-1")).toMatchObject({ outcome: "refused", code: "changed" });
      // past the most remembered, the oldest go first
      for (let n = 0; n < NOTE_OPS_REMEMBERED; n++) {
        room.storage.sql.exec("INSERT INTO page_ops (op, at, result) VALUES (?, ?, ?)", `old-${n}`, room.clock.now - 1000 + (n % 100), "{}");
      }
      await desk.op(socket(), { type: "page_edit", opId: "op-2", store: "store-a", page: done.page ?? "", version: 1, article: "Ana designs.[^n1]" });
      expect(resultOf(seen.sent, "op-2")).toMatchObject({ outcome: "done", version: 2 });
      const kept = room.storage.sql
        .exec("SELECT op FROM page_ops")
        .toArray()
        .map((row) => row.op);
      expect(kept).toHaveLength(NOTE_OPS_REMEMBERED);
      expect(kept).toContain("op-2");
      expect(kept).not.toContain("old-0");
    });
  });

  it("answers an op remembered as done with no_keys while it holds no keys, reading nothing", async () => {
    await withDesk("pages-desk-remembered-locked", async (desk, seen, store, ready) => {
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      const frame = { type: "page_edit", opId: "op-1", store: "store-a", subject: ana, version: 0, article: "Ana.[^n1]" } as const;
      await desk.op(socket(), frame);
      ready.now = false;
      seen.sent.length = 0;
      await desk.op(socket(), frame);
      expect(seen.sent).toEqual([{ type: "page_result", opId: "op-1", outcome: "refused", code: "no_keys" }]);
    });
  });

  it("answers no_keys and asks for a session when the keys go between its check and the store", async () => {
    const locked = (pages: PageStore): PageStore => ({
      get: (which) => pages.get(which),
      list: (page) => pages.list(page),
      count: () => pages.count(),
      setImportance: () => Promise.reject(new SealedStoreLocked()),
      write: () => Promise.reject(new SealedStoreLocked()),
      remove: () => Promise.reject(new SealedStoreLocked()),
    });
    await withDesk(
      "pages-desk-locked-late",
      async (desk, seen) => {
        await desk.op(socket(), { type: "page_edit", opId: "op-1", store: "store-a", you: true, version: 0, article: "Me." });
        await desk.op(socket(), { type: "page_remove", opId: "op-2", store: "store-a", page: "AAECAwQFBgcICQoLDA0ODw", version: 1 });
        expect(seen.sent).toEqual([
          { type: "page_result", opId: "op-1", outcome: "refused", code: "no_keys" },
          { type: "page_result", opId: "op-2", outcome: "refused", code: "no_keys" },
        ]);
        expect(seen.rekeys).toBe(2);
      },
      locked,
    );
  });

  it("leaves out of a list and a read a page no frame can carry, and counts it without a word", async () => {
    const widened = (pages: PageStore): PageStore => {
      const widen = (page: Page): Page => (page.address === "person/ana" ? { ...page, title: `${page.title}${"x".repeat(MAX_PAGE_TITLE)}` } : page);
      return {
        get: async (which) => {
          const page = await pages.get(which);
          return page === undefined ? undefined : widen(page);
        },
        list: async (page) => (await pages.list(page)).map(widen),
        count: () => pages.count(),
        setImportance: (...args) => pages.setImportance(...args),
        write: (...args) => pages.write(...args),
        remove: (...args) => pages.remove(...args),
      };
    };
    await withDesk(
      "pages-desk-unsendable",
      async (desk, seen, store) => {
        await store.notes.add("Ana and Rex", 1000, { outside: false, about: [ana, rex] });
        await store.pages.write({ subject: ana }, "Ana.[^n1]", 0, { outside: false, by: "sylo" }, 2000);
        const rexPage = await store.pages.write({ subject: rex }, "Rex.[^n1]", 0, { outside: false, by: "sylo" }, 2001);
        seen.logs.length = 0;
        await desk.list(socket(), { type: "pages_list", requestId: "list-1" });
        expect(listOf(seen.sent, "list-1").pages.map((page) => page.page)).toEqual([rexPage.outcome === "done" ? rexPage.page.id : ""]);
        await desk.get(socket(), { type: "page_get", requestId: "get-1", address: "person/ana" });
        expect(articleOf(seen.sent, "get-1")).toEqual({ type: "page_article", requestId: "get-1", code: "gone" });
        expect(seen.logs.filter((line) => line.includes("pages.unsendable"))).toEqual([
          JSON.stringify({ event: "pages.unsendable", pages: 1 }),
          JSON.stringify({ event: "pages.unsendable", pages: 1 }),
        ]);
      },
      widened,
    );
  });

  it("reads by address, which opens every page, at most ten times a minute, beside the lists: by id as often as the lists allow", async () => {
    await withDesk("pages-desk-address-reads", async (desk, seen, store, _ready, room) => {
      const [id = ""] = await manyPages(store, 1);
      for (let n = 0; n < PAGE_ADDRESS_READS_A_MINUTE; n++) {
        await desk.get(socket(), { type: "page_get", requestId: `address-${n}`, address: "person/friend-1" });
        expect(articleOf(seen.sent, `address-${n}`)).toMatchObject({ page: id });
      }
      await desk.get(socket(), { type: "page_get", requestId: "address-over", address: "person/friend-1" });
      expect(articleOf(seen.sent, "address-over")).toEqual({ type: "page_article", requestId: "address-over", code: "busy" });
      await desk.get(socket(), { type: "page_get", requestId: "by-id", page: id });
      expect(articleOf(seen.sent, "by-id")).toMatchObject({ page: id });
      room.clock.now += 60_000;
      await desk.get(socket(), { type: "page_get", requestId: "address-later", address: "person/friend-1" });
      expect(articleOf(seen.sent, "address-later")).toMatchObject({ page: id });
    });
  });

  it("tells every connection of each change your Sylo's commands make through the announcing store, in its turn, and nothing of a refusal", async () => {
    await withDesk("pages-desk-announcing", async (desk, seen, store) => {
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      const pages = desk.announcing();
      const write = await pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo" }, 2000);
      const id = write.outcome === "done" ? write.page.id : "";
      expect(seen.sent).toEqual([
        { type: "page", page: id, address: "person/ana", title: "Ana", version: 1, by: "sylo", at: 2000, size: 23, importance: 50 },
        { type: "pages", store: "store-a", count: 1, changed: expect.any(Number), after: 0 },
      ]);
      seen.sent.length = 0;
      await expect(pages.write({ id }, "Ana designs lamps.[^n9]", 1, { outside: false, by: "sylo" }, 3000)).rejects.toMatchObject({ code: "citation_unknown" });
      expect(await pages.write({ id }, "Ana.[^n1]", 7, { outside: false, by: "sylo" }, 3000)).toMatchObject({ outcome: "changed" });
      expect(seen.sent).toEqual([]);
      expect(await pages.get({ id })).toMatchObject({ version: 1 });
      expect(await pages.list({ limit: 5 })).toHaveLength(1);
      expect(await pages.count()).toBe(1);
      expect(await pages.remove(id, 1, { outside: false, by: "sylo", ownersTurn: true }, 4000)).toEqual({ outcome: "done", id, version: 2 });
      expect(seen.sent).toEqual([
        { type: "page", page: id, version: 2, gone: expect.any(Number) },
        { type: "pages", store: "store-a", count: 0, changed: expect.any(Number), after: expect.any(Number) },
      ]);
      expect(seen.turns).toBe(4);
    });
  });

  it("follows each change a turn's commands made with its receipt, and sends none for nothing changed, a refusal or a task's store (rules 201 to 203)", async () => {
    await withDesk("pages-desk-receipts", async (desk, seen, store) => {
      await store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
      const work = { turn: "turn-1", thread: () => "side-1", seq: () => 4 };
      const pages = desk.announcing(work);
      const receipts = () => seen.sent.filter((frame) => frame.type === "page_receipt");
      const made = await pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo", ownersTurn: true }, 2000);
      const id = made.outcome === "done" ? made.page.id : "";
      expect(seen.sent.map((frame) => frame.type)).toEqual(["page", "pages", "page_receipt"]);
      expect(receipts()).toEqual([{ type: "page_receipt", page: id, version: 1, change: "made", cause: "turn", turn: "turn-1", thread: "side-1", seq: 4 }]);
      seen.sent.length = 0;
      // The same words, a refusal and a version moved on change nothing: no receipt.
      expect(await pages.write({ id }, "Ana designs lamps.[^n1]", 1, { outside: false, by: "sylo" }, 3000)).toMatchObject({
        outcome: "done",
        page: { version: 1 },
      });
      await expect(pages.write({ id }, "Ana.[^n9]", 1, { outside: false, by: "sylo", ownersTurn: true }, 3000)).rejects.toMatchObject({
        code: "citation_unknown",
      });
      expect(await pages.write({ id }, "Ana.[^n1]", 7, { outside: false, by: "sylo" }, 3000)).toMatchObject({ outcome: "changed" });
      expect(receipts()).toEqual([]);
      // A write that isn't the person's, held to the lead they pinned: written, and how many places held it.
      expect(await pages.write({ id }, "Ana makes lamps.[^n1]", 1, { outside: false, by: "sylo" }, 4000)).toMatchObject({
        outcome: "done",
        held: [{ kind: "section", key: "" }],
      });
      expect(receipts()).toEqual([
        { type: "page_receipt", page: id, version: 2, change: "written", cause: "turn", turn: "turn-1", thread: "side-1", seq: 4, held: 1 },
      ]);
      seen.sent.length = 0;
      expect(await pages.remove(id, 2, { outside: false, by: "sylo", ownersTurn: true }, 5000)).toEqual({ outcome: "done", id, version: 3 });
      expect(receipts()).toEqual([
        { type: "page_receipt", page: id, version: 3, change: "forgotten", cause: "turn", turn: "turn-1", thread: "side-1", seq: 4 },
      ]);
      // A store handed no turn's work, a task's, sends none.
      seen.sent.length = 0;
      await desk.announcing().write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo" }, 6000);
      expect(seen.sent.map((frame) => frame.type)).toEqual(["page", "pages"]);
    });
  });

  it("puts no word of an article, a title or an address in a log line, whatever it answers", async () => {
    await withDesk("pages-desk-logs", async (desk, seen, store) => {
      const canary = { name: "Zelda Quark", kind: "person" } as const;
      await store.notes.add("Zelda Quark paints cp-log-77a1", 1000, { outside: false, about: [canary] });
      const to = socket();
      await desk.op(to, { type: "page_edit", opId: "op-1", store: "store-a", subject: canary, version: 0, article: "Zelda paints cp-log-77a1.[^n1]" });
      const id = (seen.sent.find((frame) => frame.type === "page_result") as PageResultFrame).page ?? "";
      await desk.op(to, { type: "page_edit", opId: "op-2", store: "store-a", page: id, version: 7, article: "Zelda cp-log-77a1 [^n9]." });
      await desk.op(to, { type: "page_edit", opId: "op-3", store: "store-a", page: id, version: 1, article: "Zelda cp-log-77a1 [^n9]." });
      await desk.op(to, { type: "page_edit", opId: "op-4", store: "store-a", page: id, version: 1, article: "[fact born]: <cp-log-77a1" });
      await desk.list(to, { type: "pages_list", requestId: "list-1" });
      await desk.get(to, { type: "page_get", requestId: "get-1", address: "person/zelda-quark" });
      await desk.get(to, { type: "page_get", requestId: "get-2", address: "person/nobody" });
      await store.notes.remove({ ids: [1] }, 3000);
      await desk.tell();
      await desk.op(to, { type: "page_remove", opId: "op-5", store: "store-a", page: id, version: 1 });
      expect(seen.logs.length).toBeGreaterThan(5);
      expect(seen.logs.join("\n")).not.toMatch(/cp-log-77a1|Zelda|zelda|paints|person\//);
    });
  });

  it("holds the wire's limits equal to the store's: an article's ceiling and a slug's longest", () => {
    expect(MAX_ARTICLE_BYTES).toBe(ARTICLE_MAX_BYTES);
    expect(MAX_PAGE_SLUG).toBe(SLUG_MAX_LENGTH);
    expect(new PageRefused("citation_unknown", { ref: "n4" }).message).not.toContain("n4");
  });
});
