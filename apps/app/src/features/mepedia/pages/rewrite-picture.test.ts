// A page's picture after your Sylo rewrites the page in a turn: the page is still drawn under the id your Sylo gave it, so its picture is still found.
import { type NoteSubject, PAGE_RECEIPTS_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { steadyPages } from "../globe/steady";
import { LiveNoted } from "../noted/live";
import { type PretendNote, PretendSylo } from "../noted/pretend";
import { chosenPicture, hearPicture, pictureKey, resetPictures, usePictures } from "../pictures";
import { ArticlePages } from "./articles";
import { pageId } from "./derive";
import { LivePages } from "./live";
import { NotedPages } from "./noted";
import { type PretendPage, PretendPages } from "./pretend-pages";
import { held } from "./view";

const AT = Date.UTC(2026, 9, 14, 9, 41, 0);
const MINUTE = 60_000;
const ANA: NoteSubject = { name: "Ana", kind: "person" };
const NOTES: readonly PretendNote[] = [
  { text: "Ana likes the back room at Casa Lume", ago: 5 * MINUTE, about: [ANA], by: "you" },
  { text: "Ana is vegetarian", ago: 60 * MINUTE, about: [ANA] },
];
const ANA_PAGE: PretendPage = { subject: ANA, article: (notes) => `Ana is a friend.[^n${notes.about("Ana")[0]}]`, by: "sylo", ago: 30 * MINUTE };
const URI = "data:image/jpeg;base64,AAAA";

async function signedIn(pages: readonly PretendPage[], notes: readonly PretendNote[] = NOTES) {
  const sylo = new PretendSylo({ now: () => Date.now(), notes, minor: PAGE_RECEIPTS_MINOR });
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
  const articles = new ArticlePages(live, { idOf: pageId });
  const source = new NotedPages(noted, { idOf: pageId, articles });
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  vi.setSystemTime(AT);
  sylo.latest?.open();
  const unwatch = source.subscribe(() => undefined);
  await settled();
  // the pages as a screen reads them (use-pages `usePages`)
  const page = (name: string) => held(source.getState().pages, source.has).find((each) => each.name === name);
  return { sylo, kept, source, page, unwatch };
}

const settled = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
  resetPictures();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a page's picture after your Sylo rewrites the page", () => {
  test("is found under the same id", async () => {
    const t = await signedIn([ANA_PAGE]);
    const before = t.page("Ana");
    expect(before?.serverId).toBeDefined();
    hearPicture({ kind: "picture", key: before?.serverId ?? "", outcome: "held", data: "AAAA", version: 1 });
    expect(chosenPicture(before ?? { id: "" }, usePictures.getState().local, usePictures.getState().held)).toBe(URI);
    t.kept.syloWrites(ANA, "Ana is a friend who rewrote.[^n2]");
    await settled();
    const after = t.page("Ana");
    expect(pictureKey(after ?? { id: "" })).toBe(pictureKey(before ?? { id: "" }));
    expect(chosenPicture(after ?? { id: "" }, usePictures.getState().local, usePictures.getState().held)).toBe(URI);
    t.unwatch();
  });

  test("is found under the same id when the turn also notes a fact about the page", async () => {
    const t = await signedIn([ANA_PAGE]);
    const before = t.page("Ana");
    t.sylo.syloNotes("Ana moved to Porto", undefined, {}, [ANA]);
    t.kept.syloWrites(ANA, "Ana moved to Porto.[^n3]");
    await settled();
    expect(pictureKey(t.page("Ana") ?? { id: "" })).toBe(pictureKey(before ?? { id: "" }));
    expect(t.page("Ana")?.serverId).toBeDefined();
    t.unwatch();
  });

  test("is found under the same id when no screen shows the pages for the length of the turn", async () => {
    const t = await signedIn([ANA_PAGE]);
    const before = t.page("Ana");
    t.unwatch();
    await vi.advanceTimersByTimeAsync(10);
    t.kept.syloWrites(ANA, "Ana is a friend who rewrote.[^n2]");
    await settled();
    const unwatch = t.source.subscribe(() => undefined);
    await settled();
    expect(t.page("Ana")?.serverId).toBe(before?.serverId);
    unwatch();
  });

  test("is found under the same id for a page beyond the first fifty listed", async () => {
    const many = Array.from({ length: 60 }, (_, i): NoteSubject => ({ name: `Person ${String.fromCharCode(65 + (i % 26))}${i}`, kind: "person" }));
    const notes = many.map((subject, i): PretendNote => ({ text: `${subject.name} noted`, ago: (i + 1) * MINUTE, about: [subject], by: "you" }));
    const pages = many.map((subject, i): PretendPage => ({ subject, article: `${subject.name}.[^n${60 - i}]`, by: "sylo", ago: (i + 1) * MINUTE }));
    const t = await signedIn(pages, notes);
    await vi.advanceTimersByTimeAsync(1000);
    const old = many[57] as NoteSubject;
    const before = t.page(old.name);
    expect(before?.serverId).toBeDefined();
    t.kept.syloWrites(many[3] as NoteSubject, "Rewritten.[^n57]");
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.page(old.name)?.serverId).toBe(before?.serverId);
    t.unwatch();
  });

  test("is found on the globe once the pages are listed, though they were drawn before the list came", async () => {
    const sylo = await signedIn([ANA_PAGE]);
    const drawn = sylo.source.getState().pages;
    const ana = drawn.find((each) => each.name === "Ana");
    expect(ana?.serverId).toBeDefined();
    // the pages as drawn before your Sylo's list came: the same page, with no id of its kind to keep a picture under
    const before = drawn.map((each) => (each === ana ? { ...each, serverId: undefined } : each));
    const kept = steadyPages(before, drawn);
    expect(kept.find((each) => each.name === "Ana")?.serverId).toBe(ana?.serverId);
    sylo.unwatch();
  });
});
